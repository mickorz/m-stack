// @mickorz/trace-node 测试：有界队列 / 脱敏 / worker / spool 降级 / 故障注入（合成事件，Collector Contract Test）
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, unlinkSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	SCHEMA_VERSION,
	defaultClock,
} from "@mickorz/trace-core";
import { BoundedQueue } from "../dist/src/queue.js";
import { JsonlSpool, safeNamePart } from "../dist/src/spool.js";
import { normalizeConfig } from "../dist/src/config.js";
import { createProfilerSink } from "../dist/src/sink.js";

const identity = {
	sessionId: "sess-test",
	traceId: "trace-test",
	runId: "run-test",
	agentId: "agent-test",
	invocationId: "inv-test",
	attempt: 1,
	runtime: "pi-durable",
	processInstanceId: "proc-test",
};

function makeEvent(overrides = {}) {
	return {
		...identity,
		schemaVersion: SCHEMA_VERSION,
		eventId: `evt-${Math.random().toString(36).slice(2)}`,
		sequence: 1,
		spanId: `span-${Math.random().toString(36).slice(2)}`,
		type: "point",
		kind: "tool.execute",
		epochMs: 1700000000000,
		attrs: { toolName: "read" },
		...overrides,
	};
}

test("BoundedQueue: 条满丢新并计数", () => {
	const q = new BoundedQueue(3, 1024 * 1024);
	assert.equal(q.push(makeEvent(), 10, true), true);
	assert.equal(q.push(makeEvent(), 10, true), true);
	assert.equal(q.push(makeEvent(), 10, true), true);
	assert.equal(q.push(makeEvent(), 10, true), false);
	const s = q.stats();
	assert.equal(s.length, 3);
	assert.equal(s.droppedCount, 1);
});

test("BoundedQueue: 字节超限丢最旧", () => {
	const q = new BoundedQueue(100, 50);
	q.push(makeEvent(), 20, true);
	q.push(makeEvent(), 20, true);
	q.push(makeEvent(), 20, true); // 总 60 > 50 → 丢最旧 1 条
	const s = q.stats();
	assert.equal(s.length, 2);
	assert.equal(s.evictedCount, 1);
});

test("BoundedQueue: 校验失败拒绝计数", () => {
	const q = new BoundedQueue(10, 1024);
	assert.equal(q.push(makeEvent(), 10, false), false);
	assert.equal(q.stats().rejected, 1);
});

test("normalizeConfig: 非法值回退默认并标记", () => {
	const { config, fallbacks } = normalizeConfig({ spoolDir: "d", sessionId: "s", maxQueueEvents: -5 });
	assert.equal(config.maxQueueEvents, 4096);
	assert.ok(fallbacks.some((f) => f.includes("maxQueueEvents")));
});

test("safeNamePart: 路径逃逸字符清洗", () => {
	assert.equal(safeNamePart("../../etc"), "._._etc");
	assert.equal(safeNamePart("a/b\\c:d"), "a_b_c_d");
	assert.equal(safeNamePart("ok-name_1"), "ok-name_1");
});

test("spool: 写入 JSONL 且文件名含会话与 producer 分片", async () => {
	const dir = mkdtempSync(join(tmpdir(), "spool-ok-"));
	const spool = new JsonlSpool(dir, "sess-1", "proc-1", 1024 * 1024, 4);
	spool.open();
	spool.appendBatch([JSON.stringify({ a: 1 }), JSON.stringify({ a: 2 })], 2);
	const files = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
	assert.equal(files.length, 1);
	assert.match(files[0], /^trace-sess-1-proc-1-\d{4}\.jsonl$/);
	const content = readFileSync(join(dir, files[0]), "utf8").trim().split("\n");
	assert.equal(content.length, 2);
	assert.deepEqual(JSON.parse(content[0]), { a: 1 });
});

test("spool: 按字节轮转且文件数不超上限", async () => {
	const dir = mkdtempSync(join(tmpdir(), "spool-rot-"));
	const spool = new JsonlSpool(dir, "s", "p", 200, 3);
	spool.open();
	const line = JSON.stringify({ data: "y".repeat(80) });
	// 每批 ~82B；写 12 批 → 至少轮转 3 次以上，文件数应被限制在 3
	for (let i = 0; i < 12; i++) spool.appendBatch([line], 1);
	const files = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
	assert.ok(files.length <= 3, `files=${files.length}`);
	const s = spool.stats();
	assert.ok(s.rotated >= 2);
});

