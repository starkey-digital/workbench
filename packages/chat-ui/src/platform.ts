import { getContext, setContext } from 'svelte';
import type { ChatAttachment } from '@workbench/types';
import type { ChatDiagnostic } from './chat-diagnostics';

/** What the chat views need from the app hosting them. */
export interface ChatPlatform {
	/** Open an http(s) or mailto link outside the app. */
	openLink(href: string): void;
	/**
	 * Show a file the chat names (a tool's file, a changed file, a path in a
	 * reply) in the host's editor. `path` is absolute or relative to the chat's
	 * folder; absent, file names are plain text. `link`: it came from a Markdown
	 * link (relative to the document it's in), not a path written as code.
	 */
	openFile?(path: string, line?: number, link?: boolean): void;
	/** Enter sends and Shift+Enter breaks the line (default). Phones set false: no Shift, so Enter breaks and the button sends. */
	enterSends?: boolean;
	/** Native speech input; cancellation returns null. The result stays in the draft. */
	dictate?(): Promise<string | null>;
	/**
	 * Desktop: the webview takes OS file drops before the page sees them, so the
	 * host watches drops over `node` and hands over the files it read.
	 */
	watchDrops?(
		node: HTMLElement,
		on: {
			hover(over: boolean): void;
			drop(attachments: ChatAttachment[], error: string | null): void;
		}
	): () => void;
	/**
	 * A chat's drift from the server or an unreadable frame, shape only (no
	 * text, ids or URLs); hosts forward it to their error reporting. Hosts pass
	 * it to `AgentChat`, since a chat can outlive the view this context is on.
	 */
	report?(diagnostic: ChatDiagnostic): void;
}

const KEY = Symbol('chat-platform');

const browser: ChatPlatform = {
	openLink: (href) => void window.open(href, '_blank', 'noopener')
};

/** Call during the host component's init; chat components below it use it. */
export function setChatPlatform(platform: ChatPlatform): void {
	setContext(KEY, platform);
}

export function getChatPlatform(): ChatPlatform {
	return getContext<ChatPlatform | undefined>(KEY) ?? browser;
}
