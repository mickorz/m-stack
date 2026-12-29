// P0-4 Durable 动态验证: Harness.open(MemoryStorage) + InMemoryTelemetryContext + fixture provider
// 目标: 捕获 pi.durable.* 原生 telemetry span 的真实载荷/顺序/配对证据
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { createProvider, createModels } from "@earendil-works/pi-ai";
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
import { AssistantEntry, createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { startMockServer, SCENARIOS } from "./mock-openai-server.mjs";
import { writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

const run = async () => {
  const server = await startMockServer({ scenarios: SCENARIOS });
  server.setScenario("tool_then_text");

  // fixture provider: 照 deepseek 样板, baseUrl 指向 mock server
  const fixtureModel = {
    id: "fixture-model", name: "Fixture Model", api: "openai-completions", provider: "fixture",
    baseUrl: server.baseUrl, input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reasoning: true, contextWindow: 4096, maxTokens: 512,
  };
  const provider = createProvider({
    id: "fixture",
    name: "Fixture",
    baseUrl: server.baseUrl,
    auth: { apiKey: { name: "fixture key", resolve: async () => ({ auth: { apiKey: "fixture-key" }, source: "fixture" }) } },
    models: [fixtureModel],
    api: openAICompletionsApi(),
  });

  const models = createModels();
  models.setProvider(provider);

  const telemetry = new InMemoryTelemetryContext();
  const registry = createRegistry();
  const harness = await Harness.open(new MemoryStorage(), { models, registry, telemetry }, BACKGROUND_CONTEXT);
  const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: "fixture", modelId: "fixture-model" } } });

  const t0 = Date.now();
  const submission = await root.submit({ type: "input", content: "读取 sample.txt 并告诉我内容" }, BACKGROUND_CONTEXT);
  const settled = await submission.wait(BACKGROUND_CONTEXT);
  const wallMs = Date.now() - t0;

  let answerSummary = null;
  if (settled.status === "done" && settled.type === "input") {
    const answer = await root.commit((tx) => tx.entry(AssistantEntry, settled.answer), BACKGROUND_CONTEXT);
    answerSummary = { stopReason: answer?.model?.[0]?.stopReason, usage: answer?.model?.[0]?.usage, contentBlocks: answer?.model?.[0]?.content?.map((c) => c.type) };
  } else {
    answerSummary = { settledStatus: settled.status, settledType: settled.type };
  }

  const spans = telemetry.getSpans();
  const evidence = {
    wallMs,
    settled: settled.status,
    answerSummary,
    spanCount: spans.length,
    spans: spans.map((s) => ({ name: s.name, traceId: s.traceId, spanId: s.spanId, parent: s.parentSpanId, start: s.startUnixNs ?? s.start, end: s.endUnixNs ?? s.end, status: s.status, attrs: s.attributes })),
  };
  mkdirSync(join(here, "out"), { recursive: true });
  const outPath = join(here, "out", "durable-telemetry-spans.json");
  writeFileSync(outPath, JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify({ wallMs, settled: settled.status, spanCount: evidence.spanCount, spanNames: spans.map((s) => s.name), outPath }, null, 1));
  await harness.close(BACKGROUND_CONTEXT);
  await server.close();
  process.exit(0);
};

run().catch((err) => { console.error("DURABLE CAPTURE FAILED:", err); process.exit(1); });
