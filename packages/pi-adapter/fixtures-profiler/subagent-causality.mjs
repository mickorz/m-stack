// P0-R2 子 Agent 因果动态验证 (durable 侧)
// 结构: 父 generation --(fixture_spawn 工具轮)--> afterTools 派生 2 个同名 GenerationTask 子任务(并发)
//       其中子 A 再派生孙任务(嵌套, 全局计数器控制防递归)
// 观测: telemetry spans 的 task.id / trace 关联 / 同名实例区分 / 失败注入 / 父上下文增长(mock 收到的 messages 数)
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { createProvider, createModels } from "@earendil-works/pi-ai";
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
import { GenerationTask, createRegistry, defineExtension, hook, hookTask, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { startMockServer, SCENARIOS } from "./mock-openai-server.mjs";
import { writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

// 派生计数器: 全局防递归(父派2个子, 子A派1个孙, 上限3)
let spawnBudget = 3;

async function runScenario(mode, failAfter = null) {
  spawnBudget = 3;
  const server = await startMockServer({ scenarios: SCENARIOS, failAfter });

  // 响应编排: r1 父工具轮 -> r2 子A工具轮(触发嵌套派生) -> r3 孙回复 -> r4 子A回复 -> r5 子B回复 -> r6 父回复(循环取末尾)
  const short = (text, pt = 100) => [{ type: "role" }, { type: "content", text }, { type: "finish", reason: "stop", usage: { prompt_tokens: pt, completion_tokens: 6, total_tokens: pt + 6 } }];
  const spawnCall = (id) => [
    { type: "role" },
    { type: "tool_call", id, name: "fixture_spawn", args: '{"agent":"A"}' },
    { type: "finish", reason: "tool_calls", usage: { prompt_tokens: 120, completion_tokens: 10, total_tokens: 130 } },
  ];
  SCENARIOS.subagent_flow = {
    delay: { firstTokenMs: 5, chunkGapMs: 0 },
    responses: [
      spawnCall("call_p1"),
      spawnCall("call_a1"),
      short("孙任务结果数据", 60),
      short("子A结果数据", 80),
      short("子B结果数据", 85),
      short("父任务最终结论", 300),
    ],
  };
  server.setScenario("subagent_flow");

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

  const registry = createRegistry();
  registry.install(defineExtension({
    name: "fixture-subagent",
    tools: [{
      name: "fixture_spawn", label: "fixture_spawn", description: "标记派生点",
      parameters: { type: "object", properties: { agent: { type: "string" } } },
      execute: async () => ({ output: "spawned", details: {} }),
    }],
    hooks: [hook(GenerationTask, {
      // afterTools: 工具轮结束后派生同名 GenerationTask 子任务(即子 Agent); 深度用全局预算控制
      afterTools: (assistant, results, api, context) => {
        if (spawnBudget <= 0) return undefined;
        const tasks = [];
        while (spawnBudget > 0 && tasks.length < 2) {
          tasks.push(hookTask(GenerationTask, {}));
          spawnBudget -= 1;
        }
        return { kind: "tasks", tasks };
      },
    })],
  }));

  const telemetry = new InMemoryTelemetryContext();
  const harness = await Harness.open(new MemoryStorage(), { models, registry, telemetry }, BACKGROUND_CONTEXT);
  const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: "fixture", modelId: "fixture-model" } } });

  const t0 = Date.now();
  const sub = await root.submit({ type: "input", content: "派生子 Agent 完成调研并汇总" }, BACKGROUND_CONTEXT);
  const settled = await sub.wait(BACKGROUND_CONTEXT);
  const wallMs = Date.now() - t0;

  const spans = telemetry.getSpans();
  const genPhases = spans.filter((s) => s.attributes?.["task.name"] === "pi.generation" || /generation/.test(JSON.stringify(s.attributes || {})));
  // 按 task.id 分组观测同名实例; 因果链 = parentId(本地) + context carrier(trace 身份)
  const byTask = {};
  for (const s of genPhases) {
    const id = s.attributes?.["task.id"];
    (byTask[id] = byTask[id] || []).push({
      phase: s.attributes?.phase, attempt: s.attributes?.attempt, outcome: s.attributes?.outcome,
      spanId: s.id, parentId: s.parentId,
      trace: s.context?.["pi-memory-trace"], parentCtx: s.parentContext?.["pi-memory-trace"] ?? null,
      status: s.status?.status, error: s.status?.error?.message?.slice(0, 80),
    });
  }
  // mock 收到的请求序列(父上下文增长证据: 后续请求 messages 数变化)
  const msgCounts = server.state.requests.map((r) => r.body?.messages?.length);

  const evidence = {
    mode, wallMs, settled: settled.status,
    generationTaskIds: Object.keys(byTask),
    generationTaskCount: Object.keys(byTask).length,
    tasks: byTask,
    providerMsgCounts: msgCounts,
    totalSpans: spans.length,
  };
  await harness.close(BACKGROUND_CONTEXT);
  await server.close();
  return evidence;
}

const run = async () => {
  const normal = await runScenario("normal");
  let childFail;
  try { childFail = await runScenario("childFail", 2); } catch (e) { childFail = { threw: String(e && e.message || e).slice(0, 160) }; }
  const report = { normal, childFail };
  mkdirSync(join(here, "out"), { recursive: true });
  writeFileSync(join(here, "out", "subagent-causality.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 1).slice(0, 3000));
  process.exit(0);
};

run().catch((err) => { console.error("SUBAGENT FIXTURE FAILED:", err); process.exit(1); });
