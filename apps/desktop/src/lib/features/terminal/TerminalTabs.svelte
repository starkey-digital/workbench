<script lang="ts">
	import CircleAlertIcon from '@lucide/svelte/icons/circle-alert';
	import SearchIcon from '@lucide/svelte/icons/search';
	import SquareTerminalIcon from '@lucide/svelte/icons/square-terminal';
	import { AgentIcon } from '@workbench/ui/agent-icon';
	import XIcon from '@lucide/svelte/icons/x';
	import FileTabs from '$features/editor/FileTabs.svelte';
	import {
		getClaudeSessionStore,
		getEditorStore,
		getWorkbenchServer,
		getWorkspaceStore
	} from '$stores/context';
	import { overlayScrollbars } from '$lib/utils/overlay-scrollbars';
	import { IS_MAC } from '$lib/utils/platform';
	import { TabReorder } from '$lib/utils/tab-reorder.svelte';
	import NewMenu from './NewMenu.svelte';
	import ViewToggle from './ViewToggle.svelte';
	import { visibleSplit } from './split-view';
	import type { ProjectWorkspace, TerminalTabState } from '$types/workbench';

	const workspaceStore = getWorkspaceStore();
	const claudeSessionStore = getClaudeSessionStore();
	const editor = getEditorStore();
	const server = getWorkbenchServer();

	let {
		workspace
	}: {
		workspace: ProjectWorkspace;
	} = $props();

	let tabs = $derived(workspace.terminalTabs);
	// A file tab picked covers the terminals: no terminal tab shows as active then.
	let activeTabId = $derived(editor.isShown(workspace) ? null : workspace.activeTerminalTabId);
	let split = $derived(visibleSplit(workspace));
	// Drawn by NativeTerminalGrid (as WorkspaceArea picks it), which has no chat view.
	let nativeGrid = $derived(workspace.renderer === 'native' && !server.remote);

	const reorder = new TabReorder(
		() => tabs.map((t) => t.id),
		(fromId, toId) => workspaceStore.reorderTerminalTab(workspace.id, fromId, toId)
	);

	/** Map of tabId → session status for AI tabs */
	let sessionsByTabId = $derived.by(() => {
		const sessions = claudeSessionStore.activeSessionsByProject[workspace.projectPath] ?? [];
		return Object.fromEntries(sessions.map((s) => [s.tabId, s]));
	});

	/** Top border color for active tab based on session type */
	function activeTopBorderClass(tab: TerminalTabState): string {
		if (tab.type === 'claude') return 'bg-wb-claude';
		if (tab.type === 'codex') return 'bg-wb-codex';
		return 'bg-wb-shell';
	}
</script>

<div class="flex h-[32px] shrink-0 items-stretch border-b border-wb-hair bg-wb-panel">
	<div
		class="min-w-0 flex-1"
		{@attach overlayScrollbars({ overflow: { x: 'scroll', y: 'hidden' } })}
	>
		<div class="flex h-full items-stretch gap-0" role="tablist" aria-label="Terminal tabs">
			{#each tabs as tab, idx (tab.id)}
				{@const isActive = tab.id === activeTabId}
				{@const tabSession = sessionsByTabId[tab.id]}
				{@const isLive =
					tab.type === 'claude' || tab.type === 'codex'
						? tabSession != null && !tabSession.needsAttention && !tabSession.awaitingInput
						: false}
				{@const isAwaiting = tabSession?.awaitingInput ?? false}
				{@const inSplit = split?.tabs.some((t) => t.id === tab.id) ?? false}
				{@const dropSide = reorder.dropSide(tab.id)}
				<div
					class={[
						'group relative inline-flex shrink-0 items-stretch border-r border-wb-hair transition-colors',
						isActive
							? 'bg-wb-bg'
							: isAwaiting
								? 'bg-wb-err/10 hover:bg-wb-err/15'
								: inSplit
									? 'bg-wb-bg/50'
									: 'bg-transparent hover:bg-wb-panel2/60',
						reorder.dragging === tab.id && 'opacity-50'
					]}
					role="presentation"
					{...reorder.handlers(tab.id)}
				>
					<!-- Top accent border (2px) for the active tab, or any tab waiting on you -->
					{#if isAwaiting}
						<span class="absolute inset-x-0 top-0 h-0.5 bg-wb-err"></span>
					{:else if isActive}
						<span class={['absolute inset-x-0 top-0 h-0.5', activeTopBorderClass(tab)]}></span>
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
							'flex items-center gap-1.5 px-2.5 font-mono text-[12px] whitespace-nowrap',
							isActive ? 'text-wb-ink' : 'text-wb-ink-mute'
						]}
						type="button"
						role="tab"
						aria-selected={isActive}
						title={tab.label}
						onclick={() => workspaceStore.setActiveTab(workspace.id, tab.id)}
					>
						<!-- Index number -->
						<span class="text-[10px] text-wb-ink-soft">{idx + 1}</span>
						{#if tab.type === 'claude' || tab.type === 'codex'}
							<AgentIcon agent={tab.type} class="size-3.5" />
							<span class="sr-only">{tab.type === 'claude' ? 'Claude' : 'Codex'}:</span>
						{:else}
							<SquareTerminalIcon class="size-3.5 text-wb-shell" />
							<span class="sr-only">Terminal:</span>
						{/if}
						<span class="max-w-36 truncate">{tab.label}</span>
						<!-- Status indicator -->
						{#if isLive}
							<span class="wb-pulse size-1.5 shrink-0 rounded-full bg-wb-ok"></span>
						{:else if isAwaiting}
							<CircleAlertIcon class="wb-pulse size-3.5 shrink-0 text-wb-err" />
							<span class="sr-only">(needs your answer)</span>
						{/if}
					</button>
					<!-- A shown one-pane session switches view on its tab; a many-pane tab, on each pane. -->
					{#if (isActive || inSplit) && tab.panes.length === 1 && !nativeGrid}
						<div
							class="flex items-center pr-1 transition-opacity duration-150 ease-wb-out motion-reduce:transition-none starting:opacity-0"
						>
							<ViewToggle pane={tab.panes[0]} />
						</div>
					{/if}
					<button
						class="mr-0.5 flex size-4 shrink-0 items-center justify-center self-center rounded text-wb-ink-soft opacity-0 transition-opacity group-hover:opacity-100 hover:bg-wb-panel2 hover:text-wb-ink"
						type="button"
						aria-label="Close terminal tab"
						onclick={() => workspaceStore.closeTerminalTab(workspace.id, tab.id)}
					>
						<XIcon class="size-3" />
					</button>
				</div>
			{/each}
			<FileTabs {workspace} />
		</div>
	</div>

	<div class="flex shrink-0 items-center gap-1.5 border-l border-wb-hair px-1.5">
		<button
			type="button"
			class="flex h-6 items-center gap-1.5 rounded-md border border-wb-hair px-2 text-[12px] text-wb-ink-mute transition-[color,background-color,transform] duration-100 ease-wb-out hover:bg-wb-panel2 hover:text-wb-ink focus-visible:ring-1 focus-visible:ring-wb-accent focus-visible:outline-none active:scale-[0.97] motion-reduce:transition-none"
			aria-label="Go to file"
			onclick={() => (editor.quickOpenFor = workspace.id)}
		>
			<SearchIcon class="size-3.5" />
			Go to file
			<kbd class="font-sans text-[10px] text-wb-ink-soft">{IS_MAC ? '⌘P' : 'Ctrl+Shift+P'}</kbd>
		</button>
		<NewMenu {workspace} />
	</div>
</div>
