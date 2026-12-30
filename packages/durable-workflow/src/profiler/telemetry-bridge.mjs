// P1B Durable 侧采集桥（P0-R5 采集策略第一优先级）
// 把 pi-durable 原生 TelemetryContext（pi.ai.request / pi.durable.phase / pi.tool span）
// 转发到 @mickorz/trace-core 的 TraceSink——原生已有 Span 的地方不写重复 Hook 采集。
// 宿主用法：Harness.open(storage, { ..., telemetry: createDurableTelemetryBridge({ sink, identity }) }, context)
// 红线（P0-R5）：不向 Provider 传播内部 trace 标识；此桥只消费 durable 内部 span，不做 header 注入。

import { normalizeUsage } from "@mickorz/trace-core";

const SCALAR = (v) => {
	if (typeof v === "string") return v.length > 512 ? v.slice(0, 512) : v;
	if (typeof v === "number" || typeof v === "boolean") return v;
	if (Array.isArray(v)) return v.filter((x) => typeof x === "string" || typeof x === "number").slice(0, 8).join(",");
	return undefined;
};

function scalarAttrs(attributes) {
	if (!attributes) return undefined;
	const out = {};
	for (const [k, v] of Object.entries(attributes)) {
		const s = SCALAR(v);
		if (s !== undefined) out[k] = s;
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

/** pi.durable span 名 → trace-core SpanKind（依据 P0-4 实测的 span 词表） */
function mapSpanKind(name, attrs) {
	if (name === "pi.ai.request") return "llm.request";
	if (name === "pi.durable.submit") return "workflow.step";
	if (name === "pi.durable.phase") {
		const taskName = attrs?.["task.name"];
		if (taskName === "pi.tool") return "tool.execute";
		if (taskName === "pi.compaction") return "compaction";
		if (taskName === "pi.generation") return attrs?.phase === "retry" ? "retry.backoff" : "attempt";
		return "workflow.step";
	}
	return "workflow.step";
}

/**
 * 构造 pi-telemetry 兼容的 TelemetryContext。
 * @param {object} deps
 * @param {import("@mickorz/trace-core").TraceSink} deps.sink TraceSink（trace-node 实现或 no-op）
 * @param {import("@mickorz/trace-core").TraceIdentity | ((attrs) => import("@mickorz/trace-core").TraceIdentity)} deps.identity
 *        追踪身份；传函数时可按 span 属性派生（如 conversation.id → conversationId）
 */
export function createDurableTelemetryBridge({ sink, identity }) {
	const resolveIdentity = (attrs) => {
		const base = typeof identity === "function" ? identity(attrs ?? {}) : identity;
		const conversationId = attrs?.["conversation.id"] != null ? String(attrs["conversation.id"]) : base.conversationId;
		const attempt = attrs?.attempt != null ? Number(attrs.attempt) : base.attempt;
		return { ...base, conversationId, attempt };
	};

	// 身份继承（P0-R2 因果贯通）：嵌套子 span 沿用父 span 的身份——
	// pi.durable.submit 带 conversation.id，其嵌套的 phase / ai.request 子 span 属性里没有 conversation 维度，
	// 不继承的话会全部回退到宿主默认身份（实测 330 span 落在 "assistant" 的根因）。
	const identityBySpanId = new Map();

	const startSpanInternal = (options, callback, parentHandle) => {
		const attrs = { ...(options.attributes ?? {}) };
		const spanKind = mapSpanKind(options.name, attrs);
		const parentIdentity = parentHandle?.spanId != null ? identityBySpanId.get(parentHandle.spanId) : undefined;
		const spanIdentity = parentIdentity ?? resolveIdentity(attrs);
		const handle = sink.startSpan(spanIdentity, spanKind, options.name, scalarAttrs(attrs), parentHandle?.spanId);
		identityBySpanId.set(handle.spanId, spanIdentity);
		if (identityBySpanId.size > 20000) identityBySpanId.clear(); // 防长会话无限增长（T18）
		let endStatus = "ok";
		let endAttrs = {};
		const telemetrySpan = {
			addLink: (link) => {
				// link 保留为属性摘要（trace 关联 ID），不透传对象
				if (link?.context?.["pi-memory-trace"]) {
					endAttrs.linkedTrace = String(link.context["pi-memory-trace"]).slice(0, 64);
				}
			},
			addEvent: (name, attributes) => {
				sink.pointEvent(spanIdentity, spanKind, name, scalarAttrs(attributes), handle.spanId);
			},
			setAttributes: (a) => {
				Object.assign(attrs, a);
				const cleaned = scalarAttrs(a);
				if (cleaned) endAttrs = { ...endAttrs, ...cleaned };
			},
			setStatus: (s) => {
				endStatus = s.status === "ok" ? "ok" : "error";
				if (s.message) endAttrs.statusMessage = String(s.message).slice(0, 512);
			},
			// TelemetrySpan extends TelemetryContext：嵌套子 span 从这里派生
			startSpan: async (nestedOptions, nestedCallback) => startSpanInternal(nestedOptions, nestedCallback, handle),
			metrics: undefined,
			propagation: undefined,
		};
		return (async () => {
			try {
				const result = await callback(telemetrySpan);
				const mergedAttrs = { ...scalarAttrs(attrs), ...endAttrs };
				// P1B-4 durable 侧上下文归因（F01/F03）：经 normalizeUsage 统一口径——
				// contextTokens = 全量（含缓存，占用口径）；inputTokens = 非缓存输入（增量口径）；与 CLI 侧字段名一致
				if (options.name === "pi.ai.request") {
					const usageNorm = normalizeUsage({
						input: mergedAttrs["usage.input"],
						output: mergedAttrs["usage.output"],
						cacheRead: mergedAttrs["usage.cache_read"],
						cacheWrite: mergedAttrs["usage.cache_write"],
						totalTokens: mergedAttrs["usage.total_tokens"],
					});
					if (usageNorm.contextTokens > 0) {
						sink.contextSnapshot({
							...spanIdentity,
							epochMs: Date.now(),
							relatedSpanId: handle.spanId,
							trigger: "after_model",
							provider: String(mergedAttrs.provider ?? "unknown"),
							model: String(mergedAttrs.model ?? "unknown"),
							source: "provider_usage",
							scope: "post_response_context",
							usedTokens: usageNorm.contextTokens,
							inputTokens: usageNorm.input,
							outputTokens: usageNorm.output,
							cacheReadTokens: usageNorm.cacheRead,
							cacheWriteTokens: usageNorm.cacheWrite,
						});
						endAttrs.inputTokens = usageNorm.input;
						endAttrs.outputTokens = usageNorm.output;
						endAttrs.cacheReadTokens = usageNorm.cacheRead;
						endAttrs.cacheWriteTokens = usageNorm.cacheWrite;
						endAttrs.contextTokens = usageNorm.contextTokens;
					}
				}
				handle.end(endStatus, mergedAttrs);
				return result;
			} catch (err) {
				handle.fail({ message: String(err?.message ?? err).slice(0, 512) }, endAttrs);
				throw err;
			}
		})();
	};

	return {
		startSpan: (options, callback) => startSpanInternal(options, callback, null),
	};
}
