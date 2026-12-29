# m-stack Agent Profiler：执行计划 v1.1

- 日期：2026-12-29
- 状态：已冻结为执行基准（2026-12-29 第二轮评审通过，允许启动 P0；本轮落实五项补充建议作为勘误，见 0.2 节，后续改动走变更记录不重开方案评审）
- 修订来源：v1 执行计划评审意见（2026-12-29）、v1.1 评审通过意见与五项补充建议（2026-12-29）
- 上游需求基线：docs/2026-12-29-m-stack-agent-profiler-技术需求与集成方案-v1.md（验收矩阵 T01~T22、NFR-01~NFR-15、阶段定义以该文档为准）
- v1 版本保留于 docs/2026-12-29-m-stack-agent-profiler-执行计划-v1.md，作为评审基线留痕

## 0. 第一阶段成功标准（北极星）

本项目第一阶段的成功标准只有一条：**能够用 Profiler 数据解释，为什么同一个 Skill 在原生 Pi Coding Agent 与实际 Durable Web 应用中存在明显的性能差距。**

做不到这一条，所有图表、分类、组件都是失败的；做到这一条，即使 UI 粗糙也是成功的。这是本计划所有范围裁剪的裁决依据：任何任务如果不能直接服务于这条标准或 T01~T22 验收矩阵，推后或砍掉。禁止让 Profiler 演变成大型监控平台建设项目。

第一阶段区分两种通过状态，不得混用：

- **基础设施验收通过**：E1~E3 十二条件测试完成，Profiler 链路、数据与组件可用；
- **第一阶段业务目标验收通过**：E4 实际 Web 集成完成，且性能差距归因报告成立。

E4 缺失或未集成时，只允许宣告前者；独立 DevTools 中的测试结果不等价于实际 Web 应用性能问题已定位。

类比：第一阶段交付的是"能读出圈速差在哪一段的遥测系统"，不是"车队管理平台"。

## 0.1 v1 到 v1.1 变更摘要

| # | 变更 | 原因 |
|---|---|---|
| C1 | 性能对照从 A/C 两组扩展为 E1~E4 四层环境，每层 off / on | v1 把"CLI 侧"锚定到 pi-adapter，与需求文档 A 组"原生 Pi Coding Agent"不等价；无法定位封装层与 Web 宿主各自的开销 |
| C2 | SDK 版本升级改为独立实施批次，与 Profiler 接入完全分离 | 混批无法归因：行为变化来自升级还是 Profiler |
| C3 | Web 侧目标架构定为可嵌入 trace-ui 组件 + DevTools 查看器，Web UI 不强制零依赖 | 独立查看器只是调试工具，最终形态是组件被业务 Web 嵌入 |
| C4 | 运行时耗时埋点（调度、agent init、context build、存储、重试）从 P2 提前到 P1B | 避免 P1 结束后"总耗时 120s 只能解释 50s" |
| C5 | 上下文基础来源归因与基础分类提前到 P1B，精细分析留在 P2 | 与 C4 同理：P1 必须有基本归因能力（需求文档 CTX-03/04 本就是 P1，v1 过度裁剪） |
| C6 | 验收拆分为 Collector Contract Test 与 Runtime Integration Test 两类 | v1 的 P1A 验收依赖尚不存在的适配器，阶段依赖冲突 |
| C7 | 敏感信息过滤移到采集源头与队列入口，Web 层不再承担脱敏职责 | 内容一旦落盘 JSONL，事后脱敏无效 |
| C8 | 新增 P0 任务：审计实际 Web 宿主应用（仓库、授权、查询接口、嵌入能力） | E4 位于 m-stack 之外，当前信息为零 |

## 0.2 勘误与补充记录（2026-12-29 第二轮评审，五项全部落实）

