<script lang="ts">
	import CircleAlertIcon from '@lucide/svelte/icons/circle-alert';
	import CodeIcon from '@lucide/svelte/icons/code';
	import GithubIcon from '@lucide/svelte/icons/git-pull-request';
	import GitBranchIcon from '@lucide/svelte/icons/git-branch';
	import PanelRightOpenIcon from '@lucide/svelte/icons/panel-right-open';
	import XIcon from '@lucide/svelte/icons/x';
	import { Button } from '@workbench/ui/button';
	import * as Tooltip from '@workbench/ui/tooltip';
	import {
		getClaudeSessionStore,
		getGitHubStore,
		getSidebarStore,
		getWorkbenchServer,
		getWorkspaceStore
	} from '$stores/context';
	import { branchUrl } from '$lib/utils/github';
	import { openUrl } from '$lib/utils/open-url';
	import { overlayScrollbars } from '$lib/utils/overlay-scrollbars';
	import { effectivePath } from '$lib/utils/path';
	import { TabReorder } from '$lib/utils/tab-reorder.svelte';
	import { openInVSCode } from '$lib/utils/vscode';

	import type { ProjectWorkspace } from '$types/workbench';

	const workspaceStore = getWorkspaceStore();
	const githubStore = getGitHubStore();
	const sidebarStore = getSidebarStore();
	const claudeSessionStore = getClaudeSessionStore();
	const server = getWorkbenchServer();

	let activeWorkspace = $derived(workspaceStore.activeWorkspace);
	let waitingCount = $derived(claudeSessionStore.panesAwaitingInput.size);

	const reorder = new TabReorder(
		() => workspaceStore.workspaces.map((w) => w.id),
		(fromId, toId) => workspaceStore.reorder(fromId, toId)
	);

	type AttentionType = 'claude' | 'codex' | 'input' | null;

	function workspaceAttentionType(workspace: ProjectWorkspace): AttentionType {
		const sessions = claudeSessionStore.activeSessionsByProject[workspace.projectPath] ?? [];
		const wsSessions = sessions.filter(
			(s) => (s.worktreePath ?? null) === (workspace.worktreePath ?? null)
		);
		if (wsSessions.some((s) => s.awaitingInput)) return 'input';
		const attentionSessions = wsSessions.filter((s) => s.needsAttention);
		if (attentionSessions.length === 0) return null;
		return attentionSessions.some((s) => s.sessionType === 'claude') ? 'claude' : 'codex';
	}

	/** Returns the text color class for the accent bar at tab top */
	function accentBarClass(attention: AttentionType): string {
		if (attention === 'input') return 'bg-wb-err';
		if (attention === 'claude') return 'bg-wb-warn';
		if (attention === 'codex') return 'bg-wb-codex';
		return 'bg-wb-accent';
	}

	let activeGitHubUrl = $derived.by(() => {
		// GitHub remotes are known for this machine's checkouts only.
		if (!activeWorkspace || server.remote) return null;
		const repoUrl = githubStore.getRemoteUrl(activeWorkspace.projectPath);
		if (!repoUrl) return null;
		const branch = workspaceStore.resolvedBranch(activeWorkspace);
		if (branch && branch !== 'main' && branch !== 'master') {
			return branchUrl(repoUrl, branch);
		}
		return repoUrl;
	});
</script>

