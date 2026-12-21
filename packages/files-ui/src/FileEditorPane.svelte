<script lang="ts" module>
	const isMarkdown = (path: string) => /\.(md|markdown|mdx)$/i.test(path);
</script>

<script lang="ts">
	import CircleAlertIcon from '@lucide/svelte/icons/circle-alert';
	import LoaderIcon from '@lucide/svelte/icons/loader';
	import SaveIcon from '@lucide/svelte/icons/save';
	import { ChatMarkdown, getChatPlatform, setChatPlatform } from '@workbench/chat-ui';
	import { cn } from '@workbench/ui';
	import { onMount } from 'svelte';
	import CodeEditor from './CodeEditor.svelte';
	import { linkedPath, type FileDoc } from './open-files.svelte';

	/** How often a shown file is re-read: agents edit it underneath. */
	const FOLLOW_MS = 4000;

	/**
	 * A file in the editor: its path, save state, and a banner when the file
	 * changed on disk under unsaved edits (Reload drops them, Overwrite keeps them).
	 */
	let { doc }: { doc: FileDoc } = $props();

	const markdown = $derived(isMarkdown(doc.path));
	/**
	 * Markdown opens rendered; Edit lasts until another file shows. Asked for at
	 * a line (a search hit, a `#L12` link), it switches to Edit, where the line is.
	 */
	let preview = $derived(isMarkdown(doc.path) && !doc.jumpPending);

	// The host opens files in its editor. A Markdown link is relative to the file it's in; a path in code, to the folder.
	const host = getChatPlatform();
	setChatPlatform({
		...host,
		openFile:
			host.openFile &&
			((path, line, link) => {
				const target = link ? linkedPath(doc.path, path) : path;
				if (target) host.openFile?.(target, line);
			})
	});

	function save() {
		void doc.save();
	}

	onMount(() => {
		const follow = () => {
			if (document.visibilityState === 'visible') void doc.refresh();
		};
		const timer = setInterval(follow, FOLLOW_MS);
		window.addEventListener('focus', follow);
		return () => {
			clearInterval(timer);
			window.removeEventListener('focus', follow);
		};
	});
</script>

{#snippet viewButton(label: string, value: boolean)}
	<button
		type="button"
		class={cn(
			'h-5 rounded px-2 text-[11px] transition-colors pointer-coarse:h-11 pointer-coarse:px-3 pointer-coarse:text-[14px]',
			preview === value ? 'bg-wb-panel2 text-wb-ink' : 'text-wb-ink-mute hover:text-wb-ink'
		)}
		aria-pressed={preview === value}
		onclick={() => (preview = value)}
	>
		{label}
	</button>
{/snippet}

<div class="flex h-full min-h-0 flex-col bg-wb-bg">
	<div
		class="flex h-8 shrink-0 items-center gap-2 border-b border-wb-hair bg-wb-panel px-3 pointer-coarse:h-13"
	>
		<span class="min-w-0 flex-1 truncate font-mono text-[12px] text-wb-ink-mute" title={doc.path}>
			{doc.path}
		</span>
		{#if markdown}
			<div class="flex rounded-md border border-wb-hair p-0.5" role="group" aria-label="View">
				{@render viewButton('Edit', false)}
				{@render viewButton('Preview', true)}
			</div>
		{/if}
		{#if doc.saving}
			<LoaderIcon class="size-3.5 animate-spin text-wb-ink-soft" />
		{:else if doc.dirty}
			<span class="size-2 rounded-full bg-wb-accent" title="Unsaved changes"></span>
		{/if}
		<button
			type="button"
			class="flex h-6 items-center gap-1 rounded px-2 text-[11px] text-wb-ink-mute hover:bg-wb-panel2 hover:text-wb-ink disabled:opacity-40 pointer-coarse:h-11 pointer-coarse:px-3 pointer-coarse:text-[14px]"
			disabled={!doc.dirty || doc.saving}
			title="Save (⌘S)"
			onclick={save}
		>
			<SaveIcon class="size-3.5" /> Save
		</button>
	</div>

	{#if doc.conflict}
		<div
			class="flex shrink-0 flex-wrap items-center gap-2 border-b border-wb-hair bg-wb-warn/10 px-3 py-1.5 text-[12px] text-wb-ink"
			role="alert"
		>
			<CircleAlertIcon class="size-3.5 shrink-0 text-wb-warn" />
			<span class="min-w-0 flex-1">This file changed on disk since you opened it.</span>
			<button
				type="button"
				class="rounded px-2 py-0.5 hover:bg-wb-panel2"
				onclick={() => void doc.load()}
			>
				Reload (drop my edits)
			</button>
			<button
				type="button"
				class="rounded bg-wb-accent px-2 py-0.5 text-wb-accent-ink"
				onclick={() => void doc.overwrite()}
			>
				Overwrite
			</button>
		</div>
	{/if}
	{#if doc.error}
		<p class="shrink-0 border-b border-wb-hair px-3 py-1.5 text-[12px] text-wb-err" role="alert">
			{doc.error}
		</p>
	{/if}

	<div class="min-h-0 flex-1">
		{#if doc.state === 'ready' && markdown && preview}
			<div class="scrollbar-thin h-full overflow-y-auto">
				<article class="mx-auto max-w-3xl px-6 py-5 text-[14px] text-wb-ink">
					<ChatMarkdown text={doc.text} />
				</article>
			</div>
		{:else if doc.state === 'ready'}
			<CodeEditor {doc} onSave={save} />
		{:else if doc.state === 'binary' || doc.state === 'tooLarge'}
			<p class="m-auto p-6 text-center text-[12px] text-wb-ink-soft">
				{doc.state === 'binary' ? 'This is a binary file.' : 'This file is too large to edit here.'}
			</p>
		{:else if doc.state === 'error'}
			<p class="p-6 text-center text-[12px] text-wb-ink-soft">Couldn't open this file.</p>
		{:else}
			<p class="p-6 text-center text-[12px] text-wb-ink-soft">Opening…</p>
		{/if}
	</div>
</div>
