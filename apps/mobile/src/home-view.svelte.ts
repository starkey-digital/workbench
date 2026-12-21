/** Home's own view state, kept on the client so opening a session and coming Back doesn't reset it. */
export class HomeView {
	query = $state('');
	/** The project whose screen is open, by path; null on the list. */
	project = $state<string | null>(null);
	/** The worktree picked on that screen, by path; null for the project's own folder. */
	worktree = $state<string | null>(null);
	/** Not reactive: read once when Home mounts. */
	scrollTop = 0;

	openProject(path: string): void {
		this.project = path;
		this.worktree = null;
	}

	closeProject = (): void => {
		this.project = null;
	};
}
