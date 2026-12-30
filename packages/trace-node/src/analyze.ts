// P2 归因查询扩展：快照 diff（CTX-07）、增长来源排行（CTX-05）、压缩分析（CMP-03/04）、attempt 语义（T06/T11）
// 纯聚合函数，输入为查询层产物（events / spans / contextSnapshots）；不在执行线程调用
import type { AssembledSpan } from "./query.js";
import type { ContextSnapshot, TraceEvent } from "@mickorz/trace-core";

/** context.build 快照事件形态：入队时已补齐事件元数据，业务字段来自 ContextSnapshot */
type SnapshotEvent = TraceEvent & Partial<Pick<ContextSnapshot, "scope" | "model" | "usedTokens" | "trigger" | "source">>;

/** 相邻上下文快照 diff（CTX-07）：口径变化标记 scope/边界，不做文本相似度归因（禁令 CTX-07） */
export function diffContextSnapshots(snapshots: SnapshotEvent[]): SnapshotEvent[] {
	const out: TraceEvent[] = [];
	const sorted = [...snapshots].sort((a, b) => a.epochMs - b.epochMs);
	for (let i = 1; i < sorted.length; i++) {
		const prev = sorted[i - 1]!;
		const curr = sorted[i]!;
		const comparable = prev.scope === curr.scope && prev.model === curr.model;
		out.push({
			...curr,
			attrs: {
				deltaTokens: comparable && curr.usedTokens != null && prev.usedTokens != null ? curr.usedTokens - prev.usedTokens : 0,
				comparable: comparable ? 1 : 0,
				// 不可比原因：模型切换或 scope 变化（需求文档 4.2：压缩前后须同模型同 scope 才可比）
				...(!comparable ? { incomparableReason: prev.model !== curr.model ? "model_changed" : "scope_changed" } : {}),
			},
		} as TraceEvent);
	}
	return out;
}

export interface GrowthSourceRow {
	source: string;
	count: number;
	bytesSum: number;
	tokensSum: number;
}

/** 增长来源排行（CTX-05）：单次增量口径，按贡献降序
 * 来源：llm.request（inputTokens 增量 = 上下文增长）、tool.execute（resultBytes）、compaction（释放为负贡献单列） */
export function growthAttribution(events: TraceEvent[], spans: AssembledSpan[]): GrowthSourceRow[] {
	const rows = new Map<string, GrowthSourceRow>();
	const bump = (source: string, count: number, bytes: number, tokens: number) => {
		const row = rows.get(source) ?? { source, count: 0, bytesSum: 0, tokensSum: 0 };
		row.count += count;
		row.bytesSum += bytes;
		row.tokensSum += tokens;
		rows.set(source, row);
	};
	// llm input 增量（按相邻请求 inputTokens 差）：上下文增长的主流水线口径
	const llmEnds = events.filter((e) => e.kind === "llm.request" && e.type === "end" && e.attrs?.inputTokens != null).sort((a, b) => a.epochMs - b.epochMs);
	let prevInput: number | null = null;
	for (const e of llmEnds) {
		const input = Number(e.attrs?.inputTokens);
		if (prevInput != null) {
			const delta = input - prevInput;
			if (delta > 0) bump("llm.input.growth", 1, 0, delta);
		}
		prevInput = input;
	}
	// 工具结果字节（storedResultBytes 口径：span attrs.resultBytes）
	for (const s of spans) {
		if (s.kind === "tool.execute") {
			bump(`tool.result:${String(s.attrs?.toolName ?? s.attrs?.["tool.name"] ?? "unknown")}`, 1, Number(s.attrs?.resultBytes ?? 0), 0);
		}
	}
	// 压缩释放（负贡献）：compaction span 结束前后最近 contextSnapshot 的 usedTokens 差（同 model 同 scope 才计）
	const compactions = spans.filter((s) => s.kind === "compaction");
	const ctx = events.filter((e) => e.kind === "context.build").sort((a, b) => a.epochMs - b.epochMs) as SnapshotEvent[];
	for (const c of compactions) {
		const before = [...ctx].reverse().find((s) => s.epochMs <= c.epochStartMs && s.usedTokens != null);
		const after = ctx.find((s) => s.epochMs >= (c.epochEndMs ?? c.epochStartMs) && s.usedTokens != null);
		if (before && after && before.model === after.model && before.scope === after.scope && before.usedTokens != null && after.usedTokens != null) {
			bump("compaction.release", 1, 0, after.usedTokens - before.usedTokens);
		}
	}
	return [...rows.values()].sort((a, b) => Math.abs(b.tokensSum) + b.bytesSum - (Math.abs(a.tokensSum) + a.bytesSum));
}

export interface CompactionAnalysis {
	/** 逻辑压缩次数（span 级） */
	total: number;
	byStatus: Record<string, number>;
	/** 可比前后占用的压缩率列表（before>0 时计算）；不可比单列 */
	comparableRatios: number[];
	incomparableCount: number;
	totalDurationMs: number;
}

/** 压缩分析（CMP-03/04）：次数、状态分布、总耗时、可比压缩率（不把摘要模型 Token 与释放的 Context Token 混为一项） */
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
		const before = [...ctx].reverse().find((s) => s.epochMs <= c.epochStartMs && s.usedTokens != null);
		const after = ctx.find((s) => s.epochMs >= (c.epochEndMs ?? c.epochStartMs) && s.usedTokens != null);
		if (before && after && before.model === after.model && before.scope === after.scope && (before.usedTokens ?? 0) > 0 && before.usedTokens != null && after.usedTokens != null) {
			comparableRatios.push((before.usedTokens - after.usedTokens) / before.usedTokens);
		} else {
			incomparableCount += 1;
		}
	}
	return { total: compactions.length, byStatus, comparableRatios, incomparableCount, totalDurationMs };
}

export interface AttemptGroup {
	identityKey: string;
	attempts: { attempt: number; status: string; phase: string; outcome: string }[];
	/** 语义区分：一次逻辑压缩/运行的多个 attempt 不重复计数（T11/CMP-04） */
	logicalRuns: number;
	maxAttempt: number;
}

/** attempt 语义分析（T06/T11）：按 identity（invocationId+traceId）分组，attempt 递增序列可视化 */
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
