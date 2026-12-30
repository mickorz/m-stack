// web-profiler DevTools 页面入口
// 数据流：/api/snapshot（500ms 轮询）+ /api/stream（SSE 增量，T15 断线由 EventSource 自动重连 + cursor 补齐）
// 组件均走 props（可嵌入标准）；此处仅做数据获取与布局
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { TimelineView } from "./components/TimelineView.jsx";
import { WaterfallAdapter } from "./components/WaterfallAdapter.jsx";
import { ContextTrend } from "./components/ContextTrend.jsx";
import { EventsTable } from "./components/EventsTable.jsx";
import { AnalysisView } from "./components/AnalysisView.jsx";

function useSnapshot(focusTraceId) {
	const [snap, setSnap] = useState(null);
	useEffect(() => {
		let alive = true;
		const poll = async () => {
			try {
				const r = await fetch("/api/snapshot" + (focusTraceId ? `?traceId=${encodeURIComponent(focusTraceId)}` : ""));
				if (alive && r.ok) setSnap(await r.json());
			} catch { /* 断线容忍：下一轮重试 */ }
		};
		poll();
		const timer = setInterval(poll, 500);
		return () => {
			alive = false;
			clearInterval(timer);
		};
	}, [focusTraceId]);
	return snap;
}

function useIncrementalEvents() {
	const [events, setEvents] = useState([]);
	const [cursor, setCursor] = useState(0);
	useEffect(() => {
		// 无头测试/离线回放可用 ?nosse 关闭流（轮询 snapshot 已覆盖数据展示）
		if (new URLSearchParams(window.location.search).has("nosse")) return undefined;
		// SSE 延迟到 window load 之后建立：未结束的流请求会让标签页一直转圈（看起来像打不开）
		let es = null;
		let cancelled = false;
		const start = () => {
			if (cancelled) return;
			es = new EventSource("/api/stream?after=0");
			es.onmessage = (msg) => {
				try {
					const data = JSON.parse(msg.data);
					if (Array.isArray(data.events) && data.events.length > 0) {
						setEvents((prev) => [...prev.slice(-2000), ...data.events].slice(-3000)); // UI 上限（T18 不无限增长）
						setCursor(data.cursor);
					}
				} catch { /* 坏帧跳过 */ }
			};
		};
		if (document.readyState === "complete") start();
		else window.addEventListener("load", start, { once: true });
		return () => {
			cancelled = true;
			if (es) es.close();
			window.removeEventListener("load", start);
		};
	}, []);
	return { events, cursor };
}

class ErrorBoundary extends React.Component {
	constructor(props) {
		super(props);
		this.state = { error: null };
	}
	static getDerivedStateFromError(error) {
		return { error };
	}
	render() {
		if (this.state.error) {
			return <pre style={{ color: "#ff9ba3", fontSize: 12, whiteSpace: "pre-wrap" }}>{String(this.state.error.stack || this.state.error)}</pre>;
		}
		return this.props.children;
	}
}

function useAnalysis(queryParams) {
	const [analysis, setAnalysis] = useState(null);
	useEffect(() => {
		let alive = true;
		const poll = async () => {
			try {
				const qs = queryParams ? `?${queryParams.toString()}` : "";
				const r = await fetch(`/api/profiler/analysis${qs}`);
				if (alive && r.ok) setAnalysis(await r.json());
			} catch { /* 断线容忍 */ }
		};
		poll();
		const timer = setInterval(poll, 2000);
		return () => {
			alive = false;
			clearInterval(timer);
		};
	}, [queryParams?.toString()]);
	return analysis;
}

function App() {
	const urlParams = new URLSearchParams(window.location.search);
	const renderer = urlParams.get("renderer") ?? "light";
	// 页面完全由 URL 驱动：宿主会话列表 ⚡ 链接自带 traceId=conv-<会话号>，打开即聚焦该对话
	const selectedTrace = urlParams.get("traceId") ?? "";
	const snap = useSnapshot(selectedTrace || null);
	const { events } = useIncrementalEvents();
	const [analysisQuery, setAnalysisQuery] = useState(null);
	const analysis = useAnalysis(analysisQuery);
	// AnalysisView 的口径切换/阈值编辑通过 onRefresh 回调查询参数（react state 传递）
	const handleAnalysisRefresh = (params) => setAnalysisQuery(params);
	if (!snap) return <div className="tip">加载中…</div>;
	// 选中对话后各视图按对话过滤；未选则显示全部
	const filterByTrace = (list) => (selectedTrace ? list.filter((x) => x.traceId === selectedTrace) : list);
	const focusedSpans = filterByTrace(snap.spans);
	const focusedRunning = filterByTrace(snap.running);
	const focusedCtx = filterByTrace(snap.contextSnapshots);
	const focusedEvents = filterByTrace(events);
	return (
		<div>
			<h1>Agent Profiler DevTools</h1>
			<div className="tip">
				<span className="badge">{selectedTrace ? `聚焦对话：${String(selectedTrace).replace(/^conv-/, "#")}` : "全部对话（从会话列表 ⚡ 进入可聚焦单个对话）"}</span>
				事件 {snap.totalEvents} · 区间 {snap.spans.length} · 运行中 {snap.running.length} · 孤儿 {snap.orphans}
				{snap.partial && <span style={{ color: "#d6a53f" }}> · partial（badLines={snap.badLines}）</span>}
			</div>
			<h2>Runs</h2>
			<table>
				<thead><tr><th>traceId</th><th>agentIds</th><th>spans</th><th>wallMs</th></tr></thead>
				<tbody>
					{snap.runs.map((r) => (
						<tr key={r.traceId}>
							<td style={{ fontFamily: "monospace", fontSize: 11 }}>{r.traceId.slice(0, 20)}</td>
							<td>{r.agentIds.join(", ")}</td>
							<td>{r.spanCount}</td>
							<td>{r.wallMs}</td>
						</tr>
					))}
				</tbody>
			</table>
			<h2>Timeline</h2>
			<div className="tip">渲染器：{renderer}（切换：URL 参数 renderer=light | waterfall）</div>
			{renderer === "waterfall"
				? <WaterfallAdapter spans={focusedSpans} running={focusedRunning} />
				: <TimelineView spans={focusedSpans} running={focusedRunning} />}
			<h2>Context Trend</h2>
			<ContextTrend snapshots={focusedCtx} />
			<h2>归因分析（P2）</h2>
			<AnalysisView analysis={analysis} onRefresh={handleAnalysisRefresh} />
			<h2>Events（增量）</h2>
			<EventsTable events={focusedEvents} />
		</div>
	);
}

createRoot(document.getElementById("root")).render(<ErrorBoundary><App /></ErrorBoundary>);