<!-- Tab strip: bg-wb-rail, h-[38px] to align with left/right sidebar headers, border-b -->
<div class="flex h-[38px] shrink-0 items-stretch border-b border-wb-hair bg-wb-rail">
	<div
		class="min-w-0 flex-1"
		{@attach overlayScrollbars({ overflow: { x: 'scroll', y: 'hidden' } })}
	>
		<div class="flex h-full items-stretch" role="tablist" aria-label="Workspaces">
			{#each workspaceStore.workspaces as workspace (workspace.id)}
				{@const isActive = workspace.id === workspaceStore.activeWorkspaceId}
				{@const branch = workspaceStore.resolvedBranch(workspace)}
				{@const attention = workspaceAttentionType(workspace)}
				{@const dropSide = reorder.dropSide(workspace.id)}
				<div
					class={[
						'group relative inline-flex items-stretch border-r border-wb-hair transition-colors',
						isActive
							? 'bg-wb-panel'
							: attention === 'input'
								? 'bg-wb-err/10 hover:bg-wb-err/15'
								: 'bg-transparent hover:bg-wb-panel/50',
						reorder.dragging === workspace.id && 'opacity-50'
					]}
					role="presentation"
					{...reorder.handlers(workspace.id)}
				>
					<!-- Accent underline at top; a background tab shows it only while a session waits on you -->
					{#if isActive || attention === 'input'}
						<span class={['absolute inset-x-0 top-0 h-0.5', accentBarClass(attention)]}></span>
					{/if}
					{#if dropSide}
						<span
							class={[
								'absolute inset-y-1 z-10 w-0.5 rounded bg-wb-accent',
								dropSide === 'before' ? '-left-px' : '-right-px'
							]}
						></span>
					{/if}
					<button
						class={[
							'flex items-center gap-1.5 px-3.5 font-mono text-[12px] whitespace-nowrap',
							isActive ? 'text-wb-ink' : 'text-wb-ink-mute'
						]}
						type="button"
						role="tab"
						aria-selected={isActive}
						onclick={() => (workspaceStore.selectedId = workspace.id)}
					>
						{#if branch}
							<GitBranchIcon
								class={['size-3 shrink-0', isActive ? 'text-wb-accent' : 'text-wb-ink-soft']}
							/>
						{/if}
						{workspace.projectName}{#if branch}<span
								class={['ml-0.5', attention ? 'opacity-60' : 'text-wb-ink-soft']}>/{branch}</span
							>{/if}
						{#if attention === 'input'}
							<CircleAlertIcon class="wb-pulse size-3.5 shrink-0 text-wb-err" />
							<span class="sr-only">(needs your answer)</span>
						{/if}
					</button>
					<button
						class="mr-1 flex size-5 shrink-0 items-center justify-center self-center rounded text-wb-ink-soft opacity-0 transition-opacity group-hover:opacity-100 hover:bg-wb-panel2 hover:text-wb-ink"
						type="button"
						aria-label="Close project tab"
						onclick={() => workspaceStore.close(workspace.id)}
					>
						<XIcon class="size-3" />
					</button>
				</div>
			{/each}
		</div>
	</div>

	<div class="flex shrink-0 items-center gap-0.5 border-l border-wb-hair px-1">
		{#if waitingCount > 0}
			<Tooltip.Root>
				<Tooltip.Trigger>
					{#snippet child({ props })}
						<Button
							{...props}
							variant="ghost"
							size="sm"
							class="mr-1 h-6 gap-1 bg-wb-err/15 px-2 font-mono text-[11px] text-wb-err hover:bg-wb-err/25 hover:text-wb-err"
							type="button"
							onclick={() => claudeSessionStore.focusNextWaiting()}
						>
							<CircleAlertIcon class="wb-pulse size-3.5" />
							{waitingCount} waiting on you
						</Button>
					{/snippet}
				</Tooltip.Trigger>
				<Tooltip.Content>Go to the next session with a question or approval</Tooltip.Content>
			</Tooltip.Root>
		{/if}
		{#if !server.remote}
			<Tooltip.Root>
				<Tooltip.Trigger>
					{#snippet child({ props })}
						<Button
							{...props}
							variant="ghost"
							size="icon-sm"
							class="size-6 text-wb-ink-soft hover:bg-wb-panel2 hover:text-wb-ink"
							type="button"
							onclick={() => openInVSCode(activeWorkspace ? effectivePath(activeWorkspace) : '')}
						>
							<CodeIcon class="size-3.5" />
						</Button>
					{/snippet}
				</Tooltip.Trigger>
				<Tooltip.Content>Open in VS Code</Tooltip.Content>
			</Tooltip.Root>
		{/if}
		{#if activeGitHubUrl}
			<Tooltip.Root>
				<Tooltip.Trigger>
					{#snippet child({ props })}
						<Button
							{...props}
							variant="ghost"
							size="icon-sm"
							class="size-6 text-wb-ink-soft hover:bg-wb-panel2 hover:text-wb-ink"
							type="button"
							onclick={() => openUrl(activeGitHubUrl!)}
						>
							<GithubIcon class="size-3.5" />
						</Button>
					{/snippet}
				</Tooltip.Trigger>
				<Tooltip.Content>Open in GitHub</Tooltip.Content>
			</Tooltip.Root>
		{/if}
		{#if githubStore.ghAvailable !== false}
			<Tooltip.Root>
				<Tooltip.Trigger>
					{#snippet child({ props })}
						<Button
							{...props}
							variant="ghost"
							size="icon-sm"
							class={[
								'size-6',
								sidebarStore.open
									? 'bg-wb-panel2 text-wb-ink'
									: 'text-wb-ink-soft hover:bg-wb-panel2 hover:text-wb-ink'
							]}
							type="button"
							onclick={() => sidebarStore.toggle()}
						>
							<PanelRightOpenIcon class="size-3.5" />
						</Button>
					{/snippet}
				</Tooltip.Trigger>
				<Tooltip.Content>Show/Hide GitHub Actions</Tooltip.Content>
			</Tooltip.Root>
		{/if}
	</div>
</div>
