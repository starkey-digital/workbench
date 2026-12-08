// Other mods' UI, for the chat: each one's status line, the band it draws
// above the prompt and its panes (copied as drawn, shown view-only), and its
// toasts, which are stored in the session (`workbench.toast` rows) so the chat
// keeps their history. Status and toasts reach this mod from any other in its
// tier or below; a band or pane only where this mod's hook sits above the one
// drawing it (the organization's tier, or loaded first).
import type { Register } from 'claude-code';
import * as server from './link';
import type { Line } from './lines';

const SELF = 'workbench';
export const TOAST_ROW = 'workbench.toast';
const MAX_TEXT = 500;
/** The same toast from the same mod again this soon is one toast. */
const TOAST_REPEAT_MS = 5_000;
/** A view redrawn faster than this is sent at this pace, its latest drawing last. */
const VIEW_EVERY_MS = 500;

const lastToast = new Map<string, number>();
const sentView = new Map<string, string>();
const viewSentAt = new Map<string, number>();
const viewPending = new Map<string, Line>();
const paneTitles = new Map<string, string>();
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

/** Whether a drawing holds anything to show: not a bare empty Box. */
export function drawsSomething(tree: unknown): boolean {
	if (tree === null || typeof tree !== 'object') return false;
	const children = (tree as { children?: unknown[] }).children;
	return Array.isArray(children) ? children.some((c) => c !== null && c !== '') : true;
}

/** Sends a view's line unless it's what was sent last; `false` when it should wait. */
function sendView(key: string, line: Line, now: number): boolean {
	const body = JSON.stringify(line.tree ?? null);
	if (sentView.get(key) === body && !viewPending.has(key)) return true;
	if (now - (viewSentAt.get(key) ?? 0) < VIEW_EVERY_MS) {
		viewPending.set(key, line);
		return false;
	}
	viewPending.delete(key);
	sentView.set(key, body);
	viewSentAt.set(key, now);
	server.emit(line);
	return true;
}

function flushView(key: string) {
	const line = viewPending.get(key);
	if (line) sendView(key, line, Date.now());
}

export const register: Register = (on) => {
	on('ui.toast', async ($, e, next) => {
		const plugin = next.origin.plugin;
		const text = e.text.trim();
		if (plugin === SELF || e.isRemoval || !text || !server.current()) return next(e);
		const key = `${plugin}\n${text}`;
		const now = Date.now();
		if (now - (lastToast.get(key) ?? 0) >= TOAST_REPEAT_MS) {
			lastToast.set(key, now);
			const shown = clip(text);
			// A notice the model never reads, kept in the session file.
			const stored = await $.session
				.append({
					message: {
						type: 'system',
						name: 'workbench.toast',
						content: [{ type: 'text', text: `${plugin}: ${shown}` }],
						data: { plugin, text: shown }
					}
				})
				.catch(() => undefined);
			if (stored?.uuid) server.emit(toastLine(stored.uuid, plugin, shown));
		}
		return next(e);
	});

	on('ui.status', ($, e, next) => {
		const plugin = next.origin.plugin;
		if (plugin !== SELF)
			server.emit({
				type: 'workbench_mod_status',
				plugin,
				text: e.text === undefined ? null : clip(e.text)
			});
		return next(e);
	});

	on('ui.open', async ($, e, next) => {
		const result = await next(e);
		const plugin = next.origin.plugin;
		if (plugin !== SELF && e.title) paneTitles.set(`${plugin}\n${e.id}`, e.title);
		return result;
	});

	on('ui.close', async ($, e, next) => {
		const result = await next(e);
		for (const [plugin, ids] of openPanes) {
			if (!ids.delete(e.id)) continue;
			const key = `pane\n${plugin}\n${e.id}`;
			viewPending.delete(key);
			sentView.delete(key);
			server.emit({ type: 'workbench_mod_view', plugin, view: 'pane', id: e.id, tree: null });
		}
		return result;
	});

	on('ui.render', { component: 'AbovePrompt', plugin: '*' }, async ($, e, next) => {
		const tree = await next(e);
		const plugin = e.plugin;
		if (!plugin || plugin === SELF || !server.current()) return tree;
		const key = `band\n${plugin}`;
		const line = {
			type: 'workbench_mod_view',
			plugin,
			view: 'band',
			tree: drawsSomething(tree) ? tree : null
		};
		if (!sendView(key, line, Date.now())) $.clock.after(VIEW_EVERY_MS, () => flushView(key));
		return tree;
	});

	on('ui.render', { component: 'Pane', plugin: '*' }, async ($, e, next) => {
		const tree = await next(e);
		const plugin = e.plugin;
		if (!plugin || plugin === SELF || !server.current()) return tree;
		const ids = openPanes.get(plugin) ?? new Set<string>();
		openPanes.set(plugin, ids.add(e.requestId));
		const key = `pane\n${plugin}\n${e.requestId}`;
		const line = {
			type: 'workbench_mod_view',
			plugin,
			view: 'pane',
			id: e.requestId,
			title: paneTitles.get(`${plugin}\n${e.requestId}`),
			tree
		};
		if (!sendView(key, line, Date.now())) $.clock.after(VIEW_EVERY_MS, () => flushView(key));
		return tree;
	});
};
