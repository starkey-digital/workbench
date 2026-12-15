<script lang="ts">
	import FileCodeIcon from '@lucide/svelte/icons/file-code';
	import XIcon from '@lucide/svelte/icons/x';
	import { getEditorStore } from '$stores/context';
	import type { ProjectWorkspace } from '$types/workbench';

	/** A workspace's open files, as tabs after its terminal tabs. */
	let { workspace }: { workspace: ProjectWorkspace } = $props();

	const editor = getEditorStore();
	const files = $derived(editor.filesFor(workspace));
	const shown = $derived(editor.isShown(workspace));
</script>

{#each files.docs as doc (doc.path)}
	{@const isActive = shown && doc.path === files.activePath}
	{@const name = doc.path.slice(doc.path.lastIndexOf('/') + 1)}
	<div
		class={[
			'group relative inline-flex shrink-0 items-stretch border-r border-wb-hair transition-colors',
			isActive ? 'bg-wb-bg' : 'bg-transparent hover:bg-wb-panel2/60'
		]}
	>
		{#if isActive}
			<span class="absolute inset-x-0 top-0 h-0.5 bg-wb-accent"></span>
		{/if}
		<button
			class={[
				'flex items-center gap-1.5 px-2.5 font-mono text-[12px] whitespace-nowrap',
				isActive ? 'text-wb-ink' : 'text-wb-ink-mute'
			]}
			type="button"
			role="tab"
			aria-selected={isActive}
			title={doc.path}
			onclick={() => editor.activate(workspace, doc.path)}
		>
			<FileCodeIcon class="size-3.5 text-wb-accent" />
			<span class="sr-only">File:</span>
			<span class="max-w-36 truncate">{name}</span>
			{#if doc.dirty}
				<span class="size-1.5 shrink-0 rounded-full bg-wb-accent" title="Unsaved changes"></span>
				<span class="sr-only">(unsaved)</span>
			{/if}
		</button>
		<button
			class="mr-0.5 flex size-4 shrink-0 items-center justify-center self-center rounded text-wb-ink-soft opacity-0 transition-opacity group-hover:opacity-100 hover:bg-wb-panel2 hover:text-wb-ink"
			type="button"
			aria-label={`Close ${name}`}
			onclick={() => editor.close(workspace, doc.path)}
		>
			<XIcon class="size-3" />
		</button>
	</div>
{/each}
