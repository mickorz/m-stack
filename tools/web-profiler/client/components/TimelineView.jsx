// TimelineView：可嵌入时间线组件（D-C 可嵌入标准：数据走 props、不绑定后端；D-D 薄适配前置层）
// 第一版为轻量 CSS 条实现，验证数据管道（分组/归一化/运行中条/点击回调）；
// react-waterfall-timeline 薄适配器作为渲染替换点（见 adapter 接口注释），不改数据结构。
import React, { useMemo, useState } from "react";

/**
 * @param spans    已闭合区间（assembleSpans().spans）
 * @param running  运行中区间（assembleSpans().running）
 * @param onSelect (span) => void  点击回调（返回完整 span 对象）
 */
export function TimelineView({ spans = [], running = [], onSelect }) {
	// 分组：invocationId（同名实例不合并，AG-02）；组内共享归一化时间轴
	const groups = useMemo(() => {
		const byGroup = new Map();
		for (const s of [...spans, ...running]) {
			const key = `${s.invocationId}`;
			if (!byGroup.has(key)) byGroup.set(key, { invocationId: s.invocationId, agentId: s.agentId, items: [] });
			byGroup.get(key).items.push(s);
		}
		return [...byGroup.values()];
	}, [spans, running]);

	const [range, setRange] = useState(null); // 缩放窗口（D-D 薄适配引入窗口裁剪；第一版全范围）
	const [selected, setSelected] = useState(null);

	const all = [...spans, ...running];
	const minMs = range?.start ?? Math.min(...all.map((s) => s.epochStartMs));
	const maxMs = range?.end ?? Math.max(...all.map((s) => (s.epochEndMs ?? s.epochStartMs) + 1));

	const pos = (ms) => {
		const span = Math.max(1, maxMs - minMs);
		return Math.min(100, Math.max(0, ((ms - minMs) / span) * 100));
	};

	return (
		<div className="tl">
			<div className="tip">
				共 {groups.length} 组 / {spans.length} 区间 / {running.length} 运行中 · 窗口 {(Number(maxMs) - Number(minMs)) / 1000}s
				（D-D 薄适配占位：缩放窗口裁剪见 TimelineView 注释）
			</div>
			{groups.map((g) => (
				<div key={g.invocationId}>
					<div className="tl-agent">
						<span className="badge">{g.agentId}</span>
						<span className="badge">{g.invocationId}</span>
					</div>
					{g.items.map((s) => {
						const endMs = s.epochEndMs ?? maxMs;
						const left = pos(s.epochStartMs);
						const width = Math.max(0.3, pos(endMs) - left);
						return (
							<div className="tl-row" key={s.spanId}>
								<div
									className={`tl-bar ${s.status}`}
									style={{ left: `${left}%`, width: `${width}%` }}
									title={`${s.kind} ${s.status} ${s.durationMs ?? "…"}ms`}
									onClick={() => {
										setSelected(s);
										onSelect?.(s);
									}}
								>
									<span className="tl-label">{s.kind}</span>
								</div>
							</div>
						);
					})}
				</div>
			))}
			{selected && (
				<div className="tip">
					已选：{selected.kind} · {selected.status} · {selected.durationMs ?? "运行中"} · attrs={JSON.stringify(selected.attrs ?? {}).slice(0, 200)}
				</div>
			)}
		</div>
	);
}
