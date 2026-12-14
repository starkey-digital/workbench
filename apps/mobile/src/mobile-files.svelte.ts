import { OpenFiles, relativeTo, type FilesApi } from '@workbench/files-ui';
import type { FileTarget } from '@workbench/types';

/**
 * The Files screen: one folder's tree, and the file picked from it. Back goes
 * from the file to the tree, then closes; a close with unsaved edits asks first.
 */
export class MobileFiles {
	view = $state<'tree' | 'file'>('tree');
	/** Back was pressed with unsaved edits: the screen asks before dropping them. */
	confirmingClose = $state(false);
	readonly files: OpenFiles;
	readonly target: FileTarget;
	readonly title: string;
	readonly api: FilesApi;

	constructor(api: FilesApi, target: FileTarget, title: string) {
		this.api = api;
		this.target = target;
		this.title = title;
		this.files = new OpenFiles(api, target);
	}

	/** Show `path` (absolute, or relative to the folder); `false` when it's outside the folder. */
	open(path: string, line?: number): boolean {
		const rel = relativeTo(this.target, path);
		if (!rel) return false;
		this.files.open(rel, line);
		this.view = 'file';
		this.confirmingClose = false;
		return true;
	}

	/** One step back: `true` while the screen stays (file to tree, or the ask shown). */
	back(): boolean {
		if (this.view === 'file') {
			this.view = 'tree';
			return true;
		}
		if (this.files.dirty && !this.confirmingClose) {
			this.confirmingClose = true;
			return true;
		}
		return false;
	}
}
