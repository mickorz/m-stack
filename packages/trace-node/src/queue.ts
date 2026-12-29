// 有界队列（NFR-04）：条数与字节双上限；条满丢新计数，字节满丢旧计数；入队永不阻塞业务路径
// 队列元素为已通过 schema 校验与属性清洗的事件（trace-core validateTraceEvent + sanitizeAttrs 在入队前执行）

export interface BoundedQueueStats {
	/** 因条数满被丢弃的事件数 */
	droppedCount: number;
	/** 因字节超限被移除的最旧事件数 */
	evictedCount: number;
	/** 因校验失败被拒绝的事件数 */
	rejected: number;
	/** 当前队列长度 */
	length: number;
	/** 当前队列估算字节 */
	bytes: number;
}

export class BoundedQueue {
	private readonly items: { event: unknown; bytes: number }[] = [];
	private bytesTotal = 0;
	private dropped = 0;
	private evicted = 0;
	private rejected = 0;

	constructor(private readonly maxCount: number, private readonly maxBytes: number) {}

	/** 入队：返回 false 表示被丢弃（条满丢新）；校验失败计入 rejected */
	push(event: unknown, bytes: number, valid: boolean): boolean {
		if (!valid) {
			this.rejected += 1;
			return false;
		}
		if (this.items.length >= this.maxCount) {
			this.dropped += 1;
			return false;
		}
		this.items.push({ event, bytes });
		this.bytesTotal += bytes;
		// 字节超限：丢最旧（保留最新上下文，符合"保留近期"的排障直觉）
		while (this.bytesTotal > this.maxBytes && this.items.length > 0) {
			const head = this.items.shift();
			if (head) {
				this.bytesTotal -= head.bytes;
				this.evicted += 1;
			}
		}
		return true;
	}

	/** 取出一批（最多 n 条）；取出的同时从队列移除 */
	drain(n: number): unknown[] {
		const batch = this.items.splice(0, n).map((i) => i.event);
		// 重算剩余字节（drain 移除后）
		this.bytesTotal = this.items.reduce((a, i) => a + i.bytes, 0);
		return batch;
	}

	/** 尽力落盘后清空（进程退出路径）；返回剩余事件 */
	drainAll(): unknown[] {
		const all = this.items.map((i) => i.event);
		this.items.length = 0;
		this.bytesTotal = 0;
		return all;
	}

	get length(): number {
		return this.items.length;
	}

	stats(): BoundedQueueStats {
		return { droppedCount: this.dropped, evictedCount: this.evicted, rejected: this.rejected, length: this.items.length, bytes: this.bytesTotal };
	}
}
