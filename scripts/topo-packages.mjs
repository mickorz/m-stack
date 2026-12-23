// 按 workspace 包依赖拓扑输出 m-stack 包短名列表（空格分隔），供 CI publish/verify 使用
// 仅统计 @mickorz/* 内部依赖为排序边；发现循环依赖立即报错
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkgs = readdirSync(join(root, "packages"), { withFileTypes: true })
	.filter((d) => d.isDirectory() && existsSync(join(root, "packages", d.name, "package.json")))
	.map((d) => {
		const manifest = JSON.parse(readFileSync(join(root, "packages", d.name, "package.json"), "utf8"));
		return { name: manifest.name, short: manifest.name.replace("@mickorz/", ""), deps: Object.keys(manifest.dependencies ?? {}) };
	});
const inStack = new Set(pkgs.map((p) => p.name));
const byName = new Map(pkgs.map((p) => [p.name, p]));
const state = new Map();
const order = [];
const visit = (p) => {
	if (state.get(p.name) === "done") return;
	if (state.get(p.name) === "visiting") throw new Error(`循环依赖: ${p.name}`);
	state.set(p.name, "visiting");
	for (const dep of p.deps) if (inStack.has(dep)) visit(byName.get(dep));
	state.set(p.name, "done");
	order.push(p.short);
};
for (const p of pkgs) visit(p);
console.log(order.join(" "));
