<script lang="ts">
	import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
	import FileIcon from '@lucide/svelte/icons/file';
	import FolderIcon from '@lucide/svelte/icons/folder';
	import FolderOpenIcon from '@lucide/svelte/icons/folder-open';
	import type { FileTreeState } from './file-tree.svelte';

	/** A project's files as a tree, each folder read when it opens. */
	let {
		tree,
		activePath = null,
		onOpen
	}: { tree: FileTreeState; activePath?: string | null; onOpen: (path: string) => void } = $props();
</script>

{#snippet rows(dir: string, depth: number)}
	{#each tree.children[dir] ?? [] as entry (entry.path)}
		{@const open = entry.dir && tree.expanded.has(entry.path)}
		<button
			type="button"
			class={[
				'flex h-6 w-full min-w-0 items-center gap-1 pr-2 text-left font-mono text-[12px] hover:bg-wb-panel2 pointer-coarse:h-11 pointer-coarse:gap-2 pointer-coarse:text-[14px]',
				entry.path === activePath ? 'bg-wb-accent-soft text-wb-ink' : 'text-wb-ink-mute',
				entry.ignored && 'opacity-55'
			]}
			style:padding-left="{6 + depth * 12}px"
			title={entry.path}
			aria-expanded={entry.dir ? open : undefined}
			onclick={() => (entry.dir ? void tree.toggle(entry.path) : onOpen(entry.path))}
		>
			{#if entry.dir}
				<ChevronRightIcon class={['size-3 shrink-0 transition-transform', open && 'rotate-90']} />
				{#if open}
					<FolderOpenIcon class="size-3.5 shrink-0 text-wb-accent" />
				{:else}
					<FolderIcon class="size-3.5 shrink-0 text-wb-accent" />
				{/if}
			{:else}
				<span class="size-3 shrink-0"></span>
				<FileIcon class="size-3.5 shrink-0 text-wb-ink-soft" />
			{/if}
			<span class="min-w-0 truncate">{entry.name}</span>
		</button>
		{#if open}
			{@render rows(entry.path, depth + 1)}
		{/if}
	{/each}
{/snippet}

<nav aria-label="Files" class="flex flex-col py-1">
	{#if tree.error}
		<p class="px-3 py-2 text-[11px] text-wb-err">{tree.error}</p>
	{/if}
	{@render rows('', 0)}
</nav>
