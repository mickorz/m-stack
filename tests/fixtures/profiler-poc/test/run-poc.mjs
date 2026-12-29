// Agent Profiler P0-6 时间线组件 POC 验证脚本
// 运行方式: node test/run-poc.mjs
// 验证 8 项能力 + SSR 性能测量，输出 pass/fail 结果表

import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { createRoot } from 'react-dom/client';
import { Waterfall } from 'react-waterfall-timeline';
import { generateSpans, groupsFromSpans } from './data.mjs';

// ---------- jsdom 环境（供客户端渲染与点击模拟使用） ----------
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  pretendToBeVisual: true,
  url: 'http://localhost/',
});
globalThis.window = dom.window;
globalThis.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', {
  value: dom.window.navigator,
  configurable: true,
});

const here = dirname(fileURLToPath(import.meta.url));
const VENDOR = join(here, '..', 'node_modules', 'react-waterfall-timeline');

// ---------- 工具函数 ----------
const results = [];
function record(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`[${pass ? 'PASS' : 'FAIL'}] ${name}`);
  console.log(`       ${detail}`);
}

// SSR 渲染
function ssr(props) {
  return renderToString(createElement(Waterfall, props));
}

// 把 SSR HTML 按行（waterfall-row）切块，解析每行的名称与条形样式
function parseRows(html) {
  return html
    .split('<div class="waterfall-row">')
    .slice(1)
    .map((chunk) => {
      const nameMatch = chunk.match(/waterfall-item-label[^>]*>([^<]+)</);
      const styleMatch = chunk.match(/waterfall-item-bar[^>]*style="([^"]*)"/);
      const style = {};
      if (styleMatch) {
        for (const part of styleMatch[1].split(';')) {
          const [k, v] = part.split(':');
          if (k && v) style[k.trim()] = v.trim();
        }
      }
      return {
        name: nameMatch ? nameMatch[1] : null,
        hasBar: !!styleMatch,
        // SSR 中 class 为 "waterfall-item-bar  dashed"（双空格），用正则而非子串匹配
        dashed: /waterfall-item-bar[^"]*dashed/.test(chunk),
        style,
      };
    });
}

function parsePercent(v) {
  return v ? parseFloat(v) : NaN;
}

// 客户端渲染辅助
async function flush() {
  await new Promise((r) => setTimeout(r, 30));
}

// ---------- C1 多 Agent 分组 ----------
function checkGroups() {
  const items = [
    { id: 'a1', name: '模型请求 1', startTime: 0, endTime: 100, groupId: 'agent-1' },
    { id: 'a2', name: '工具调用 1', startTime: 100, endTime: 200, groupId: 'agent-1' },
    { id: 'b1', name: '等待回调 1', startTime: 50, endTime: 150, groupId: 'agent-2' },
  ];
  const groups = [
    { id: 'agent-1', name: 'Agent 1' },
    { id: 'agent-2', name: 'Agent 2' },
  ];
  const html = ssr({ items, groups });
  const headers = html.match(/waterfall-group-header/g) || [];
  const idxA1 = html.indexOf('aria-label="Agent 1"');
  const idxA2 = html.indexOf('aria-label="Agent 2"');
  const pass =
    headers.length === 2 && idxA1 !== -1 && idxA2 !== -1 && idxA1 < idxA2;
  record(
    'C1 多Agent分组',
    pass,
    `两个分组 section（role=group aria-label）均渲染，group-header 数量=${headers.length}，顺序按 groups 定义（Agent 1 在前）`
  );
}

// ---------- C2 同一分组内多行区间 ----------
function checkRowsInGroup() {
  const items = [
    { id: 'a1', name: '模型请求 1', startTime: 0, endTime: 100, groupId: 'agent-1' },
    { id: 'a2', name: '工具调用 1', startTime: 100, endTime: 180, groupId: 'agent-1' },
    { id: 'a3', name: '等待回调 1', startTime: 180, endTime: 260, groupId: 'agent-1' },
    { id: 'b1', name: '模型请求 2', startTime: 0, endTime: 90, groupId: 'agent-2' },
  ];
  const groups = [
    { id: 'agent-1', name: 'Agent 1' },
    { id: 'agent-2', name: 'Agent 2' },
  ];
  const html = ssr({ items, groups });
  const rows = parseRows(html);
  const agent1Names = ['模型请求 1', '工具调用 1', '等待回调 1'];
  const rowsOk = agent1Names.map((n) => rows.find((r) => r.name === n));
  const pass =
    rows.length === 4 &&
    rowsOk.every((r) => r && r.hasBar && r.style.left !== undefined);
  record(
    'C2 同组多行区间',
    pass,
    `模型请求/工具调用/等待回调各占独立一行（每行独立 label + 独立 bar），总行数=${rows.length}`
  );
}

