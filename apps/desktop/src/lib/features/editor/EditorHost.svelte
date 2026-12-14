<script lang="ts">
	import { FileEditorPane } from '@workbench/files-ui';
	import { getEditorStore } from '$stores/context';
	import type { ProjectWorkspace } from '$types/workbench';

	/** The workspace's editor, over its terminals while a file tab is picked. */
	let { workspace, active }: { workspace: ProjectWorkspace; active: boolean } = $props();

	const editor = getEditorStore();
	const doc = $derived(
		active && editor.isShown(workspace) ? editor.filesFor(workspace).active : null
	);
</script>

{#if doc}
	<div class="absolute inset-0 z-20">
		<FileEditorPane {doc} />
	</div>
{/if}
