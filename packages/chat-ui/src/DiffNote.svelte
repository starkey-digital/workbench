<script lang="ts">
	import CheckIcon from '@lucide/svelte/icons/check';
	import type { DiffComment } from './diff-comments.svelte';

	let {
		comment,
		where = false,
		onAdd,
		onResolve
	}: {
		comment: DiffComment;
		/** Say which file and lines it's on (when it isn't under them). */
		where?: boolean;
		/** Add an added note to the message again (the draft lost it). */
		onAdd?: () => void;
		onResolve: () => void;
	} = $props();

	/** Esc on a note's controls does nothing, rather than reach the chat and stop the agent's turn. */
	function spare(e: KeyboardEvent) {
		if (e.key === 'Escape') e.stopPropagation();
	}
</script>

<div
	class="sticky left-0 flex items-start gap-2 border-y border-wb-hair bg-wb-panel2 px-2.5 py-1.5 font-sans text-xs"
>
	<p class="min-w-0 flex-1 whitespace-pre-wrap text-wb-ink">
		{#if where}<span class="font-mono text-[11px] text-wb-ink-mute"
				>{comment.path}, {comment.label}:
			</span>{/if}{comment.body}
	</p>
	{#if comment.sent && onAdd}
		<button
			type="button"
			class="shrink-0 rounded px-1 text-[11px] text-wb-ink-mute hover:bg-wb-panel hover:text-wb-ink focus-visible:ring-1 focus-visible:ring-wb-accent focus-visible:outline-none"
			title="It's in your message already; add it again if that lost it"
			onkeydown={spare}
			onclick={onAdd}>Added · add again</button
		>
	{:else if comment.sent}
		<span class="shrink-0 text-[11px] text-wb-ink-mute" title="Added to your message">Added</span>
	{/if}
	<button
		type="button"
		class="shrink-0 rounded p-0.5 text-wb-ink-mute hover:bg-wb-panel hover:text-wb-ink focus-visible:ring-1 focus-visible:ring-wb-accent focus-visible:outline-none"
		aria-label="Resolve note on {comment.path}, {comment.label}"
		title="Resolve"
		onkeydown={spare}
		onclick={onResolve}
	>
		<CheckIcon class="size-3.5" />
	</button>
</div>
