// P0-R1 Durable 压缩动态验证
// 场景: 自动阈值压缩(真实 entries 估算) / CompactionHooks 提供 summary / hook throw 失败 / 压缩后继续生成
// 观测: InMemoryTelemetryContext 捕获压缩 span/phase 与 outcome
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { createProvider, createModels } from "@earendil-works/pi-ai";
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
import { CompactionTask, createRegistry, defineExtension, hook, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { startMockServer, SCENARIOS } from "./mock-openai-server.mjs";
import { writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const BIG_TEXT = "上下文填充内容。".repeat(6000); // 每段约 21KB 中文

// 压缩流程场景: 与 cli-compaction.mjs 同款(短回复, 供摘要与继续生成)
SCENARIOS.compaction_flow = {
  delay: { firstTokenMs: 5, chunkGapMs: 0 },
  responses: [
    [{ type: "role" }, { type: "content", text: "已收到大文本。" }, { type: "finish", reason: "stop", usage: { prompt_tokens: 5200, completion_tokens: 8, total_tokens: 5208 } }],
    [{ type: "role" }, { type: "content", text: "（fixture 压缩摘要）" }, { type: "finish", reason: "stop", usage: { prompt_tokens: 5100, completion_tokens: 30, total_tokens: 5130 } }],
  ],
};

async function runScenario(mode /* ok | fail | fail2 */) {
  const server = await startMockServer({ scenarios: SCENARIOS });
  server.setScenario("compaction_flow");
  if (mode === "fail2") server.setErrorMode(500, "fixture summarizer down");
  const fixtureModel = {
    id: "fixture-model", name: "F", api: "openai-completions", provider: "fixture", baseUrl: server.baseUrl,
    input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, reasoning: true, contextWindow: 16384, maxTokens: 512,
  };
  const models = createModels();
  models.setProvider(createProvider({
    id: "fixture", name: "F", baseUrl: server.baseUrl,
    auth: { apiKey: { name: "k", resolve: async () => ({ auth: { apiKey: "k" }, source: "f" }) } },
    models: [fixtureModel], api: openAICompletionsApi(),
  }));

  let hookCalls = 0;
  const registry = createRegistry();
  registry.install(defineExtension({
    name: "fixture-compaction",
    hooks: [hook(CompactionTask, {
      // CompactionHooks.beforeCompact: 第一个决策生效; ok 提供摘要, fail/fail2 抛错(fail2 额外关闭模型摘要路径)
      beforeCompact: (compaction, api, context) => {
        hookCalls += 1;
        if (mode !== "ok") throw new Error(`fixture compaction hook failure (${mode})`);
        return { kind: "summary", summary: `（fixture 摘要，替代 ${compaction.entries.length} 条 entries）` };
      },
    })],
  }));

  const telemetry = new InMemoryTelemetryContext();
  const harness = await Harness.open(new MemoryStorage(), {
    models, registry, telemetry,
    settings: { compaction: { enabled: true, reserveTokens: 2048, keepRecentTokens: 500, backgroundTokens: 0 } },
  }, BACKGROUND_CONTEXT);
  const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: "fixture", modelId: "fixture-model" } } });

  const rounds = [];
  for (let i = 0; i < 3; i++) {
    const sub = await root.submit({ type: "input", content: `第${i + 1}段大文本：${BIG_TEXT} 请回复收到` }, BACKGROUND_CONTEXT);
    const settled = await sub.wait(BACKGROUND_CONTEXT);
    rounds.push({ round: i, status: settled.status });
  }
  // 压缩后继续生成
  const subAfter = await root.submit({ type: "input", content: "压缩后继续，请回复OK" }, BACKGROUND_CONTEXT);
  const settledAfter = await subAfter.wait(BACKGROUND_CONTEXT);

  const spans = telemetry.getSpans();
  const compactionSpans = spans.filter((s) => /compact/i.test(s.name) || /compact/i.test(JSON.stringify(s.attributes || {})));
  const evidence = {
    mode, hookCalls,
    rounds,
    postCompactionRound: { status: settledAfter.status },
    totalSpans: spans.length,
    compactionSpans: compactionSpans.map((s) => ({ name: s.name, attrs: s.attributes, status: s.status })),
    spanNames: [...new Set(spans.map((s) => s.name))],
  };
  await harness.close(BACKGROUND_CONTEXT);
  await server.close();
  return evidence;
}

const run = async () => {
  const ok = await runScenario("ok");
  let fail;
  try { fail = await runScenario("fail"); } catch (e) { fail = { threw: String(e && e.message || e).slice(0, 160) }; }
  let fail2;
  try { fail2 = await runScenario("fail2"); } catch (e) { fail2 = { threw: String(e && e.message || e).slice(0, 160) }; }
  const report = { ok, fail, fail2 };
  mkdirSync(join(here, "out"), { recursive: true });
  writeFileSync(join(here, "out", "durable-compaction.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 1).slice(0, 2600));
  process.exit(0);
};

run().catch((err) => { console.error("DURABLE COMPACTION FAILED:", err); process.exit(1); });
