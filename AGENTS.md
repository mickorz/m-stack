# m-stack 开发约定

## 三原则（M2 裁决，长期有效）

1. 只迁移，不重构。
2. 不修改已验收的底座执行逻辑。
3. 未过审不发布 npm 公开版本，不在本阶段迁移非核心 Package。

## 依赖规则

- 包自身的运行时依赖必须声明在包的 package.json 中，根 package.json 只做 workspace 汇总与开发依赖（typescript 等）。
- 包间依赖通过 workspace 解析（版本号匹配），禁止跨仓库 file: 引用。
- pi 系生态（pi-durable / pi-schema / pi-ai / chord）版本必须全仓一致，当前 pin 1.8.0。

## 代码约定

- 新脚本使用 UTF-8 编码，注释与日志用中文。
- 禁止在代码中使用任何 Emoji 表情符号。
- 错误修复禁用防御性代码（null 检查吞错、try-catch 跳过），报错必须暴露根因。

## 迁移流程（后续包入仓参照）

1. 锁定来源仓库 commit。
2. 完整复制包目录，排除 node_modules 与 dist。
3. 保持源码逻辑不变，仅调整 package.json 依赖声明。
4. 独立构建与测试通过后，原仓库进入待清理状态（宿主切换完成后删除）。
