// P3：Chrome Trace JSON 离线导出（可选增强，需求文档 10 节 P3 项）
// 格式：Chrome Trace Event Format（google/perfetto 文档；ts=微秒、pid/tid 分轨、ph=X 完整事件）
// 从 spool 事件组装：start/end 配对为 X 事件；point 为 i 瞬时事件；运行中条以当前时刻收口并标注

export interface ChromeTraceEvent {
	name: string;
	cat: string;
	ph: "X" | "i";
	ts: number; // 微秒
	dur?: number; // 微秒
	pid: number;
	tid: number;
	args?: Record<string, unknown>;
}

/** AssembledSpan 最小结构（避免循环依赖 query 类型，duck typing） */
interface SpanLike {
	spanId: string;
	kind: string;
	agentId: string;
	invocationId: string;
	epochStartMs: number;
	epochEndMs: number | null;
	status: string;
	attrs?: Record<string, unknown>;
}

/** 导出 Chrome Trace：pid=进程实例（固定 1，单文件单 producer）；tid=agentId 的稳定哈希（每 Agent 一轨） */
export function exportChromeTrace(spans: SpanLike[], running: SpanLike[], options: { nowMs?: number } = {}): { traceEvents: ChromeTraceEvent[] } {
	const tidHash = (agentId: string): number => {
		let h = 0;
		for (let i = 0; i < agentId.length; i++) h = (h * 31 + agentId.charCodeAt(i)) | 0;
		return Math.abs(h) % 100000 + 1;
	};
	const nowUs = (options.nowMs ?? Date.now()) * 1000;
	const traceEvents: ChromeTraceEvent[] = [];
	for (const s of [...spans, ...running]) {
		const startUs = s.epochStartMs * 1000;
		const endMs = s.epochEndMs ?? (options.nowMs ?? Date.now());
		const durUs = Math.max(1, (endMs - s.epochStartMs) * 1000);
		traceEvents.push({
			name: s.kind,
			cat: s.invocationId,
			ph: "X",
			ts: startUs,
			dur: durUs,
			pid: 1,
			tid: tidHash(s.agentId),
			args: {
				status: s.status,
				...(s.attrs ?? {}),
				...(s.epochEndMs == null ? { note: "running: 收口于导出时刻，非真实结束" } : {}),
			},
		});
	}
	// ts 升序（Perfetto 加载友好）
	traceEvents.sort((a, b) => a.ts - b.ts);
	void nowUs;
	return { traceEvents };
}
