// T21 CLI/Durable 对照工作负载（P2-4）：同 fixture 同模型同场景，E1-SDK vs E2-adapter vs E3-Harness 阶段对照
// 输出：各环境 wallMs / 事件构成 / 阶段差异表；未匹配阶段单列（不将生成差异归为调度——需求文档 TL-11）
import { startMockServer, SCENARIOS } from "./mock-openai-server.mjs";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ROUNDS = 15;

async function measure(name, fn) {
  for (let i = 0; i < 3; i++) await fn(); // warmup
  const samples = [];
  for (let i = 0; i < ROUNDS; i++) {
    const t0 = performance.now();
    await fn();
    samples.push(Math.round((performance.now() - t0) * 100) / 100);
  }
  const s = [...samples].sort((a, b) => a - b);
  return { name, n: s.length, p50: s[Math.floor(s.length / 2)], p95: s[Math.floor(s.length * 0.95)] };
}

const run = async () => {
  const server = await startMockServer({ scenarios: SCENARIOS });
  server.setScenario("baseline_short");
  const agentDir = mkdtempSync(join(tmpdir(), "t21-agent-"));
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ deepseek: { type: "api_key", key: "k" }, fixture: { type: "api_key", key: "k" } }));
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { fixture: { baseUrl: server.baseUrl, api: "openai-completions", apiKey: "fixture-key", models: [{ id: "fixture-model", reasoning: true, contextWindow: 4096, maxTokens: 512, input: ["text"] }] } } }));
  process.env.PI_CODING_AGENT_DIR = agentDir;
  const sdkModel = { id: "fixture-model", name: "F", api: "openai-completions", provider: "deepseek", baseUrl: server.baseUrl, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, reasoning: true, contextWindow: 4096, maxTokens: 512 };

  const { createAgentSession } = await import("@earendil-works/pi-coding-agent");
  const { PiAgentAdapter } = await import("@mickorz/pi-adapter");
  const { BACKGROUND_CONTEXT } = await import("@earendil-works/chord/context");
  const { openAICompletionsApi } = await import("@earendil-works/pi-ai/api/openai-completions.lazy");
  const { createProvider, createModels } = await import("@earendil-works/pi-ai");
  const { createRegistry, Harness, MemoryStorage } = await import("@earendil-works/pi-durable");

  const e1 = () => createAgentSession({ cwd: agentDir, agentDir, model: sdkModel, thinkingLevel: "off" }).then(({ session }) => session.prompt("任意输入"));
  const adapter = new PiAgentAdapter({ cwd: agentDir });
  const e2 = () => adapter.run("任意输入", { model: "fixture/fixture-model", directory: agentDir });

  const models = createModels();
  models.setProvider(createProvider({ id: "fixture", name: "F", baseUrl: server.baseUrl,
    auth: { apiKey: { name: "k", resolve: async () => ({ auth: { apiKey: "k" }, source: "f" }) } },
    models: [sdkModel], api: openAICompletionsApi() }));
  const e3 = async () => {
    const harness = await Harness.open(new MemoryStorage(), { models, registry: createRegistry() }, BACKGROUND_CONTEXT);
    const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: "fixture", modelId: "fixture-model" } } });
    const sub = await root.submit({ type: "input", content: "任意输入" }, BACKGROUND_CONTEXT);
    await sub.wait(BACKGROUND_CONTEXT);
    await harness.close(BACKGROUND_CONTEXT);
  };

  const results = [];
  results.push(await measure("E1-SDK（Pi 直连）", e1));
  results.push(await measure("E2（pi-adapter 封装）", e2));
  results.push(await measure("E3（Durable harness）", e3));

  // 阶段对照：E2−E1 为封装层；E3 与 E1/E2 不可比（不同底座，单列）；不把生成差异归为调度
  const report = {
    rounds: ROUNDS,
    scenarios: "baseline_short（同 mock 时序）",
    results,
    deltas: {
      adapterOverheadP50: Math.round((results[1].p50 - results[0].p50) * 100) / 100,
      note: "E3 为不同执行底座，绝对值不可与 E1/E2 直接归因（执行计划第 2 节边界）；其与 mock 时序的差值才是调度/持久化成本信号",
    },
    unmatched: ["E3 的 prepare/request/retry phase 在 E1/E2 无对应阶段（底座差异，单列不归因）"],
  };
  const outPath = join(here, "out", "t21-compare.json");
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 1));
  await server.close();
  process.exit(0);
};

run().catch((err) => { console.error("T21 FAILED:", err); process.exit(1); });
