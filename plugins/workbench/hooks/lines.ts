import type { PermissionRequestDecision, SessionPromptCache, SessionRateLimit } from 'claude-code';

// The stream-json lines the chat folds and the text the plugin frames: no
// engine calls here, those stay in the hooks module.

export type Line = Record<string, unknown>;
export type Answer = {
	behavior?: string;
	message?: string;
	updatedInput?: Record<string, unknown>;
	updatedPermissions?: Extract<
		PermissionRequestDecision,
		{ behavior: 'allow' }
	>['updatedPermissions'];
};

/**
 * The chat's Send now for prompts already put into the running turn; core's
 * `QUEUED_NUDGE` hides it. Sent only once they were read: one still pending
 * runs as the next turn when the abort ends this one.
 */
export const QUEUED_NUDGE = 'Please answer the message I sent while you were working.';
/** The server's prompt-cache ping; core's `KEEPALIVE_PROMPT`. */
export const KEEPALIVE_PROMPT = 'Workbench cache keep-alive. Reply with only "ok".';
/** How the CLI frames a prompt typed while a turn runs; core's `QUEUED_PROMPT_PREFIX`. */
export const QUEUED_PREFIX = 'The user sent a new message while you were working:\n';
const ATTACHED_FILES = '\n\nAttached files (read each with the Read tool):\n';

const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];

/** A `/config` model value as the chat's picker shows it. */
export function modelOption(value: string) {
	const wide = value.endsWith('[1m]');
	const base = value.replace('[1m]', '');
	const name = base === 'opusplan' ? 'Opus Plan' : base.charAt(0).toUpperCase() + base.slice(1);
	return {
		value,
		displayName: wide ? `${name} (1M context)` : name,
		...(base === 'haiku' ? {} : { supportedEffortLevels: EFFORT_LEVELS })
	};
}

// The server turns attachments into `@path` mentions, so a prompt is text.
export function promptText(content: unknown): string {
	if (typeof content === 'string') return content;
	const blocks = Array.isArray(content) ? (content as { type?: string; text?: string }[]) : [];
	return blocks
		.filter((b) => b.type === 'text')
		.map((b) => b.text ?? '')
		.join('\n');
}

/** What a command's transcript row printed (`Goal set: …`), if it's an output row. */
export function commandRowOutput(text: string): string | undefined {
	const out = /^<local-command-(stdout|stderr)>([\s\S]*)<\/local-command-\1>$/.exec(text.trim());
	return out?.[2]?.trim() || undefined;
}

// What the transcript reads of a tool's structured result: an edit's patch,
// an Artifact's link. The rest (whole files, outputs) stays off the wire.
const RESULT_KEYS = [
	'structuredPatch',
	'url',
	'title',
	'version',
	'created_from_type',
	'updated',
	'opened'
];

export function slimResult(result: unknown): Line | undefined {
	if (!result || typeof result !== 'object') return undefined;
	const kept = Object.entries(result).filter(([k]) => RESULT_KEYS.includes(k));
	return kept.length ? Object.fromEntries(kept) : undefined;
}

/** Auto mode's classifier denied a call. One per call: its uuid is the call's. */
export function deniedLine(tool: string, toolUseId: string, reason: string | undefined): Line {
	return {
		type: 'system',
		subtype: 'permission_denied',
		tool_name: tool,
		tool_use_id: toolUseId,
		decision_reason_type: 'classifier',
		decision_reason: reason,
		uuid: `wbmod-denied-${toolUseId}`
	};
}

/**
 * A queued `SendFeedback` draft, said in the chat: its review card and `/feedback`
 * are the terminal's only (no plugin API reads or sends a draft). Nothing when
 * no draft was written (feedback off, a failed write).
 */
export function feedbackDraftLine(input: unknown, result: unknown, uuid: string): Line | undefined {
	if ((result as { success?: unknown } | undefined)?.success !== true) return undefined;
	const title = (input as { title?: unknown } | undefined)?.title;
	const named = typeof title === 'string' && title.trim() ? `: "${title.trim()}"` : '';
	return {
		type: 'system',
		subtype: 'local_command_output',
		content: `Claude drafted feedback about Claude Code${named}. Review and send it in the terminal with /feedback.`,
		workbench_in_terminal: true,
		uuid
	};
}

/**
 * Whether `tool.check`'s ask shows in chat as the terminal's dialog: only where
 * no classic hook has reached the mod (no PermissionRequest will ask in chat),
 * a person answers it, and the mode puts core's ask to them (core's verdict
 * already holds bypass and acceptEdits; auto mode's classifier answers first,
 * at `tool.judge`; dontAsk refuses).
 */
