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

### 3.1 遗留项（P0 第二轮收口）

| 遗留 | 说明 | 下一步 |
|---|---|---|
| 压缩动态触发未复现 | settings.compaction.reserveTokens + 多轮大输入未触发 compact span；触发判定依赖 entries 估算而非 provider usage | 按需求文档 compaction 语义设计压缩 fixture（大 entries + 阈值），与 CompactionHooks 注册（defineExtension + hook(GenerationTask, handlers) + registry，路径已定位）一并验证 |
| 子 Agent 因果实测 | durable 侧需嵌套 task 场景；CLI 侧需宿主 dispatch 场景 | 归因 fixture 第二轮补 |
| aborted stopReason 细节 | abort 后 agent_end.messages[0].stopReason 未捕获到 aborted 值 | P1B 适配器实现时用完整调试环境确认 |

### 3.2 上下文归因专项发现（评审补充要求3，动态验证完成）

场景：skill 注入大 system prompt → 大文本工具返回（30KB）→ 第二轮总结。证据：fixtures-profiler/out/attribution-cli.json。

1. **getContextUsage().tokens 口径为 provider usage projected**：数值与上轮 mock usage 合计完全一致（252→252），不反映 entries 实际大小，且轮间滞后——**不能单独用于来源归因**，CTX 口径规则（estimate / provider usage / projected 分离）在 1.3.0 得到实证。
2. **来源归因可由 entries 级 diff 完成**：sessionManager.getEntries() 逐条（类型 + 字节量）可观测，第一轮新增 7 条 / 8278B（含 tool result 大文本 entry），第二轮新增 2 条 / 834B。
3. **tool result 有内置截断**：30KB 工具返回实际入库 entry 约 6.2KB（DEFAULT_MAX_BYTES 截断），归因 bytes 口径应按 entry 存储量而非原始返回量。
4. 归因专项中的压缩步骤未执行（依赖遗留项 1）。

### 3.3 采集通道结论（P0-3）

CLI 侧两条采集通道分工明确：

- **session.subscribe**：agent / turn / message 生命周期、流式 delta、工具起止、压缩事件、auto_retry（含 delayMs）、usage——生命周期与耗时归因主通道；
- **Extension（ResourceLoader.extensionFactories 注入 InlineExtension）**：before_provider_headers（可注入 header，跨进程 trace 身份传播的官方通道）、before_provider_request / after_provider_response（请求配对）、provider_stream_event（原始块，TTFT 精确测量）。

陷阱记录：extension handler 必须显式不返回值，返回非 undefined 会被当作事件处理结果（如替换 payload）引发请求异常与重试（E1-2 首轮基线 14.2s 异常的根因，已修复并重测）。

## 4. P0-5 基线与 P0-6 POC 结论

- 四层基线（E1 三条件 / E2 / E3 三微基准）结果与解读：docs/agent-profiler-benchmark.md。核心结论：durable 原生 telemetry 开销 ≈ 0（≤0.2ms，噪声内）；CLI 内存 collector 最坏实现 +16.6ms 为上界参考；封装层 +14.1ms 进入归因报告。
- 时间线 POC（P0-6）：docs/agent-profiler-poc-timeline.md，7/8 能力通过，缩放缺失用时间窗口裁剪反向实现，**结论：薄适配器**（供 D-D 裁决）；POC 工程 tests/fixtures/profiler-poc/（独立 npm 工程，不入 workspace）。

## 5. 待续任务状态

| 任务 | 状态 | 阻塞项 |
|---|---|---|
| P0-3 / P0-4 遗留（压缩触发、子 Agent 因果实测） | 第二轮 | 无 |
| P0-5 完整基线（E4 条件、真实模型对照、噪声扩样） | 部分 | E4 宿主 |
| P0-6 | 完成（结论：薄适配器） | — |
| P0-7 宿主审计 | **BLOCKED** | 需要 E4 宿主应用的仓库地址 / 名称（用户提及可能是 pi-durable-bot 或其他 m-stack 业务应用，待确认） |
| P0-8 决策会 | 未开始 | 待遗留收口后召开；D-D 可依据 POC 报告先行裁决 |
