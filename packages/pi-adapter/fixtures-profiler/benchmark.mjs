// P0-5 性能基线: E1(三条件) / E2 / E3(三微基准) × warmup 5 + 测 30
// 用法: node benchmark.mjs [rounds]
// 口径: 每次全新 session, wallMs = prompt 完成墙钟; baseline_short 场景 deterministic
import { createAgentSession, DefaultResourceLoader } from "@earendil-works/pi-coding-agent";
import { PiAgentAdapter } from "@mickorz/pi-adapter";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { createProvider, createModels } from "@earendil-works/pi-ai";
import { InMemoryTelemetryContext, NOOP_TELEMETRY_CONTEXT } from "@earendil-works/pi-telemetry";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { startMockServer, SCENARIOS } from "./mock-openai-server.mjs";
import { writeFileSync, mkdirSync, mkdtempSync, writeFileSync as wf } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const rounds = Math.max(10, Number(process.argv[2] || 30));
const warmups = 5;

// fixture agentDir: models.json + auth.json, 供 E1/E2 的 ModelRuntime 解析 fixture 模型
function makeAgentDir(baseUrl) {
  const dir = mkdtempSync(join(tmpdir(), "bench-agent-"));
  wf(join(dir, "models.json"), JSON.stringify({
    providers: {
      fixture: {
        baseUrl, api: "openai-completions", apiKey: "fixture-key",
        models: [{ id: "fixture-model", reasoning: true, contextWindow: 4096, maxTokens: 512, input: ["text"] }],
      },
    },
  }));
  wf(join(dir, "auth.json"), JSON.stringify({ fixture: { type: "api_key", key: "fixture-key" } }));
  return dir;
}

// E1 的 extension 形态: no-op(注册全部请求级 handler 空实现) / 内存 collector(全事件入数组)
const noopExtension = { name: "bench-noop", factory: (pi) => {
  for (const evt of ["before_provider_headers", "before_provider_request", "after_provider_response", "provider_stream_event", "turn_start", "turn_end", "tool_execution_start", "tool_execution_end"]) pi.on(evt, () => {});
} };
// 注意: extension handler 必须显式不返回值(undefined), 返回非 undefined 会被当作事件处理结果(如替换 payload)引发重试
const collectorExtension = { name: "bench-collector", factory: (pi) => {
  const store = [];
  for (const evt of ["before_provider_headers", "before_provider_request", "after_provider_response", "provider_stream_event", "turn_start", "turn_end", "tool_execution_start", "tool_execution_end"]) {
    pi.on(evt, (e) => { store.push({ t: performance.now(), type: e.type, payload: JSON.stringify(e).length }); });
  }
} };

const sessionModel = (baseUrl) => ({
  id: "fixture-model", name: "Fixture Model", api: "openai-completions", provider: "fixture", baseUrl,
  input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, reasoning: true, contextWindow: 4096, maxTokens: 512,
});

// ---- 条件实现: 每次调用 = 一次完整"提交并等待回答" ----

async function e1Run(baseUrl, agentDir, extension) {
  const opts = { cwd: agentDir, agentDir, model: sessionModel(baseUrl), thinkingLevel: "off" };
  if (extension) {
    const loader = new DefaultResourceLoader({ cwd: agentDir, agentDir, noSkills: true, noPromptTemplates: true, noThemes: true, extensionFactories: [extension] });
    await loader.reload();
    opts.resourceLoader = loader;
  }
  const { session } = await createAgentSession(opts);
  await session.prompt("任意输入");
}

async function e2Run(baseUrl, agentDir) {
  process.env.PI_CODING_AGENT_DIR = agentDir;
  const adapter = new PiAgentAdapter({ cwd: agentDir });
  await adapter.run("任意输入", { model: "fixture/fixture-model", directory: agentDir });
}

async function makeHarness(server, telemetrySetting) {
  const fixtureModel = sessionModel(server.baseUrl);
  const models = createModels();
  models.setProvider(createProvider({
    id: "fixture", name: "Fixture", baseUrl: server.baseUrl,
    auth: { apiKey: { name: "k", resolve: async () => ({ auth: { apiKey: "k" }, source: "f" }) } },
    models: [fixtureModel], api: openAICompletionsApi(),
  }));
  const opts = { models, registry: createRegistry() };
  if (telemetrySetting === "noop") opts.telemetry = NOOP_TELEMETRY_CONTEXT;
  if (telemetrySetting === "memory") opts.telemetry = new InMemoryTelemetryContext();
  const harness = await Harness.open(new MemoryStorage(), opts, BACKGROUND_CONTEXT);
  const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: "fixture", modelId: "fixture-model" } } });
  return { harness, root };
}

