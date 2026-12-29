// P0-3 CLI 动态验证: 用 createAgentSession + session.subscribe 捕获完整事件流
// 用法: node capture-cli-events.mjs <scenario> [outName]
// 场景: tool_then_text(工具+thinking+usage) | error(HTTP异常) | baseline_short
import { createAgentSession } from "@earendil-works/pi-coding-agent";
import { startMockServer, SCENARIOS } from "./mock-openai-server.mjs";
import { writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scenario = process.argv[2] || "tool_then_text";
const outName = process.argv[3] || `cli-events-${scenario}`;

// 事件捕获器: 记录顺序、墙钟、事件名与脱敏后的关键载荷
const captured = [];
let seqNo = 0;
function capture(event) {
  seqNo += 1;
  const entry = { seq: seqNo, t: Date.now(), type: event.type };
  // 关键载荷摘要(不含正文, metadata-only 原则)
  const e = event;
  if (e.type === "message_update" && e.message) entry.reasoning = e.message.delta?.reasoning_content != null ? "reasoning_delta" : undefined;
  if (e.type === "message_start" || e.type === "message_end" || e.type === "message_update") {
    const am = e.message?.assistantMessage;
    if (am) { entry.stopReason = am.stopReason; if (am.errorMessage) entry.errorMessage = am.errorMessage; if (am.usage) entry.usage = am.usage; entry.durationMs = am.durationMs; }
    if (e.message?.delta) entry.deltaKeys = Object.keys(e.message.delta);
  }
  if (e.type === "auto_retry_start" || e.type === "auto_retry_end") entry.keys = Object.keys(e);
  if (e.type?.startsWith("tool_execution")) { entry.toolName = e.toolName; entry.toolCallId = e.toolCallId; }
  if (e.type === "before_provider_request") entry.payloadKeys = Object.keys(e);
  if (e.type === "agent_start" || e.type === "agent_end") entry.agentKeys = Object.keys(e);
  if (e.type === "session_before_compact" || e.type === "session_compact" || e.type === "session_compact_failed") entry.compactKeys = Object.keys(e);
  captured.push(entry);
}

function fixtureModel(baseUrl) {
  return {
    id: "fixture-model",
    name: "Fixture Model",
    api: "openai-completions",
    provider: "deepseek",
    baseUrl,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reasoning: true,
    contextWindow: 4096,
    maxTokens: 512,
    headers: { authorization: "Bearer fixture-key" },
  };
}

const run = async () => {
  const server = await startMockServer({ scenarios: SCENARIOS });
  server.setScenario(scenario === "error" ? "baseline_short" : scenario);
  if (scenario === "error") server.setErrorMode(500, "fixture forced error");

  const workDir = join(tmpdir(), `profiler-p0-${Date.now()}`);
  mkdirSync(workDir, { recursive: true });
  // 给 fixture-provider 注册凭证, 绕过 ModelRuntime 的 auth 检查(mock server 不校验 key)
  writeFileSync(join(workDir, "auth.json"), JSON.stringify({ "deepseek": { type: "api_key", key: "fixture-key" } }));

  const { session } = await createAgentSession({
    cwd: workDir,
    agentDir: workDir,
    model: fixtureModel(server.baseUrl),
    thinkingLevel: "off",
    customTools: [
      {
        name: "fixture_read",
        label: "fixture_read",
        description: "fixture tool that returns file content",
        parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
        execute: async (_toolCtx, { path }) => ({ output: `fixture content of ${path}`, details: { bytes: 24 } }),
      },
    ],
  });

  const t0 = Date.now();
  const unsubscribe = session.subscribe(capture);

  let promptResult;
  try {
    promptResult = await session.prompt("读取 sample.txt 并告诉我内容");
  } catch (err) {
    promptResult = { threw: String(err && err.message || err) };
  }
  const wallMs = Date.now() - t0;
  unsubscribe();

  // 证据落盘
  const evidence = {
    scenario,
    wallMs,
    promptResult,
    eventCount: captured.length,
    eventOrder: captured.map((c) => c.type),
    events: captured,
    serverRequests: server.state.requests.map((r) => ({ ts: r.ts, auth: r.auth, model: r.body?.model, msgCount: r.body?.messages?.length, tools: r.body?.tools?.map((t) => t.function?.name) })),
  };
  mkdirSync(join(import.meta.dirname, "out"), { recursive: true });
  const outPath = join(import.meta.dirname, "out", `${outName}.json`);
  writeFileSync(outPath, JSON.stringify(evidence, null, 2));

  // 摘要
  console.log(JSON.stringify({
    scenario, wallMs, eventCount: evidence.eventCount,
    eventOrder: evidence.eventOrder,
    promptResult,
    serverRequestCount: evidence.serverRequests.length,
    outPath,
  }, null, 1));
  await server.close();
};

run().catch((err) => { console.error("CAPTURE FAILED:", err); process.exit(1); });
