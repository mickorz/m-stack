# thirdparties

Agent Profiler（docs/2026-12-29-m-stack-agent-profiler-技术需求与集成方案-v1.md 第 2 节）引用的第三方参考项目，以 git submodule 形式锁定 commit，仅供 P0 审计与源码参考，**不作为生产依赖、不参与 workspace 构建**。

## Submodule 与文档 OSS 编号映射

| 目录 | OSS 编号 | 仓库 | 锁定 commit | 用途 |
|---|---|---|---|---|
| pi-session-tracer | OSS-01 | aaroncarry/pi-session-tracer | f2a73ad | 事件采集与 timing 逻辑参考，拆出 CLI Adapter |
| pi-context-view | OSS-02 | dimk90/pi-context-view | 919d86c（develop） | 上下文分类与估算逻辑参考 |
| pi-token-burden | OSS-03 | Whamp/pi-token-burden | c4b5bea | prompt 来源归因参考 |
| pi-context-inspector | OSS-04 | yuriteixeira/pi-context-inspector | 875e31f（v1.3.0，fork） | 详细检查交互参考；原仓库（YuGiMob）已消亡，此为 pi.dev 官方源指向的现存 fork |
| react-waterfall-timeline | OSS-05 | moonrailgun/react-waterfall-timeline | e8f043e | Web 时间线 POC 优先验证对象 |
| agent-prism | OSS-06 | evilmartians/agent-prism | 4fd371b | 可选详情面板与 OTLP 数据格式参考（Alpha，React 19+） |
| pi-otel | OSS-07 | NikiforovAll/pi-otel | bf00f53 | OTel Span 采集、标准属性参考 |
| otlp-trace-renderer-react | OSS-10 | SCX-snow/otlp-trace-renderer-react | c3e7110 | OSS-05 不适配时的备用 UI |
| pi-trace-viewer | 补充 | ZKiteLM/pi-trace-viewer | 5e5f474（v0.2.0） | 实时 Web 观测（会话树/压缩/上下文），架构与本项目已落地实现同构，作实现细节参考 |
| pi-agent-trace | 补充 | douxin/pi-agent-trace | 2719c4e | Context X-Ray / Diff / Token 三模块为 P2 CTX-06/07 的实现参考（教学定位，零运行时依赖） |
| pi-provider-trace | 补充 | Dwsy/pi-provider-trace | c6219f4 | globalThis.fetch patch 层解决官方 hook 拿不到流式 body/TTFT 的局限（与 P0-3 发现一致），为 T02 流式边界细化的实现参考；默认 off（patch 属侵入式） |
| pi-trace-extension | 补充 | npxcnency-ux/pi-trace-extension | 5441bcc（v0.1.16） | Session/step 分层追踪（step_end 聚合 thinking+text+toolCalls+usage）、JSONL 按会话落盘、三栏 Web 检查器（Python 渲染）；Fail-open 设计与本项目 NFR-10 同理念。仓库无 README，项目自述见其 CLAUDE.md |

## 未引入的引用项

- OSS-08 cloudflare/agents：仅用其 observability 文档页做 Durable telemetry 参考，不引入 monorepo。
- OSS-09 google/perfetto：超大型仓库，文档明确不直接集成平台，仅做 Chrome Trace 格式参考。

## 使用约定

- 复用源码时保留原许可证与版权声明，复用前核实 license / peer dependency / 传递依赖。
- 升级 submodule 时须重新核实实际 commit 并更新本表与需求文档中的版本记录。
- 2026-12-30 补充：pi-trace-viewer / pi-agent-trace / pi-provider-trace 经 raw README 实证后引入；pi-trace-extension 仓库无 README（所有变体 0 字节），曾误判"空壳暂缓"——经浅克隆核实为真实活跃项目（v0.1.16，含扩展源码/Python 渲染器/Web 检查器），已引入。**教训：仓库无 README ≠ 空壳，必须克隆看实际内容再下结论**。
- 恢复 submodule：`git submodule update --init thirdparties`
