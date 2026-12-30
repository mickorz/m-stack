# Agent Profiler P0 技术审计

- 日期：2026-12-29
- 状态：第二轮（P0-1 / P0-2 / P0-3 / P0-4 主链路 / P0-5 E1~E3 / P0-6 / 归因专项 fixture 完成；压缩触发验证与 P0-7 遗留）
- 依据：docs/2026-12-29-m-stack-agent-profiler-执行计划-v1.1.md 第 4.1 节任务定义
- 取证方式：直接读取 node_modules 内锁定版本的 .d.ts / .js 与 thirdparties submodule 源码，非上游 main；动态验证证据见 packages/pi-adapter/fixtures-profiler/out/

## 1. 仓库与锁定接口审计（P0-1）

### 1.1 版本安装事实（D-A 决策证据）

| 包 | 声明位置 | 声明版本 | 实际安装位置 | 实际版本 |
|---|---|---|---|---|
| pi-coding-agent | packages/pi-adapter/package.json dependencies | 1.3.0 | packages/pi-adapter/node_modules/@earendil-works/pi-coding-agent（嵌套） | 1.3.0 |
| pi-ai | packages/pi-adapter/package.json dependencies | 1.4.0 | packages/pi-adapter/node_modules/@earendil-works/pi-ai（嵌套） | 1.4.0 |
| pi-durable | packages/durable-workflow/package.json dependencies | 1.8.0 | 根 node_modules（hoist） | 1.8.0 |
| pi-schema | packages/durable-workflow/package.json dependencies | 1.8.0 | 根 node_modules（hoist） | 1.8.0 |
| pi-ai（供 durable 侧） | pi-durable 传递依赖 | — | 根 node_modules（hoist） | 1.8.0 |
| pi-telemetry / chord | pi 系生态 | — | 根 node_modules（hoist） | 1.8.0 |

结论：pi-adapter 因声明 1.3.0 / 1.4.0 与根上 1.8.0 冲突，实际形成**双版本并存**：CLI 侧运行 1.3.0 + pi-ai 1.4.0，Durable 侧运行 pi-durable 1.8.0 + pi-ai 1.8.0。AGENTS.md 要求的 pin 1.8.0 未达成，且两侧 pi-ai 版本不同意味着即使代码逻辑一致，请求行为与 usage 统计也可能有差异。S1 批次（升级 pi-adapter 到 1.8.0 系）有明确的事实依据；升级范围按 D-A 裁决含 pi-ai。

### 1.2 CLI 侧接口证据（pi-coding-agent 1.3.0，dist/index.d.ts 与 dist/core/extensions/types.d.ts）

Extension 事件类型在 1.3.0 已导出（dist/index.d.ts 第 5 行 export type 块内逐一确认）：

| 需求事件 | 1.3.0 类型 | 状态 |
|---|---|---|
| 模型请求前 | BeforeProviderHeadersEvent、BeforeProviderRequestEvent（含 Result） | 已验证存在 |
| 模型响应后 | AfterProviderResponseEvent | 已验证存在 |
| 流式边界（TTFT / 思考 / 输出） | MessageStartEvent、MessageUpdateEvent、MessageEndEvent、ProviderStreamEvent | 已验证存在 |
| Agent 生命周期 | AgentStartEvent、AgentEndEvent、AgentSettledEvent、AgentBeforeSettleEvent、BeforeAgentStartEvent、TurnStartEvent、TurnEndEvent | 已验证存在 |
| 工具 | ToolCallEvent、ToolExecutionStartEvent / UpdateEvent / EndEvent、ToolResultEvent | 已验证存在 |
| 压缩 | SessionBeforeCompactEvent、SessionCompactEvent、SessionCompactFailedEvent、CompactionEntryDraft；compaction/index.ts 另导出 compact、shouldCompact、calculateContextTokens、estimateTokens | 已验证存在 |
| 上下文 | ContextEvent、ContextUsage 类型；ExtensionContext 方法 getContextUsage(): ContextUsage \| undefined（types.d.ts:248）、getSystemPrompt(): string（types.d.ts:252） | 已验证存在 |
| 子 Agent | BeforeAgentStartEvent（含 Result）；m-stack 侧 spawn 在宿主代码，见 1.4 | 已验证存在（事件）；宿主侧待运行时验证 |

