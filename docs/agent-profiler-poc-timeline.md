# Agent Profiler P0-6 时间线组件 POC 报告

- 日期：2026-12-29
- 验证对象：react-waterfall-timeline 1.3.0（来源：thirdparties/react-waterfall-timeline git submodule，commit e8f043e）
- 结论先行：**推荐薄适配器方案**（8 项能力 7 项原生支持，缺口集中在缩放与增量，均可在适配器层补齐）
- POC 工程：tests/fixtures/profiler-poc/（独立 npm 工程，不属 workspace）

---

## 1. POC 工程说明

目录结构：

```
tests/fixtures/profiler-poc/
  package.json                 # name: profiler-poc-fixture，独立工程，未加入 workspace
  test/
    run-poc.mjs                # 8 项能力验证 + 性能测量主脚本
    data.mjs                   # 模拟 span 数据生成器（模型请求/工具调用/等待回调 三类区间）
  vendor/react-waterfall-timeline/   # thirdparties 包的只读复制 + 本地构建产物
```

关键决策：

- thirdparties/ 下保持只读，未做任何修改。
- 组件 npm 包的 dist 产物不存在（submodule 源码状态），按任务约束将包复制到 `vendor/react-waterfall-timeline/`，用 esbuild 将 `src/index.ts` 打包为 `dist/index.mjs + dist/index.css`（external react / react-dom，jsx automatic），并改写 vendor 包内 package.json 的 exports 指向本地构建产物。
- 主工程通过 `file:vendor/react-waterfall-timeline` 引用。POC 用途，不属于生产依赖。
- 依赖：react 18.3.1 + react-dom 18.3.1（满足组件 peer 要求 react>=18）、jsdom（模拟点击）、esbuild（vendor 构建）。
- 验证方式：react-dom/server renderToString 做结构断言；jsdom + createRoot 做客户端行为断言（追加渲染、真实 dispatchEvent 模拟点击回调）。
- 运行：`cd tests/fixtures/profiler-poc && npm install && npm test`。

## 2. 组件 API 摘要

数据结构（src/components/Waterfall/types.ts）：

| 类型 | 字段 | 说明 |
|---|---|---|
| WaterfallItem | id, name, startTime?, endTime?, color?, groupId? | 单条区间；无 startTime 不显示；无 endTime 显示为渐变虚线条（运行中） |
| WaterfallGroup | id, name, color? | 分组标题，按数组顺序展示 |
| WaterfallMarker | id, time, label?, color? | 公共轴上的垂直标记线，header 与 body 各渲染一份 |

组件 Props（WaterfallProps）：

| Prop | 类型 | 默认 | 说明 |
|---|---|---|---|
| items | WaterfallItem[] | 必填 | 全量数据，受控组件 |
| groups | WaterfallGroup[] | - | 分组定义与顺序；未声明的 groupId 用 ID 兜底 |
| markers | WaterfallMarker[] | - | 垂直时间标记 |
| mini | boolean | false | 6px 紧凑条模式（隐藏表头/标签/标记） |
| interactive | boolean | true | false 时禁用 tooltip 与点击回调 |
| labelWidth / rowHeight / rulerHeight | number | 200 / 32 / 40 | 左侧标签列宽、行高、标尺高 |
| onItemClick / onLabelClick | (item) => void | - | 点击 bar / 点击标签回调，返回完整 item 对象 |
| onItemHover | (item \| null) => void | - | 悬停回调 |
| renderTooltip | (item, position) => ReactNode | 内置 | 自定义 tooltip |

关键实现机制（源码结论）：

- 时间范围由 `calculateTimeRange(items, markers)` 从**全量 items 与 markers 聚合**计算，无法手动指定范围或窗口（这是缩放能力缺失的根源）。
- 所有 bar 以百分比定位（left/width %），宽度自适应容器，最小宽度钳制 0.5% / 4px，保证微小区间可见。
- 运行中条目（无 endTime）：渲染 dashed 渐变条，延伸到轴末端，整体范围自动外扩 20% 留出渐变空间。
- `WaterfallItem` 未做 React.memo，无虚拟化：items 引用变化即整表重渲（DOM 节点按 key 复用）。
- SSR 友好：SmartTooltip 有 `typeof document` 保护，renderToString 无 window/document 依赖。

