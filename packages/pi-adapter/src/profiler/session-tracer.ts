// SessionTracer：CLI 侧采集桥（P0-R5 冻结的双通道分工，无重复埋点）
// - session.subscribe 通道：生命周期（run/turn）、llm.request span（message_start→end，usage/stopReason）、
//   工具起止（tool.execute）、压缩（compaction_start/end）、重试（auto_retry_start/end，含 delayMs）、TTFT 点事件
// - InlineExtension 通道：before_provider_request 请求元数据（payloadBytes / model），按序对齐进 llm span attrs
// - NFR-03 纪律：不逐 delta 记录，只记边界（首个 delta 记 TTFT 点事件）
// - 会话 subscribe 事件为串行轮次，活跃 llm span 用单值状态即可（并行子 Agent 在宿主调度层各自独立 session）
import type { TraceSink, SpanHandle, TraceIdentity, TraceAttrValue } from "@mickorz/trace-core";
import { defaultClock, monotonicSpan, normalizeUsage } from "@mickorz/trace-core";
import type { InlineExtension } from "@earendil-works/pi-coding-agent";

/** status 映射：不伪造成功（error/aborted/unknown 分别落档） */
function statusFromStopReason(stopReason: string | undefined): "ok" | "error" | "canceled" | "unknown" {
	switch (stopReason) {
		case "stop":
		case "toolUse":
			return "ok";
		case "error":
			return "error";
		case "aborted":
			return "canceled";
		default:
			return "unknown";
	}
}

interface PendingLlm {
	handle: SpanHandle;
	startWallMs: number;
	ttftLogged: boolean;
}

export interface SessionTracer {
	/** 挂到 session.subscribe */
	onSessionEvent: (event: any) => void;
	/** InlineExtension（捕获请求级元数据；不注入任何内部标识到 Provider） */
	extension: InlineExtension;
	/** 收尾：强制收口未闭合 span（不遗留假成功）+ 宿主侧 flush 由 sink 管理 */
	finish: (finalStatus: "ok" | "error" | "canceled") => void;
}

