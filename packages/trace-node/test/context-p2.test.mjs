// P2 余项测试：CTX-03 分类 / CTX-06 下钻 / CTX-08 异常规则 / Chrome Trace 导出
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyContext, drillDown, detectAnomalies, exportChromeTrace } from "../dist/src/index.js";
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
	type: "point",
	kind: "context.build",
};

test("classifyContext: 三口径拆分与单一单位排序", () => {
	const events = [
		{ ...base, eventId: "l1", kind: "llm.request", type: "end", epochMs: 1000, attrs: { inputTokens: 1000, contextTokens: 2000 } },
		{ ...base, eventId: "l2", kind: "llm.request", type: "end", epochMs: 2000, attrs: { inputTokens: 1400, contextTokens: 2400 } },
	];
	const spans = assembleSpans([
		{ ...base, eventId: "ts", spanId: "tool-1", type: "start", kind: "tool.execute", attrs: { toolName: "read", toolCallId: "call-1" } },
		{ ...base, eventId: "te", spanId: "tool-1", type: "end", kind: "tool.execute", durationMs: 10, status: "ok", attrs: { resultBytes: 400 }, epochMs: 1500 },
	]).spans;
	const result = classifyContext(events, spans);
	const byCat = Object.fromEntries(result.rows.map((r) => [r.category, r]));
	assert.equal(byCat.tool_result.tokens, 100); // 400/4 estimated
	assert.equal(byCat.messages_history.tokens, 400); // 非缓存增量
	assert.equal(byCat.tool_result.accuracy, "estimated");
	// F04：排序为 tokens 单一单位降序
	const tokensList = result.rows.map((r) => r.tokens);
	assert.deepEqual(tokensList, [...tokensList].sort((a, b) => b - a));
	// 未归因剩余 = reportedTotal(2400) - attributedSum
	assert.equal(result.reportedTotal, 2400);
	assert.ok(result.unattributed !== 0);
	assert.ok(result.overlapNote.includes("重叠"));
});

test("drillDown: 按 toolCallId 下钻命中事件与 span", () => {
	const events = [
		{ ...base, eventId: "hit-1", spanId: "sp-a", attrs: { note: "related to call-xyz" } },
		{ ...base, eventId: "miss", spanId: "sp-b" },
	];
	const spans = assembleSpans([
		{ ...base, eventId: "ts", spanId: "tool-xyz", type: "start", kind: "tool.execute", attrs: { toolCallId: "call-xyz" } },
		{ ...base, eventId: "te", spanId: "tool-xyz", type: "end", kind: "tool.execute", durationMs: 15, status: "ok", attrs: { toolCallId: "call-xyz" }, epochMs: 1700000000150 },
	]).spans;
	const { events: hitEvents, spans: hitSpans } = drillDown(events, spans, "call-xyz");
	assert.equal(hitEvents.length, 1);
	assert.equal(hitSpans.length, 1);
});

test("detectAnomalies: 三类规则触发", () => {
	const mk = (epochMs, usedTokens, windowTokens = 10000) => ({ ...base, eventId: `e${epochMs}`, epochMs, usedTokens, contextWindowTokens: windowTokens });
	// 增长 9000 >= 8192 触发；占用 98% >= 80% 触发；连续 3 轮增长触发
	const snapshots = [mk(1000, 1000), mk(2000, 10000), mk(3000, 10200), mk(4000, 10400), mk(5000, 10600), mk(6000, 19800)];
	const findings = detectAnomalies(snapshots, { growthTokensAtLeast: 8192, usagePercentAtLeast: 80, consecutiveGrowthRounds: 3 });
	const rules = new Set(findings.map((f) => f.rule.split(">=")[0]));
	assert.ok(rules.has("growth"));
	assert.ok(rules.has("usage"));
	assert.ok(rules.has("consecutiveGrowth"));
});

test("detectAnomalies: 无异常时零输出", () => {
	const mk = (epochMs, usedTokens) => ({ ...base, eventId: `e${epochMs}`, epochMs, usedTokens, contextWindowTokens: 100000 });
	const findings = detectAnomalies([mk(1000, 100), mk(2000, 120)], { growthTokensAtLeast: 8192, usagePercentAtLeast: 80, consecutiveGrowthRounds: 3 });
	assert.equal(findings.length, 0);
});

test("exportChromeTrace: X 事件与运行中收口标注", () => {
	const spans = [
		{ spanId: "a", kind: "llm.request", agentId: "cli", invocationId: "i1", epochStartMs: 1000, epochEndMs: 1200, durationMs: 200, status: "ok" },
	];
	const running = [
		{ spanId: "b", kind: "tool.execute", agentId: "durable", invocationId: "i2", epochStartMs: 1100, epochEndMs: null, durationMs: null, status: "running" },
	];
	const { traceEvents } = exportChromeTrace(spans, running, { nowMs: 2000 });
	assert.equal(traceEvents.length, 2);
	assert.equal(traceEvents[0].ph, "X");
	assert.equal(traceEvents[0].dur, 200000); // 微秒
	assert.equal(traceEvents[0].tid !== traceEvents[1].tid, true); // 不同 agentId 不同轨
	assert.match(String(traceEvents[1].args?.note), /running/);
	assert.ok(traceEvents[0].ts <= traceEvents[1].ts); // ts 升序
});
