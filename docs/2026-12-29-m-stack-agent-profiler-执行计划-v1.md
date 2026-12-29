# m-stack Agent Profiler：执行计划 v1

- 日期：2026-12-29
- 状态：待评审
- 上游需求基线：docs/2026-12-29-m-stack-agent-profiler-技术需求与集成方案-v1.md（验收矩阵 T01~T22、NFR-01~NFR-15、AB 预算、阶段 P0~P3 定义均以该文档为准，本计划不重复定义，只做任务化落地）
- 本计划修订点：需求文档基于公开资料编写、未读取 m-stack 源码；本计划已对仓库做过初步侦察，修正了三处关键偏差（见第 1 节），后续任务以真实包名与锁定版本为准。

## 0. 一句话理解本系统

Agent Profiler 是 Agent 执行的"行车记录仪 + 赛车遥测"组合：行车记录仪（本地 JSONL 落盘）保证事后能回放复盘，遥测（Timeline / Context 曲线）保证比赛中能看到每圈耗时。它与黑匣子（Langfuse 远程平台）不同——黑匣子摔了才查，且数据要寄到别人家；本系统数据永远留在本地，且绝不干涉驾驶（不修改执行流程、不加模型上下文）。理解了这一点，所有 NFR 约束（默认不发网络、有界队列、故障不传播）都是这条设计边界的自然推论。

## 1. 需求文档假设 vs 仓库现实（已侦察核实）

| # | 需求文档假设 | 仓库现实（2026-12-29 侦察） | 对计划的影响 |
|---|---|---|---|
| D-1 | 宿主为 Pi Coding Agent 与 Pi Durable Web，接口以"当前锁定版本"为准 | CLI 侧 = `@mickorz/pi-adapter`（依赖 `pi-coding-agent 1.3.0` + `pi-ai 1.4.0`）；Durable 侧 = `@mickorz/durable-workflow`（依赖 `pi-durable 1.8.0` + `pi-schema 1.8.0`） | 第 6 节采集映射表必须按这两个版本逐一核实，不能按上游 main 核实；两侧 API 版本不同，适配器接口形态可能不同 |
| D-2 | 在"现有 Web 会话详情"增加 Profiler Tab | 仓库内没有任何前端包（grep react/vue/solid 无结果），workflow-client 只是 HTTP 客户端 | P1C 范围从"加 Tab"变为"新建最小 Web 查看器"，技术栈需要专项裁决（见 D-C 决策点） |
| D-3 | AGENTS.md 要求 pi 系生态全仓一致 pin 1.8.0 | `pi-adapter` 停留在 1.3.0 / 1.4.0，违反依赖规则 | P0 必须裁决：升级 pi-adapter 到 1.8.0 再做 profiler 接入，还是先按 1.3.0 接入。这直接决定 CLI 适配器写法，顺序上必须先裁决后动工 |
| D-4 | SSE 优先复用宿主已有 SSE 多路复用 | 仓库无现成 HTTP SSE 服务（core/engine.ts 仅有内部事件流）；pm-service 是 PM2 生命周期工具，非 API 服务 | P1C 的查询 API 与 SSE 通道需要新建 HTTP 服务面，承载位置列为决策点 |
| D-5 | 建议模块 trace-core / trace-node / trace-web，"先在已有 workspace 内实现，不盲目拆包" | 仓库惯例本身就是"一个能力一个小包"（channel、file-watch、storage-jsonl 等均为独立小包，零依赖优先） | 新建 `packages/trace-core`、`packages/trace-node` 符合仓库惯例，不属于盲目拆包；web 查看器是否独立包随 D-C 裁决 |
| D-6 | JSONL spool 自建 | `@mickorz/storage-jsonl` 已有 JSONL journal / events sink 实现，但其 description 明确"copy-as-reference，实现 contract 而非依赖" | trace-node 自建 spool（绑定 trace 自身 contract），实现时参考 storage-jsonl 的轮转与写盘模式，不直接依赖它，避免 trace 与业务持久化共享锁（符合 NFR-06） |

## 2. 总路线图