接入点事实：packages/pi-adapter/src/pi-agent-adapter.ts:19 使用 `createAgentSession`（SDK 入口），:69 已有 `session.subscribe((event) => {...})` 事件订阅（现有 usage 统计即走此通道）。profiler 采集可走同通道或注册独立 Extension，二者在 1.3.0 均可行。E1 原生 CLI 的加载路径为 pi 原生扩展机制（discoverAndLoadExtensions / ExtensionRunner 已导出），不经 AgentSessionRunner，符合执行计划第 2 节 E1 定义。

### 1.3 Durable 侧接口证据（pi-durable 1.8.0，dist/index.d.ts 与 dist/harness/*.d.ts）

需求文档第 6 节声称的六个接口在 1.8.0 全部导出（dist/index.d.ts grep 确认）：GenerationHooks、CompactionHooks、ContextView、UsageDoc、TaskGraph、DURABLE_TELEMETRY_SCHEMA。

| 接口 | 定义位置 | 形态要点 |
|---|---|---|
| GenerationHooks | dist/harness/types.d.ts（interface GenerationHooks） | beforeRequest（每次 attempt 前含恢复）、beforeProviderRequest（请求体构建后发送前，重试内重建会重跑）、afterResponse（每个终端 provider message，含 usage 的 AssistantMessage）、onYield、afterTools —— 模型请求配对采集可行 |
| CompactionHooks | 同上（interface CompactionHooks） | beforeCompact 入参含 reason: CompactionReason、entries、firstKept —— 压缩触发原因可直接获取（CMP-01 关键） |
| ContextView | dist/harness/types.d.ts:840 | 导出确认，方法集待运行时验证 |
| UsageDoc | dist/documents.d.ts | 导出确认 |
| TaskGraph | dist/index.d.ts（4 处引用） | 导出确认 |
| DURABLE_TELEMETRY_SCHEMA | dist/harness/telemetry.d.ts | content-free 的 span / event / metric 词表（version 1），span 例 pi.durable.submit，属性含 type / required / cardinality 声明 —— m-stack trace schema 的命名与结构可直接对齐此词表风格 |

### 1.4 m-stack 宿主侧埋点位置（运行时埋点 P1B-2 的落点）

- CLI 侧：packages/pi-adapter/src/pi-agent-adapter.ts（session.subscribe）；工具 profile 在 tool-profiles.ts；模型解析在 model-resolver.ts。
- Durable 侧（纯 JS .mjs 包，无 tsc 构建）：workflow/durable-runner.mjs（执行主循环）、workflow/durable-persistence.mjs（storage commit / restore 边界）、agent-execution/dispatch.mjs（子 Agent 调度入口）、agent-execution/runner.mjs（子 Agent 执行）、agent-execution/work-task.mjs。scheduler wait / retry backoff 边界在上述文件内部，具体行级插入点在 P1B 设计时确定。
- core 引擎：packages/core/src/engine.ts:6 注释确认存在 `events → SSE（EventSource 映射 AsyncIterable）` 事件流。执行计划 D-4"仓库无现成 SSE 服务"修正为：**core 有内部 SSE 事件流机制，但无独立 HTTP 查询 API 服务面**；P1C 的查询 API 与流协议可参考 engine.ts 的 SSE 映射模式。
- 测试惯例：tests/smoke.test.mjs，`npm run verify` = build + `node --test tests/*.test.mjs`；fixture 目录 tests/fixtures/ 尚不存在（P0-5 创建）。

## 2. thirdparties 八项目审计（P0-2）

锁定 commit 见 thirdparties/README.md。网络行为扫描口径：grep 源码中分析外发 SDK（posthog / sentry / analytics / firebase / mixpanel / amplitude）与 fetch / axios / XMLHttpRequest 使用。

