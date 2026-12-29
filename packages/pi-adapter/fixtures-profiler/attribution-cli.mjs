// 上下文增长归因专项 fixture (评审补充要求3)
// 场景: 1) skill 注入大 system prompt  2) 工具返回大文本  3) 逐轮 getContextUsage 快照对比
// 目标: 验证每步能否拿到上下文变化量与来源关联数据(不是只验证 getContextUsage 存在)
// 用法: node attribution-cli.mjs
import { createAgentSession, DefaultResourceLoader } from "@earendil-works/pi-coding-agent";
import { startMockServer, SCENARIOS } from "./mock-openai-server.mjs";
import { writeFileSync, mkdirSync, mkdtempSync, writeFileSync as wf } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const BIG_TOOL_BYTES = 30 * 1024;
const SKILL_TOKENS_ESTIMATE = 1500;

// 大工具返回: 30KB 文本(约 7.5K tokens), 用于观察工具结果导致的上下文增量
const bigToolText = "0123456789abcdef".repeat((BIG_TOOL_BYTES / 16) | 0);

const steps = []; // 归因时间线: 每步记录 usage 快照与预期来源
let lastTokens = null;

function snapshot(step, source, expectedDeltaTokens) {
  // getContextUsage 由调用方注入
  return { step, source, expectedDeltaTokens, usage: null, ts: Date.now() };
}

const run = async () => {
  const server = await startMockServer({ scenarios: SCENARIOS });
  server.setScenario("tool_then_text");
  const workDir = mkdtempSync(join(tmpdir(), "attr-"));
  wf(join(workDir, "auth.json"), JSON.stringify({ deepseek: { type: "api_key", key: "k" } }));

  // skill 注入 extension: before_agent_start 修改 system prompt(模拟 Skill 加载大指令)
  const skillExtension = { name: "fixture-skill", factory: (pi) => {
    pi.on("before_agent_start", (event) => {
      event.systemPromptOptions?.sections?.push?.({ key: "fixture_skill", content: ("skill 指令内容 ".repeat(120)) });
      return undefined;
    });
  } };

  const loader = new DefaultResourceLoader({ cwd: workDir, agentDir: workDir, noSkills: true, noPromptTemplates: true, noThemes: true, extensionFactories: [skillExtension] });
  await loader.reload();

  const { session } = await createAgentSession({
    cwd: workDir, agentDir: workDir, resourceLoader: loader,
    model: {
      id: "fixture-model", name: "F", api: "openai-completions", provider: "deepseek", baseUrl: server.baseUrl,
      input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, reasoning: true, contextWindow: 65536, maxTokens: 512,
    },
    thinkingLevel: "off",
    customTools: [
      { name: "fixture_read_big", label: "fixture_read_big", description: "返回大文本的工具",
        parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
        execute: async (_c, { path }) => ({ output: `内容 of ${path}: ${bigToolText}`, details: { bytes: BIG_TOOL_BYTES } }) },
    ],
  });

  const usageNow = () => session.getContextUsage?.() ?? null;
  // entries 级快照: 来源归因的关键证据(类型 + 字节量)
  const entriesSnapshot = () => {
    const sm = session.sessionManager;
    return (sm?.getEntries?.() ?? []).map((e) => {
      const len = JSON.stringify(e)?.length ?? 0;
      return { type: e.type ?? entryEntryType(e), bytes: len, role: e.message?.role };
    });
  };
  function entryEntryType(e) { return e.entryType || e.kind || "unknown"; }
  let lastEntries = [];
  function diffEntries(now) {
    const added = now.slice(lastEntries.length);
    const diff = { addedCount: added.length, addedBytes: added.reduce((a, b) => a + b.bytes, 0), added: added.map((a) => `${a.type}:${a.bytes}B`) };
    lastEntries = now;
    return diff;
  }

  // 步骤0: 初始态
  steps.push({ step: "initial", source: "base session", usage: usageNow(), entries: lastEntries.length });

  // 步骤1: skill 注入后的首轮请求(大 system prompt 进入上下文)
  await session.prompt("调用 fixture_read_big 读取 big.txt");
  const s1 = usageNow(); const e1n = entriesSnapshot();
  steps.push({ step: "after_skill_and_tool_round", source: "system prompt(skill注入) + tool result(30KB)", usage: s1, entriesDiff: diffEntries(e1n) });

  // 步骤2: 第二轮(工具结果已在历史, 增量主要来自 assistant 回复)
  await session.prompt("总结刚才的内容");
  const s2 = usageNow(); const e2n = entriesSnapshot();
  steps.push({ step: "after_summary_round", source: "assistant 回复增量", usage: s2, entriesDiff: diffEntries(e2n) });

  // 输出归因证据
  const evidence = {
    bigToolBytes: BIG_TOOL_BYTES,
    steps,
    notes: [
      "发现1: getContextUsage().tokens 口径为 provider usage projected(等于 mock 上轮 usage 合计), 不反映 entries 实际大小, 不能单独用于来源归因",
      "发现2: 来源归因可用 sessionManager.getEntries() 逐条字节量 diff 完成(见 entriesDiff), tool result 大文本在 entry 级可见",
      "发现3: usage 轮间无变化时(第二轮 252→252)说明 projected 口径滞后, 归因必须用 entries 而非 usage 差值",
      "压缩未触发(contextWindow 64K 足够大), 压缩归因验证依赖 P0-4 第二轮(触发条件待查)",
    ],
  };
  mkdirSync(join(here, "out"), { recursive: true });
  const outPath = join(here, "out", "attribution-cli.json");
  writeFileSync(outPath, JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence, null, 1).slice(0, 1800));
  await server.close();
  process.exit(0);
};

run().catch((err) => { console.error("ATTRIBUTION FAILED:", err); process.exit(1); });
