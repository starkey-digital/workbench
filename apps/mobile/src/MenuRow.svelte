<script lang="ts">
	import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
	import type { Component, Snippet } from 'svelte';

	/** One line of a `MenuGroup`: a button when it has `onclick`, else plain text. */
	let {
		icon: Icon,
		label,
		detail,
		mono = false,
		more = false,
		danger = false,
		pressed,
		disabled = false,
		onclick,
		trailing
	}: {
		icon?: Component<{ class?: string }>;
		label: string;
		detail?: string;
		/** The label is a branch or a path. */
		mono?: boolean;
		/** Opens something: shows a chevron. */
		more?: boolean;
		danger?: boolean;
		/** For a row that is one of several to pick from. */
		pressed?: boolean;
		disabled?: boolean;
		onclick?: () => void;
		trailing?: Snippet;
	} = $props();

	const row = $derived([
		'flex min-h-13 w-full items-center gap-3 px-4 py-2 text-left disabled:opacity-50',
		danger && 'text-wb-err',
		pressed && 'bg-wb-accent/[0.07]'
	]);
</script>

{#snippet content()}
	{#if Icon}<Icon class="size-5 shrink-0 {danger ? '' : 'text-wb-ink-mute'}" />{/if}
	<span class="flex min-w-0 flex-1 flex-col gap-0.5">
		<span class={['truncate', mono ? 'font-mono text-[14px]' : 'text-[15px]']}>{label}</span>
		{#if detail}<span class="text-[13px] break-words text-wb-ink-mute">{detail}</span>{/if}
	</span>
	{@render trailing?.()}
	{#if more}<ChevronRightIcon class="size-4.5 shrink-0 text-wb-ink-soft" />{/if}
{/snippet}

{#if onclick}
	<button
		type="button"
		class={[row, 'active:bg-wb-panel2']}
		aria-pressed={pressed}
		{disabled}
		{onclick}
	>
		{@render content()}
	</button>
{:else}
	<div class={row}>{@render content()}</div>
{/if}
