// BoundedQueueSink：实现 trace-core TraceSink
// 入队前两道防线：schema 校验（validateTraceEvent）+ 属性清洗（sanitizeAttrs）——敏感/超限内容在进入队列前过滤（C7）
// 业务路径成本：构造事件 + 校验 + 入队，无 IO await（NFR-02）
import {
	buildStartEvent,
	createNoopTraceSink,
	defaultClock,
	newEventId,
	newSpanId,
	sanitizeAttrs,
	validateTraceEvent,
	type Clock,
	type ContextSnapshot,
	type ProfilerMode,
	type SpanHandle,
	type SpanKind,
	type SpanStatus,
	type TraceAttrValue,
	type TraceEvent,
	type TraceIdentity,
	type TraceSink,
} from "@mickorz/trace-core";
import { normalizeConfig } from "./config.js";
import { BoundedQueue } from "./queue.js";
import { JsonlSpool } from "./spool.js";
import { FlushWorker } from "./worker.js";
import type { ProfilerConfig } from "./config.js";

export type ProfilerDiagnostics = {
	mode: ProfilerMode;
	queue: ReturnType<BoundedQueue["stats"]>;
	spool: ReturnType<JsonlSpool["stats"]>;
	worker: ReturnType<FlushWorker["diagnostics"]>;
	sequence: number;
	attrDropped: number;
}

const SPAN_IDENTITY_CACHE_MAX = 4096;

class BoundedQueueSink implements TraceSink {
	readonly mode: ProfilerMode;
	private readonly queue: BoundedQueue;
	private readonly spool: JsonlSpool;
	private readonly worker: FlushWorker;
	private readonly batchThreshold: number;
	private sequence = 0;
	private attrDropped = 0;
	/** 显式 endSpan 的身份缓存（start 时注册）；上限防内存无限增长（T18） */
	private readonly identityCache = new Map<string, { identity: TraceIdentity; kind: SpanKind }>();

	constructor(mode: ProfilerMode, config: ProfilerConfig, private readonly clock: Clock) {
		this.mode = mode;
		this.queue = new BoundedQueue(config.maxQueueEvents, config.maxQueueBytes);
		this.spool = new JsonlSpool(config.spoolDir, config.sessionId, config.producerId, config.spoolFileMaxBytes, config.spoolMaxFiles);
		this.spool.open();
		this.batchThreshold = config.maxBatchEvents;
		this.worker = new FlushWorker(this.queue, this.spool, config.maxBatchEvents, config.flushIntervalMs);
		this.worker.start();
	}

	/** 入队：校验 + 清洗 + 字节估算；校验失败计 rejected 不入队 */
	private enqueue(event: TraceEvent): void {
		const invalid = validateTraceEvent(event);
		if (invalid !== null) {
			this.queue.push(event, 0, false);
			return;
		}
		const { attrs, dropped } = sanitizeAttrs(event.attrs);
		const clean: TraceEvent = { ...event, attrs };
		const bytes = JSON.stringify(clean).length;
		this.attrDropped += dropped;
		const accepted = this.queue.push(clean, bytes, true);
		if (accepted && this.queue.length >= this.batchThreshold) this.worker.scheduleImmediate();
		void accepted;
	}

	startSpan(identity: TraceIdentity, kind: SpanKind, name: string, attrs?: Record<string, TraceAttrValue>, parentSpanId?: string): SpanHandle {
		const spanId = newSpanId();
		this.identityCache.set(spanId, { identity, kind });
		if (this.identityCache.size > SPAN_IDENTITY_CACHE_MAX) this.identityCache.clear();
		const epochMs = this.clock.nowEpochMs();
		const spanAttrs: Record<string, TraceAttrValue> = { ...(attrs ?? {}), spanName: name.slice(0, 120) };
		this.enqueue({ ...buildStartEvent(identity, kind, spanId, parentSpanId, epochMs), sequence: ++this.sequence, attrs: spanAttrs });
		const startMono = this.clock.nowMonotonicMs();
		return {
			spanId,
			end: (status: SpanStatus = "ok", endAttrs?: Record<string, TraceAttrValue>) => {
				const durationMs = Math.max(0, this.clock.nowMonotonicMs() - startMono);
				this.emitEnd(identity, kind, spanId, parentSpanId, epochMs + durationMs, durationMs, status, endAttrs);
			},
			fail: (error: { message: string }, endAttrs?: Record<string, TraceAttrValue>) => {
				const durationMs = Math.max(0, this.clock.nowMonotonicMs() - startMono);
				const failAttrs: Record<string, TraceAttrValue> = { ...(endAttrs ?? {}), errorMessage: error.message.slice(0, 512) };
				this.emitEnd(identity, kind, spanId, parentSpanId, epochMs + durationMs, durationMs, "error", failAttrs);
			},
		};
	}

