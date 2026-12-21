<script lang="ts">
	import ArrowUpIcon from '@lucide/svelte/icons/arrow-up';
	import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
	import FolderIcon from '@lucide/svelte/icons/folder';
	import FolderGitIcon from '@lucide/svelte/icons/folder-git-2';
	import type { NewProjectFlow } from '@workbench/control-plane-ui';
	import { iconButton } from './controls.ts';
	import { tildePath } from './home-format.ts';

	/** The host's folders, one level at a time. */
	let { flow }: { flow: NewProjectFlow } = $props();
	const listing = $derived(flow.browser.listing);
</script>

<div class="flex flex-col gap-2">
	<div class="flex items-center gap-1">
		<button
			type="button"
			class="{iconButton} -ml-2"
			aria-label="Up one folder"
			disabled={!listing?.parent || flow.browser.loading || flow.busy}
			onclick={() => flow.browser.open(listing?.parent ?? undefined)}
		>
			<ArrowUpIcon class="size-5" />
		</button>
		<span class="min-w-0 flex-1 truncate font-mono text-[14px]"
			>{listing ? tildePath(listing.path) : '…'}</span
		>
	</div>
	{#if flow.browser.error}
		<p class="text-[13px] break-words text-wb-err" role="alert">{flow.browser.error}</p>
	{/if}
	<ul class="divide-y divide-wb-hair-soft overflow-hidden rounded-2xl border border-wb-hair-soft">
		{#each listing?.folders ?? [] as folder (folder.path)}
			<li>
				<button
					type="button"
					class="flex min-h-12 w-full items-center gap-3 px-4 text-left active:bg-wb-panel2"
					disabled={flow.busy}
					onclick={() => flow.browser.open(folder.path)}
				>
					{#if folder.git}
						<FolderGitIcon class="size-5 shrink-0 text-wb-accent" />
					{:else}
						<FolderIcon class="size-5 shrink-0 text-wb-ink-soft" />
					{/if}
					<span class="min-w-0 flex-1 truncate text-[15px]">{folder.name}</span>
					{#if flow.isProject(folder.path)}
						<span class="shrink-0 text-[13px] text-wb-ink-mute">Added</span>
					{/if}
					<ChevronRightIcon class="size-4.5 shrink-0 text-wb-ink-soft" />
				</button>
			</li>
		{:else}
			<li class="px-4 py-4 text-[14px] text-wb-ink-mute" role="status">
				{flow.browser.loading ? 'Loading…' : 'No folders here.'}
			</li>
		{/each}
	</ul>
</div>
