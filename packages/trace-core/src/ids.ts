// ID 生成：仅 Node 内置 crypto，无 npm 依赖
// eventId 全局唯一（去重键）；spanId 会话内唯一；traceId / runId 由宿主身份贯通逻辑传入，这里只提供生成器
import { randomUUID } from "node:crypto";

/** 事件 ID：UUID（去重键，全局唯一） */
export function newEventId(): string {
	return randomUUID();
}

/** Span ID：UUID（会话内唯一即可，但 UUID 成本可接受且无协调需求） */
export function newSpanId(): string {
	return randomUUID();
}

/** 进程实例 ID：进程启动时生成一次（跨进程区分 producer） */
export function newProcessInstanceId(): string {
	return randomUUID();
}
