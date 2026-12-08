<script lang="ts">
	import PuzzleIcon from '@lucide/svelte/icons/puzzle';
	import type { ModInfo } from '@workbench/types';
	import { cn } from '@workbench/ui';
	import ModTree from './ModTree.svelte';

	let {
		mods,
		onShowTerminal
	}: {
		mods: ModInfo[];
		/** Switches the pane to its terminal, where a mod's views work. */
		onShowTerminal?: () => void;
	} = $props();

	let openPlugin = $state<string | null>(null);
	/** Gone with its mod, or nothing left to show. */
	const open = $derived(mods.find((m) => m.plugin === openPlugin && hasView(m)));

	function hasView(mod: ModInfo) {
		return Boolean(mod.band) || (mod.panes?.length ?? 0) > 0;
	}
</script>

<div class="flex flex-col gap-1.5">
	<ul class="scrollbar-thin flex gap-1.5 overflow-x-auto" aria-label="Plugins">
		{#each mods as mod (mod.plugin)}
			{@const viewable = hasView(mod)}
			<li class="shrink-0">
				<button
					type="button"
					class={cn(
						'flex max-w-72 items-center gap-1.5 rounded-full border border-wb-hair px-2 py-0.5 text-xs text-wb-ink-mute focus-visible:ring-1 focus-visible:ring-wb-accent focus-visible:outline-none',
						viewable ? 'hover:bg-wb-panel2 hover:text-wb-ink' : 'cursor-default',
						open?.plugin === mod.plugin && 'bg-wb-panel2 text-wb-ink'
					)}
					disabled={!viewable}
					aria-expanded={viewable ? open?.plugin === mod.plugin : undefined}
					title={mod.status ? `${mod.plugin} · ${mod.status}` : mod.plugin}
					onclick={() => (openPlugin = open?.plugin === mod.plugin ? null : mod.plugin)}
				>
					<PuzzleIcon class="size-3 shrink-0" aria-hidden="true" />
					<span class="shrink-0 font-medium">{mod.plugin}</span>
					{#if mod.status}
						<span class="min-w-0 truncate">{mod.status}</span>
					{/if}
				</button>
			</li>
		{/each}
	</ul>
	{#if open}
		<section
			class="scrollbar-thin flex max-h-64 flex-col gap-3 overflow-y-auto rounded-md border border-wb-hair bg-wb-panel p-3"
			aria-label={`${open.plugin}, view-only`}
		>
			{#if open.band}
				<ModTree tree={open.band} />
			{/if}
			{#each open.panes ?? [] as pane (pane.id)}
				<div class="flex flex-col gap-1">
					<h3 class="text-xs font-medium text-wb-ink-mute">{pane.title ?? pane.id}</h3>
					<ModTree tree={pane.tree} />
				</div>
			{/each}
			<p class="text-[11px] text-wb-ink-soft">
				View-only.
				{#if onShowTerminal}
					<button
						type="button"
						class="rounded px-1 font-medium text-wb-accent hover:bg-wb-panel2 focus-visible:ring-1 focus-visible:ring-wb-accent focus-visible:outline-none"
						onclick={onShowTerminal}
					>
						Open the Terminal
					</button>
					to use it.
				{:else}
					Open the Terminal to use it.
				{/if}
			</p>
		</section>
	{/if}
</div>
