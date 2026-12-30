// P2 归因查询扩展：快照 diff（CTX-07）、增长来源排行（CTX-05）、压缩分析（CMP-03/04）、attempt 语义（T06/T11）、异常规则（CTX-08）
// 纯聚合函数，输入为查询层产物（events / spans / contextSnapshots）；不在执行线程调用
// F02（P0-2 修复）：全部相邻比较/增长判定按 contextSeriesId 隔离——主/子 Agent 并行时序列互不串线
import type { AssembledSpan } from "./query.js";
import type { ContextSnapshot, TraceEvent } from "@mickorz/trace-core";

/** context.build 快照事件形态：入队时已补齐事件元数据，业务字段来自 ContextSnapshot */
type SnapshotEvent = TraceEvent & Partial<Pick<ContextSnapshot, "scope" | "model" | "usedTokens" | "trigger" | "source">>;

/** 上下文序列 ID（F02）：以对话上下文实例 + 模型 + 口径划分连续序列——跨序列禁止相邻比较（防串线假增长） */
export function contextSeriesId(e: { traceId?: string; conversationId?: string; agentId?: string; invocationId?: string; model?: string; scope?: string }): string {
	return [e.traceId ?? "", e.conversationId ?? e.invocationId ?? e.agentId ?? "", e.model ?? "unknown", e.scope ?? "unknown"].join("|");
}

// ---------- CTX-07 快照 diff ----------

/** 同一 contextSeries 内相邻快照 diff；口径变化标记 scope/边界，不做文本相似度归因（禁令 CTX-07） */
export function diffContextSnapshots(snapshots: SnapshotEvent[]): SnapshotEvent[] {
	const out: SnapshotEvent[] = [];
	const sorted = [...snapshots].sort((a, b) => a.epochMs - b.epochMs);
	for (let i = 1; i < sorted.length; i++) {
		const prev = sorted[i - 1]!;
		const curr = sorted[i]!;
		const comparable = prev.scope === curr.scope && prev.model === curr.model && contextSeriesId(prev) === contextSeriesId(curr);
		out.push({
			...curr,
			attrs: {
				deltaTokens: comparable && curr.usedTokens != null && prev.usedTokens != null ? curr.usedTokens - prev.usedTokens : 0,
				comparable: comparable ? 1 : 0,
				...(!comparable ? { incomparableReason: prev.model !== curr.model ? "model_changed" : "scope_changed" } : {}),
			},
		} as SnapshotEvent);
	}
	return out;
}

// ---------- CTX-05 增长来源排行 ----------

export interface GrowthSourceRow {
	source: string;
	count: number;
	bytesSum: number;
	tokensSum: number;
}

/**
 * 增长来源排行（F03 字段标准化后 CLI/Durable 同口径）：
 * - llm 增量：同一 (traceId|invocationId|model) 序列内相邻请求 inputTokens（非缓存）差——缓存命中不产生新增上下文；
 * - tool 字节：span attrs.resultBytes（CLI 侧）或 tool.name（durable 侧，无字节时计数）；
 * - compaction.release：压缩释放为负贡献（同 series 前后快照）。
 * 排序单一 tokens 单位（bytes 不与 tokens 相加，P1-1 修正）。
 */
