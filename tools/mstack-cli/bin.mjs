#!/usr/bin/env node
// mstack: m-stack 本地联调 CLI
// 用法:
//   mstack list                        列出 m-stack 全部公共包
//   mstack status                      三包构建产物与依赖解析状态（宿主项目内为依赖视角）
//   mstack doctor                      环境与依赖一致性诊断（在 m-stack 或宿主项目内执行）
//   mstack link <包短名> [--with-deps] 在当前宿主项目把依赖挂载到 m-stack 本地源码（备份原值；
//                                      --with-deps 成组挂载包内依赖的其它 m-stack 包并验证实例一致）
//   mstack unlink <包短名> [--with-deps] 恢复 link 前的依赖声明并重装（--with-deps 恢复全部备份）
//   mstack build [包短名]              构建（缺省全部可构建包）
//   mstack watch <包短名>              以 tsc --watch 监听构建
//   mstack publish [包短名] [--check-only] 发布到 GitHub Packages（前置检查通过后才执行；--check-only 仅检查）
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, rmSync, statSync, lstatSync, readlinkSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

const stackRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const stackRootPosix = stackRoot.replaceAll("\\", "/");
const cwd = process.cwd();
const stateFile = join(cwd, ".mstack-state.json");
const DEP_KEYS = ["dependencies", "devDependencies", "optionalDependencies"];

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

const stackPkgMap = () => new Map(listPkgs().map((p) => [p.manifest.name, p]));
const findPkg = (query) => listPkgs().find((p) => p.short === query || p.manifest.name === query);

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
		console.log(`${p.manifest.name.padEnd(36)} v${p.manifest.version}  [${scope}]  ${p.manifest.description ?? ""}`);
	}
}