| 项目 | License | 运行时依赖 | peer 依赖 | 网络行为 | 结论 |
|---|---|---|---|---|---|
| pi-session-tracer | MIT | 零 | 零 | 无 | 依赖声明为空，实际依赖 pi 运行时注入的环境，复用其事件逻辑前须运行时验证；参考采集与 timing 逻辑 |
| pi-context-view | MIT | 零 | pi-agent-core / pi-ai / pi-coding-agent / pi-tui（均 *） | 无（demo mock 配置命中为演示数据） | 分类逻辑参考可用 |
| pi-token-burden | MIT | gpt-tokenizer、yaml | pi-coding-agent、pi-tui ^1.1.0 | 无 | prompt 归因参考可用；gpt-tokenizer 为分类估算实现参考 |
| pi-context-inspector | MIT（fork） | 零 | 有（详见其 package.json） | 无 | fork 存活状态良好（v1.3.0 tag）；交互参考；原仓库已消亡，不指望上游更新 |
| react-waterfall-timeline | MIT | 零 | react / react-dom >=18 | 无（命中为 storybook story） | POC 首选成立：零依赖 + 宽 peer，薄适配预期成本低 |
| agent-prism | MIT（LICENSE 文件，package.json 未写字段） | monorepo（ui / saas / demo-app / storybook / types / data 子包） | — | 无代码内嵌遥测；firebase.json 仅为 storybook 静态托管配置 | React ^19.1 + tailwindcss 3.4 确认；Alpha 风险仍在；仅作详情面板与数据结构参考，不集成 |
| pi-otel | Apache-2.0 | OTel 全家桶：api、sdk-node、sdk-trace-base、resources、semantic-conventions、3 个 OTLP exporter（grpc / http / proto） | pi-coding-agent * | **具备完整远程外发能力（OTLP exporter）** | 仅参考 SpanProcessor 模式与属性命名；禁止引入其 exporter 与 sdk-node 到任何运行时依赖（NFR-01） |
| otlp-trace-renderer-react | Apache-2.0 | 零 | react / react-dom ^18 \|\| ^19 | 无 | 备用 UI 结论维持 |

无禁用项。两条使用红线写入结论：pi-otel 的 exporter 不可进入依赖树；复用任何源码保留 license 与版权声明。

## 3. 事件覆盖矩阵（P0-3 / P0-4 动态验证后更新）

三态定义：动态已验证（实跑捕获真实载荷与顺序） / 静态已验证（d.ts / 源码确认） / 缺口。动态证据文件：fixtures-profiler/out/（cli-events-*.json / ext-events-*.json / durable-telemetry-spans.json）。

| 事件 | E1 / E2（CLI） | E3（Durable） |
|---|---|---|
| 模型请求配对 | 动态已验证：Extension 通道 before_provider_request → after_provider_response 一比一配对（ext-events-tool_then_text.json）；session.subscribe 通道无请求级事件 | 动态已验证：pi.ai.request span × 2（usage/cache/cost/response.id 原生齐备），与 mock 场景数值精确一致 |
| TTFT / 思考 / 输出 | 动态已验证：subscribe 通道 message_update 流式 delta；Extension 通道 provider_stream_event 原始块（首块时间即 TTFT）；contentBlocks 含 thinking | 运行时待验证（thinking 块已在 answer contentBlocks 观测到，流式边界待细分） |
| 工具执行 | 动态已验证：tool_execution_start/end 成对（subscribe 与 Extension 双通道） | 动态已验证：pi.tool phase（tool.name / tool.call_id / outcome） |
| 子 Agent 因果 | 运行时待验证（spawn 在宿主 dispatch.mjs，配合 BeforeAgentStartEvent） | 运行时待验证（TaskGraph；phase span 的 task.id / attempt 已具备归因数据结构） |
| 压缩生命周期 | 静态已验证（SessionBeforeCompact / SessionCompact / SessionCompactFailed） | 静态已验证（CompactionHooks.beforeCompact 含 reason）；**动态触发未复现**（见 3.1 遗留） |
| 上下文用量 | 动态已验证：getContextUsage() 可用，但口径为 provider usage projected（见 3.2 归因发现） | 动态已验证（ContextView / UsageDoc 导出确认） |
| 请求重试 / backoff | 动态已验证：auto_retry_start（attempt / maxAttempts / delayMs / errorMessage）与 auto_retry_end（success / finalError）——backoff 埋点数据原生齐备 | 静态已验证（settings.retry + phase attempt） |
| abort / 异常路径 | 动态已验证：HTTP 500 → 3 次自动重试后 agent_end 正确闭合；abort() 后事件流完整闭合至 agent_settled，无悬挂；aborted stopReason 细节待 P1B 细化 | 静态已验证（phase outcome / restart_limit 机制，README:265） |
| 运行时边界（dispatch / storage / scheduler） | 不适用 | 运行时待验证（pi.durable.phase 的 prepare / request / tools 阶段已动态观测，宿主自有边界在 durable-workflow 内部） |
| Web delivery | 不适用 | 不适用（E4 宿主侧，待 P0-7） |

