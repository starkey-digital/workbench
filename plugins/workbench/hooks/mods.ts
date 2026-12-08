// Other mods' UI, for the chat: each one's status line, the band it draws
// above the prompt and its panes (copied as drawn, shown view-only), and its
// toasts, which are stored in the session (`workbench.toast` rows) so the chat
// keeps their history. Status and toasts reach this mod from any other in its
// tier or below; a band or pane only where this mod's hook sits above the one
// drawing it (the organization's tier, or loaded first).
import type { EngineInterface, Register } from 'claude-code';
import * as server from './link';
import type { Line } from './lines';

const SELF = 'workbench';
export const TOAST_ROW = 'workbench.toast';
const MAX_TEXT = 500;
/** The same toast from the same mod again this soon is one toast. */
const TOAST_REPEAT_MS = 5_000;
/** A keyed toast (one a mod updates in place) is stored once it stops changing for this long. */
const KEYED_SETTLE_MS = 3_000;
/** How long storing a toast may hold up the mod that showed it. */
const STORE_MS = 2_000;
/** A status or view changed faster than this is sent at this pace, its latest last. */
const SEND_EVERY_MS = 500;
/** A drawing any bigger isn't sent (the server keeps none bigger either). */
const MAX_TREE_BYTES = 16 * 1024;

const lastToast = new Map<string, number>();
const keyed = new Map<string, { plugin: string; text: string; version: number }>();
/** One count for every keyed toast, so an old settle timer never matches a newer toast. */
let keyedVersion = 0;
const sent = new Map<string, string>();
const sentAt = new Map<string, number>();
const pending = new Map<string, Line>();
/** Open pane ids by mod, to close them in the chat when they close. */
const openPanes = new Map<string, Set<string>>();

const clip = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text);

/** The toast as the session file stores it, for the chat to fold live. */
export function toastLine(uuid: string, plugin: string, text: string): Line {
	return {
		type: 'system',
		subtype: 'informational',
		uuid,
		content: `${plugin}: ${text}`,
		pluginRow: { plugin: SELF, name: TOAST_ROW, data: { plugin, text } }
	};
}

/** `tree`, or `null` past the size the chat takes. */
export function sized(tree: unknown): unknown {
	return server.utf8Bytes(JSON.stringify(tree ?? null)) > MAX_TREE_BYTES ? null : tree;
}

/** Whether a drawing holds anything to show: not a bare empty Box. */
export function drawsSomething(tree: unknown): boolean {
	if (tree === null || typeof tree !== 'object') return false;
	const children = (tree as { children?: unknown[] }).children;
	return Array.isArray(children) ? children.some((c) => c !== null && c !== '') : true;
}

/**
 * Sends `line` for `key` unless it's what was sent last, at most once per
 * `SEND_EVERY_MS`; `false` when it waits for `flush`. A cleared one (`gone`)
 * stops standing, so a later hello doesn't say it again.
 */
export function send(key: string, line: Line, gone: boolean, now: number): boolean {
	const body = JSON.stringify(line);
	if (sent.get(key) === body && !pending.has(key)) return true;
	if (now - (sentAt.get(key) ?? 0) < SEND_EVERY_MS) {
		pending.set(key, line);
		return false;
	}
	pending.delete(key);
	sent.set(key, body);
	sentAt.set(key, now);
	server.stand(key, line, gone);
	return true;
}

function flush(key: string) {
	const line = pending.get(key);
	if (line) send(key, line, line.tree === null || line.text === null, Date.now());
}

/** Stores a toast as a session row and shows it in the chat, bounded. */
async function store($: EngineInterface, plugin: string, text: string) {
	const stored = await server.within(
		STORE_MS,
		$.session
			.append({
				message: {
					type: 'system',
					name: 'workbench.toast',
					content: [{ type: 'text', text: `${plugin}: ${text}` }],
					data: { plugin, text }
				}
			})
			.catch(() => undefined)
	);
	if (stored?.uuid) server.emit(toastLine(stored.uuid, plugin, text));
}

