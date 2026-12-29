// P0-3 补充: Extension 形态捕获请求级事件(before_provider_request / after_provider_response / provider_stream_event)
// 结论目标: session.subscribe 与 Extension 两条通道的事件分工证据
// 用法: node capture-extension-events.mjs [outName]
import { createAgentSession, DefaultResourceLoader } from "@earendil-works/pi-coding-agent";
import { startMockServer, SCENARIOS } from "./mock-openai-server.mjs";
import { writeFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const extEvents = [];
let seqNo = 0;
const profilerExtension = {
  name: "profiler-fixture",
  factory: (pi) => {
    const cap = (event) => {
      seqNo += 1;
      const e = { seq: seqNo, t: Date.now(), type: event.type };
      if (event.type === "before_provider_request") {
        const p = typeof event.payload === "object" && event.payload ? event.payload : {};
        e.model = p.model;
        e.msgCount = Array.isArray(p.messages) ? p.messages.length : undefined;
        e.toolNames = Array.isArray(p.tools) ? p.tools.map((t) => t?.function?.name || t?.name) : undefined;
        e.stream = p.stream;
      }
      if (event.type === "before_provider_headers") e.headerKeys = Object.keys(event.headers || {});
      if (event.type === "after_provider_response") e.status = event.status;
      if (event.type === "provider_stream_event") e.dataType = typeof event.data === "object" ? (event.data?.type || (event.data?.choices ? "chunk" : "unknown")) : typeof event.data;
      extEvents.push(e);
    };
    pi.on("before_provider_request", cap);
    pi.on("before_provider_headers", cap);
    pi.on("after_provider_response", cap);
    pi.on("provider_stream_event", cap);
    pi.on("session_before_compact", cap);
    pi.on("session_compact", cap);
    pi.on("session_compact_failed", cap);
    pi.on("turn_start", cap);
    pi.on("turn_end", cap);
    pi.on("tool_execution_start", cap);
    pi.on("tool_execution_end", cap);
  },
};

const run = async () => {
  const server = await startMockServer({ scenarios: SCENARIOS });
  server.setScenario("tool_then_text");
  const workDir = mkdtempSync(join(tmpdir(), "profiler-p0-ext-"));
  writeFileSync(join(workDir, "auth.json"), JSON.stringify({ deepseek: { type: "api_key", key: "fixture-key" } }));

  const loader = new DefaultResourceLoader({ cwd: workDir, agentDir: workDir, noSkills: true, noPromptTemplates: true, noThemes: true, extensionFactories: [profilerExtension] });
  await loader.reload();
  const { session } = await createAgentSession({
    cwd: workDir, agentDir: workDir, resourceLoader: loader,
    model: {
      id: "fixture-model", name: "Fixture Model", api: "openai-completions", provider: "deepseek", baseUrl: server.baseUrl,
      input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, reasoning: true, contextWindow: 4096, maxTokens: 512,
      headers: { authorization: "Bearer fixture-key" },
    },
    thinkingLevel: "off",
    customTools: [{
      name: "fixture_read", label: "fixture_read", description: "fixture tool",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      execute: async (_c, { path }) => ({ output: `content of ${path}`, details: { bytes: 16 } }),
    }],
  });

  const t0 = Date.now();
  const unsub = session.subscribe(() => {});
  await session.prompt("读取 sample.txt 并告诉我内容");
  const wallMs = Date.now() - t0;
  unsub();

  const evidence = { wallMs, extEventCount: extEvents.length, eventOrder: extEvents.map((e) => e.type), events: extEvents };
  mkdirSync(join(import.meta.dirname, "out"), { recursive: true });
  const outPath = join(import.meta.dirname, "out", `ext-events-${process.argv[2] || "tool_then_text"}.json`);
  writeFileSync(outPath, JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify({ wallMs, extEventCount: evidence.extEventCount, eventOrder: evidence.eventOrder, outPath }, null, 1));
  await server.close();
  process.exit(0);
};

run().catch((err) => { console.error("EXT CAPTURE FAILED:", err); process.exit(1); });
