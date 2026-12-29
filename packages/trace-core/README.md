# @mickorz/trace-core

Agent Profiler 采集契约层（schema v1 / ID / Clock / TraceSink / no-op）。对 pi SDK 与 Node fs **零依赖**（NFR：core 不依赖 adapter / worker / web）。

## 内容

- `schema.ts`：schemaVersion 1 事件契约（SpanKind / Status / TraceIdentity / TraceEvent / ContextSnapshot）+ 轻量校验（validateTraceEvent）+ 属性清洗（sanitizeAttrs：限长 / 限额，丢弃计数不截断）
- `ids.ts`：eventId / spanId / processInstanceId 生成（node:crypto）
- `clock.ts`：Clock 纪律（同进程单调钟测 duration；epochMs 仅跨进程对齐）
- `sink.ts`：TraceSink 唯一采集接口 + createNoopTraceSink（off 档零成本）
- `modes.ts`：off / timing / full-metadata 三档判定

## 用法

```js
import { createProfilerSink } from "@mickorz/trace-node"; // 实现层
// 或
import { createNoopTraceSink } from "@mickorz/trace-core"; // off 档
```

复用源码时保留许可证与版权声明。设计依据：docs/2026-12-29-m-stack-agent-profiler-技术需求与集成方案-v1.md 第 4 节。
