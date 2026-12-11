import { randomUUID } from "node:crypto";
import { inspect } from "node:util";
import type { TextContent } from "@earendil-works/pi-ai";
import {
	SessionManager,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";

const ENTRY = "pi-interrupt-control:usability-test";
const PROMPT = "Connectivity check: reply with exactly API_OK and nothing else.";
const LABELS = { running: "测试中", completed: "完成", stopped: "停止" } as const;

type TestRecord = {
	status: keyof typeof LABELS;
	model: string;
	attempts: number;
	intervalMs: number;
	deadlineAt: number;
	message: string;
};

function parseArgs(args: string, now: number) {
	const [interval, clock, mode, extra] = args.trim().split(/\s+/);
	const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/.exec(interval ?? "");
	if (!match || !clock || extra !== undefined || (mode !== undefined && mode !== "any")) {
		throw new Error("用法：/set-usability-test <间隔> <HH:MM[:SS]> [any]，例如 /set-usability-test 30s 16:00 any；停止：/set-usability-test stop");
	}
	const units: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 };
	const intervalMs = Math.round(Number(match[1]) * units[match[2]]);
	if (!Number.isSafeInteger(intervalMs) || intervalMs < 1) {
		throw new Error("间隔必须至少为 1ms，且不能超出安全整数范围");
	}
	if (!/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(clock)) {
		throw new Error("截止时间必须是 HH:MM 或 HH:MM:SS，例如 16:00");
	}
	const [hours, minutes, seconds = 0] = clock.split(":").map(Number);
	const deadline = new Date(now);
	deadline.setHours(hours, minutes, seconds, 0);
	if (deadline.getTime() <= now) deadline.setDate(deadline.getDate() + 1);
	return { intervalMs, deadlineAt: deadline.getTime(), retryNetworkErrors: mode === "any" };
}

function errorText(error: unknown): string {
	if (error instanceof Error) {
		const code = "code" in error ? ` (${String(error.code)})` : "";
		const cause = error.cause ? `；原因：${inspect(error.cause, { depth: 4, colors: false })}` : "";
		return `${error.name}: ${error.message}${code}${cause}`;
	}
	return typeof error === "string" ? error : inspect(error, { depth: 4, colors: false });
}

function isNetworkError(error: unknown): boolean {
	const text = errorText(error);
	return /\b(?:ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ENETDOWN|EHOSTDOWN|ECONNREFUSED|ECONNRESET|ECONNABORTED|EPIPE|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET)\b|fetch failed|failed to fetch|network\s*error|network (?:is )?(?:unreachable|unavailable|offline)|connection (?:error|failed|refused)|failed to connect|socket hang up|disconnected before secure TLS|断网|无网络|网络(?:不可用|连接失败|不通)/i.test(text);
}

function formatCountdown(milliseconds: number): string {
	const seconds = Math.ceil(Math.max(0, milliseconds) / 1000);
	if (seconds < 60) return `${seconds}s`;
	return `${Math.floor(seconds / 60)}m${seconds % 60}s`;
}

function wait(milliseconds: number, signal: AbortSignal, onTick: (remainingMs: number) => void): Promise<void> {
	return new Promise((resolve) => {
		const deadline = Date.now() + milliseconds;
		let timer: ReturnType<typeof setTimeout>;
		const done = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", done);
			resolve();
		};
		const tick = () => {
			const remaining = Math.max(0, deadline - Date.now());
			if (remaining === 0 || signal.aborted) {
				done();
				return;
			}
			onTick(remaining);
			timer = setTimeout(tick, Math.min(1000, remaining));
		};
		signal.addEventListener("abort", done, { once: true });
		tick();
	});
}

type NotificationRequest = { outcome: "completed" | "aborted" | "error"; title: string; message: string };
const automaticStopNotice: NotificationRequest = {
	outcome: "aborted",
	title: "可用性测试已停止",
	message: "已到截止时间，可用性测试自动停止。",
};
const automaticErrorNotice: NotificationRequest = {
	outcome: "error",
	title: "可用性测试失败",
	message: "可用性测试遇到错误，已自动停止。",
};

