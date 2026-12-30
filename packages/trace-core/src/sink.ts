// TraceSink：采集侧唯一接口（依赖方向：宿主注入 Sink；core 不依赖 adapter/worker/web）
// 实现：noopTraceSink（off 档）；trace-node 的 BoundedQueueSink（timing / full-metadata 档）
import type { Clock } from "./clock.js";
import type { ContextSnapshot, SpanKind, SpanStatus, TraceAttrValue, TraceIdentity, TraceEvent } from "./schema.js";
import { newEventId, newSpanId } from "./ids.js";

export interface SpanHandle {
	/** Span ID：点事件与快照关联用（relatedSpanId） */
	readonly spanId: string;
	/** 结束 Span：duration 由实现用单调钟计算；status 缺省 ok；中断/未知必须显式标记，不伪造成功 */
	end(status?: SpanStatus, attrs?: Record<string, TraceAttrValue>): void;
	/** 标记失败并结束（error 路径也必须关闭 Span，异常路径不遗留假成功） */
	fail(error: { message: string }, attrs?: Record<string, TraceAttrValue>): void;
}

export interface TraceSink {
	/** 采集档位语义由实现解释；off 档实现全部为 no-op */
	readonly mode: "off" | "timing" | "full-metadata";

	/** 开始一个区间 Span（start 事件） */
	startSpan(identity: TraceIdentity, kind: SpanKind, name: string, attrs?: Record<string, TraceAttrValue>, parentSpanId?: string): SpanHandle;

	/** 结束一个区间 Span（显式 spanId 版本，用于跨模块关闭；一般用 SpanHandle.end） */
	endSpan(spanId: string, status?: SpanStatus, attrs?: Record<string, TraceAttrValue>): void;

	/** 点事件（无 duration） */
	pointEvent(identity: TraceIdentity, kind: SpanKind, name: string, attrs?: Record<string, TraceAttrValue>, spanId?: string): void;

	/** 上下文快照（CTX 口径：estimate / provider usage / projected 分 scope 记录） */
	contextSnapshot(snapshot: Omit<ContextSnapshot, "schemaVersion" | "eventId">): void;

	/** 当前实现内部的诊断计数（dropped 等；不阻塞业务路径）；返回结构由实现定义，仅用于诊断展示 */
	diagnostics(): Record<string, unknown>;
}

/** no-op 实现：off 档；构造路径接近零成本（NFR-02） */
export function createNoopTraceSink(): TraceSink {
	const noopHandle: SpanHandle = {
		spanId: "",
		end: () => {},
		fail: () => {},
	};
	return {
		mode: "off",
		startSpan: () => noopHandle,
		endSpan: () => {},
		pointEvent: () => {},
		contextSnapshot: () => {},
		diagnostics: () => ({}),
	};
}

/** 标准事件工厂参数：实现共享（trace-node 内部使用；导出供自定义 Sink 复用） */
export interface EventFactoryOptions {
	clock: Clock;
	processInstanceId: string;
}

/** 由 SpanHandle 语义构造 start/end 事件对（sequence 由 sink 实现自增；这里只填静态字段） */
export function buildStartEvent(identity: TraceIdentity, kind: SpanKind, spanId: string, parentSpanId: string | undefined, epochMs: number, attrs?: Record<string, TraceAttrValue>): TraceEvent {
	return {
		...identity,
		schemaVersion: 1,
		eventId: newEventId(),
		sequence: 0,
		spanId,
		...(parentSpanId ? { parentSpanId } : {}),
		type: "start",
		kind,
		epochMs,
		status: "running",
		...(attrs ? { attrs } : {}),
	};
}
