# @mickorz/trace-node

Agent Profiler 采集实现层：实现 @mickorz/trace-core 的 TraceSink。本地优先、异步、永不阻塞业务路径。

## 内容

- `sink.ts`：BoundedQueueSink（实现 TraceSink）+ createProfilerSink 工厂（off → no-op，零 Worker/文件创建）
- `queue.ts`：有界队列（条数 4096 / 字节 8 MiB 双上限；条满丢新、字节满丢旧、全部计数）
- `worker.ts`：异步 flush（500ms 定时或 256 条批量；crash 隔离只进诊断；退出 flushShutdown 尽力同步落盘 + partial 标记）
- `spool.ts`：JSONL spool（受控目录、按字节轮转、文件数上限、磁盘满降级自动恢复、符号链接拒绝、producer 分片）
- 入口两道防线：schema 校验 + 属性清洗（敏感/超限内容在进队列前过滤）

## 用法

```js
import { createProfilerSink } from "@mickorz/trace-node";

const sink = createProfilerSink({
	config: { mode: "timing", spoolDir: "<受控trace目录>", sessionId, producerId },
});
const span = sink.startSpan(identity, "llm.request", "模型请求");
span.end("ok", { tokens: 42 });
process.on("beforeExit", () => sink.flushShutdown());
```

约定：业务路径只构造事件并尝试入队，不 await IO；队列满丢弃并计数（diagnostics 可查）；Profiler 故障不传播到业务。
