import type { ChatFile, ChatImage } from '@workbench/types';
import { onPrefChange, readPref } from './stored-pref.ts';

export const STASH_KEY = 'workbench.prompt-stash';
/** Never dropped to make room: a full stash refuses the next one. */
export const MAX_STASHED = 100;

export interface StashedPrompt {
	text: string;
	images: ChatImage[];
	files: ChatFile[];
	/** Unix ms it was stashed; unique in the stash. */
	at: number;
}

/** What's saved, keeping only well-formed entries. */
export function parseStash(raw: string | null): StashedPrompt[] {
	try {
		const list: unknown = JSON.parse(raw ?? '[]');
		if (!Array.isArray(list)) return [];
		return list.filter(
			(p): p is StashedPrompt =>
				typeof p?.text === 'string' &&
				Array.isArray(p.images) &&
				Array.isArray(p.files) &&
				typeof p.at === 'number'
		);
	} catch {
		return [];
	}
}

/**
 * Drafts set aside on this device (⌘S / Ctrl+S in the composer), newest
 * first. Saved in localStorage with their attachments, so they outlive the app.
 */
export class PromptStash {
	entries = $state.raw<StashedPrompt[]>([]);

	constructor(private key = STASH_KEY) {
		this.entries = parseStash(readPref(key));
		onPrefChange(key, (raw) => (this.entries = parseStash(raw)));
	}

	/** Why it couldn't be stashed, or `null` once it's saved. */
	push(prompt: Omit<StashedPrompt, 'at'>, now = Date.now()): string | null {
		if (this.entries.length >= MAX_STASHED) {
			return `The stash holds ${MAX_STASHED} prompts. Restore one first.`;
		}
		// Unique: it keys the entry in the stash menu.
		const at = Math.max(now, (this.entries[0]?.at ?? 0) + 1);
		const next = [{ ...prompt, at }, ...this.entries];
		// Saved before it counts as stashed: the caller clears the draft only then.
		try {
			localStorage.setItem(this.key, JSON.stringify(next));
		} catch {
			return "Couldn't stash this: it's too big for this device's storage.";
		}
		this.entries = next;
		return null;
	}

	/** Remove and return the entry at `index`. */
	take(index: number): StashedPrompt | undefined {
		const taken = this.entries[index];
		if (!taken) return undefined;
		const next = this.entries.filter((_, i) => i !== index);
		try {
			localStorage.setItem(this.key, JSON.stringify(next));
		} catch {
			// Restored anyway; it may come back on the next launch.
		}
		this.entries = next;
		return taken;
	}
}

let shared: PromptStash | undefined;

/** The device's one stash, shared by every composer. */
export function promptStash(): PromptStash {
	return (shared ??= new PromptStash());
}

/** A stash entry's one-line label: its first line, else what it attaches. */
export function stashLabel(prompt: StashedPrompt): string {
	const line = prompt.text.trim().split('\n')[0];
	if (line) return line;
	const count = prompt.images.length + prompt.files.length;
	return count === 1 ? '1 attachment' : `${count} attachments`;
}
