// P2 余项：CTX-03 分类全集、CTX-06 sourceId 下钻、CTX-08 异常规则
import type { TraceEvent } from "@mickorz/trace-core";
import type { AssembledSpan } from "./query.js";

/** SnapshotEvent：context.build 快照事件（入队时补齐元数据，业务字段来自 ContextSnapshot） */
type SnapshotEvent = TraceEvent & Partial<Record<string, unknown>>;

// ---------- CTX-03 分类全集 ----------

export interface CategoryRow {
	category: string;
	tokens: number;
	/** 数据来源置信：reported（provider 报告）/ estimated（估算）/ unknown */
	accuracy: "reported" | "estimated" | "unknown";
	/** 关联来源（toolCallId / spanId / 文件路径等，可下钻键） */
	sourceIds: string[];
}

/**
 * CTX-03 上下文分类全集（基础四类 + unknown，避免重叠归类）：
 * - system_prompt：请求 payload 中 system 角色（由 before_provider_request 层记录，此处从 span attrs 汇总）
 * - tool_result：tool.execute span 的 resultBytes / 关联 llm 增量
 * - messages_history：llm.request 的 inputTokens 增量（非工具轮）
 * - unknown：无法归因的增量（诚实保留）
 * 口径说明：分类为估算（estimated）除非 provider 明确报告分类（当前无 provider 支持）。
 */
export function classifyContext(events: TraceEvent[], spans: AssembledSpan[]): CategoryRow[] {
	const rows = new Map<string, CategoryRow>();
	const row = (category: string, accuracy: CategoryRow["accuracy"] = "estimated"): CategoryRow => {
		const r = rows.get(category) ?? { category, tokens: 0, accuracy, sourceIds: [] };
		rows.set(category, r);
		return r;
	};

	// system prompt（持久化 entries 形态中的 system message entry；由查询层传入 events 时已含）
	const systemBytes = events
		.filter((e) => (e as unknown as Record<string, unknown>).message != null && String((e as unknown as Record<string, unknown>).message).includes('"role":"system"')).length;
	if (systemBytes > 0) row("system_prompt", "estimated").sourceIds.push(`system_entries:${systemBytes}`);

	// 工具结果（resultBytes 换算 token 估算：字节÷4，标注 estimated）
	for (const s of spans) {
		if (s.kind === "tool.execute") {
			const bytes = Number(s.attrs?.resultBytes ?? 0);
			if (bytes > 0) {
				const r = row("tool_result");
				r.tokens += Math.ceil(bytes / 4);
				r.sourceIds.push(String(s.attrs?.toolCallId ?? s.spanId));
			}
		}
	}

	// llm input 增量 → messages_history（相邻请求增量，非工具轮次部分无法拆分时整体计入）
	const llmEnds = events
		.filter((e) => e.kind === "llm.request" && e.type === "end" && Number((e.attrs as Record<string, unknown> | undefined)?.inputTokens ?? 0) > 0)
		.sort((a, b) => a.epochMs - b.epochMs);
	let prev: number | null = null;
	for (const e of llmEnds) {
		const input = Number((e.attrs as Record<string, unknown>).inputTokens);
		if (prev != null && input - prev > 0) {
			row("messages_history").tokens += input - prev;
			row("messages_history").sourceIds.push(e.spanId);
		}
		prev = input;
	}

	// unknown：总量（provider 报告）与已归因分类的差额（诚实保留差额，不强行精确）
	const lastUsage = llmEnds.at(-1);
	const totalReported = Number((lastUsage?.attrs as Record<string, unknown> | undefined)?.totalTokens ?? 0);
	if (totalReported > 0) {
		const attributed = [...rows.values()].reduce((a, r) => a + r.tokens, 0);
		const unknown = totalReported - attributed;
		if (unknown > 0) row("unknown", "estimated").tokens += unknown;
		else row("reported_total", "reported").tokens += totalReported;
	}
	return [...rows.values()];
}

// ---------- CTX-06 sourceId 下钻 ----------

/**
 * 按来源键下钻：检索 spanId / toolCallId / dispatchKey / 文件路径相关的事件与 span。
 * 正文不在此返回（正文经宿主既有鉴权读取接口按需获取，NFR-09）；只返回定位元数据。
 */
export function drillDown(events: TraceEvent[], spans: AssembledSpan[], sourceId: string): { events: TraceEvent[]; spans: AssembledSpan[] } {
	const key = sourceId.toLowerCase();
	const matchedEvents = events.filter((e) => {
		const er = e as unknown as Record<string, unknown>;
		if (String(e.spanId).toLowerCase() === key || String(e.eventId).toLowerCase() === key || String(er.toolCallId ?? "").toLowerCase() === key) return true;
		const attrs = e.attrs as unknown as Record<string, unknown> | undefined;
		if (attrs) {
			for (const v of Object.values(attrs)) {
				if (typeof v === "string" && v.toLowerCase().includes(key)) return true;
			}
		}
		return false;
	});
	const matchedSpans = spans.filter((s) => {
		if (String(s.spanId).toLowerCase() === key) return true;
		const attrs = s.attrs ?? {};
		for (const v of Object.values(attrs)) {
			if (typeof v === "string" && v.toLowerCase().includes(key)) return true;
		}
		return false;
	});
	return { events: matchedEvents, spans: matchedSpans };
}

// ---------- CTX-08 异常规则 ----------

export interface AnomalyRule {
	/** 单次增长 >= N tokens（上下文快照可比增量） */
	growthTokensAtLeast?: number;
	/** 占用 >= 百分比（contextWindow 的 %） */
	usagePercentAtLeast?: number;
	/** 连续增长轮数（连续正增长快照数） */
	consecutiveGrowthRounds?: number;
}

export interface AnomalyFinding {
	rule: string;
	detail: string;
	epochMs: number;
}

/**
 * CTX-08 可配置异常规则：默认阈值仅为示例（可调整，非业务压缩阈值——需求文档 5.2 CTX-08）。
 */
export function detectAnomalies(snapshots: TraceEvent[], rules: AnomalyRule = { growthTokensAtLeast: 8192, usagePercentAtLeast: 80, consecutiveGrowthRounds: 3 }): AnomalyFinding[] {
	const findings: AnomalyFinding[] = [];
	const sorted = [...snapshots].sort((a, b) => a.epochMs - b.epochMs);
	const usedOf = (e: TraceEvent) => Number((e as unknown as Record<string, unknown>).usedTokens ?? 0);
	const windowOf = (e: TraceEvent) => Number((e as unknown as Record<string, unknown>).contextWindowTokens ?? 0);

	if (rules.growthTokensAtLeast != null) {
		for (const [i, curr] of sorted.entries()) {
			if (i === 0) continue;
			const prev = sorted[i - 1]!;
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
		let streak = 0;
		for (const [i, curr] of sorted.entries()) {
			if (i === 0) {
				streak = 0;
				continue;
			}
			if (usedOf(curr) > usedOf(sorted[i - 1]!)) {
				streak += 1;
				if (streak >= rules.consecutiveGrowthRounds) {
					findings.push({ rule: `consecutiveGrowth>=${rules.consecutiveGrowthRounds}`, detail: `连续 ${streak} 轮增长`, epochMs: curr.epochMs });
					streak = 0; // 一轮报警后重新计数，避免连续刷屏
				}
			} else {
				streak = 0;
			}
		}
	}
	return findings;
}
