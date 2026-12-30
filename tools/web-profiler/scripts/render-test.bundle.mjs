// scripts/render-test.mjs
import { renderToString } from "react-dom/server";
import React4 from "react";

// client/components/TimelineView.jsx
import React, { useMemo, useState } from "react";
import { jsx, jsxs } from "react/jsx-runtime";
function TimelineView({ spans = [], running = [], onSelect }) {
  const groups = useMemo(() => {
    const byGroup = /* @__PURE__ */ new Map();
    for (const s of [...spans, ...running]) {
      const key = `${s.invocationId}`;
      if (!byGroup.has(key)) byGroup.set(key, { invocationId: s.invocationId, agentId: s.agentId, items: [] });
      byGroup.get(key).items.push(s);
    }
    return [...byGroup.values()];
  }, [spans, running]);
  const [range, setRange] = useState(null);
  const [selected, setSelected] = useState(null);
  const all = [...spans, ...running];
  const minMs = range?.start ?? Math.min(...all.map((s) => s.epochStartMs));
  const maxMs = range?.end ?? Math.max(...all.map((s) => (s.epochEndMs ?? s.epochStartMs) + 1));
  const pos = (ms) => {
    const span = Math.max(1, maxMs - minMs);
    return Math.min(100, Math.max(0, (ms - minMs) / span * 100));
  };
  return /* @__PURE__ */ jsxs("div", { className: "tl", children: [
    /* @__PURE__ */ jsxs("div", { className: "tip", children: [
      "\u5171 ",
      groups.length,
      " \u7EC4 / ",
      spans.length,
      " \u533A\u95F4 / ",
      running.length,
      " \u8FD0\u884C\u4E2D \xB7 \u7A97\u53E3 ",
      (Number(maxMs) - Number(minMs)) / 1e3,
      "s \uFF08D-D \u8584\u9002\u914D\u5360\u4F4D\uFF1A\u7F29\u653E\u7A97\u53E3\u88C1\u526A\u89C1 TimelineView \u6CE8\u91CA\uFF09"
    ] }),
    groups.map((g) => /* @__PURE__ */ jsxs("div", { children: [
      /* @__PURE__ */ jsxs("div", { className: "tl-agent", children: [
        /* @__PURE__ */ jsx("span", { className: "badge", children: g.agentId }),
        /* @__PURE__ */ jsx("span", { className: "badge", children: g.invocationId })
      ] }),
      g.items.map((s) => {
        const endMs = s.epochEndMs ?? maxMs;
        const left = pos(s.epochStartMs);
        const width = Math.max(0.3, pos(endMs) - left);
        return /* @__PURE__ */ jsx("div", { className: "tl-row", children: /* @__PURE__ */ jsx(
          "div",
          {
            className: `tl-bar ${s.status}`,
            style: { left: `${left}%`, width: `${width}%` },
            title: `${s.kind} ${s.status} ${s.durationMs ?? "\u2026"}ms`,
            onClick: () => {
              setSelected(s);
              onSelect?.(s);
            },
            children: /* @__PURE__ */ jsx("span", { className: "tl-label", children: s.kind })
          }
        ) }, s.spanId);
      })
    ] }, g.invocationId)),
    selected && /* @__PURE__ */ jsxs("div", { className: "tip", children: [
      "\u5DF2\u9009\uFF1A",
      selected.kind,
      " \xB7 ",
      selected.status,
      " \xB7 ",
      selected.durationMs ?? "\u8FD0\u884C\u4E2D",
      " \xB7 attrs=",
      JSON.stringify(selected.attrs ?? {}).slice(0, 200)
    ] })
  ] });
}

