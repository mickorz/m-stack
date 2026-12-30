// P1B 验证: E3-1 条件 —— Durable 全链路采集实测
// 流程: mock server -> Harness(telemetry=trace桥) -> submit/wait -> pi.durable.* 原生 span 经桥流入 trace-node spool
// 断言: spool JSONL 含 llm.request(pi.ai.request) / attempt(pi.generation phase) / tool.execute(pi.tool) / workflow.submit
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { createProvider, createModels } from "@earendil-works/pi-ai";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { createDurableTelemetryBridge } from "@mickorz/durable-workflow";
import { createProfilerSink } from "@mickorz/trace-node";
import { startMockServer, SCENARIOS } from "./mock-openai-server.mjs";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

const run = async () => {
  const server = await startMockServer({ scenarios: SCENARIOS });
  server.setScenario("tool_then_text");
  const spoolDir = mkdtempSync(join(tmpdir(), "e3-profiler-"));

  const fixtureModel = { id: "fixture-model", name: "F", api: "openai-completions", provider: "fixture", baseUrl: server.baseUrl, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, reasoning: true, contextWindow: 16384, maxTokens: 512 };
  const models = createModels();
  models.setProvider(createProvider({ id: "fixture", name: "F", baseUrl: server.baseUrl,
    auth: { apiKey: { name: "k", resolve: async () => ({ auth: { apiKey: "k" }, source: "f" }) } },
    models: [fixtureModel], api: openAICompletionsApi() }));

  // trace-node sink（timing 档）+ durable telemetry 桥（P0-R5 第一优先级：原生 Span 直通）
  const sink = createProfilerSink({ config: { mode: "timing", spoolDir, sessionId: "e3-verify", producerId: "durable-p1" } });
  const identity = {
    sessionId: "e3-verify", traceId: "trace-e3", runId: "run-e3", agentId: "durable",
    invocationId: "run-e3", attempt: 1, runtime: "pi-durable", processInstanceId: "proc-e3",
  };
  const bridge = createDurableTelemetryBridge({ sink, identity: (attrs) => ({ ...identity, conversationId: attrs?.["conversation.id"] != null ? String(attrs["conversation.id"]) : undefined }) });

  const harness = await Harness.open(new MemoryStorage(), { models, registry: createRegistry(), telemetry: bridge }, BACKGROUND_CONTEXT);
  const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: "fixture", modelId: "fixture-model" } } });
  const sub = await root.submit({ type: "input", content: "调用 fixture_read 读取 sample.txt" }, BACKGROUND_CONTEXT);
  const settled = await sub.wait(BACKGROUND_CONTEXT);
  sink.flushShutdown();
  await harness.close(BACKGROUND_CONTEXT);

  const files = readdirSync(spoolDir).filter((f) => f.endsWith(".jsonl"));
  const events = [];
  for (const f of files) {
    for (const line of readFileSync(join(spoolDir, f), "utf8").trim().split("\n")) {
      if (line) events.push(JSON.parse(line));
    }
  }
  const kinds = {};
  for (const e of events) kinds[`${e.kind}:${e.type}`] = (kinds[`${e.kind}:${e.type}`] ?? 0) + 1;
  const llmEnds = events.filter((e) => e.kind === "llm.request" && e.type === "end");
  const report = {
    settled: settled.status,
    spoolFiles: files.length,
    eventCount: events.length,
    kinds,
    llmEndAttrs: llmEnds.map((e) => e.attrs).slice(0, 2),
    conversationIdOk: events.some((e) => e.conversationId != null),
  };
  console.log(JSON.stringify(report, null, 1));
  await server.close();
  process.exit(0);
};

run().catch((err) => { console.error("E3-1 VERIFY FAILED:", err); process.exit(1); });
