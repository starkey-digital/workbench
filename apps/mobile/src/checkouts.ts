import type { WorktreeInfo } from '@workbench/types';
import { pathKey } from './home-format.ts';

/**
 * The checkout a project's own folder is in: usually the main one, but a linked worktree can be a
 * project too. git lists real paths, so a project behind a symlink, or in a subfolder, matches by
 * `root`, the top level the host found for it. Undefined when neither matches: never a guess, since
 * sessions start in the folder whatever this names.
 */
export function ownCheckout(
	checkouts: WorktreeInfo[],
	projectPath: string,
	root: string | undefined
): WorktreeInfo | undefined {
	const at = (path: string) => checkouts.find((w) => pathKey(w.path) === pathKey(path));
	return at(projectPath) ?? (root === undefined ? undefined : at(root));
}
