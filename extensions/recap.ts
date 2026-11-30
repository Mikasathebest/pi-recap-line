/**
 * recap — a one-sentence statement of what the session is for, shown above the input box.
 *
 * Two ways to produce it, chosen by "model" in the config:
 *
 *   main (default)      The system prompt asks the main agent to end the final reply of every
 *                       run with one line "Recap: <purpose and current targets>". No extra
 *                       model call.
 *   provider/model-id   After every run that model is asked for the recap in a separate small
 *                       request (the user's recent prompts, the previous recap and the end of
 *                       the last reply). The main agent's prompt and replies are left alone.
 *
 * When a run ends, the newest recap is shown above the input box (blue "recap" keyword) and
 * stays there until the next run replaces it. On resume or /reload the last recap in the
 * session is shown again.
 *
 * Config, ~/.pi/agent/recap.json (all optional):
 *   { "enabled": true,
 *     "model": "provider/model-id",          default: the main agent writes it
 *     "fallbackModel": "provider/model-id",  tried once when "model" fails
 *     "allowedProviders": ["provider"] }     providers other than the session's that may be used
 *
 * /recap                              show the recap and the settings
 * /recap on|off                       turn it on or off (remembered)
 * /recap model <provider/model-id>    let this model write the recap (remembered)
 * /recap model main                   let the main agent write it again
 *
 * Every handler is wrapped: a recap must never be the reason a run stops.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";

const ID = "recap";
const CONFIG = join(homedir(), ".pi", "agent", "recap.json");
const MAX_CHARS = 300;
const TIMEOUT_MS = 15000;
const USER_MSGS = 8;
const USER_CHARS = 600;
const REPLY_TAIL_CHARS = 4000;

const INSTRUCTION = [
	"<session_recap>",
	"End the final reply of every run (the message after which you stop and wait for the user) with one last line in exactly this form:",
	"Recap: <one concise sentence stating this session's overall purpose and its current targets>",
	"Separate several targets with ';'. Describe the whole session, not just the last step, and update it as the goals change.",
	"Plain text on a single line, at most 30 words, no markdown. Do not add this line to intermediate messages that are followed by tool calls.",
	"</session_recap>",
].join("\n");

const SYSTEM = [
	"You write a one-sentence recap of a coding-agent terminal session for its user.",
	"You are given the previous recap (if any), the user's recent prompts and the end of the assistant's last reply.",
	"State the session's overall purpose and its current targets; separate several targets with ';'.",
	"Describe the whole session, not just the last step; keep the previous recap's wording where it still holds.",
	"Plain text on a single line, at most 30 words, no markdown, no prefix, no quotes. Reply with ONLY that line.",
].join(" ");

type Config = { enabled: boolean; model: string; fallbackModel: string; allowedProviders: string[] };

const loadConfig = (): Config => {
	try {
		const c = JSON.parse(readFileSync(CONFIG, "utf8"));
		return {
			enabled: c.enabled !== false,
			model: typeof c.model === "string" && c.model !== "main" ? c.model : "",
			fallbackModel: typeof c.fallbackModel === "string" ? c.fallbackModel : "",
			allowedProviders: Array.isArray(c.allowedProviders) ? c.allowedProviders.map(String) : [],
		};
	} catch {
		return { enabled: true, model: "", fallbackModel: "", allowedProviders: [] };
	}
};
const saveConfig = (c: Config) => {
	try {
		writeFileSync(CONFIG, `${JSON.stringify(c, null, 2)}\n`);
	} catch {
		/* config is a convenience */
	}
};

const textOf = (content: unknown): string => {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.filter((c: any) => c?.type === "text" && typeof c.text === "string").map((c: any) => c.text).join("\n");
};

/** The last "Recap: ..." line of a text, or "" when there is none. */
export const findRecap = (text: string): string => {
	const lines = text.split("\n");
	for (let i = lines.length - 1; i >= 0; i--) {
		const m = lines[i].match(/^\s*(?:[-*>]\s*)?[*_`]*recap[*_`]*\s*[:：]\s*[*_`]*\s*(.+?)\s*[*_`]*\s*$/i);
		if (m) return m[1].replace(/\s+/g, " ").slice(0, MAX_CHARS);
	}
	return "";
};

