// Workbench's worker tools: start other Claude or Codex sessions, then read,
// prompt, wait on and stop them. The server owns them: it lists them for this
// terminal's pane (`POST /mod/tools`) and answers each call (`POST
// /mod/tools/call`) as that pane, so the plugin only registers and forwards.
// The list comes once per terminal with a key that every call needs: every
// process in the terminal has the token, and only this one has the key, so a
// call is one Claude's permission check let through.

import type { Fetch } from './link';

export type WorkerTool = {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
};

export type ServerLink = { url: string; token: string };

export type WorkerTools = { key: string; tools: WorkerTool[] };

const TOKEN_HEADER = 'x-workbench-mod-token';
const KEY_HEADER = 'x-workbench-tools-key';
const LIST_MS = 5_000;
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

/** The tools this terminal's pane may use and their key; none from a server without them. */
export async function workerTools(fetch: Fetch, link: ServerLink): Promise<WorkerTools> {
	const none = { key: '', tools: [] };
	const res = await fetch(`${link.url}/mod/tools`, {
		method: 'POST',
		headers: { [TOKEN_HEADER]: link.token },
		timeoutMs: LIST_MS
	}).catch(() => undefined);
	if (!res?.ok) return none;
	try {
		const body = JSON.parse(res.text) as { key?: unknown; tools?: unknown };
		if (typeof body.key !== 'string' || !body.key || !Array.isArray(body.tools)) return none;
		return { key: body.key, tools: body.tools.filter(valid) };
	} catch {
		return none;
	}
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
