# fixtures-profiler

Agent Profiler P0 动态验证 fixtures（E1 / E2 / E3 通用）。

- mock-openai-server.mjs：本地 OpenAI completions SSE mock，按场景脚本返回 deterministic 响应（文本 / 工具调用 / thinking / usage / 错误）。
- capture-cli-events.mjs：用 pi-coding-agent 1.3.0 的 createAgentSession + session.subscribe 捕获完整事件流，落盘 JSON 证据。

放置于 packages/pi-adapter 下，使 import 解析到该包嵌套安装的 pi-coding-agent 1.3.0（与 E2 生产形态一致的 SDK 版本）。

运行：node capture-cli-events.mjs <scenario>，证据输出到本目录 out/。
