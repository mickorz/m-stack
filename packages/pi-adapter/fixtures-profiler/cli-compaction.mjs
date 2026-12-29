// P0-R1 CLI 压缩动态验证
// 场景: 1) 手动 compact()  2) 自动阈值压缩(小窗口+大entries)  3) 压缩失败(mock 500)与重试  4) 压缩后继续生成
// 原则: 触发依赖真实 entries 估算(shouldCompact), 不靠改 mock usage
import { createAgentSession, DefaultResourceLoader, SettingsManager } from "@earendil-works/pi-coding-agent";
import { startMockServer, SCENARIOS } from "./mock-openai-server.mjs";
import { writeFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const BIG_TEXT = "上下文填充内容。".repeat(6000); // 每段约 21KB 中文, 保证投影估算超过阈值

// mock 场景: 压缩摘要请求与普通请求都返回纯文本短回复
SCENARIOS.compaction_flow = {
  delay: { firstTokenMs: 5, chunkGapMs: 0 },
  responses: [
    [{ type: "role" }, { type: "content", text: "已收到大文本。" }, { type: "finish", reason: "stop", usage: { prompt_tokens: 5200, completion_tokens: 8, total_tokens: 5208 } }],
    [{ type: "role" }, { type: "content", text: "（fixture 压缩摘要：用户提交了大文本并得到确认。）" }, { type: "finish", reason: "stop", usage: { prompt_tokens: 5100, completion_tokens: 30, total_tokens: 5130 } }],
    [{ type: "role" }, { type: "content", text: "压缩后继续正常工作。" }, { type: "finish", reason: "stop", usage: { prompt_tokens: 900, completion_tokens: 12, total_tokens: 912 } }],
  ],
};

const model = (baseUrl) => ({
  id: "fixture-model", name: "F", api: "openai-completions", provider: "deepseek", baseUrl,
  input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, reasoning: true, contextWindow: 4096, maxTokens: 512,
});

async function makeSession(server, dir) {
  // 压缩设置: agentDir/settings.json (已验证 getCompactionSettings 读取生效)
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ compaction: { enabled: true, reserveTokens: 2048, keepRecentTokens: 500 } }));
  writeFileSync(join(dir, "auth.json"), JSON.stringify({ deepseek: { type: "api_key", key: "k" } }));

  const extEvents = [];
  const extension = { name: "profiler-fixture", factory: (pi) => {
    pi.on("before_provider_request", (e) => { const p = e.payload || {}; extEvents.push({ t: Date.now(), type: e.type, msgCount: (p.messages || []).length }); });
    pi.on("after_provider_response", (e) => extEvents.push({ t: Date.now(), type: e.type, status: e.status }));
  } };
  const loader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, noSkills: true, noPromptTemplates: true, noThemes: true, extensionFactories: [extension] });
  await loader.reload();

  const { session } = await createAgentSession({
    cwd: dir, agentDir: dir, resourceLoader: loader,
    settingsManager: SettingsManager.create(dir, dir),
    model: model(server.baseUrl), thinkingLevel: "off",
  });
  const subEvents = [];
  session.subscribe((e) => {
    if (/compact/i.test(e.type) || ["session_start", "agent_end"].includes(e.type)) {
      subEvents.push({ t: Date.now(), type: e.type, keys: Object.keys(e).filter((k) => k !== "type" && k !== "messages"), reason: e.reason });
    }
  });
  const usage = () => session.getContextUsage?.() ?? null;
  const entriesCount = () => session.sessionManager?.getEntries?.().length ?? -1;
  return { session, subEvents, extEvents, usage, entriesCount };
}

const run = async () => {
  const server = await startMockServer({ scenarios: SCENARIOS });
  const report = {};

  // ---- 场景A: 自动阈值压缩(大 entries 推高投影估算) ----
  {
    server.setScenario("compaction_flow");
    server.setErrorMode(null);
    const dir = mkdtempSync(join(tmpdir(), "cp-auto-"));
    const { session, subEvents, extEvents, usage, entriesCount } = await makeSession(server, dir);
    const before = { usage: usage(), entries: entriesCount() };
    // 三轮注入大文本, 保证切点前有可摘要历史
    for (let i = 0; i < 3; i++) await session.prompt(`第${i + 1}段大文本：${BIG_TEXT} 请回复收到`);
    const mid = { usage: usage(), entries: entriesCount() };
    await session.prompt("继续"); // 此轮响应前应触发自动压缩
    const after = { usage: usage(), entries: entriesCount() };
    report.autoCompaction = {
      before, mid, after,
      compactEvents: subEvents.filter((e) => e.type.includes("compact")),
      providerRequests: extEvents.filter((e) => e.type === "before_provider_request").length,
      entriesShrunk: after.entries < mid.entries,
    };
    await session.abort?.().catch?.(() => {});
  }

  // ---- 场景B: 手动 compact() ----
  {
    server.setScenario("compaction_flow");
    const dir = mkdtempSync(join(tmpdir(), "cp-manual-"));
    const { session, subEvents, extEvents, entriesCount } = await makeSession(server, dir);
    for (let i = 0; i < 3; i++) await session.prompt(`第${i + 1}段大文本：${BIG_TEXT} 请回复OK`);
    const before = entriesCount();
    const result = await session.compact("fixture 手动压缩指令");
    const after = entriesCount();
    report.manualCompaction = {
      before, after,
      compactEvents: subEvents.filter((e) => e.type.includes("compact")),
      resultKeys: result ? Object.keys(result) : null,
      stopReason: result?.message?.stopReason,
      entriesShrunk: after < before,
    };
  }

  // ---- 场景C: 压缩失败与重试 ----
  {
    server.setScenario("compaction_flow");
    const dir = mkdtempSync(join(tmpdir(), "cp-fail-"));
    const { session, subEvents, extEvents } = await makeSession(server, dir);
    for (let i = 0; i < 3; i++) await session.prompt(`第${i + 1}段大文本：${BIG_TEXT} 请回复OK`);
    // 激活错误模式 → 摘要请求 500
    server.setErrorMode(500, "fixture compaction error");
    let failed = false;
    try { await session.compact("fixture 失败注入"); } catch { failed = true; }
    const failEvents = subEvents.filter((e) => /compact/i.test(e.type));
    // 关闭错误 → 重试压缩成功
    server.setErrorMode(null);
    const eventsBeforeRetry = subEvents.length;
    let retriedOk = false;
    try { await session.compact("fixture 重试压缩"); retriedOk = true; } catch {}
    report.compactionFailure = {
      compactThrew: failed,
      failEvents: failEvents.map((e) => ({ type: e.type, reason: e.reason, willRetry: e.willRetry, aborted: e.aborted })),
      retriedOk,
      postRetryEvents: subEvents.slice(eventsBeforeRetry).filter((e) => /compact/i.test(e.type)).length,
    };
  }

  mkdirSync(join(here, "out"), { recursive: true });
  const outPath = join(here, "out", "cli-compaction.json");
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 1));
  await server.close();
  process.exit(0);
};

run().catch((err) => { console.error("CLI COMPACTION FAILED:", err); process.exit(1); });