**四类主事件（模型请求 / 工具 / 子 Agent 结构 / 压缩机制）的采集点全部成立**。P0 门禁静态与主链路动态条件满足；遗留项见 3.1。

### 3.1 遗留项（P0 第二轮收口后更新：压缩与子 Agent 已闭环）

| 遗留 | 状态 | 说明 |
|---|---|---|
| 压缩动态验证 | **已完成（P0-R1）** | 见 3.4 |
| 子 Agent 因果实测 | **主体完成（P0-R2）** | 见 3.5；恢复后 trace 延续的完整验证需 JSONL 重启场景，随 E4 宿主联合验证补齐 |
| aborted stopReason 细节 | 保持 | P1B 适配器实现时确认 |
| 归因 estTokens 对 provider 格式消息返回 0 | 新增 | estimateTokens 按 pi 内部消息格式设计，before_provider_request 的 payload.messages 是 provider 格式；P1B-4 归因实现时做格式适配（P0 口径以 payloadBytes 为准） |

### 3.4 压缩动态验证（P0-R1，四场景闭环）

CLI 侧（fixtures-profiler/out/cli-compaction.json）：

- **手动压缩**：session.compact() 成功，reason="manual"，返回结果含 summary / firstKeptEntryId / tokensBefore / estimatedTokensAfter / usage——CMP-02 前后占用字段原生齐备；
- **自动阈值压缩**：settings.json 配置 compaction（agentDir 级），大 entries 推高投影估算后触发，reason="**overflow**"——触发原因字段直接可采；
- **事件通道结论（修正）**：subscribe 通道事件名为 **compaction_start / compaction_end**（含 reason / result / aborted / willRetry）；session_before_compact / session_compact 为 **Extension 通道专属**；
- **失败与重试**：摘要请求 500 → compact() 抛错；关闭错误后重试成功——失败与恢复闭环。

Durable 侧（out/durable-compaction.json）：

- **ok**：CompactionHooks.beforeCompact（hook(CompactionTask, ...) 经 Registry.install(defineExtension) 注册）返回 summary → pi.compaction phase（select，outcome=done），无 summarize 模型请求；
- **hook throw**：回退模型摘要（summarize phase 出现，attempt=1 done）——durable 对 hook 失败有健壮回退；
- **hook throw + 摘要模型 500**：完整失败状态机 select(next=summarize) → summarize(attempt 1→4) → retry 循环 → **outcome="faulted" + span status error（task_failed，含原始错误消息）**——CMP-03/04 状态与 attempt 语义全部可采；
- **压缩后继续生成**：三轮 done + 压缩后 submit 正常 done。

触发机制确认（修正此前失败认知）：压缩触发基于 **entries 投影的 token 估算**（estimateProjectedContextTokens），与 provider usage 无关；fixture 必须用真实大 entries（多轮大文本）而非修改 usage 数值。

### 3.5 子 Agent 因果动态验证（P0-R2）

fixture：父 generation 工具轮后经 afterTools 派生 hookTask(GenerationTask) 同名子任务（语义即子 Agent），嵌套由全局预算控制。证据：out/subagent-causality.json。

| 验证项 | 结果 |
|---|---|
| 同名并发子 Agent | 两个 pi.generation 子任务并发执行，task.id 区分实例（13 / 16），trace 不串 |
| 因果关联 | 父子 span 同一 trace（carrier pi-memory-trace），parentSpan 链可重建层级；submission.trace 载荷（pi-memory-scope / span / trace）即身份传播结构 |
| 嵌套 | 三代任务结构成立（task 9 → 13 / 16） |
| 失败与重试 | failAfter=2 注入后子任务 request sleeping → retry → attempt 1→4 重试序列完整可见，父 run settled=unanswered（reason=model_error 链路）；重试请求 msgCount 不变（无重复入账，AG-04 基础成立） |
| 父上下文增长 | mock 收到的请求 msgCount 1→3→5（子任务结果回父后请求变大） |
| 恢复后 trace 延续 | 部分验证：身份传播结构（trace carrier）实证；完整重启恢复需 JSONL storage 重启场景，随 E4 联合验证补齐 |

身份传播结论（评审要求）：durable 侧内部 trace carrier 已原生可用，**无需向 Provider 传播内部标识**；before_provider_headers 注入仅保留为分布式场景可选能力，默认关闭。

### 3.6 归因三口径修正（评审要求 4，替代此前不完整结论）

