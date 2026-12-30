// 正确姿势：jsdom 从磁盘加载 index.html（dangerously + usable），bundle 以正常 script 执行
import { JSDOM, ResourceLoader } from "file:///E:/WorkProjects/m-stack/tests/fixtures/profiler-poc/node_modules/jsdom/lib/api.js";
import fs from "node:fs";
import path from "node:path";

const distDir = path.join(import.meta.dirname, "..", "dist");
const snapshot = JSON.parse(fs.readFileSync("C:/Users/zhangqi95/AppData/Local/Temp/prof-snapshot.json", "utf8"));
const eventsPage = JSON.parse(fs.readFileSync("C:/Users/zhangqi95/AppData/Local/Temp/prof-events.json", "utf8"));

class LocalLoader extends ResourceLoader {
	read(url, options) {
		// 拦截 bundle.js 等静态资源从磁盘读
		const u = new URL(url);
		const name = u.pathname.replace(/^\//, "");
		const p = path.join(distDir, name);
		try { return fs.readFileSync(p); } catch { return Buffer.from(""); }
	}
	fetch(url, options) {
		// 数据 API 拦截：返回真实 snapshot/events
		const u = new URL(url);
		const body = u.pathname === "/api/snapshot" ? snapshot : u.pathname === "/api/events" ? eventsPage : {};
		return Promise.resolve(Buffer.from(JSON.stringify(body)));
	}
}

const dom = await JSDOM.fromFile(path.join(distDir, "index.html"), {
	resources: new LocalLoader(),
	runScripts: "dangerously",
	url: "http://127.0.0.1:3002/profiler/index.html",
	pretendToBeVisual: true,
});
const errors = [];
dom.window.addEventListener("error", (e) => errors.push((e.error && e.error.stack) || e.message));
dom.window.addEventListener("unhandledrejection", (e) => errors.push("rejection: " + ((e.reason && e.reason.stack) || e.reason)));

setTimeout(() => {
	const root = dom.window.document.getElementById("root");
	console.log("errors:", errors.length);
	errors.forEach((e) => console.log("ERR:", String(e).slice(0, 500)));
	console.log("root text len:", root ? root.textContent.length : -1);
	console.log("root html head:", JSON.stringify((root ? root.innerHTML : "").slice(0, 200)));
	process.exit(0);
}, 1500);