## 3. 逐项验证结果

| # | 能力 | 结果 | 验证方式与证据 |
|---|---|---|---|
| C1 | 多 Agent 分组 | PASS | items 带 groupId + groups 声明顺序，SSR 输出两个 `role="group"` section 与 2 个 group-header，顺序与 groups 定义一致 |
| C2 | 同组多行区间 | PASS | 模型请求/工具调用/等待回调各占独立一行（独立 label + 独立 bar），同组内行数不受限 |
| C3 | 公共时间轴对齐 | PASS | 全图仅 1 个标尺头（waterfall-header-timeline）；不同分组中 startTime=100 的两条 bar left 均为 16.67%，位置完全一致 |
| C4 | 运行中区间 | PASS | 无 endTime 条目渲染为 `waterfall-item-bar dashed` 渐变条（无 background-color，用 currentColor 渐变），延伸至轴末端；范围自动外扩 20% |
| C5 | 增量追加数据 | PASS（有代价） | jsdom 客户端验证：100 条追加 1 条后被接受并渲染（bar 100 到 101，新条目可见）；DOM 节点按 key 复用（首节点引用未变）。但无增量 API：范围扩大触发全量重算重渲（既有 bar width 2.45% 到 0.5%，性能测量亦证实追加 1 条成本与全量重渲相当）。另注意范围变化时所有 bar 重排，视觉上会跳动 |
| C6 | 点击选择回调 | PASS | jsdom dispatchEvent 模拟真实点击：onItemClick 返回完整 span 数据对象（id/name/groupId/startTime/endTime/color 一致）；onLabelClick 同样返回该条数据 |
| C7 | 时间标记 marker | PASS | marker 线渲染 4 处（header 与 body 各两份）、标签 2 处，中文标签正常；marker 时间参与公共轴计算（远处 marker t=2000 把轴撑大后原 bar 压缩到 10%），适合做压缩事件标记 |
| C8 | 缩放/横向滚动 | FAIL | WaterfallProps 无任何 zoom/viewport/window/scale 类 prop；CSS 无 overflow-x auto/scroll（body 仅 overflow-y:auto）；定位全为百分比、标尺按全量 min/max 自动生成。组件不暴露缩放 API；横向滚动只能靠外层容器放大整体宽度模拟，时间窗口裁剪需调用方自行实现 |

汇总：7/8 项通过。唯一硬缺口是 C8（无缩放/滚动 API），C5 有代价（无增量路径、范围变化全量重排）。

## 4. 性能测量

环境：Node v24.18.0 / Windows，react-dom/server renderToString，数据为 4 个 Agent 分组的模拟 span（每条时长 20~220ms 随机），3 次运行取中位。

| 场景 | 耗时 | 产物 |
|---|---|---|
| SSR 渲染 N=1000 | 中位 25.9ms（25.6 / 25.9 / 29.4ms） | HTML 324KB |
| SSR 渲染 N=5000 | 中位 126.9ms（112.7 / 126.9 / 155.3ms） | HTML 1595KB |
| N=5000 全量重渲（同 props） | 127.7ms | - |
| N=5000 追加 1 条后重渲 | 114.2ms | 与全量重渲相当，证实无增量路径 |
| N=5000 jsdom 客户端首挂载（参考值，非真实浏览器布局） | 约 1084ms | 5000 行 DOM 构建成本 |

性能结论：

- SSR 侧每千条约 25ms，5000 条 130ms 量级，单次全量渲染可接受；但Profiler 时间线是高频交互场景，每次追加都全量重渲需要节流。
- 更大的风险在**客户端 DOM 规模**：组件无虚拟化，5000 行即 5000 个行 DOM（每行含 label/bar），真实浏览器中一次性挂载与重排代价高。数据规模应控制在数百行量级，超出部分由适配器裁剪或聚合。

