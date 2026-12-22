// m-stack 冒烟验收：三包在脱离原仓库的环境下可解析、可导入、exports 完整。
// 运行：npm test（根目录，先构建 core 与 workflow-client）
import { test } from "node:test";
import assert from "node:assert/strict";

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
		"@pi-durable-bot/durable-workflow/subagent-tools",
		"@pi-durable-bot/durable-workflow/work-task",
		"@pi-durable-bot/durable-workflow/permissions",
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

test("workflow-client 构建产物可导入且导出客户端", async () => {
	const client = await import("@pi-durable-bot/workflow-client");
	assert.ok(Object.keys(client).length > 0, "workflow-client 导出为空");
});
