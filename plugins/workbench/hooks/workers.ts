// Workbench's worker tools: start other Claude or Codex sessions, then read,
// prompt, wait on and stop them. The server owns them: it lists them for this
// terminal's pane (`POST /mod/tools`) and answers each call (`POST
// /mod/tools/call`) as that pane, so the plugin only registers and forwards.
// Every call needs a key: every process in the terminal has the token, and
// only this `claude` was handed the key, in its own launch settings file
// (`launch_settings.rs`), so a call is one Claude's permission check let
// through. The plugin takes it out of the environment before anything the
// session runs can inherit it, claims the tools with it once, and keeps both
// where the host holds them for the session, so a reload claims nothing again.

import type { Fetch } from './link';
import type { WorkbenchWorkerTool, WorkbenchWorkerTools } from '../types/workbench';

export type WorkerTool = WorkbenchWorkerTool;

export type ServerLink = { url: string; token: string };

export type WorkerTools = WorkbenchWorkerTools;

const TOKEN_HEADER = 'x-workbench-mod-token';
const KEY_HEADER = 'x-workbench-tools-key';
/** Inside the 5s the session start gives the claim, so a slow answer still lands in time. */
const LIST_MS = 3_000;
/** `wait_for_workers` may take the server's longest wait (540 s); fetch allows ten minutes. */
const CALL_MS = 590_000;

function valid(tool: unknown): tool is WorkerTool {
	const t = tool as Partial<WorkerTool> | null;
	return (
		typeof t?.name === 'string' &&
		typeof t.description === 'string' &&
		typeof t.inputSchema === 'object' &&
		t.inputSchema !== null
	);
}

const none: WorkerTools = { key: '', tools: [] };

/** Claim the tools this terminal's pane may use with `key`; none from a server without them. */
export async function workerTools(
	fetch: Fetch,
	link: ServerLink,
	key: string
): Promise<WorkerTools> {
	const res = await fetch(`${link.url}/mod/tools`, {
		method: 'POST',
		headers: { [TOKEN_HEADER]: link.token, [KEY_HEADER]: key },
		timeoutMs: LIST_MS
	}).catch(() => undefined);
	if (!res?.ok) return none;
	try {
		const body = JSON.parse(res.text) as { tools?: unknown };
		if (!Array.isArray(body.tools)) return none;
		const tools = body.tools.filter(valid);
		return tools.length ? { key, tools } : none;
	} catch {
		return none;
	}
}

/** Give `key` up: nobody may use it, the plugin included. */
export async function giveUpWorkerTools(fetch: Fetch, link: ServerLink, key: string) {
	await fetch(`${link.url}/mod/tools`, {
		method: 'DELETE',
		headers: { [TOKEN_HEADER]: link.token, [KEY_HEADER]: key },
		timeoutMs: LIST_MS
	}).catch(() => undefined);
}

/** What claiming needs from the host: the launch's key, and the session's keeping. */
export type Claim = {
	fetch: Fetch;
	link: ServerLink;
	/** The key the launch put in this process's environment, if any. */
	launchKey: string | undefined;
	/** Whether it was taken out of the environment. */
	hidden: boolean;
	/** What an earlier load of this plugin claimed in this session. */
	kept: () => Promise<WorkerTools | undefined>;
	keep: (claimed: WorkerTools) => Promise<void>;
};

/**
 * The tools and their key: kept from an earlier load, else claimed with the
 * launch's key. A key that stayed in the environment, or whose claim failed,
 * is given up, so no process can use it.
 */
export async function claimWorkerTools(c: Claim): Promise<WorkerTools> {
	const kept = await c.kept().catch(() => undefined);
	if (kept?.key && kept.tools.length) return kept;
	const key = c.launchKey;
	if (!key) return none;
	const claimed = c.hidden ? await workerTools(c.fetch, c.link, key) : none;
	if (!claimed.key) {
		await giveUpWorkerTools(c.fetch, c.link, key);
		return none;
	}
	await c.keep(claimed).catch(() => undefined);
	return claimed;
}

/** The call's own arguments: `tool.call`'s input less the keys the engine adds. */
export function toolArguments(e: Record<string, unknown>): Record<string, unknown> {
	const { tool: _tool, tool_use_id: _id, agentId: _agent, consent: _consent, ...input } = e;
	return input;
}

/** What the model reads: the server's answer, or its refusal as an error. */
export async function callWorkerTool(
	fetch: Fetch,
	link: ServerLink,
	key: string,
	name: string,
	args: Record<string, unknown>
): Promise<{ result: string } | { deny: string }> {
	let res;
	try {
		res = await fetch(`${link.url}/mod/tools/call`, {
			method: 'POST',
			headers: {
				[TOKEN_HEADER]: link.token,
				[KEY_HEADER]: key,
				'content-type': 'application/json'
			},
			body: JSON.stringify({ name, arguments: args }),
			timeoutMs: CALL_MS
		});
	} catch (e) {
		return { deny: `Workbench couldn't be reached: ${e instanceof Error ? e.message : e}` };
	}
	if (!res.ok) return { deny: `Workbench refused the call (HTTP ${res.status}).` };
	let body: { text?: unknown; isError?: unknown };
	try {
		body = JSON.parse(res.text);
	} catch {
		return { deny: "Workbench's answer couldn't be read." };
	}
	const text = typeof body.text === 'string' ? body.text : '';
	return body.isError === true ? { deny: text || 'Refused.' } : { result: text };
}