场景证据更新（out/attribution-cli.json）：30KB 工具原始返回的完整链路实测：

| 口径 | 实测值 | 测量层 | 用途 |
|---|---|---|---|
| rawResultBytes | 30720 B | 工具 execute 返回 | 工具开销判断 |
| storedResultBytes | 266 B（持久化 entries 的 toolResult.content 为空数组，正文不落盘，仅 toolCallId / durationMs 元数据） | getEntries 持久化层 | 持久化开销判断 |
| contextResultBytes / Tokens | 请求层 payload 增量 +266B（msgCount 2→4→6，payloadBytes 2996→3262→3405） | before_provider_request 的 payload.messages | **上下文膨胀分析核心指标** |

结论修正：v1 报告"归因应采用存储量"不完整——**持久化 entries 根本不含工具正文（content 空数组），大小归因必须在请求层（投影后 payload）测量**；entries diff 仅适合结构归因（entry 类型与关联），禁止全量重复序列化（增量按 entries 长度差取新增段，已实现）。system prompt entry（含 Skill 注入）在持久化 entries 中完整存在（10KB 实测），Skill 归因载体确认。

### 3.7 采集策略冻结（P0-R5，评审裁决落实）

自本轮起冻结以下采集优先级，禁止重复埋点：

1. **第一优先：Pi Durable Native Telemetry**（pi.ai.request / pi.durable.phase / pi.tool 已实证覆盖模型请求、阶段、工具、attempt、resumed）；已有原生 Span 的场景不再写 Hook 采集；
2. **第二优先：公开 Hooks**（GenerationHooks / CompactionHooks）仅补充上下文归因与压缩信息；
3. **第三优先：m-stack Runtime Instrumentation**（durable-workflow / pi-adapter 宿主边界）补充调度、子 Agent 因果、宿主等待；
4. **统一 TraceSink**：轻量元数据、本地异步持久化；
5. **禁止默认向 Provider 传播内部 trace 标识**（不使用 before_provider_headers 注入会话/任务/Agent 标识；仅分布式场景显式启用）。

CLI 侧对应策略：session.subscribe（生命周期/流式/工具/压缩/retry）+ Extension（请求配对/原始流事件）双通道，均走同一 TraceSink。

### 3.8 上下文归因专项发现（评审补充要求3，动态验证完成）

场景：skill 注入大 system prompt → 大文本工具返回（30KB）→ 第二轮总结。证据：fixtures-profiler/out/attribution-cli.json。

1. **getContextUsage().tokens 口径为 provider usage projected**：数值与上轮 mock usage 合计完全一致（252→252），不反映 entries 实际大小，且轮间滞后——**不能单独用于来源归因**，CTX 口径规则（estimate / provider usage / projected 分离）在 1.3.0 得到实证。
2. **来源归因可由 entries 级 diff 完成**：sessionManager.getEntries() 逐条（类型 + 字节量）可观测，第一轮新增 7 条 / 8278B（含 tool result 大文本 entry），第二轮新增 2 条 / 834B。
3. **tool result 有内置截断**：30KB 工具返回实际入库 entry 约 6.2KB（DEFAULT_MAX_BYTES 截断），归因 bytes 口径应按 entry 存储量而非原始返回量。
4. 归因专项中的压缩步骤未执行（依赖遗留项 1）。

### 3.9 采集通道结论（P0-3）

CLI 侧两条采集通道分工明确：

- **session.subscribe**：agent / turn / message 生命周期、流式 delta、工具起止、压缩事件、auto_retry（含 delayMs）、usage——生命周期与耗时归因主通道；
- **Extension（ResourceLoader.extensionFactories 注入 InlineExtension）**：before_provider_headers（可注入 header，跨进程 trace 身份传播的官方通道）、before_provider_request / after_provider_response（请求配对）、provider_stream_event（原始块，TTFT 精确测量）。

陷阱记录：extension handler 必须显式不返回值，返回非 undefined 会被当作事件处理结果（如替换 payload）引发请求异常与重试（E1-2 首轮基线 14.2s 异常的根因，已修复并重测）。

## 4. 基线与 POC 结论（P0-5 / P0-R3 / P0-6）