/** Stores a keyed toast's latest text if nothing changed it since `version`. */
async function settle($: EngineInterface, key: string, version?: number) {
	const last = keyed.get(key);
	if (!last || (version !== undefined && last.version !== version)) return;
	keyed.delete(key);
	await store($, last.plugin, last.text);
}

export const register: Register = (on) => {
	on('ui.toast', async ($, e, next) => {
		const result = await next(e);
		const plugin = next.origin.plugin;
		if (plugin === SELF || !server.current()) return result;
		const text = clip(e.text.trim());
		if (e.key !== undefined) {
			// Updated in place (progress): one row, its last text.
			const key = `${plugin}\n${e.key}`;
			if (e.isRemoval) await settle($, key);
			else if (text) {
				const version = ++keyedVersion;
				keyed.set(key, { plugin, text, version });
				$.clock.after(KEYED_SETTLE_MS, () => void settle($, key, version));
			}
			return result;
		}
		if (e.isRemoval || !text) return result;
		const key = `${plugin}\n${text}`;
		const now = Date.now();
		if (now - (lastToast.get(key) ?? 0) < TOAST_REPEAT_MS) return result;
		lastToast.set(key, now);
		await store($, plugin, text);
		return result;
	});

	// The terminal shows the toast itself; its stored row is the chat's alone.
	on('ui.render', { plugin: SELF, component: 'toast' }, () => ({ type: 'Box' }));

	on('ui.status', ($, e, next) => {
		const plugin = next.origin.plugin;
		if (plugin === SELF) return next(e);
		const key = `status\n${plugin}`;
		const text = e.text === undefined ? null : clip(e.text);
		const line = { type: 'workbench_mod_status', plugin, text };
		if (!send(key, line, text === null, Date.now())) $.clock.after(SEND_EVERY_MS, () => flush(key));
		return next(e);
	});

	on('ui.close', async ($, e, next) => {
		const result = await next(e);
		// A hook beneath that answered itself kept the pane open: the trace stops short of the engine.
		// An unload drops the pane before the close is raised, whatever a hook answers.
		if (e.origin.kind !== 'unload' && !next.trace.some((link) => link.plugin === 'engine'))
			return result;
		// Ids are their opener's: the closing mod's own, else the one mod holding it.
		const holders = [...openPanes].filter(([, ids]) => ids.has(e.id)).map(([p]) => p);
		const plugin = holders.includes(next.origin.plugin)
			? next.origin.plugin
			: holders.length === 1
				? holders[0]
				: undefined;
		if (plugin) {
			openPanes.get(plugin)?.delete(e.id);
			const key = `pane\n${plugin}\n${e.id}`;
			pending.delete(key);
			sentAt.delete(key);
			const line = { type: 'workbench_mod_view', plugin, view: 'pane', id: e.id, tree: null };
			send(key, line, true, Date.now());
		}
		return result;
	});

	on('ui.render', { component: 'AbovePrompt', plugin: '*' }, async ($, e, next) => {
		const tree = await next(e);
		const plugin = e.plugin;
		if (!plugin || plugin === SELF) return tree;
		const key = `band\n${plugin}`;
		const shown = drawsSomething(tree) ? sized(tree) : null;
		const line = { type: 'workbench_mod_view', plugin, view: 'band', tree: shown };
		if (!send(key, line, shown === null, Date.now()))
			$.clock.after(SEND_EVERY_MS, () => flush(key));
		return tree;
	});

	on('ui.render', { component: 'Pane', plugin: '*' }, async ($, e, next) => {
		const tree = await next(e);
		const plugin = e.plugin;
		if (!plugin || plugin === SELF) return tree;
		const ids = openPanes.get(plugin) ?? new Set<string>();
		openPanes.set(plugin, ids.add(e.requestId));
		const key = `pane\n${plugin}\n${e.requestId}`;
		const line = {
			type: 'workbench_mod_view',
			plugin,
			view: 'pane',
			id: e.requestId,
			title: e.props.title,
			tree: sized(tree)
		};
		if (!send(key, line, line.tree === null, Date.now()))
			$.clock.after(SEND_EVERY_MS, () => flush(key));
		return tree;
	});
};
