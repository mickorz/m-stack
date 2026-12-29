// 时钟纪律（需求文档 4.1）：同进程单调钟测 duration；epochMs 仅用于跨进程排序/对齐并标注不确定性
// 跨重启恢复的区间必须拆分，不伪造连续时间

export interface Clock {
	/** 墙钟（epoch 毫秒）：跨进程对齐与展示 */
	nowEpochMs(): number;
	/** 单调钟（毫秒）：同进程 duration 测量；两次读数之差永不回退 */
	nowMonotonicMs(): number;
}

/** 默认实现：Date.now + performance.now（Node 22 全局可用） */
export const defaultClock: Clock = {
	nowEpochMs: () => Date.now(),
	nowMonotonicMs: () => performance.now(),
};

/** 同进程单调区间：start 时取一次读数，end 时计算 duration（负值按 0 处理并计数，由调用方决定是否上报） */
export function monotonicSpan(clock: Clock): { end: () => number } {
	const start = clock.nowMonotonicMs();
	return {
		end: () => Math.max(0, clock.nowMonotonicMs() - start),
	};
}
