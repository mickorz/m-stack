# m-stack Agent Profiler：技术需求与集成方案 v1.0

- 日期：2026-12-29
- 状态：待评审 / 可用于启动 P0 开发
- 目标系统：m-stack（Pi Coding Agent / Pi Durable / Workflow Runtime / Web）
- 交付类型：需求基线、架构设计、插件选型、实施计划、验收规范
- 说明：本文基于已讨论的需求及上游公开资料制定，尚未读取 m-stack 当前源码与锁定依赖版本。模块名称、路径和 API 绑定属于建议，P0 必须在仓库中核实；不得将本文中的示例字段直接当作上游 API。

## 1. 背景与目标

当前 Pi Durable Web 执行相同 Skill 相比 Pi Coding Agent CLI 明显更慢，且执行过程中频繁触发上下文压缩。曾接入 Langfuse，持续上传数据伴随明显卡顿。因此需要一个本地优先、低开销、可嵌入现有 Web 的会话级性能分析器，回答：

1. 一次会话究竟在哪个阶段耗时：初始化、模型请求、可观测思考、工具、子 Agent、调度、存储、重试或消息交付？
2. 多个子 Agent 是否真正并行，父 Agent 又在等什么？
3. 上下文如何增长？哪次请求、工具结果、Skill、消息或子 Agent 返回引起膨胀？
4. 为什么触发压缩，压缩花了多久、减少多少上下文，有无重复压缩或失败？
5. 启用 Profiler 是否引入可测量的额外延迟？

**产品定位：Agent Profiler，而非全量日志平台。** 第一版以准确定位异常和支持 CLI / Durable 对照为目标。

### 1.1 不做的事情

- 不建设 Langfuse、Jaeger、OTel Collector 等独立监控平台，不强制公网访问。
- 不默认采集 Prompt 全文、模型思考全文、工具参数/返回正文、凭证或敏感路径。
- 不调用模型来生成监控数据；不新增模型上下文或工具定义。
- 不改动 Durable 原有持久化、权限、重试、取消、恢复语义。
- 不自动压缩或裁剪业务上下文；诊断和策略修改分开。
- 不要求零耗时（任何采集度量均有成本）；以可复现测试约束开销。

## 2. 开源项目选型