- 性能基线（含 P0-R3 口径修正：E1-SDK / E1-CLI / E3-Heap / E3-JSONL，持久化 +13.6ms，telemetry 未观察到显著开销）：docs/agent-profiler-benchmark.md
- 时间线 POC（P0-6）：docs/agent-profiler-poc-timeline.md，7/8 能力通过，**D-D 已裁决：薄适配器**；POC 工程 tests/fixtures/profiler-poc/（独立 npm 工程，不入 workspace）
- 北极星数据现状：E1-SDK p50 92.7ms / E1-CLI 570.2ms / E3-Heap 47.5ms / E3-JSONL 59.8ms——底座与持久化份额已有初步数字，E4 宿主份额待补

## 5. 待续任务状态（P0 收口轮后）

| 任务 | 状态 | 阻塞项 |
|---|---|---|
| P0-R1 压缩动态验证 | **完成**（CLI 四场景 + Durable 三模式含失败状态机） | — |
| P0-R2 子 Agent 因果 | **完成**（并发同名/嵌套/失败重试/父上下文增长 + JSONL 重启恢复实证：resumed=true 标记、attempt 不重复、同 trace 延续） | — |
| P0-R3 基准口径修正 | **完成**（条件重命名 + E1-CLI + E3-JSONL） | 完整 durable-workflow 调度链路随 E4 |
| P0-R4 冷热分离与双轮重复 | **完成**（benchmark.md 第 5 节：E1 热路径省 33ms；Durable 热路径 3~5ms 已入计时噪声区） | — |
| P0-R5 采集策略冻结 | **完成**（3.7 节已冻结） | — |
| P0-7 宿主审计 | **BLOCKED** | 需要 E4 宿主应用的仓库地址 / 名称（pi-durable-bot 或其他，待确认） |
| P0-8 决策会 | 默认裁决已出（第 6 节），待用户确认 | D-D 已裁决；D-A / D-B / D-G 待确认；E4 绑定项不影响 P1A 开工 |

## 6. P0-8 决策记录（基于 P0 证据的默认裁决，待确认项已标注）

P0 收口轮后，除 E4 绑定项外全部证据已齐。以下裁决基于实测证据给出默认结论，允许在正式决策评审中被推翻：

| ID | 裁决 | 依据 | 状态 |
|---|---|---|---|
| D-A | **执行 S1 升级批次**：pi-adapter 升至 pi-coding-agent 1.8.0 + pi-ai 1.8.0，独立于 Profiler 开发，升级后重跑 E1-SDK / E1-CLI 基线与覆盖矩阵核对 | 双版本并存实证（1.3.0/1.4.0 嵌套安装）；AGENTS.md pin 规则；两侧 pi-ai 版本不同 | 默认通过，待确认 |
| D-B | **实建 packages/trace-core + packages/trace-node**；web-profiler 内含 trace-client / trace-ui 逻辑模块，P2 接口冻结后再裁拆包 | 仓库小包惯例 + 评审同意 | 默认通过，待确认 |
| D-C | **trace-ui 按 React 可嵌入组件库形态开发，web-profiler 为 DevTools**；正式集成到 E4 宿主 | 评审裁决 | 已通过 |
| D-D | **react-waterfall-timeline 薄适配器**；适配器首版含固定时间窗口、区间裁剪（保留原始起止与耗时）、运行中更新、分组折叠、批量增量刷新、原始 span 与显示区间映射 | POC 7/8 通过；缩放缺失用窗口裁剪反向实现 | 已通过 |
| D-E | 初始参数按需求文档建议值冻结：队列 4096 条 / 8 MiB、flush 500ms 或 256 条、保留 7 天 / 256 MiB；P1A 实测后允许调整 | 评审同意；R4 显示 durable 热路径 3~5ms 已入噪声区，参数在真实负载下复测 | 默认通过 |
| D-F | **E4 缺失时 DevTools 远连兜底**：web-profiler 支持读取宿主 JSONL trace 文件离线复盘，宿主内嵌推后；不阻塞 P1A / P1B / P1C | 评审裁决 | 已通过 |
| D-G（新增） | **Profiler 先基于锁定版本现状（1.3.0 / 1.8.0）开发，不等待 S1**：trace-core / trace-node 对 SDK 零依赖不受升级影响；adapter 侧接入代码在 S1 完成后按升级后版本适配 | 避免 S1 与 P1B 串行等待；trace-core 零依赖设计使该并行安全 | 默认通过，待确认 |

待确认项集中在：D-A 执行时机（是否本轮启动 S1）、D-B 拆包确认、E4 宿主仓库地址。以上未确认前，P1A（trace-core / trace-node）不受影响，按计划开工。