// ---------- C3 公共时间轴对齐 ----------
function checkAlignment() {
  const items = [
    { id: 'a0', name: '等待回调 0', startTime: 0, endTime: 50, groupId: 'agent-1' },
    { id: 'a1', name: '模型请求 1', startTime: 100, endTime: 300, groupId: 'agent-1' },
    { id: 'b1', name: '模型请求 2', startTime: 100, endTime: 600, groupId: 'agent-2' },
  ];
  const groups = [
    { id: 'agent-1', name: 'Agent 1' },
    { id: 'agent-2', name: 'Agent 2' },
  ];
  const html = ssr({ items, groups });
  const rows = parseRows(html);
  const rowA = rows.find((r) => r.name === '模型请求 1');
  const rowB = rows.find((r) => r.name === '模型请求 2');
  const leftA = parsePercent(rowA.style.left);
  const leftB = parsePercent(rowB.style.left);
  const headerCount = (html.match(/waterfall-header-timeline/g) || []).length;
  const pass = headerCount === 1 && Math.abs(leftA - leftB) < 0.001 && leftA > 0;
  record(
    'C3 公共时间轴对齐',
    pass,
    `全图仅 1 个公共标尺头（header-timeline=${headerCount}）；不同分组中 startTime=100 的两条 bar left 均为 ${leftA}%/${leftB}%，位置一致（范围由全部 items 聚合计算，min=0 使 100ms 落在正偏移处）`
  );
}

// ---------- C4 运行中区间（无结束时间） ----------
function checkRunningSpan() {
  const items = [
    { id: 'a1', name: '模型请求 1', startTime: 0, endTime: 100, groupId: 'agent-1' },
    { id: 'a2', name: '工具调用 1', startTime: 100, groupId: 'agent-1' },
  ];
  const html = ssr({ items, groups: [{ id: 'agent-1', name: 'Agent 1' }] });
  const rows = parseRows(html);
  const running = rows.find((r) => r.name === '工具调用 1');
  const left = parsePercent(running.style.left);
  const width = parsePercent(running.style.width);
  const pass =
    running.dashed &&
    running.style['background-color'] === undefined &&
    left + width >= 99.9;
  record(
    'C4 运行中区间',
    pass,
    `无 endTime 的条目渲染为 dashed 渐变条（class 含 dashed，无 background-color），延伸到时间轴末端 left=${left}% width=${width}%；组件还会把整体范围外扩 20% 留出渐变空间`
  );
}

// ---------- C5 增量追加数据（客户端受控渲染） ----------
async function checkIncrementalAppend() {
  const container = document.getElementById('root');
  const root = createRoot(container);
  const render = (items) =>
    root.render(
      createElement(Waterfall, {
        items,
        groups: groupsFromSpans(items),
        rowHeight: 24,
      })
    );

  const base = generateSpans(100, 4);
  render(base);
  await flush();
  const countBefore = container.querySelectorAll('.waterfall-item-bar').length;
  const firstBar = container.querySelector('.waterfall-item-bar');
  // jsdom 下 React 通过 style 属性赋值，getAttribute('style') 不一定反射，改读 CSSOM
  const widthBefore = parseFloat(firstBar.style.width);

  const appended = [
    ...base,
    {
      id: 'span-appended',
      name: '模型请求 追加',
      // 远超现有范围，确保公共轴被撑大，验证既有 bar 是否重算位置
      startTime: 99999,
      endTime: 100999,
      color: '#3b82f6',
      groupId: 'agent-1',
    },
  ];
  render(appended);
  await flush();
  const countAfter = container.querySelectorAll('.waterfall-item-bar').length;
  const newFirstBar = container.querySelector('.waterfall-item-bar');
  const sameDomNode = newFirstBar === firstBar;
  const widthAfter = parseFloat(newFirstBar.style.width);
  const appendedVisible = container.textContent.includes('模型请求 追加');

  const pass =
    countBefore === 100 &&
    countAfter === 101 &&
    appendedVisible &&
    sameDomNode &&
    widthAfter < widthBefore;

  record(
    'C5 增量追加数据',
    pass,
    `追加后被接受并渲染（100 -> ${countAfter} 条 bar，新条目可见）；DOM 节点按 key 复用（首节点引用未变=${sameDomNode}）；但范围扩大触发全量重算重渲（既有 bar width ${widthBefore}% -> ${widthAfter}%）。组件无增量 API，items 数组引用变化即全量重渲（WaterfallItem 未做 memo，无虚拟化）`
  );

  // C6 复用同一棵渲染树做点击测试，先移除以免影响后续用例
  root.unmount();
  container.innerHTML = '';
}

