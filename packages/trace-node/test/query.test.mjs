// 查询层测试：JSONL 解析 / 分页过滤 / span 配对 / snapshot 聚合 / 增量 tail
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, appendFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	parseJsonlFile,
	listSpoolFiles,
	readAllEvents,
	queryEvents,
	assembleSpans,
	buildSnapshot,
	listRuns,
	tailSpool,
} from "../dist/src/query.js";

const base = {
	schemaVersion: 1,
	sessionId: "sess-q",
	traceId: "trace-q",
	runId: "run-q",
	agentId: "durable",
	invocationId: "inv-1",
	attempt: 1,
	runtime: "pi-durable",
	processInstanceId: "p1",
};

function evt(overrides) {
	return { ...base, eventId: `e-${Math.random().toString(36).slice(2)}`, epochMs: 1700000000000, ...overrides };
}

function makeSpool(files) {
	const dir = mkdtempSync(join(tmpdir(), "query-"));
	for (const [name, events] of Object.entries(files)) {
		writeFileSync(join(dir, name), events.map((e) => JSON.stringify(e)).join("\n") + "\n");
	}
	return dir;
}

test("listSpoolFiles: 前缀过滤与排序", () => {
	const dir = makeSpool({
		"trace-sess-q-p1-0001.jsonl": [evt({ eventId: "a" })],
		"trace-other-p1-0001.jsonl": [evt({ eventId: "noise" })],
		"trace-sess-q-p1-0002.jsonl": [evt({ eventId: "b" })],
		"unrelated.txt": [],
	});
	const files = listSpoolFiles(dir, "sess-q");
	assert.equal(files.length, 2);
	assert.equal(files[0].file, "trace-sess-q-p1-0001.jsonl");
});

test("parseJsonlFile: 坏行跳过并计数", () => {
	const dir = mkdtempSync(join(tmpdir(), "parse-"));
	const p = join(dir, "x.jsonl");
	writeFileSync(p, '{"a":1}\nnot-json\n\n{"a":2}\n');
	const { events, badLines } = parseJsonlFile(p);
	assert.equal(events.length, 2);
	assert.equal(badLines, 1);
});

test("readAllEvents: 跨分片合并并按 epochMs 排序", () => {
	const dir = makeSpool({
		"trace-sess-q-p1-0001.jsonl": [evt({ eventId: "late", epochMs: 1700000002000 })],
		"trace-sess-q-p1-0002.jsonl": [evt({ eventId: "early", epochMs: 1700000001000 })],
	});
	const { events } = readAllEvents(dir, "sess-q");
	assert.equal(events[0].eventId, "early");
});

test("queryEvents: after 游标分页 + kind 过滤 + hasMore", () => {
	const events = [
		evt({ eventId: "1", kind: "llm.request", type: "start", sequence: 1 }),
		evt({ eventId: "2", kind: "llm.request", type: "end", sequence: 2 }),
		evt({ eventId: "3", kind: "tool.execute", type: "start", sequence: 3 }),
		evt({ eventId: "4", kind: "llm.request", type: "start", sequence: 4, epochMs: 1700000001000 }),
	];
	const r1 = queryEvents(events, { after: 0, limit: 2, kind: "llm.request" });
	assert.equal(r1.events.length, 2);
	assert.equal(r1.cursor, 2);
	assert.equal(r1.hasMore, true);
	const r2 = queryEvents(events, { after: r1.cursor, limit: 2, kind: "llm.request" });
	assert.equal(r2.events.length, 1);
	assert.equal(r2.hasMore, false);
});

test("assembleSpans: 配对 / 运行中 / 孤儿", () => {
	const events = [
		evt({ eventId: "s1", spanId: "sp1", type: "start", kind: "llm.request" }),
		evt({ eventId: "e1", spanId: "sp1", type: "end", kind: "llm.request", durationMs: 100, status: "ok", epochMs: 1700000000100 }),
		evt({ eventId: "s2", spanId: "sp2", type: "start", kind: "tool.execute" }),
		evt({ eventId: "o1", spanId: "sp-orphan", type: "end", kind: "tool.execute", durationMs: 5 }),
	];
	const { spans, running, orphans } = assembleSpans(events);
	assert.equal(spans.length, 1);
	assert.equal(spans[0].durationMs, 100);
	assert.equal(running.length, 1);
	assert.equal(running[0].status, "running");
	assert.equal(orphans.length, 1);
});

