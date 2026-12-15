import { owned } from '@workbench/chat-ui';
import { filesClient, OpenFiles, relativeTo, type FilesApi } from '@workbench/files-ui';
import type { ServerAddress } from '@workbench/transport';
import type { FileTarget } from '$types/files';
import { ConfirmAction } from '$lib/utils/confirm-action.svelte';
import type { WorkspaceStore } from '$stores/workspaces.svelte';
import type { ProjectWorkspace } from '$types/workbench';

/** The workspace fields the editor needs: which folder, and which terminal tab shows. */
type EditorWorkspace = Pick<
	ProjectWorkspace,
	'id' | 'projectPath' | 'worktreePath' | 'activeTerminalTabId'
>;

type TabPicks = Pick<WorkspaceStore, 'tabPicks'>;

/**
 * Each workspace's open files on one server, and whether its editor shows.
 * Editor tabs are this device's, not the server's: they sit after the
 * workspace's terminal tabs, and the editor covers the terminals while one is
 * picked. A terminal tab picked (a click, a session or notification jump, a new
 * session) uncovers them.
 */
export class EditorStore {
	/** Per workspace: the terminal tab the editor was shown over, and its pick count then. */
	private shownOver = $state<Record<string, { tab: string; pick: number }>>({});
	/** The workspace whose Go to file box is open. */
	quickOpenFor = $state<string | null>(null);
	/** Closing a file with unsaved edits asks first. */
	readonly closing = new ConfirmAction<{ workspaceId: string; path: string }>();
	readonly api: FilesApi;
	// Not reactive: each OpenFiles holds its own state, made once on first read.
	private readonly files: Record<string, OpenFiles> = {};
	private readonly storagePrefix: string;
	private readonly picks: TabPicks;

	/** `picks`: the workspace store's `tabPicks`, so picking a terminal tab (any way) uncovers it. */
	constructor(address: () => Promise<ServerAddress>, storagePrefix: string, picks: TabPicks) {
		this.api = filesClient(address);
		this.storagePrefix = storagePrefix;
		this.picks = picks;
	}

	static target(ws: EditorWorkspace): FileTarget {
		return ws.worktreePath
			? { projectPath: ws.projectPath, worktreePath: ws.worktreePath }
			: { projectPath: ws.projectPath };
	}

	/**
	 * Made under its own root: the first view to ask (tabs, editor) unmounts on a
	 * re-render, and its deriveds (`active`, `dirty`) would stop updating with it.
	 */
	filesFor(ws: EditorWorkspace): OpenFiles {
		return (this.files[ws.id] ??= owned(
			() => new OpenFiles(this.api, EditorStore.target(ws), `${this.storagePrefix}.${ws.id}`)
		)[0]);
	}

	/** Whether the editor covers this workspace's terminals now. */
	isShown(ws: EditorWorkspace): boolean {
		const over = this.shownOver[ws.id];
		return (
			over?.tab === ws.activeTerminalTabId &&
			over.pick === (this.picks.tabPicks[ws.id] ?? 0) &&
			!!this.filesFor(ws).active
		);
	}

	/**
	 * Show `path` (absolute, or relative to the workspace's folder) at `line`.
	 * `false`: it's outside the folder, so nothing opened.
	 */
	open(ws: EditorWorkspace, path: string, line?: number): boolean {
		const rel = relativeTo(EditorStore.target(ws), path);
		if (!rel) return false;
		this.filesFor(ws).open(rel, line);
		this.show(ws);
		return true;
	}

	/** Show an already open file's tab. */
	activate(ws: EditorWorkspace, path: string): void {
		this.filesFor(ws).activate(path);
		this.show(ws);
	}

	/** Back to the terminals. */
	hide(workspaceId: string): void {
		delete this.shownOver[workspaceId];
	}

	/** Close a tab; one with unsaved edits asks first. */
	close(ws: EditorWorkspace, path: string): void {
		const doc = this.filesFor(ws).docs.find((d) => d.path === path);
		if (doc?.dirty) this.closing.request({ workspaceId: ws.id, path });
		else this.closeNow(ws.id, path);
	}

	/** Close the tab `closing` asked about, dropping its edits. */
	discardAndClose(): void {
		void this.closing.confirm(async ({ workspaceId, path }) => this.closeNow(workspaceId, path));
	}

	private closeNow(workspaceId: string, path: string): void {
		const files = this.files[workspaceId];
		files?.close(path);
		if (!files?.active) this.hide(workspaceId);
	}

	private show(ws: EditorWorkspace): void {
		this.shownOver[ws.id] = {
			tab: ws.activeTerminalTabId,
			pick: this.picks.tabPicks[ws.id] ?? 0
		};
	}
}