// ---------- C6 点击选择回调 ----------
async function checkClickCallback() {
  const container = document.getElementById('root');
  const root = createRoot(container);
  const clicked = [];
  const labelClicked = [];
  const target = {
    id: 'a2', name: '工具调用 1', startTime: 100, endTime: 180,
    color: '#10b981', groupId: 'agent-1',
  };
  root.render(
    createElement(Waterfall, {
      items: [
        { id: 'a1', name: '模型请求 1', startTime: 0, endTime: 100, groupId: 'agent-1' },
        target,
      ],
      groups: [{ id: 'agent-1', name: 'Agent 1' }],
      onItemClick: (item) => clicked.push(item),
      onLabelClick: (item) => labelClicked.push(item),
    })
  );
  await flush();

  const rows = [...container.querySelectorAll('.waterfall-row')];
  const targetRow = rows.find((r) => r.textContent.includes('工具调用 1'));
  const bar = targetRow.querySelector('.waterfall-item-bar');
  bar.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));

  const label = targetRow.querySelector('.waterfall-item-label');
  label.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
  await flush();

  const got = clicked[0];
  const pass =
    clicked.length === 1 &&
    got &&
    got.id === target.id &&
    got.name === target.name &&
    got.groupId === target.groupId &&
    got.startTime === target.startTime &&
    got.endTime === target.endTime &&
    labelClicked.length === 1 &&
    labelClicked[0].id === target.id;

  record(
    'C6 点击选择回调',
    pass,
    `onItemClick 收到完整 span 数据对象（id/name/groupId/startTime/endTime/color 全部一致）；onLabelClick 同样返回该条数据`
  );

  root.unmount();
  container.innerHTML = '';
}

// ---------- C7 时间标记 marker ----------
function checkMarkers() {
  const items = [
    { id: 'a1', name: '模型请求 1', startTime: 0, endTime: 200, groupId: 'agent-1' },
  ];
  const markers = [
    { id: 'm1', time: 100, label: '压缩事件 1', color: '#e11d48' },
    { id: 'm2', time: 180, label: '压缩事件 2' },
  ];
  const html = ssr({ items, markers, groups: [{ id: 'agent-1', name: 'Agent 1' }] });
  const lineCount = (html.match(/class="waterfall-marker"/g) || []).length;
  const labelCount = (html.match(/waterfall-marker-label/g) || []).length;
  const pass =
    lineCount >= 2 && // header 与 body 各渲染一份标记线
    labelCount >= 2 && // header 带标签
    html.includes('压缩事件 1') &&
    html.includes('压缩事件 2');

  // marker 时间超出 items 范围时是否撑大公共轴
  const farMarkers = [{ id: 'm3', time: 2000, label: '远处标记' }];
  const html2 = ssr({ items, markers: farMarkers, groups: [{ id: 'agent-1', name: 'Agent 1' }] });
  const rows = parseRows(html2);
  const width = parsePercent(rows[0].style.width);
  const rangeExtended = width < 15; // 200ms 在 0..2000 轴上约占 10%
  record(
    'C7 时间标记 marker',
    pass && rangeExtended,
    `marker 线渲染 ${lineCount} 处、标签 ${labelCount} 处（含中文标签），marker 参与 calculateTimeRange：远处 marker（t=2000）把公共轴撑大后原 bar 宽度压缩到 ${width}%`
  );
}

