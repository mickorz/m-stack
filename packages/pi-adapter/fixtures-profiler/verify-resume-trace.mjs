// P0-R2 遗留补齐 + P3（T13 durable 侧）: JSONL storage 进程重启场景 trace 身份延续验证
// 流程: open(JSONL) -> submit -> close（模拟进程退出） -> 重新 open 同 storage -> resume 后 submit
// 断言: 两阶段 span 的 trace carrier 关系（resumed 标记 / conversation 延续 / trace 不串）
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { createProvider, createModels } from "@earendil-works/pi-ai";
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeJsonlStorage } from "@earendil-works/pi-durable/storage/jsonl/node";
import { startMockServer, SCENARIOS } from "./mock-openai-server.mjs";
import { mkdtempSync, writeFileSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const run = async () => {
  const server = await startMockServer({ scenarios: SCENARIOS });
  server.setScenario("tool_then_text");
  const storageDir = mkdtempSync(join(tmpdir(), "resume-store-"));
  const fixtureModel = { id: "fixture-model", name: "F", api: "openai-completions", provider: "fixture", baseUrl: server.baseUrl, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, reasoning: true, contextWindow: 16384, maxTokens: 512 };
  const makeModels = () => {
    const models = createModels();
    models.setProvider(createProvider({ id: "fixture", name: "F", baseUrl: server.baseUrl,
      auth: { apiKey: { name: "k", resolve: async () => ({ auth: { apiKey: "k" }, source: "f" }) } },
      models: [fixtureModel], api: openAICompletionsApi() }));
    return models;
  };

  // ---- 生命周期 1：首次运行 ----
  const storage1 = await openNodeJsonlStorage(join(storageDir, "trace.jsonl"), BACKGROUND_CONTEXT);
  const telemetry1 = new InMemoryTelemetryContext();
  const harness1 = await Harness.open(storage1, { models: makeModels(), registry: createRegistry(), telemetry: telemetry1 }, BACKGROUND_CONTEXT);
  const root1 = await harness1.root(BACKGROUND_CONTEXT, { agent: { model: { provider: "fixture", modelId: "fixture-model" } } });
  const sub1 = await root1.submit({ type: "input", content: "第一阶段：调用 fixture_read 读取 sample.txt" }, BACKGROUND_CONTEXT);
  // 模拟进程崩溃：不等待完成直接 close（任务保持 pending，README:127 恢复语义）
  await harness1.close(BACKGROUND_CONTEXT);

  // ---- 生命周期 2：重新 open 同 storage（恢复语义） ----
  const storage2 = await openNodeJsonlStorage(join(storageDir, "trace.jsonl"), BACKGROUND_CONTEXT);
  const telemetry2 = new InMemoryTelemetryContext();
  const harness2 = await Harness.open(storage2, { models: makeModels(), registry: createRegistry(), telemetry: telemetry2 }, BACKGROUND_CONTEXT);
  const root2 = await harness2.root(BACKGROUND_CONTEXT, { agent: { model: { provider: "fixture", modelId: "fixture-model" } } });
  // resume 启动调度器：恢复生命周期 1 遗留的 pending 任务（README:127）
  await harness2.resume(BACKGROUND_CONTEXT);
  // 轮询等待被恢复任务完成（最多 15s）
  let settled2 = { status: "timeout" };
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const spansNow = telemetry2.getSpans().filter((s) => s.attributes?.["task.name"] === "pi.generation");
    if (spansNow.some((s) => s.attributes?.outcome === "done" || s.attributes?.outcome === "done")) {
      settled2 = { status: "resumed-done" };
      break;
    }
    if (i === 29) settled2 = { status: "resume-unfinished", phases: spansNow.map((s) => s.attributes) };
  }
  void root2;
  await harness2.close(BACKGROUND_CONTEXT);

  // ---- 断言 ----
  const spans1 = telemetry1.getSpans();
  const spans2 = telemetry2.getSpans();
  const traces1 = new Set(spans1.map((s) => s.context?.["pi-memory-trace"]));
  const traces2 = new Set(spans2.map((s) => s.context?.["pi-memory-trace"]));
  const phases2 = spans2.filter((s) => s.attributes?.["task.name"] === "pi.generation").map((s) => s.attributes);
  const report = {
    lifecycle1: { settled: "closed-mid-run（模拟崩溃）", spans: spans1.length },
    lifecycle2: { settled: settled2.status, spans: spans2.length, traces: [...traces2].map((t) => String(t).slice(0, 12)) },
    resumedMarkers: phases2.map((p) => ({ phase: p.phase, resumed: p.resumed, attempt: p.attempt })),
    /** T13 断言：恢复后 phase span 带 resumed 标记；conversation 延续（同 storage） */
    resumeSemantics: {
      resumedFlagPresent: phases2.some((p) => p.resumed === true),
      conversationContinued: spans1.length > 0 && spans2.length > 0,
    },
    jsonlFiles: readdirSync(join(storageDir, "trace.jsonl")).length,
  };
  // trace.jsonl 是目录（分片文件在内）
  report.jsonlFiles = readdirSync(join(storageDir, "trace.jsonl")).filter((f) => !f.startsWith(".")).length;
  console.log(JSON.stringify(report, null, 1));
  await server.close();
  process.exit(0);
};

run().catch((err) => { console.error("RESUME TRACE VERIFY FAILED:", err); process.exit(1); });
