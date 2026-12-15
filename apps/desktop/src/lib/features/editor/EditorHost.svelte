<script lang="ts">
	import { setChatPlatform } from '@workbench/chat-ui';
	import { FileEditorPane } from '@workbench/files-ui';
	import { toast } from 'svelte-sonner';
	import { desktopChatPlatform } from '$features/chat/chat-platform';
	import { getEditorStore } from '$stores/context';
	import type { ProjectWorkspace } from '$types/workbench';

	/** The workspace's editor, over its terminals while a file tab is picked. */
	let { workspace, active }: { workspace: ProjectWorkspace; active: boolean } = $props();

	const editor = getEditorStore();

	// A Markdown preview's links: web ones open outside, files in this editor.
	setChatPlatform({
		...desktopChatPlatform,
		openFile: (path, line) => {
			if (!editor.open(workspace, path, line))
				toast.error(`${path} is outside this workspace's folder.`);
		}
	});
	const doc = $derived(
		active && editor.isShown(workspace) ? editor.filesFor(workspace).active : null
	);
</script>

{#if doc}
	<div class="absolute inset-0 z-20">
		<FileEditorPane {doc} />
	</div>
{/if}
