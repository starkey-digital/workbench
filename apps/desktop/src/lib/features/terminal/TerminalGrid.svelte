<script lang="ts">
	import XIcon from '@lucide/svelte/icons/x';
	import { toast } from 'svelte-sonner';
	import { ViewBoundary } from '@workbench/ui/view-boundary';
	import { captureViewError } from '@workbench/telemetry';
	import SessionChat from '$features/chat/SessionChat.svelte';
	import PaneState from '$features/terminal/PaneState.svelte';
	import TerminalPane from '$features/terminal/TerminalPane.svelte';
	import { attachable } from '$features/terminal/pane-status';
	import ViewToggle from './ViewToggle.svelte';
	import { chatAgent, switching, switchPaneView } from './pane-view.svelte';
	import { getWorkspaceStore } from '$stores/context';
	import {
		isAISessionType,
		type PaneView,
		type ProjectConfig,
		type TerminalTabState
	} from '$types/workbench';

	const workspaceStore = getWorkspaceStore();

	let {
		workspaceId,
		tab,
		active,
		project,
		cwd
	}: {
		workspaceId: string;
		tab: TerminalTabState;
		active: boolean;
		project: ProjectConfig;
		/** The worktree, when the workspace is one. */
		cwd?: string;
	} = $props();

	const panes = $derived(tab.panes);
	const split = $derived(tab.split);

	async function switchView(paneId: string, view: PaneView) {
		try {
			await switchPaneView(workspaceStore, paneId, view);
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	}
</script>

<div class={`flex min-h-0 min-w-0 flex-1 ${split === 'vertical' ? 'flex-col' : 'flex-row'}`}>
	{#each panes as pane, i (pane.id)}
		{@const agent = isAISessionType(pane.type) ? pane.type : null}
		{@const chatSessionId = agent ? pane.claudeSessionId || undefined : undefined}
		{@const canChat = chatAgent(pane) !== null}
		{@const inChat = canChat && pane.view === 'chat'}
		{@const chatReady =
			chatSessionId !== undefined && (pane.status === 'running' || pane.status === 'exited')}
		{@const target = switching.get(pane.id)}
		{#if i > 0}
			<div
				class={split === 'vertical' ? 'h-px shrink-0 bg-border/60' : 'w-px shrink-0 bg-border/60'}
			></div>
		{/if}
		<div class="relative min-h-0 min-w-0 flex-1">
			{#if inChat && agent && chatReady}
				<!-- Only while visible: every grid stays mounted, and a hidden chat would keep streaming. -->
				{#if active}
					{#key chatSessionId}
						<SessionChat
							{agent}
							paneId={pane.id}
							tabId={tab.id}
							sessionId={chatSessionId}
							status={pane.status}
							generation={pane.generation}
							{project}
							{cwd}
							claudeAccountId={pane.claudeAccountId}
							onShowTerminal={() => switchView(pane.id, 'terminal')}
						/>
					{/key}
				{/if}
			{:else if !inChat && attachable(pane)}
				<!-- A restart or rewind gives the pane a new terminal: follow it. -->
				{#key pane.terminalId}
					<ViewBoundary label="terminal" onerror={(e) => captureViewError('terminal', e)}>
						<TerminalPane paneId={pane.id} terminalId={pane.terminalId} {active} />
					</ViewBoundary>
				{/key}
			{:else}
				<PaneState {pane} tabId={tab.id} cwd={cwd ?? project.path} />
			{/if}
			{#if target}
				<div
					class="absolute inset-0 z-30 flex items-center justify-center bg-wb-bg/85 backdrop-blur-[2px]"
					style:--agent={agent === 'codex' ? 'var(--wb-codex)' : 'var(--wb-claude)'}
					role="status"
				>
					<div class="flex items-center gap-2.5 text-xs text-wb-ink-mute">
						<span class="handoff" aria-hidden="true"></span>
						{target === 'chat' ? 'Moving this session to chat…' : 'Reopening in the terminal…'}
					</div>
				</div>
			{/if}
			<!-- A one-pane tab has its switch on the tab; a many-pane tab, one per pane. -->
			{#if canChat && panes.length > 1}
				<div class="absolute top-1.5 right-10 z-20">
					<ViewToggle {pane} />
				</div>
			{/if}
			{#if panes.length > 1}
				<button
					class="absolute top-2 right-2 z-20 flex size-6 items-center justify-center rounded bg-background/80 text-muted-foreground opacity-0 backdrop-blur-sm transition-opacity hover:text-foreground [div:hover>&]:opacity-100"
					type="button"
					aria-label="Close pane"
					onclick={() => workspaceStore.removePane(workspaceId, pane.id)}
				>
					<XIcon class="size-3" />
				</button>
			{/if}
		</div>
	{/each}
</div>

<style>
	/* Two dots trading places: one session changing hands. */
	.handoff {
		position: relative;
		width: 22px;
		height: 8px;
	}
	.handoff::before,
	.handoff::after {
		content: '';
		position: absolute;
		top: 0;
		width: 8px;
		height: 8px;
		border-radius: 999px;
		animation: trade 0.9s ease-in-out infinite alternate;
	}
	.handoff::before {
		left: 0;
		background: var(--agent);
	}
	.handoff::after {
		right: 0;
		background: var(--wb-ink-soft);
		animation-name: trade-back;
	}
	@keyframes trade {
		to {
			transform: translateX(14px);
		}
	}
	@keyframes trade-back {
		to {
			transform: translateX(-14px);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.handoff::before,
		.handoff::after {
			animation: none;
		}
	}
</style>