export function registerUsabilityTest(pi: ExtensionAPI): void {
	let active: { stop: (reason: string) => void } | undefined;

	const showStatus = (ctx: ExtensionContext, data: TestRecord, remainingMs?: number) => {
		const phase = remainingMs === undefined ? "请求中" : `下次请求 ${formatCountdown(remainingMs)}`;
		const suffix = data.status === "running" ? ` · ${phase}` : "";
		ctx.ui.setStatus(ENTRY, `可用性测试 ${LABELS[data.status]} · ${data.attempts} 次${suffix}`);
	};
	const record = (ctx: ExtensionContext, data: TestRecord) => {
		pi.appendEntry(ENTRY, { ...data });
		showStatus(ctx, data);
	};
	const markSession = (status: TestRecord["status"]) => {
		const name = (pi.getSessionName() ?? "可用性测试").replace(/^\[(?:API|可用性测试) (?:测试中|完成|停止)\]\s*/, "");
		pi.setSessionName(`[可用性测试 ${LABELS[status]}] ${name}`);
	};

	pi.registerEntryRenderer<TestRecord>(ENTRY, (entry) => new Text(entry.data?.message ?? "可用性测试记录", 1, 1));

	const restore = (_event: unknown, ctx: ExtensionContext) => {
		const entry = ctx.sessionManager.getBranch().findLast((item) => item.type === "custom" && item.customType === ENTRY);
		const data = entry?.type === "custom" ? (entry.data as TestRecord | undefined) : undefined;
		if (!data) {
			ctx.ui.setStatus(ENTRY, undefined);
			return;
		}
		if (data.status === "running") {
			record(ctx, { ...data, status: "stopped", message: "可用性测试停止：上次运行已结束；请重新执行 /set-usability-test。" });
			markSession("stopped");
		} else showStatus(ctx, data);
	};
	pi.on("session_start", restore);
	pi.on("session_tree", restore);
	pi.on("session_before_tree", () => active?.stop("切换会话分支"));
	pi.on("session_shutdown", () => active?.stop("会话退出、切换或扩展重载"));

	pi.registerCommand("set-usability-test", {
		description: "按间隔测试当前模型 API：/set-usability-test 30s 16:00 [any]；/set-usability-test stop 停止",
		handler: async (args, ctx) => {
			if (args.trim() === "stop") {
				if (active) active.stop("手动停止");
				else ctx.ui.notify("当前没有正在运行的可用性测试", "info");
				return;
			}
			if (active) {
				ctx.ui.notify("已有可用性测试正在运行；可用 /set-usability-test stop 停止", "warning");
				return;
			}
			let config: ReturnType<typeof parseArgs>;
			try {
				config = parseArgs(args, Date.now());
			} catch (error) {
				ctx.ui.notify(errorText(error), "error");
				return;
			}
			const model = ctx.model;
			if (!model) {
				ctx.ui.notify("当前会话没有选择模型", "error");
				return;
			}
			if (!ctx.isIdle() || ctx.hasPendingMessages()) {
				ctx.ui.notify("请等当前会话任务结束后再开始可用性测试", "warning");
				return;
			}

			const manager = ctx.sessionManager;
			if (manager instanceof SessionManager && !manager.getEntries().some((entry) => entry.type === "message" && (entry.message.role === "user" || entry.message.role === "assistant"))) {
				manager.appendMessage({ role: "user", content: `/set-usability-test ${args}`, timestamp: Date.now() });
			}

			const data: TestRecord = {
				...config,
				status: "running",
				model: `${model.provider}/${model.id}`,
				attempts: 0,
				message: `可用性测试开始：${model.provider}/${model.id}；每次请求结束后等待 ${config.intervalMs / 1000}s，截止 ${new Date(config.deadlineAt).toLocaleString(undefined, { hour12: false })}；网络错误${config.retryNetworkErrors ? "继续重试（any）" : "立即停止"}。\n测试提示词：${PROMPT}`,
			};
			const controller = new AbortController();
			const interrupted = new Promise<undefined>((resolve) => controller.signal.addEventListener("abort", () => resolve(undefined), { once: true }));
			let inFlight = false;
			let deadlineTimer: ReturnType<typeof setTimeout>;
			const log = (message: string) => record(ctx, { ...data, message });
			const finish = (status: "completed" | "stopped", message: string, notification?: NotificationRequest) => {
				if (active !== run) return;
				active = undefined;
				clearTimeout(deadlineTimer);
				controller.abort();
				data.status = status;
				try {
					record(ctx, { ...data, message });
				} finally {
					markSession(status);
				}
				if (notification) pi.events.emit("pi-notice-control:notification", notification);
			};
			const run = {
				stop: (reason: string, notification?: NotificationRequest) => {
					if (active !== run) return;
					try {
						if (inFlight) log(`可用性测试第 ${data.attempts} 次请求失败（${data.model}）：${reason}，已中止请求。`);
					} finally {
						finish("stopped", `可用性测试停止：${reason}；${data.model}，共尝试 ${data.attempts} 次。`, notification);
					}
				},
			};
			active = run;
			deadlineTimer = setTimeout(() => run.stop("已到截止时间", automaticStopNotice), Math.max(0, config.deadlineAt - Date.now()));
			const test = async () => {
				record(ctx, data);
				markSession("running");
				while (active === run && Date.now() < config.deadlineAt) {
					data.attempts += 1;
					inFlight = true;
					showStatus(ctx, data);
					let endedAt: number;
					try {
						const response = await Promise.race([
							ctx.modelRegistry.streamSimple(
								model,
								{ messages: [{ role: "user", content: PROMPT, timestamp: Date.now() }] },
								{
									signal: controller.signal,
									maxRetries: 0,
									maxTokens: 128,
									cacheRetention: "none",
									disableContinuation: true,
									sessionId: randomUUID(),
								},
							).result(),
							interrupted,
						]);
						endedAt = Date.now();
						if (active !== run || !response) return;
						inFlight = false;
						const text = response.content.filter((part): part is TextContent => part.type === "text").map((part) => part.text).join("\n").trim();
						if (response.stopReason !== "stop" && response.stopReason !== "length") {
							throw new Error(response.errorMessage || `stopReason=${response.stopReason}`);
						}
						if (!text) throw new Error("模型返回了空正文");
						if (endedAt >= config.deadlineAt) break;
						finish("completed", `可用性测试完成：${data.model} 第 ${data.attempts} 次请求成功。\n模型回应：${text}`, {
							outcome: "completed",
							title: "可用性测试完成",
							message: "模型 API 探测成功，可用性测试已完成。",
						});
						return;
					} catch (error) {
						endedAt = Date.now();
						if (active !== run) return;
						inFlight = false;
						log(`可用性测试第 ${data.attempts} 次请求失败（${data.model}）：${errorText(error)}`);
						if (!config.retryNetworkErrors && isNetworkError(error)) {
							run.stop("检测到网络连接故障；添加 any 参数可在断网时继续重试", automaticErrorNotice);
							return;
						}
					}
					const retryAt = endedAt + config.intervalMs;
					const wakeAt = Math.min(retryAt, config.deadlineAt);
					await wait(Math.max(0, wakeAt - Date.now()), controller.signal, () => showStatus(ctx, data, retryAt - Date.now()));
				}
				if (active === run) run.stop("已到截止时间", automaticStopNotice);
			};
			void test().catch((error) => run.stop(`测试异常：${errorText(error)}`, automaticErrorNotice));
		},
	});
}
