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
export interface CategoryRow {
	category: string;
	tokens: number;
	/** 数据来源置信：reported（provider 报告）/ estimated（估算）/ unknown */
	accuracy: "reported" | "estimated" | "unknown";
	/** 关联来源（toolCallId / spanId / 文件路径等，可下钻键） */
	sourceIds: string[];
}

export interface ClassificationResult {
	/** 分类行（按 tokens 降序；单一单位排序，不混字节） */
	rows: CategoryRow[];
	/** provider 报告的总量（口径基准） */
	reportedTotal: number;
	/** 已归因分类之和（注意：tool_result 估算与 messages_history 增量口径存在重叠，见 overlapNote） */
	attributedSum: number;
	/** 未归因剩余 = reportedTotal - attributedSum（可为负：估算高估） */
	unattributed: number;
	/** 口径重叠说明（诚实标注，不掩盖） */
	overlapNote: string;
}

/**
 * CTX-03/CTX-05 分类（F04 修正版）：
 * - tool_result：span attrs.resultBytes ÷4 换算 token（estimated）；
 * - messages_history：相邻 llm 请求的 inputTokens 非缓存增量；
 * - 【口径重叠警告】下一轮请求的 input 增量本身包含此前工具结果——两行不可相加当作总增长，
 *   分别列出供人工对照；unattributed 以 provider 报告总量为基准计算。
 * - 排序单一 tokens 单位（P1-1 修正：字节与 token 不相加）。
 */
export function classifyContext(events: TraceEvent[], spans: AssembledSpan[]): ClassificationResult {
	const rows = new Map<string, CategoryRow>();
	const row = (category: string, accuracy: CategoryRow["accuracy"] = "estimated"): CategoryRow => {
		const r = rows.get(category) ?? { category, tokens: 0, accuracy, sourceIds: [] };
		rows.set(category, r);
		return r;
	};

	// system prompt（持久化 entries 形态中的 system message entry）
	const systemEntries = events.filter((e) => {
		const msg = (e as unknown as Record<string, unknown>).message;
		return msg != null && JSON.stringify(msg).includes('"role":"system"');
	});
	if (systemEntries.length > 0) {
		const r = row("system_prompt", "estimated");
		r.sourceIds.push(`system_entries:${systemEntries.length}`);
	}

	// 工具结果（resultBytes 换算 token，estimated）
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

	// messages_history：相邻 llm 请求的非缓存 input 增量（F03 统一字段后 CLI/Durable 同口径）
	const llmEnds = events
		.filter((e) => e.kind === "llm.request" && e.type === "end" && Number((e.attrs as unknown as Record<string, unknown> | undefined)?.inputTokens ?? 0) > 0)
		.sort((a, b) => a.epochMs - b.epochMs);
	let prev: number | null = null;
	for (const e of llmEnds) {
		const input = Number((e.attrs as unknown as Record<string, unknown>).inputTokens);
		if (prev != null && input - prev > 0) {
			row("messages_history").tokens += input - prev;
			row("messages_history").sourceIds.push(e.spanId);
		}
		prev = input;
	}

	// 以 provider 报告总量为基准计算未归因剩余
	const lastUsage = llmEnds.at(-1);
	const reportedTotal = Number((lastUsage?.attrs as unknown as Record<string, unknown> | undefined)?.contextTokens ?? (lastUsage?.attrs as unknown as Record<string, unknown> | undefined)?.totalTokens ?? 0);
	const attributedSum = [...rows.values()].reduce((a, r) => a + r.tokens, 0);
	const unattributed = reportedTotal > 0 ? reportedTotal - attributedSum : 0;

	const sortedRows = [...rows.values()].sort((a, b) => b.tokens - a.tokens); // 单一 tokens 单位降序
	return {
		rows: sortedRows,
		reportedTotal,
		attributedSum,
		unattributed,
		overlapNote: "tool_result(估算) 与 messages_history(增量) 口径存在重叠——增量已含此前工具结果，两行不可相加当总增长；以 reportedTotal 与 unattributed 为准",
	};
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

// 异常规则（CTX-08）实现已收敛至 analyze.ts 的 detectAnomalies（含 F02 contextSeries 隔离）

