<script lang="ts" module>
	import type { Token, Tokens } from 'marked';

	/** Links that may leave the app; anything else renders as plain text. */
	export function safeHref(href: string): string | null {
		return /^(https?:|mailto:)/i.test(href.trim()) ? href.trim() : null;
	}
</script>

<script lang="ts">
	import { marked } from 'marked';
	import CheckIcon from '@lucide/svelte/icons/check';
	import CopyIcon from '@lucide/svelte/icons/copy';
	import SquareTerminalIcon from '@lucide/svelte/icons/square-terminal';
	import { cn } from '@workbench/ui';
	import { bangCommand } from './chat-format';
	import { fileRef, type FileRef } from './file-refs';
	import { getChatPlatform } from './platform';
	import { getRunCommand } from './run-command';

	/**
	 * Claude's Markdown, rendered from `marked`'s tokens as Svelte elements —
	 * never `{@html}`: replies can quote untrusted repo content and this webview
	 * can call into the app. Raw HTML in the text is shown as text.
	 */
	let {
		text,
		runnable = false
	}: {
		text: string;
		/** Claude's own reply: a `! <command>` in it gets Run. Tool output and subagents' text never do. */
		runnable?: boolean;
	} = $props();

	const tokens = $derived(marked.lexer(text, { gfm: true }));

	let copied = $state<string | null>(null);

	async function copy(code: string) {
		try {
			await navigator.clipboard.writeText(code);
			copied = code;
			setTimeout(() => (copied = copied === code ? null : copied), 1500);
		} catch {
			// Clipboard refused: leave the code selectable.
		}
	}

	const platform = getChatPlatform();
	const runCommand = getRunCommand();
	const run = $derived(runnable ? runCommand : undefined);

	function openFileRef(event: MouseEvent, ref: FileRef, link = false) {
		event.preventDefault();
		event.stopPropagation();
		platform.openFile?.(ref.path, ref.line, link);
	}

	function openLink(event: MouseEvent, href: string) {
		event.preventDefault();
		// tauri-plugin-opener (mobile) opens `target="_blank"` clicks from a body listener that ignores preventDefault.
		event.stopPropagation();
		platform.openLink(href);
	}

	// Sized in em from the chat's text size (14px by default: 18px, 16px, 14px).
	const HEADING = [
		'',
		'text-[1.286em]/[1.556] font-semibold',
		'text-[1.143em]/[1.5] font-semibold',
		'font-semibold',
		'font-medium',
		'font-medium',
		'font-medium'
	];
</script>

