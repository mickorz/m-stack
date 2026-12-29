// Profiler 配置（需求文档 NFR 建议值，D-E 冻结：P1A 实测后允许调整）
// 容量参数均为初始建议值，非实测承诺

export interface ProfilerConfig {
	mode: "off" | "timing" | "full-metadata";
	/** 队列条数上限（默认 4096） */
	maxQueueEvents: number;
	/** 队列字节上限（默认 8 MiB） */
	maxQueueBytes: number;
	/** 单批最多事件数（默认 256） */
	maxBatchEvents: number;
	/** flush 间隔毫秒（默认 500） */
	flushIntervalMs: number;
	/** 单 spool 文件字节数上限，超过轮转（默认 64 MiB） */
	spoolFileMaxBytes: number;
	/** spool 目录保留文件数上限，超过删最旧（默认 8） */
	spoolMaxFiles: number;
	/** trace 目录（必填；NFR-13：受控目录，清理仅触及此目录） */
	spoolDir: string;
	/** producer 分片名（默认 processInstanceId；跨进程分片禁止不安全并发追加） */
	producerId: string;
	/** 会话级授权标识：写入文件名，供宿主按会话授权控制读取（NFR-13） */
	sessionId: string;
}

export const DEFAULT_CONFIG: Omit<ProfilerConfig, "spoolDir" | "sessionId"> = {
	mode: "timing",
	maxQueueEvents: 4096,
	maxQueueBytes: 8 * 1024 * 1024,
	maxBatchEvents: 256,
	flushIntervalMs: 500,
	spoolFileMaxBytes: 64 * 1024 * 1024,
	spoolMaxFiles: 8,
	producerId: "",
};

/** 配置规范化：非法值回退默认并标记（不抛错，Profiler 故障不传播到业务） */
export function normalizeConfig(input: Partial<ProfilerConfig> & Pick<ProfilerConfig, "spoolDir" | "sessionId">): { config: ProfilerConfig; fallbacks: string[] } {
	const fallbacks: string[] = [];
	const num = (value: number | undefined, def: number, key: string): number => {
		if (value === undefined) return def;
		if (!Number.isFinite(value) || value <= 0) {
			fallbacks.push(`${key} 回退默认 ${def}`);
			return def;
		}
		return value;
	};
	const config: ProfilerConfig = {
		...DEFAULT_CONFIG,
		producerId: input.producerId || "",
		spoolDir: input.spoolDir,
		sessionId: input.sessionId,
		maxQueueEvents: num(input.maxQueueEvents, DEFAULT_CONFIG.maxQueueEvents, "maxQueueEvents"),
		maxQueueBytes: num(input.maxQueueBytes, DEFAULT_CONFIG.maxQueueBytes, "maxQueueBytes"),
		maxBatchEvents: num(input.maxBatchEvents, DEFAULT_CONFIG.maxBatchEvents, "maxBatchEvents"),
		flushIntervalMs: num(input.flushIntervalMs, DEFAULT_CONFIG.flushIntervalMs, "flushIntervalMs"),
		spoolFileMaxBytes: num(input.spoolFileMaxBytes, DEFAULT_CONFIG.spoolFileMaxBytes, "spoolFileMaxBytes"),
		spoolMaxFiles: num(input.spoolMaxFiles, DEFAULT_CONFIG.spoolMaxFiles, "spoolMaxFiles"),
		mode: input.mode ?? DEFAULT_CONFIG.mode,
	};
	if (!config.producerId) config.producerId = "producer";
	return { config, fallbacks };
}