test("buildSnapshot: runs 聚合与 counts", () => {
	const events = [
		evt({ eventId: "1", spanId: "sp1", type: "start", kind: "session.run" }),
		evt({ eventId: "2", spanId: "sp1", type: "end", kind: "session.run", epochMs: 1700000005000 }),
		evt({ eventId: "3", kind: "context.build", epochMs: 1700000002000 }),
	];
	const snap = buildSnapshot(events);
	assert.equal(snap.totalEvents, 3);
	assert.equal(snap.runs.length, 1);
	assert.equal(snap.runs[0].wallMs, 5000);
	assert.equal(snap.contextSnapshots.length, 1);
	assert.equal(snap.counts["session.run:end"], 1);
	const runs = listRuns(events);
	assert.equal(runs.length, 1);
});

test("tailSpool: 增量读取与偏移推进（半行不误收，补全后可读）", async () => {
	const dir = mkdtempSync(join(tmpdir(), "tail-"));
	const p = join(dir, "trace-sess-q-p1-0001.jsonl");
	const firstLine = JSON.stringify(evt({ eventId: "first" })) + "\n";
	const secondLine = JSON.stringify(evt({ eventId: "second" })) + "\n";
	writeFileSync(p, firstLine);
	let r = tailSpool(dir, "sess-q");
	assert.equal(r.events.length, 1);
	assert.equal(r.events[0].eventId, "first");
	// 追加写入中的半行：无完整换行则不推进偏移，事件不误收也不丢失
	appendFileSync(p, secondLine.slice(0, 20));
	r = tailSpool(dir, "sess-q", r.positions);
	assert.equal(r.events.length, 0);
	assert.equal(r.badLines, 0);
	// 补全后半行：偏移停在半行起点，完整行本轮可读
	appendFileSync(p, secondLine.slice(20));
	r = tailSpool(dir, "sess-q", r.positions);
	assert.equal(r.events.length, 1);
	assert.equal(r.events[0].eventId, "second");
});

test("tailSpool: 多文件新增分片自动纳入", async () => {
	const dir = mkdtempSync(join(tmpdir(), "tail2-"));
	mkdirSync(dir, { recursive: true });
	const p1 = join(dir, "trace-sess-q-p1-0001.jsonl");
	writeFileSync(p1, JSON.stringify(evt({ eventId: "a" })) + "\n");
	let r = tailSpool(dir, "sess-q");
	assert.equal(r.events.length, 1);
	const p2 = join(dir, "trace-sess-q-p1-0002.jsonl");
	writeFileSync(p2, JSON.stringify(evt({ eventId: "b" })) + "\n");
	r = tailSpool(dir, "sess-q", r.positions);
	assert.equal(r.events.length, 1);
	assert.equal(r.events[0].eventId, "b");
});

test("queryEvents: traceId 对话级过滤", () => {
	const events = [
		evt({ eventId: "a", traceId: "conv-1" }),
		evt({ eventId: "b", traceId: "conv-2" }),
		evt({ eventId: "c", traceId: "conv-1" }),
	];
	const r = queryEvents(events, { after: 0, limit: 10, traceId: "conv-1" });
	assert.equal(r.total, 2);
	assert.deepEqual(r.events.map((e) => e.eventId), ["a", "c"]);
});

test("buildSnapshot: focusTraceId 只聚合该对话", () => {
	const events = [
		evt({ eventId: "1", traceId: "conv-1", spanId: "s1", type: "start", kind: "session.run" }),
		evt({ eventId: "2", traceId: "conv-2", spanId: "s2", type: "start", kind: "session.run" }),
	];
	const snap = buildSnapshot(events, "conv-1");
	assert.equal(snap.totalEvents, 1);
	assert.equal(snap.runs.length, 1);
	assert.equal(snap.runs[0].traceId, "conv-1");
});
