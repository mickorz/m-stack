// 查询层（P1C-1）：JSONL spool 的读取、runs 聚合、snapshot+cursor、events 增量分页、增量 tail
// 纯函数 + 受控目录读取；只匹配 trace-<sessionId>-*.jsonl 前缀，不扫无关文件（NFR-15）
// DevTools 回放与查询 API 共用；宿主集成时由宿主 HTTP 层调用（权限复用宿主会话授权）
import { readdirSync, readFileSync, statSync, openSync, readSync, closeSync } from "node:fs";
import { join } from "node:path";
import type { TraceEvent } from "@mickorz/trace-core";

export interface SpoolFileInfo {
	file: string;
	path: string;
	bytes: number;
}

interface JsonlParseResult {
	events: TraceEvent[];
	badLines: number;
}

/** 解析单个 JSONL 文件为事件数组；坏行跳过并计数（partial 容忍，NFR-12） */
export function parseJsonlFile(filePath: string): JsonlParseResult {
	const content = readFileSync(filePath, "utf8");
	const events: TraceEvent[] = [];
	let badLines = 0;
	for (const line of content.split("\n")) {
		if (!line.trim()) continue;
		try {
			events.push(JSON.parse(line) as TraceEvent);
		} catch {
			badLines += 1;
		}
	}
	return { events, badLines };
}

/** 列出 spool 目录下属于某会话的全部分片文件（含字节大小），按文件名序（=轮转序） */
export function listSpoolFiles(spoolDir: string, sessionId: string): SpoolFileInfo[] {
	const prefix = `trace-${sessionId}-`;
	try {
		return readdirSync(spoolDir)
			.filter((f) => f.startsWith(prefix) && f.endsWith(".jsonl"))
			.sort()
			.map((f) => {
				const full = join(spoolDir, f);
				return { file: f, path: full, bytes: statSync(full).size };
			});
	} catch {
		return [];
	}
}

interface ReadCacheEntry {
	filesKey: string;
	events: TraceEvent[];
	badLines: number;
}

/** F06：readAllEvents 结果缓存——spool 文件集合/大小/mtime 未变时复用，避免每次全量重读重析 */
const readCache = new Map<string, ReadCacheEntry>();

/** 读取某会话全部事件；跨 producer 分片合并后按 (epochMs, sequence, eventId) 排序 */
export function readAllEvents(spoolDir: string, sessionId: string): { events: TraceEvent[]; badLines: number } {
	const files = listSpoolFiles(spoolDir, sessionId);
	let filesKey = "";
	try {
		filesKey = files.map((f) => {
			const st = statSync(f.path);
			return `${f.file}:${f.bytes}:${st.mtimeMs}`;
		}).join("|");
	} catch {
		filesKey = `${files.length}`;
	}
	const cacheKey = `${spoolDir}\n${sessionId}`;
	const cached = readCache.get(cacheKey);
	if (cached && cached.filesKey === filesKey) return { events: cached.events, badLines: cached.badLines };

	const all: TraceEvent[] = [];
	let badLines = 0;
	for (const f of files) {
		const { events, badLines: bad } = parseJsonlFile(f.path);
		all.push(...events);
		badLines += bad;
	}
	all.sort((a, b) => a.epochMs - b.epochMs || a.sequence - b.sequence || String(a.eventId).localeCompare(String(b.eventId)));
	// 缓存上限：只保留最新 8 个会话（DevTools/宿主均为少会话场景）
	if (readCache.size >= 8) {
		const first = readCache.keys().next().value;
		if (first != null) readCache.delete(first);
	}
	readCache.set(cacheKey, { filesKey, events: all, badLines });
	return { events: all, badLines };
}

export interface QueryOptions {
	after?: number;
	limit?: number;
	agentId?: string;
	kind?: string;
	spanId?: string;
	/** 对话/任务级过滤：traceId = conv-<会话号>（宿主 identity 派生） */
	traceId?: string;
}

export interface QueryResult {
	events: TraceEvent[];
	cursor: number;
	total: number;
	hasMore: boolean;
}

/** events 增量分页（T15：cursor 补齐去重；after 为排序后已消费下标） */
export function queryEvents(events: TraceEvent[], options: QueryOptions = {}): QueryResult {
	const after = Math.max(0, options.after ?? 0);
	const limit = options.limit ?? 500;
	const filtered = events.filter((e) => {
		if (options.agentId && e.agentId !== options.agentId) return false;
		if (options.kind && e.kind !== options.kind) return false;
		if (options.spanId && e.spanId !== options.spanId) return false;
		if (options.traceId && e.traceId !== options.traceId) return false;
		return true;
	});
	const slice = filtered.slice(after, after + limit);
	return {
		events: slice,
		cursor: after + slice.length,
		total: filtered.length,
		hasMore: after + slice.length < filtered.length,
	};
}

export interface AssembledSpan {
	spanId: string;
	kind: string;
	agentId: string;
	invocationId: string;
	traceId: string;
	epochStartMs: number;
	epochEndMs: number | null;
	durationMs: number | null;
	status: string;
	attrs?: Record<string, string | number | boolean>;
}

