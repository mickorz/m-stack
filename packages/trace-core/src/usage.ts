// Usage 口径统一（F01，P0-1 修复）：CLI 与 Durable 共用
// 依据 pi-ai 源码实证（openai-completions.js:1141/1150）：
//   input = promptTokens - cacheRead - cacheWrite  →【非缓存输入】
//   totalTokens = input + output + cacheRead + cacheWrite →【完整上下文口径，含缓存】
// 两种口径的用途（不可混用）：
//   contextTokens（占用口径）= 全量：模型实际看到的上下文 + 生成 —— Context 曲线/占用分析用
//   input（增量口径）= 非缓存输入：缓存命中不产生新增上下文 —— 增长归因/增量分析用

export interface NormalizedUsage {
	/** 非缓存输入（pi-ai Usage.input 语义） */
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	/** 占用口径：input + cacheRead + cacheWrite + output（= pi-ai totalTokens） */
	contextTokens: number;
}

/** 宽容输入形态：pi-ai Usage、宿主 scalar attrs（usage.input 等）、任意部分字段 */
export type RawUsageInput = Record<string, unknown> | undefined | null;

function num(value: unknown): number {
	const n = Number(value);
	return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * 归一化任意来源的 usage 字段：
 * - pi-ai Usage 形态：{ input, output, cacheRead, cacheWrite }
 * - durable scalar attrs 形态：{ "usage.input", "usage.output", "usage.cache_read", "usage.cache_write" }
 * - 兜底：仅 totalTokens 已知时，contextTokens 取 totalTokens、input 取 0（诚实标注缺口由调用方处理）
 */
export function normalizeUsage(raw: RawUsageInput): NormalizedUsage {
	const r = (raw ?? {}) as Record<string, unknown>;
	const input = num(r.input ?? r["usage.input"]);
	const output = num(r.output ?? r["usage.output"]);
	const cacheRead = num(r.cacheRead ?? r["usage.cache_read"]);
	const cacheWrite = num(r.cacheWrite ?? r["usage.cache_write"]);
	const totalKnown = num(r.totalTokens ?? r["usage.total_tokens"] ?? r.total);
	const contextTokens = input + cacheRead + cacheWrite + output > 0 ? input + cacheRead + cacheWrite + output : totalKnown;
	return { input, output, cacheRead, cacheWrite, contextTokens };
}
