<script lang="ts">
	import CheckIcon from '@lucide/svelte/icons/check';
	import FolderGitIcon from '@lucide/svelte/icons/folder-git-2';
	import GitBranchIcon from '@lucide/svelte/icons/git-branch';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import type { WorktreeInfo } from '@workbench/types';
	import type { MobileClient } from './client.svelte.ts';
	import { secondaryButton } from './controls.ts';
	import { baseName } from './home-format.ts';
	import MenuGroup from './MenuGroup.svelte';
	import MenuRow from './MenuRow.svelte';
	import { panesIn } from './panes.ts';
	import Sheet from './Sheet.svelte';

	/** A project's checkouts, to pick the one its screen works in or to make another. */
	let {
		client,
		projectPath,
		worktrees,
		own,
		picked,
		onPick,
		onNew,
		onClose
	}: {
		client: MobileClient;
		projectPath: string;
		worktrees: WorktreeInfo[];
		/** The one that is the project's own folder. */
		own: WorktreeInfo | undefined;
		picked: WorktreeInfo | undefined;
		onPick: (worktree: WorktreeInfo) => void;
		onNew: () => void;
		onClose: () => void;
	} = $props();
</script>

<Sheet label="Worktrees" title="Worktrees" {onClose}>
	<MenuGroup
		note={worktrees.length > 1
			? undefined
			: 'A worktree is a second checkout on its own branch, so a session can work there without touching this one.'}
	>
		{#each worktrees as w (w.path)}
			{@const open = panesIn(client.panes, {
				projectPath,
				worktreePath: w === own ? undefined : w.path
			}).length}
			<MenuRow
				icon={w.isMain ? FolderGitIcon : GitBranchIcon}
				label={w.branch || '(detached)'}
				detail={w.isMain ? 'Main checkout' : baseName(w.path)}
				mono
				pressed={w === picked}
				onclick={() => onPick(w)}
			>
				{#snippet trailing()}
					{#if open > 0}<span class="shrink-0 text-[13px] text-wb-ok">{open} open</span>{/if}
					{#if w === picked}<CheckIcon class="size-5 shrink-0 text-wb-accent" />{/if}
				{/snippet}
			</MenuRow>
		{/each}
	</MenuGroup>
	{#snippet footer()}
		<button type="button" class={secondaryButton} onclick={onNew}>
			<PlusIcon class="size-4.5" />New worktree
		</button>
	{/snippet}
</Sheet>