| # | 建议 | 落实位置 |
|---|---|---|
| R1 | 四层环境与 ABTest 映射修正：改用 E1~E4 x off/timing/full-metadata 共 12 种测试条件；明确 E1 原生 CLI 以 pi 原生扩展机制加载 trace 扩展、不经 AgentSessionRunner；E3 与 E2 的耗时差先解释为执行底座总差异，须经 trace 验证细分后才可归因到持久化或调度 | 第 2 节 |
| R2 | 未归因占比按有效归因区间并集计算，根 Span 与纯容器 Span 不参与，禁止累计子任务耗时求覆盖率 | 第 2 节定义、4.4 节 P1B 验收引用 |
| R3 | 区分两种通过状态：Profiler 基础设施验收通过（E1~E3）与第一阶段业务目标验收通过（E4 集成及归因完成）；E4 缺失时不得宣称业务目标达成 | 第 0 节、4.5 节 P1C 验收 |
| R4 | S1 升级后重新验证 hook 覆盖矩阵与扩展加载、工具注册、子 Agent、压缩事件，P0 基于 1.3.0 的结论不自动适用于升级后版本 | 4.2 节 S1 第 4 步 |
| R5 | 编号勘误：P0-5 的 E4 依赖应为 P0-7；P3 性能报告统一为 E1~E4 十二条件；E4 基线不属于 P0 硬门禁但属于 P1C 完整 AB 与北极星验收的前置条件 | 4.1、4.7 节及出口门禁表述 |

## 1. 需求文档假设 vs 仓库现实

| # | 需求文档假设 | 仓库现实（2026-12-29 侦察） | 对计划的影响 |
|---|---|---|---|
| D-1 | 宿主为 Pi Coding Agent 与 Pi Durable Web | CLI 侧 = `@mickorz/pi-adapter`（`pi-coding-agent 1.3.0` + `pi-ai 1.4.0`）；Durable 侧 = `@mickorz/durable-workflow`（`pi-durable 1.8.0` + `pi-schema 1.8.0`）；实际 Web 宿主应用在 m-stack 仓库之外 | 采集映射按锁定版本逐一核实；E4 宿主需专项审计（P0-8） |
| D-2 | 在"现有 Web 会话详情"加 Profiler Tab | m-stack 仓库无前端工程；业务 Web 是外部宿主应用 | P1C 交付可嵌入组件与 DevTools 查看器，最终集成由宿主完成（C3） |
| D-3 | AGENTS.md 要求 pi 系生态全仓 pin 1.8.0 | pi-adapter 停在 1.3.0 / 1.4.0，违反依赖规则 | 升级为独立批次 S1，与 Profiler 接入分离（C2，见 5 节 D-A） |
| D-4 | SSE 复用宿主已有通道 | 仓库无现成 HTTP SSE 服务 | 查询 API 与 SSE 在 trace-node 新建；宿主集成时优先复用宿主通道（P0-8 确认） |
| D-5 | 不盲目拆包 | 仓库惯例本身是一个能力一个小包（零依赖优先） | 第一批实建 trace-core / trace-node 两包；trace-client / trace-ui 先作 web-profiler 包内逻辑模块，接口冻结后再裁拆包（C3） |
| D-6 | JSONL spool 自建 | `@mickorz/storage-jsonl` 有现成实现但约定 copy-as-reference | trace-node 自建 spool，参考其轮转与写盘模式，不依赖，避免与业务持久化共享锁（NFR-06） |

## 2. 四层对照环境定义（C1）

| 环境 | 内容 | 目的 |
|---|---|---|
| E1 | 原生 Pi Coding Agent CLI，SDK 版本与 E2 完全一致，profiler 以 pi 原生扩展机制独立加载，不经 AgentSessionRunner | 原始基准；度量"Pi 本体跑这个 Skill 到底多快" |
| E2 | m-stack pi-adapter + workflow-core（AgentSessionRunner） | 度量封装层开销 = E2 - E1 |
| E3 | m-stack durable-workflow（Durable harness 直跑） | 度量 Durable 底座总差异 = E3 - E2 |
| E4 | 实际 Durable Web 宿主应用（m-stack 之外） | 度量完整业务与 Web 交付开销 = E4 - E3 |

最终测试矩阵为 4 环境 x 3 档共 12 种条件，与需求文档 A/B/C/D 组的对应关系仅作溯源参考（A 约等于 E1-0、D 约等于 E4-1/2），统计口径以本表为准：

| 条件 | Off | Timing | Full metadata |
|---|---|---|---|
| E1 原生 CLI | E1-0 | E1-1 | E1-2 |
| E2 pi-adapter | E2-0 | E2-1 | E2-2 |
| E3 Durable | E3-0 | E3-1 | E3-2 |
| E4 实际 Web | E4-0 | E4-1 | E4-2 |

关键纪律：**E1 与 E2 必须锁同一 SDK 版本**（升级批次 S1 后同步切换），否则"封装层开销"混入 SDK 版本差异，无法归因。诊断链路：先 E1 vs E4 定性确认差距，再逐层 E2 / E3 归因到具体层。

