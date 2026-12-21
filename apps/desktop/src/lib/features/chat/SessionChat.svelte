<script lang="ts">
	import { AgentIcon } from '@workbench/ui/agent-icon';
	import type { Attachment } from 'svelte/attachments';
	import { watch } from 'runed';
	import { OverlayScrollbars } from 'overlayscrollbars';
	import { overlayScrollbars } from '$lib/utils/overlay-scrollbars';
	import PanelsTopLeftIcon from '@lucide/svelte/icons/panels-top-left';
	import GitBranchIcon from '@lucide/svelte/icons/git-branch';
	import EyeIcon from '@lucide/svelte/icons/eye';
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
	import { toast } from 'svelte-sonner';
	import * as DropdownMenu from '@workbench/ui/dropdown-menu';
	import { ViewBoundary } from '@workbench/ui/view-boundary';
	import { captureViewError } from '@workbench/telemetry';
	import {
		agentName,
		ChatArtifacts,
		ChatCache,
		ChatContext,
		ChatDock,
		ChatTasks,
		ChatTranscript,
		ChatUsage,
		commandTabLabel,
		followLatest,
		fontPrefs,
		metaUsageChips,
		setChatPlatform,
		setRunCommand,
		useAccountPlanUsage
	} from '@workbench/chat-ui';
	import { cn } from '@workbench/ui';
	import type { AgentKind, DiscoveredClaudeSession, ProjectConfig } from '$types/workbench';
	import type { PaneStatus } from '$types/workspace';
	import {
		getClaudeSessionStore,
		getEditorStore,
		getGitHubStore,
		getWorkbenchServer,
		getWorkbenchSettingsStore,
		getWorkspaceStore
	} from '$stores/context';
	import PRStatusBadge from '$features/projects/PRStatusBadge.svelte';
	import { openUrl } from '$lib/utils/open-url';
	import { acquireChat, followPane } from './chat-registry.svelte';
	import { desktopChatPlatform } from './chat-platform';
	import ChatResumePicker from './ChatResumePicker.svelte';
	import PanelResizeHandle from './PanelResizeHandle.svelte';
	import { tasksPanelWidth } from './panel-width.svelte';

	let {
		agent,
		paneId,
		tabId,
		sessionId,
		status,
		generation,
		project,
		cwd,
		claudeAccountId,
		onShowTerminal
	}: {
		agent: AgentKind;
		paneId: string;
		tabId: string;
		/** The running session to attach to; fixed for this component's life (the parent re-keys). */
		sessionId: string;
		/** The pane's process, as the server reports it. */
		status?: PaneStatus;
		/** Which spawn of the pane runs now; a new one means re-attach. */
		generation?: number;
		project: ProjectConfig;
		cwd?: string;
		/** The pane's Claude account, for its plan usage. */
		claudeAccountId?: string;
		onShowTerminal: () => void;
	} = $props();

	const editor = getEditorStore();
	setChatPlatform({
		...desktopChatPlatform,
		openFile: (path, line) => {
			if (workspace && !editor.open(workspace, path, line))
				toast.error(`${path} is outside this workspace's folder.`);
		}
	});

	const workdir = $derived(cwd ?? project.path);
	const claudeSessionStore = getClaudeSessionStore();
	const workspaceStore = getWorkspaceStore();
	const githubStore = getGitHubStore();
	const settingsStore = getWorkbenchSettingsStore();
	const server = getWorkbenchServer();
	/** Where the session's Claude logins live: a remote host's are its own. */
	const accountHost = server.accounts ?? settingsStore;
	// svelte-ignore state_referenced_locally
	const agentLabel = agentName(agent);
	// svelte-ignore state_referenced_locally
	const { chat, created } = acquireChat(
		paneId,
		{
			agent,
			projectPath: project.path,
			...(cwd && cwd !== project.path ? { worktreePath: cwd } : {}),
			sessionId,
			paneId
		},
		{ status, generation },
		server.agents
	);
	// Shown again (a workspace switch): catch up on anything the view missed.
	if (!created) chat.resync();
	const workspace = $derived(
		cwd && cwd !== project.path
			? workspaceStore.getByWorktreePath(cwd)
			: workspaceStore.getByProjectPath(project.path)
	);
	const branch = $derived(workspace && workspaceStore.resolvedBranch(workspace));
	// A command Claude hands over opens in a new terminal tab, focused: it's
	// interactive. The chat's card waits for Done or Skip meanwhile.
	setRunCommand((command) => {
		if (workspace)
			void workspaceStore.runTaskInWorkspace(workspace.id, {
				name: commandTabLabel(command),
				command
			});
	});
	// The pane's host's GitHub status (a remote host's is fetched by its sidebar).
	const pr = $derived(branch ? githubStore.getBranchStatus(project.path, branch)?.pr : null);

	// The chat's Restart is the pane's: the server restarts it, then the chat re-attaches.
	chat.onRestart = () => void claudeSessionStore.restartSession('', tabId, agent);
	watch(
		() => [status, generation],
		() => followPane(paneId, { status, generation })
	);

	const prWatch = $derived(workspaceStore.pane(paneId)?.prWatch);
	async function watchPr(on: boolean) {
		try {
			await workspaceStore.watchPr(paneId, on);
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	}

	let resumeOpen = $state(false);

	async function earlierSessions(): Promise<DiscoveredClaudeSession[]> {
		const all = await claudeSessionStore.peekSessions(workdir, agent);
		return all
			.filter(
				(s) =>
					s.sessionId !== chat.sessionId &&
					(agent === 'codex' || (s.accountId ?? '') === (claudeAccountId ?? ''))
			)
			.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
	}

	/** Continue an earlier conversation: the server shows it (in its own tab) as chat. */
	function resume(session: DiscoveredClaudeSession) {
		resumeOpen = false;
		if (workspace)
			void workspaceStore.resumeAISession(
				workspace.id,
				session.sessionId,
				session.label,
				agent,
				session.accountId,
				'chat'
			);
	}

	/** The tasks panel as an overlay, for panes too narrow to dock it. */
	let tasksOpen = $state(false);
	let artifactsOpen = $state(false);
	/** Wide enough to dock the tasks panel; one panel is mounted, since it polls task output. */
	let wide = $state(false);
	const measureWidth: Attachment<HTMLElement> = (node) => {
		const observer = new ResizeObserver(([entry]) => (wide = entry.contentRect.width >= 1024));
		observer.observe(node);
		return () => observer.disconnect();
	};

	const tasks = $derived(chat.tasks);
	const artifacts = $derived(chat.artifactList);
	// Codex reports its limits in the stream; Claude's come from the server's `/usage` check.
	// svelte-ignore state_referenced_locally
	const planLimits =
		agent === 'claude'
			? useAccountPlanUsage(
					server.id,
					() => chat.accountId,
					(account, fresh) => server.agents.usage(account, fresh),
					() => chat.meta
				)
			: null;
	const chips = $derived(planLimits?.chips ?? metaUsageChips(chat.meta));
	/**
	 * Attached after `overlayScrollbars()`, so it scrolls the viewport that
	 * library generates rather than the host element.
	 */
	const follow = followLatest(chat, (host) => OverlayScrollbars(host)?.elements().viewport ?? host);

	/** Shape only: counts, flags and recent socket events; nothing from the conversation. */
	async function copyDiagnostics() {
		const report = { app: `workbench@${__APP_VERSION__}`, ...chat.diagnostics() };
		try {
			await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
			toast.success('Copied chat diagnostics');
		} catch (e) {
			toast.error(`Couldn't copy diagnostics: ${e instanceof Error ? e.message : String(e)}`);
		}
	}

	function onKeydown(event: KeyboardEvent) {
		if (event.key === 'Escape' && chat.meta?.busy && !chat.waiting) {
			event.preventDefault();
			chat.interrupt();
		}
	}
</script>

<svelte:window onfocus={() => chat.resync()} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	{@attach measureWidth}
	class="relative flex h-full min-h-0 flex-col bg-wb-bg text-wb-ink"
	style:--wb-agent={agent === 'codex' ? 'var(--wb-codex)' : undefined}
	style:font-size="{fontPrefs.value.chatSize}px"
	style:line-height={20 / 14}
	style:font-family={fontPrefs.chatFamily}
	onkeydown={onKeydown}
>
	<header class="flex h-9 shrink-0 items-center gap-3 border-b border-wb-hair pr-40 pl-4 text-xs">
		<span
			class={cn(
				'size-1.5 shrink-0 rounded-full',
				chat.live && (agent === 'codex' ? 'bg-wb-codex' : 'bg-wb-claude'),
				(chat.status === 'starting' || chat.status === 'reconnecting') &&
					'animate-pulse bg-wb-warn',
				(chat.status === 'exited' || chat.status === 'failed') && 'bg-wb-ink-soft'
			)}
		></span>
		<AgentIcon {agent} class="size-4" /><span class="min-w-0 truncate font-medium"
			>{chat.title}</span
		>
		{#if chat.meta?.model}
			<span class="shrink-0 text-wb-ink-soft">{chat.meta.model.replace(/\[1m\]$/, '')}</span>
		{/if}
		{#if branch}
			<span class="flex min-w-0 items-center gap-1 font-mono text-[11px] text-wb-ink-mute">
				<GitBranchIcon class="size-3 shrink-0" />
				<span class="max-w-48 truncate" title={branch}>{branch}</span>
			</span>
		{/if}
		{#if pr}
			<PRStatusBadge {pr} onClickPr={() => openUrl(pr.url)} />
		{/if}
		{#if prWatch}
			<span
				class="flex shrink-0 items-center gap-1 text-[11px] text-wb-ink-mute"
				title="{agentLabel} is told when this branch's PR fails, conflicts, gets feedback or merges"
			>
				<EyeIcon class="size-3" />
				{prWatch.pr ? `Watching #${prWatch.pr}` : 'Watching for a PR'}
			</span>
		{/if}
		<div class="ml-auto flex shrink-0 items-center gap-3">
			<ChatUsage {chips} chipClass="h-6 px-2 text-[11px]" />
			<ChatContext meta={chat.meta} class="h-6 px-2 text-[11px]" />
			<ChatCache {chat} class="h-6 px-2 text-[11px]" />
			{#if artifacts.length > 0}
				<button
					type="button"
					class="flex shrink-0 items-center gap-1.5 rounded-md px-2 py-0.5 text-wb-ink-mute hover:bg-wb-panel2 focus-visible:ring-1 focus-visible:ring-wb-accent focus-visible:outline-none"
					aria-expanded={artifactsOpen}
					onclick={() => (artifactsOpen = !artifactsOpen)}
				>
					<PanelsTopLeftIcon class="size-3.5" />
					{artifacts.length === 1 ? '1 artifact' : `${artifacts.length} artifacts`}
				</button>
			{/if}
			{#if tasks.length > 0 && !wide}
				<button
					type="button"
					class={cn(
						'flex shrink-0 items-center gap-1.5 rounded-md px-2 py-0.5 hover:bg-wb-panel2 focus-visible:ring-1 focus-visible:ring-wb-accent focus-visible:outline-none',
						chat.runningTasks > 0
							? agent === 'codex'
								? 'text-wb-codex'
								: 'text-wb-claude'
							: 'text-wb-ink-mute'
					)}
					aria-expanded={tasksOpen}
					onclick={() => (tasksOpen = !tasksOpen)}
				>
					<AgentIcon {agent} class="size-3.5" />
					{chat.runningTasks > 0 ? `${chat.runningTasks} running` : 'Tasks'}
				</button>
			{/if}
			<DropdownMenu.Root>
				<DropdownMenu.Trigger>
					{#snippet child({ props })}
						<button
							{...props}
							type="button"
							class="grid size-6 shrink-0 place-items-center rounded-md text-wb-ink-mute hover:bg-wb-panel2 focus-visible:ring-1 focus-visible:ring-wb-accent focus-visible:outline-none"
							aria-label="Chat options"
						>
							<EllipsisIcon class="size-3.5" />
						</button>
					{/snippet}
				</DropdownMenu.Trigger>
				<DropdownMenu.Content align="end" class="w-44">
					<DropdownMenu.CheckboxItem bind:checked={() => !!prWatch, (on) => void watchPr(on)}>
						Watch PR
					</DropdownMenu.CheckboxItem>
					<DropdownMenu.Separator />
					<DropdownMenu.Item onSelect={() => chat.resyncNow()}>Resync now</DropdownMenu.Item>
					<DropdownMenu.Item onSelect={copyDiagnostics}>Copy diagnostics</DropdownMenu.Item>
				</DropdownMenu.Content>
			</DropdownMenu.Root>
		</div>
	</header>

	<ViewBoundary
		label="chat"
		class="flex-1"
		onerror={(e) => captureViewError('chat', e, chat.trace())}
		onreset={() => chat.resyncNow()}
	>
		<div class="flex min-h-0 flex-1">
			<div class="flex min-h-0 min-w-0 flex-1 flex-col">
				{#if chat.status === 'reconnecting'}
					<div class="reconnect relative h-0.5 shrink-0 overflow-hidden bg-wb-panel2" role="status">
						<span class="sr-only">Reconnecting to {agentLabel}</span>
					</div>
				{/if}

				<div
					{@attach overlayScrollbars()}
					{@attach follow}
					class="min-h-0 flex-1"
					role="log"
					aria-live="polite"
				>
					<ChatTranscript
						{chat}
						cwd={workdir}
						projectName={project.name}
						{onShowTerminal}
						onStarter={(text) => (chat.draft.text = text)}
						class="mx-auto max-w-3xl px-5 py-5"
					/>
				</div>

				<ChatDock
					{chat}
					id="chat-draft-{paneId}"
					accounts={accountHost.claudeAccounts}
					defaultAccountName={accountHost.defaultAccountName}
					answerHint="Answer {agentLabel} above first"
					{onShowTerminal}
					onResume={() => (resumeOpen = true)}
					onThread={(id, label) => {
						if (workspace)
							workspaceStore.resumeAISession(workspace.id, id, label, 'codex', undefined, 'chat');
					}}
					class="mx-auto w-full max-w-3xl shrink-0 px-5 pb-4"
				>
					{#snippet popover()}
						{#if resumeOpen}
							<ChatResumePicker
								{agent}
								load={earlierSessions}
								onPick={resume}
								onClose={() => (resumeOpen = false)}
							/>
						{/if}
					{/snippet}
				</ChatDock>
			</div>
			{#if tasks.length > 0 && wide}
				<!-- The saved width is shared by every pane; a narrower pane keeps half for the chat. -->
				<div class="relative flex max-w-1/2 shrink-0" style:width="{tasksPanelWidth.width}px">
					<PanelResizeHandle size={tasksPanelWidth} label="Resize agents and tasks panel" />
					<ChatTasks
						{agent}
						{tasks}
						seenAt={chat.seenAt}
						cwd={workdir}
						fetchOutput={(id) => chat.taskOutput(id)}
						fetchTranscript={(id) => chat.taskTranscript(id)}
						class="w-full"
					/>
				</div>
			{/if}
		</div>
	</ViewBoundary>

	{#if artifactsOpen && artifacts.length > 0}
		<div class="absolute inset-y-0 right-0 z-30 flex shadow-2xl">
			<ChatArtifacts {artifacts} onClose={() => (artifactsOpen = false)} />
		</div>
	{/if}

	{#if tasksOpen && tasks.length > 0 && !wide}
		<div class="absolute inset-y-0 right-0 z-20 flex shadow-2xl">
			<ChatTasks
				{agent}
				{tasks}
				seenAt={chat.seenAt}
				cwd={workdir}
				fetchOutput={(id) => chat.taskOutput(id)}
				fetchTranscript={(id) => chat.taskTranscript(id)}
				onClose={() => (tasksOpen = false)}
			/>
		</div>
	{/if}
</div>

<style>
	.reconnect::after {
		content: '';
		position: absolute;
		inset: 0;
		width: 30%;
		background: var(--wb-warn);
		animation: travel 1.2s ease-in-out infinite;
	}
	@keyframes travel {
		from {
			transform: translateX(-100%);
		}
		to {
			transform: translateX(340%);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.reconnect::after {
			animation: none;
		}
	}
</style>
