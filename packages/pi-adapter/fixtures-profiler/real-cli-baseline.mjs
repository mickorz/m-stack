// P0-R3 真实 CLI 二进制基线: pi-coding-agent 1.3.0 CLI (dist/bundle/cli.js) --print 模式
// 口径: E1-CLI(原生 CLI 进程执行), 与 E1-SDK(进程内直跑)互补
import { startMockServer, SCENARIOS } from "./mock-openai-server.mjs";
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, "..", "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "cli.js");

function runOnce(dir, prompt) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const child = spawn(process.execPath, [CLI, "-p", "--no-session", "--mode", "text", "--provider", "fixture", "--model", "fixture-model", prompt], {
      cwd: dir, env: { ...process.env, PI_CODING_AGENT_DIR: dir }, stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "", err = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (err += c));
    child.on("close", (code) => resolve({ exit: code, wallMs: Math.round((performance.now() - t0) * 100) / 100, outLen: out.length, err: err.slice(0, 150) }));
  });
}

const run = async () => {
  const server = await startMockServer({ scenarios: SCENARIOS });
  server.setScenario("baseline_short");
  const dir = mkdtempSync(join(tmpdir(), "real-cli-"));
  writeFileSync(join(dir, "models.json"), JSON.stringify({
    providers: { fixture: { baseUrl: server.baseUrl, api: "openai-completions", apiKey: "fixture-key", models: [{ id: "fixture-model", reasoning: true, contextWindow: 4096, maxTokens: 512, input: ["text"] }] } },
  }));
  writeFileSync(join(dir, "auth.json"), JSON.stringify({ fixture: { type: "api_key", key: "fixture-key" } }));

  // warmup 2 + 测 10(进程冷启动成本高, 样本数低于 SDK 基线, 结论标注口径)
  for (let i = 0; i < 2; i++) await runOnce(dir, "任意输入");
  const samples = [];
  for (let i = 0; i < 10; i++) samples.push((await runOnce(dir, "任意输入")).wallMs);
  const s = [...samples].sort((a, b) => a - b);
  const result = { condition: "E1-CLI", n: s.length, min: s[0], p50: s[Math.floor(s.length * 0.5)], p95: s[Math.floor(s.length * 0.95)], samples };

  mkdirSync(join(here, "out"), { recursive: true });
  writeFileSync(join(here, "out", "real-cli-baseline.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 1));
  await server.close();
  process.exit(0);
};

run().catch((err) => { console.error("REAL CLI BASELINE FAILED:", err); process.exit(1); });
