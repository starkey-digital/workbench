<script lang="ts">
	import FolderTreeIcon from '@lucide/svelte/icons/folder-tree';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import SearchIcon from '@lucide/svelte/icons/search';
	import { onMount } from 'svelte';
	import type { FileTarget } from '@workbench/types';
	import type { FilesApi } from './files-api';
	import FileSearch from './FileSearch.svelte';
	import { FileSearchState } from './file-search.svelte';
	import FileTree from './FileTree.svelte';
	import { FileTreeState } from './file-tree.svelte';

	/** A folder's files: its tree, or a search across them. Key it by the folder. */
	let {
		api,
		target,
		activePath = null,
		onOpen
	}: {
		api: FilesApi;
		target: FileTarget;
		activePath?: string | null;
		onOpen: (path: string, line?: number) => void;
	} = $props();

	// svelte-ignore state_referenced_locally
	const tree = new FileTreeState(api, target);
	// svelte-ignore state_referenced_locally
	const search = new FileSearchState(api, target);
	let mode = $state<'tree' | 'search'>('tree');

	onMount(() => {
		void tree.load();
	});
</script>

{#snippet tab(value: 'tree' | 'search', label: string, Icon: typeof SearchIcon)}
	<button
		type="button"
		class={[
			'flex h-6 items-center gap-1 rounded px-2 text-[11px] pointer-coarse:h-11 pointer-coarse:gap-2 pointer-coarse:px-3 pointer-coarse:text-[14px]',
			mode === value ? 'bg-wb-panel2 text-wb-ink' : 'text-wb-ink-mute hover:bg-wb-panel2'
		]}
		aria-pressed={mode === value}
		onclick={() => (mode = value)}
	>
		<Icon class="size-3.5" />
		{label}
	</button>
{/snippet}

<div class="flex h-full min-h-0 flex-col">
	<div
		class="flex h-8 shrink-0 items-center gap-1 border-b border-wb-hair px-2 pointer-coarse:h-13"
	>
		{@render tab('tree', 'Files', FolderTreeIcon)}
		{@render tab('search', 'Search', SearchIcon)}
		<span class="flex-1"></span>
		{#if mode === 'tree'}
			<button
				type="button"
				class="flex size-6 items-center justify-center rounded text-wb-ink-soft hover:bg-wb-panel2 hover:text-wb-ink pointer-coarse:size-11"
				title="Refresh"
				aria-label="Refresh files"
				onclick={() => void tree.refresh()}
			>
				<RefreshCwIcon class="size-3.5" />
			</button>
		{/if}
	</div>
	<div class="min-h-0 flex-1 overflow-y-auto">
		{#if mode === 'tree'}
			<FileTree {tree} {activePath} onOpen={(path) => onOpen(path)} />
		{:else}
			<FileSearch {search} {onOpen} />
		{/if}
	</div>
</div>