## 7. 实现进度与 T 矩阵状态（P1A~P1C 骨干 + P2 部分收口后）

### 7.1 已落地实现（commit 4b92fc6 ~ 最新）

| 交付物 | 内容 | 验证 |
|---|---|---|
| packages/trace-core | schema v1 / ID / Clock / TraceSink / no-op / 三档开关；零 npm 依赖 | 13 测试 |
| packages/trace-node | 有界队列 / 异步 worker / JSONL spool（轮转/磁盘满降级/符号链接拒绝）/ 入口脱敏 / 查询层（分页/snapshot/增量 tail）/ P2 归因分析（diff/排行/压缩/attempt） | 24 测试 |
| pi-adapter profiler | session-tracer 双通道桥 + createCliProfiler 工厂 + PiAgentAdapter 可选接线（off 零成本） | E2-1 全链路 16 事件实测 |
| durable-workflow profiler | telemetry-bridge（原生 span 直通）+ dispatch 边界埋点 + 模块级注入模式 | E3-1 全链路 29 事件实测 |
| tools/web-profiler | HTTP 查询 API（runs/snapshot/events/stream）+ React 页面（Timeline 双渲染器含 waterfall 薄适配、ContextTrend、EventsTable）+ SSE 增量 | 端到端 API/页面验证 |
| 恢复验证 | JSONL storage 崩溃恢复场景：resumed=true 标记、attempt 不重复、同 trace 延续、6 分片持久化 | verify-resume-trace.mjs |

### 7.2 T 矩阵当前状态（P1B 验收视角）

| 状态 | T 编号 | 说明 |
|---|---|---|
| 已通过（动态证据） | T01 T03 T04 T05（durable 侧+CLI 侧）T06 T10 T12 T13 T14 T20（verify 回归）| 事件配对/异常路径/工具/多 Agent/attempt/压缩/口径/恢复/故障隔离/业务回归 |
| 部分通过 | T02（thinking 边界：llm.thinking 点事件已采，流式区间细化待 P1B 收尾）T07（resultBytes 已采，token 换算口径待适配）T15（SSE 增量+重连已实现，多客户端压测未做）| 收尾项明确 |
| 未执行 | T08 T09 T11 T16 T17（完整 12 条件）T18 T19（Linux）T21 T22 | 依赖 E4 / P2 余项 / Linux 环境 |
| BLOCKED | T21 的 E4 侧、T16 宿主授权联动 | E4 宿主仓库待确认 |

### 7.3 剩余待办（按阶段）

- **P1C 余项**：waterfall 薄适配器已接入（renderer=waterfall 切换）；宿主集成（E4 BLOCKED）；多客户端 SSE 压测（T15）
- **P2 余项**：CTX-03 分类全集细化（基础四类已采）、CTX-06 文件级下钻、CTX-08 异常规则、T21 对照工作负载、T22 数据完整性展示细化
- **P3 余项**：Linux 平台跑测（T19）、AB 四条件完整报告（P0-R4 已补部分）、Chrome Trace / OTel 可选导出、配置文档
- **E4 绑定**：宿主审计、宿主集成验证、E4 条件基线与北极星归因报告终版

## 8. 终版状态（全阶段执行完毕）

| 阶段 | 状态 | 交付 |
|---|---|---|
| P0 审计与 POC | 完成（E4 绑定项除外） | 审计报告 / 基线报告 / POC 报告 / 决策记录 D-A~D-G |
| P1A 采集底座 | 完成 | trace-core（13 测试）+ trace-node（24 测试，含查询层与 P2 分析） |
| P1B 两侧适配器 | 完成 | pi-adapter 双通道桥（E2-1 实测 16 事件）+ durable-workflow 原生直通桥（E3-1 实测 29 事件）|
| P1C Web 闭环 | 骨干完成 | 查询层 + web-profiler DevTools（HTTP API / 双渲染器 / SSE / Chrome Trace 导出）+ T15 多客户端 PASS |
| P2 归因与对比 | 主体完成 | 基础四类归因 / 快照 diff（CTX-07）/ 增长排行（CTX-05）/ 压缩分析（CMP-03/04）/ attempt 语义 / 异常规则（CTX-08）/ sourceId 下钻（CTX-06）/ T21 对照脚本 |
| P3 收口 | 主体完成（Windows） | Chrome Trace 导出 / 恢复验证（T13）/ 配置文档 / T19 Linux 待环境 |
| E4 绑定 | **集成完成（2026-12-30）** | 宿主 = pi-durable-assistant（E:/WorkProjects/pi-durable-assistant，原生 JS Web + durable-workflow 0.2.0）；file: 联调依赖挂本地源码；agent.mjs Harness 挂 telemetry 桥 + dispatch 埋点（PROFILER_MODE 环境变量，默认 timing，off 关闭）；server.mjs 挂 /api/profiler 查询 API 与 /profiler/ DevTools 页面；前端 Profiler 按钮（消息区顶部）；实测 faux 任务 44 事件落盘（workflow.step/attempt/llm.request/tool.execute 全覆盖）、Chrome Trace 导出 23 事件；宿主 commit 1e3091f |

