<script lang="ts">
	import FileIcon from '@lucide/svelte/icons/file';
	import { onMount } from 'svelte';
	import type { FileTarget } from '@workbench/types';
	import type { FilesApi } from './files-api';
	import { fuzzyFilter } from './file-tree.svelte';
	import { splitLine } from './open-files.svelte';

	/**
	 * Find a file by name: type part of its path (`name:12` goes to line 12).
	 * The host puts it in a dialog or sheet and closes it on `onOpen`/`onClose`.
	 */
	let {
		api,
		target,
		onOpen,
		onClose
	}: {
		api: FilesApi;
		target: FileTarget;
		onOpen: (path: string, line?: number) => void;
		onClose: () => void;
	} = $props();

	let files = $state.raw<string[]>([]);
	let error = $state<string | null>(null);
	let input = $state('');
	let parsed = $derived(splitLine(input.trim()));
	let matches = $derived(fuzzyFilter(files, parsed.path));
	// Writable derived: back to the first match whenever the matches change.
	let selected = $derived.by(() => {
		void matches;
		return 0;
	});

	onMount(() => {
		api
			.all(target)
			.then((all) => (files = all))
			.catch((e: unknown) => (error = e instanceof Error ? e.message : String(e)));
	});

	function pick(path: string | undefined) {
		if (path) onOpen(path, parsed.line);
	}

	function onkeydown(e: KeyboardEvent) {
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			const step = e.key === 'ArrowDown' ? 1 : -1;
			selected = (selected + step + matches.length) % Math.max(matches.length, 1);
		} else if (e.key === 'Enter') {
			e.preventDefault();
			pick(matches[selected]);
		} else if (e.key === 'Escape') {
			e.preventDefault();
			onClose();
		}
	}

	function focus(node: HTMLInputElement) {
		node.focus();
	}

	function scrollIntoView(node: HTMLElement, on: boolean) {
		if (on) node.scrollIntoView({ block: 'nearest' });
	}
</script>

<div class="flex max-h-[60vh] min-h-0 flex-col">
	<input
		class="h-10 shrink-0 border-b border-wb-hair bg-transparent px-3 font-mono text-[13px] text-wb-ink outline-none placeholder:text-wb-ink-soft"
		placeholder="Go to file (name, or name:line)"
		aria-label="Go to file"
		spellcheck="false"
		autocomplete="off"
		bind:value={input}
		{onkeydown}
		{@attach focus}
	/>
	<div class="min-h-0 flex-1 overflow-y-auto py-1" role="listbox" aria-label="Files">
		{#if error}
			<p class="px-3 py-2 text-[11px] text-wb-err">{error}</p>
		{:else if files.length > 0 && matches.length === 0}
			<p class="px-3 py-2 text-[11px] text-wb-ink-soft">No matching files.</p>
		{/if}
		{#each matches as path, i (path)}
			{@const slash = path.lastIndexOf('/')}
			<button
				type="button"
				role="option"
				aria-selected={i === selected}
				class={[
					'flex w-full min-w-0 items-center gap-2 px-3 py-1 text-left font-mono text-[12px]',
					i === selected ? 'bg-wb-accent-soft text-wb-ink' : 'text-wb-ink-mute hover:bg-wb-panel2'
				]}
				onclick={() => pick(path)}
				onmousemove={() => (selected = i)}
				{@attach (node) => scrollIntoView(node, i === selected)}
			>
				<FileIcon class="size-3.5 shrink-0 text-wb-ink-soft" />
				<span class="shrink-0">{path.slice(slash + 1)}</span>
				<span class="min-w-0 truncate text-[11px] text-wb-ink-soft">{path.slice(0, slash)}</span>
			</button>
		{/each}
	</div>
</div>