export function asksInTerminalOnly(a: {
	classicReached: boolean;
	approver?: string;
	mode?: string;
}): boolean {
	return !a.classicReached && a.approver === 'person' && a.mode !== 'auto' && a.mode !== 'dontAsk';
}

export function askLine(
	requestId: string,
	tool: string,
	input: unknown,
	toolUseId?: string,
	reason?: string,
	suggestions?: unknown
): Line {
	return {
		type: 'control_request',
		request_id: requestId,
		request: {
			subtype: 'can_use_tool',
			tool_name: tool,
			input,
			tool_use_id: toolUseId,
			description: reason,
			permission_suggestions: suggestions
		}
	};
}

/**
 * The files the server saved for a chat prompt (`workbench_attachments`);
 * `undefined` from a server that only puts them in the text as `@` mentions.
 */
export function attachedFiles(line: Line): string[] | undefined {
	const files = line.workbench_attachments;
	return Array.isArray(files)
		? files.filter((f): f is string => typeof f === 'string' && f.length > 0)
		: undefined;
}

/**
 * A prompt naming files to Read: a plugin's prompt never has its `@` mentions
 * (chat images and files) expanded, submitted or appended. Only the files the
 * server attached are listed; `@scope/pkg` in prose is no file. Without that
 * list (an older server) every mention counts, as it did.
 */