归因解释边界：E3 与 E2 的耗时差只能先解释为两种执行底座的总差异；两侧 SDK 与执行语义可能不同，必须经 P1B 的 trace 区间细分验证后，才允许将其中的具体份额归因到 Durable 持久化、调度或恢复机制，禁止直接把 E3 - E2 当作"持久化开销"对外引用。

有效归因区间并集定义（R2）：同一时间轴上剔除根 Span 与纯容器 Span 后，将有效叶子区间合并去重所得的并集。**未归因占比 = (总墙钟时间 - 有效归因区间并集) / 总墙钟时间**；禁止把并行子任务的耗时直接相加后与墙钟比较（并行场景子任务之和可大于墙钟，导致覆盖率虚高），也禁止用根 Span 或容器 Span 凑覆盖率。

四层环境与 12 条件矩阵是 P0-5 基线、P1C 与 P2 所有 ABTest 的固定坐标系。

## 3. 总路线图

```mermaid
flowchart TD
  P0[P0 技术审计与POC 含宿主审计] --> G0{P0门禁评审与决策会}
  G0 -->|通过| S1[独立批次 S1 SDK版本升级 可选]
  G0 -->|不通过| STOP[停止扩大实现 输出缺口报告]
  S1 --> P1A[P1A 采集底座]
  G0 -->|无需升级| P1A
  P1A --> GA1[P1A验收 Collector契约测试]
  GA1 -->|通过| P1B[P1B 埋点与两侧适配器]
  GA1 -->|不通过| STOP
  P1B --> GA2[P1B验收 Runtime集成测试]
  GA2 -->|通过| P1C[P1C Web最小闭环与宿主集成]
  GA2 -->|不通过| STOP
  P1C --> GA3[P1C验收 T15 T16 四环境AB预算]
  GA3 -->|通过| P2[P2 精细归因与对比]
  GA3 -->|不通过| STOP
  P2 --> P3[P3 生产收口]
  P3 --> DONE[全矩阵通过或列出经批准遗留]
```

并行关系：P0 后半段 P0-6（时间线 POC）与 P0-3 / P0-4 / P0-5 并行；S1 升级批次可在 P1A 开发期间并行执行回归（升级不动 trace 代码，trace-core 对 pi SDK 零依赖）。

## 4. 阶段任务分解

### 4.1 P0 技术审计与 POC

| 任务 | 内容 | 产出物 | 验收 |
|---|---|---|---|
| P0-1 仓库审计 | pi-adapter（1.3.0 扩展 API 实际形态、ctx.getContextUsage / getSystemPrompt 是否存在）、durable-workflow（1.8.0 是否暴露 GenerationHooks / CompactionHooks / ContextView / UsageDoc / TaskGraph / DURABLE_TELEMETRY_SCHEMA）、core 引擎事件流、tests 惯例 | docs/agent-profiler-p0-audit.md 第 1 章，每项注明 已验证存在 / 不存在 / 未确认 | 每条 API 声明有源码文件行号证据 |
| P0-2 thirdparties 审计 | 8 个 submodule（commit 见 thirdparties/README.md）逐一核实 license、peer / 传递依赖、网络行为、是否修改 Prompt、开销。重点：pi-context-inspector 为第三方 fork；agent-prism 为 Alpha 且要求 React 19 | 审计表并入审计文档第 2 章，每仓库一行结论 | 8/8 完成；任何外发网络行为即标禁用 |
| P0-3 CLI 事件覆盖矩阵 | 按需求文档第 6 节逐行验证 pi-coding-agent 1.3.0：agent 生命周期、before_provider_request、message_update / message_end、tool_execution_start/end、context usage、compaction、spawn 入口 | 覆盖矩阵（事件 x E1 可用 / E2 可用 / E3 可用），缺口附最小无侵入替代 | 模型请求 / 工具 / 子 Agent / 压缩四类主事件有可行采集点，否则 BLOCKED |
| P0-4 Durable hook 覆盖矩阵 | 同上，对象 pi-durable 1.8.0；额外验证自动压缩、恢复、provider 事件覆盖 | 并入同一矩阵 | 同上 |
| P0-5 四环境性能基线 | deterministic fake model fixture（固定响应体、工具延迟、错误序列）；E1~E4 各跑 off 条件基线（E4 依赖 P0-7 审计结果，可后置，见出口门禁）；node perf_hooks 采集 CPU / RSS / event loop delay p95 / 完成时间；每条件预热后 >=30 次，记录 p50 / p95 与噪声 | docs/agent-profiler-benchmark.md + 基线数据；fixture 入 tests/fixtures/ | 基线可复现；E1~E4 逐层差值表可解释（哪些层贡献了多少耗时） |
| P0-6 时间线 POC（并行） | react-waterfall-timeline 验证：多 Agent 分组、同轨多区间、公共轴、运行中条、增量、点击选择、千级 Span 性能；结论三选一 直接用 / 薄适配 / 自绘 | POC 报告 + 建议（供 D-D） | 每项能力有 pass / fail 记录 |
| P0-7 实际 Web 宿主审计 | 定位 E4 宿主仓库；审计其授权体系（会话 / 工作区鉴权模型）、会话查询接口形态、前端技术栈与组件嵌入能力、SSE / 轮询通道 | 宿主审计报告并入审计文档第 3 章；列出集成路径与权限复用方案 | 宿主仓库、鉴权模型、嵌入路径三项有明确结论；宿主不可达则 E4 标 BLOCKED 并触发 D-F |
| P0-8 决策会 | 裁决 D-A ~ D-F（第 6 节），冻结 P1 范围与 S1 批次去留 | 裁决记录并入审计文档末章 | D-A 未裁决则 S1 与 P1B 的 CLI 侧不开工 |

