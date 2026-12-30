// P2-Fix 专项测试：F01 UsageNormalizer（缓存口径）/ F02 contextSeries 串线隔离
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeUsage } from "@mickorz/trace-core";
import { diffContextSnapshots, growthAttribution, detectAnomalies, compactionAnalysis } from "../dist/src/index.js";
import { assembleSpans } from "../dist/src/query.js";

const base = {
	schemaVersion: 1,
	sessionId: "s",
	runId: "r",
	agentId: "durable",
	invocationId: "inv",
	attempt: 1,
	runtime: "pi-durable",
	processInstanceId: "p",
	type: "point",
	kind: "context.build",
};

// ---------- F01 UsageNormalizer ----------

test("normalizeUsage: 非零缓存场景（评审 P0-1 示例口径）", () => {
	// 评审示例：非缓存输入 10000、缓存读取 80000、输出 2000
	const n = normalizeUsage({ input: 10000, output: 2000, cacheRead: 80000, cacheWrite: 0 });
	assert.equal(n.input, 10000);
	assert.equal(n.contextTokens, 92000); // 全量口径含缓存
	assert.equal(n.input < n.contextTokens, true); // 增量口径 < 占用口径
});

test("normalizeUsage: 缓存写入参与占用口径", () => {
	const n = normalizeUsage({ input: 500, output: 100, cacheRead: 0, cacheWrite: 3000 });
	assert.equal(n.contextTokens, 3600);
});

test("normalizeUsage: durable scalar attrs 形态", () => {
	const n = normalizeUsage({ "usage.input": 120, "usage.output": 18, "usage.cache_read": 40 });
	assert.equal(n.input, 120);
	assert.equal(n.cacheRead, 40);
	assert.equal(n.contextTokens, 178);
});

test("normalizeUsage: 仅 totalTokens 兜底（诚实缺口）", () => {
	const n = normalizeUsage({ totalTokens: 500 });
	assert.equal(n.contextTokens, 500);
	assert.equal(n.input, 0);
});

test("normalizeUsage: 全零/空输入", () => {
	assert.equal(normalizeUsage(undefined).contextTokens, 0);
	assert.equal(normalizeUsage({}).contextTokens, 0);
});

// ---------- F02 contextSeries 串线隔离 ----------

const snap = (traceId, invocationId, epochMs, usedTokens, model = "m1", scope = "post_response_context") => ({
	...base,
	eventId: `e-${traceId}-${epochMs}-${Math.random().toString(36).slice(2, 5)}`,
	traceId,
	invocationId,
	spanId: `sp-${epochMs}-${Math.random().toString(36).slice(2, 5)}`,
	epochMs,
	usedTokens,
	model,
	scope,
});

test("F02: 主/子 Agent 并行——diff 不跨序列误判增长", () => {
	// 主 Agent 序列：1000 → 1100（+100）；子 Agent 序列：5000 → 4000（-1000，下降）
	// 时间交错排列。若不按序列隔离，相邻比较会把子 Agent 下降误判为主 Agent 的变化。
	const events = [
		snap("t-main", "inv-main", 1000, 1000),
		snap("t-sub", "inv-sub", 1500, 5000),
		snap("t-main", "inv-main", 2000, 1100),
		snap("t-sub", "inv-sub", 2500, 4000),
	];
	const diffs = diffContextSnapshots(events);
	// 每条 diff 的 comparable 应为 0（序列都切换了）——不存在跨序列相邻比较
	for (const d of diffs) {
		assert.equal(Number(d.attrs?.comparable), 0, `跨序列比较被误判可比: ${JSON.stringify(d.attrs)}`);
	}
});

test("F02: growth 规则不跨序列误判增长", () => {
	// 主 Agent 平稳（1000→1050），子 Agent 从 4000 骤降到 500——
	// 若不隔离：prev=main 1050 → curr=sub 500 差为负不触发；反过来 sub 在前则 +550 可能误触发。
	// 构造跨序列相邻差超过阈值（sub 500 → main 1050 = +550）但序列不同：
	const events = [
		snap("t-sub", "inv-sub", 1000, 500),
		snap("t-main", "inv-main", 2000, 1050),
	];
	const findings = detectAnomalies(events, { growthTokensAtLeast: 400 });
	assert.equal(findings.length, 0); // 跨序列不得判增长
});

test("F02: consecutiveGrowth 按序列独立计数", () => {
	// 序列 A 连续增长 2 轮 + 序列 B 单轮——若不隔离：B 的单轮增长混入 A 序列可能凑满 3 轮
	const events = [
		snap("t-a", "inv-a", 1000, 100),
		snap("t-b", "inv-b", 1100, 900),
		snap("t-a", "inv-a", 2000, 150),
		snap("t-b", "inv-b", 2100, 850),
		snap("t-a", "inv-a", 3000, 200),
	];
	const findings = detectAnomalies(events, { consecutiveGrowthRounds: 3 });
	// A 序列只有 2 次相邻增长（<3），B 无增长——不应触发
	const cg = findings.filter((f) => f.rule.startsWith("consecutiveGrowth"));
	assert.equal(cg.length, 0);
});

test("F02: compaction 前后快照跨序列 → incomparable", () => {
	const events = [
		snap("t-a", "inv-a", 1000, 4000, "m1"),
		snap("t-b", "inv-b", 2000, 1000, "m2"), // 不同序列（不同 model/conversation）
	];
	const spans = assembleSpans([
		{ ...base, eventId: "cs", spanId: "cp", type: "start", kind: "compaction", epochMs: 1500, traceId: "t-a" },
		{ ...base, eventId: "ce", spanId: "cp", type: "end", kind: "compaction", durationMs: 100, status: "ok", epochMs: 1800, traceId: "t-a" },
	]).spans;
	const a = compactionAnalysis(events, spans);
	assert.equal(a.comparableRatios.length, 0);
	assert.equal(a.incomparableCount, 1);
});

test("F02: growthAttribution 的 llm 增量按序列分组", () => {
	const mk = (traceId, invocationId, epochMs, inputTokens) => ({
		...base,
		eventId: `l-${epochMs}-${invocationId}`,
		traceId,
		invocationId,
		kind: "llm.request",
		type: "end",
		epochMs,
		attrs: { inputTokens },
	});
	const events = [
		mk("t-main", "inv-main", 1000, 1000),
		mk("t-sub", "inv-sub", 1500, 5000), // 子 Agent 高位起点：不与主序列比较
		mk("t-main", "inv-main", 2000, 1400), // 主序列 +400
	];
	const rows = growthAttribution(events, []);
	const main = rows.find((r) => r.source === "llm.input.growth");
	assert.equal(main?.tokensSum, 400); // 只有主序列内增量被计
});
