// 调试：jsdom 执行 web-profiler bundle，捕获 React 渲染错误
const { JSDOM } = require("E:/WorkProjects/m-stack/tests/fixtures/profiler-poc/node_modules/jsdom");
const fs = require("fs");

const snapshot = JSON.parse(fs.readFileSync("C:/Users/zhangqi95/AppData/Local/Temp/prof-snapshot.json", "utf8"));
const eventsPage = JSON.parse(fs.readFileSync("C:/Users/zhangqi95/AppData/Local/Temp/prof-events.json", "utf8"));

const html = `<!doctype html><html><body><div id="root"></div></body></html>`;
const dom = new JSDOM(html, { url: "http://127.0.0.1:3002/", runScripts: "outside-only", pretendToBeVisual: true });

const errors = [];
dom.window.addEventListener("error", (e) => errors.push("window.onerror: " + (e.error && e.error.stack || e.message)));

// mock 网络层：fetch 返回真实数据；EventSource stub
dom.window.fetch = async (url) => {
	const u = String(url);
	const body = u.includes("/api/snapshot") ? snapshot : u.includes("/api/events") ? eventsPage : {};
	return {
		ok: true,
		json: async () => body,
	};
};
class FakeEventSource {
	constructor(url) {
		this.url = url;
		this.onmessage = null;
		setTimeout(() => {
			if (this.onmessage) this.onmessage({ data: JSON.stringify({ events: [], cursor: eventsPage.cursor, hasMore: false }) });
		}, 10);
	}
	close() {}
}
dom.window.EventSource = FakeEventSource;

const bundle = fs.readFileSync("E:/WorkProjects/m-stack/tools/web-profiler/dist/bundle.js", "utf8");
try {
	dom.window.eval(bundle);
} catch (e) {
	errors.push("eval throw: " + (e.stack || e.message));
}

setTimeout(() => {
	const root = dom.window.document.getElementById("root");
	const text = root ? root.textContent : "";
	console.log("=== errors ===");
	errors.forEach((e) => console.log(e.slice(0, 600)));
	console.log("=== root textContent length:", text.length);
	console.log("=== root text (first 300):", JSON.stringify(text.slice(0, 300)));
	// React 是否渲染出结构
	console.log("=== root children:", root ? root.childElementCount : -1);
	process.exit(0);
}, 1500);