P0 出口门禁：P0-3 / P0-4 任一出现四类主事件无采集点，P0 不通过。E4 相关工作（P0-7 审计、E4-0 基线）**不属于 P0 硬门禁**：宿主不可达时 P0 其余任务照常出口并进入 P1A / P1B，但 E4 基线是 P1C 完整 AB 与第一阶段业务目标验收的前置条件（R3、R5）。

### 4.2 S1 独立批次：Pi SDK 版本升级（条件执行，由 D-A 裁决）

严格独立于 Profiler 的变更批次，固定六步顺序，不与任何 trace 代码同批合入：

1. 以现有版本（1.3.0 / 1.4.0）保留 P0-5 基线作为升级前基准；
2. 审计 1.3.0 到 1.8.0 的升级影响（扩展 API 变化、模型请求 / 上下文构建 / 工具调用行为差异）；
3. 独立完成升级与原功能回归（`npm run verify` 全绿 + 现有用例），逐包升级不批量替换版本号；
4. 重跑 P0-5 fixture 建立升级后基线，输出升级前后差值表；**同时重新执行 P0-3 / P0-4 覆盖矩阵核对**（逐项确认事件 API 在升级后版本仍然存在或标注变化）与扩展加载、工具注册、子 Agent 调用、上下文压缩事件的实测验证——P0 基于 1.3.0 / 1.8.0 得出的技术结论不自动适用于升级后版本（R4）；
5. 差值可接受后，Profiler 才开始在该版本上接入；
6. 所有后续 ABTest 以升级后基线为 off 组参照。

若裁决暂不升级：P1B 的 CLI 适配器按 1.3.0 写，升级推迟到 Profiler 验收之后的独立批次，届时适配器按同批次回归修订。

### 4.3 P1A 采集底座（实建 packages/trace-core + packages/trace-node）

| 任务 | 内容 | 关键约束 |
|---|---|---|
| P1A-1 schema v1 | 需求文档第 4 节契约落地为类型与运行时校验（schemaVersion 1） | trace-core 零运行时依赖（不依赖 pi SDK、不依赖 Node fs） |
| P1A-2 ID 与 Clock | eventId / spanId / runId 生成；同进程单调钟测 duration，epochMs 跨进程对齐并标注不确定性 | 需求文档 4.1 全部纪律 |
| P1A-3 TraceSink 契约 | 采集侧唯一接口 + no-op 实现；off / timing / full-metadata 三档；关闭时构造路径接近零成本 | 依赖方向：宿主注入 Sink；core 不依赖 adapter / worker / web |
| P1A-4 采集源头脱敏 | adapter 与埋点层构造事件时即不含正文（默认 metadata-only）；trace-node 队列入口做第二道强制校验：属性限长、键白名单、拒绝敏感键 | 两层防御（C7）；NFR-09 在采集边界生效，Web 层只做展示权限控制，不承担脱敏 |
| P1A-5 有界队列与异步 Worker | 4096 条 / 8 MiB 双上限；满则丢弃并计 droppedEvents；独立 worker 250~500ms 或 256 条批量；outstanding 批次上限 | NFR-02 / 03 / 04 / 05；业务路径不 await IO |
| P1A-6 JSONL spool | trace 专用目录、轮转、保留期 / 空间上限、磁盘满降级、每 producer 分片 | 参考 storage-jsonl 模式不依赖（D-6）；NFR-06 / 13 |
| P1A-7 故障注入测试 | Worker crash、磁盘满、队列满、进程退出（尽力落盘 + partial 标记） | NFR-10 / 12 |

