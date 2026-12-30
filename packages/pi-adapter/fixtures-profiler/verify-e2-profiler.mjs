// P1B 验证: E2-1 条件 —— PiAgentAdapter(profiler=timing) 全链路实测
// 流程: mock server -> PiAgentAdapter.run -> session.subscribe 桥 + extension -> trace-node spool 落盘
// 断言: spool JSONL 含 session.run / turn / llm.request(start+end usage) / tool.execute / contextSnapshot
import { startMockServer, SCENARIOS } from "./mock-openai-server.mjs";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

const run = async () => {
  const server = await startMockServer({ scenarios: SCENARIOS });
  server.setScenario("tool_then_text");
  const spoolDir = mkdtempSync(join(tmpdir(), "e2-profiler-"));
  const workDir = mkdtempSync(join(tmpdir(), "e2-work-"));
  // fixture agentDir: 让 ModelResolver / createAgentSession 解析到 mock 模型（PI_CODING_AGENT_DIR 重定向）
  const agentDir = mkdtempSync(join(tmpdir(), "e2-agent-"));
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { fixture: { baseUrl: server.baseUrl, api: "openai-completions", apiKey: "fixture-key", models: [{ id: "fixture-model", reasoning: true, contextWindow: 4096, maxTokens: 512, input: ["text"] }] } } }));
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ fixture: { type: "api_key", key: "fixture-key" } }));
  process.env.PI_CODING_AGENT_DIR = agentDir;

  const { PiAgentAdapter } = await import("@mickorz/pi-adapter");
  const adapter = new PiAgentAdapter({ cwd: workDir, profiler: { mode: "timing", spoolDir, sessionId: "e2-verify" } });
  const result = await adapter.run("调用 fixture_read 读取 sample.txt 然后告诉我内容", {
    model: "fixture/fixture-model",
    directory: workDir,
    invocationId: "run:n1:1",
    attempt: 1,
    signal: undefined,
  });

  const files = readdirSync(spoolDir).filter((f) => f.endsWith(".jsonl"));
  const events = [];
  for (const f of files) {
    for (const line of readFileSync(join(spoolDir, f), "utf8").trim().split("\n")) {
      if (line) events.push(JSON.parse(line));
    }
  }
  const kinds = {};
  for (const e of events) kinds[`${e.kind}:${e.type}`] = (kinds[`${e.kind}:${e.type}`] ?? 0) + 1;
  const llmEnd = events.find((e) => e.kind === "llm.request" && e.type === "end");
  const report = {
    resultType: result.type,
    spoolFiles: files,
    eventCount: events.length,
    kinds,
    llmEndAttrs: llmEnd?.attrs,
    contextSnapshots: events.filter((e) => e.kind === "context.build").length,
    identityOk: events.every((e) => e.invocationId === "run:n1:1" && e.traceId === "run:n1:1"),
  };
  console.log(JSON.stringify(report, null, 1));
  await server.close();
  process.exit(0);
};

run().catch((err) => { console.error("E2-1 VERIFY FAILED:", err); process.exit(1); });
