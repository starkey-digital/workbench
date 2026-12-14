<script lang="ts">
	import FileDiffIcon from '@lucide/svelte/icons/file-diff';
	import MessageSquarePlusIcon from '@lucide/svelte/icons/message-square-plus';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import XIcon from '@lucide/svelte/icons/x';
	import { cn } from '@workbench/ui';
	import { on } from 'svelte/events';
	import type { ChangeScope, ChatChanges } from './chat-changes.svelte';
	import DiffNote from './DiffNote.svelte';
	import DiffView from './DiffView.svelte';

	let {
		changes,
		onNotes
	}: {
		changes: ChatChanges;
		/** Takes the notes as one message for the composer; without it lines take no notes. */
		onNotes?: (text: string) => void;
	} = $props();

	const notes = $derived(changes.comments);
	const unsent = $derived(notes.unsent.length);
	/** Notes the shown diff can't put under their lines (none while one loads): listed above it. */
	const elsewhere = $derived(
		onNotes && (changes.text !== null || changes.error) ? notes.place(changes.files).elsewhere : []
	);

	/** The unsent notes, or with `id` that one note again. */
	function addNotes(id?: number) {
		const text = notes.take(id);
		if (text) onNotes?.(text);
	}

	const SCOPES: { scope: ChangeScope; label: string; title: string }[] = [
		{ scope: 'turn', label: 'Turn', title: 'What changed between this message and the next' },
		{ scope: 'uncommitted', label: 'Uncommitted', title: 'Everything not yet committed' },
		{
			scope: 'branch',
			label: 'Branch',
			title: 'Everything since this branch left the default branch'
		}
	];
	const added = $derived(changes.files.reduce((n, f) => n + f.additions, 0));
	const removed = $derived(changes.files.reduce((n, f) => n + f.deletions, 0));
	const iconButton =
		'rounded p-1 text-wb-ink-mute hover:bg-wb-panel2 hover:text-wb-ink focus-visible:ring-1 focus-visible:ring-wb-accent focus-visible:outline-none disabled:opacity-50';
</script>

<section
	class="flex max-h-[60vh] w-full flex-col rounded-lg border border-wb-hair bg-wb-panel text-sm"
	aria-label="Changes"
	{@attach (node: HTMLElement) =>
		on(node, 'keydown', (e) => {
			// Esc in the panel never reaches the chat, where it stops the agent's turn.
			if (e.key === 'Escape') e.stopPropagation();
		})}
>
	<header class="flex flex-wrap items-center gap-2 px-3.5 pt-3">
		<FileDiffIcon class="size-4 shrink-0 text-wb-ink-mute" aria-hidden="true" />
		<span class="font-medium text-wb-ink">Changes</span>
		<div
			class="flex rounded-md border border-wb-hair p-0.5"
			role="group"
			aria-label="Which changes"
		>
			{#each SCOPES as option (option.scope)}
				<button
					type="button"
					class={cn(
						'rounded px-2 py-0.5 text-xs focus-visible:ring-1 focus-visible:ring-wb-accent focus-visible:outline-none',
						changes.scope === option.scope
							? 'bg-wb-panel2 text-wb-ink'
							: 'text-wb-ink-mute hover:text-wb-ink'
					)}
					aria-pressed={changes.scope === option.scope}
					title={option.title}
					onclick={() => changes.show(option.scope, changes.messageId ?? undefined)}
				>
					{option.label}
				</button>
			{/each}
		</div>
		{#if changes.files.length > 0}
			<span class="text-xs text-wb-ink-mute tabular-nums">
				{changes.files.length === 1 ? '1 file' : `${changes.files.length} files`}
				<span class="text-wb-ok">+{added}</span>
				<span class="text-wb-err">−{removed}</span>
			</span>
		{/if}
		<span class="ml-auto flex items-center gap-0.5">
			{#if onNotes && unsent > 0}
				<button
					type="button"
					class="mr-1 flex items-center gap-1 rounded-md bg-wb-accent px-2 py-0.5 text-xs font-semibold text-wb-accent-ink hover:brightness-110 focus-visible:ring-2 focus-visible:ring-wb-accent/50 focus-visible:outline-none"
					title="Put your notes in the message box as one message"
					onclick={() => addNotes()}
				>
					<MessageSquarePlusIcon class="size-3.5" aria-hidden="true" />
					Add {unsent === 1 ? '1 note' : `${unsent} notes`} to message
				</button>
			{/if}
			<button
				type="button"
				class={iconButton}
				aria-label="Refresh changes"
				title="Refresh"
				disabled={changes.loading}
				onclick={() => changes.refresh()}
			>
				<RefreshCwIcon class={cn('size-3.5', changes.loading && 'animate-spin')} />
			</button>
			<button
				type="button"
				class={iconButton}
				aria-label="Close changes"
				onclick={() => changes.close()}
			>
				<XIcon class="size-4" />
			</button>
		</span>
	</header>
	<div class="min-h-0 flex-1 overflow-y-auto px-3.5 pt-2 pb-3" aria-busy={changes.loading}>
		{#if elsewhere.length > 0}
			<div class="mb-2 overflow-hidden rounded-md border border-wb-hair">
				<p class="bg-wb-panel px-2.5 py-1 text-[11px] text-wb-ink-mute">
					Notes on lines not in this diff
				</p>
				{#each elsewhere as c (c.id)}
					<DiffNote
						comment={c}
						where
						onAdd={() => addNotes(c.id)}
						onResolve={() => notes.resolve(c.id)}
					/>
				{/each}
			</div>
		{/if}
		{#if changes.error}
			<p class="text-xs text-wb-err" role="alert">{changes.error}</p>
		{:else if changes.text === null}
			<p class="text-xs text-wb-ink-mute">Loading…</p>
		{:else if changes.text === ''}
			<p class="text-xs text-wb-ink-mute">No changes.</p>
		{:else}
			<DiffView
				text={changes.text}
				files={changes.files}
				comments={onNotes ? notes : undefined}
				onAdd={addNotes}
			/>
		{/if}
	</div>
</section>