P1A 验收（仅 Collector Contract Test，全部使用合成事件，不作为真实 Runtime 已验证的证据，C6）：

- Span 配对、乱序、重复 eventId 去重、迟到 end、缺失 end 标记 interrupted / unknown；
- 队列满丢弃与计数、字节上限、Worker crash 隔离、磁盘满降级、退出尽力落盘；
- 事件入队微基准达需求文档 8.2 节预算；脱敏两层校验有正向与注入用例。

T01 / T03 / T17 中依赖真实 CLI / Durable 行为的部分全部后移到 P1B / P1C。

### 4.4 P1B 运行时埋点与两侧适配器（改造 pi-adapter 与 durable-workflow）

| 任务 | 内容 | 关键约束 |
|---|---|---|
| P1B-1 模型与工具事件（两侧） | 请求配对开闭（异常路径也关闭）、TTFT / 思考 / 输出边界（不可测标 unknown）、工具名称 / 耗时 / 返回大小 | 按 P0-3 / P0-4 矩阵采集点；不改执行流程 |
| P1B-2 运行时耗时埋点（C4 提前） | 两侧：agent initialize、context build、retry backoff；runtime 侧（E3 / E4）：workflow dispatch、scheduler wait、storage commit、storage restore | 这些埋点位于宿主自身代码路径，不走 pi SDK hook，实现成本低；缺失它们 P1 无法归因，这正是第一阶段成功标准的主体 |
| P1B-3 子 Agent 因果 | spawn Tool Span 到子 Agent Span、父等待独立 span、多层嵌套与同名实例隔离 | 传父 ID 不传名称；AG-02 |
| P1B-4 上下文基础归因（C5 提前） | request 级 total / delta 并关联 Tool Span（CTX-04）；子 Agent 返回导致的父增量基础关联（AG-03 基础版）；压缩前后占用与释放量（CMP-01 / 02 / 03）；基础分类四类：System Prompt、Skill、Tool Schema、消息历史（CTX-03 基础版） | estimate / provider usage / projected 三 scope 分开标记；cache 不重复加总；基础分类允许估算且标注 estimated |
| P1B-5 身份贯通 | 复用 core 既有 runId / stepId / invocationId / attempt；恢复与重试保留根 traceId | 需求文档 4.1 |
| P1B-6 压缩事件（两侧） | 触发原因、开始 / 结束、摘要调用耗时与 Usage、前后占用、不可比标 N/A | CMP 口径：压缩模型 Token 与释放的 Context Token 分列 |

P1B 验收（Runtime Integration Test，真实 CLI 与 Durable 事件，C6）：T01 / T02 / T03 / T04 / T05 / T07 / T10 / T12 通过；T20 业务取消与恢复回归通过；**端到端归因断言：一轮含工具与压缩的会话，按第 2 节定义计算，未归因占比 = (总墙钟时间 - 有效归因区间并集) / 总墙钟时间 < 10%**，根 Span 与纯容器 Span 不参与有效归因（对应北极星标准的最小能力验收）。

### 4.5 P1C Web 最小闭环与宿主集成

目标架构（C3）：trace-ui 是可嵌入组件库（最终被 E4 宿主业务 Web 嵌入）；web-profiler 是独立 DevTools 查看器（开发调试与离线复盘用）；trace-client 是查询 / 快照 / 流客户端逻辑模块。trace-client 与 trace-ui 第一阶段作为 web-profiler 包内逻辑目录存在，接口在 P2 结束时冻结，再裁决是否拆独立包。