	private emitEnd(identity: TraceIdentity, kind: SpanKind, spanId: string, parentSpanId: string | undefined, epochMs: number, durationMs: number, status: SpanStatus, attrs?: Record<string, TraceAttrValue>): void {
		this.enqueue({
			...identity,
			schemaVersion: 1,
			eventId: newEventId(),
			sequence: ++this.sequence,
			spanId,
			...(parentSpanId ? { parentSpanId } : {}),
			type: "end",
			kind,
			epochMs,
			durationMs,
			status,
			...(attrs ? { attrs } : {}),
		});
	}

	endSpan(spanId: string, status: SpanStatus = "ok", attrs?: Record<string, TraceAttrValue>): void {
		const cached = this.identityCache.get(spanId);
		const identity = cached?.identity ?? this.fallbackIdentity;
		const kind = cached?.kind ?? "session.run";
		this.enqueue({
			...identity,
			schemaVersion: 1,
			eventId: newEventId(),
			sequence: ++this.sequence,
			spanId,
			type: "end",
			kind,
			epochMs: this.clock.nowEpochMs(),
			status,
			...(attrs ? { attrs } : {}),
		});
	}

	pointEvent(identity: TraceIdentity, kind: SpanKind, name: string, attrs?: Record<string, TraceAttrValue>, spanId?: string): void {
		const pointAttrs: Record<string, TraceAttrValue> = { ...(attrs ?? {}), eventName: name.slice(0, 120) };
		this.enqueue({
			...identity,
			schemaVersion: 1,
			eventId: newEventId(),
			sequence: ++this.sequence,
			spanId: spanId ?? newSpanId(),
			type: "point",
			kind,
			epochMs: this.clock.nowEpochMs(),
			attrs: pointAttrs,
		});
	}

	contextSnapshot(snapshot: Omit<ContextSnapshot, "schemaVersion" | "eventId">): void {
		// 快照作为点事件承载：补齐 span/type/kind 元数据，保持队列元素统一为完整事件形态
		this.enqueue({
			...snapshot,
			schemaVersion: 1,
			eventId: newEventId(),
			sequence: ++this.sequence,
			spanId: snapshot.relatedSpanId ?? newSpanId(),
			type: "point",
			kind: "context.build",
		} as unknown as TraceEvent);
	}

	diagnostics(): ProfilerDiagnostics {
		return {
			mode: this.mode,
			queue: this.queue.stats(),
			spool: this.spool.stats(),
			worker: this.worker.diagnostics(),
			sequence: this.sequence,
			attrDropped: this.attrDropped,
		};
	}

	/** 退出路径：尽力同步落盘（NFR-12）；业务恢复绝不等待 trace */
	flushShutdown(): void {
		this.worker.flushShutdown();
	}

	registerSpanIdentity(spanId: string, identity: TraceIdentity, kind: SpanKind): void {
		if (this.identityCache.size > SPAN_IDENTITY_CACHE_MAX) this.identityCache.clear();
		this.identityCache.set(spanId, { identity, kind });
	}

	private fallbackIdentity: TraceIdentity = {
		sessionId: "unknown",
		traceId: "unknown",
		runId: "unknown",
		agentId: "unknown",
		invocationId: "unknown",
		attempt: 0,
		runtime: "pi-durable",
		processInstanceId: "unknown",
	};
}

export interface CreateProfilerSinkOptions {
	config: ProfilerConfig;
	clock?: Clock;
}

export type ProfilerSink = TraceSink & {
	flushShutdown(): void;
	registerSpanIdentity(spanId: string, identity: TraceIdentity, kind: SpanKind): void;
};

/** 工厂：off → no-op（零 Worker/文件/SSE 创建，NFR-11）；timing / full-metadata → 有界队列 Sink */
export function createProfilerSink(options: CreateProfilerSinkOptions): ProfilerSink {
	// 配置规范化在工厂内统一完成：缺省/非法数值回退默认（fallbacks 记录在 normalizeConfig 返回值，此处采用即可）
	const { config: rawConfig, clock = defaultClock } = options;
	const { config } = normalizeConfig(rawConfig);
	if (config.mode === "off") {
		const noop = createNoopTraceSink();
		return {
			...noop,
			flushShutdown: () => {},
			registerSpanIdentity: () => {},
		};
	}
	return new BoundedQueueSink(config.mode, config, clock) as unknown as ProfilerSink;
}
