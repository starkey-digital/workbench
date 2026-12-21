<script lang="ts">
	import ChevronLeftIcon from '@lucide/svelte/icons/chevron-left';
	import type { Snippet } from 'svelte';
	import { iconButton } from './controls.ts';

	/** The bar of a screen that covers Home: Back, what it is, and its actions. */
	let {
		title,
		subtitle,
		onBack,
		actions
	}: { title: string; subtitle?: string; onBack: () => void; actions?: Snippet } = $props();
</script>

<header
	class="flex shrink-0 items-center gap-1 border-b border-wb-hair bg-wb-rail px-1"
	style="padding-top: env(safe-area-inset-top); min-height: calc(3.5rem + env(safe-area-inset-top));"
>
	<button type="button" class={iconButton} aria-label="Back" onclick={onBack}>
		<ChevronLeftIcon class="size-6" />
	</button>
	<div class="flex min-w-0 flex-1 flex-col">
		<h1 class="truncate text-[16px] leading-snug font-semibold">{title}</h1>
		{#if subtitle}
			<span class="truncate font-mono text-[12px] text-wb-ink-mute">{subtitle}</span>
		{/if}
	</div>
	{@render actions?.()}
</header>