async function e3Run(server, telemetrySetting) {
  const { harness, root } = await makeHarness(server, telemetrySetting);
  const sub = await root.submit({ type: "input", content: "任意输入" }, BACKGROUND_CONTEXT);
  await sub.wait(BACKGROUND_CONTEXT);
  await harness.close(BACKGROUND_CONTEXT);
}

// ---- 统计 ----
function stats(samples) {
  const s = [...samples].sort((a, b) => a - b);
  const p = (q) => s[Math.min(s.length - 1, Math.floor(q * s.length))];
  return { n: s.length, min: s[0], p50: p(0.5), p95: p(0.95), mean: Math.round(s.reduce((a, b) => a + b, 0) / s.length * 100) / 100 };
}

const run = async () => {
  const server = await startMockServer({ scenarios: SCENARIOS });
  server.setScenario("baseline_short");
  const agentDir = makeAgentDir(server.baseUrl);

  const conditions = [
    { id: "E1-0", label: "CLI SDK直跑 无extension", fn: () => e1Run(server.baseUrl, agentDir, null) },
    { id: "E1-1", label: "CLI + no-op extension", fn: () => e1Run(server.baseUrl, agentDir, noopExtension) },
    { id: "E1-2", label: "CLI + 内存collector extension", fn: () => e1Run(server.baseUrl, agentDir, collectorExtension) },
    { id: "E2-0", label: "PiAgentAdapter封装 off", fn: () => e2Run(server.baseUrl, agentDir) },
    { id: "E3-0", label: "Durable telemetry内置no-op", fn: () => e3Run(server, "off") },
    { id: "E3-1", label: "Durable + NOOP_TELEMETRY_CONTEXT", fn: () => e3Run(server, "noop") },
    { id: "E3-2", label: "Durable + InMemoryTelemetryContext", fn: () => e3Run(server, "memory") },
  ];

  const results = {};
  for (const c of conditions) {
    try {
      for (let i = 0; i < warmups; i++) await c.fn();
      const samples = [];
      for (let i = 0; i < rounds; i++) {
        const t0 = performance.now();
        await c.fn();
        samples.push(Math.round((performance.now() - t0) * 100) / 100);
      }
      results[c.id] = { label: c.label, ...stats(samples) };
      console.error(`[done] ${c.id} ${c.label}: p50=${results[c.id].p50}ms p95=${results[c.id].p95}ms`);
    } catch (err) {
      results[c.id] = { label: c.label, error: String(err && err.message || err).slice(0, 200) };
      console.error(`[fail] ${c.id}: ${results[c.id].error}`);
    }
  }

  // 开销归因: 相对各组基准
  const summary = {
    generatedAt: new Date().toISOString(),
    rounds, warmups,
    raw: results,
    derived: {
      extensionOverheadP50: results["E1-0"]?.p50 != null && results["E1-1"]?.p50 != null ? results["E1-1"].p50 - results["E1-0"].p50 : null,
      collectorOverheadP50: results["E1-0"]?.p50 != null && results["E1-2"]?.p50 != null ? results["E1-2"].p50 - results["E1-0"].p50 : null,
      adapterOverheadP50: results["E1-0"]?.p50 != null && results["E2-0"]?.p50 != null ? results["E2-0"].p50 - results["E1-0"].p50 : null,
      durableVsCliP50: results["E1-0"]?.p50 != null && results["E3-0"]?.p50 != null ? results["E3-0"].p50 - results["E1-0"].p50 : null,
      durableTelemetryNoopOverheadP50: results["E3-0"]?.p50 != null && results["E3-1"]?.p50 != null ? results["E3-1"].p50 - results["E3-0"].p50 : null,
      durableTelemetryMemoryOverheadP50: results["E3-0"]?.p50 != null && results["E3-2"]?.p50 != null ? results["E3-2"].p50 - results["E3-0"].p50 : null,
    },
  };
  mkdirSync(join(here, "out"), { recursive: true });
  const outPath = join(here, "out", "benchmark-results.json");
  writeFileSync(outPath, JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({ derived: summary.derived, outPath }, null, 1));
  await server.close();
  process.exit(0);
};

run().catch((err) => { console.error("BENCH FAILED:", err); process.exit(1); });