// client/components/ContextTrend.jsx
import React2 from "react";
import { jsx as jsx2, jsxs as jsxs2 } from "react/jsx-runtime";
function ContextTrend({ snapshots = [], width = 640, height = 160 }) {
  const points = snapshots.filter((s) => s.usedTokens != null).sort((a, b) => a.epochMs - b.epochMs);
  if (points.length === 0) return /* @__PURE__ */ jsx2("div", { className: "tip", children: "\u6682\u65E0\u4E0A\u4E0B\u6587\u5FEB\u7167\uFF08getContextUsage \u53E3\u5F84\uFF1Aprovider usage projected\uFF09" });
  const minX = points[0].epochMs;
  const maxX = points.at(-1).epochMs;
  const maxY = Math.max(...points.map((p) => p.usedTokens)) || 1;
  const px = (ms) => (ms - minX) / Math.max(1, maxX - minX) * (width - 40) + 30;
  const py = (tokens) => height - 20 - tokens / maxY * (height - 40);
  const path = points.map((p, i) => `${i === 0 ? "M" : "L"}${px(p.epochMs).toFixed(1)},${py(p.usedTokens).toFixed(1)}`).join(" ");
  return /* @__PURE__ */ jsxs2("svg", { width, height, style: { border: "1px solid #2a3242" }, children: [
    /* @__PURE__ */ jsx2("line", { x1: 30, y1: height - 20, x2: width - 10, y2: height - 20, stroke: "#2a3242" }),
    /* @__PURE__ */ jsx2("line", { x1: 30, y1: 10, x2: 30, y2: height - 20, stroke: "#2a3242" }),
    /* @__PURE__ */ jsx2("path", { d: path, fill: "none", stroke: "#3f7ad6", strokeWidth: 1.5 }),
    points.map((p, i) => /* @__PURE__ */ jsx2("circle", { cx: px(p.epochMs), cy: py(p.usedTokens), r: 2.5, fill: p.source === "provider_usage" ? "#3f7ad6" : "#d6a53f", children: /* @__PURE__ */ jsx2("title", { children: `${p.trigger} ${p.usedTokens}t (${p.source})` }) }, i)),
    /* @__PURE__ */ jsxs2("text", { x: 34, y: 16, fill: "#8a95a5", fontSize: 11, children: [
      "max ",
      maxY,
      " tokens"
    ] })
  ] });
}

// client/components/EventsTable.jsx
import React3 from "react";
import { jsx as jsx3, jsxs as jsxs3 } from "react/jsx-runtime";
function EventsTable({ events = [] }) {
  return /* @__PURE__ */ jsxs3("table", { children: [
    /* @__PURE__ */ jsx3("thead", { children: /* @__PURE__ */ jsxs3("tr", { children: [
      /* @__PURE__ */ jsx3("th", { children: "\u65F6\u95F4" }),
      /* @__PURE__ */ jsx3("th", { children: "\u7C7B\u578B" }),
      /* @__PURE__ */ jsx3("th", { children: "kind" }),
      /* @__PURE__ */ jsx3("th", { children: "spanId" }),
      /* @__PURE__ */ jsx3("th", { children: "status" }),
      /* @__PURE__ */ jsx3("th", { children: "durationMs" })
    ] }) }),
    /* @__PURE__ */ jsx3("tbody", { children: events.map((e) => /* @__PURE__ */ jsxs3("tr", { children: [
      /* @__PURE__ */ jsx3("td", { children: new Date(e.epochMs).toLocaleTimeString() }),
      /* @__PURE__ */ jsx3("td", { children: e.type }),
      /* @__PURE__ */ jsx3("td", { children: e.kind }),
      /* @__PURE__ */ jsx3("td", { style: { fontFamily: "monospace", fontSize: 11 }, children: String(e.spanId).slice(0, 13) }),
      /* @__PURE__ */ jsx3("td", { children: e.status ?? "" }),
      /* @__PURE__ */ jsx3("td", { children: e.durationMs ?? "" })
    ] }, e.eventId)) })
  ] });
}

// scripts/render-test.mjs
import { readFileSync } from "node:fs";
var snapshot = JSON.parse(readFileSync(process.argv[2], "utf8"));
var eventsPage = JSON.parse(readFileSync(process.argv[3], "utf8"));
var results = {};
for (const [name, el] of Object.entries({
  TimelineView: React4.createElement(TimelineView, { spans: snapshot.spans, running: snapshot.running }),
  ContextTrend: React4.createElement(ContextTrend, { snapshots: snapshot.contextSnapshots }),
  EventsTable: React4.createElement(EventsTable, { events: eventsPage.events.slice(0, 100) })
})) {
  try {
    const html = renderToString(el);
    results[name] = { ok: true, htmlLength: html.length };
  } catch (err) {
    results[name] = { ok: false, error: err.stack || err.message };
  }
}
console.log(JSON.stringify(results, null, 1));
