// 采集档位（NFR-11）：off / timing / full-metadata
// off：接近零成本，无 Worker/文件/SSE 创建；timing：默认档，区间与点事件；full-metadata：timing + 上下文分类（breakdown）等重量元数据

export type ProfilerMode = "off" | "timing" | "full-metadata";

export interface ProfilerModePolicy {
	/** 当前档位 */
	mode: ProfilerMode;
}

/** timing 及以上允许区间/点事件 */
export function timingEnabled(policy: ProfilerModePolicy): boolean {
	return policy.mode !== "off";
}

/** 仅 full-metadata 允许分类 breakdown 等重量元数据 */
export function fullMetadataEnabled(policy: ProfilerModePolicy): boolean {
	return policy.mode === "full-metadata";
}

/** 档位解析：非法值回退 timing（默认档）并标记回退，由调用方记诊断 */
export function parseProfilerMode(value: string | undefined): { mode: ProfilerMode; fallback: boolean } {
	if (value === "off" || value === "timing" || value === "full-metadata") return { mode: value, fallback: false };
	return { mode: "timing", fallback: true };
}
