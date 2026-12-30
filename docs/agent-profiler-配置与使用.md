# Agent Profiler 配置与使用

- 日期：2026-12-29
- 适用：m-stack Profiler P1A~P1C 落地实现（trace-core / trace-node / pi-adapter profiler / durable-workflow profiler / web-profiler）

## 1. 组件总览

| 包 | 职责 | 依赖 |
|---|---|---|
| @mickorz/trace-core | schema v1 契约、ID/Clock、TraceSink 接口、no-op | 零 npm 依赖 |
| @mickorz/trace-node | 有界队列、异步 worker、JSONL spool、脱敏、查询层、归因分析、Chrome Trace 导出 | trace-core |
| pi-adapter（profiler 模块） | CLI 侧采集：session.subscribe + InlineExtension 双通道 | trace-core / trace-node |
| durable-workflow（profiler 模块） | Durable 侧采集：原生 Telemetry 直通桥 + dispatch 边界埋点 | trace-core |
| tools/web-profiler | DevTools：HTTP 查询 API + React 页面 + Chrome Trace 导出端点 | trace-core / trace-node / react |

## 2. 采集策略（已冻结，P0-R5）

1. 第一优先：Pi Durable Native Telemetry（pi.ai.request / pi.durable.phase / pi.tool 原生 Span 直通）；
2. 第二优先：公开 Hooks（GenerationHooks / CompactionHooks）仅补充上下文归因与压缩信息；
3. 第三优先：宿主边界埋点（dispatch / storage）；
4. 统一 TraceSink → 本地 JSONL 异步持久化；
5. 禁止重复埋点；禁止默认向 Provider 传播内部 trace 标识。

## 3. 配置

### 3.1 ProfilerConfig（trace-node）

| 参数 | 默认 | 说明 |
|---|---|---|
| mode | timing | off（零成本）/ timing / full-metadata |
| spoolDir | 必填 | trace 受控目录（清理仅触及此目录；NFR-13） |
| sessionId | 必填 | 写入 spool 文件名（宿主按会话授权控制读取） |
| producerId | "producer" | 跨进程分片（禁止不安全并发追加） |
| maxQueueEvents | 4096 | 队列条数上限；条满丢新并计数 |
| maxQueueBytes | 8388608 | 队列字节上限；超限丢最旧并计数 |
| maxBatchEvents | 256 | 单批事件数；达量立即 flush |
| flushIntervalMs | 500 | 定时 flush 间隔 |
| spoolFileMaxBytes | 64 MiB | 单文件轮转阈值 |
| spoolMaxFiles | 8 | 保留文件数上限（删最旧） |

### 3.2 CLI 侧（pi-adapter）

```ts
const adapter = new PiAgentAdapter({
  cwd,
  profiler: {
    mode: "timing",            // off 零成本；timing / full-metadata
    spoolDir: "<受控目录>",
    sessionId,                  // 会话授权标识
    traceId,                    // 重试与恢复必须复用同一 traceId
    // sink: 共享 TraceSink（注入后 mode/spoolDir 被忽略）
  },
});
await adapter.run(prompt, { invocationId, attempt, model, signal });
```

### 3.3 Durable 侧（durable-workflow）

```js
import { createDurableTelemetryBridge, setPersistenceProfiler } from "@mickorz/durable-workflow";
import { createProfilerSink } from "@mickorz/trace-node";

const sink = createProfilerSink({ config: { mode: "timing", spoolDir, sessionId, producerId } });
const bridge = createDurableTelemetryBridge({ sink, identity }); // 原生 Span 直通
const harness = await Harness.open(storage, { models, registry, telemetry: bridge }, context);
setPersistenceProfiler({ sink, buildIdentity }); // 宿主边界埋点（dispatch 等）
```

## 4. DevTools（web-profiler）

```bash
cd tools/web-profiler
npm install && npm run build
node server.mjs --spool-dir <trace目录> --session <sessionId> --port 7861
# 页面 http://127.0.0.1:7861/  （?renderer=waterfall 切换 waterfall 渲染器）
```

- API：/api/runs、/api/snapshot、/api/events?after=&limit=&kind=、/api/stream（SSE 500ms 批量）、/api/export/chrome
- 离线回放：直接指向宿主 trace 目录即可（本地 DevTools 无需宿主在线）
- 本服务为本机调试工具，不内置多租户鉴权；宿主集成时权限复用宿主会话授权

## 5. 诊断与故障语义

- `sink.diagnostics()`：队列丢弃/驱逐计数、spool 降级原因与丢弃数、worker flush 错误、partial 标记
- 磁盘满 → spool 降级（停写计数，每 10 次 flush 自动重试恢复）；Worker crash → 只进诊断，业务不受影响
- 队列满 → 丢弃并计 droppedEvents；UI 展示必须区分 dropped / partial / estimated / unknown（T22）
- 恢复语义：崩溃后重开 storage + resume()，恢复任务首个 phase 带 `resumed: true`（已实证）

## 6. 平台验证状态（T19）

- Windows：本报告全部测试在 Windows 执行通过（写入/轮转/退出/清理）
- Linux：待跑（同一测试套件可直接执行：`npm run build && node --test "packages/trace-node/test/*.test.mjs"`），标注为环境待验证项