export function createSessionTracer(sink: TraceSink, identity: TraceIdentity): SessionTracer {
	let runSpan: SpanHandle | null = null;
	let turnSpan: SpanHandle | null = null;
	let compactionSpan: SpanHandle | null = null;
	let retrySpan: SpanHandle | null = null;
	let currentLlm: PendingLlm | null = null;
	const openTools = new Map<string, SpanHandle>();
	const pendingRequestMeta: { payloadBytes: number; model: string }[] = [];
	const runTimer = monotonicSpan(defaultClock);

	// ---- Extension 通道：请求元数据（header 注入能力预留，默认不注入任何内部标识） ----
	const extension: InlineExtension = {
		name: "profiler-requests",
		factory: (pi) => {
			pi.on("before_provider_request", (event) => {
				const payload = (event as { payload?: { model?: string; messages?: unknown[] } }).payload ?? {};
				pendingRequestMeta.push({
					payloadBytes: JSON.stringify(payload).length,
					model: String(payload.model ?? "unknown"),
				});
			});
		},
	};

	// ---- subscribe 通道 ----
	const onSessionEvent = (event: any): void => {
		switch (event?.type) {
			case "agent_start": {
				if (!runSpan) runSpan = sink.startSpan(identity, "session.run", "agent run", { runtime: "pi-cli" });
				break;
			}
			case "turn_start": {
				if (sink.mode === "off") break;
				turnSpan?.end("ok");
				turnSpan = sink.startSpan(identity, "agent.run", `turn ${String(event.turnIndex ?? "")}`.trim());
				break;
			}
			case "message_start": {
				if (sink.mode === "off") break;
				if (event?.message?.role !== "assistant") break;
				const meta = pendingRequestMeta.shift();
				const handle = sink.startSpan(identity, "llm.request", "model request", {
					...(meta ? { payloadBytes: meta.payloadBytes, model: meta.model } : {}),
				}, turnSpan?.spanId);
				currentLlm = { handle, startWallMs: Date.now(), ttftLogged: false };
				break;
			}
			case "message_update": {
				const pending = currentLlm;
				if (!pending || pending.ttftLogged) break;
				const delta = event?.message?.delta ?? {};
				const isThinking = delta.reasoning_content != null;
				pending.ttftLogged = true;
				sink.pointEvent(identity, isThinking ? "llm.thinking" : "llm.output", "first-token", { ttftMs: Date.now() - pending.startWallMs }, pending.handle.spanId);
				break;
			}
			case "message_end": {
				if (event?.message?.role !== "assistant") break;
				const pending = currentLlm;
				const am = event?.message?.assistantMessage ?? event?.message;
				const usage = am?.usage;
				// F01：统一口径——usedTokens/contextTokens = 全量（含缓存），inputTokens = 非缓存输入
				const usageNorm = normalizeUsage(usage ?? undefined);
				const hasUsage = usageNorm.contextTokens > 0;
				const attrs: Record<string, TraceAttrValue> = {
					...(am?.stopReason ? { stopReason: am.stopReason } : {}),
					...(hasUsage ? {
						inputTokens: usageNorm.input,           // 非缓存输入（增量口径）
						outputTokens: usageNorm.output,
						cacheReadTokens: usageNorm.cacheRead,
						cacheWriteTokens: usageNorm.cacheWrite,
						contextTokens: usageNorm.contextTokens,  // 占用口径（含缓存）
					} : {}),
				};
				if (pending) {
					currentLlm = null;
					pending.handle.end(statusFromStopReason(am?.stopReason), attrs);
					// 上下文快照（provider_usage 口径，P1B-4 request 级 total）
					if (hasUsage) {
						sink.contextSnapshot({
							...identity,
							epochMs: Date.now(),
							relatedSpanId: pending.handle.spanId,
							trigger: "after_model",
							provider: "unknown",
							model: String(am?.model ?? "unknown"),
							source: "provider_usage",
							scope: "post_response_context",
							usedTokens: usageNorm.contextTokens,
							inputTokens: usageNorm.input,
							outputTokens: usageNorm.output,
							cacheReadTokens: usageNorm.cacheRead,
							cacheWriteTokens: usageNorm.cacheWrite,
						});
					}
				} else if (sink.mode !== "off") {
					// 无 start 对应的 end（乱序/重放）：记 unknown 不伪造配对
					sink.endSpan(`orphan-${Date.now()}`, "unknown", attrs);
				}
				break;
			}
			case "tool_execution_start": {
				const span = sink.startSpan(identity, "tool.execute", String(event.toolName), { toolCallId: event.toolCallId }, turnSpan?.spanId);
				openTools.set(event.toolCallId, span);
				break;
			}
			case "tool_execution_end": {
				const span = openTools.get(event.toolCallId);
				if (!span) break;
				openTools.delete(event.toolCallId);
				const resultBytes = JSON.stringify(event.result ?? null).length;
				span.end(event.isError ? "error" : "ok", { resultBytes, ...(event.durationMs != null ? { toolDurationMs: event.durationMs } : {}) });
				break;
			}
			case "compaction_start": {
				compactionSpan = sink.startSpan(identity, "compaction", "context compaction", { reason: String(event.reason ?? "unknown") });
				break;
			}
			case "compaction_end": {
				compactionSpan?.end(event.aborted ? "canceled" : event.willRetry ? "interrupted" : "ok", { reason: String(event.reason ?? "unknown") });
				compactionSpan = null;
				break;
			}
			case "auto_retry_start": {
				retrySpan = sink.startSpan(identity, "retry.backoff", `retry ${String(event.attempt ?? "?")}`, { attempt: event.attempt, maxAttempts: event.maxAttempts, delayMs: event.delayMs });
				break;
			}
			case "auto_retry_end": {
				retrySpan?.end(event.success ? "ok" : "error", { attempt: event.attempt, ...(event.finalError ? { errorMessage: String(event.finalError).slice(0, 512) } : {}) });
				retrySpan = null;
				break;
			}
			case "agent_end": {
				turnSpan?.end("ok");
				turnSpan = null;
				break;
			}
			default:
				break;
		}
	};

	const finish = (finalStatus: "ok" | "error" | "canceled"): void => {
		runTimer.end();
		const closingStatus = finalStatus === "ok" ? "unknown" : finalStatus;
		if (currentLlm) {
			currentLlm.handle.end(closingStatus);
			currentLlm = null;
		}
		for (const [, span] of openTools) span.end(closingStatus);
		openTools.clear();
		compactionSpan?.end("interrupted");
		compactionSpan = null;
		retrySpan?.end("interrupted");
		retrySpan = null;
		turnSpan?.end(finalStatus);
		turnSpan = null;
		runSpan?.end(finalStatus);
		runSpan = null;
	};

	return { onSessionEvent, extension, finish };
}