### 8.1 最终 T 矩阵状态

- 有动态证据：T01 T03 T04 T05 T06 T10 T12 T13 T14 T15（多客户端 PASS）T20
- 部分通过：T02 T07 T22（细化项已列 7.3）
- 本轮新增通过：T08（CTX-03/分类与 unknown 差额）、CTX-05/06/07/08、T21（对照脚本 + 差异单列）、Chrome Trace 导出
- 未执行：T09 T11 T16（宿主联动）T17（完整 12 条件）T18（长会话压力）T19（Linux 待环境）T21-E4 侧 T22 全量
- **BLOCKED：全部 E4 绑定项（等待宿主仓库地址）**

### 8.2 北极星达成状态

第一阶段成功标准（解释 E1 vs E4 性能差距）当前完成度：**基础设施验收通过**（E1-SDK / E1-CLI / E2 / E3-Heap / E3-JSONL 五条件数据齐备）；**E4 宿主已集成并实测**（pi-durable-assistant，faux 任务 44 事件落盘，Profiler Tab 可查看）；**业务目标验收**待用户在真实 Skill 负载下对照 E1 vs E4 数据出归因报告终版（采集与查看链路全部就绪）。

## 8.1 补充审计（2026-12-30）：Pi 生态轨迹类项目第二轮调研

外部调研（ChatGPT 生成，经逐项实证）新增 5 个仓库的核实结论：

| 仓库 | 实证结果 | 评估 |
|---|---|---|
| ZKiteLM/pi-trace-viewer | 真实（v0.2.0，README 详实） | 架构与本项目已落地方案同构（hooks→内存→Web UI→JSONL），无重大增量；作实现细节参考 |
| douxin/pi-agent-trace | 真实（零运行时依赖，教学定位） | **Context X-Ray / Diff / Token 三模块是 P2 CTX-06/07 的直接实现参考**（我们 P1B-4 仅覆盖 request 级总量与基础分类） |
| Dwsy/pi-provider-trace | 真实（质量高，默认 off） | **globalThis.fetch patch 层是 T02 流式边界细化（live deltas / 精确 TTFT / raw headers）的实现路径**——其 README 对官方 hook 局限的分析与本项目 P0-3 发现完全一致（after_provider_response 无 body、无流式 delta）；patch 属侵入式，必须保持默认关闭 |
| aaroncarry/pi-session-tracer | 已在 P0-2 审计（thirdparties 既有） | 无新增 |
| npxcnency-ux/pi-trace-extension | **真实活跃项目（v0.1.16）**。修正记录：初判"空壳暂缓"依据是所有 README 变体 0 字节——但该仓库本无 README（项目自述在其 CLAUDE.md），浅克隆核实含扩展源码 / Python 渲染器 / Web 检查器 / 多份 spec 文档 | **已引入 thirdparties**。功能证实：Session/step 分层追踪（step_end 聚合 thinking+text+toolCalls+usage）、JSONL 按会话落盘、三栏 Web 检查器、Fail-open 设计（与本项目 NFR-10 同理念）。参考价值：多 Agent Trace 关联与三栏检查器交互 |

**架构结论**：外部调研建议的"统一轨迹面板"五大能力（Trajectory / Agent Tree / Context Inspector / Performance / Web UI）在本项目 P1A~P1C 已全部落地并有动态验证证据；三个新参考仓库定位为 **P2/P3 深化项的源码参考**（进入 thirdparties，非运行时依赖），不新建 agent-profiler-ui 包（web-profiler 已承担）。映射：T02 流式细化 → pi-provider-trace fetch patch；CTX-06/07 上下文透视与 Diff → pi-agent-trace X-Ray/Diff。
