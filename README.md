# m-stack

个人公共技术基础设施 Monorepo。所有公共 Package 的唯一源码管理中心，业务项目只消费这些能力，不再分别维护公共组件。

## 包清单

| 包 | 目录 | 版本 | 说明 |
| --- | --- | --- | --- |
| `@pi-agentic-workflow/core` | packages/core | 0.1.0 | Workflow 执行内核：DSL 原语、调度器、注入缝合点、checkpoint、事件。Host-agnostic |
| `@pi-durable-bot/durable-workflow` | packages/durable-workflow | 0.2.0 | 统一持久化执行底座运行时：Agent 持久化执行 + Workflow Core 集成 |
| `@pi-durable-bot/workflow-client` | packages/workflow-client | 0.1.0 | TypeScript 远程客户端 SDK：只负责 HTTP 调用与轮询，零运行时依赖 |

## 常用命令

```bash
npm install        # 安装全部 workspace 依赖
npm run build      # 构建 core 与 workflow-client
npm test           # 构建 + workflow-client 测试 + 根级冒烟验收
```

针对单个包：

```bash
npm run build -w @pi-agentic-workflow/core
npm run test -w @pi-durable-bot/workflow-client
npm pack -w @pi-durable-bot/workflow-client
```

## 迁移基线

三包于 2026-12-22 自以下源仓库 commit 平移，源码逻辑未改动（除依赖声明）：

| 来源 | commit | 迁移内容 |
| --- | --- | --- |
| mickorz/pi-agentic-workflow | `c01181e` | packages/core |
| mickorz/pi-durable-bot | `bedbee0` | packages/durable-workflow、packages/workflow-client |

迁移验证通过后，本仓库成为这三个 Package 的唯一维护源；原仓库将在宿主切换（M3）完成后清理重复源码。

## 路线图

- [x] M0 双仓库依赖审计（docs/M0-双仓库依赖审计.md）
- [x] M1 Monorepo 骨架
- [x] M2 三个核心 Package 迁移
- [x] M3 原有宿主切换依赖（paw `59c3761` / pda `4dab166`）
- [ ] M4 mstack 本地联调工具
- [ ] M5 版本管理与统一分发
- [ ] M6 跨项目安装及开发验证
