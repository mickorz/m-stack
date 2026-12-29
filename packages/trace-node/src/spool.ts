// JSONL spool（NFR-06 / NFR-13）：trace 专用受控目录、按字节轮转、文件数上限、磁盘满降级、producer 分片
// 文件名固定模式：trace-<sessionId>-<producerId>-<n>.jsonl；sessionId / producerId 清洗为安全字符，杜绝路径逃逸
// 拒绝符号链接：open 目标存在且为 symlink → 进入 degraded（NFR-13）
import { mkdirSync, readdirSync, writeFileSync, statSync, lstatSync, unlinkSync } from "node:fs";
import { join } from "node:path";

const SAFE_NAME = /^[a-zA-Z0-9._-]+$/;

export function safeNamePart(value: string): string {
	// 先压掉 .. 序列（保守处理：即便分隔符已替换无逃逸能力，也避免文件名出现可疑模式），再清洗非法字符
	const collapsed = value.replace(/\.{2,}/g, ".");
	return SAFE_NAME.test(collapsed) ? collapsed : collapsed.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64) || "unknown";
}

export interface SpoolStats {
	/** 降级原因；null 表示正常写入 */
	degradedReason: string | null;
	/** 降级期间丢弃的事件数 */
	degradedDropped: number;
	/** 写入错误次数（含降级前的失败） */
	writeErrors: number;
	/** 当前文件序号与字节数 */
	currentFile: string | null;
	currentFileBytes: number;
	/** 已写入事件总数 */
	writtenEvents: number;
	/** 已轮转文件数 */
	rotated: number;
}

export class JsonlSpool {
	private fileIndex = 0;
	private currentFile: string | null = null;
	private currentBytes = 0;
	private degradedReason: string | null = null;
	private degradedDropped = 0;
	private writeErrors = 0;
	private writtenEvents = 0;
	private rotated = 0;
	/** 降级后每 N 次 append 尝试恢复一次（磁盘空间释放后自动恢复写入） */
	private degradedRetryCounter = 0;
	private static readonly DEGRADED_RETRY_INTERVAL = 10;

	constructor(private readonly dir: string, private readonly sessionId: string, private readonly producerId: string, private readonly fileMaxBytes: number, private readonly maxFiles: number) {}

	/** 打开（确保目录 + 定位续写文件）；失败不抛出，进入 degraded（Profiler 故障不传播到业务） */
	open(): void {
		try {
			mkdirSync(this.dir, { recursive: true });
		} catch (err) {
			this.enterDegraded(`spool dir create failed: ${String(err).slice(0, 120)}`);
			return;
		}
		// 定位已有分片续写；无则从 0 开始
		try {
			const prefix = this.filePrefix();
			const existing = readdirSync(this.dir).filter((f) => f.startsWith(prefix) && f.endsWith(".jsonl")).sort();
			const last = existing.at(-1);
			if (last) {
				this.currentFile = join(this.dir, last);
				this.fileIndex = Number(last.match(/-(\d+)\.jsonl$/)?.[1] ?? 0);
				this.currentBytes = statSync(this.currentFile).size;
			}
		} catch {
			// 目录不可读：保持从 0 开始
		}
	}

	private filePrefix(): string {
		return `trace-${safeNamePart(this.sessionId)}-${safeNamePart(this.producerId)}-`;
	}

	private enterDegraded(reason: string): void {
		if (!this.degradedReason) this.degradedReason = reason;
		this.degradedDropped += 1;
	}

	private tryRecover(): boolean {
		if (!this.degradedReason) return true;
		this.degradedRetryCounter += 1;
		if (this.degradedRetryCounter % JsonlSpool.DEGRADED_RETRY_INTERVAL !== 0) {
			this.degradedDropped += 1;
			return false;
		}
		// 尝试恢复：重开写入路径
		this.degradedReason = null;
		this.open();
		if (this.degradedReason) {
			this.degradedDropped += 1;
			return false;
		}
		return true;
	}

	/** 批量追加（JSONL 行已由调用方序列化）；磁盘满/符号链接/IO 错误 → 降级计数，绝不抛出到业务路径 */
	appendBatch(lines: string[], eventCount: number): void {
		if (lines.length === 0) return;
		if (!this.tryRecover()) return;
		const payload = lines.join("\n") + "\n";
		const payloadBytes = Buffer.byteLength(payload, "utf8");
		try {
			if (!this.currentFile) this.rotate();
			const target = this.currentFile;
			if (!target) throw new Error("spool file unavailable");
			// 符号链接拒绝
			try {
				if (lstatSync(target).isSymbolicLink()) {
					this.enterDegraded("spool target is a symlink; refusing write");
					return;
				}
			} catch {
				// 文件不存在：正常首次写入
			}
			if (this.currentBytes + payloadBytes > this.fileMaxBytes) this.rotate();
			writeFileSync(target, payload, { flag: "a" });
			this.currentBytes += payloadBytes;
			this.writtenEvents += eventCount;
		} catch (err) {
			this.writeErrors += 1;
			const code = (err as NodeJS.ErrnoException)?.code ?? "";
			this.enterDegraded(code === "ENOSPC" ? "disk full" : `write failed: ${String(err).slice(0, 120)}`);
		}
	}

	private rotate(): void {
		// 删最旧（仅触及本 producer 前缀文件；NFR-13 清理边界）
		try {
			const prefix = this.filePrefix();
			const existing = readdirSync(this.dir).filter((f) => f.startsWith(prefix) && f.endsWith(".jsonl")).sort();
			while (existing.length >= this.maxFiles) {
				const oldest = existing.shift();
				if (oldest) unlinkSync(join(this.dir, oldest));
			}
		} catch {
			// 清理失败不阻塞轮转
		}
		this.fileIndex += 1;
		this.currentFile = join(this.dir, `${this.filePrefix()}${String(this.fileIndex).padStart(4, "0")}.jsonl`);
		this.currentBytes = 0;
		this.rotated += 1;
	}

	stats(): SpoolStats {
		return {
			degradedReason: this.degradedReason,
			degradedDropped: this.degradedDropped,
			writeErrors: this.writeErrors,
			currentFile: this.currentFile ? this.currentFile.slice(this.dir.length + 1) : null,
			currentFileBytes: this.currentBytes,
			writtenEvents: this.writtenEvents,
			rotated: this.rotated,
		};
	}
}
