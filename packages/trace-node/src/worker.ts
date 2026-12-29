// 异步 flush worker（NFR-05）：定时或批量触发；业务路径永不 await；flush 内部异常只进诊断（NFR-10）
// 退出路径 flushShutdown：尽力同步落盘剩余事件，失败标记 partial（NFR-12）
import { BoundedQueue } from "./queue.js";
import { JsonlSpool } from "./spool.js";

export interface WorkerDiagnostics {
	flushCycles: number;
	flushErrors: number;
	lastFlushError: string | null;
	partialOnShutdown: boolean;
	stopped: boolean;
}

export class FlushWorker {
	private timer: NodeJS.Timeout | null = null;
	private inFlight = false;
	private flushCycles = 0;
	private flushErrors = 0;
	private lastFlushError: string | null = null;
	private partialOnShutdown = false;
	private stopped = false;

	constructor(private readonly queue: BoundedQueue, private readonly spool: JsonlSpool, private readonly maxBatchEvents: number, private readonly flushIntervalMs: number) {}

	/** 启动定时 flush；队列达到单批上限时由 sink 侧触发 immediateFlush（微任务，不阻塞业务调用方） */
	start(): void {
		if (this.timer) return;
		this.timer = setInterval(() => void this.flushCycle(), this.flushIntervalMs);
		// 不阻止进程退出（NFR-12：业务恢复绝不等待 trace）
		this.timer.unref?.();
	}

	/** 立即触发一次 flush（队列达批量上限时调用）；返回是否已触发（inFlight 时返回 false，事件留待下轮） */
	scheduleImmediate(): boolean {
		if (this.inFlight || this.stopped) return false;
		void this.flushCycle();
		return true;
	}

	private async flushCycle(): Promise<void> {
		if (this.inFlight) return;
		this.inFlight = true;
		try {
			const batch = this.queue.drain(this.maxBatchEvents);
			if (batch.length > 0) {
				const lines = batch.map((e) => JSON.stringify(e));
				this.spool.appendBatch(lines, batch.length);
			}
			this.flushCycles += 1;
		} catch (err) {
			// worker crash 隔离（T14）：任何异常只进诊断，绝不传播
			this.flushErrors += 1;
			this.lastFlushError = String(err).slice(0, 200);
		} finally {
			this.inFlight = false;
		}
	}

	/** 退出路径：同步尽力落盘剩余队列；失败标记 partial */
	flushShutdown(): void {
		this.stopped = true;
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = null;
		}
		const remaining = this.queue.drainAll();
		if (remaining.length === 0) return;
		try {
			const lines = remaining.map((e) => JSON.stringify(e));
			this.spool.appendBatch(lines, remaining.length);
		} catch {
			this.partialOnShutdown = true;
		}
	}

	diagnostics(): WorkerDiagnostics {
		return { flushCycles: this.flushCycles, flushErrors: this.flushErrors, lastFlushError: this.lastFlushError, partialOnShutdown: this.partialOnShutdown, stopped: this.stopped };
	}
}
