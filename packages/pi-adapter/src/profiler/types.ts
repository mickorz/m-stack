// Profiler 接入选项（pi-adapter 侧）
// 依赖注入优先：宿主可传已构建 sink（共享实例）；未传时按 mode + spoolDir 自建
import type { TraceSink, TraceIdentity, ProfilerMode } from "@mickorz/trace-core";

export interface ProfilerOptions {
	/** off / timing / full-metadata（默认 off，零成本） */
	mode: ProfilerMode;
	/** trace spool 受控目录（timing 及以上必填） */
	spoolDir?: string;
	/** 会话标识（写入 spool 文件名，供宿主按会话授权读取） */
	sessionId?: string;
	/** 根追踪 ID：缺省取 invocationId，再缺省自动生成；重试与恢复必须复用同一 traceId */
	traceId?: string;
	/** 宿主注入的共享 sink（注入后 mode/spoolDir 被忽略，flush 由宿主管理） */
	sink?: TraceSink;
}

/** 一次 run 的追踪身份（P1B-5：复用 invocationId / attempt；重试与恢复保留根 traceId） */
export function buildTraceIdentity(options: ProfilerOptions, invocationId: string | undefined, attempt: number | undefined, agentType: string | undefined, sessionId: string): TraceIdentity {
	return {
		sessionId: options.sessionId ?? sessionId,
		traceId: options.traceId ?? invocationId ?? sessionId,
		runId: options.traceId ?? invocationId ?? sessionId,
		agentId: agentType ?? "cli",
		invocationId: invocationId ?? sessionId,
		attempt: attempt ?? 1,
		runtime: "pi-cli",
		processInstanceId: processInstanceId,
	};
}

/** 进程实例 ID：模块加载时生成一次 */
export const processInstanceId = crypto.randomUUID();
