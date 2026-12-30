// P1B Durable 侧宿主边界埋点（P0-R5 第三优先级：Native Span 未覆盖的 runtime 边界）
// 跟随 subagent-tools.mjs 的模块级注入模式（setProfiler），业务代码以 if (profiler) 包裹，off 时零成本。
// 覆盖边界（P1B-2 最小集）：storage commit（DurableWorkflowPersistence 各 commit 边界的代表位）、dispatch（子 Agent 调度入口）。
// 全量铺开（8 处 commit 逐一埋点）在本模式验证后机械复制。
import { monotonicSpan, defaultClock } from "@mickorz/trace-core";

let activeProfiler = null;

/** 注入 profiler（宿主装配时调用一次）；sink 为 TraceSink，buildIdentity(attempt) 返回追踪身份 */
export function setPersistenceProfiler(profiler) {
	activeProfiler = profiler;
}

export function clearPersistenceProfiler() {
	activeProfiler = null;
}

/** 带埋点的执行包装：profiler 未注入时直接执行（零成本路径） */
export async function tracedBoundary(kind, name, attrs, fn) {
	if (!activeProfiler) return fn();
	const { sink, buildIdentity } = activeProfiler;
	const identity = buildIdentity(attrs);
	const timer = monotonicSpan(defaultClockRef());
	const span = sink.startSpan(identity, kind, name, attrs);
	try {
		const result = await fn();
		span.end("ok", { durationWallMs: timer.end() });
		return result;
	} catch (err) {
		span.fail({ message: String(err?.message ?? err).slice(0, 512) });
		throw err;
	}
}

function defaultClockRef() {
	return defaultClock;
}
