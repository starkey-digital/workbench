<script lang="ts">
	import CheckIcon from '@lucide/svelte/icons/check';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import { cn } from '@workbench/ui';
	import {
		commentable,
		lineKey,
		type DiffComment,
		type DiffComments
	} from './diff-comments.svelte';
	import DiffCommentBox from './DiffCommentBox.svelte';
	import { parseDiff, type DiffFile } from './diff-parse';

	let {
		text,
		files: given,
		comments
	}: {
		text: string;
		/** Already parsed from `text`, to skip parsing it again. */
		files?: DiffFile[];
		/** Notes on lines: given, each code line can take one. */
		comments?: DiffComments;
	} = $props();

	const files = $derived(given ?? parseDiff(text));
	const placed = $derived(comments?.place(files));
	const open = $derived(comments?.selection);

	function selected(path: string, i: number): boolean {
		return !!open && open.path === path && i >= open.start && i <= open.end;
	}

	/** "line 12" / "lines 12–14" for the open box. */
	function rangeLabel(file: DiffFile): string {
		if (!open) return '';
		const lines = file.lines.slice(open.start, open.end + 1).filter(commentable);
		const n = (i: number) => lines[i]?.new ?? lines[i]?.old;
		const first = n(0);
		const last = n(lines.length - 1);
		return first === last ? `line ${last}` : `lines ${first}–${last}`;
	}

	/** Long diffs open folded, so the file list reads first. */
	const folded = $derived(files.reduce((n, f) => n + f.lines.length, 0) > 400);
	const STATUS = { added: 'A', deleted: 'D', renamed: 'R', modified: 'M' } as const;
	const truncated = $derived(text.endsWith('… Diff truncated'));
</script>

{#snippet note(c: DiffComment, where: boolean)}
	<div
		class="sticky left-0 flex items-start gap-2 border-y border-wb-hair bg-wb-panel2 px-2.5 py-1.5 font-sans text-xs"
	>
		<p class="min-w-0 flex-1 whitespace-pre-wrap text-wb-ink">
			{#if where}<span class="font-mono text-[11px] text-wb-ink-mute"
					>{c.path}, {c.label}:
				</span>{/if}{c.body}
		</p>
		{#if c.sent}
			<span class="shrink-0 text-[11px] text-wb-ink-mute" title="Added to your message">Added</span>
		{/if}
		<button
			type="button"
			class="shrink-0 rounded p-0.5 text-wb-ink-mute hover:bg-wb-panel hover:text-wb-ink focus-visible:ring-1 focus-visible:ring-wb-accent focus-visible:outline-none"
			aria-label="Resolve note on {c.path}, {c.label}"
			title="Resolve"
			onclick={() => comments?.resolve(c.id)}
		>
			<CheckIcon class="size-3.5" />
		</button>
	</div>
{/snippet}

{#if placed && placed.elsewhere.length > 0}
	<div class="mb-2 overflow-hidden rounded-md border border-wb-hair">
		<p class="bg-wb-panel px-2.5 py-1 text-[11px] text-wb-ink-mute">
			Notes on lines not in this diff
		</p>
		{#each placed.elsewhere as c (c.id)}
			{@render note(c, true)}
		{/each}
	</div>
{/if}

{#if files.length === 0}
	<pre
		class="overflow-x-auto rounded-md bg-wb-bg p-3 font-mono text-[11px] leading-relaxed">{#each text.split('\n') as line, i (i)}<span
				class={cn(line.startsWith('+') && 'text-wb-ok', line.startsWith('-') && 'text-wb-err')}
				>{line}&#10;</span
			>{/each}</pre>
{:else}
	<div class="flex flex-col gap-2">
		{#each files as file (file.path)}
			<details class="overflow-hidden rounded-md border border-wb-hair" open={!folded}>
				<summary
					class="flex cursor-pointer items-center gap-2 bg-wb-panel2 px-2.5 py-1.5 font-mono text-[11px] text-wb-ink select-none"
				>
					<span class="w-3 shrink-0 text-wb-ink-soft" title={file.status}
						>{STATUS[file.status]}</span
					>
					<span
						class="min-w-0 flex-1 truncate"
						title={file.from ? `${file.from} → ${file.path}` : file.path}
					>
						{file.from ? `${file.from} → ` : ''}{file.path}
					</span>
					<span class="shrink-0 text-wb-ok tabular-nums">+{file.additions}</span>
					<span class="shrink-0 text-wb-err tabular-nums">−{file.deletions}</span>
				</summary>
				{#if file.binary}
					<p class="px-3 py-2 text-[11px] text-wb-ink-mute">Binary file</p>
				{:else if file.lines.length === 0}
					<p class="px-3 py-2 text-[11px] text-wb-ink-mute">No content changes</p>
				{:else}
					<div class="overflow-x-auto font-mono text-[11px] leading-relaxed">
						{#each file.lines as line, i (i)}
							<div
								class={cn(
									'group flex min-w-max',
									line.kind === 'add' && 'bg-wb-ok/10',
									line.kind === 'del' && 'bg-wb-err/10',
									(line.kind === 'hunk' || line.kind === 'note') &&
										'bg-wb-panel2/60 text-wb-ink-soft',
									selected(file.path, i) && 'bg-wb-accent/15'
								)}
							>
								{#if comments}
									<span class="w-5 shrink-0">
										{#if commentable(line)}
											<button
												type="button"
												class="flex size-4 items-center justify-center rounded text-wb-ink-mute opacity-0 group-hover:opacity-100 hover:bg-wb-accent hover:text-wb-accent-ink focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-wb-accent focus-visible:outline-none pointer-coarse:opacity-60"
												aria-label="Add a note on line {line.new ?? line.old}"
												title="Add a note (Shift+click to cover a range)"
												onclick={(e) => comments.pick(file.path, i, e.shiftKey)}
											>
												<PlusIcon class="size-3" />
											</button>
										{/if}
									</span>
								{/if}
								<span class="w-9 shrink-0 pr-1.5 text-right text-wb-ink-soft select-none"
									>{line.old ?? ''}</span
								>
								<span class="w-9 shrink-0 pr-1.5 text-right text-wb-ink-soft select-none"
									>{line.new ?? ''}</span
								>
								<span
									class={cn(
										'w-3 shrink-0 select-none',
										line.kind === 'add' && 'text-wb-ok',
										line.kind === 'del' && 'text-wb-err'
									)}>{line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ''}</span
								>
								<span class="pr-3 whitespace-pre text-wb-ink">{line.text}</span>
							</div>
							{#each placed?.at[lineKey(file.path, i)] ?? [] as c (c.id)}
								{@render note(c, false)}
							{/each}
							{#if comments && open && open.path === file.path && open.end === i}
								<DiffCommentBox
									label={rangeLabel(file)}
									bind:body={comments.draft}
									onSave={() => comments.save(file)}
									onCancel={() => comments.cancel()}
								/>
							{/if}
						{/each}
					</div>
				{/if}
			</details>
		{/each}
		{#if truncated}
			<p class="text-[11px] text-wb-ink-mute">The diff is too long to show in full.</p>
		{/if}
	</div>
{/if}
