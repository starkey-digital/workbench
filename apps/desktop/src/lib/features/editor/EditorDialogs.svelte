<script lang="ts">
	import { QuickOpen } from '@workbench/files-ui';
	import * as Dialog from '@workbench/ui/dialog';
	import ConfirmDialog from '$components/ConfirmDialog.svelte';
	import { getEditorStore, getWorkspaceStore } from '$stores/context';

	/** Go to file (⌘P), and the ask before closing a file with unsaved edits. */
	const editor = getEditorStore();
	const workspaceStore = getWorkspaceStore();
	const quickOpenWs = $derived(
		workspaceStore.workspaces.find((w) => w.id === editor.quickOpenFor) ?? null
	);
	const closingName = $derived(editor.closing.pendingValue?.path.split('/').pop() ?? '');
	const isMac = /Mac/.test(navigator.userAgent);

	function onkeydown(e: KeyboardEvent) {
		const goToFile = isMac
			? e.metaKey && !e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'p'
			: e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'p';
		const ws = workspaceStore.activeWorkspace;
		if (!goToFile || !ws) return;
		// Capture phase: ahead of xterm, which would send it to the shell.
		e.preventDefault();
		e.stopPropagation();
		editor.quickOpenFor = ws.id;
	}
</script>

<svelte:window onkeydowncapture={onkeydown} />

<Dialog.Root
	open={!!quickOpenWs}
	onOpenChange={(open) => {
		if (!open) editor.quickOpenFor = null;
	}}
>
	<Dialog.Content
		class="top-[15%] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-xl"
		showCloseButton={false}
	>
		<Dialog.Title class="sr-only">Go to file</Dialog.Title>
		{#if quickOpenWs}
			<QuickOpen
				api={editor.api}
				target={editor.filesFor(quickOpenWs).target}
				onOpen={(path, line) => {
					editor.quickOpenFor = null;
					editor.open(quickOpenWs, path, line);
				}}
				onClose={() => (editor.quickOpenFor = null)}
			/>
		{/if}
	</Dialog.Content>
</Dialog.Root>

<ConfirmDialog
	bind:open={editor.closing.open}
	title={`Close ${closingName}?`}
	description="It has edits you haven't saved. Closing drops them."
	confirmLabel="Close without saving"
	destructive
	busy={editor.closing.busy}
	error={editor.closing.error}
	onConfirm={() => editor.discardAndClose()}
/>
