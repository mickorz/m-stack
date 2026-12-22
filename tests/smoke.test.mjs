// m-stack 冒烟验收：三包在脱离原仓库的环境下可解析、可导入、exports 完整，且包间依赖单实例。
// 运行：npm test（根目录，先构建 core 与 workflow-client）
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { realpathSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";

test("core 包入口可导入且导出 WorkflowEngine", async () => {
	const core = await import("@pi-agentic-workflow/core");
	assert.ok(Object.keys(core).length > 0, "core 导出为空");
	assert.ok(
		Object.keys(core).some((k) => /Engine|create|run/i.test(k)),
		`core 未导出引擎相关符号，实际: ${Object.keys(core).join(", ")}`
	);
});

test("durable-workflow 公共 exports 全部可解析", async () => {
	const entries = [
		"@pi-durable-bot/durable-workflow",
		"@pi-durable-bot/durable-workflow/production",
		"@pi-durable-bot/durable-workflow/persistence",
		"@pi-durable-bot/durable-workflow/durable-runner",
		"@pi-durable-bot/durable-workflow/subagent-tools",
		"@pi-durable-bot/durable-workflow/work-task",
		"@pi-durable-bot/durable-workflow/permissions",
		"@pi-durable-bot/durable-workflow/dispatch",
		"@pi-durable-bot/durable-workflow/policy",
		"@pi-durable-bot/durable-workflow/reports",
		"@pi-durable-bot/durable-workflow/runner",
		"@pi-durable-bot/durable-workflow/tools-extension",
		"@pi-durable-bot/durable-workflow/types",
		"@pi-durable-bot/durable-workflow/project-skills",
	];
	for (const entry of entries) {
		const mod = await import(entry);
		assert.ok(Object.keys(mod).length > 0, `${entry} 导出为空`);
	}
});

test("durable-workflow 内部对 core 的 workspace 解析生效", async () => {
	const coreUrl = import.meta.resolve("@pi-agentic-workflow/core");
	assert.ok(
		coreUrl.includes("m-stack"),
		`core 未解析到 m-stack 内部，实际: ${coreUrl}`
	);
});

test("单实例：包内视角与根视角解析到同一个 core 真实路径", () => {
	// 以 durable-workflow 入口文件为基准解析（模拟包内部依赖视角），与根视角比对 realpath，
	// 防止跨仓库 file 链接重新引入双实例 registry（同一模块被两份物理拷贝加载）。
	const rootView = fileURLToPath(import.meta.resolve("@pi-agentic-workflow/core"));
	const prodUrl = import.meta.resolve("@pi-durable-bot/durable-workflow/production");
	const requireFromProd = createRequire(pathToFileURL(fileURLToPath(prodUrl)));
	const pkgView = requireFromProd.resolve("@pi-agentic-workflow/core");
	assert.equal(
		realpathSync(pkgView),
		realpathSync(rootView),
		`包内视角与根视角 core 非同一实例: ${pkgView} vs ${rootView}`
	);
});

test("workflow-client 构建产物可导入且导出客户端", async () => {
	const client = await import("@pi-durable-bot/workflow-client");
	assert.ok(Object.keys(client).length > 0, "workflow-client 导出为空");
});