test("spool: 磁盘满降级（ENOSPC）→ 计数丢弃，不抛出", async () => {
	const dir = mkdtempSync(join(tmpdir(), "spool-disk-"));
	const spool = new JsonlSpool(dir, "s", "p", 1024 * 1024, 4);
	spool.open();
	// 模拟磁盘满：直接向内部注入 writeFileSync 失败不可行（单测层面用 symlink 场景替代 ENOSPC 行为验证降级路径）
	// 用不存在且不可创建的目录模拟创建失败
	const bad = new JsonlSpool(join(dir, "no", "deep", "path") /* mkdirSync recursive 实际会成功 */, "s", "p", 1024, 4);
	// 改用只读文件覆盖：先建同名目录阻断文件创建
	mkdirSync(join(dir, "trace-s-p-0001.jsonl"), { recursive: true });
	const blocking = new JsonlSpool(dir, "s", "p", 1024, 4);
	blocking.open();
	// 目标路径是目录 → writeFileSync 抛 EISDIR → 降级
	blocking.appendBatch([JSON.stringify({ x: 1 })], 1);
	const s = blocking.stats();
	assert.ok(s.degradedReason !== null, `应有降级原因: ${JSON.stringify(s)}`);
	assert.ok(s.degradedDropped >= 1);
	assert.equal(s.writeErrors, 1);
	void bad;
});

test("spool: 拒绝符号链接目标", async () => {
	const dir = mkdtempSync(join(tmpdir(), "spool-sym-"));
	const spool = new JsonlSpool(dir, "s", "p", 1024 * 1024, 4);
	spool.open();
	spool.appendBatch([JSON.stringify({ first: true })], 1);
	// 把当前文件替换为指向外部的符号链接（Windows 无特权环境 symlink 创建会 EPERM，此时跳过该平台性断言）
	const files = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
	const target = join(dir, files[0]);
	unlinkSync(target);
	try {
		symlinkSync(join(tmpdir(), "outside.jsonl"), target);
	} catch {
		return; // 平台不支持 symlink，跳过
	}
	spool.appendBatch([JSON.stringify({ second: true })], 1);
	const s = spool.stats();
	assert.match(String(s.degradedReason), /symlink/);
});



test("sink off 模式: 零文件创建", async () => {
	const dir = mkdtempSync(join(tmpdir(), "sink-off-"));
	const sink = createProfilerSink({ config: { ...normalizeConfig({ spoolDir: dir, sessionId: "s", mode: "off" }).config } });
	const handle = sink.startSpan({ ...identity }, "llm.request", "r1");
	handle.end("ok");
	sink.flushShutdown();
	assert.equal(readdirSync(dir).filter((f) => f.endsWith(".jsonl")).length, 0);
	assert.equal(sink.mode, "off");
});

test("sink timing 模式: start/end 落盘、duration 单调、敏感清洗、批量触发", async () => {
	const dir = mkdtempSync(join(tmpdir(), "sink-timing-"));
	const { config } = normalizeConfig({ spoolDir: dir, sessionId: "sess-test", producerId: "p1", mode: "timing", flushIntervalMs: 50, maxBatchEvents: 4 });
	const sink = createProfilerSink({ config, clock: defaultClock });
	const handle = sink.startSpan({ ...identity }, "llm.request", "模型请求", { provider: "fixture", secret: "x".repeat(1024) });
	await new Promise((r) => setTimeout(r, 8));
	handle.end("ok", { tokens: 42 });
	sink.pointEvent({ ...identity }, "compaction", "手动压缩", { reason: "manual" });
	sink.flushShutdown();
	const files = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
	assert.ok(files.length >= 1);
	const content = readFileSync(join(dir, files[0]), "utf8");
	const lines = content.trim().split("\n").map((l) => JSON.parse(l));
	const events = lines;
	assert.equal(events[0].type, "start");
	assert.equal(events[0].attrs?.spanName, "模型请求");
	// 脱敏：超长属性被清洗
	assert.equal(events[0].attrs?.secret, undefined);
	const endEvent = events.find((e) => e.type === "end");
	assert.ok(endEvent && typeof endEvent.durationMs === "number" && endEvent.durationMs >= 0);
	const diag = sink.diagnostics();
	assert.equal(diag.mode, "timing");
	assert.equal(diag.queue.droppedCount, 0);
});

test("sink: 队列满丢弃计数与故障隔离（worker 异常不传播）", async () => {
	const dir = mkdtempSync(join(tmpdir(), "sink-full-"));
	const { config } = normalizeConfig({ spoolDir: dir, sessionId: "s", mode: "timing", maxQueueEvents: 5, flushIntervalMs: 60000 });
	const sink = createProfilerSink({ config, clock: defaultClock });
	for (let i = 0; i < 7; i++) sink.pointEvent({ ...identity }, "tool.execute", `t${i}`);
	const diag = sink.diagnostics();
	assert.equal(diag.queue.droppedCount, 2);
	// flushShutdown 不抛出（spool 目标被目录阻断也能安全结束）
	mkdirSync(join(dir, "trace-s-p1-0001.jsonl"), { recursive: true });
	assert.doesNotThrow(() => sink.flushShutdown());
});