| ID | 项目及地址 | 已确认作用 | m-stack 使用方式 | 限制 / 验证点 |
|---|---|---|---|---|
| OSS-01 | [pi-session-tracer](https://github.com/aaroncarry/pi-session-tracer) | Pi Coding Agent 会话实时追踪、模型与工具耗时、TTFT；历史回放 | 参考事件采集与 timing 逻辑，拆出 CLI Adapter | TUI 扩展，非 Web；回放时间可能为估算；版本兼容待验证 |
| OSS-02 | [pi-context-view](https://github.com/dimk90/pi-context-view) | 上下文占用分类、系统提示、工具和扩展注入检查 | 参考分类与估算逻辑；CLI 快速对照 | 不直接解决历史增长曲线；MIT；不向模型新增消息 |
| OSS-03 | [pi-token-burden](https://github.com/Whamp/pi-token-burden) | System Prompt 内的基础指令、AGENTS.md、CLAUDE.md、Skill 等拆解 | 参考 prompt 来源归因；CLI 对照 | 依赖版本、许可证和分类准确度需核实 |
| OSS-04 | [pi-context-inspector](https://pi.dev/packages/pi-context-inspector) | 上下文统计、System、Tools、Messages、Full 检查 | 参考详细检查交互，非强依赖 | 原始仓库状态待确认；派生包须审计，默认不保存完整正文 |
| OSS-05 | [react-waterfall-timeline](https://github.com/moonrailgun/react-waterfall-timeline) | 时间区间瀑布图、分组、时间标记、点击交互 | 优先 Web POC：Agent 分组、Span 行、公共时间轴 | 不假定支持同轨多区间、嵌套、缩放、虚拟化和高频增量；必要时编写薄适配器或自行渲染 |
| OSS-06 | [AgentPrism](https://github.com/evilmartians/agent-prism) | Agent Trace 树、Span 详情、OTLP 适配 | 可选详情面板和数据格式参考 | Alpha，文档要求 React 19+ / Tailwind CSS 3；MIT；不为它强制升级宿主 |
| OSS-07 | [pi-otel](https://github.com/NikiforovAll/pi-otel) | Pi Coding Agent 的 OTel Span 采集 | 参考事件关联、标准属性和可选导出 | 不启用远程 OTLP；不直接依赖其 exporter |
| OSS-08 | [Cloudflare Agents Pi Tracing](https://github.com/cloudflare/agents/blob/main/docs/agents/observability.md#pi-tracing) | Pi Durable Harness telemetry、子 Agent、恢复关联 | 参考 Durable Adapter 及身份传播 | 实验性；Cloudflare 运行环境不作为 Node 宿主依赖 |
| OSS-09 | [Perfetto](https://github.com/google/perfetto) | 多轨道专业时间线及 Chrome Trace 格式 | 交互参考、可选离线导出 | 不直接集成完整平台 |
| OSS-10 | [OTLP Trace Renderer](https://github.com/SCX-snow/otlp-trace-renderer-react) | React 18+ Jaeger 风格时间线 | OSS-05 不适配时评估的备用 UI | P0 核实成熟度、许可证及可复用性 |

**裁决建议：采集层参考 OSS-01/02/03/08，时间线先验证 OSS-05，详情可选 OSS-06；其余用于对照与参考。**
不要安装全部插件作为生产依赖。所有第三方项目先核实实际 commit、license、peer dependency、传递依赖、网络行为、主线程开销及是否会修改 Prompt。复用源码时保留许可证和版权声明。CLI 对照安装应在隔离测试环境中进行，例如：

```bash
pi install git:github.com/aaroncarry/pi-session-tracer
pi install npm:pi-context-view
pi install npm:pi-token-burden
```

上述是研究用安装命令，不是生产部署步骤。

## 3. 总体架构及模块边界

```mermaid
flowchart TD
  CLI[Pi Coding Agent] --> CA[CLI Adapter]
  DUR[Pi Durable Harness] --> DA[Durable Adapter]
  WF[Workflow Engine / Scheduler / Storage] --> WA[Host Adapter]
  CA --> C[Trace Collector]
  DA --> C
  WA --> C
  C --> B[Bounded non-blocking buffer]
  B --> W[Independent writer worker]
  W --> S[Local trace store]
  S --> Q[Query API / batched SSE]
  Q --> UI[Session Profiler Web]
  UI --> TL[Execution Timeline]
  UI --> CP[Context Profiler]
  UI --> SA[SubAgent Monitor]
  UI --> CM[Compaction Monitor]
```

建议新增逻辑模块（最终是否独立 npm 包以 P0 仓库审计决定，先在已有 workspace 内实现，不盲目拆包）：

| 模块 | 职责 | 禁止 |
|---|---|---|
| trace-core | schema、ID、Clock、轻量 collector 接口、no-op 实现 | 引入 Pi SDK、Node 文件系统或 UI |
| trace-pi / pi-adapter 扩展 | CLI 与 Durable 对应版本的事件适配、上下文快照 | 修改执行流程来满足监控 |
| trace-node | 有界队列、异步 Worker、存储、查询、脱敏策略 | 将 trace 写入纳入业务提交事务 |
| trace-web | 时间线、上下文图、详情、查询与增量更新 | 直接读取后端文件或依赖执行进程内对象 |
| workflow-runtime 埋点 | 调度、Attempt、子 Agent、等待、重试、存储边界 | 使用 trace 作为业务状态权威 |

依赖方向：宿主注入 TraceSink；core 不依赖 adapter/worker/web。开关关闭时注入 no-op，调用方在构造大属性前判定是否启用。

## 4. 数据模型（v1 建议契约）

以下 TypeScript 为 m-stack 内部协议示意，非 Pi SDK 的实际签名。单位明确：epochMs 用于跨进程展示，durationMs 用于耗时；ID 不允许用显示名称回退。

```ts
type SpanKind =
  | 'session.run' | 'workflow.step' | 'attempt'
  | 'agent.run' | 'agent.initialize' | 'skill.load'
  | 'context.build' | 'llm.request' | 'llm.thinking'
  | 'llm.output' | 'tool.execute' | 'agent.wait'
  | 'scheduler.wait' | 'storage.commit' | 'storage.restore'
  | 'compaction' | 'retry.backoff' | 'web.delivery';

type Status = 'running' | 'ok' | 'error' | 'canceled'
  | 'interrupted' | 'unknown';

interface TraceIdentity {
  sessionId: string;       // 用户会话
  traceId: string;         // 一次根 run 的追踪 ID
  runId: string;
  agentId: string;         // 稳定 Agent 逻辑 ID
  invocationId: string;     // 具体调用实例
  attempt: number;
  stepId?: string;
  parentAgentId?: string;
  conversationId?: string;  // Durable conversation mapping
  runtime: 'pi-cli' | 'pi-durable';
  processInstanceId: string;
}

interface TraceEvent extends TraceIdentity {
  schemaVersion: 1;
  eventId: string;
  sequence: number;        // producer 内单调递增
  spanId: string;
  parentSpanId?: string;
  type: 'start' | 'end' | 'point';
  kind: SpanKind;
  epochMs: number;
  durationMs?: number;     // 同进程单调时钟测量
  status?: Status;
  attrs?: Record<string, string | number | boolean>;
}

interface ContextSnapshot extends TraceIdentity {
  schemaVersion: 1;
  eventId: string;
  epochMs: number;
  requestId?: string;
  relatedSpanId?: string;
  trigger: 'initial' | 'before_model' | 'after_model'
    | 'after_tool' | 'after_subagent' | 'before_compaction'
    | 'after_compaction' | 'model_changed';
  provider: string;
  model: string;
  contextWindowTokens?: number;
  usedTokens?: number;
  reservedTokens?: number;
  source: 'provider_usage' | 'runtime_estimate' | 'unknown';
  scope: 'projected_context' | 'sent_input' | 'post_response_context';
  breakdown?: Array<{
    category: string;
    sourceId?: string;
    tokens?: number;
    bytes?: number;
    accuracy: 'reported' | 'estimated' | 'unknown';
  }>;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}
```

### 4.1 身份与时间纪律

- 复用既有 runId / stepId / invocationId / attempt 及子 Agent 实例隔离语义。不能使用 label 识别调用实例。
- 同一 session 支持多个根 run；同一次重试和恢复保留根 traceId，不复用 attempt spanId；每次实际模型请求另设 requestId。
- 父子 Agent 因果关系：spawn Tool Span → 子 Agent Span；并行 Agent 共享根时间轴，父等待独立 span 表示。
- 同进程用单调时钟计算 duration；跨进程仅用 epoch 时间排序/对齐并显示时钟不确定性；跨重启恢复的区间拆分，避免假精确。
- 去重使用 eventId，处理重复、乱序、丢失和迟到的 start/end。缺少结束的 Span 标记 interrupted/unknown，不伪造成功。
- UI 允许显示运行中 Span，但 elapsed 只是在当前时刻的持续时间，不当作最终耗时。

### 4.2 Token 统计口径

- context usage：当前模型会话占用估计，不等于全会话累计消耗。
- sent input：实际一次请求输入；Provider usage 规范差异由 adapter 归一化，避免 cached tokens 重复加总。
- cumulative usage：跨请求累计输入/输出/缓存统计，可按会话、Agent、模型、Attempt 聚合。
- contextWindow 和压缩阈值读取当前模型及 runtime 有效配置，不写死 128K 或固定百分比；未知则展示 N/A。
- 请求前 estimate、请求后 provider usage、post-response projected context 分开标记。不要用上一轮 provider 实测冒充下一轮准确输入。
- 分类通常是估算（尤其中文、图片、多模态、tool schema），保留 unknown/unattributed 与校准差额，不强行伪造精确值。
- cache hit 需以 Provider 定义计算；缺失则 N/A。压缩前后须同模型、同 scope 才计算可比差值，模型切换标记边界。
- 并行 Agent 上下文不能简单相加后除以单一模型窗口。

## 5. 功能需求（可直接作为验收与任务拆分依据）

优先级：P0 必须完成技术验证；P1 MVP；P2 完整诊断；P3 可选增强。

### 5.1 会话执行时间线（TL）

| ID | 优先级 | 需求 |
|---|---|---|
| TL-01 | P1 | 在现有会话详情增加 Profiler Tab；支持当前正在运行会话和已结束会话，按根 run 筛选 |
| TL-02 | P1 | 主 Agent、每个子 Agent 独立分组，所有轨道共享时间轴；展开同一 Agent 内的模型、工具、等待、持久化等区间 |
| TL-03 | P1 | 模型请求显示序号、provider/model、开始/结束、总耗时、状态、TTFT（可测时） |
| TL-04 | P1 | 可观测的 thinking/output 区间按 Provider 事件记录；无法测量则显示未知，不以 TTFT 代替内部思考时间 |
| TL-05 | P1 | 工具 read/bash/MCP/Skill 等显示名称、耗时、返回大小、状态；敏感参数和正文默认不采集 |
| TL-06 | P1 | 子 Agent 创建、入队、开始、结束、父等待、并行区间均能关联；支持多层嵌套与同名实例 |
| TL-07 | P1 | 点选 Span 显示关联 ID、时间、状态、Token、错误分类，并跳转对应 Context Snapshot |
| TL-08 | P1 | 支持实时增量、运行中条、暂停自动跟随；刷新或断线重连后通过快照+cursor 恢复 |
| TL-09 | P2 | 搜索、折叠、类型过滤、缩放、横向滚动、时间范围和慢 Span 排序 |
| TL-10 | P2 | 展示 inclusive/exclusive（子区间并集扣除）及 wall time；并行时间不直接相加；关键路径仅在因果边充足时给出 |
| TL-11 | P2 | 对 CLI 与 Durable 同类运行进行阶段对照，未匹配阶段单列，不将模型生成差异归为调度 |
| TL-12 | P2 | 记录调度、agent init、context build、storage commit/restore、retry/backoff、Web event delivery 的边界 |

界面示意（时间横向、Agent 纵向）：

```text
Session / Run             0s         10s         20s         30s
Main Agent                |====================================|
  LLM #1                  |========|
  Thinking                  |----|
  Spawn                            |--|
  Wait children                       |--------------|
  LLM #2                                             |========|
Research Agent                        |========|
  LLM / Tool                          |---|--|-|
Design Agent                           |=============|
  LLM / Tool                           |-----|-------|
Context / Compaction         ▲ +8K        ▲ +48K     ▼ -60K
```

### 5.2 上下文分析（CTX）

| ID | 优先级 | 需求 |
|---|---|---|
| CTX-01 | P1 | 每个 Agent 展示当前占用、上限、剩余、占比、峰值、阈值；支持模型切换 |
| CTX-02 | P1 | 按真实时间或模型轮次绘制增长曲线；initial、request、tool、subagent、compaction 关键点留快照 |
| CTX-03 | P1 | 分类：基础 System Prompt、项目上下文、Skill、Tool Schema、用户/助手历史、工具结果、子 Agent 结果、压缩摘要、扩展注入、unknown；避免重叠归类 |
| CTX-04 | P1 | 记录请求级 total / delta 及相关 Tool Span；对于无法确定的增长标记未归因 |
| CTX-05 | P2 | 每次增长来源排行榜，支持单次增量和累计留存两种口径；显示来源名称/关联 ID、大小、置信类型 |
| CTX-06 | P2 | 下钻到 Skill、上下文文件、工具结果、Tool Schema、消息 ID；正文只通过宿主已授权的现有会话读取接口按需读取 |
| CTX-07 | P2 | 支持上下文快照 diff（增加、移除、替换、未归因）；禁止通过消息文本相似度假装确定来源 |
| CTX-08 | P2 | 可配置异常规则：例如单次增长 ≥8K 或模型窗口的 10%，占用 ≥80%，连续增长；示例阈值可调整，非业务压缩阈值 |
| CTX-09 | P1 | 区分准确/估算/未知、Provider Usage 与估算版本；报告累计 Token 与 Cache 指标独立展示 |
| CTX-10 | P2 | 对同一 Skill 的 CLI 与 Durable 进行上下文构成、缓存比例、请求次数和压缩次数对比 |

归因优先使用稳定消息/来源 ID 与执行果因链。若工具结果又封装在子 Agent 返回中，只按其进入父上下文的实际表示计一次。上下文替换/压缩不能仅用累计大小推算当前占用。

### 5.3 压缩分析（CMP）

| ID | 优先级 | 需求 |
|---|---|---|
| CMP-01 | P1 | 记录压缩触发时间、原因（runtime 可提供时：threshold/manual/overflow 等）、Agent、模型、实际阈值、状态 |
| CMP-02 | P1 | 记录压缩开始/结束、摘要模型调用耗时和 Usage、压缩前后占用；不可比时标记 N/A |
| CMP-03 | P1 | 时间线与增长曲线显示压缩标记；提供压缩次数、成功/失败、总墙钟耗时及可比节省 Token |
| CMP-04 | P2 | 分析恢复、重试、摘要失败、短时间再次压缩；区分一次逻辑压缩及多个 attempt，避免重复统计 |
| CMP-05 | P2 | 记录压缩后仍保留的来源，辅助识别大工具结果、过大系统提示、阈值或估算偏差；不擅自修改配置 |

压缩前后差值 = comparable before - comparable after；压缩率 = 差值 / before（before > 0）。不把压缩模型请求 Token 和释放的 Context Token 混为一项。

### 5.4 多 Agent 诊断（AG）

| ID | 优先级 | 需求 |
|---|---|---|
| AG-01 | P1 | 视图按 agent invocation 展示状态、用时、模型调用、工具调用、当前/峰值 Context 与压缩次数 |
| AG-02 | P1 | 父子调用可导航；同名子 Agent 并行时不串 trace，不共享 Token 计数器 |
| AG-03 | P2 | 展示父等待区间、子任务排队、并发受限、结果交付，以及 child result 导致的父 Context 增量 |
| AG-04 | P2 | 崩溃、恢复、失败、取消、重试与挂起正确标记，重复投递不重复入账 |

### 5.5 Web 信息架构（WEB）

在现有会话页面增加 `Profiler` Tab（不另建监控站点），包含：
- Overview：总耗时、LLM 调用次数、当前/峰值上下文、压缩次数、采集完整性。
- Timeline：多 Agent 分组、共享轴、运行状态、详情。
- Context：折线趋势、分类图、增长来源、前后 diff。
- Agents：每个调用实例的性能摘要。
- Compactions：每次压缩及其模型、费用、状态。
- Compare（P2）：两个 Run 的阶段与上下文差异。

点选 Timeline Span 关联 Context 点、Agent 行及压缩记录；过滤条件和时间范围在子视图共享。缺少数据明确显示不可观测原因；不显示假零值。

### 5.6 查询接口（API；命名建议，适配实际宿主）

- GET /api/sessions/:sessionId/profiler/runs — run 列表、状态、摘要、完整性。
- GET /api/sessions/:sessionId/profiler/runs/:runId/snapshot — 当前聚合状态 + cursor。
- GET /api/sessions/:sessionId/profiler/runs/:runId/events?after=...&limit=... — 有界增量查询；agent/kind/time 分页过滤。
- GET /api/sessions/:sessionId/profiler/runs/:runId/stream — 批量 SSE（优先复用宿主已有 SSE 多路复用）。
- GET /api/sessions/:sessionId/profiler/runs/:runId/context?agentId=... — 快照、分类、增长来源。
- GET /api/sessions/:sessionId/profiler/compare — 两次运行对比（P2）。

流协议：snapshot 返回原子一致 cursor；SSE 按 store 实际序号增量；断线后重连补齐并去重；游标超出保留范围时重新取快照，不阻塞执行。权限复用会话/工作区授权，禁止任意 ID 读取他人或其他工作区数据。

## 6. 采集映射与上游能力核实

| 事件位置 | CLI 候选 | Durable 候选 | 落地原则 |
|---|---|---|---|
| Agent 生命周期 | agent_start/end、turn_start/end | Harness native telemetry / run hooks | P0 验证实际版本与事件覆盖 |
| 模型请求 | before_provider_request、message_end 等 | GenerationHooks / provider / telemetry | 确认请求前后配对，异常路径也关闭 Span |
| TTFT/思考/输出 | message_update 等流事件 | stream projection / provider events | 只记录边界；不能测则 unknown |
| Tool | tool_execution_start/end | ToolHooks / wrapTool / runtime telemetry | 不读取大结果正文用于常规记录 |
| Context | ctx.getContextUsage、context、getSystemPrompt | ContextView、generation 输入、UsageDoc | 前后 scope 分离；不要另建全量上下文 |
| Compaction | 版本对应的压缩生命周期事件 | CompactionHooks、CompactionEntry | 自动/手动/恢复都验证；区分 attempt |
| SubAgent | 宿主 spawn 入口、传递父 ID | TaskGraph / nested tool / m-stack invocation | 不靠名称匹配 |
| Storage / Scheduler | 宿主边界 | storage wrapper / scheduler telemetry | 只度量、不加入业务事务 |

CLI 和 Durable API 并非相同，必须有独立适配器。当前上游公开源码显示 Durable 暴露 GenerationHooks、CompactionHooks、ContextView、UsageDoc、TaskGraph 和 DURABLE_TELEMETRY_SCHEMA，但 m-stack 锁定版本是否具备这些接口尚未核实。优先使用公开 hook；不得为补齐可视化直接修改 upstream 私有状态。

## 7. 性能、安全与持久化约束（NFR）

| ID | 约束 |
|---|---|
| NFR-01 | Trace 默认不发起任何远程 HTTP/OTLP；无需网络即可使用 |
| NFR-02 | 业务路径只读时钟、构造固定上限轻量事件、尝试入队；不 await IO、export/flush、Worker ack、前端发送 |
| NFR-03 | 异步不等于免费；禁逐 Token 记录、重复全量 JSON.stringify、全量重分词、同步 write/fsync、无界 Promise |
| NFR-04 | 有界内存（建议 4096 条且总字节 ≤8 MiB，配置可调）；单事件属性限长；队列满丢弃或合并低优先级事件，记录丢失计数；不等待空位 |
| NFR-05 | Worker/独立进程批量写入，建议 250–500ms 或最多 256 条一批；实际参数经压测确定；Worker 拥塞时有最大 outstanding 批次数 |
| NFR-06 | 存储首选独立 JSONL spool + 可选查询索引；不与 Durable 核心事务共享锁。文件轮转、保留期限/空间上限、磁盘满降级；跨进程每 producer 分片，禁止不安全并发追加 |
| NFR-07 | SSE 发送批量增量，建议 UI 250–500ms 刷新；没人订阅时不做高频 UI 计算；慢客户端断开/重连，绝不反压 Agent |
| NFR-08 | 分类 Token 采用已有 usage、增量缓存、有限预算的异步估算。不要在执行线程复制完整请求给 Worker；估算队列引用已有授权数据/有界元数据 |
| NFR-09 | 默认 metadata-only；禁敏感内容、API Key、header、原始 prompt、文件正文、工具输出正文、错误堆栈泄漏；正文查看调用宿主既有鉴权读取能力 |
| NFR-10 | Trace 故障不传播到业务：Worker crash、权限错误、磁盘满、SSE 中断、估算异常只形成 diagnostics；不得自动重试业务 |
| NFR-11 | 支持 off / timing / full-metadata 三档；off 接近零成本；默认 timing，Context 分类按开关开启；新会话/指定 run 可启用 |
| NFR-12 | 崩溃恢复尽力保留 trace 身份与已落盘数据，未落盘事件允许丢失并标记不完整；业务恢复绝不等待 trace 恢复 |
| NFR-13 | Trace 文件按会话授权控制；使用受控目录、路径白名单、拒绝符号链接/逃逸；清理仅触及 trace 专用目录 |
| NFR-14 | Windows 与 Linux/Node 宿主均需验证路径、Worker、文件轮转、退出、恢复 |
| NFR-15 | UI 大数据分页或虚拟化，不因运行时间增加形成无限 DOM 节点；查询不在执行线程扫描所有文件 |

建议配置结构（内部示意）：

```json
{
  "profiler": {
    "mode": "timing",
    "remoteExport": false,
    "maxQueueEvents": 4096,
    "maxQueueBytes": 8388608,
    "maxBatchEvents": 256,
    "flushIntervalMs": 500,
    "uiRefreshMs": 500,
    "retentionDays": 7,
    "maxStorageBytes": 268435456,
    "context": { "enabled": true, "breakdown": false },
    "captureContent": false
  }
}
```

容量/保留时间均为初始建议值，P0 确认机器负载后冻结。保存 Trace 失败允许损失监控精度，但必须显示 droppedEvents/partial 数据，不能悄悄给出完整结论。

## 8. AB 性能验证规范

### 8.1 四组对照

| 组 | 执行底座 | Profiler |
|---|---|---|
| A | Pi Coding Agent | off |
| B | Pi Coding Agent | timing / full-metadata 分别测试 |
| C | Pi Durable Web | off |
| D | Pi Durable Web | timing / full-metadata 分别测试 |

- B-A 和 D-C：采集开销；C-A：宿主基线差异；D 对 B：追踪归因。
- 保证同 Skill、model、provider、thinking level、工具与 MCP 配置、系统提示、初始工作区、上下文窗口、重试和缓存条件；差异无法控制则记录差异而不作严格因果结论。
- 模拟模型 deterministic fixture 走相同调用图、响应体、工具延迟、错误序列；真实模型分 cold/warm cache，随机交替试验，记录输入/输出/缓存 Token 和工具调用次数。
- 建议模拟用例预热后每条件 ≥30 次，并记录 p50/p95、样本数量、可测噪声；真实模型按成本至少先做 5–10 对交替运行（只作观察，避免过度结论）。
- 同时测执行线程 CPU、RSS/heap、event loop delay p95、trace queue depth、dropped、writer 吞吐、SSE 延迟、结果完成时间。建议使用 Node perf_hooks。
- 计时边界：submit→业务完成、submit→Web 完成展示分开；不得为等待 trace 文件 flush 拉长业务完成口径。

### 8.2 建议初始验收预算（不是实测承诺）

- 关闭 profiler：相对无接入基线接近零开销，无 Worker/文件/SSE 额外创建。
- 确定性代表性 workload：timing 及 full-metadata 分别验收，p50 增幅 ≤1% 或短任务绝对差 ≤2ms；p95 增幅 ≤2% 或短任务绝对差 ≤5ms。采用“百分比或绝对上限较宽者”；微基准另外测事件入队耗时，P0 按机器噪声确认。
- 常规业务压力下队列无丢失；超载时允许丢失但有明确计数，业务任务无失败/无限阻塞。
- 卡顿场景可归因；无法观察的区间标记 unknown，不为了达到覆盖率伪造数据。
- 满载、磁盘故障、Worker 崩溃、Web 慢消费者、断网情况下业务照常完成/取消/恢复。
- 开关前后业务输出和可观察执行契约一致（确定性测试），不额外引入模型请求或 Prompt 内容。
- 若任一预算不达标，停止扩大采集范围，先发布对比报告并定位瓶颈；不能仅缩短 trace 展示或丢弃正常数据来制造假通过。

## 9. 验收测试矩阵

| ID | 场景 | 验收断言 |
|---|---|---|
| T01 | 单 Agent 一轮 LLM | 请求配对、持续时间、状态、TTFT 有则展示 |
| T02 | 思考流支持与不支持的模型 | 可测区间准确；不支持显示 unknown |
| T03 | LLM 异常/取消 | Span 状态正确，不遗留假成功 |
| T04 | 多轮模型+多个工具 | 顺序、归属、时间完整 |
| T05 | 并行子 Agent、嵌套子 Agent、同名实例 | 多轨对齐、因果关联、并发不串 |
| T06 | 父等待/排队/重试 backoff | 区分等待与运行，attempt 不重复 |
| T07 | 大工具返回 | 增长点关联 tool/result，bytes/token 口径明确 |
| T08 | Skill/系统指令增长 | 分类/来源可追溯，未知不误判 |
| T09 | 子 Agent 长结果回父 Agent | 父 Context 增量与 child link 对应 |
| T10 | 自动及手动压缩、连续压缩 | 前后快照、原因、耗时、计数 |
| T11 | 压缩失败/重试/恢复 | 逻辑次数与 attempt 区分 |
| T12 | Provider cache 不同/模型切换/未知窗口 | 不重复计数，曲线边界正确，unknown 明确 |
| T13 | 重启恢复、事件乱序/重复/缺失 | trace 跟踪延续、不伪造时间和状态、partial |
| T14 | Queue 满、Writer crash、磁盘满 | 业务不阻塞、丢失计数、故障可见 |
| T15 | SSE 慢客户端/重连/多个客户端 | cursor 补齐去重，业务不受反压 |
| T16 | 权限、路径与敏感数据 | 跨会话拒绝、脱敏、无越权正文读取 |
| T17 | off/timing/full-metadata AB | 达到第8节预算、无额外模型调用 |
| T18 | 长会话及大量 Span | 有界队列/存储、查询分页、UI 不无限增长 |
| T19 | Windows/Linux | 写入、轮转、重启、退出、清理通过 |
| T20 | 业务取消和恢复回归 | 不更改既有 Durable 状态机与安全约束 |
| T21 | CLI/Durable 差异分析 | 对照工作负载可复现，输出阶段差异及未匹配项 |
| T22 | 数据完整性与显示 | dropped/partial/estimated/unknown 均可辨识 |

每项保留测试命令、fixture、运行日志/trace、实际断言、版本/commit 与性能报告；环境无法执行则标 BLOCKED，不标 PASS。

## 10. 分阶段实施计划

| 阶段 | 工作内容 | 出口条件 |
|---|---|---|
| P0 技术审计与 POC | 审计 m-stack 现有 core/adapter/runtime/web、Pi 锁定版本、已有 SSE/持久化；建立基线；验证 OSS-01/02/03/05；明确 hook 覆盖及许可 | 兼容性矩阵、实际依赖版本、最小事件样本、时间线 POC、性能基线 |
| P1A 采集底座 | schema/id/clock/no-op、有界队列、Worker、JSONL、诊断、测试 | T01/T03/T13/T14/T17 基础通过 |
| P1B 两侧 adapter | CLI/Durable 模型、工具、子 Agent、关键 Context、Compaction | T02/T04/T05/T07/T10/T12 通过 |
| P1C Web MVP | 当前会话 Timeline、Context 趋势/基础分类、子 Agent、压缩列表、实时/历史 | 当前会话可端到端查看；T15/T16/核心性能预算通过 |
| P2 归因与对比 | 调度、存储、等待、上下文来源 diff、异常规则、AB compare | T06/T08/T09/T11/T21/T22 通过 |
| P3 生产收口 | 长会话、跨平台、恢复、磁盘与权限、性能报告、文档；可选 OTel/Chrome 离线格式导出 | 全矩阵通过或列出经批准的遗留；禁止未通过性能闸门投产 |

P0 不通过不得扩大实现；P1 必须先交付最小闭环而非全量可观测平台。涉及上游 API 不可用时，先记录缺口和最小无侵入替代；若必须改 upstream，单独评审。

### 10.1 建议交付文件（仓库内路径待 P0 核实）

- dev-docs/design/agent-profiler-requirements.md（本需求基线）
- dev-docs/research/agent-profiler-p0-audit.md（插件/版本/接口）
- dev-docs/design/agent-profiler-schema-v1.md（正式 schema 与迁移）
- dev-docs/testing/agent-profiler-acceptance.md（T01–T22）
- dev-docs/reports/agent-profiler-benchmark.md（A/B/C/D 实测）
- packages/ 或现有 workspace 对应模块、单元/集成/前端测试、示例 fixture、用户配置说明。

### 10.2 第一批开发任务（可交给 AI Coding Agent）

1. 审计仓库现状，仅输出 P0 证据，不直接引入一堆依赖。
2. 确定最小采集点、统一 ID、clock 与 TraceSink；先跑 fake model 性能基线。
3. 实现 no-op/轻量 Collector 和有界 Worker 通道，故障注入。
4. CLI/Durable 分别接入最小 request/tool/subagent/compaction/context 事件，保存最小本地 Trace。
5. 使用样本验证 React Waterfall Timeline 接受分组、marker、增量、选择事件；不合适则薄适配或替代。
6. 在会话详情添加 Timeline 与 Context 视图，点击互相定位，再完善 Agents/Compactions。
7. 运行 A/B/C/D，确认耗时差异来自实际证据，输出瓶颈报告后优化业务实现。

## 11. 风险项与待确认决策

| 项目 | 状态 / 裁决 |
|---|---|
| m-stack 真实目录与 SDK 版本 | 待 P0，不能根据历史记忆直接推断 |
| Pi Durable hook 是否覆盖所有自动压缩、恢复和 provider 事件 | 待实测；允许显示不可观测 |
| React Waterfall Timeline 是否满足真正多轨同时区间与大数据 | 待 POC；必要时自绘或备用组件 |
| 上下文分类分词准确性 | 估算必须标注，保留来源差额；中文与多模态专项验证 |
| 持久化介质 | 推荐 JSONL 起步；索引必要时再引 SQLite，避免与业务存储争用 |
| 默认模式 | 建议 timing；full-metadata 按需，容量/性能预算在 P0 冻结 |
| 跨进程时钟 | 墙钟对齐只能近似；本进程单调计时，恢复拆分 |
| 关键路径 | 无因果边或数据缺失时不宣称已得到关键路径 |
| 历史会话 | 没有实时采集记录时只展示可恢复数据和估算，不承诺精确复原 |
| 诊断正文 | 默认不保存；如需授权正文预览，复用现有权限接口并审计 |

## 12. 参考资料

公开资料核对日期：2026-12-29。仓库动态变化，实施时须锁定版本/commit。以下参考资料支持选型和接口方向，不构成插件已在 m-stack 通过验收的证明。

1. [Pi Coding Agent Extension Types](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/extensions/types.ts)
2. [Pi Coding Agent Extensions 文档](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md)
3. [Pi Durable exports](https://github.com/earendil-works/pi/blob/main/packages/durable/src/index.ts)
4. [Pi Durable compaction implementation](https://github.com/earendil-works/pi/blob/main/packages/durable/src/harness/compaction.ts)
5. [Cloudflare Agents Pi tracing](https://github.com/cloudflare/agents/blob/main/docs/agents/observability.md#pi-tracing)
6. [Pi Durable context calibration issue](https://github.com/earendil-works/pi/issues/10583)
7. [Node.js Performance measurement APIs](https://nodejs.org/api/perf_hooks.html)
8. [OpenTelemetry JS SpanProcessor options](https://github.com/open-telemetry/opentelemetry-js/blob/main/packages/sdk-trace/src/types.ts)
9. [Perfetto Chrome JSON trace format](https://github.com/google/perfetto/blob/main/docs/getting-started/other-formats.md)
10. 第2节各插件仓库。

---

最终原则：先实现可观测、低开销的诊断闭环，再用实测数据优化 Skill 执行；不为了追踪系统而增加主执行路径的等待、上下文内容或持久化负担。
