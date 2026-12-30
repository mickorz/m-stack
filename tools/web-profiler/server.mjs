// 查询 HTTP 服务（P1C-1 / 5.6 接口子集）：runs / snapshot / events 增量 / SSE 批量流 / 静态页面
// 用法: node server.mjs --spool-dir <dir> --session <sessionId> [--port 7861]
// 权限边界（NFR-13/16）：本服务是本机 DevTools，只读指定 spoolDir；宿主集成时权限复用宿主会话授权
import http from "node:http";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSnapshot, listRuns, queryEvents, readAllEvents, tailSpool, readAllEvents as readAll } from "@mickorz/trace-node";

const here = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
	const args = { port: 7861 };
	for (let i = 2; i < argv.length; i++) {
		if (argv[i] === "--spool-dir") args.spoolDir = argv[++i];
		else if (argv[i] === "--session") args.session = argv[++i];
		else if (argv[i] === "--port") args.port = Number(argv[++i]) || 7861;
	}
	if (!args.spoolDir || !args.session) {
		console.error("用法: node server.mjs --spool-dir <trace目录> --session <sessionId> [--port 7861]");
		process.exit(1);
	}
	return args;
}

const args = parseArgs(process.argv);
const SSE_INTERVAL_MS = 500; // NFR-07：UI 250~500ms 刷新

function sendJson(res, data, status = 200) {
	res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
	res.end(JSON.stringify(data));
}

function serveStatic(res, filePath, type) {
	if (!existsSync(filePath)) {
		res.writeHead(404);
		res.end("not found");
		return;
	}
	res.writeHead(200, { "content-type": type, "cache-control": "no-store" });
	res.end(readFileSync(filePath));
}

/** SSE 批量增量流（T15）：cursor 推进 + 去重由 queryEvents 保证；客户端断开即停止（不反压执行进程） */
function handleStream(req, res, after) {
	res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
	let cursor = after;
	const timer = setInterval(() => {
		try {
			const { events } = readAllEvents(args.spoolDir, args.session);
			const q = queryEvents(events, { after: cursor, limit: 500 });
			cursor = q.cursor;
			res.write(`data: ${JSON.stringify({ events: q.events, cursor: q.cursor, hasMore: q.hasMore })}\n\n`);
			const snap = buildSnapshot(events);
			res.write(`event: snapshot\ndata: ${JSON.stringify({ cursor: snap.cursor, running: snap.running, counts: snap.counts })}\n\n`);
		} catch (err) {
			res.write(`event: error\ndata: ${JSON.stringify({ message: String(err).slice(0, 200) })}\n\n`);
		}
	}, SSE_INTERVAL_MS);
	req.on("close", () => clearInterval(timer));
}

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url, "http://localhost");
	const path = url.pathname;
	try {
		if (path === "/api/runs") {
			const { events } = readAllEvents(args.spoolDir, args.session);
			return sendJson(res, { runs: listRuns(events) });
		}
		if (path === "/api/snapshot") {
			const { events, badLines } = readAllEvents(args.spoolDir, args.session);
			const snap = buildSnapshot(events);
			return sendJson(res, { ...snap, badLines, partial: badLines > 0 });
		}
		if (path === "/api/events") {
			const { events } = readAllEvents(args.spoolDir, args.session);
			const q = queryEvents(events, {
				after: Number(url.searchParams.get("after") ?? 0),
				limit: Math.min(1000, Number(url.searchParams.get("limit") ?? 500)),
				agentId: url.searchParams.get("agentId") ?? undefined,
				kind: url.searchParams.get("kind") ?? undefined,
				spanId: url.searchParams.get("spanId") ?? undefined,
			});
			return sendJson(res, q);
		}
		if (path === "/api/export/chrome") {
			// P3 可选导出：Chrome Trace JSON（Perfetto/Chrome DevTools 可加载）
			const { events } = readAllEvents(args.spoolDir, args.session);
			const { assembleSpans, exportChromeTrace } = await import("@mickorz/trace-node");
			const { spans, running } = assembleSpans(events);
			const { traceEvents } = exportChromeTrace(spans, running);
			res.writeHead(200, { "content-type": "application/json", "content-disposition": 'attachment; filename="trace.chrome.json"' });
			return res.end(JSON.stringify({ traceEvents }));
		}
		if (path === "/api/stream") {
			return handleStream(req, res, Number(url.searchParams.get("after") ?? 0));
		}
		if (path === "/" || path === "/index.html") {
			return serveStatic(res, join(here, "dist", "index.html"), "text/html; charset=utf-8");
		}
		if (path === "/bundle.js") {
			return serveStatic(res, join(here, "dist", "bundle.js"), "text/javascript");
		}
		if (path === "/bundle.css") {
			return serveStatic(res, join(here, "dist", "bundle.css"), "text/css");
		}
		if (path === "/api/health") {
			return sendJson(res, { ok: true, session: args.session, spoolDir: args.spoolDir });
		}
		sendJson(res, { error: "not found" }, 404);
	} catch (err) {
		sendJson(res, { error: String(err).slice(0, 300) }, 500);
	}
});

server.listen(args.port, "127.0.0.1", () => {
	console.log(`web-profiler DevTools: http://127.0.0.1:${args.port}/  (spoolDir=${args.spoolDir}, session=${args.session})`);
});

void readdirSync; void readAll;
