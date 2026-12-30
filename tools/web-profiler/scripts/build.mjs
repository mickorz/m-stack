// esbuild 打包：client React 页面 → dist/bundle.js；复制 index.html
import { build } from "esbuild";
import { mkdirSync, copyFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
mkdirSync(join(here, "..", "dist"), { recursive: true });

await build({
	entryPoints: [join(here, "..", "client", "main.jsx")],
	bundle: true,
	outfile: join(here, "..", "dist", "bundle.js"),
	format: "iife",
	target: "es2022",
	jsx: "automatic",
	minify: true,
	charset: "utf8",
	logLevel: "info",
});
copyFileSync(join(here, "..", "client", "index.html"), join(here, "..", "dist", "index.html"));
console.log("web-profiler client built -> dist/");
