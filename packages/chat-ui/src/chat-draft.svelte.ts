import type { ChatFile, ChatImage } from '@workbench/types';

/** What the composer holds before it's sent; outlives the view that edits it. */
export class ChatDraft {
	text = $state('');
	images = $state<ChatImage[]>([]);
	files = $state<ChatFile[]>([]);
	/** The text as diff notes last left it (`joinNotes`), so more join them under one heading. */
	notesJoined: string | null = null;
	constructor(text = '') {
		this.text = text;
	}
}
