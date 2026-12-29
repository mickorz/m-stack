# Agent Profiler P0 技术审计

- 日期：2026-12-29
- 状态：初版（静态核实完成；运行时验证项按三态标注，P0-3 / P0-4 的动态部分与 P0-5 / P0-6 / P0-7 待续）
- 依据：docs/2026-12-29-m-stack-agent-profiler-执行计划-v1.1.md 第 4.1 节任务定义
- 取证方式：直接读取 node_modules 内锁定版本的 .d.ts / .js 与 thirdparties submodule 源码，非上游 main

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

## 3. 事件覆盖矩阵（P0-3 / P0-4 静态部分）

三态定义：静态已验证（d.ts / 源码确认存在） / 运行时待验证（静态存在但未实测事件是否触发、载荷是否够用） / 缺口。

| 事件 | E1 原生 CLI | E2 pi-adapter | E3 durable-workflow |
|---|---|---|---|
| 模型请求配对 | 静态已验证（BeforeProviderRequestEvent / MessageEndEvent） | 静态已验证（同左 + session.subscribe 通道） | 静态已验证（GenerationHooks.beforeProviderRequest / afterResponse） |
| TTFT / 思考 / 输出 | 静态已验证（MessageStart / Update / End、ProviderStreamEvent） | 同左 | 运行时待验证（stream projection 形态待查） |
| 工具执行 | 静态已验证（ToolExecutionStart / End） | 同左 | 运行时待验证（宿主 tool 边界 + afterTools） |
| 子 Agent 因果 | 运行时待验证（BeforeAgentStartEvent + 宿主 dispatch） | 同左 | 运行时待验证（TaskGraph + dispatch.mjs） |
| 压缩生命周期 | 静态已验证（SessionBeforeCompact / SessionCompact / SessionCompactFailed） | 同左 | 静态已验证（CompactionHooks.beforeCompact 含 reason） |
| 上下文用量 | 静态已验证（getContextUsage types.d.ts:248、getSystemPrompt :252） | 同左 | 静态已验证（ContextView types.d.ts:840、UsageDoc）；方法集运行时待验证 |
| 自动压缩 / 恢复覆盖 | 运行时待验证 | 运行时待验证 | 运行时待验证（需求文档风险表指定项） |
| 运行时边界（dispatch / scheduler wait / storage commit / restore / retry backoff） | 不适用（原生 CLI 无此概念） | 运行时待验证（宿主侧） | 运行时待验证（durable-persistence.mjs、durable-runner.mjs、dispatch.mjs 内部） |
| Web delivery | 不适用 | 不适用 | 运行时待验证（E4 宿主侧） |

**四类主事件（模型请求 / 工具 / 子 Agent / 压缩）均有静态可行采集点，P0 出口门禁的静态条件初步满足**；矩阵的"运行时待验证"项由 P0-3 / P0-4 动态验证收口，任一收口失败按计划规则记缺口并触发最小无侵入替代方案评审。

## 4. 待续任务状态

| 任务 | 状态 | 阻塞项 |
|---|---|---|
| P0-3 / P0-4 动态验证 | 未开始 | 无；写最小 fixture 扩展实测事件载荷 |
| P0-5 四环境基线 | 未开始 | P0-7 产出 E4 形态后补 E4-0 |
| P0-6 时间线 POC | 未开始 | 无；react-waterfall-timeline 审计结论支持直接 POC |
| P0-7 宿主审计 | **BLOCKED** | 需要 E4 宿主应用的仓库地址 / 名称，m-stack 仓库内无该信息 |
| P0-8 决策会 | 未开始 | 待 P0 前余任务产出 |
