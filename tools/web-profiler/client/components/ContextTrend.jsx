// ContextTrend：可嵌入上下文增长曲线（CTX-02：按真实时间绘制 usedTokens；模型切换/压缩标记为后续细化项）
import React from "react";

export function ContextTrend({ snapshots = [], width = 640, height = 160 }) {
	const points = snapshots
		.filter((s) => s.usedTokens != null)
		.sort((a, b) => a.epochMs - b.epochMs);
	if (points.length === 0) return <div className="tip">暂无上下文快照（getContextUsage 口径：provider usage projected）</div>;
	const minX = points[0].epochMs;
	const maxX = points.at(-1).epochMs;
	const maxY = Math.max(...points.map((p) => p.usedTokens)) || 1;
	const px = (ms) => ((ms - minX) / Math.max(1, maxX - minX)) * (width - 40) + 30;
	const py = (tokens) => height - 20 - (tokens / maxY) * (height - 40);
	const path = points.map((p, i) => `${i === 0 ? "M" : "L"}${px(p.epochMs).toFixed(1)},${py(p.usedTokens).toFixed(1)}`).join(" ");
	return (
		<svg width={width} height={height} style={{ border: "1px solid #2a3242" }}>
			<line x1={30} y1={height - 20} x2={width - 10} y2={height - 20} stroke="#2a3242" />
			<line x1={30} y1={10} x2={30} y2={height - 20} stroke="#2a3242" />
			<path d={path} fill="none" stroke="#3f7ad6" strokeWidth={1.5} />
			{points.map((p, i) => (
				<circle key={i} cx={px(p.epochMs)} cy={py(p.usedTokens)} r={2.5} fill={p.source === "provider_usage" ? "#3f7ad6" : "#d6a53f"}>
					<title>{`${p.trigger} ${p.usedTokens}t (${p.source})`}</title>
				</circle>
			))}
			<text x={34} y={16} fill="#8a95a5" fontSize={11}>max {maxY} tokens</text>
		</svg>
	);
}