```mermaid
flowchart TD
  P0[P0 技术审计与POC] --> G0{P0门禁评审}
  G0 -->|通过| P1A[P1A 采集底座]
  G0 -->|不通过| STOP[停止扩大实现 输出缺口报告]
  P1A --> GA1[P1A验收 T01 T03 T13 T14 T17]
  GA1 -->|通过| P1B[P1B 两侧适配器]
  GA1 -->|不通过| STOP
  P1B --> GA2[P1B验收 T02 T04 T05 T07 T10 T12]
  GA2 -->|通过| P1C[P1C Web最小闭环]
  GA2 -->|不通过| STOP
  P1C --> GA3[P1C验收 T15 T16 性能预算]
  GA3 -->|通过| P2[P2 归因与对比]
  GA3 -->|不通过| STOP
  P2 --> P3[P3 生产收口]
  P3 --> DONE[全矩阵通过或列出经批准遗留]
```

并行关系：P0 的后半段允许两条并行线（见 3.1 节 P0-6 与 P0-7）；P1A 与 P1B 的接口设计可重叠，但 P1B 的编码必须在 P1A 的 TraceSink 契约冻结后开始。

## 3. 阶段任务分解

### 3.1 P0 技术审计与 POC（出口：兼容性矩阵 + POC 报告 + 基线，全部落盘 dev-docs 约定路径或 docs/）

每个任务完成后立即把证据写入审计文档，不允许"先做完再补文档"。

