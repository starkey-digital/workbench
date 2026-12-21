<script lang="ts">
	import ChevronsUpDownIcon from '@lucide/svelte/icons/chevrons-up-down';
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
	import FileDiffIcon from '@lucide/svelte/icons/file-diff';
	import FolderTreeIcon from '@lucide/svelte/icons/folder-tree';
	import GitBranchIcon from '@lucide/svelte/icons/git-branch';
	import HistoryIcon from '@lucide/svelte/icons/history';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import SlidersHorizontalIcon from '@lucide/svelte/icons/sliders-horizontal';
	import SquareTerminalIcon from '@lucide/svelte/icons/square-terminal';
	import StarIcon from '@lucide/svelte/icons/star';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import { AgentIcon } from '@workbench/ui/agent-icon';
	import { onMount } from 'svelte';
	import type { ProjectConfig, WorktreeInfo } from '@workbench/types';
	import { useBack } from './back-navigation';
	import { ownCheckout } from './checkouts.ts';
	import type { MobileClient } from './client.svelte.ts';
	import { iconButton } from './controls.ts';
	import { baseName, paneActivity, pathKey, repoLabel, tildePath } from './home-format.ts';
	import MenuGroup from './MenuGroup.svelte';
	import MenuRow from './MenuRow.svelte';
	import NewWorktreeSheet from './NewWorktreeSheet.svelte';
	import Notice from './Notice.svelte';
	import { openExternal } from './open-external.ts';
	import { panesIn, paneTitle } from './panes.ts';
	import { projectAccount } from './project-account.ts';
	import type { ReviewFolder } from './project-review.svelte';
	import ProjectReviewSheet from './ProjectReviewSheet.svelte';
	import ProjectSettingsSheet from './ProjectSettingsSheet.svelte';
	import RemoveWorktreeSheet from './RemoveWorktreeSheet.svelte';
	import ScreenHeader from './ScreenHeader.svelte';
	import StartButtons from './StartButtons.svelte';
	import WorktreesSheet from './WorktreesSheet.svelte';

	/** One project: pick a checkout, then start something in it or look at what is there. */
	let { client, project }: { client: MobileClient; project: ProjectConfig } = $props();

	const store = $derived(client.store!);
	const home = $derived(client.home);
	const name = $derived(project.name || baseName(project.path));
	const favourite = $derived(client.projectPrefs.favourites.has(project.path));
	const githubUrl = $derived(store.githubUrls[project.path]);

	/** A git checkout lists at least itself and any other folder none; undefined until the host answers. */
	const checkouts = $derived<WorktreeInfo[] | undefined>(store.worktrees[project.path]);
	const loadError = $derived(store.worktreeErrors[project.path]);
	const own = $derived(ownCheckout(checkouts ?? [], project.path, store.repoRoots[project.path]));
	const checkout = $derived(
		home.worktree === null
			? own
			: checkouts?.find((w) => pathKey(w.path) === pathKey(home.worktree!))
	);
	/** The picked checkout, when it isn't the project's own folder. */
	const worktree = $derived(checkout === own ? undefined : checkout);
	/** Picked but not listed: just made and the listing failed, or removed on another device. Nothing
	 *  is offered until it shows up or another is picked: it would open in the project's own folder. */
	const missing = $derived(home.worktree !== null && !checkout);
	const detail = $derived.by(() => {
		if (missing) return "This worktree isn't listed. Tap to look again";
		if (!checkout?.isMain)
			return worktree ? `Worktree ${baseName(worktree.path)}` : 'Project folder';
		const linked = checkouts!.length - 1;
		return linked > 0
			? `Main checkout, ${linked} ${linked === 1 ? 'worktree' : 'worktrees'}`
			: 'Main checkout';
	});
	const folder = $derived({
		projectPath: project.path,
		worktreePath: worktree?.path,
		name: worktree ? `${name} · ${worktree.branch || baseName(worktree.path)}` : name
	});
	const sessions = $derived(panesIn(client.panes, folder));

	let sheet = $state<'worktrees' | 'new' | 'settings' | null>(null);
	/** Holds the folder it was opened on: another device can remove a worktree while it shows. */
	let review = $state.raw<{ folder: ReviewFolder; tab: 'history' | 'changes' } | null>(null);
	/** The worktree being removed: it leaves `checkouts` while its sheet still has things to say. */
	let removing = $state.raw<WorktreeInfo | null>(null);
	const closeSheet = () => (sheet = null);

	function showWorktrees() {
		if (missing) void store.loadWorktrees(project.path);
		sheet = 'worktrees';
	}

	useBack(() => home.closeProject());
	onMount(() => {
		void store.loadGithubUrl(project.path);
		void store.refreshWorktrees(project.path);
		void store.loadRepoRoot(project.path);
	});
</script>

