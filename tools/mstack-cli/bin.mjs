#!/usr/bin/env node
// mstack: m-stack 本地联调 CLI
// 用法:
//   mstack list                    列出 m-stack 全部公共包
//   mstack status                  三包构建产物与 workspace 解析状态
//   mstack doctor                  环境与依赖一致性诊断（在 m-stack 或宿主项目内执行）
//   mstack link <包短名>           在当前宿主项目把依赖挂载到 m-stack 本地源码（备份原值）
//   mstack unlink <包短名>         恢复 link 前的依赖声明并重装
//   mstack build [包短名]          构建（缺省全部可构建包）
//   mstack watch <包短名>          以 tsc --watch 监听构建
//   mstack publish                 预留（M5 发布策略落地前不可用）
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, statSync, lstatSync, readlinkSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

const stackRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const cwd = process.cwd();
const stateFile = join(cwd, ".mstack-state.json");

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const npm = (args, dir = stackRoot) =>
	spawnSync("npm", args, { cwd: dir, stdio: "inherit", shell: true }).status ?? 1;

// 扫描 packages/ 构建短名 -> 包信息映射（新包入仓自动纳入）
function listPkgs() {
	return readdirSync(join(stackRoot, "packages"), { withFileTypes: true })
		.filter((d) => d.isDirectory() && existsSync(join(stackRoot, "packages", d.name, "package.json")))
		.map((d) => {
			const dir = join(stackRoot, "packages", d.name);
			const manifest = readJson(join(dir, "package.json"));
			return { short: d.name, dir, manifest };
		});
}

const findPkg = (query) =>
	listPkgs().find((p) => p.short === query || p.manifest.name === query);

// 深度取目录内最新 mtime（用于 dist 过期判断）
function latestMtime(dir) {
	let latest = 0;
	const walk = (d) => {
		for (const e of readdirSync(d, { withFileTypes: true })) {
			const p = join(d, e.name);
			if (e.isDirectory()) walk(p);
			else latest = Math.max(latest, statSync(p).mtimeMs);
		}
	};
	walk(dir);
	return latest;
}

function cmdList() {
	for (const p of listPkgs()) {
		const scope = p.manifest.private ? "private" : "public";
		console.log(`${p.manifest.name.padEnd(40)} v${p.manifest.version}  [${scope}]  ${p.manifest.description ?? ""}`);
	}
}

function cmdStatus() {
	const inHost = cwd !== stackRoot && existsSync(join(cwd, "package.json"));
	if (inHost) {
		// 宿主视角：显示本项目中三个包的依赖声明与实际解析位置
		const host = readJson(join(cwd, "package.json"));
		const deps = { ...host.dependencies, ...host.devDependencies };
		for (const p of listPkgs()) {
			const declared = deps[p.manifest.name];
			console.log(`${p.manifest.name}: ${declared ?? "未依赖"}`);
		}
		return;
	}
	for (const p of listPkgs()) {
		const distDir = join(p.dir, "dist");
		const srcDir = join(p.dir, "src");
		let line = `${p.manifest.name}: `;
		if (!existsSync(srcDir)) line += "无 src（纯配置包）";
		else if (!existsSync(distDir)) line += "未构建（无 dist）";
		else line += latestMtime(srcDir) > latestMtime(distDir) ? "dist 可能过期（src 有更新）" : "dist 最新";
		console.log(line);
	}
}

function cmdDoctor() {
	const problems = [];
	// 1) Node 版本
	const minor = process.versions.node.split(".").map(Number);
	if (minor[0] < 22 || (minor[0] === 22 && minor[1] < 19)) problems.push(`Node ${process.versions.node} 低于要求的 22.19.0`);
	// 2) pi 系生态版本全仓一致
	const piVersions = {};
	for (const p of listPkgs()) {
		const deps = { ...p.manifest.dependencies, ...p.manifest.devDependencies };
		for (const [name, ver] of Object.entries(deps)) {
			if (name.startsWith("@earendil-works/")) {
				piVersions[name] ??= new Set();
				piVersions[name].add(ver);
			}
		}
	}
	for (const [name, vers] of Object.entries(piVersions)) {
		if (vers.size > 1) problems.push(`${name} 版本不一致: ${[...vers].join(" / ")}`);
	}
	// 3) 依赖解析检查（cwd 为宿主项目时检查其 node_modules 指向）
	const nm = join(cwd, "node_modules");
	if (existsSync(nm)) {
		for (const p of listPkgs()) {
			const link = join(nm, p.manifest.name);
			if (!existsSync(link)) continue;
			const where = lstatSync(link).isSymbolicLink() ? readlinkSync(link) : "本地实体（非链接）";
			console.log(`${p.manifest.name} 解析于: ${where}`);
		}
	}
	if (problems.length) {
		console.log("\n[异常]");
		for (const p of problems) console.log(`  - ${p}`);
		process.exitCode = 1;
	} else {
		console.log("诊断通过: node 版本与 pi 系依赖版本一致");
	}
}

