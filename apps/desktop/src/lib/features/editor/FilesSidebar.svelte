<script lang="ts">
	import { FilesPanel } from '@workbench/files-ui';
	import { getEditorStore, getWorkspaceStore } from '$stores/context';
	import { EditorStore } from './editor.svelte';

	/** The active workspace's files: its tree and a search across them, opening in its editor. */
	const editor = getEditorStore();
	const workspaceStore = getWorkspaceStore();
	const ws = $derived(workspaceStore.activeWorkspace);
</script>

{#if ws}
	{#key ws.id}
		<FilesPanel
			api={editor.api}
			target={EditorStore.target(ws)}
			activePath={editor.isShown(ws) ? editor.filesFor(ws).activePath : null}
			onOpen={(path, line) => editor.open(ws, path, line)}
		/>
	{/key}
{:else}
	<p class="p-4 text-[12px] text-wb-ink-soft">Open a workspace to browse its files.</p>
{/if}
