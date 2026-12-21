<script lang="ts">
	import type { Snippet } from 'svelte';

	/** Rows that belong together, in one bordered block; `note` explains them underneath. */
	let { title, note, children }: { title?: string; note?: string; children: Snippet } = $props();
</script>

<section class="flex shrink-0 flex-col gap-2" aria-label={title}>
	{#if title}<h2 class="truncate px-1 text-[13px] font-semibold text-wb-ink-mute">{title}</h2>{/if}
	<div
		class="divide-y divide-wb-hair-soft overflow-hidden rounded-2xl border border-wb-hair-soft bg-wb-panel"
	>
		{@render children()}
	</div>
	{#if note}<p class="px-1 text-[13px] text-wb-ink-mute">{note}</p>{/if}
</section>