function requireHostProject() {
	if (!existsSync(join(cwd, "package.json"))) {
		console.error("请在宿主项目根目录执行 link 与 unlink（当前目录无 package.json）");
		process.exit(1);
	}
	return join(cwd, "package.json");
}

function backupState() {
	return existsSync(stateFile) ? readJson(stateFile) : {};
}

function cmdLink(query) {
	const pkg = findPkg(query);
	if (!pkg) return console.error(`未知包: ${query}（可用: ${listPkgs().map((p) => p.short).join(", ")}）`);
	const hostFile = requireHostProject();
	const host = readJson(hostFile);
	const DEP_KEYS = ["dependencies", "devDependencies", "optionalDependencies"];
	const key = DEP_KEYS.find((k) => host[k]?.[pkg.manifest.name]);
	if (!key) return console.error(`宿主项目未声明依赖 ${pkg.manifest.name}，请先正常安装后再 link`);
	// 挂载本地源码: file: 相对路径（同盘同级为 ../，跨盘符降级为 file:/// 绝对 URL）
	const rel = relative(cwd, pkg.dir).replaceAll("\\", "/");
	const target = /^[A-Za-z]:/.test(rel)
		? `file:///${rel}`
		: rel.startsWith("..")
			? `file:${rel}`
			: `file:../${rel}`;
	const state = backupState();
	if (!state[pkg.manifest.name]) state[pkg.manifest.name] = { depsKey: key, from: host[key][pkg.manifest.name] };
	host[key][pkg.manifest.name] = target;
	writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n");
	writeFileSync(hostFile, JSON.stringify(host, null, 2) + "\n");
	console.log(`${pkg.manifest.name} -> ${target}（原值 ${state[pkg.manifest.name].from} 已备份至 .mstack-state.json）`);
	process.exitCode = npm(["install"], cwd);
}

function cmdUnlink(query) {
	const pkg = findPkg(query);
	if (!pkg) return console.error(`未知包: ${query}`);
	const hostFile = requireHostProject();
	const host = readJson(hostFile);
	const state = backupState();
	const record = state[pkg.manifest.name];
	if (!record) return console.error(`无 ${pkg.manifest.name} 的 link 备份记录（未曾 link 或已恢复）`);
	const key = record.depsKey;
	if (host[key]) host[key][pkg.manifest.name] = record.from;
	delete state[pkg.manifest.name];
	writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n");
	writeFileSync(hostFile, JSON.stringify(host, null, 2) + "\n");
	console.log(`${pkg.manifest.name} 恢复为 ${record.from}`);
	process.exitCode = npm(["install"], cwd);
}

function cmdBuild(query) {
	if (!query) {
		process.exitCode = npm(["run", "build"]);
		return;
	}
	const pkg = findPkg(query);
	if (!pkg) return console.error(`未知包: ${query}`);
	if (!pkg.manifest.scripts?.build) return console.error(`${pkg.manifest.name} 无构建步骤（纯源码直引包）`);
	process.exitCode = npm(["run", "build", "-w", pkg.manifest.name]);
}

function cmdWatch(query) {
	const pkg = query && findPkg(query);
	if (query && !pkg) return console.error(`未知包: ${query}`);
	const target = pkg ?? listPkgs().find((p) => existsSync(join(p.dir, "tsconfig.json")));
	if (!target) return console.error("无可监听构建的 TypeScript 包");
	console.log(`监听 ${target.manifest.name}（Ctrl+C 退出）`);
	process.exitCode = spawnSync("npx", ["tsc", "-w", "-p", join(target.dir, "tsconfig.json")], { stdio: "inherit", shell: true }).status ?? 1;
}

const [cmd, arg] = process.argv.slice(2);
const usage = () => console.log("用法: mstack <list|status|doctor|link|unlink|build|watch|publish> [包短名]");
switch (cmd) {
	case "list": cmdList(); break;
	case "status": cmdStatus(); break;
	case "doctor": cmdDoctor(); break;
	case "link": arg ? cmdLink(arg) : usage(); break;
	case "unlink": arg ? cmdUnlink(arg) : usage(); break;
	case "build": cmdBuild(arg); break;
	case "watch": cmdWatch(arg); break;
	case "publish": console.error("publish 未启用: 发布策略于 M5 落地后开放"); process.exitCode = 1; break;
	default: usage(); process.exitCode = cmd ? 1 : 0;
}
