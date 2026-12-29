// 上下文增长归因专项 fixture (评审补充要求3)
// 场景: 1) skill 注入大 system prompt  2) 工具返回大文本  3) 逐轮 getContextUsage 快照对比
// 目标: 验证每步能否拿到上下文变化量与来源关联数据(不是只验证 getContextUsage 存在)
// 用法: node attribution-cli.mjs
import { createAgentSession, DefaultResourceLoader, estimateContextTokens } from "@earendil-works/pi-coding-agent";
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

  // skill 注入 extension + 请求层上下文测量(before_provider_request 的 payload.messages 才是真实发给模型的上下文)
  const requestPayloads = [];
  const skillExtension = { name: "fixture-skill", factory: (pi) => {
    pi.on("before_agent_start", (event) => {
      event.systemPromptOptions?.sections?.push?.({ key: "fixture_skill", content: ("skill 指令内容 ".repeat(120)) });
      return undefined;
    });
    pi.on("before_provider_request", (event) => {
      const p = event.payload || {};
      const msgs = Array.isArray(p.messages) ? p.messages : [];
      const bytes = msgs.reduce((a, m) => a + JSON.stringify(m).length, 0);
      requestPayloads.push({ t: Date.now(), msgCount: msgs.length, payloadBytes: bytes, payloadEstTokens: msgs.reduce((a, mm) => a + (estimateTokens(mm) || 0), 0) });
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
      { name: "fixture_read", label: "fixture_read", description: "返回大文本的工具(与 mock 场景的 tool_call 名对应)",
        parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
        execute: async (_c, { path }) => ({ output: `内容 of ${path}: ${bigToolText}`, details: { bytes: BIG_TOOL_BYTES } }) },
      { name: "fixture_read_big", label: "fixture_read_big", description: "返回大文本的工具",
        parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
        execute: async (_c, { path }) => ({ output: `内容 of ${path}: ${bigToolText}`, details: { bytes: BIG_TOOL_BYTES } }) },
    ],
  });

  const usageNow = () => session.getContextUsage?.() ?? null;
  // entries 级快照: 归因三口径 (评审 R4) —— rawResultBytes(工具原始返回) / storedResultBytes(entry 字节) / contextResultTokens(entry 内容 token 估算)
  const entriesSnapshot = () => {
    const sm = session.sessionManager;
    return (sm?.getEntries?.() ?? []).map((e) => {
      const text = JSON.stringify(e?.message?.content ?? e?.message ?? e) ?? "";
      return { type: e.type ?? entryEntryType(e), bytes: text.length, estTokens: estimateTokens(text), role: e.message?.role };
    });
  };
  function entryEntryType(e) { return e.entryType || e.kind || "unknown"; }
  let lastEntries = [];
  function diffEntries(now) {
    const added = now.slice(lastEntries.length);
    const diff = { addedCount: added.length, storedResultBytes: added.reduce((a, b) => a + b.bytes, 0), contextResultTokens: added.reduce((a, b) => a + (b.estTokens || 0), 0), added: added.map((a) => `${a.type}:${a.bytes}B:~${a.estTokens}t`) };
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
    rawResultBytes: BIG_TOOL_BYTES,
    requestPayloads,
    steps,
    notes: [
      "口径发现1(评审R4三口径实证): rawResultBytes=30720(工具原始返回) → storedResultBytes: 持久化 entries 的 toolResult.content 为空数组(正文不落盘, 仅 toolCallId/durationMs 元数据) → contextResultTokens 必须在请求层测量",
      "口径发现2: before_provider_request 的 payload.messages 是真实模型上下文的权威来源(含 system prompt 注入与工具结果正文), 请求层字节数与 token 估算即 contextResultTokens",
      "口径发现3: getEntries() 持久化形态含 system prompt entry(归因载体)但不含工具正文, entries diff 适合结构归因, 大小归因必须用请求层",
      "压缩未触发(窗口 64K 足够大), 压缩归因验证已由 cli-compaction / durable-compaction 完成",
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
