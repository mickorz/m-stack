// P0-R4 冷热路径分离 + 双轮重复实验
// 冷: 每样本全新 session / harness; 热: 同 session(或 harness) 连续多轮
// 双轮: 完整实验重复 Round A / Round B, 对比 p50 差异评估噪声
import { createAgentSession } from "@earendil-works/pi-coding-agent";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { createProvider, createModels } from "@earendil-works/pi-ai";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { startMockServer, SCENARIOS } from "./mock-openai-server.mjs";
import { writeFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const N = 30;

const sdkModel = (baseUrl) => ({
  id: "fixture-model", name: "F", api: "openai-completions", provider: "deepseek", baseUrl,
  input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, reasoning: true, contextWindow: 4096, maxTokens: 512,
});

function stats(samples) {
  const s = [...samples].sort((a, b) => a - b);
  const p = (q) => s[Math.min(s.length - 1, Math.floor(q * s.length))];
  return { n: s.length, min: s[0], p50: p(0.5), p95: p(0.95) };
}

const run = async () => {
  const server = await startMockServer({ scenarios: SCENARIOS });
  server.setScenario("baseline_short");
  const agentDir = mkdtempSync(join(tmpdir(), "r4-agent-"));
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ deepseek: { type: "api_key", key: "k" } }));
  const models = createModels();
  models.setProvider(createProvider({
    id: "fixture", name: "F", baseUrl: server.baseUrl,
    auth: { apiKey: { name: "k", resolve: async () => ({ auth: { apiKey: "k" }, source: "f" }) } },
    models: [sdkModel(server.baseUrl)], api: openAICompletionsApi(),
  }));

  const e1Cold = async () => {
    const { session } = await createAgentSession({ cwd: agentDir, agentDir, model: sdkModel(server.baseUrl), thinkingLevel: "off" });
    await session.prompt("任意输入");
  };
  const { session: e1Session } = await createAgentSession({ cwd: agentDir, agentDir, model: sdkModel(server.baseUrl), thinkingLevel: "off" });
  const e1Hot = async () => { await e1Session.prompt("任意输入"); };

  const makeHarness = async () => {
    const harness = await Harness.open(new MemoryStorage(), { models, registry: createRegistry() }, BACKGROUND_CONTEXT);
    const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: "fixture", modelId: "fixture-model" } } });
    return { harness, root };
  };
  const e3Cold = async () => {
    const { harness, root } = await makeHarness();
    const sub = await root.submit({ type: "input", content: "任意输入" }, BACKGROUND_CONTEXT);
    await sub.wait(BACKGROUND_CONTEXT);
    await harness.close(BACKGROUND_CONTEXT);
  };
  const e3Session = await makeHarness();
  const e3Hot = async () => {
    const sub = await e3Session.root.submit({ type: "input", content: "任意输入" }, BACKGROUND_CONTEXT);
    await sub.wait(BACKGROUND_CONTEXT);
  };

  const conditions = { "E1-SDK-冷(新session)": e1Cold, "E1-SDK-热(同session)": e1Hot, "E3-Heap-冷(新harness)": e3Cold, "E3-Heap-热(同harness)": e3Hot };
  const report = { rounds: {} };
  for (const round of ["A", "B"]) {
    const r = {};
    for (const [name, fn] of Object.entries(conditions)) {
      for (let i = 0; i < 3; i++) await fn(); // warmup
      const samples = [];
      for (let i = 0; i < N; i++) {
        const t0 = performance.now();
        await fn();
        samples.push(Math.round((performance.now() - t0) * 100) / 100);
      }
      r[name] = stats(samples);
    }
    report.rounds[round] = r;
    console.error(`[round ${round}] ` + Object.entries(r).map(([k, v]) => `${k}: p50=${v.p50}`).join(" | "));
  }

  // 双轮噪声: 各条件 Round A vs B 的 p50 差与差率
  report.noise = Object.keys(conditions).map((name) => {
    const a = report.rounds.A[name].p50, b = report.rounds.B[name].p50;
    return { condition: name, p50A: a, p50B: b, delta: Math.round((b - a) * 100) / 100, deltaPct: Math.round((b - a) / a * 10000) / 100 };
  });
  // 冷热差
  report.coldHotDelta = {};
  for (const base of ["E1-SDK", "E3-Heap"]) {
    const cold = report.rounds.A[`${base}-冷(新session)`] || report.rounds.A[`${base}-冷(新harness)`];
    const hot = report.rounds.A[`${base}-热(同session)`] || report.rounds.A[`${base}-热(同harness)`];
    report.coldHotDelta[base] = { coldP50: cold.p50, hotP50: hot.p50, hotSaving: Math.round((cold.p50 - hot.p50) * 100) / 100 };
  }

  mkdirSync(join(here, "out"), { recursive: true });
  writeFileSync(join(here, "out", "r4-coldhot-dualround.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ noise: report.noise, coldHotDelta: report.coldHotDelta }, null, 1));
  await e3Session.harness.close(BACKGROUND_CONTEXT);
  await server.close();
  process.exit(0);
};

run().catch((err) => { console.error("R4 FAILED:", err); process.exit(1); });