| 任务 | 内容 | 产出物 | 验收 |
|---|---|---|---|
| P0-1 仓库审计 | 盘点 pi-adapter（1.3.0 扩展 API 实际形态：extension types、事件、ctx.getContextUsage / getSystemPrompt 是否存在）、durable-workflow（1.8.0 是否暴露 GenerationHooks / CompactionHooks / ContextView / UsageDoc / TaskGraph / DURABLE_TELEMETRY_SCHEMA）、core 引擎事件流、tests 惯例（node --test + tests/*.test.mjs） | docs/agent-profiler-p0-audit.md 第 1 章：包与接口清单，逐条注明"已验证存在 / 不存在 / 未确认" | 文档中每一项 API 声明都有源码文件行号证据 |
| P0-2 thirdparties 审计 | 对 thirdparties/ 下 8 个 submodule（commit 见 thirdparties/README.md）逐一核实：license、peer dependency、传递依赖、网络行为（是否外发）、是否修改 Prompt、主线程开销。重点：pi-context-inspector 是第三方 fork（原仓库已消亡）；agent-prism 为 Alpha 且要求 React 19 | 审计表并入 docs/agent-profiler-p0-audit.md 第 2 章，每仓库一行结论：可用作参考 / 需隔离安装 / 禁用 | 8/8 完成；发现任何外发网络行为即标禁用 |
| P0-3 CLI 事件覆盖矩阵 | 按需求文档第 6 节表格逐行验证 pi-coding-agent 1.3.0 能否提供：agent 生命周期、before_provider_request、message_update / message_end、tool_execution_start/end、context usage、compaction 事件、spawn 入口 | 覆盖矩阵：事件 x (CLI 1.3.0 / Durable 1.8.0) 三态标注，缺口列附"最小无侵入替代方案" | 模型请求 / 工具 / 子 Agent / 压缩四类主事件至少有可行采集点，否则记 BLOCKED 并触发决策 D-A |
| P0-4 Durable hook 覆盖矩阵 | 同上，对象为 pi-durable 1.8.0；额外验证自动压缩、恢复、provider 事件是否全覆盖（文档风险表明确此为待实测项） | 并入同一矩阵 | 与 P0-3 同标准 |
| P0-5 性能基线 | 编写 deterministic fake model fixture（固定响应体、工具延迟、错误序列，走真实调用图）；跑 A 组（CLI off）与 C 组（Durable off）基线；用 node perf_hooks 采集 CPU / RSS / event loop delay p95 / 完成时间，每条件预热后 >=30 次，记录 p50 / p95 与噪声 | docs/agent-profiler-benchmark.md 骨架 + 基线数据；fixture 进入 tests/fixtures/ | 基线可复现（两次运行 p50 差异在记录的噪声范围内） |
| P0-6 时间线 POC（可与 P0-3~5 并行） | 用样本数据验证 react-waterfall-timeline（OSS-05）：多 Agent 分组、同轨多区间、公共时间轴、运行中条、增量追加、点击选择事件、千级 Span 性能。结论三选一：直接用 / 薄适配器 / 自绘 | POC 报告 + 决策建议（供 D-C 裁决）；若结论为自绘，附自绘最小方案草图 | 每项能力有 pass / fail 记录，不允许"看起来可以" |
| P0-7 决策会 | 基于 P0-1~P0-6 产出做第 5 节决策点 D-A ~ D-D 的裁决，冻结 P1 范围 | 裁决记录并入审计文档末章 | D-A 未裁决则 P1B 不开工 |

P0 出口门禁：P0-3 与 P0-4 任一出现"四类主事件无采集点"，P0 不通过，按需求文档第 10 节规则停止扩大实现。

### 3.2 P1A 采集底座（新包 packages/trace-core + packages/trace-node）

| 任务 | 内容 | 关键约束 |
|---|---|---|
| P1A-1 schema v1 | 落地需求文档第 4 节 TypeScript 契约为 packages/trace-core 类型与运行时校验（schemaVersion 1）；SpanKind / Status / TraceIdentity / TraceEvent / ContextSnapshot 全集 | trace-core 零运行时依赖（不依赖 pi SDK、不依赖 Node fs，符合需求文档模块禁止项） |
| P1A-2 ID 与 Clock | eventId / spanId / runId 生成；同进程单调时钟测 duration、epochMs 用于跨进程对齐；时钟不确定性标注 | 需求文档 4.1 全部纪律；写纯函数单元测试 |
| P1A-3 TraceSink 契约 | 采集侧唯一接口 + no-op 实现；off / timing / full-metadata 三档开关；开关关闭时构造路径接近零成本 | 依赖方向：宿主注入 Sink，core 不依赖 adapter / worker / web |
| P1A-4 有界队列与异步 Worker | 4096 条 / 8 MiB 双上限；队列满丢弃并计 droppedEvents；独立 worker 250~500ms 或 256 条批量 flush；outstanding 批次上限 | NFR-02/03/04/05 逐条对照；业务路径不 await IO |
| P1A-5 JSONL spool | trace 专用目录、文件轮转、保留期 / 空间上限、磁盘满降级、每 producer 分片防并发追加 | 参考 storage-jsonl 实现模式但不依赖它（D-6）；NFR-06/13 |
| P1A-6 故障注入测试 | Worker crash、磁盘满、队列满、进程退出（尽力落盘 + partial 标记） | 映射 T13 / T14 |

P1A 验收：T01 / T03 / T13 / T14 / T17（timing 档基础断言）通过；事件入队微基准达文档第 8.2 节预算。

### 3.3 P1B 两侧适配器（改造 packages/pi-adapter + packages/durable-workflow）

| 任务 | 内容 | 关键约束 |
|---|---|---|
| P1B-1 CLI 适配器 | 按 P0-3 矩阵接入：模型请求（配对开闭，异常路径也关闭）、TTFT / 思考 / 输出边界（不可测标 unknown）、工具（名称 / 耗时 / 返回大小，不采集正文）、子 Agent 因果（spawn Tool Span 到子 Agent Span，父等待独立 span）、关键 Context 快照、压缩生命周期 | 传父 ID 而非名称匹配；不改执行流程 |
| P1B-2 Durable 埋点 | 按 P0-4 矩阵接 durable-workflow：优先公开 hook；缺口语化记录为不可观测 | 不修改 Durable 持久化 / 重试 / 取消 / 恢复语义（T20 回归必须绿） |
| P1B-3 上下文采集（timing 档最小集） | 请求前 estimate / 请求后 provider usage / post-response projected 三种 scope 分开标记；Provider usage 归一化（cache 不重复加总）；模型切换边界 | 需求文档 4.2 口径全部规则；先做 request 级 total / delta（CTX-04），分类 breakdown 留给 P2 |
| P1B-4 身份贯通 | 复用 core 既有 runId / stepId / invocationId / attempt；恢复与重试保留根 traceId | 需求文档 4.1；同名子 Agent 并行不串 trace（AG-02） |

P1B 验收：T02 / T04 / T05 / T07 / T10 / T12 通过；T20 业务取消与恢复回归通过。

### 3.4 P1C Web 最小闭环

前置：D-C（Web 技术栈与承载）已在 P0-7 裁决。

| 任务 | 内容 | 关键约束 |
|---|---|---|
| P1C-1 查询 API | runs 列表、snapshot + cursor、events 增量分页、context 快照、SSE 批量流（250~500ms 刷新）；权限复用会话授权，拒绝跨会话 ID | 需求文档 5.6 路径表；断线重连补齐去重；无订阅者零计算（NFR-07） |
| P1C-2 Profiler 页面 | Overview / Timeline / Context / Agents / Compactions 五视图；点选 Span 联动 Context 点与 Agent 行；运行中会话与历史会话都可用 | 时间线实现按 P0-6 结论；数据缺失显示不可观测原因，不显示假零值 |
| P1C-3 实时与恢复 | snapshot + cursor 恢复；游标越界自动重取快照；慢客户端断开不反压 Agent | NFR-07 / T15 |
| P1C-4 敏感数据闸门 | 默认 metadata-only；正文查看仅经宿主既有鉴权接口按需读取 | NFR-09 / T16 |

P1C 验收：T15 / T16 通过；C 组 vs D 组（profiler 开）性能预算达文档 8.2 节（p50 增幅 <=1% 或短任务绝对差 <=2ms；p95 <=2% 或 <=5ms，取宽者）。

### 3.5 P2 归因与对比

| 任务 | 内容 | 验收 |
|---|---|---|
| P2-1 补全边界 span | 调度等待、agent init、context build、storage commit / restore、retry backoff、web delivery | T06 |
| P2-2 上下文分类与来源归因 | breakdown 分类（CTX-03 全集）；增长来源排行榜（CTX-05）；下钻（CTX-06）；快照 diff（CTX-07）；异常规则（CTX-08）；unknown / 未归因一等公民 | T08 / T09 / T22 |
| P2-3 压缩分析补全 | 恢复 / 重试 / 摘要失败 / 短时重复压缩的 attempt 语义区分（CMP-04）；压缩后残留来源（CMP-05） | T10 / T11 |
| P2-4 inclusive / exclusive 与关键路径 | 子区间并集扣除；因果边不足不给关键路径 | TL-10 |
| P2-5 CLI / Durable 对照 | 同 Skill 同条件对照工作负载；未匹配阶段单列 | T21 |
| P2-6 Compare 视图 | 两次 Run 的阶段与上下文 diff | 需求文档 WEB Compare |

### 3.6 P3 生产收口

跨平台（Windows / Linux 写入、轮转、退出、清理）、崩溃恢复身份延续（NFR-12）、权限与路径白名单（NFR-13）、磁盘满演练、满载与慢消费者演练、完整性能报告（A / B / C / D 四组）、可选 OTel / Chrome Trace 离线导出、用户配置说明与文档。出口：T01~T22 全矩阵通过，或列出经批准的遗留项；性能闸门未过不得投产（T17 / T19 / T20 为硬性项）。

## 4. 验收矩阵到阶段映射

| 阶段 | 硬性验收项 | 覆盖的 T 编号 |
|---|---|---|
| P1A | 有界队列、故障不传播、crash 恢复、AB 基础 | T01 T03 T13 T14 T17 |
| P1B | 事件配对、多 Agent 因果、压缩、Token 口径 | T02 T04 T05 T07 T10 T12 T20 |
| P1C | SSE、权限、实时闭环、性能预算复测 | T15 T16 T17 |
| P2 | 等待与归因、Skill、父子回传、对照 | T06 T08 T09 T11 T21 T22 |
| P3 | 长会话、跨平台、容量、业务回归 | T18 T19 T20 及全矩阵复核 |

未列入的 T 编号（如 T17 的 full-metadata 档、T19 双平台）在所属阶段内按需求文档原文执行；环境无法执行的项目标 BLOCKED，不标 PASS。

## 5. 决策点清单（P0-7 决策会输入）

| ID | 决策 | 时机 | 依赖证据 |
|---|---|---|---|
| D-A | pi-adapter 是否先升级 pi-coding-agent 1.3.0 到 1.8.0（对齐 AGENTS.md pin 规则）再接 profiler | P0 结束前 | P0-1 / P0-3：两版本扩展 API 差异；升级影响面（pi-adapter 是已发布 0.1.1 的包） |
| D-B | trace 拆包确认：packages/trace-core + packages/trace-node 独立包、trace 采集以扩展形式注入 pi-adapter 与 durable-workflow | P0-7 | D-5 仓库惯例；需求文档"不盲目拆包"边界 |
| D-C | Web 查看器技术栈与承载：独立 packages/web-profiler 小包（建议起步：node http + 极简前端，对齐仓库零依赖惯例）还是引入 React 体系 | P0-7，受 P0-6 结论影响 | D-2 无现有前端；P0-6 时间线 POC 结论 |
| D-D | react-waterfall-timeline 直接用 / 薄适配 / 自绘 三选一 | P0-6 完成即定 | POC 报告 |
| D-E | full-metadata 档与 context breakdown 默认值、容量参数冻结（队列 4096 / 8 MiB、flush 500ms、保留 7 天 / 256 MiB 或按实测调整） | P1A 结束前 | P0-5 基线 + P1A 实测 |

## 6. 风险与缓解

| 风险 | 等级 | 缓解 |
|---|---|---|
| pi-coding-agent 1.3.0 扩展事件不覆盖四类主事件 | 高 | P0-3 先行；D-A 裁决升级；缺口按需求文档"记录缺口 + 最小无侵入替代"，禁止改 upstream 私有状态 |
| durable-workflow 1.8.0 hook 不含自动压缩 / 恢复事件 | 高 | P0-4 实测；允许显示不可观测（unknown 一等公民） |
| 无现有前端，P1C 比文档预估工作量大 | 中 | D-C 尽量选最小技术栈；先 CLI + 离线 JSONL 查看器兜底（读取本地 trace 文件即可用），再接实时 |
| fork 与 Alpha 仓库（pi-context-inspector、agent-prism）质量不可控 | 中 | P0-2 审计；两者均非强依赖，标记"参考源码"而非集成对象 |
| profiler 被误用于业务逻辑（trace 成为准状态） | 中 | 模块禁止项写入代码评审 checklist；T20 回归每阶段必跑 |
| AB 测试噪声掩盖 1% 级差异 | 中 | P0-5 先测噪声并记录；确定性 fixture 优先；真实模型只做观察性对照 |

## 7. 建议执行顺序与规模参考

顺序即依赖序：P0-1 / P0-2 并行起步 → P0-3 / P0-4 → P0-5 → P0-6（可与前三者并行）→ P0-7 决策会 → P1A → P1B → P1C → P2 → P3。

规模粗估（单人相对量级，仅供排期参考，不是承诺）：P0 约占 P1 前全部工作的三分之一；P1A 与 P1B 量级相当；P1C 受 D-C 技术栈选择影响波动最大；P2 约为 P1A + P1B 之和的一半；P3 最小但不可裁剪。

每阶段收尾动作固定：跑全量 `npm run verify`（node --test 惯例）+ 该阶段 T 编号矩阵 + 性能抽样 + 更新审计 / 基准文档 + 更新 thirdparties/README.md 锁定 commit（若升级过 submodule）。

## 8. 引用说明

- 需求基线与验收矩阵：docs/2026-12-29-m-stack-agent-profiler-技术需求与集成方案-v1.md（第 4 节数据契约、第 8 节 AB 规范、第 9 节 T01~T22、第 10 节阶段定义）
- 仓库依赖规则与迁移流程：AGENTS.md（pi 系生态 pin 1.8.0、包依赖声明规则、三原则）
- thirdparties 各仓库锁定 commit 与审计约定：thirdparties/README.md
- pi 扩展机制（上游 main，实际以锁定版本 1.3.0 源码为准）：https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md
- Node 性能度量 API（P0-5 基线采集用）：https://nodejs.org/api/perf_hooks.html
- Pi Durable context 校准已知问题（Token 口径设计输入）：https://github.com/earendil-works/pi/issues/10583