function cmdStatus() {
	if (cwd !== stackRoot && existsSync(join(cwd, "package.json"))) {
		// 宿主视角：显示本项目中各包的依赖声明与实际解析位置
		const host = readJson(join(cwd, "package.json"));
		const deps = { ...host.dependencies, ...host.devDependencies };
		for (const p of listPkgs()) {
			const declared = deps[p.manifest.name];
			const link = join(cwd, "node_modules", p.manifest.name);
			const where = existsSync(link) && lstatSync(link).isSymbolicLink() ? `（解析: ${readlinkSync(link)}）` : "";
			console.log(`${p.manifest.name}: ${declared ?? "未依赖"}${where}`);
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
	const [major, minor] = process.versions.node.split(".").map(Number);
	if (major < 22 || (major === 22 && minor < 19)) problems.push(`Node ${process.versions.node} 低于要求的 22.19.0`);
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
	// 3) 依赖解析检查（cwd 有 node_modules 时逐包显示指向）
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

const backupState = () => (existsSync(stateFile) ? readJson(stateFile) : {});

// 确保 .mstack-state.json 不进入宿主版本库
function ensureGitignore() {
	const gi = join(cwd, ".gitignore");
	let content = existsSync(gi) ? readFileSync(gi, "utf8") : "";
	if (!content.split(/\r?\n/).some((l) => l.trim() === ".mstack-state.json")) {
		content = content.replace(/\n*$/, "") + (content ? "\n" : "") + ".mstack-state.json\n";
		writeFileSync(gi, content);
		console.log("已将 .mstack-state.json 加入 .gitignore");
	}
}

// 精准还原单个依赖声明（不覆盖用户无关修改）
function restoreDep(hostFile, depsKey, depName, oldValue) {
	const current = readJson(hostFile);
	if (current[depsKey]) {
		if (oldValue === undefined) delete current[depsKey][depName];
		else current[depsKey][depName] = oldValue;
		writeFileSync(hostFile, JSON.stringify(current, null, 2) + "\n");
	}
}

// 宿主依赖声明 -> file: 本地路径（同盘同级为 ../，跨盘符降级为 file:/// 绝对 URL）
function fileTarget(pkgDir) {
	const rel = relative(cwd, pkgDir).replaceAll("\\", "/");
	return /^[A-Za-z]:/.test(rel) ? `file:///${rel}` : rel.startsWith("..") ? `file:${rel}` : `file:../${rel}`;
}

// link 失败回滚: 还原全部被改依赖声明与 state 文件原内容
function rollbackLink(hostFile, changes, oldStateContent) {
	for (const c of changes) restoreDep(hostFile, c.depsKey, c.name, c.from);
	if (oldStateContent === null) rmSync(stateFile, { force: true });
	else writeFileSync(stateFile, oldStateContent);
	console.error("安装失败, 已回滚依赖声明与备份状态");
}

// 挂载实例一致性验证: 各挂载包在宿主 node_modules 中须解析到 m-stack 源码
function verifyMounted(pkgs) {
	const nm = join(cwd, "node_modules");
	for (const p of pkgs) {
		const link = join(nm, p.manifest.name);
		if (!existsSync(link)) {
			console.error(`实例验证失败: ${p.manifest.name} 未安装`);
			return false;
		}
		const real = realpathSync(link).replaceAll("\\", "/");
		if (!real.startsWith(stackRootPosix + "/")) {
			console.error(`实例不一致: ${p.manifest.name} 解析于 ${real}（非 m-stack 源码）`);
			return false;
		}
	}
	return true;
}

function cmdLink(query, opts = {}) {
	const root = findPkg(query);
	if (!root) return console.error(`未知包: ${query}（可用: ${listPkgs().map((p) => p.short).join(", ")}）`);
	const hostFile = requireHostProject();
	const host = readJson(hostFile);
	const stackPkgs = stackPkgMap();

	// 收集挂载清单: 目标包 + （--with-deps 时）其依赖闭包内的 m-stack 包
	const wanted = [];
	const seen = new Set();
	const addWanted = (pkg) => {
		if (seen.has(pkg.manifest.name)) return;
		seen.add(pkg.manifest.name);
		wanted.push(pkg);
		if (opts.withDeps) {
			for (const dep of Object.keys(pkg.manifest.dependencies ?? {})) {
				if (stackPkgs.has(dep)) addWanted(stackPkgs.get(dep));
			}
		}
	};
	addWanted(root);

	// 逐包校验宿主依赖声明并计算变更
	const changes = [];
	for (const p of wanted) {
		const key = DEP_KEYS.find((k) => host[k]?.[p.manifest.name]);
		if (!key) return console.error(`宿主项目未声明依赖 ${p.manifest.name}，请先正常安装后再 link`);
		changes.push({ pkg: p, depsKey: key, from: host[key][p.manifest.name], to: fileTarget(p.dir) });
	}
	// 无 --with-deps 时提示成组切换（仅提示不强制）
	if (!opts.withDeps) {
		for (const dep of Object.keys(root.manifest.dependencies ?? {})) {
			if (stackPkgs.has(dep) && host[DEP_KEYS.find((k) => host[k]?.[dep]) ?? ""]?.[dep]) {
				console.log(`提示: 宿主同时依赖 ${dep}，建议成组切换以保证实例一致: mstack link ${query} --with-deps`);
			}
		}
	}

	const oldStateContent = existsSync(stateFile) ? readFileSync(stateFile, "utf8") : null;
	const state = backupState();
	for (const c of changes) {
		if (!state[c.pkg.manifest.name]) state[c.pkg.manifest.name] = { depsKey: c.depsKey, from: c.from };
		host[c.depsKey][c.pkg.manifest.name] = c.to;
	}
	writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n");
	writeFileSync(hostFile, JSON.stringify(host, null, 2) + "\n");
	ensureGitignore();
	for (const c of changes) console.log(`${c.pkg.manifest.name} -> ${c.to}（原值 ${c.from} 已备份）`);

	const code = npm(["install"], cwd);
	if (code !== 0) {
		rollbackLink(hostFile, changes.map((c) => ({ depsKey: c.depsKey, name: c.pkg.manifest.name, from: c.from })), oldStateContent);
		process.exitCode = code;
		return;
	}
	if (!verifyMounted(changes.map((c) => c.pkg))) {
		rollbackLink(hostFile, changes.map((c) => ({ depsKey: c.depsKey, name: c.pkg.manifest.name, from: c.from })), oldStateContent);
		process.exitCode = 1;
		return;
	}
	console.log("提醒: 提交与部署前执行 mstack unlink 恢复固定版本（package-lock.json 已随 link 变更）");
}

function cmdUnlink(query, opts = {}) {
	const hostFile = requireHostProject();
	const state = backupState();
	// 待恢复集合: 默认仅目标包；--with-deps 时恢复 state 中全部备份条目
	let names;
	if (opts.withDeps) {
		names = Object.keys(state);
		if (!names.length) return console.error("备份为空，无需恢复");
	} else {
		const pkg = findPkg(query);
		if (!pkg) return console.error(`未知包: ${query}`);
		names = [pkg.manifest.name];
	}
	const host = readJson(hostFile);
	const changes = [];
	for (const name of names) {
		const record = state[name];
		if (!record) {
			console.error(`无 ${name} 的 link 备份记录（未曾 link 或已恢复），跳过`);
			continue;
		}
		const before = host[record.depsKey]?.[name];
		if (before === undefined) {
			console.error(`宿主未声明 ${name}，跳过`);
			continue;
		}
		changes.push({ name, depsKey: record.depsKey, from: record.from, before });
	}
	if (!changes.length) return;

	const oldStateContent = readFileSync(stateFile, "utf8");
	for (const c of changes) {
		host[c.depsKey][c.name] = c.from;
		delete state[c.name];
	}
	writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n");
	writeFileSync(hostFile, JSON.stringify(host, null, 2) + "\n");
	for (const c of changes) console.log(`${c.name} 恢复为 ${c.from}`);

	const code = npm(["install"], cwd);
	if (code !== 0) {
		// 恢复失败: 还原为 link 态依赖值并保留原始备份（不删条目）
		const current = readJson(hostFile);
		for (const c of changes) current[c.depsKey][c.name] = c.before;
		writeFileSync(hostFile, JSON.stringify(current, null, 2) + "\n");
		writeFileSync(stateFile, oldStateContent);
		console.error("恢复安装失败, 已还原依赖声明并保留备份记录");
		process.exitCode = code;
		return;
	}
}

function cmdBuild(query) {
	if (!query) {
		// 全量构建: workflow-core 为依赖根（storage-jsonl 等引用其 dist 类型）必须先行，其余按扫描序；
		// 任一包失败立即中止并传播非零退出码（防止 CI 假绿）
		const core = findPkg("core");
		if (core?.manifest.scripts?.build && npm(["run", "build", "-w", core.manifest.name]) !== 0) {
			console.error(`构建失败: ${core.manifest.name}`);
			process.exitCode = 1;
			return;
		}
		for (const p of listPkgs()) {
			if (!p.manifest.scripts?.build || p.manifest.name === core?.manifest.name) continue;
			console.log(`构建 ${p.manifest.name}`);
			if (npm(["run", "build", "-w", p.manifest.name]) !== 0) {
				console.error(`构建失败: ${p.manifest.name}`);
				process.exitCode = 1;
				return;
			}
		}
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

// 发布前置检查: 拒绝本地路径依赖、校验 registry 与构建产物
function cmdPublish(query, opts = {}) {
	const targets = query ? [findPkg(query)] : listPkgs();
	if (!targets[0]) return console.error(`未知包: ${query}（可用: ${listPkgs().map((p) => p.short).join(", ")}）`);
	const problems = [];
	for (const p of targets) {
		for (const [n, v] of Object.entries(p.manifest.dependencies ?? {})) {
			if (/^(file:|link:|workspace:)/.test(v) || /^[./]/.test(v)) {
				problems.push(`${p.manifest.name}: 依赖 ${n}@${v} 为本地路径协议，外部环境无法解析`);
			}
		}
		if (p.manifest.publishConfig?.registry !== "https://npm.pkg.github.com") {
			problems.push(`${p.manifest.name}: publishConfig.registry 缺失或不正确（${p.manifest.publishConfig?.registry ?? "无"}）`);
		}
		if (p.manifest.scripts?.build && !existsSync(join(p.dir, "dist"))) {
			problems.push(`${p.manifest.name}: dist 不存在（先执行 mstack build）`);
		}
	}
	if (problems.length) {
		console.error("[发布前置检查未通过]");
		for (const s of problems) console.error(`  - ${s}`);
		process.exitCode = 1;
		return;
	}
	if (opts.checkOnly) return console.log("[检查通过] 无本地路径依赖, registry 与构建产物就绪");
	for (const p of targets) {
		console.log(`发布 ${p.manifest.name}@${p.manifest.version} -> npm.pkg.github.com`);
		const code = npm(["publish", "-w", p.manifest.name]);
		if (code !== 0) {
			console.error(`发布失败: ${p.manifest.name}（后续包未执行）`);
			process.exitCode = code;
			return;
		}
	}
}

const withDeps = process.argv.includes("--with-deps");
const checkOnly = process.argv.includes("--check-only");
const args = process.argv.slice(2).filter((a) => a !== "--with-deps" && a !== "--check-only");
const [cmd, arg] = args;
const usage = () => console.log("用法: mstack <list|status|doctor|link|unlink|build|watch|publish> [包短名] [--with-deps]");
switch (cmd) {
	case "list": cmdList(); break;
	case "status": cmdStatus(); break;
	case "doctor": cmdDoctor(); break;
	case "link": arg ? cmdLink(arg, { withDeps }) : usage(); break;
	case "unlink": arg ? cmdUnlink(arg, { withDeps }) : usage(); break;
	case "build": cmdBuild(arg); break;
	case "watch": cmdWatch(arg); break;
	case "publish": cmdPublish(arg, { checkOnly }); break;
	default: usage(); process.exitCode = cmd ? 1 : 0;
}