| 任务 | 内容 | 关键约束 |
|---|---|---|
| P1C-1 查询 API | runs、snapshot + cursor、events 增量分页、context、SSE 批量流（250~500ms） | 需求文档 5.6；权限校验在 API 层，复用宿主会话授权（按 P0-7 结论） |
| P1C-2 trace-ui 组件起步 | Timeline / Context 趋势与基础分类 / Agents / Compactions 四组件，按可嵌入标准编写（props 输入数据、不绑定具体后端） | 时间线实现按 P0-6 结论；React 技术栈，UI 层允许引入前端依赖，零依赖原则只约束 trace-core / trace-node |
| P1C-3 web-profiler DevTools | 独立最小宿主页面承载上述组件，支持实时会话与本地 JSONL 离线回放 | 交付形态是开发工具，不是监控平台 |
| P1C-4 实时与恢复 | snapshot + cursor 恢复、游标越界重取、慢客户端断开不反压 | NFR-07 / T15 |
| P1C-5 web delivery 埋点 | 宿主投递事件的边界 span（E4 路径） | 与宿主集成同批落地；宿主不可达则记 BLOCKED |
| P1C-6 宿主集成验证 | 在 E4 宿主按 P0-7 路径嵌入 Profiler 入口（或以 DevTools 远连方式对照） | 权限复用宿主授权；正文查看走宿主既有鉴权接口（NFR-09） |

P1C 验收分两态（R3）：

- E1~E3 十二条件全链 AB 达需求文档 8.2 节预算（p50 增幅 <=1% 或短任务绝对差 <=2ms；p95 <=2% 或 <=5ms，取宽者）且 T15 / T16 通过：**Profiler 基础设施验收通过**；
- 追加 E4 宿主集成（P1C-5 / P1C-6）与 E4-1 / E4-2 条件测试、输出 **E1 vs E4 差距逐层归因报告初版**（E2 / E3 / E4 各贡献多少、哪些区间未知）：**第一阶段业务目标验收通过**。

E4 不可达时只可宣告前者，报告与对外结论中必须明示 E4 条件缺失。

### 4.6 P2 精细归因与对比（v1 中已提前项移除后剩余范围）

| 任务 | 内容 | 验收 |
|---|---|---|
| P2-1 上下文精细分析 | 完整分类全集与置信标注（CTX-03 全集）、来源排行榜与双口径（CTX-05）、文件 / 消息级下钻（CTX-06）、快照 diff（CTX-07）、异常规则（CTX-08）、cache 与模型切换边界细化（CTX-09 / 10） | T08 / T09 / T22 |
| P2-2 压缩深度分析 | 恢复 / 重试 / 摘要失败 / 短时重复压缩的 attempt 语义（CMP-04）、压缩后残留来源（CMP-05） | T11 |
| P2-3 inclusive / exclusive 与关键路径 | 子区间并集扣除；因果边不足不给关键路径 | TL-10 |
| P2-4 CLI 与 Durable 对照 | 同 Skill 同条件对照工作负载；未匹配阶段单列 | T21 |
| P2-5 Compare 与接口冻结 | 两次 Run diff 视图；trace-client / trace-ui 接口冻结评审（决定是否拆包） | WEB Compare |

### 4.7 P3 生产收口

跨平台（Windows / Linux 写入、轮转、退出、清理）、崩溃恢复身份延续（NFR-12）、权限与路径白名单（NFR-13）、磁盘满与满载演练、完整 E1~E4 十二条件性能报告、可选 OTel / Chrome Trace 离线导出、配置说明与文档。出口：T01~T22 全矩阵通过或列出经批准遗留；T17 / T19 / T20 为硬性项。

## 5. 验收矩阵到阶段映射（C6 修订版）

| 阶段 | 测试类型 | 覆盖 T 编号 |
|---|---|---|
| P1A | Collector Contract Test（合成事件） | T13 / T14 的合成部分 + 入队微基准 + 脱敏注入 |
| P1B | Runtime Integration Test | T01 T02 T03 T04 T05 T07 T10 T12 T20 + 归因残留 <10% 断言 |
| P1C | Runtime Integration Test + AB | T15 T16 T17（三环境起，E4 可后置）+ 北极星归因报告 |
| P2 | Runtime Integration Test | T06 T08 T09 T11 T21 T22 |
| P3 | 全矩阵复核 | T18 T19 及全部遗留复核 |

T17 的完整四环境执行依赖 S1 裁决后的版本状态；每阶段收尾固定动作：`npm run verify` 全绿 + 阶段 T 矩阵 + 性能抽样 + 文档更新。

## 6. 决策点清单