## 5. 结论与建议：薄适配器

三选一结论：**薄适配器（推荐）**。

理由：

1. 核心能力 7/8 原生支持：分组、多行、公共轴对齐、运行中条、marker、点击回调、SSR 都验证通过，自绘需要重做标尺、百分比对齐、渐变条、tooltip 等，工作量不成比例。
2. 缺口可在适配器层补齐，不必动组件源码：
   - 缩放：利用"范围由 items 聚合计算"的特性反向操作，适配器按可视时间窗口裁剪 items（可附加窗口边界两个虚拟锚点 span 保证刻度），组件范围即自动等于窗口，滚轮/拖动映射为窗口滑动。代价是窗口变化触发全量重渲，配合节流（约 100ms 级）可接受。
   - 增量：组件只接受全量 items，适配器内部缓冲新 span，按 200~500ms 或批次合并后整表刷新；Profiler 场景下追加频率可控。
   - 大数据量：适配器限制每 Agent 可见行数（折叠/聚合为汇总行），超出窗口的历史 span 不传给组件，规避无虚拟化的 DOM 规模风险。
   - bar 跳动：窗口固定后范围稳定，追加不再引起既有 bar 重排。
3. 直接用不可行：缩放/滚动缺失是交互硬需求（Profiler 需要看长时间运行的局部细节），且全量重渲叠加范围跳动会直接影响体验。
4. 自绘暂不必要：组件体量小（vendor 构建产物 JS 约 19KB），适配器与组件的接触面窄（仅 WaterfallProps 一层），若后续发现窗口缩放体验无法在适配器层满足，再升级自绘的替换成本可控。

薄适配器架构：

```mermaid
flowchart TD
    A[Profiler span 数据流] --> B[适配器数据缓冲与合并]
    B --> C[时间窗口状态管理]
    C --> D[按窗口裁剪 items 与 markers]
    D --> E[Waterfall 组件受控渲染]
    E --> F[onItemClick 映射回 span 选中态]
    C --> G[滚轮缩放与拖动平移事件]
    G --> C
```

需要适配器显式处理的组件行为清单：

- 范围自动聚合：不要把全量数据传给组件，永远传窗口内数据。
- 运行中条目会外扩范围 20%：窗口右边界放一个锚点，避免轴宽跳动。
- marker 参与范围计算：范围外 marker 会撑大轴，裁剪时同样过滤。
- 迷你模式 mini 可用于总览条，与主视图联动做导航。

## 6. 后续工作建议

1. 按 P1C-2 计划实现 trace-ui Timeline 组件时，以本报告的适配器清单为输入，props 输入 profiler span 语义（不绑定具体后端）。
2. 真实浏览器中补充验证：窗口缩放节流下的实际帧率、1000 行级数据的滚动流畅度（本 POC 的 jsdom 数字仅为参考）。
3. 若采纳薄适配器，thirdparties/react-waterfall-timeline 维持 submodule 引入；发布形态（vendor 复制构建或 npm 公网包）在 D-D 决策点再定。

## 7. 引用说明

- 组件源码与类型定义：thirdparties/react-waterfall-timeline（commit e8f043e），核心文件 src/components/Waterfall/{types.ts, Waterfall.tsx, WaterfallItem.tsx, WaterfallMarkers.tsx, WaterfallRuler.tsx, utils.ts}
- POC 验证脚本：tests/fixtures/profiler-poc/test/run-poc.mjs（可重复执行，输出与本文数字一致的 pass/fail 与性能数据）
- 任务背景：docs/2026-12-29-m-stack-agent-profiler-执行计划-v1.1.md（P0-6 定义与 D-D 决策点）
- React SSR：https://react.dev/reference/react-dom/server/renderToString
- jsdom（模拟点击环境）：https://github.com/jsdom/jsdom
- 组件上游仓库：https://github.com/moonrailgun/react-waterfall-timeline
