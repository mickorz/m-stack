// P0-R3 durable 完整执行路径基线: JSONL 生产等价持久化存储(替代 MemoryStorage)
// 口径: E3-JSONL; 与 E3-Heap(MemoryStorage) 对比得出持久化开销
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { createProvider, createModels } from "@earendil-works/pi-ai";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeJsonlStorage } from "@earendil-works/pi-durable/storage/jsonl/node";
import { startMockServer, SCENARIOS } from "./mock-openai-server.mjs";
import { writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

async function e3Run(server, storageDir, useJsonl) {
  const fixtureModel = {
    id: "fixture-model", name: "F", api: "openai-completions", provider: "fixture", baseUrl: server.baseUrl,
    input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, reasoning: true, contextWindow: 4096, maxTokens: 512,
  };
  const models = createModels();
  models.setProvider(createProvider({
    id: "fixture", name: "F", baseUrl: server.baseUrl,
    auth: { apiKey: { name: "k", resolve: async () => ({ auth: { apiKey: "k" }, source: "f" }) } },
    models: [fixtureModel], api: openAICompletionsApi(),
  }));
  const storage = useJsonl ? await openNodeJsonlStorage(storageDir, BACKGROUND_CONTEXT) : undefined;
  // storage 未传时 Harness.open 需要 storage 参数——回退 dynamic import MemoryStorage 保持口径独立
  const { MemoryStorage } = await import("@earendil-works/pi-durable");
  const harness = await Harness.open(storage ?? new MemoryStorage(), { models, registry: createRegistry() }, BACKGROUND_CONTEXT);
  const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: "fixture", modelId: "fixture-model" } } });
  const t0 = performance.now();
  const sub = await root.submit({ type: "input", content: "任意输入" }, BACKGROUND_CONTEXT);
  await sub.wait(BACKGROUND_CONTEXT);
  const wallMs = Math.round((performance.now() - t0) * 100) / 100;
  await harness.close(BACKGROUND_CONTEXT);
  return wallMs;
}

const run = async () => {
  const server = await startMockServer({ scenarios: SCENARIOS });
  server.setScenario("baseline_short");
  const rounds = 30;
  const out = {};

  for (const [key, useJsonl] of [["E3-Heap(MemoryStorage)", false], ["E3-JSONL(生产等价存储)", true]]) {
    const dir = mkdtempSync(join(tmpdir(), "e3-jsonl-"));
    for (let i = 0; i < 5; i++) await e3Run(server, dir, useJsonl); // warmup
    const samples = [];
    for (let i = 0; i < rounds; i++) samples.push(await e3Run(server, dir, useJsonl));
    const s = [...samples].sort((a, b) => a - b);
    out[key] = { n: s.length, min: s[0], p50: s[Math.floor(s.length * 0.5)], p95: s[Math.floor(s.length * 0.95)] };
    console.error(`[done] ${key}: p50=${out[key].p50}ms`);
    if (useJsonl) { try { rmSync(dir, { recursive: true, force: true }); } catch {} }
  }

  const derived = { jsonlOverheadP50: out["E3-JSONL(生产等价存储)"].p50 - out["E3-Heap(MemoryStorage)"].p50 };
  mkdirSync(join(here, "out"), { recursive: true });
  writeFileSync(join(here, "out", "e3-jsonl-baseline.json"), JSON.stringify({ rounds, raw: out, derived }, null, 2));
  console.log(JSON.stringify({ raw: out, derived }, null, 1));
  await server.close();
  process.exit(0);
};

run().catch((err) => { console.error("E3 JSONL BASELINE FAILED:", err); process.exit(1); });
