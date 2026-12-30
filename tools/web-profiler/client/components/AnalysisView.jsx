// AnalysisView：P2 归因分析视图（增长排行 / 压缩分析 / 异常规则 / attempt 序列）——数据走 props，可嵌入
import React from "react";

export function AnalysisView({ analysis }) {
	if (!analysis) return <div className="tip">分析数据加载中…</div>;
	const { growth, compaction, anomalies, snapshotDiff, attempts } = analysis;
	return (
		<div>
			<h2>增长来源排行（CTX-05）</h2>
			{growth && growth.length > 0 ? (
				<table>
					<thead><tr><th>来源</th><th>次数</th><th>字节</th><th>tokens（压缩释放为负）</th></tr></thead>
					<tbody>
						{growth.map((g) => (
							<tr key={g.source}>
								<td>{g.source}</td><td>{g.count}</td><td>{g.bytesSum}</td>
								<td style={{ color: g.tokensSum < 0 ? "#7ec97e" : "#d7dde6" }}>{g.tokensSum}</td>
							</tr>
						))}
					</tbody>
				</table>
			) : <div className="tip">暂无增长数据</div>}

			<h2>压缩分析（CMP-03/04）</h2>
			{compaction && compaction.total > 0 ? (
				<div className="tip">
					逻辑压缩 <b>{compaction.total}</b> 次 · 状态 {JSON.stringify(compaction.byStatus)} · 总耗时 {compaction.totalDurationMs}ms ·
					可比压缩率 {compaction.comparableRatios.length > 0 ? compaction.comparableRatios.map((r) => `${(r * 100).toFixed(1)}%`).join(", ") : "N/A"}
					{compaction.incomparableCount > 0 && <> · 不可比 {compaction.incomparableCount} 次（模型/scope 变化）</>}
				</div>
			) : <div className="tip">暂无压缩事件</div>}

			<h2>异常规则（CTX-08，阈值可调）</h2>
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