/** Span 组装：start/end 按 spanId 配对；无 end → running（运行中条）；end 无 start → 孤儿单列 */
export function assembleSpans(events: TraceEvent[]): { spans: AssembledSpan[]; running: AssembledSpan[]; orphans: TraceEvent[] } {
	const starts = new Map<string, TraceEvent>();
	const spans: AssembledSpan[] = [];
	const orphans: TraceEvent[] = [];
	for (const e of events) {
		if (e.type === "start") starts.set(e.spanId, e);
		else if (e.type === "end") {
			const start = starts.get(e.spanId);
			if (start) {
				spans.push({
					spanId: e.spanId,
					kind: e.kind,
					agentId: e.agentId,
					invocationId: e.invocationId,
					traceId: e.traceId,
					epochStartMs: start.epochMs,
					epochEndMs: e.epochMs,
					durationMs: e.durationMs ?? null,
					status: e.status ?? "unknown",
					attrs: { ...(start.attrs ?? {}), ...(e.attrs ?? {}) },
				});
				starts.delete(e.spanId);
			} else {
				orphans.push(e);
			}
		}
	}
	const running: AssembledSpan[] = [...starts.values()].map((s) => ({
		spanId: s.spanId, kind: s.kind, agentId: s.agentId, invocationId: s.invocationId, traceId: s.traceId,
		epochStartMs: s.epochMs, epochEndMs: null, durationMs: null, status: "running", attrs: s.attrs ?? {},
	}));
	return { spans, running, orphans };
}

export interface RunSummary {
	traceId: string;
	sessionId: string;
	agentIds: string[];
	invocations: string[];
	spanCount: number;
	minEpochMs: number;
	maxEpochMs: number;
	wallMs: number;
}

export interface TraceSnapshot {
	cursor: number;
	totalEvents: number;
	runs: RunSummary[];
	spans: AssembledSpan[];
	running: AssembledSpan[];
	orphans: number;
	contextSnapshots: TraceEvent[];
	counts: Record<string, number>;
}

/** snapshot：原子一致视图 + cursor（5.6 /snapshot；NFR-07） */
export function buildSnapshot(events: TraceEvent[], focusTraceId?: string): TraceSnapshot {
	const focused = focusTraceId ? events.filter((e) => e.traceId === focusTraceId) : events;
	const { spans, running, orphans } = assembleSpans(focused);
	const contextSnapshots = focused.filter((e) => e.kind === "context.build");
	const runsById = new Map<string, { traceId: string; sessionId: string; agentIds: Set<string>; invocations: Set<string>; spanCount: number; minEpochMs: number; maxEpochMs: number }>();
	for (const e of focused) {
		const key = String(e.traceId);
		const run = runsById.get(key) ?? {
			traceId: key, sessionId: e.sessionId, agentIds: new Set<string>(), invocations: new Set<string>(), spanCount: 0,
			minEpochMs: e.epochMs, maxEpochMs: e.epochMs,
		};
		run.spanCount += 1;
		run.agentIds.add(e.agentId);
		run.invocations.add(e.invocationId);
		run.minEpochMs = Math.min(run.minEpochMs, e.epochMs);
		run.maxEpochMs = Math.max(run.maxEpochMs, e.epochMs);
		runsById.set(key, run);
	}
	const runs: RunSummary[] = [...runsById.values()].map((r) => ({
		traceId: r.traceId, sessionId: r.sessionId, agentIds: [...r.agentIds], invocations: [...r.invocations],
		spanCount: r.spanCount, minEpochMs: r.minEpochMs, maxEpochMs: r.maxEpochMs, wallMs: r.maxEpochMs - r.minEpochMs,
	}));
	const counts: Record<string, number> = {};
	for (const e of focused) counts[`${e.kind}:${e.type}`] = (counts[`${e.kind}:${e.type}`] ?? 0) + 1;
	return {
		cursor: focused.length,
		totalEvents: focused.length,
		runs,
		spans,
		running,
		orphans: orphans.length,
		contextSnapshots,
		counts,
	};
}

/** runs 列表（5.6 /api/runs） */
export function listRuns(events: TraceEvent[]): RunSummary[] {
	return buildSnapshot(events).runs;
}

/** 增量 tail 的游标位置表：{ [fileName]: bytesRead } */
export type TailPositions = Record<string, number>;

export interface TailResult {
	events: TraceEvent[];
	positions: TailPositions;
	badLines: number;
}

/** 增量 tail：从上次字节偏移继续读各分片（SSE 批量数据源；轮询节奏由调用方控制，绝不反压执行进程） */
export function tailSpool(spoolDir: string, sessionId: string, positions: TailPositions = {}): TailResult {
	const out: TraceEvent[] = [];
	const nextPositions: TailPositions = { ...positions };
	let badLines = 0;
	for (const f of listSpoolFiles(spoolDir, sessionId)) {
		const pos = nextPositions[f.file] ?? 0;
		if (f.bytes <= pos) continue;
		let fd: number | null = null;
		try {
			fd = openSync(f.path, "r");
			const length = f.bytes - pos;
			const buffer = Buffer.alloc(length);
			readSync(fd, buffer, 0, length, pos);
			// 只消费到最后一个完整换行；半行留给下轮（写入中行的标准 tail 语义，无丢失）
			const chunk = buffer.toString("utf8");
			const lastNewline = chunk.lastIndexOf("\n");
			if (lastNewline === -1) continue;
			const complete = chunk.slice(0, lastNewline + 1);
			nextPositions[f.file] = pos + Buffer.byteLength(complete, "utf8");
			for (const line of complete.split("\n")) {
				if (!line.trim()) continue;
				try {
					out.push(JSON.parse(line) as TraceEvent);
				} catch {
					badLines += 1; // 历史坏行（非半行）：计数
				}
			}
		} catch {
			// 文件被轮转删除等：保留原偏移
		} finally {
			if (fd != null) closeSync(fd);
		}
	}
	return { events: out, positions: nextPositions, badLines };
}
