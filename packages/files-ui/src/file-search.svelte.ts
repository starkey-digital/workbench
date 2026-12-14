import type { FileTarget, SearchHit, SearchResult } from '@workbench/types';
import type { FilesApi } from './files-api';

/** Typing pauses this long before a search goes out. */
const DEBOUNCE_MS = 300;

/** Search across a folder's files: the query, its options and the answer to the latest one. */
export class FileSearchState {
	query = $state('');
	regex = $state(false);
	caseSensitive = $state(false);
	result = $state.raw<SearchResult | null>(null);
	searching = $state(false);
	error = $state<string | null>(null);
	/** Hits by file, in the order the files first match. */
	readonly groups = $derived.by(() => {
		const groups: { path: string; hits: SearchHit[] }[] = [];
		for (const hit of this.result?.hits ?? []) {
			const last = groups[groups.length - 1];
			if (last?.path === hit.path) last.hits.push(hit);
			else groups.push({ path: hit.path, hits: [hit] });
		}
		return groups;
	});
	private readonly api: FilesApi;
	private readonly target: FileTarget;
	private seq = 0;
	private timer: ReturnType<typeof setTimeout> | undefined;

	constructor(api: FilesApi, target: FileTarget) {
		this.api = api;
		this.target = target;
	}

	/** Search after a pause in typing. */
	schedule(): void {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => void this.run(), DEBOUNCE_MS);
	}

	/** Search now; an answer to an older query that arrives later is dropped. */
	async run(): Promise<void> {
		clearTimeout(this.timer);
		const seq = ++this.seq;
		const query = this.query.trim();
		if (query.length < 2) {
			this.result = null;
			this.error = null;
			this.searching = false;
			return;
		}
		this.searching = true;
		try {
			const result = await this.api.search(this.target, query, {
				regex: this.regex,
				caseSensitive: this.caseSensitive
			});
			if (seq !== this.seq) return;
			this.result = result;
			this.error = null;
		} catch (e) {
			if (seq !== this.seq) return;
			this.error = e instanceof Error ? e.message : String(e);
		} finally {
			if (seq === this.seq) this.searching = false;
		}
	}
}