export function growthAttribution(events: TraceEvent[], spans: AssembledSpan[], mode: "delta" | "cumulative" = "delta"): GrowthSourceRow[] {
	const rows = new Map<string, GrowthSourceRow>();
	const bump = (source: string, count: number, bytes: number, tokens: number) => {
		const row = rows.get(source) ?? { source, count: 0, bytesSum: 0, tokensSum: 0 };
		row.count += count;
		row.bytesSum += bytes;
		row.tokensSum += tokens;
		rows.set(source, row);
	};

	const llmEnds = events.filter((e) => e.kind === "llm.request" && e.type === "end").sort((a, b) => a.epochMs - b.epochMs);
	const seriesPrev = new Map<string, number>();
	const seriesLast = new Map<string, TraceEvent>();
	const epochOf = (e: TraceEvent) => e.epochMs;
	for (const e of llmEnds) {
		const attrs = (e.attrs ?? {}) as Record<string, unknown>;
		const input = Number(attrs.inputTokens ?? 0);
		if (input <= 0) continue;
		const series = [e.traceId ?? "", e.invocationId ?? e.agentId ?? "", String(attrs.model ?? "")].join("|");
		const prevInput = seriesPrev.get(series);
		if (mode === "cumulative") {
			// 累计留存口径：每序列只取最后一次请求的 input（当前上下文存量），一次计数
			const last = seriesLast.get(series);
			if (last === undefined || epochOf(e) >= epochOf(last)) seriesLast.set(series, e);
		} else if (prevInput != null) {
			const delta = input - prevInput;
			if (delta > 0) bump("llm.input.growth", 1, 0, delta);
		}
		seriesPrev.set(series, input);
	}

	for (const s of spans) {
		if (s.kind === "tool.execute") {
			bump(`tool.result:${String(s.attrs?.toolName ?? s.attrs?.["tool.name"] ?? "unknown")}`, 1, Number(s.attrs?.resultBytes ?? 0), 0);
		}
	}

	const compactions = spans.filter((s) => s.kind === "compaction");
	const ctx = events.filter((e) => e.kind === "context.build").sort((a, b) => a.epochMs - b.epochMs) as SnapshotEvent[];
	for (const c of compactions) {
		const before = [...ctx].reverse().find((s) => s.epochMs <= c.epochStartMs && s.usedTokens != null);
		if (!before) continue;
		const series = contextSeriesId(before);
		const after = ctx.find((s) => s.epochMs >= (c.epochEndMs ?? c.epochStartMs) && s.usedTokens != null && contextSeriesId(s) === series);
		if (after && before.usedTokens != null && after.usedTokens != null) {
			bump("compaction.release", 1, 0, after.usedTokens - before.usedTokens);
		}
	}

	if (mode === "cumulative") {
		// 累计口径行：每序列最后一次 input 计入（当前上下文存量来源）
		for (const [, last] of seriesLast) {
			const input = Number((last.attrs ?? {})["inputTokens"] ?? 0);
			if (input > 0) bump("llm.context.retained", 1, 0, input);
		}
	}
	return [...rows.values()].sort((a, b) => b.tokensSum - a.tokensSum); // 单一 tokens 单位降序（P1-1）
}

// ---------- CMP-03/04 压缩分析 ----------

export interface CompactionAnalysis {
	/** 逻辑压缩次数（span 级） */
	total: number;
	byStatus: Record<string, number>;
	/** 可比前后占用的压缩率列表（before>0 时计算）；不可比单列 */
	comparableRatios: number[];
	incomparableCount: number;
	totalDurationMs: number;
}

/** 压缩分析：次数、状态分布、总耗时、可比压缩率（前后快照必须同一 contextSeries；不把摘要模型 Token 与释放的 Context Token 混为一项） */
export function compactionAnalysis(events: TraceEvent[], spans: AssembledSpan[]): CompactionAnalysis {
	const compactions = spans.filter((s) => s.kind === "compaction");
	const byStatus: Record<string, number> = {};
	let totalDurationMs = 0;
	for (const c of compactions) {
		byStatus[c.status] = (byStatus[c.status] ?? 0) + 1;
		totalDurationMs += c.durationMs ?? 0;
	}
	const ctx = events.filter((e) => e.kind === "context.build").sort((a, b) => a.epochMs - b.epochMs) as SnapshotEvent[];
	const comparableRatios: number[] = [];
	let incomparableCount = 0;
	for (const c of compactions) {
		// 以压缩前最近快照的 contextSeries 为准，前后快照同序列才可比
		const before = [...ctx].reverse().find((s) => s.epochMs <= c.epochStartMs && s.usedTokens != null);
		if (!before) {
			incomparableCount += 1;
			continue;
		}
		const series = contextSeriesId(before);
		const after = ctx.find((s) => s.epochMs >= (c.epochEndMs ?? c.epochStartMs) && s.usedTokens != null && contextSeriesId(s) === series);
		if (after && before.usedTokens != null && after.usedTokens != null && before.usedTokens > 0) {
			comparableRatios.push((before.usedTokens - after.usedTokens) / before.usedTokens);
		} else {
			incomparableCount += 1;
		}
	}
	return { total: compactions.length, byStatus, comparableRatios, incomparableCount, totalDurationMs };
}

// ---------- T06/T11 attempt 语义 ----------

export interface AttemptGroup {
	identityKey: string;
	attempts: { attempt: number; status: string; phase: string; outcome: string }[];
	/** 语义区分：一次逻辑压缩/运行的多个 attempt 不重复计数（T11/CMP-04） */
	logicalRuns: number;
	maxAttempt: number;
}

