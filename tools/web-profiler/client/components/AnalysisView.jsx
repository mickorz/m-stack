// AnalysisView：P2 归因分析视图（增长排行 delta/cumulative 切换 / 压缩分析 / 异常规则阈值编辑 / attempt 序列 / 来源点击下钻）——数据走 props，可嵌入
import React, { useState } from "react";

export function AnalysisView({ analysis, onRefresh }) {
	const [growthMode, setGrowthMode] = useState("delta");
	const [thresholds, setThresholds] = useState({ growthTokensAtLeast: 8192, usagePercentAtLeast: 80, consecutiveGrowthRounds: 3 });
	const [drill, setDrill] = useState(null);

	const refresh = (overrides) => {
		const params = new URLSearchParams();
		params.set("growthMode", overrides?.growthMode ?? growthMode);
		params.set("rules", JSON.stringify(overrides?.thresholds ?? thresholds));
		onRefresh?.(params);
	};

	const drillSource = async (sourceId) => {
		const r = await fetch(`/api/profiler/drill?sourceId=${encodeURIComponent(sourceId)}`);
		const d = await r.json();
		setDrill(d);
	};

	if (!analysis) return <div className="tip">分析数据加载中…</div>;
	const { growth, compaction, anomalies, snapshotDiff, attempts } = analysis;
	return (
		<div>
			<h2>增长来源排行（CTX-05）</h2>
			<div className="tip">
				口径：
				<button onClick={() => { setGrowthMode("delta"); refresh({ growthMode: "delta" }); }} style={{ background: growthMode === "delta" ? "#2a3242" : "transparent", color: "#d7dde6", border: "1px solid #2a3242", cursor: "pointer" }}>单次增量</button>
				<button onClick={() => { setGrowthMode("cumulative"); refresh({ growthMode: "cumulative" }); }} style={{ background: growthMode === "cumulative" ? "#2a3242" : "transparent", color: "#d7dde6", border: "1px solid #2a3242", cursor: "pointer" }}>累计留存</button>
				（点击来源行可下钻）
			</div>
			{growth && growth.length > 0 ? (
				<table>
					<thead><tr><th>来源</th><th>次数</th><th>字节</th><th>tokens（压缩释放为负）</th></tr></thead>
					<tbody>
						{growth.map((g) => (
							<tr key={g.source} style={{ cursor: g.source.startsWith("tool.result:") || g.source.startsWith("llm.") ? "pointer" : "default" }} onClick={() => drillSource(g.source.startsWith("tool.result:") ? g.source.replace("tool.result:", "") : g.source)}>
								<td>{g.source}</td><td>{g.count}</td><td>{g.bytesSum}</td>
								<td style={{ color: g.tokensSum < 0 ? "#7ec97e" : "#d7dde6" }}>{g.tokensSum}</td>
							</tr>
						))}
					</tbody>
				</table>
			) : <div className="tip">暂无增长数据</div>}
			{drill && (
				<div style={{ border: "1px solid #3f7ad6", padding: 8, marginTop: 8 }}>
					<div className="tip">下钻「{drill.sourceId}」：命中事件 {drill.events?.length ?? 0} 条 / span {drill.spans?.length ?? 0} 个（正文需经宿主鉴权接口按需读取）</div>
					{(drill.spans ?? []).map((s) => (
						<div key={s.spanId} className="tip">· [{s.kind}] {s.status} {s.durationMs ?? "…"}ms · attrs={JSON.stringify(s.attrs ?? {}).slice(0, 160)}</div>
					))}
					<button onClick={() => setDrill(null)} style={{ background: "transparent", color: "#8ab4f8", border: "none", cursor: "pointer" }}>收起</button>
				</div>
			)}

			<h2>压缩分析（CMP-03/04）</h2>
			{compaction && compaction.total > 0 ? (
				<div className="tip">
					逻辑压缩 <b>{compaction.total}</b> 次 · 状态 {JSON.stringify(compaction.byStatus)} · 总耗时 {compaction.totalDurationMs}ms ·
					可比压缩率 {compaction.comparableRatios.length > 0 ? compaction.comparableRatios.map((r) => `${(r * 100).toFixed(1)}%`).join(", ") : "N/A"}
					{compaction.incomparableCount > 0 && <> · 不可比 {compaction.incomparableCount} 次（模型/scope 变化）</>}
				</div>
			) : <div className="tip">暂无压缩事件</div>}

			<h2>异常规则（CTX-08）</h2>
			<div className="tip">
				阈值：
				<input type="number" value={thresholds.growthTokensAtLeast} onChange={(e) => setThresholds({ ...thresholds, growthTokensAtLeast: Number(e.target.value) })} style={{ width: 70, background: "#1a2130", color: "#d7dde6", border: "1px solid #2a3242" }} /> tokens 增长 /
				<input type="number" value={thresholds.usagePercentAtLeast} onChange={(e) => setThresholds({ ...thresholds, usagePercentAtLeast: Number(e.target.value) })} style={{ width: 50, background: "#1a2130", color: "#d7dde6", border: "1px solid #2a3242" }} /> % 占用 /
				连续 <input type="number" value={thresholds.consecutiveGrowthRounds} onChange={(e) => setThresholds({ ...thresholds, consecutiveGrowthRounds: Number(e.target.value) })} style={{ width: 40, background: "#1a2130", color: "#d7dde6", border: "1px solid #2a3242" }} /> 轮
				<button onClick={() => refresh({ thresholds })} style={{ background: "#1a2130", color: "#8ab4f8", border: "1px solid #2a3242", cursor: "pointer", marginLeft: 8 }}>应用阈值</button>
			</div>
			{anomalies && anomalies.length > 0 ? (
				<table>
					<thead><tr><th>规则</th><th>详情</th><th>时间</th></tr></thead>
					<tbody>
						{anomalies.map((a, i) => (
							<tr key={i}><td>{a.rule}</td><td>{a.detail}</td><td>{new Date(a.epochMs).toLocaleTimeString()}</td></tr>
						))}
					</tbody>
				</table>
			) : <div className="tip">未触发异常规则</div>}

			<h2>attempt 序列（T06/T11）</h2>
			{attempts && attempts.length > 0 ? (
				<table>
					<thead><tr><th>身份</th><th>attempt 序列</th><th>最大 attempt</th></tr></thead>
					<tbody>
						{attempts.map((g) => (
							<tr key={g.identityKey}>
								<td style={{ fontFamily: "monospace", fontSize: 11 }}>{g.identityKey}</td>
								<td>{g.attempts.map((a) => `#${a.attempt}(${a.phase})`).join(" → ")}</td>
								<td>{g.maxAttempt}</td>
							</tr>
						))}
					</tbody>
				</table>
			) : <div className="tip">暂无 attempt 数据</div>}

			{snapshotDiff && snapshotDiff.length > 0 && (
				<div>
					<h2>快照 diff（CTX-07，最近 20）</h2>
					<table>
						<thead><tr><th>时间</th><th>deltaTokens</th><th>可比</th><th>不可比原因</th></tr></thead>
						<tbody>
							{snapshotDiff.map((s, i) => (
								<tr key={i}>
									<td>{new Date(s.epochMs).toLocaleTimeString()}</td>
									<td>{String(s.attrs?.deltaTokens ?? "N/A")}</td>
									<td>{Number(s.attrs?.comparable) === 1 ? "是" : "否"}</td>
									<td>{String(s.attrs?.incomparableReason ?? "")}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</div>
	);
}