<!-- Claude's "type `! <command>`": Run opens it in a new terminal instead. -->
{#snippet runButton(command: string)}
	<button
		type="button"
		class="ml-1 inline-flex items-center gap-1 rounded px-1 align-baseline text-[11px] text-wb-accent hover:underline focus-visible:ring-1 focus-visible:ring-wb-accent focus-visible:outline-none"
		title={`Run ${command} in a new terminal`}
		aria-label={`Run ${command} in a new terminal`}
		onclick={() => run?.(command)}
	>
		<SquareTerminalIcon class="size-3" /> Run
	</button>
{/snippet}

<!-- `inLink`: inside a link, whose target wins: no file or Run buttons of its own. -->
{#snippet inline(list: Token[] | undefined, inLink = false)}
	{#each list ?? [] as token, i (i)}
		{#if token.type === 'strong'}
			<strong class="font-semibold text-wb-ink"
				>{@render inline((token as Tokens.Strong).tokens, inLink)}</strong
			>
		{:else if token.type === 'em'}
			<em>{@render inline((token as Tokens.Em).tokens, inLink)}</em>
		{:else if token.type === 'del'}
			<del class="text-wb-ink-mute">{@render inline((token as Tokens.Del).tokens, inLink)}</del>
		{:else if token.type === 'codespan'}
			{@const code = (token as Tokens.Codespan).text}
			{@const command = !inLink && run && bangCommand(code)}
			{@const ref = platform.openFile && !inLink && !command ? fileRef(code) : null}
			{#if ref}
				<button
					type="button"
					class="rounded bg-wb-panel2 px-1 py-px text-left font-mono text-[0.86em] break-words text-wb-ink underline decoration-wb-ink-soft/50 decoration-dotted underline-offset-2 hover:text-wb-accent hover:decoration-wb-accent"
					title="Open in editor"
					onclick={(e) => openFileRef(e, ref)}>{code}</button
				>
			{:else}
				<code
					class="rounded bg-wb-panel2 px-1 py-px font-mono text-[0.86em] break-words text-wb-ink"
					>{code}</code
				>{#if command}{@render runButton(command)}{/if}
			{/if}
		{:else if token.type === 'link'}
			{@const link = token as Tokens.Link}
			{@const href = safeHref(link.href)}
			{@const ref = !href && platform.openFile ? fileRef(link.href) : null}
			{#if ref}
				<button
					type="button"
					class="text-wb-accent underline decoration-wb-accent/40 underline-offset-2 hover:decoration-wb-accent"
					title="Open in editor"
					onclick={(e) => openFileRef(e, ref, true)}>{@render inline(link.tokens, true)}</button
				>
			{:else if href}
				<a
					{href}
					target="_blank"
					rel="noopener noreferrer"
					title={link.title ?? href}
					class="text-wb-accent underline decoration-wb-accent/40 underline-offset-2 hover:decoration-wb-accent"
					onclick={(e) => openLink(e, href)}>{@render inline(link.tokens, true)}</a
				>
			{:else}
				{@render inline(link.tokens, inLink)}
			{/if}
		{:else if token.type === 'image'}
			{@const image = token as Tokens.Image}
			{@const href = safeHref(image.href)}
			<!-- Never load remote images: a reply could use one as a tracking beacon. -->
			{#if href}
				<a
					{href}
					target="_blank"
					rel="noopener noreferrer"
					class="text-wb-accent underline underline-offset-2"
					onclick={(e) => openLink(e, href)}>{image.text || 'image'}</a
				>
			{:else}
				{image.text}
			{/if}
		{:else if token.type === 'br'}
			<br />
		{:else if token.type === 'text' && 'tokens' in token && token.tokens}
			{@render inline(token.tokens, inLink)}
		{:else if 'text' in token}
			{token.text}
		{/if}
	{/each}
{/snippet}

{#snippet blocks(list: Token[])}
	{#each list as token, i (i)}
		{#if token.type === 'heading'}
			{@const heading = token as Tokens.Heading}
			<p
				class={cn('mt-1 text-wb-ink', HEADING[heading.depth])}
				role="heading"
				aria-level={heading.depth}
			>
				{@render inline(heading.tokens)}
			</p>
		{:else if token.type === 'paragraph'}
			<p>{@render inline((token as Tokens.Paragraph).tokens)}</p>
		{:else if token.type === 'text'}
			<p>{@render inline((token as Tokens.Text).tokens ?? [token])}</p>
		{:else if token.type === 'code'}
			{@const code = token as Tokens.Code}
			{@const command = run && bangCommand(code.text)}
			<div class="group/code relative overflow-hidden rounded-md border border-wb-hair bg-wb-panel">
				<div class="flex items-center gap-2 border-b border-wb-hair px-3 py-1">
					<span class="mr-auto font-mono text-[10px] text-wb-ink-soft">{code.lang || 'text'}</span>
					{#if command}{@render runButton(command)}{/if}
					<button
						type="button"
						class="flex items-center gap-1 rounded px-1 text-[11px] text-wb-ink-soft hover:text-wb-ink focus-visible:ring-1 focus-visible:ring-wb-accent focus-visible:outline-none"
						aria-label="Copy code"
						onclick={() => copy(code.text)}
					>
						{#if copied === code.text}
							<CheckIcon class="size-3 text-wb-ok" /> Copied
						{:else}
							<CopyIcon class="size-3" /> Copy
						{/if}
					</button>
				</div>
				<pre
					class="scrollbar-thin overflow-x-auto px-3 py-2 font-mono text-[0.857em] leading-relaxed text-wb-ink">{code.text}</pre>
			</div>
		{:else if token.type === 'blockquote'}
			<blockquote class="flex flex-col gap-2 border-l-2 border-wb-hair pl-3 text-wb-ink-mute">
				{@render blocks((token as Tokens.Blockquote).tokens)}
			</blockquote>
		{:else if token.type === 'list'}
			{@const list = token as Tokens.List}
			<svelte:element
				this={list.ordered ? 'ol' : 'ul'}
				start={list.ordered && list.start !== '' ? Number(list.start) : undefined}
				class={cn(
					'flex flex-col gap-1 pl-5',
					list.ordered ? 'list-decimal' : 'list-disc',
					list.items.some((item) => item.task) && 'list-none pl-1'
				)}
			>
				{#each list.items as item, j (j)}
					<li class="pl-0.5 marker:text-wb-ink-soft">
						<div class={cn('flex gap-2', !item.task && 'contents')}>
							{#if item.task}
								<span
									class={cn(
										'mt-1 flex size-3 shrink-0 items-center justify-center rounded-[3px] border',
										item.checked ? 'border-wb-ok bg-wb-ok text-wb-accent-ink' : 'border-wb-ink-soft'
									)}
									aria-label={item.checked ? 'Done' : 'Not done'}
								>
									{#if item.checked}<CheckIcon class="size-2.5" />{/if}
								</span>
							{/if}
							<div class="flex min-w-0 flex-col gap-1">{@render blocks(item.tokens)}</div>
						</div>
					</li>
				{/each}
			</svelte:element>
		{:else if token.type === 'table'}
			{@const table = token as Tokens.Table}
			<div class="scrollbar-thin overflow-x-auto rounded-md border border-wb-hair">
				<table class="w-full border-collapse text-[0.857em]/[1.333]">
					<thead class="bg-wb-panel">
						<tr>
							{#each table.header as cell, c (c)}
								<th
									class="border-b border-wb-hair px-3 py-1.5 font-medium text-wb-ink"
									style:text-align={cell.align ?? 'left'}
								>
									{@render inline(cell.tokens)}
								</th>
							{/each}
						</tr>
					</thead>
					<tbody>
						{#each table.rows as row, r (r)}
							<tr class="border-b border-wb-hair last:border-0">
								{#each row as cell, c (c)}
									<td class="px-3 py-1.5 align-top" style:text-align={cell.align ?? 'left'}>
										{@render inline(cell.tokens)}
									</td>
								{/each}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{:else if token.type === 'hr'}
			<hr class="border-wb-hair" />
		{:else if token.type === 'html'}
			<pre class="font-mono text-[0.857em]/[1.333] whitespace-pre-wrap text-wb-ink-mute">{(
					token as Tokens.HTML
				).text}</pre>
		{/if}
	{/each}
{/snippet}

<div class="markdown flex min-w-0 flex-col gap-2.5 leading-relaxed">
	{@render blocks(tokens)}
</div>
