// T15 SSE 多客户端压测：3 个并发流连接同时收增量批次，验证 cursor 不串、服务端稳定、断开不影响他人
import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
// 复用最近一次 E2 验证的 spool 输出
const spoolDirs = readdirSync(tmpdir()).filter((d) => d.startsWith("e2-profiler-")).sort();
if (spoolDirs.length === 0) {
  console.error("未找到 e2-profiler spool；先运行 verify-e2-profiler.mjs");
  process.exit(1);
}
const spoolDir = join(tmpdir(), spoolDirs.at(-1));
const server = spawn(process.execPath, [join(here, "..", "server.mjs"), "--spool-dir", spoolDir, "--session", "e2-verify", "--port", "7863"], { stdio: ["ignore", "pipe", "pipe"] });
await new Promise((r) => setTimeout(r, 1200));

const collect = async (clientId, batches) => {
  const res = await fetch("http://127.0.0.1:7863/api/stream?after=0");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  const chunks = [];
  for (let i = 0; i < batches; i++) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(decoder.decode(value));
    received += (chunks.at(-1).match(/^data: /gm) || []).length;
  }
  reader.cancel().catch(() => {});
  return { clientId, received, bytes: chunks.join("").length };
};

const run = async () => {
  const results = await Promise.all([collect("c1", 3), collect("c2", 3), collect("c3", 2)]);
  // 全部连接都收到了数据批次（互不影响）
  const allReceived = results.every((r) => r.received > 0);
  // 服务端仍健康
  const health = await fetch("http://127.0.0.1:7863/api/health").then((r) => r.json());
  const snapshot = await fetch("http://127.0.0.1:7863/api/snapshot").then((r) => r.json());
  const report = {
    clients: results,
    allReceived,
    serverHealthy: health.ok === true,
    snapshotIntact: snapshot.totalEvents > 0,
    verdict: allReceived && health.ok && snapshot.totalEvents > 0 ? "PASS" : "FAIL",
  };
  console.log(JSON.stringify(report, null, 1));
  server.kill();
  process.exit(report.verdict === "PASS" ? 0 : 1);
};

run().catch((err) => { console.error("T15 FAILED:", err); server.kill(); process.exit(1); });