| ID | 决策 | 时机 | v1.1 裁决建议 |
|---|---|---|---|
| D-A | SDK 升级批次 S1 是否执行、范围（AGENTS.md 列明的 pi 系统一范围含 pi-durable / pi-schema / pi-ai / chord，故 pi-ai 1.4.0 在升级范围内；pi-coding-agent 本身的升级兼容性需独立核实，不随批量替换） | P0-8 | 独立批次执行，长期统一到 1.8.0；不与 Profiler 同批；逐包升级并保留升级前后两份基线；升级后按 S1 第 4 步重验覆盖矩阵（R4） |
| D-B | 拆包确认：实建 trace-core / trace-node；trace-client / trace-ui 作逻辑模块待 P2 接口冻结后再裁 | P0-8 | 同意 |
| D-C | Web 技术栈：React + 可嵌入组件为正式形态，web-profiler 为 DevTools | P0-8 | 采纳评审裁决；UI 层允许前端依赖 |
| D-D | react-waterfall-timeline 直接用 / 薄适配 / 自绘 | P0-6 完成即定 | 先验证，优先薄适配而非重写 |
| D-E | full-metadata 默认值与容量参数冻结（队列 4096 / 8 MiB、flush 500ms、保留 7 天 / 256 MiB 或按实测调整） | P1A 结束 | 实测冻结，初始参数不当作最终指标 |
| D-F | E4 宿主不可达或无法嵌入时的替代路径（DevTools 远连为主，宿主内嵌推后） | P0-7 完成即定 | 新增 |

## 7. 风险与缓解

| 风险 | 等级 | 缓解 |
|---|---|---|
| pi-coding-agent 1.3.0 事件不覆盖四类主事件 | 高 | P0-3 先行；D-A 升级裁决；缺口记最小无侵入替代，禁改 upstream 私有状态 |
| durable-workflow 1.8.0 hook 不含自动压缩 / 恢复 | 高 | P0-4 实测；unknown 一等公民 |
| E4 宿主仓库 / 授权模型未知，P1C 集成受阻 | 高 | P0-7 专项审计前移；D-F 提供 DevTools 远连兜底路径 |
| SDK 升级行为变化污染 Profiler 归因 | 中 | S1 独立批次 + 升级前后双基线（C2） |
| P1B 埋点提前导致范围膨胀、拖延最小闭环 | 中 | P1B-2 只做区间边界 span，不带属性分析；分析类全部留 P2 |
| fork 与 Alpha 仓库质量不可控 | 中 | P0-2 审计；两者均非强依赖 |
| profiler 被误用于业务状态 | 中 | 模块禁止项入评审 checklist；T20 每阶段必跑 |
| AB 噪声掩盖 1% 级差异 | 中 | P0-5 先测噪声；确定性 fixture 优先；真实模型仅观察性对照 |

## 8. 目标模块结构（终态，非一步到位）

```plaintext
m-stack packages
  core                     既有 workflow-core 不动
  pi-adapter               既有 CLI 适配器 追加 profiler 扩展注入
  durable-workflow         既有 Durable 底座 追加 runtime 埋点
  trace-core               实建 schema 身份 时钟 sink 契约 noop
  trace-node               实建 采集脱敏 有界队列 writer spool 查询API SSE
  web-profiler             DevTools查看器 内含逻辑模块 trace-client 与 trace-ui
                           P2接口冻结后 裁决 trace-client trace-ui 是否独立拆包
thirdparties               开源参考实现 仅审计与源码参考
```

依赖方向：pi-adapter / durable-workflow 仅依赖 trace-core（Sink 契约）；trace-node 实现 Sink 并提供存储查询；web-profiler 依赖 trace-node 的查询协议，不反向依赖执行侧。

## 9. 引用说明

- 需求基线与验收矩阵：docs/2026-12-29-m-stack-agent-profiler-技术需求与集成方案-v1.md
- v1 执行计划（本版修订对象）：docs/2026-12-29-m-stack-agent-profiler-执行计划-v1.md
- 仓库依赖规则与三原则：AGENTS.md
- thirdparties 锁定 commit 与审计约定：thirdparties/README.md
- pi 扩展机制（上游 main，实际以锁定版本源码为准）：https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md
- Node 性能度量 API：https://nodejs.org/api/perf_hooks.html
- Pi Durable context 校准已知问题：https://github.com/earendil-works/pi/issues/10583
