import type { WorktreeInfo } from '@workbench/types';
import { pathKey } from './home-format.ts';

/**
 * The checkout that is the project's own folder: usually the main one, but a linked worktree can
 * be added as a project too. git lists real paths, so a project added through a symlink is matched
 * by how much of the end of its path agrees; undefined when none does (a bare repository).
 */
export function ownCheckout(
	checkouts: WorktreeInfo[],
	projectPath: string
): WorktreeInfo | undefined {
	const parts = pathKey(projectPath).split('/').reverse();
	let own: WorktreeInfo | undefined;
	let most = 0;
	for (const w of checkouts) {
		const other = pathKey(w.path).split('/').reverse();
		const differs = parts.findIndex((part, i) => part !== other[i]);
		const shared = differs === -1 ? parts.length : differs;
		if (shared > most) [own, most] = [w, shared];
	}
	return own;
}