<div class="screen-in fixed inset-0 z-30 flex flex-col bg-wb-bg text-wb-ink">
	<ScreenHeader title={name} subtitle={tildePath(project.path)} onBack={home.closeProject}>
		{#snippet actions()}
			<button
				type="button"
				class={iconButton}
				aria-label="Favourite {name}"
				aria-pressed={favourite}
				onclick={() => client.projectPrefs.toggleFavourite(project.path)}
			>
				<StarIcon class={['size-5', favourite && 'fill-wb-warn text-wb-warn']} />
			</button>
			<button
				type="button"
				class={iconButton}
				aria-label="Project settings"
				onclick={() => (sheet = 'settings')}
			>
				<SlidersHorizontalIcon class="size-5" />
			</button>
		{/snippet}
	</ScreenHeader>

	<main class="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-4 py-4">
		<Notice {client} />

		{#if checkouts?.length || missing}
			<MenuGroup>
				<MenuRow
					icon={GitBranchIcon}
					label={checkout
						? checkout.branch || '(detached)'
						: baseName(home.worktree ?? project.path)}
					{detail}
					mono
					onclick={showWorktrees}
				>
					{#snippet trailing()}
						<span class="sr-only">Switch worktree</span>
						<ChevronsUpDownIcon class="size-4.5 shrink-0 text-wb-ink-soft" />
					{/snippet}
				</MenuRow>
			</MenuGroup>
		{:else if loadError}
			<MenuGroup>
				<MenuRow
					icon={RefreshCwIcon}
					label="Couldn't load worktrees. Try again"
					detail={loadError}
					onclick={() => void store.ensureWorktrees(project.path)}
				/>
			</MenuGroup>
		{/if}

		{#if !missing && sessions.length > 0}
			<MenuGroup title="Open sessions">
				{#each sessions as entry (entry.pane.id)}
					{@const pane = entry.pane}
					<button
						type="button"
						class="flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left active:bg-wb-panel2"
						onclick={() => client.openPane(pane.id)}
					>
						{#if pane.kind === 'shell'}
							<SquareTerminalIcon class="size-5 shrink-0 text-wb-shell" />
						{:else}
							<AgentIcon agent={pane.kind} class="size-5 shrink-0" />
						{/if}
						<span class="flex min-w-0 flex-1 flex-col gap-0.5">
							<span class="truncate text-[15px]">{paneTitle(entry)}</span>
							<span
								class={['truncate text-[13px]', pane.waiting ? 'text-wb-warn' : 'text-wb-ink-mute']}
								>{paneActivity(entry)}</span
							>
						</span>
					</button>
				{/each}
			</MenuGroup>
		{/if}

		{#if !missing}<MenuGroup>
				<MenuRow
					icon={HistoryIcon}
					label="Past conversations"
					more
					onclick={() => (review = { folder, tab: 'history' })}
				/>
				{#if checkouts?.length !== 0}
					<MenuRow
						icon={FileDiffIcon}
						label="Uncommitted changes"
						more
						onclick={() => (review = { folder, tab: 'changes' })}
					/>
				{/if}
				<MenuRow
					icon={FolderTreeIcon}
					label="Files"
					more
					onclick={() => void client.openFiles(folder)}
				/>
				{#if githubUrl}
					<MenuRow
						icon={ExternalLinkIcon}
						label="Open on GitHub"
						detail={repoLabel(githubUrl)}
						onclick={() => openExternal(githubUrl)}
					/>
				{/if}
			</MenuGroup>{/if}

		{#if worktree && !worktree.isMain}
			<MenuGroup>
				<MenuRow
					icon={Trash2Icon}
					label="Remove this worktree"
					danger
					onclick={() => (removing = worktree)}
				/>
			</MenuGroup>
		{/if}
	</main>

	<div
		class="flex shrink-0 flex-col gap-2 border-t border-wb-hair bg-wb-rail px-4 pt-3"
		style="padding-bottom: calc(0.75rem + env(safe-area-inset-bottom));"
	>
		{#if missing}
			<p class="text-[13px] text-wb-ink-mute">Pick a worktree above to start in.</p>
		{:else if checkout}
			<p class="truncate text-[13px] text-wb-ink-mute">
				New session on <span class="font-mono text-wb-ink">{checkout.branch || '(detached)'}</span>
			</p>
		{/if}
		<StartButtons {client} {folder} name={folder.name} disabled={missing} />
	</div>
</div>

{#if removing}
	<RemoveWorktreeSheet
		{client}
		projectPath={project.path}
		worktree={removing}
		onRemoved={() => (home.worktree = null)}
		onClose={() => (removing = null)}
	/>
{:else if sheet === 'worktrees'}
	<WorktreesSheet
		{client}
		projectPath={project.path}
		worktrees={checkouts ?? []}
		{own}
		picked={checkout}
		onPick={(w) => {
			home.worktree = w === own ? null : w.path;
			sheet = null;
		}}
		onNew={() => (sheet = 'new')}
		onClose={closeSheet}
	/>
{:else if sheet === 'new'}
	<NewWorktreeSheet
		{client}
		projectPath={project.path}
		{name}
		onCreated={(path) => (home.worktree = path)}
		onClose={closeSheet}
	/>
{:else if sheet === 'settings'}
	<ProjectSettingsSheet {client} {project} onClose={closeSheet} />
{:else if review}
	<ProjectReviewSheet
		{client}
		folder={review.folder}
		initialTab={review.tab}
		accountId={projectAccount(project.claudeAccountId, client.accounts, client.accountId)}
		onClose={() => (review = null)}
	/>
{/if}
