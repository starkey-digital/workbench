import { SvelteMap } from 'svelte/reactivity';
import {
	isAISessionType,
	type AISessionType,
	type PaneView,
	type TerminalPaneState
} from '$types/workbench';

/**
 * Panes mid-switch between terminal and chat, and where they're going. Shared,
 * so the tab's switch and the pane's own show the same one.
 */
export const switching = new SvelteMap<string, PaneView>();

/** The agent a pane can show as a chat: a Codex pane always (chat starts a thread), a Claude one once it has a session. */
export function chatAgent(pane: TerminalPaneState): AISessionType | null {
	if (!isAISessionType(pane.type)) return null;
	return pane.type === 'codex' || pane.claudeSessionId ? pane.type : null;
}

/** The view a pane shows: chat only when it can. */
export function paneView(pane: TerminalPaneState): PaneView {
	return chatAgent(pane) && pane.view === 'chat' ? 'chat' : 'terminal';
}

/** Move a pane to `view`, once at a time; `false` when one is already under way. Throws what the store throws. */
export async function switchPaneView(
	store: { setPaneView(paneId: string, view: PaneView): Promise<void> },
	paneId: string,
	view: PaneView
): Promise<boolean> {
	if (switching.has(paneId)) return false;
	switching.set(paneId, view);
	try {
		await store.setPaneView(paneId, view);
		return true;
	} finally {
		switching.delete(paneId);
	}
}
