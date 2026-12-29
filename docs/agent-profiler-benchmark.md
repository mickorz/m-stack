# Agent Profiler 性能基线报告（P0-5 / P0-R3）

- 日期：2026-12-29（P0-R3 口径修正版）
- 状态：微基准完成 + 真实 CLI 与 JSONL 持久化路径补充；E4 待宿主审计
- 环境：Windows / Node 22+，mock server 与被测进程同机；fixture 见 packages/pi-adapter/fixtures-profiler/
- 口径声明（评审修正）：
  - 本报告所有条件均为**微基准口径**（单会话生命周期），不能替代原生 CLI 完整执行与 durable-workflow 完整调度链路的执行基线；
  - 条件命名修正：原 E1→**E1-SDK**（SDK 进程内直跑），原 E3→**E3-Harness**（Harness 直跑）；新增 **E1-CLI**（1.3.0 原生 CLI 二进制 --print 进程）与 **E3-JSONL**（生产等价持久化存储）；
  - **Durable 原生 telemetry：当前测试场景下未观察到显著开销**（≤0.2ms，低于本轮噪声带）；不宣称生产环境开销为零；
  - 全量 stringify 的 +16.59ms 仅是当前测试场景的高开销参考，不视为所有工作负载的性能上界；
  - E1-CLI 与 E1-SDK 均锁 1.3.0 同版本，符合同版本纪律。

## 1. 测试条件矩阵

| 条件 | 内容 | 口径 |
|---|---|---|
| E1-SDK | pi-coding-agent 1.3.0 SDK 进程内直跑，无 extension | 微基准（进程内） |
| E1-SDK+noop | 同上 + no-op extension（8 类请求级 handler 空实现） | 微基准 |
| E1-SDK+collect | 同上 + 内存 collector（逐事件记录 + JSON.stringify） | 微基准（上界参考） |
| E1-CLI | 1.3.0 原生 CLI 二进制（dist/bundle/cli.js）--print 模式，每样本全新进程 | 完整执行路径（含冷启动） |
| E2-0 | @mickorz/pi-adapter（PiAgentAdapter）封装，profiler off | 微基准 |
| E3-Heap | Harness + MemoryStorage，telemetry 省略 | 微基准 |
| E3-NOOP | E3-Heap + NOOP_TELEMETRY_CONTEXT | 微基准 |
| E3-MEM | E3-Heap + InMemoryTelemetryContext | 微基准 |
| E3-JSONL | Harness + openNodeJsonlStorage（生产等价持久化） | 持久化路径 |
| E4 / 完整 durable-workflow 调度链路 | 未执行 | 随 E4 宿主联合验证 |

## 2. 结果

### 2.1 SDK / Harness 微基准（30 样本，warmup 5）

| 条件 | p50 (ms) | p95 (ms) | Δp50 vs 自组基准 |
|---|---|---|---|
| E1-SDK | 92.69 | 135.96 | — |
| E1-SDK+noop | 95.24 | 151.00 | +2.55ms（+2.8%） |
| E1-SDK+collect | 109.28 | 185.73 | +16.59ms（+17.9%，上界参考） |
| E2-0 | 106.78 | 121.03 | +14.09ms vs E1-SDK（+15.2%） |
| E3-Heap | 47.46 | 74.06 | — |
| E3-NOOP | 47.65 | 88.56 | +0.19ms（噪声内） |
| E3-MEM | 47.52 | 70.00 | +0.06ms（噪声内） |

### 2.2 真实执行路径补充

| 条件 | n | p50 (ms) | 说明 |
|---|---|---|---|
| E1-CLI（原生二进制，含进程冷启动） | 10 | 570.19 | min 532 / p95 646；进程创建与 CLI 初始化 ≈ 480ms，与 E1-SDK 差值即进程边界成本 |
| E3-Heap（对照重跑） | 30 | 46.14 | 第二轮基线 |
| E3-JSONL（生产等价持久化） | 30 | 59.77 | **持久化开销 p50 +13.63ms（+29.6%）**——Durable 持久化成本的直接测量 |

原始样本：fixtures-profiler/out/（benchmark-results.json / real-cli-baseline.json / e3-jsonl-baseline.json）

## 3. 结论

1. **Durable 原生 telemetry：当前测试场景（MemoryStorage / JSONL、短会话、30 样本）未观察到显著开销**——为低开销架构提供依据，正式生产结论待 E4 真实工作负载复测。
2. **持久化是有量可测的成本**：JSONL 持久化 +13.6ms/会话（微基准口径），进入 E1 vs E4 归因报告的 Durable 底座份额。
3. **CLI extension**：no-op +2.55ms；逐事件全量 stringify（+16.59ms）为当前场景参考上界，该模式属 NFR-03 禁止项，真实采集实现（固定上限元数据）P1A 后按正式口径复测。
4. **封装层（E2−E1-SDK）+14.09ms**：进入逐层归因报告；绝对量在真实分钟级任务中占比可忽略。
5. E3 与 E1 绝对值不可直接互比（结构不同）；跨底座归因按执行计划第 2 节边界执行（先定性 E1 vs E4，再逐层归因；E3−E2 只能解释为底座总差异）。

## 4. 口径限制（正式基线前必须补齐）

- E4 条件缺失（宿主待审计）；完整 durable-workflow 调度链路（含 workflow task 状态机）随 E4 联合验证。
- 真实模型 cold/warm 对照按需求文档 8.1 节另行执行。

## 5. P0-R4 冷热分离与双轮重复（补充实验）

数据：fixtures-profiler/out/r4-coldhot-dualround.json（Round A / B 各 30 样本，warmup 3）。

| 条件 | Round A p50 | Round B p50 | 双轮差异 |
|---|---|---|---|
| E1-SDK 冷（新 session） | 80.31ms | 82.78ms | +3.04% |
| E1-SDK 热（同 session） | 47.40ms | ~ | — |
| E3-Heap 冷（新 harness，不含 models 构建） | 3.21ms | 4.42ms | +37.7% |
| E3-Heap 热（同 harness） | 5.47ms | 2.34ms | -57.2% |

结论：

1. **E1-SDK session 创建成本 ≈ 33ms**（冷 80.3 vs 热 47.4），进入封装层归因；双轮噪声 ≈ 3%。
2. **Durable 热路径已进入 Windows 计时噪声区**（3~5ms 量级，双轮差异 37%~57% 为小基数噪声而非回归）——对 E3 给出 1% 级预算结论需要更长 workload、perf_hooks 单调钟与大样本，微基准墙钟口径到此为止。
3. 早期 E3 基线（47ms）与本轮冷路径（3~5ms）的差异主体是 **models 配置构建成本**（createModels + setProvider 每次重建 ≈ 40ms）——宿主一次性构建、会话级复用是天然形态，该成本计入宿主启动而非每会话。

## 6. 遗留与后续

- P0-R4 双轮重复已执行（本节）；冷热分离已纳入口径；更细粒度计时（event loop delay、纳秒级）随 P1A 正式采集实现落地。
- E4 条件、完整 durable-workflow 调度链路、真实模型 cold/warm 对照：随 E4 宿主确认后补齐。
