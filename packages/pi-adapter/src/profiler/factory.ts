// CLI Profiler 工厂：按 ProfilerOptions 构建 sink + tracer，PiAgentAdapter 接线用
// off 档返回 no-op 集合（零 Worker/文件创建，NFR-11）
import { createNoopTraceSink, type TraceSink, type TraceIdentity } from "@mickorz/trace-core";
import { createProfilerSink, DEFAULT_CONFIG, type ProfilerSink } from "@mickorz/trace-node";
import type { ProfilerOptions } from "./types.js";
import { createSessionTracer, type SessionTracer } from "./session-tracer.js";

export interface CliProfiler {
	sink: TraceSink;
	tracer: SessionTracer;
	/** run 结束时调用：收口 span；宿主注入 sink 时不代管 flush */
	close: (finalStatus: "ok" | "error" | "canceled") => void;
}

export function createCliProfiler(options: ProfilerOptions, identity: TraceIdentity): CliProfiler {
	let sink: TraceSink;
	let ownsSink = false;
	if (options.sink) {
		sink = options.sink;
	} else if (options.mode === "off" || !options.spoolDir) {
		sink = createNoopTraceSink();
	} else {
		const profilerSink: ProfilerSink = createProfilerSink({
			config: {
				...DEFAULT_CONFIG,
				mode: options.mode,
				spoolDir: options.spoolDir,
				sessionId: options.sessionId ?? identity.sessionId,
				producerId: identity.processInstanceId,
			},
		});
		sink = profilerSink;
		ownsSink = true;
	}
	const tracer = createSessionTracer(sink, identity);
	return {
		sink,
		tracer,
		close: (finalStatus) => {
			tracer.finish(finalStatus);
			if (ownsSink && sink instanceof Object && "flushShutdown" in sink) {
				(sink as ProfilerSink).flushShutdown();
			}
		},
	};
}