/** Reduce a model reply to one clean recap line, or "". */
export const cleanRecap = (raw: string): string => {
	const s = (raw || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
	const line = s.split("\n").map((l) => l.trim()).filter(Boolean).pop() ?? "";
	return (findRecap(line) || line.replace(/^["'`“”]+|["'`“”]+$/g, "")).replace(/\s+/g, " ").trim().slice(0, MAX_CHARS);
};

export default function (pi: ExtensionAPI) {
	if (process.env.PI_MONITOR_CHILD) return; // background sub-agents print their answer; no recap line there
	let config = loadConfig();
	let recap = "";
	let pending: AbortController | undefined;
	let lastError = "";

	const safe = <A extends unknown[], R>(fn: (...a: A) => R) => async (...a: A): Promise<Awaited<R> | undefined> => {
		try {
			return await fn(...a);
		} catch (e) {
			lastError = e instanceof Error ? e.message : String(e);
			return undefined;
		}
	};

	/** The newest recap in the session: a stored one (separate model) or a "Recap:" line of the main agent. */
	const latest = (ctx: ExtensionContext): string => {
		const branch = ctx.sessionManager.getBranch() as any[];
		for (let i = branch.length - 1; i >= 0; i--) {
			const e = branch[i];
			if (e?.type === "custom" && e.customType === ID && typeof e.data?.text === "string" && e.data.text) return e.data.text;
			if (e?.type !== "message" || e.message?.role !== "assistant") continue;
			const r = findRecap(textOf(e.message.content));
			if (r) return r;
		}
		return "";
	};

	const draw = (ctx: ExtensionContext) => {
		if (!ctx.hasUI) return;
		if (!config.enabled || !recap) {
			ctx.ui.setWidget(ID, undefined);
			return;
		}
		const line = `\u001b[94;1mrecap\u001b[0m ${recap}`;
		ctx.ui.setWidget(ID, () => ({ render: (width: number) => [truncateToWidth(line, Math.max(1, width), "…")], invalidate() {} }));
	};

	const refresh = (ctx: ExtensionContext) => {
		const r = latest(ctx);
		if (r) recap = r;
		draw(ctx);
	};

	/** "provider/model-id" to a configured model. Throws when unknown or its provider is not allowed. */
	const resolve = (ctx: ExtensionContext, spec: string): any => {
		const slash = spec.indexOf("/");
		const provider = slash > 0 ? spec.slice(0, slash) : "";
		const id = slash > 0 ? spec.slice(slash + 1) : "";
		if (!provider || !id) throw new Error(`model must be provider/model-id or "main", got ${spec}`);
		// Session text can be confidential: only the session's provider or one the user listed.
		if (provider !== ctx.model?.provider && !config.allowedProviders.includes(provider)) throw new Error(`provider ${provider} is not the session's provider and is not in allowedProviders (${CONFIG})`);
		const model = ctx.modelRegistry.find(provider, id);
		if (!model) throw new Error(`model ${spec} is not configured in Pi`);
		return model;
	};

	const buildPrompt = (ctx: ExtensionContext): string => {
		const branch = ctx.sessionManager.getBranch() as any[];
		const users: string[] = [];
		let reply = "";
		for (let i = branch.length - 1; i >= 0 && users.length < USER_MSGS; i--) {
			const e = branch[i];
			if (e?.type !== "message") continue;
			const t = textOf(e.message?.content).trim();
			if (!t) continue;
			if (e.message.role === "assistant" && !reply) reply = t;
			else if (e.message.role === "user") users.unshift(t.length > USER_CHARS ? `${t.slice(0, USER_CHARS)}…` : t);
		}
		if (users.length === 0) return "";
		return [
			...(recap ? ["<previous_recap>", recap, "</previous_recap>"] : []),
			"<user_prompts>",
			...users.map((u) => `- ${u.replace(/\n+/g, " ")}`),
			"</user_prompts>",
			"<end_of_last_assistant_reply>",
			reply.slice(-REPLY_TAIL_CHARS),
			"</end_of_last_assistant_reply>",
			"Write the recap.",
		].join("\n");
	};

	const ask = async (ctx: ExtensionContext, spec: string, prompt: string, signal: AbortSignal): Promise<string> => {
		const model = resolve(ctx, spec);
		const ac = new AbortController();
		const onAbort = () => ac.abort();
		signal.addEventListener("abort", onAbort);
		const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
		try {
			const options: any = { signal: ac.signal, maxTokens: 1000 };
			if ((model as any).reasoning) options.reasoning = "low";
			const res: any = await ctx.modelRegistry
				.streamSimple(model, { systemPrompt: SYSTEM, messages: [{ role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() }] }, options)
				.result();
			if (signal.aborted) return "";
			if (ac.signal.aborted) throw new Error(`${spec} timed out after ${TIMEOUT_MS / 1000}s`);
			if (res?.stopReason === "error") throw new Error(String(res.errorMessage ?? "model error"));
			return cleanRecap(textOf(res?.content));
		} finally {
			clearTimeout(timer);
			signal.removeEventListener("abort", onAbort);
		}
	};

	/** Ask the configured model for a recap and store it in the session. The old recap stays on failure. */
	const generate = async (ctx: ExtensionContext): Promise<boolean> => {
		pending?.abort();
		const prompt = buildPrompt(ctx);
		if (!prompt) return false;
		const ac = new AbortController();
		pending = ac;
		let text = "";
		try {
			for (const spec of [...new Set([config.model, config.fallbackModel || config.model])]) {
				try {
					text = await ask(ctx, spec, prompt, ac.signal);
					if (text) lastError = "";
					else if (!lastError) lastError = `${spec} returned no recap`;
				} catch (e) {
					lastError = e instanceof Error ? e.message : String(e);
				}
				if (text || ac.signal.aborted) break;
			}
		} finally {
			if (pending === ac) pending = undefined;
		}
		if (!text || ac.signal.aborted) return false;
		recap = text;
		pi.appendEntry(ID, { text, model: config.model });
		draw(ctx);
		return true;
	};

	pi.on("session_start", safe(async (_event: unknown, ctx: ExtensionContext) => {
		config = loadConfig();
		recap = "";
		refresh(ctx);
	}));
	pi.on("agent_start", safe(async () => pending?.abort()));
	pi.on("agent_settled", safe(async (event: any, ctx: ExtensionContext) => {
		if (!config.enabled) return;
		if (!config.model) refresh(ctx);
		else if (!event?.aborted) void generate(ctx).catch(() => undefined); // do not hold up other settled handlers
	}));
	pi.on("before_agent_start", safe(async (event: any) => (config.enabled && !config.model ? { systemPrompt: `${event.systemPrompt}\n\n${INSTRUCTION}` } : undefined)));

	pi.registerCommand(ID, {
		description: "Session recap line: /recap [on|off|model <provider/model-id|main>]",
		handler: async (args: string, ctx: ExtensionContext) => {
			const [cmd, arg] = String(args ?? "").trim().split(/\s+/).filter(Boolean);
			if (cmd === "on" || cmd === "off") {
				config = { ...config, enabled: cmd === "on" };
				saveConfig(config);
				if (!config.enabled) pending?.abort();
				draw(ctx);
				ctx.ui.notify(`recap: ${cmd}`, "info");
			} else if (cmd === "model" && arg) {
				const spec = arg === "main" || arg === "session" ? "" : arg;
				try {
					if (spec) resolve(ctx, spec);
				} catch (e) {
					ctx.ui.notify(`recap: ${e instanceof Error ? e.message : String(e)}`, "warning");
					return;
				}
				config = { ...config, model: spec };
				saveConfig(config);
				ctx.ui.notify(`recap: written by ${spec || "the main agent"}`, "info");
			} else {
				ctx.ui.notify(
					`recap: ${recap || "none yet (it is written when the next run ends)"}\n` +
						`${config.enabled ? "on" : "off"} · written by ${config.model || "the main agent"}${config.fallbackModel ? `, fallback ${config.fallbackModel}` : ""}` +
						(lastError ? ` · last error: ${lastError.slice(0, 160)}` : ""),
					"info",
				);
			}
		},
	});
}
