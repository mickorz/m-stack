// EventsTable：可嵌入事件表（增量渲染由父级 cursor 控制批量追加）
import React from "react";

export function EventsTable({ events = [] }) {
	return (
		<table>
			<thead>
				<tr><th>时间</th><th>类型</th><th>kind</th><th>spanId</th><th>status</th><th>durationMs</th></tr>
			</thead>
			<tbody>
				{events.map((e) => (
					<tr key={e.eventId}>
						<td>{new Date(e.epochMs).toLocaleTimeString()}</td>
						<td>{e.type}</td>
						<td>{e.kind}</td>
						<td style={{ fontFamily: "monospace", fontSize: 11 }}>{String(e.spanId).slice(0, 13)}</td>
						<td>{e.status ?? ""}</td>
						<td>{e.durationMs ?? ""}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}