export function withAttachments(text: string, files?: readonly string[]): string {
	const listed =
		files ?? [...text.matchAll(/(?:^|\s)@(?:"([^"]+)"|(\S+))/g)].map((m) => m[1] ?? m[2]);
	return listed.length ? `${text}${ATTACHED_FILES}${listed.map((f) => `- ${f}`).join('\n')}` : text;
}

/** `/name args` as `$.command.run` takes it; a path like `/Users/x` is no command. */
export function slashCommand(text: string): { command: string; args: string } | undefined {
	const m = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
	return m ? { command: m[1], args: m[2]?.trim() ?? '' } : undefined;
}

/**
 * What was sent of a prompt the CLI folded into a running turn (a
 * `queued_command` row): since 2.1.339 its frame is in a system reminder.
 */
export function queuedPrompt(text: string): string | undefined {
	const wrapped = /^<system-reminder>\n([\s\S]*)\n<\/system-reminder>\s*$/.exec(text);
	const framed = wrapped?.[1] ?? text;
	if (!framed.startsWith(QUEUED_PREFIX)) return undefined;
	const rest = framed.slice(QUEUED_PREFIX.length);
	// What follows the prompt: the CLI's note in its reminder, or an older plugin's ask.
	const end = rest.lastIndexOf(wrapped ? '\n\nThis is how Claude Code surfaces' : '\n\nIMPORTANT:');
	return end < 0 ? rest : rest.slice(0, end);
}

/** A prompt as the person wrote it, without the files list `withAttachments` adds. */
export function withoutAttachments(text: string): string {
	return text.split(ATTACHED_FILES)[0];
}

/**
 * One `/mod/ask` reply: the answer, `null` to fall back to the terminal (no
 * chat open), or `undefined` to keep waiting.
 */
export function askAnswer(text: string): Answer | null | undefined {
	const reply = JSON.parse(text) as {
		answer?: { response?: { subtype?: string; response?: Answer; error?: string } };
		fallback?: boolean;
	} | null;
	if (!reply || typeof reply !== 'object' || Array.isArray(reply)) throw new Error('not an answer');
	if (reply.fallback) return null;
	const response = reply.answer?.response;
	if (!response) return undefined;
	return response.subtype === 'error'
		? { behavior: 'deny', message: response.error }
		: (response.response ?? { behavior: 'deny' });
}

const unixSeconds = (iso: string | undefined) => {
	const ms = iso ? Date.parse(iso) : NaN;
	return Number.isNaN(ms) ? undefined : Math.floor(ms / 1000);
};

/**
 * The most used rate-limit window, as the SDK's `rate_limit_event` reports one,
 * plus every window (`windows`): the server answers plan usage from them.
 */
export function rateLimitLine(windows: readonly SessionRateLimit[]): Line | undefined {
	const top = [...windows].sort((a, b) => b.percentUsed - a.percentUsed)[0];
	if (!top) return undefined;
	// The SDK warns past its own thresholds; 90% is where the chat starts to.
	const status =
		top.percentUsed >= 100 ? 'rejected' : top.percentUsed >= 90 ? 'allowed_warning' : 'allowed';
	const resetsAt = unixSeconds(top.resetsAt);
	return {
		type: 'rate_limit_event',
		rate_limit_info: {
			status,
			rateLimitType: top.kind,
			utilization: top.percentUsed / 100,
			...(resetsAt === undefined ? {} : { resetsAt })
		},
		windows: windows.map((w) => ({
			kind: w.kind,
			percentUsed: w.percentUsed,
			resetsAt: unixSeconds(w.resetsAt)
		}))
	};
}

/**
 * The CLI's own prompt-cache state, which the server's keep-warm times itself
 * by: its lifetime in seconds and when it expires (`null` once cold).
 */
export function promptCacheLine(cache: SessionPromptCache | undefined): Line | undefined {
	const ttl = cache && { '5m': 300, '1h': 3600 }[cache.ttl];
	if (!ttl) return undefined;
	return {
		type: 'workbench_prompt_cache',
		ttl,
		expiresAt: (cache.isWarm && cache.expiresAt) || null
	};
}

/** A task status as the SDK's `task_notification` names an end, or `running`. */
export function taskStatus(status: string): string {
	if (status === 'running' || status === 'pending') return 'running';
	if (status === 'killed' || status === 'stopped') return 'stopped';
	return status === 'failed' ? 'failed' : 'completed';
}

/** The task and outcome a `<task-notification>` delivery names. */
export function taskNotification(
	text: string
): { id: string; status: string; summary?: string } | undefined {
	const tag = (name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(text)?.[1]?.trim();
	const id = tag('task-id');
	const status = tag('status');
	return id && status ? { id, status: taskStatus(status), summary: tag('summary') } : undefined;
}

const ENTITIES: Record<string, string> = { apos: "'", quot: '"', lt: '<', gt: '>', amp: '&' };

const JOB_CHARS = 80;
// The CLI's wrappers around what it delivers itself.
const WRAPPER =
	/^<\/?(teammate-message|agent-message|cross-session-message|task-notification|system-reminder|system-note|wake|relay)[\s>]/;

/** A message's first line as a job's label, for one sent without a summary; not a protocol message. */
export function jobIn(message: string): string | undefined {
	const line = message.trim().split('\n', 1)[0]?.trim();
	if (!line || line.startsWith('{') || WRAPPER.test(line)) return undefined;
	const chars = [...line];
	return chars.length > JOB_CHARS ? `${chars.slice(0, JOB_CHARS - 1).join('')}…` : line;
}

/**
 * What a teammate's turn is for, when the lead's messages started it: the newest
 * one's summary, else its first line. The CLI keeps the first job's description;
 * the chat's list shows this.
 */
export function leadsJob(text: string): string | undefined {
	const sent = /^<teammate-message teammate_id="team-lead"([^>]*)>\s*([^\n]*)/gm;
	return [...text.matchAll(sent)]
		.map(
			([, attributes = '', body = '']) =>
				/ summary="([^"]+)"/
					.exec(attributes)?.[1]
					?.replace(/&(apos|quot|lt|gt|amp);/g, (_, name: string) => ENTITIES[name] ?? '') ??
				jobIn(body)
		)
		.filter((job) => job !== undefined)
		.at(-1);
}

/** The keyword that raises a turn's effort (CLI 2.1.311+), as the TUI matches it: a word, not quoted or in a path. */
export function raisesEffort(text: string): boolean {
	return /(^|[\s(])ultrathink(?=$|[\s.,!?;:)])/i.test(text);
}

/**
 * The effort a main-thread request runs with, given the chat's pick
 * (`chosen`), what the engine resolved for this request (`engine`), the
 * engine's value when the pick was first applied (`base`), and whether this
 * turn was raised with `ultrathink`. `cleared`: the engine moved off `base`
 * for another reason (a pick in the TUI, an admin's effort cap), so the pick
 * gives way for good. A raised turn keeps the pick for later turns but runs
 * at the engine's level.
 */
export function effortFor<E>(
	chosen: E | undefined,
	engine: E,
	base: { value: E } | undefined,
	raised: boolean
): { sent: E | undefined; base: { value: E } | undefined; cleared: boolean } {
	if (chosen === undefined) return { sent: engine, base, cleared: false };
	if (!base) return { sent: chosen, base: { value: engine }, cleared: false };
	if (engine === base.value) return { sent: chosen, base, cleared: false };
	if (raised) return { sent: engine, base, cleared: false };
	return { sent: engine, base: undefined, cleared: true };
}
