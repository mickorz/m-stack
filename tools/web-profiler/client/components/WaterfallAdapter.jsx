// WaterfallAdapter：react-waterfall-timeline 薄适配器（D-D 裁决实施）
// 数据侧不变（AssembledSpan props 输入），渲染替换为 waterfall 组件。
// 裁剪纪律（评审要点）：跨越窗口边界的 Span 保留原始 startTime/endTime/durationMs（raw* 字段随 item 透传，点击可取回真实执行耗时），裁剪仅影响显示。
import React, { useMemo } from "react";
import { Waterfall } from "../../vendor-src/components/Waterfall/index";

const STATUS_COLOR = { ok: "#3f7ad6", error: "#d6575f", canceled: "#8a8f98", interrupted: "#d6a53f", unknown: "#8a8f98", running: "#d6a53f" };

/**
 * @param spans/running 同 TimelineView（assembleSpans 输出）
 * @param windowMs { startMs, endMs } 时间窗口（缺省全范围）；跨越边界的 Span 裁剪显示但保留 raw* 原始值
 * @param onSelect (span) => void
 */
export function WaterfallAdapter({ spans = [], running = [], windowMs = null, onSelect }) {
	const { items, groups, markers, byId } = useMemo(() => {
		const all = [...spans, ...running];
		const startMs = windowMs?.startMs ?? Math.min(...all.map((s) => s.epochStartMs));
		const endMs = windowMs?.endMs ?? Math.max(...all.map((s) => (s.epochEndMs ?? s.epochStartMs) + 1));
		const visible = all.filter((s) => s.epochStartMs <= endMs && (s.epochEndMs ?? s.epochStartMs) >= startMs);
		const items = visible.map((s) => {
			const runningItem = s.epochEndMs == null;
			// 裁剪显示区间，但原始起止与耗时随 item 透传（raw*），点击回调取回真实值
			const showStart = Math.max(s.epochStartMs, startMs);
			const showEnd = runningItem ? undefined : Math.min(s.epochEndMs, endMs);
			return {
				id: s.spanId,
				name: `${s.kind} ${s.durationMs != null ? `${s.durationMs}ms` : "…"}`,
				startTime: showStart,
				...(showEnd != null ? { endTime: showEnd } : {}),
				color: STATUS_COLOR[s.status] ?? "#8a8f98",
				groupId: `${s.invocationId}`,
				raw: s,
				rawStartMs: s.epochStartMs,
				rawEndMs: s.epochEndMs,
				rawDurationMs: s.durationMs,
			};
		});
		const groups = [...new Set(visible.map((s) => s.invocationId))].map((inv) => ({ id: inv, name: inv }));
		const markers = spans
			.filter((s) => s.kind === "compaction")
			.map((s, i) => ({ id: `cm-${i}`, time: s.epochStartMs, label: "compaction", color: "#d6a53f" }));
		const byId = new Map(all.map((s) => [s.spanId, s]));
		return { items, groups, markers, byId };
	}, [spans, running, windowMs]);

	return (
		<Waterfall
			items={items}
			groups={groups}
			markers={markers}
			onItemClick={(item) => onSelect?.(byId.get(item.id) ?? item.raw)}
			labelWidth={220}
			rowHeight={20}
		/>
	);
}
