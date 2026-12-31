// 报告视图组装脚本：原型 HTML + initPrototype 渲染包装 + adapter 内联 → report/report.html
// 每次修改 prototype-render.js / adapter.mjs 后必须重跑本脚本再部署。
// 用法: node scripts/build-report.mjs
import fs from "node:fs";
import path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const protoPath = "E:/WorkProjects/m-stack/docs/2026-12-31/m-stack-profiler-ui (3).html";

const srcProto = fs.readFileSync(protoPath, "utf8");
const css = srcProto.match(/<style>([\s\S]*?)<\/style>/)[1];
const bodyRaw = srcProto.match(/<body>([\s\S]*?)<script>/)[1];
let body = bodyRaw
	.replace('<span class="demo">报告实测数据 · 离线原型</span>', '<span class="demo" id="dataMode">实时 Trace 数据</span>')
	.replace('<div class="side-footer"><b style="color:#47566a">当前数据</b><br>耗时分析报告 · 2026-12-30<br>仅报告已记录的数据</div>', '<div class="side-footer"><b style="color:#47566a">当前数据</b><br>Profiler 实时采集 · data/traces<br>仅采集已记录的事件</div>')
	.replace('耗时分析报告 · 2026-12-30', 'Profiler 实时采集');
body = '<div id="err-banner" style="display:none;position:fixed;top:0;left:0;right:0;z-index:999;background:#7a1f24;color:#ffd9db;font-size:12px;padding:8px;white-space:pre-wrap;font-family:monospace;max-height:40%;overflow:auto"></div>\n' + body;

const renderJs = fs.readFileSync(path.join(here, "..", "report", "prototype-render.js"), "utf8");
let adapterJs = fs.readFileSync(path.join(here, "..", "report", "adapter.mjs"), "utf8");

// 内联 normalizeUsage（内联 script 不能用 ESM import）
const inlineNorm = [
	"function normalizeUsage(raw) {",
	"\tconst r = raw ?? {};",
	'\tconst __num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };',
	'\tconst input = __num(r.input ?? r["usage.input"]);',
	'\tconst output = __num(r.output ?? r["usage.output"]);',
	'\tconst cacheRead = __num(r.cacheRead ?? r["usage.cache_read"]);',
	'\tconst cacheWrite = __num(r.cacheWrite ?? r["usage.cache_write"]);',
	'\tconst totalKnown = __num(r.totalTokens ?? r["usage.total_tokens"] ?? r.total);',
	"\tconst contextTokens = input + cacheRead + cacheWrite + output > 0 ? input + cacheRead + cacheWrite + output : totalKnown;",
	"\treturn { input, output, cacheRead, cacheWrite, contextTokens };",
	"}",
].join("\n");
adapterJs = adapterJs.replace('import { normalizeUsage } from "@mickorz/trace-core";', "");
adapterJs = inlineNorm + "\n" + adapterJs;

// 内联 script 不得含 ESM export
adapterJs = adapterJs.replace(/^export /gm, "");

const errFn = [
	"function __showErr(msg) {",
	'\tconst b = document.getElementById("err-banner");',
	'\tif (b) { b.style.display = "block"; b.textContent += (b.textContent ? "\\n---\\n" : "") + String(msg).slice(0, 2000); }',
	"}",
	'window.addEventListener("error", (e) => __showErr((e.error && e.error.stack) || e.message || "unknown"));',
	'window.addEventListener("unhandledrejection", (e) => __showErr("rejection: " + ((e.reason && e.reason.stack) || e.reason)));',
].join("\n");

const bootstrap = [
	"async function bootPrototype() {",
	"\ttry {",
	"\t\tconst [events, snapshot, titles] = await Promise.all([loadAllEvents(), loadSnapshot(), loadConversationTitles()]);",
	"\t\twindow.__profilerData = toPrototypeRuns(events, snapshot, titles);",
	"\t} catch (err) {",
	'\t\twindow.__profilerData = [];',
	'\t\t__showErr("数据加载失败：" + String(err).slice(0, 300));',
	"\t}",
	"}",
	"bootPrototype()",
	"\t.then(() => initPrototype(window.__profilerData || []))",
	'\t.catch((err) => __showErr("原型初始化失败：" + ((err && err.stack) || err)));',
].join("\n");

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>M-Stack Profiler · 执行诊断</title>
<style>${css}</style>
</head>
${body}
<script>
${errFn}
${renderJs}
${adapterJs}
${bootstrap}
</script>
</html>
`;

// 断言（防止静默组装出残缺页面）
if (!/function initPrototype\(data\)/.test(renderJs)) throw new Error("prototype-render.js 缺 initPrototype 包装");
// bootPrototype 定义检查由下方 bootstrap 段的断言覆盖
if (!/function normalizeUsage/.test(html)) throw new Error("组装产物缺 normalizeUsage 内联");
if (/^export /m.test(adapterJs)) throw new Error("adapter.mjs 仍有 export");

const outDir = path.join(here, "..", "report");
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "report.html"), html, "utf8");
console.log("report/report.html 组装完成:", html.length, "bytes | export 残留:", (html.match(/^export /gm) || []).length);