/** attempt 语义分析：按 identity（traceId+invocationId）分组，attempt 递增序列 */
export function attemptAnalysis(events: TraceEvent[]): AttemptGroup[] {
	const groups = new Map<string, AttemptGroup>();
	for (const e of events) {
		if (e.kind !== "attempt" && e.kind !== "retry.backoff") continue;
		const key = `${e.traceId}:${e.invocationId}`;
		const g = groups.get(key) ?? { identityKey: key, attempts: [], logicalRuns: 0, maxAttempt: 0 };
		const attempt = e.attempt ?? 0;
		g.attempts.push({ attempt, status: e.status ?? "unknown", phase: e.kind, outcome: String(e.attrs?.outcome ?? "") });
		g.maxAttempt = Math.max(g.maxAttempt, attempt);
		groups.set(key, g);
	}
	for (const g of groups.values()) g.attempts.sort((a, b) => a.attempt - b.attempt);
	return [...groups.values()];
}

// ---------- CTX-08 异常规则 ----------

export interface AnomalyRule {
	/** 单次增长 >= N tokens（同一 contextSeries 内可比增量） */
	growthTokensAtLeast?: number;
	/** 占用 >= 百分比（contextWindow 的 %） */
	usagePercentAtLeast?: number;
	/** 连续增长轮数（同一序列内连续正增长快照数） */
	consecutiveGrowthRounds?: number;
}

export interface AnomalyFinding {
	rule: string;
	detail: string;
	epochMs: number;
}

/** CTX-08 可配置异常规则：默认阈值仅为示例（可调整，非业务压缩阈值——需求文档 5.2 CTX-08） */
export function detectAnomalies(snapshots: TraceEvent[], rules: AnomalyRule = { growthTokensAtLeast: 8192, usagePercentAtLeast: 80, consecutiveGrowthRounds: 3 }): AnomalyFinding[] {
	const findings: AnomalyFinding[] = [];
	const sorted = [...snapshots].sort((a, b) => a.epochMs - b.epochMs);
	const usedOf = (e: TraceEvent) => Number((e as unknown as Record<string, unknown>).usedTokens ?? 0);
	const windowOf = (e: TraceEvent) => Number((e as unknown as Record<string, unknown>).contextWindowTokens ?? 0);

	if (rules.growthTokensAtLeast != null) {
		for (const [i, curr] of sorted.entries()) {
			if (i === 0) continue;
			const prev = sorted[i - 1]!;
			if (contextSeriesId(prev) !== contextSeriesId(curr)) continue; // F02：跨序列不判增长
			const delta = usedOf(curr) - usedOf(prev);
			if (delta >= rules.growthTokensAtLeast) {
				findings.push({ rule: `growth>=${rules.growthTokensAtLeast}`, detail: `单次增长 ${delta} tokens`, epochMs: curr.epochMs });
			}
		}
	}
	if (rules.usagePercentAtLeast != null) {
		for (const e of sorted) {
			const win = windowOf(e);
			const used = usedOf(e);
			if (win > 0 && (used / win) * 100 >= rules.usagePercentAtLeast) {
				findings.push({ rule: `usage>=${rules.usagePercentAtLeast}%`, detail: `占用 ${(used / win * 100).toFixed(1)}%`, epochMs: e.epochMs });
			}
		}
	}
	if (rules.consecutiveGrowthRounds != null && rules.consecutiveGrowthRounds > 1) {
		// F02：按 contextSeries 分组独立计数（跨序列不连续判定）
		const bySeries = new Map<string, TraceEvent[]>();
		for (const e of sorted) {
			const s = contextSeriesId(e);
			const arr = bySeries.get(s);
			if (arr) arr.push(e);
			else bySeries.set(s, [e]);
		}
		for (const seriesEvents of bySeries.values()) {
			let streak = 0;
			for (const [i, curr] of seriesEvents.entries()) {
				if (i === 0) {
					streak = 0;
					continue;
				}
				if (usedOf(curr) > usedOf(seriesEvents[i - 1]!)) {
					streak += 1;
					if (streak >= rules.consecutiveGrowthRounds) {
						findings.push({ rule: `consecutiveGrowth>=${rules.consecutiveGrowthRounds}`, detail: `连续 ${streak} 轮增长`, epochMs: curr.epochMs });
						streak = 0;
					}
				} else {
					streak = 0;
				}
			}
		}
	}
	return findings;
}
