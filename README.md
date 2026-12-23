# m-stack

个人公共技术基础设施 Monorepo。所有公共 Package 的唯一源码管理中心，业务项目只消费这些能力，不再分别维护公共组件。

## 包清单

| 包 | 目录 | 版本 | 说明 |
| --- | --- | --- | --- |
| `@mickorz/workflow-core` | packages/core | 0.1.0 | Workflow 执行内核：DSL 原语、调度器、注入缝合点、checkpoint、事件。Host-agnostic |
| `@mickorz/durable-workflow` | packages/durable-workflow | 0.2.0 | 统一持久化执行底座运行时：Agent 持久化执行 + Workflow Core 集成 |
| `@mickorz/workflow-client` | packages/workflow-client | 0.1.0 | TypeScript 远程客户端 SDK：只负责 HTTP 调用与轮询，零运行时依赖 |
| `@mickorz/file-watch` | packages/file-watch | 0.1.0 | 文件监控：事件与快照双层检测、防抖、冷却期、状态 checkpoint |
| `@mickorz/pm-service` | packages/pm-service | 0.1.0 | PM2 服务生命周期管理：守护进程、日志滚动、登录自启（需外部 PM2 CLI） |
| `@mickorz/storage-jsonl` | packages/storage-jsonl | 0.1.0 | WorkflowPersistence 的 JSONL 实现：状态迁移、Journal 回放、事件序列 |
| `@mickorz/pi-adapter` | packages/pi-adapter | 0.1.0 | Pi Agent 会话执行适配器：独立会话、工具权限、模型解析、Token 统计（pin pi-coding-agent 1.3.0 / pi-ai 1.4.0） |
| `@mickorz/channel` | packages/channel | 0.1.0 | 消息渠道接入：Gateway、意图路由、任务分发、通知 Outbox、审计日志（微信桥接由宿主注入） |

## 安装（业务项目）

GitHub Packages 即使公开包也要求读取认证。业务项目根目录 `.npmrc`：

```
@mickorz:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=<你的 PAT，需 read:packages>
```

```bash
npm install @mickorz/workflow-client
```

## 修复公共包 Bug（本地源码切换）

```bash
mstack link workflow-client        # 依赖挂载 m-stack 本地源码（原值备份 .mstack-state.json）
mstack watch workflow-client       # 修改源码即时构建
mstack unlink workflow-client      # 验证完成后恢复固定版本
```

`mstack link durable-workflow --with-deps` 会成组挂载其依赖的 `workflow-core`，并验证模块实例一致，避免本地 core 与 registry core 双实例。

发布与部署前务必 `mstack unlink` 恢复固定版本引用（package-lock.json 会随 link 变更）。

## mstack CLI

```bash
mstack list / status / doctor      包清单 / 构建与解析状态 / 版本一致性诊断
mstack build [包] / watch 包       构建 / 监听构建
mstack publish [包] --check-only   发布前置检查（拒绝本地路径依赖）
```

## 发布流程

发布走 GitHub Actions（workflow_dispatch），按拓扑序 workflow-core → durable-workflow → workflow-client：

```bash
gh workflow run publish -f package=all     # 或指定单个包
```

本地发布（需 PAT 含 write:packages）：`mstack publish`。发布配置由各包 `publishConfig.registry`（npm.pkg.github.com）约束，CI 前置 job 拒绝任何 `file:`/`link:` 本地路径依赖。可见性默认私有（个人开发组件），公开需在 GitHub 包页面手动确认。

## 迁移基线

三包于 2026-12-22 自以下源仓库 commit 平移，源码逻辑未改动（除依赖声明与命名空间切换）：

| 来源 | commit | 迁移内容 |
| --- | --- | --- |
| mickorz/pi-agentic-workflow | `c01181e` | packages/core |
| mickorz/pi-durable-bot | `bedbee0` | packages/durable-workflow、packages/workflow-client |

M3 起宿主（pi-agentic-workflow / pi-durable-bot）仅作为消费方引用本仓库；M5 起统一命名空间为 `@mickorz`，旧 scope（@pi-agentic-workflow / @pi-durable-bot）废弃。

## 路线图

- [x] M0 双仓库依赖审计（docs/M0-双仓库依赖审计.md）
- [x] M1 Monorepo 骨架
- [x] M2 三个核心 Package 迁移
- [x] M3 原有宿主切换依赖（paw `59c3761` / pda `4dab166`）
- [x] M4 mstack 本地联调工具
- [x] M5 版本管理与统一分发（@mickorz 三包已发布 GitHub Packages, CI 验证独立安装）
- [x] M6 跨项目安装及开发验证（GameStudio 已接入）
- [x] Batch A: file-watch / pm-service / storage-jsonl 入仓发布
- [x] Batch B: pi-adapter / channel 入仓发布（八组件冻结）
