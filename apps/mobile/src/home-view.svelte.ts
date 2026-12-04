import { SvelteSet } from 'svelte/reactivity';

/** Home's own view state, kept on the client so opening a session and coming Back doesn't reset it. */
export class HomeView {
	query = $state('');
	/** Expanded project rows, by path. */
	readonly expanded = new SvelteSet<string>();
	/** Not reactive: read once when Home mounts. */
	scrollTop = 0;

	toggle(path: string): void {
		if (!this.expanded.delete(path)) this.expanded.add(path);
	}
}
