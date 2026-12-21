<script lang="ts">
	import { setChatPlatform } from '@workbench/chat-ui';
	import { FileEditorPane, FilesPanel } from '@workbench/files-ui';
	import { openExternal } from './open-external.ts';
	import { useBack } from './back-navigation';
	import type { MobileClient } from './client.svelte.ts';
	import type { MobileFiles } from './mobile-files.svelte.ts';
	import ScreenHeader from './ScreenHeader.svelte';

	/** A folder's files on the host, and one of them in the editor. */
	let { client, screen }: { client: MobileClient; screen: MobileFiles } = $props();

	const doc = $derived(screen.view === 'file' ? screen.files.active : null);

	// A Markdown preview's links: web ones open outside, files on this screen.
	setChatPlatform({
		openLink: openExternal,
		openFile: (path, line) => void screen.open(path, line)
	});

	function back() {
		if (!screen.back()) client.closeFiles();
	}
	// Above a pane screen's own Back: this screen covers it.
	useBack(back, 10);
</script>

<div class="flex h-full flex-col bg-wb-bg text-wb-ink">
	<ScreenHeader title={screen.title} subtitle={doc ? doc.path : 'Files'} onBack={back} />

	{#if screen.confirmingClose}
		<div
			class="flex shrink-0 flex-wrap items-center gap-2 border-b border-wb-hair bg-wb-warn/10 px-3 py-2 text-[13px]"
			role="alert"
		>
			<span class="min-w-0 flex-1">Unsaved edits will be lost.</span>
			<button
				type="button"
				class="rounded-lg px-3 py-1.5 text-wb-ink-mute active:bg-wb-panel2"
				onclick={() => (screen.confirmingClose = false)}
			>
				Keep editing
			</button>
			<button
				type="button"
				class="rounded-lg border border-wb-err/50 px-3 py-1.5 text-wb-err active:bg-wb-err/10"
				onclick={client.closeFiles}
			>
				Discard
			</button>
		</div>
	{/if}

	<main class="min-h-0 flex-1" style="padding-bottom: env(safe-area-inset-bottom);">
		{#if doc}
			<FileEditorPane {doc} />
		{:else}
			<FilesPanel
				api={screen.api}
				target={screen.target}
				activePath={screen.files.activePath}
				onOpen={(path, line) => screen.open(path, line)}
			/>
		{/if}
	</main>
</div>
