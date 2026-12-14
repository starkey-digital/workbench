import { DiffComments } from './diff-comments.svelte';
import { parseDiff } from './diff-parse';

/** A turn's changes, everything uncommitted, or the whole branch. */
export type ChangeScope = 'turn' | 'uncommitted' | 'branch';

export type LoadDiff = (scope: ChangeScope, messageId?: string) => Promise<string>;

/** The chat's changes panel: which diff it shows and the diff itself. */
export class ChatChanges {
	open = $state(false);
	scope = $state<ChangeScope>('turn');
	/** The message whose turn `turn` shows. */
	messageId = $state<string | null>(null);
	text = $state.raw<string | null>(null);
	readonly files = $derived(this.text ? parseDiff(this.text) : []);
	loading = $state(false);
	error = $state<string | null>(null);
	/** Notes on its lines, kept across scopes and refreshes. */
	readonly comments = new DiffComments();
	/** A late reply never replaces a newer pick's. */
	private request = 0;

	constructor(
		private readonly load: LoadDiff,
		/** The newest user message, for the latest turn. */
		private readonly latest: () => string | null
	) {}

	/** Open on `scope`; a turn without a message is the latest one. */
	show(scope: ChangeScope, messageId?: string): Promise<void> {
		this.open = true;
		this.scope = scope;
		if (scope === 'turn') this.messageId = messageId ?? this.latest();
		return this.refresh();
	}

	async refresh(): Promise<void> {
		const request = ++this.request;
		// The open note box is on lines of the diff being replaced.
		this.comments.cancel();
		this.text = null;
		this.error = null;
		if (this.scope === 'turn' && !this.messageId) {
			this.error = 'No messages yet.';
			return;
		}
		this.loading = true;
		try {
			const text = await this.load(
				this.scope,
				this.scope === 'turn' ? (this.messageId ?? undefined) : undefined
			);
			if (request === this.request) this.text = text;
		} catch (e) {
			if (request === this.request) this.error = e instanceof Error ? e.message : String(e);
		} finally {
			if (request === this.request) this.loading = false;
		}
	}

	close(): void {
		this.request++;
		this.comments.cancel();
		this.open = false;
		this.loading = false;
	}
}
