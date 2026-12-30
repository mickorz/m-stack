// analyze 模块测试：快照 diff / 增长排行 / 压缩分析 / attempt 语义（合成事件）
import { test } from "node:test";
import assert from "node:assert/strict";
import { diffContextSnapshots, growthAttribution, compactionAnalysis, attemptAnalysis } from "../dist/src/analyze.js";
import { assembleSpans } from "../dist/src/query.js";

const base = {
	schemaVersion: 1,
	sessionId: "s",
	traceId: "t",
	runId: "r",
	agentId: "durable",
	invocationId: "inv-1",
	attempt: 1,
	runtime: "pi-durable",
	processInstanceId: "p1",
	spanId: "sp",
	type: "point",
	kind: "context.build",
};

function snap(epochMs, usedTokens, model = "m1", scope = "post_response_context") {
	return { ...base, eventId: `e-${epochMs}-${Math.random().toString(36).slice(2, 6)}`, epochMs, usedTokens, model, scope };
}

test("diffContextSnapshots: 可比差值与不可比标记", () => {
	const diffs = diffContextSnapshots([
		snap(1000, 1000),
		snap(2000, 1500), // 可比：+500
		snap(3000, 1800, "m2"), // 模型切换：不可比
	]);
	assert.equal(diffs.length, 2);
	assert.equal(diffs[0].attrs?.deltaTokens, 500);
	assert.equal(diffs[0].attrs?.comparable, 1);
	assert.equal(diffs[1].attrs?.comparable, 0);
	assert.equal(diffs[1].attrs?.incomparableReason, "model_changed");
});

test("growthAttribution: llm 增量 / 工具字节 / 压缩释放", () => {
	const events = [
		{ ...base, eventId: "l1", kind: "llm.request", type: "end", epochMs: 1000, attrs: { inputTokens: 1000 } },
		{ ...base, eventId: "l2", kind: "llm.request", type: "end", epochMs: 2000, attrs: { inputTokens: 1600 } },
		{ ...base, eventId: "l3", kind: "llm.request", type: "end", epochMs: 3000, attrs: { inputTokens: 4000 } },
		{ ...base, eventId: "c1", kind: "context.build", epochMs: 3100, usedTokens: 4000, model: "m1", scope: "post_response_context" },
		{ ...base, eventId: "c2", kind: "context.build", epochMs: 3600, usedTokens: 1200, model: "m1", scope: "post_response_context" },
	];
	const spans = assembleSpans([
		{ ...base, eventId: "ts", spanId: "tool-span", type: "start", kind: "tool.execute", attrs: { toolName: "read" } },
		{ ...base, eventId: "te", spanId: "tool-span", type: "end", kind: "tool.execute", durationMs: 20, status: "ok", attrs: { resultBytes: 800 }, epochMs: 1500 },
		{ ...base, eventId: "cs", spanId: "cp-span", type: "start", kind: "compaction", epochMs: 3200 },
		{ ...base, eventId: "ce", spanId: "cp-span", type: "end", kind: "compaction", durationMs: 300, status: "ok", epochMs: 3500 },
	]).spans;
	const rows = growthAttribution(events, spans);
	const bySource = Object.fromEntries(rows.map((r) => [r.source, r]));
	assert.equal(bySource["llm.input.growth"].tokensSum, 3000); // 600 + 2400
	assert.equal(bySource["tool.result:read"].bytesSum, 800);
	assert.equal(bySource["compaction.release"].tokensSum, -2800); // 负贡献
});

test("compactionAnalysis: 次数 / 状态 / 总耗时 / 可比压缩率", () => {
	const events = [
		{ ...base, eventId: "c1", kind: "context.build", epochMs: 1000, usedTokens: 4000, model: "m1", scope: "post_response_context" },
		{ ...base, eventId: "c2", kind: "context.build", epochMs: 2000, usedTokens: 1000, model: "m1", scope: "post_response_context" },
	];
	const spans = assembleSpans([
		{ ...base, eventId: "cs", spanId: "cp1", type: "start", kind: "compaction", epochMs: 1500 },
		{ ...base, eventId: "ce", spanId: "cp1", type: "end", kind: "compaction", durationMs: 400, status: "ok", epochMs: 1900 },
	]).spans;
	const a = compactionAnalysis(events, spans);
	assert.equal(a.total, 1);
	assert.equal(a.byStatus.ok, 1);
	assert.equal(a.totalDurationMs, 400);
	assert.equal(a.comparableRatios.length, 1);
	assert.ok(Math.abs(a.comparableRatios[0] - 0.75) < 1e-9); // (4000-1000)/4000
});

test("attemptAnalysis: attempt 序列分组与最大 attempt", () => {
	const events = [
		{ ...base, eventId: "a1", kind: "attempt", attempt: 1, status: "ok", attrs: { outcome: "next=request" } },
		{ ...base, eventId: "a2", kind: "attempt", attempt: 2, status: "ok", attrs: { outcome: "next=request" } },
		{ ...base, eventId: "r1", kind: "retry.backoff", attempt: 2, status: "ok" },
	];
	const groups = attemptAnalysis(events);
	assert.equal(groups.length, 1);
	assert.equal(groups[0].maxAttempt, 2);
	assert.equal(groups[0].attempts.length, 3);
});
