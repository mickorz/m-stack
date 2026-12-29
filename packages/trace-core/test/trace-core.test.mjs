// @mickorz/trace-core 测试：schema 校验 / ID / Clock 纪律 / no-op 成本 / 档位
import { test } from "node:test";
import assert from "node:assert/strict";
import {
	SCHEMA_VERSION,
	validateTraceEvent,
	sanitizeAttrs,
	newEventId,
	newSpanId,
	newProcessInstanceId,
	defaultClock,
	monotonicSpan,
	createNoopTraceSink,
	parseProfilerMode,
	timingEnabled,
	fullMetadataEnabled,
} from "../dist/src/index.js";

const validIdentity = {
	sessionId: "sess-1",
	traceId: "trace-1",
	runId: "run-1",
	agentId: "agent-1",
	invocationId: "inv-1",
	attempt: 1,
	runtime: "pi-durable",
	processInstanceId: "proc-1",
};

const validEvent = {
	...validIdentity,
	schemaVersion: SCHEMA_VERSION,
	eventId: "e1",
	sequence: 1,
	spanId: "s1",
	type: "start",
	kind: "llm.request",
	epochMs: 1700000000000,
	status: "running",
	attrs: { provider: "fixture", model: "fixture-model" },
};

test("validateTraceEvent: 合法事件通过", () => {
	assert.equal(validateTraceEvent(validEvent), null);
});

test("validateTraceEvent: 缺失必填字段报错", () => {
	for (const key of ["eventId", "spanId", "sessionId", "traceId"]) {
		const bad = { ...validEvent };
		delete bad[key];
		assert.match(String(validateTraceEvent(bad)), new RegExp(key));
	}
});

test("validateTraceEvent: 非法枚举报错", () => {
	assert.match(String(validateTraceEvent({ ...validEvent, type: "middle" })), /type 非法/);
	assert.match(String(validateTraceEvent({ ...validEvent, kind: "not.a.kind" })), /kind 非法/);
	assert.match(String(validateTraceEvent({ ...validEvent, status: "great" })), /status 非法/);
});

test("validateTraceEvent: schemaVersion 与负值校验", () => {
	assert.match(String(validateTraceEvent({ ...validEvent, schemaVersion: 2 })), /schemaVersion/);
	assert.match(String(validateTraceEvent({ ...validEvent, durationMs: -1 })), /durationMs/);
	assert.match(String(validateTraceEvent({ ...validEvent, sequence: -1 })), /sequence/);
});

test("validateTraceEvent: attrs 仅允许标量", () => {
	assert.equal(validateTraceEvent({ ...validEvent, attrs: { ok: 1 } }), null);
	assert.match(String(validateTraceEvent({ ...validEvent, attrs: { bad: { nested: 1 } } })), /attrs\.bad/);
});

test("sanitizeAttrs: 超长字符串丢弃并计数", () => {
	const long = "x".repeat(1024);
	const { attrs, dropped } = sanitizeAttrs({ long, short: "ok" });
	assert.equal(dropped, 1);
	assert.equal(attrs?.short, "ok");
	assert.equal(attrs?.long, undefined);
});

test("sanitizeAttrs: 超过属性数上限丢弃尾部", () => {
	const attrs = Object.fromEntries(Object.keys(Array.from({ length: 40 }, (_, i) => i)).map((k) => [k, 1]));
	const { attrs: out, dropped } = sanitizeAttrs(attrs);
	assert.equal(Object.keys(out).length, 32);
	assert.equal(dropped, 8);
});

test("sanitizeAttrs: undefined 输入", () => {
	assert.deepEqual(sanitizeAttrs(undefined), { dropped: 0 });
});

test("ids: 唯一性", () => {
	assert.notEqual(newEventId(), newEventId());
	assert.notEqual(newSpanId(), newSpanId());
	assert.notEqual(newProcessInstanceId(), newProcessInstanceId());
});

test("clock: 单调钟不回退且 duration 非负", async () => {
	const span = monotonicSpan(defaultClock);
	await new Promise((r) => setTimeout(r, 5));
	const duration = span.end();
	assert.ok(duration >= 5, `duration=${duration} 应 >= 5ms`);
	let prev = defaultClock.nowMonotonicMs();
	for (let i = 0; i < 100; i++) {
		const now = defaultClock.nowMonotonicMs();
		assert.ok(now >= prev);
		prev = now;
	}
});

test("clock: epochMs 为合理墙钟", () => {
	const now = defaultClock.nowEpochMs();
	assert.ok(now > 1700000000000 && now < 4100000000000);
});

test("noop sink: 全部接口可调用且无诊断负担", () => {
	const sink = createNoopTraceSink();
	assert.equal(sink.mode, "off");
	const handle = sink.startSpan(validIdentity, "llm.request", "req-1");
	handle.end("ok");
	handle.fail({ message: "x" });
	sink.endSpan("s1");
	sink.pointEvent(validIdentity, "tool.execute", "t1");
	sink.contextSnapshot({ ...validIdentity, epochMs: 1700000000000, trigger: "after_tool", provider: "p", model: "m", source: "provider_usage", scope: "sent_input" });
	assert.deepEqual(sink.diagnostics(), {});
});

test("modes: 三档判定与非法回退", () => {
	assert.equal(timingEnabled({ mode: "off" }), false);
	assert.equal(timingEnabled({ mode: "timing" }), true);
	assert.equal(timingEnabled({ mode: "full-metadata" }), true);
	assert.equal(fullMetadataEnabled({ mode: "timing" }), false);
	assert.equal(fullMetadataEnabled({ mode: "full-metadata" }), true);
	assert.deepEqual(parseProfilerMode("off"), { mode: "off", fallback: false });
	assert.deepEqual(parseProfilerMode("bogus"), { mode: "timing", fallback: true });
	assert.deepEqual(parseProfilerMode(undefined), { mode: "timing", fallback: true });
});
