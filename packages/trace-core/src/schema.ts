// Agent Profiler trace schema v1（需求文档第 4 节契约）
// 单位纪律：epochMs 用于跨进程展示/对齐，durationMs 用于同进程单调耗时；ID 禁止用显示名称回退。

export const SCHEMA_VERSION = 1;

export type SpanKind =
	| "session.run"
	| "workflow.step"
	| "attempt"
	| "agent.run"
	| "agent.initialize"
	| "skill.load"
	| "context.build"
	| "llm.request"
	| "llm.thinking"
	| "llm.output"
	| "tool.execute"
	| "agent.wait"
	| "scheduler.wait"
	| "storage.commit"
	| "storage.restore"
	| "compaction"
	| "retry.backoff"
	| "web.delivery";

export type SpanStatus = "running" | "ok" | "error" | "canceled" | "interrupted" | "unknown";

export type RuntimeKind = "pi-cli" | "pi-durable";

export interface TraceIdentity {
	/** 用户会话 */
	sessionId: string;
	/** 一次根 run 的追踪 ID；重试与恢复保留 */
	traceId: string;
	runId: string;
	/** 稳定 Agent 逻辑 ID */
	agentId: string;
	/** 具体调用实例 */
	invocationId: string;
	attempt: number;
	stepId?: string;
	parentAgentId?: string;
	/** Durable conversation 映射 */
	conversationId?: string;
	runtime: RuntimeKind;
	processInstanceId: string;
}

export type TraceEventType = "start" | "end" | "point";

/** 属性值仅限标量；对象/数组必须拆为标量属性（NFR 轻量事件约束） */
export type TraceAttrValue = string | number | boolean;

export interface TraceEvent extends TraceIdentity {
	schemaVersion: typeof SCHEMA_VERSION;
	eventId: string;
	/** producer 内单调递增 */
	sequence: number;
	spanId: string;
	parentSpanId?: string;
	type: TraceEventType;
	kind: SpanKind;
	epochMs: number;
	/** 同进程单调时钟测量 */
	durationMs?: number;
	status?: SpanStatus;
	attrs?: Record<string, TraceAttrValue>;
}

export type ContextTrigger =
	| "initial"
	| "before_model"
	| "after_model"
	| "after_tool"
	| "after_subagent"
	| "before_compaction"
	| "after_compaction"
	| "model_changed";

export type ContextSource = "provider_usage" | "runtime_estimate" | "unknown";
export type ContextScope = "projected_context" | "sent_input" | "post_response_context";
export type BreakdownAccuracy = "reported" | "estimated" | "unknown";

export interface ContextBreakdownItem {
	category: string;
	sourceId?: string;
	tokens?: number;
	bytes?: number;
	accuracy: BreakdownAccuracy;
}

export interface ContextSnapshot extends TraceIdentity {
	schemaVersion: typeof SCHEMA_VERSION;
	eventId: string;
	epochMs: number;
	requestId?: string;
	relatedSpanId?: string;
	trigger: ContextTrigger;
	provider: string;
	model: string;
	contextWindowTokens?: number;
	usedTokens?: number;
	reservedTokens?: number;
	source: ContextSource;
	scope: ContextScope;
	breakdown?: ContextBreakdownItem[];
	inputTokens?: number;
	outputTokens?: number;
	cacheReadTokens?: number;
	cacheWriteTokens?: number;
}

const SPAN_KINDS: readonly SpanKind[] = [
	"session.run", "workflow.step", "attempt", "agent.run", "agent.initialize", "skill.load",
	"context.build", "llm.request", "llm.thinking", "llm.output", "tool.execute", "agent.wait",
	"scheduler.wait", "storage.commit", "storage.restore", "compaction", "retry.backoff", "web.delivery",
];

const SPAN_STATUSES: readonly SpanStatus[] = ["running", "ok", "error", "canceled", "interrupted", "unknown"];
const EVENT_TYPES: readonly TraceEventType[] = ["start", "end", "point"];

/**
 * 轻量运行时校验：仅验证事件元数据完整性与枚举合法性（metadata-only 原则下正文不存在）。
 * 返回错误消息；合法返回 null。入队前的第二道防线（第一道在采集源头构造）。
 */
export function validateTraceEvent(event: unknown): string | null {
	if (typeof event !== "object" || event === null) return "event 必须是对象";
	const e = event as Record<string, unknown>;
	if (e.schemaVersion !== SCHEMA_VERSION) return `schemaVersion 必须为 ${SCHEMA_VERSION}`;
	for (const key of ["eventId", "spanId", "sessionId", "traceId", "runId", "agentId", "invocationId", "processInstanceId"]) {
		if (typeof e[key] !== "string" || (e[key] as string).length === 0) return `${key} 必须为非空字符串`;
	}
	if (!Number.isInteger(e.attempt) || (e.attempt as number) < 0) return "attempt 必须为非负整数";
	if (!Number.isInteger(e.sequence) || (e.sequence as number) < 0) return "sequence 必须为非负整数";
	if (!Number.isFinite(e.epochMs)) return "epochMs 必须为有限数值";
	if (e.durationMs !== undefined && (!Number.isFinite(e.durationMs) || (e.durationMs as number) < 0)) return "durationMs 必须为非负有限数值";
	if (!EVENT_TYPES.includes(e.type as TraceEventType)) return `type 非法: ${String(e.type)}`;
	if (!SPAN_KINDS.includes(e.kind as SpanKind)) return `kind 非法: ${String(e.kind)}`;
	if (e.status !== undefined && !SPAN_STATUSES.includes(e.status as SpanStatus)) return `status 非法: ${String(e.status)}`;
	if (e.attrs !== undefined) {
		if (typeof e.attrs !== "object" || e.attrs === null || Array.isArray(e.attrs)) return "attrs 必须为标量对象";
		for (const [k, v] of Object.entries(e.attrs)) {
			const t = typeof v;
			if (t !== "string" && t !== "number" && t !== "boolean") return `attrs.${k} 必须为标量`;
		}
	}
	return null;
}

/** 单事件属性值限长（字节，UTF-8）：超限属性直接丢弃并计数，不截断内容（避免伪造数据） */
export const MAX_ATTR_VALUE_BYTES = 512;
/** 单事件属性数量上限 */
export const MAX_ATTR_COUNT = 32;

/** 入队前属性清洗：超长/超额属性丢弃，返回清洗后的 attrs 与丢弃计数 */
export function sanitizeAttrs(attrs: Record<string, TraceAttrValue> | undefined): { attrs?: Record<string, TraceAttrValue>; dropped: number } {
	if (!attrs) return { dropped: 0 };
	const keys = Object.keys(attrs);
	const out: Record<string, TraceAttrValue> = {};
	let dropped = 0;
	for (const key of keys) {
		if (Object.keys(out).length >= MAX_ATTR_COUNT) {
			dropped += keys.length - Object.keys(out).length;
			break;
		}
		const value: TraceAttrValue | undefined = attrs[key];
		if (value === undefined) {
			dropped += 1;
			continue;
		}
		if (typeof value === "string" && Buffer.byteLength(value, "utf8") > MAX_ATTR_VALUE_BYTES) {
			dropped += 1;
			continue;
		}
		out[key] = value;
	}
	return { attrs: Object.keys(out).length > 0 ? out : undefined, dropped };
}
