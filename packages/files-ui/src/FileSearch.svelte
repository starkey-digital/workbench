<script lang="ts">
	import CaseSensitiveIcon from '@lucide/svelte/icons/case-sensitive';
	import RegexIcon from '@lucide/svelte/icons/regex';
	import SearchIcon from '@lucide/svelte/icons/search';
	import type { FileSearchState } from './file-search.svelte';

	/** Search across the folder's files; a hit opens its file at the line. */
	let {
		search,
		onOpen
	}: { search: FileSearchState; onOpen: (path: string, line: number) => void } = $props();
</script>

{#snippet toggle(on: boolean, label: string, Icon: typeof SearchIcon, flip: () => void)}
	<button
		type="button"
		class={[
			'flex size-6 shrink-0 items-center justify-center rounded pointer-coarse:size-11',
			on ? 'bg-wb-accent-soft text-wb-accent' : 'text-wb-ink-soft hover:bg-wb-panel2'
		]}
		title={label}
		aria-label={label}
		aria-pressed={on}
		onclick={() => {
			flip();
			void search.run();
		}}
	>
		<Icon class="size-3.5" />
	</button>
{/snippet}

<div class="flex min-h-0 flex-col">
	<div class="flex items-center gap-1 border-b border-wb-hair p-2">
		<label
			class="flex min-w-0 flex-1 items-center gap-1.5 rounded border border-wb-hair bg-wb-bg px-2"
		>
			<SearchIcon class="size-3.5 shrink-0 text-wb-ink-soft" />
			<input
				class="h-7 min-w-0 flex-1 bg-transparent font-mono text-[12px] text-wb-ink outline-none placeholder:text-wb-ink-soft pointer-coarse:h-11 pointer-coarse:text-[16px]"
				placeholder="Search in files"
				aria-label="Search in files"
				spellcheck="false"
				autocomplete="off"
				bind:value={search.query}
				oninput={() => search.schedule()}
				onkeydown={(e) => {
					if (e.key === 'Enter') void search.run();
				}}
			/>
		</label>
		{@render toggle(
			search.caseSensitive,
			'Match case',
			CaseSensitiveIcon,
			() => (search.caseSensitive = !search.caseSensitive)
		)}
		{@render toggle(
			search.regex,
			'Regular expression',
			RegexIcon,
			() => (search.regex = !search.regex)
		)}
	</div>

	{#if search.error}
		<p class="px-3 py-2 text-[11px] text-wb-err">{search.error}</p>
	{:else if search.searching && !search.result}
		<p class="px-3 py-2 text-[11px] text-wb-ink-soft">Searching…</p>
	{:else if search.result && search.result.hits.length === 0}
		<p class="px-3 py-2 text-[11px] text-wb-ink-soft">No results.</p>
	{/if}

	<div class="flex flex-col py-1">
		{#each search.groups as group (group.path)}
			<div class="truncate px-2 pt-1.5 pb-0.5 font-mono text-[11px] text-wb-ink" title={group.path}>
				{group.path}
				<span class="text-wb-ink-soft">({group.hits.length})</span>
			</div>
			{#each group.hits as hit (`${hit.line}:${hit.column}`)}
				<button
					type="button"
					class="flex w-full min-w-0 items-baseline gap-2 py-0.5 pr-2 pl-4 text-left font-mono text-[11px] text-wb-ink-mute hover:bg-wb-panel2 hover:text-wb-ink pointer-coarse:py-3 pointer-coarse:text-[13px]"
					onclick={() => onOpen(hit.path, hit.line)}
				>
					<span class="w-8 shrink-0 text-right text-wb-ink-soft tabular-nums">{hit.line}</span>
					<span class="min-w-0 truncate">{hit.text.trim()}</span>
				</button>
			{/each}
		{/each}
		{#if search.result?.truncated}
			<p class="px-3 py-2 text-[11px] text-wb-ink-soft">
				Showing the first {search.result.hits.length} matches.
			</p>
		{/if}
	</div>
</div>
