// 渲染调试：react-dom/server 喂真实 snapshot 数据渲染三个组件，捕获崩溃栈
import { renderToString } from "react-dom/server";
import React from "react";
import { TimelineView } from "../client/components/TimelineView.jsx";
import { ContextTrend } from "../client/components/ContextTrend.jsx";
import { EventsTable } from "../client/components/EventsTable.jsx";
import { readFileSync } from "node:fs";

const snapshot = JSON.parse(readFileSync(process.argv[2], "utf8"));
const eventsPage = JSON.parse(readFileSync(process.argv[3], "utf8"));

const results = {};
for (const [name, el] of Object.entries({
	TimelineView: React.createElement(TimelineView, { spans: snapshot.spans, running: snapshot.running }),
	ContextTrend: React.createElement(ContextTrend, { snapshots: snapshot.contextSnapshots }),
	EventsTable: React.createElement(EventsTable, { events: eventsPage.events.slice(0, 100) }),
})) {
	try {
		const html = renderToString(el);
		results[name] = { ok: true, htmlLength: html.length };
	} catch (err) {
		results[name] = { ok: false, error: err.stack || err.message };
	}
}
console.log(JSON.stringify(results, null, 1));
