# Agent Profiler 性能基线报告（P0-5）

- 日期：2026-12-29
- 状态：初版（E1~E3 完成，E4 待宿主审计）
- 环境：Windows / Node 22+，mock server 与被测进程同机；fixture 见 packages/pi-adapter/fixtures-profiler/
- 口径：每样本 = 一次完整"提交并等待回答"（全新 session），wallMs；warmup 5 + 测 30；场景 baseline_short（mock 时序：首块 5ms + 2 块）

## 1. 测试条件矩阵

| 条件 | 内容 |
|---|---|
| E1-0 | pi-coding-agent 1.3.0 SDK 直跑，无 extension |
| E1-1 | 同上 + no-op profiler extension（注册 8 类请求级 handler 空实现） |
| E1-2 | 同上 + 内存 collector extension（全事件记录 + JSON.stringify 摘要） |
| E2-0 | @mickorz/pi-adapter（PiAgentAdapter）封装，profiler off |
| E3-0 | durable-workflow 直跑（Harness + MemoryStorage），telemetry 省略（内置 no-op） |
| E3-1 | E3-0 + 显式 NOOP_TELEMETRY_CONTEXT |
| E3-2 | E3-0 + InMemoryTelemetryContext（内存采集 + 存储） |

E1 口径说明：本环境无 1.3.0 CLI 二进制（全局 pi 为 1.11.0），E1 采用与 E2 相同 SDK 版本（1.3.0）的 SDK 直跑形态，符合"E1 与 E2 锁同一 SDK 版本"纪律；CLI 二进制形态偏差记入审计文档，S1 后统一复核。

## 2. 结果（30 样本）

| 条件 | p50 (ms) | p95 (ms) | Δp50 vs 自组基准 |
|---|---|---|---|
| E1-0 | 92.69 | 135.96 | — |
| E1-1 | 95.24 | 151.00 | +2.55ms（+2.8%） |
| E1-2 | 109.28 | 185.73 | +16.59ms（+17.9%） |
| E2-0 | 106.78 | 121.03 | +14.09ms vs E1-0（+15.2%） |
| E3-0 | 47.46 | 74.06 | — |
| E3-1 | 47.65 | 88.56 | +0.19ms |
| E3-2 | 47.52 | 70.00 | +0.06ms |

原始样本与推导值：packages/pi-adapter/fixtures-profiler/out/benchmark-results.json

## 3. 结论

1. **Durable 原生 telemetry 开销约为零**（E3-1 / E3-2 相对 E3-0 均在噪声带内，≤0.2ms）：在 profiler 采集链路开发之前，可判定 pi.durable 原生遥测不是性能瓶颈来源，P1A/P1B 无需为其做特殊规避。
2. **CLI extension 通道**：no-op 扩展开销 +2.55ms/次（+2.8%）；内存 collector（逐事件 JSON.stringify 的最坏实现）+16.59ms（+17.9%）。后者超出文档 8.2 节 p50 ≤1% 预算，但该实现正是 NFR-03 明令禁止的模式（逐事件全量 stringify），仅作采集成本的保守上界参考；真实采集实现（固定上限元数据、无全量序列化）预期显著低于此值，P1A 交付后须按正式口径复测。
3. **m-stack 封装层（E2−E1）+14.09ms/次**：真实存在的封装成本（tool profile、模型解析、inMemory 会话、usage 统计）。绝对量在真实分钟级任务中占比可忽略，但它是 E1 vs E4 差距归因的组成部分，进入逐层归因报告。
4. E3 绝对值低于 E1 属两底座结构差异（durable 直跑路径更短），不可解读为"Durable 更快"；E1 vs E4 的差距归因按执行计划第 2 节边界执行。

## 4. 口径限制（正式基线前必须补齐）

- mock 时序占样本墙钟比例高（baseline_short 总 mock 延迟 ~10ms，其余为 session 生命周期开销），本基线度量的是"会话生命周期 + 采集挂接"成本，不是模型请求成本；真实模型 cold/warm 对照按需求文档 8.1 节另行执行。
- E4 条件缺失（宿主待审计），本报告不构成四层完整基线。
- 单轮样本 30 次、双轮重复实验尚未执行；p50 波动观察约 ±1ms，p95 波动较大（110~151ms），正式报告需记录噪声并扩样本。