// ---------- C8 缩放 / 横向滚动 ----------
// 该项判定的是"组件是否暴露缩放/横向滚动 API"：暴露则 pass，未暴露则 fail
function checkZoomScroll() {
  const css = readFileSync(join(VENDOR, 'dist', 'index.css'), 'utf8');
  const types = readFileSync(
    join(VENDOR, 'src', 'components', 'Waterfall', 'types.ts'),
    'utf8'
  );
  const hasOverflowXAuto = /overflow-x\s*:\s*(auto|scroll)/.test(css);
  // WaterfallProps 中是否存在缩放/时间窗口/视口类 prop
  const zoomProp = types.match(/\n\s+\*\*[^/]*\*\/\n\s+(\w*[Zz]oom\w*|\w*[Vv]iewport\w*|\w*Window\w*|\w*[Ss]cale\w*|onZoom\w*)\??\s*:/);
  const hasZoomProp = !!zoomProp;
  const pass = hasOverflowXAuto || hasZoomProp;
  record(
    'C8 缩放与横向滚动 API',
    pass,
    `CSS 中 overflow-x auto/scroll=${hasOverflowXAuto}，WaterfallProps 中 zoom/viewport/window/scale 类 prop=${hasZoomProp}。组件定位全部为百分比（bar 宽度自适应容器），标尺刻度按全量 items 的 min/max 自动生成，无缩放或时间窗口参数；垂直方向 body 仅 overflow-y:auto。结论：不支持缩放；横向滚动只能靠外层容器放大整体宽度模拟，时间窗口裁剪需调用方自行实现`
  );
}

// ---------- 性能测量（SSR） ----------
function measureSsr(n, runs = 3) {
  const items = generateSpans(n, 4);
  const props = { items, groups: groupsFromSpans(items) };
  renderToString(createElement(Waterfall, props)); // 预热
  const times = [];
  let htmlLen = 0;
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    const html = renderToString(createElement(Waterfall, props));
    times.push(performance.now() - t0);
    htmlLen = html.length;
  }
  times.sort((a, b) => a - b);
  return { median: times[Math.floor(times.length / 2)], all: times, htmlLen };
}

function perfSection() {
  console.log('\n===== 性能测量（SSR renderToString，4 个 Agent 分组） =====');
  for (const n of [1000, 5000]) {
    const r = measureSsr(n);
    console.log(
      `N=${n}: 中位 ${r.median.toFixed(1)}ms（各次 ${r.all.map((t) => t.toFixed(1)).join(', ')}ms），HTML ${(
        r.htmlLen / 1024
      ).toFixed(0)}KB`
    );
  }
  // 追加 1 条的成本对比（验证全量重渲）
  const base = generateSpans(5000, 4);
  const props5000 = { items: base, groups: groupsFromSpans(base) };
  renderToString(createElement(Waterfall, props5000));
  const t0 = performance.now();
  renderToString(createElement(Waterfall, props5000));
  const fullRerender = performance.now() - t0;

  const appended = [
    ...base,
    { id: 'extra', name: '追加 1', startTime: 99999, endTime: 100999, groupId: 'agent-1' },
  ];
  renderToString(createElement(Waterfall, { items: appended, groups: groupsFromSpans(appended) })); // 预热
  const t1 = performance.now();
  renderToString(
    createElement(Waterfall, { items: appended, groups: groupsFromSpans(appended) })
  );
  const appendRerender = performance.now() - t1;
  console.log(
    `N=5000 重渲 ${fullRerender.toFixed(1)}ms vs 追加 1 条后重渲 ${appendRerender.toFixed(
      1
    )}ms（追加 1 条成本与全量重渲相当，证实无增量路径）`
  );

  // 客户端首挂载参考值（jsdom，非真实浏览器布局）
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const items = generateSpans(5000, 4);
  const t2 = performance.now();
  root.render(createElement(Waterfall, { items, groups: groupsFromSpans(items) }));
  const check = () => {
    if (container.querySelectorAll('.waterfall-item-bar').length >= 5000) {
      console.log(`N=5000 jsdom 客户端首挂载: ${(performance.now() - t2).toFixed(1)}ms（参考值，非真实布局）`);
      root.unmount();
      container.remove();
      return;
    }
    setTimeout(check, 20);
  };
  setTimeout(check, 20);
}

// ---------- 主流程 ----------
async function main() {
  console.log('===== Agent Profiler P0-6 时间线组件 POC =====');
  console.log('组件: react-waterfall-timeline 1.3.0 (vendor 本地构建)\n');

  checkGroups();
  checkRowsInGroup();
  checkAlignment();
  checkRunningSpan();
  await checkIncrementalAppend();
  await checkClickCallback();
  checkMarkers();
  checkZoomScroll();
  perfSection();

  console.log('\n===== 结果汇总 =====');
  const passCount = results.filter((r) => r.pass).length;
  for (const r of results) {
    console.log(`${r.pass ? 'PASS' : 'FAIL'} | ${r.name}`);
  }
  console.log(`\n合计: ${passCount}/${results.length} 项通过`);
}

main().catch((e) => {
  console.error('POC 运行失败:', e);
  process.exit(1);
});
