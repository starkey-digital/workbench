<script lang="ts">
	import { log } from '$lib/log';
	import { setExtendedDiagnostics } from '@workbench/telemetry';
	import ActivityRail from '$features/chrome/ActivityRail.svelte';
	import StatusBar from '$features/chrome/StatusBar.svelte';
	import IntegrationApprovalDialog from '$components/IntegrationApprovalDialog.svelte';
	import ProjectManager from '$features/projects/ProjectManager.svelte';
	import { ProjectManagerStore } from '$features/projects/project-manager.svelte';
	import ProjectSidebar from '$features/projects/ProjectSidebar.svelte';
	import RemoteInstanceSidebar from '$features/instances/RemoteInstanceSidebar.svelte';
	import ConnectInstanceDialog from '$features/instances/ConnectInstanceDialog.svelte';
	import { InstancesStore, type RemoteInstance } from '$features/instances/instances.svelte';
	import RemoteWorkspaceArea from '$features/instances/RemoteWorkspaceArea.svelte';
	import { loopbackWorkbench } from '$features/chat/agent-api';
	import { EditorStore } from '$features/editor/editor.svelte';
	import RightSidebar from '$features/sidebar/RightSidebar.svelte';
	import RemoteRightSidebar from '$features/instances/RemoteRightSidebar.svelte';
	import SentryPage from '$features/sentry/SentryPage.svelte';
	import { SentryStore } from '$features/sentry/sentry.svelte';
	import WorkspaceArea from '$features/workspaces/WorkspaceArea.svelte';
	import WorktreeManager from '$features/worktrees/WorktreeManager.svelte';
	import { WorktreeManagerStore } from '$features/worktrees/worktree-manager.svelte';
	import * as Resizable from '@workbench/ui/resizable';
	import * as Tooltip from '@workbench/ui/tooltip';
	import UpdateDialog from '$components/UpdateDialog.svelte';
	import { ClaudeSettingsStore } from '$stores/claude-settings.svelte';
	import { ClaudeSessionStore } from '$stores/claudeSessions.svelte';
	import { IntegrationApprovalStore } from '$stores/integration-approval.svelte';
	import {
		setClaudeSessionStore,
		setClaudeSettingsStore,
		setGitHubStore,
		setGitStore,
		setIntegrationApprovalStore,
		setInstancesStore,
		setProjectManager,
		setProjectStore,
		setSentryStore,
		setSidebarStore,
		setTrelloStore,
		setUpdaterStore,
		setWorkbenchSettingsStore,
		setWorktreeManager,
		setEditorStore,
		setWorkbenchServer,
		setWorkspaceStore
	} from '$stores/context';
	import { GitHubStore } from '$stores/github.svelte';
	import { NotificationStore } from '$stores/notifications.svelte';
	import { TrelloStore } from '$stores/trello.svelte';
	import { UpdaterStore } from '$stores/updater.svelte';
	import { GitStore } from '$stores/git.svelte';
	import { SidebarStore } from '$stores/sidebar.svelte';
	import { openSettingsWindow } from '$lib/utils/settings-window';
	import { WorkbenchSettingsStore } from '$stores/workbench-settings.svelte';
	import { ProjectStore } from '$stores/projects.svelte';
	import { WorkspaceStore } from '$stores/workspaces.svelte';
	import { invoke } from '@tauri-apps/api/core';
	import { listen } from '@tauri-apps/api/event';
	import { getCurrentWindow } from '@tauri-apps/api/window';
	import { startServer } from '$lib/server-mode';
	import { onDestroy, onMount } from 'svelte';
	import { watch } from 'runed';
	import { themePrefs } from '@workbench/chat-ui';
	import { Toaster, toast } from 'svelte-sonner';
	import { attempt } from '$lib/utils/attempt';

	const workbenchSettingsStore = setWorkbenchSettingsStore(new WorkbenchSettingsStore());
	const gitStore = setGitStore(new GitStore());
	const workspaceStore = setWorkspaceStore(new WorkspaceStore());
	const projectStore = setProjectStore(new ProjectStore(workspaceStore));
	const integrationApprovalStore = setIntegrationApprovalStore(new IntegrationApprovalStore());
	const claudeSessionStore = setClaudeSessionStore(
		new ClaudeSessionStore(workspaceStore, projectStore, integrationApprovalStore)
	);
	const githubStore = setGitHubStore(new GitHubStore());
	setClaudeSettingsStore(new ClaudeSettingsStore());
	setUpdaterStore(new UpdaterStore());
	setProjectManager(new ProjectManagerStore(projectStore, gitStore));
	const trelloStore = setTrelloStore(new TrelloStore());
	setWorktreeManager(
		new WorktreeManagerStore(projectStore, workspaceStore, gitStore, githubStore, trelloStore)
	);
	const sidebarStore = setSidebarStore(new SidebarStore());
	const instancesStore = setInstancesStore(new InstancesStore());
	const sentryStore = setSentryStore(
		new SentryStore({
			projects: projectStore,
			workspaces: workspaceStore,
			instances: instancesStore,
			sessions: claudeSessionStore
		})
	);
	setWorkbenchServer(loopbackWorkbench);
	setEditorStore(new EditorStore(loopbackWorkbench.address, 'workbench.editor', workspaceStore));
	/** The remote server the main area shows, or none for this machine's. */
	const remote = $derived(instancesStore.activeIsLocal ? undefined : instancesStore.activeRemote);
	const showRightSidebar = $derived(
		!sentryStore.open && (!!remote || workspaceStore.workspaces.length > 0)
	);
	new NotificationStore(workspaceStore, claudeSessionStore);

	let sidebarCollapsed = $state(false);
	let sidebarPane = $state<ReturnType<typeof Resizable.Pane> | null>(null);
	let githubSidebarPane = $state<ReturnType<typeof Resizable.Pane> | null>(null);
	let connectOpen = $state(false);
	let connectEditing = $state<RemoteInstance | null>(null);
	function openConnect(remote?: RemoteInstance) {
		connectEditing = remote ?? null;
		connectOpen = true;
	}

	/** Open (or focus) settings in its own OS window, seeded with the active project. */
	function openSettings() {
		void openSettingsWindow(
			workspaceStore.activeProjectPath,
			workbenchSettingsStore.settingsWindowBounds
		);
	}

	function toggleSidebar() {
		if (sidebarCollapsed) {
			sidebarPane?.expand();
		} else {
			sidebarPane?.collapse();
		}
	}

	listen('menu:open-settings', () => {
		openSettings();
	});

	// Ctrl+, without the macOS app menu (where Cmd+, is its accelerator).
	function settingsShortcut(e: KeyboardEvent) {
		if (e.ctrlKey && !e.metaKey && !e.altKey && e.key === ',') {
			e.preventDefault();
			openSettings();
		}
	}

	// The settings window persists changes to disk in its own webview; reload the
	// live-bound stores here so accent, sidebar toggles, and integrations update.
	listen('settings:changed', () => {
		void attempt('reload settings', async () => {
			await workbenchSettingsStore.load();
			await loadTrello();
		});
	});

	// The phone added, edited or removed a project through the server.
	listen('projects:changed', () => {
		void attempt('reload projects', async () => {
			const added = await projectStore.reload();
			await Promise.all([
				gitStore.refreshAll(added),
				...added.map((path) => trelloStore.loadProjectConfig(path))
			]);
		});
	});

	async function loadTrello() {
		await trelloStore.loadCredentials();
		await Promise.all(projectStore.projects.map((p) => trelloStore.loadProjectConfig(p.path)));
	}

	// Apply selected accent preset to the document root (drives CSS-var presets).
	// watch() tracks only accentColor and runs the DOM write untracked.
	watch(
		() => workbenchSettingsStore.accentColor,
		(accent) => document.documentElement.setAttribute('data-accent', accent)
	);
	watch(() => workbenchSettingsStore.extendedDiagnostics, setExtendedDiagnostics);

	// Update macOS dock badge with count of sessions awaiting user input
	watch(
		() => claudeSessionStore.panesAwaitingInput.size,
		(count) => {
			// Unsupported (and rejected) on Windows: the badge is best-effort.
			getCurrentWindow()
				.setBadgeCount(count > 0 ? count : undefined)
				.catch(() => {});
		}
	);

	// Sync tracked projects for backend GitHub polling
	watch(
		() => [githubStore.ghAvailable, githubStore.trackedProjectPaths],
		() => {
			void githubStore.syncTrackedProjects();
		}
	);

	// Refresh git/GitHub data when switching workspaces (throttled to 2s)
	let lastSwitchRefresh = 0;
	workspaceStore.onWorkspaceSwitch((projectPath) => {
		const now = Date.now();
		if (now - lastSwitchRefresh < 2000) return;
		lastSwitchRefresh = now;
		void gitStore.refreshGitState(projectPath);
		void githubStore.refreshProject(projectPath);
	});

	// Sync sidebarStore.open → pane expand/collapse (imperative DOM API).
	// The pane stays mounted, collapsed while it doesn't apply: adding or removing a
	// pane makes paneforge reset every pane to its defaultSize.
	watch(
		() => [sidebarStore.open, githubSidebarPane, showRightSidebar] as const,
		([open, pane, show]) => {
			if (open && show) {
				pane?.expand();
			} else {
				pane?.collapse();
			}
		}
	);

	// Register check completion toast handler (non-reactive callback)
	githubStore.onCheckComplete((n) => {
		if (n.bucket === 'pass') {
			toast.success(`${n.name} passed`);
		} else {
			toast.error(`${n.name} failed`);
		}
	});

	// The workspaces are the server's model: a session opened on any device is a tab here.
	onDestroy(() => {
		workspaceStore.dispose();
		sentryStore.dispose();
	});

	// Watch the git state of every open project (worktrees resolve to theirs in Rust).
	// Derived, so an unchanged list doesn't re-sync on every workspace snapshot.
	const gitProjectPaths = $derived(
		workspaceStore.workspaces
			.map((w) => w.projectPath)
			.filter((p, i, all) => all.indexOf(p) === i)
			.sort()
			.join('\n')
	);
	watch(
		() => gitProjectPaths,
		(paths) => {
			void invoke('watch_git_projects', { projectPaths: paths ? paths.split('\n') : [] }).catch(
				(e) => log.warn('App', 'git watch:', e)
			);
		}
	);

	onMount(async () => {
		instancesStore.load();
		// A failed step is shown and boot goes on: the workspaces must still load.
		await Promise.all([
			attempt('load settings', () => workbenchSettingsStore.load()),
			attempt('load projects', () => projectStore.load())
		]);
		await workspaceStore.load();
		// Not while the model isn't saved: an empty model there may hide the person's tabs.
		if (
			workspaceStore.persistence.status === 'ok' &&
			workspaceStore.workspaces.length === 0 &&
			projectStore.projects.length === 1
		) {
			void projectStore.openProject(projectStore.projects[0].path);
		}
		gitStore.refreshAll(projectStore.projects.map((p) => p.path));
		void githubStore.initForProjects(projectStore.projects.map((p) => p.path));
		void sidebarStore.init();
		await attempt('load Trello', loadTrello);
		void attempt('load Sentry', () => sentryStore.load());
		if (workbenchSettingsStore.serverMode) {
			try {
				await startServer(
					workbenchSettingsStore.serverBind,
					workbenchSettingsStore.serverPort,
					await workbenchSettingsStore.ensureServerToken()
				);
			} catch (e) {
				// E.g. port in use, or a saved address this machine no longer has; settings says so too.
				log.warn('ServerMode', 'Server mode failed to start:', e);
			}
		}
	});

	// Native drag-drop is off (tauri.conf.json) so tab reordering gets HTML5 events;
	// without this, a file dropped on the window would navigate the webview to it.
	function blockFileDrop(event: DragEvent) {
		if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
	}
</script>

<svelte:window ondragover={blockFileDrop} ondrop={blockFileDrop} onkeydown={settingsShortcut} />

<Tooltip.Provider>
	<div class="flex h-screen flex-col overflow-hidden bg-background text-foreground">
		<div class="flex min-h-0 flex-1">
			<ActivityRail
				onToggleSidebar={toggleSidebar}
				onOpenSettings={openSettings}
				onOpenRemote={() => openConnect()}
			/>
			<div class="h-full min-w-0 flex-1">
				<Resizable.PaneGroup direction="horizontal" autoSaveId="workbench.main-layout">
					<Resizable.Pane
						bind:this={sidebarPane}
						defaultSize={17}
						minSize={12}
						maxSize={30}
						collapsible
						collapsedSize={3}
						onCollapse={() => (sidebarCollapsed = true)}
						onExpand={() => (sidebarCollapsed = false)}
						class="h-full"
					>
						{#if remote}
							{#key remote}
								<RemoteInstanceSidebar
									instance={remote}
									{sidebarCollapsed}
									onToggleSidebar={toggleSidebar}
									onConnect={openConnect}
								/>
							{/key}
						{:else}
							<ProjectSidebar
								{sidebarCollapsed}
								onToggleSidebar={toggleSidebar}
								onConnect={openConnect}
							/>
						{/if}
					</Resizable.Pane>
					<Resizable.Handle withHandle class="cursor-col-resize" />
					<Resizable.Pane defaultSize={83} minSize={50} class="h-full">
						<main class="flex h-full min-w-0 flex-1 flex-col">
							{#if sentryStore.open}
								<div class="min-h-0 flex-1">
									<SentryPage />
								</div>
							{/if}
							<!-- Hidden, not unmounted: terminals stay attached while a remote or Sentry is shown. -->
							<div
								class={['flex min-h-0 flex-1 flex-col', { hidden: !!remote || sentryStore.open }]}
							>
								<WorkspaceArea
									projectFor={(ws) => projectStore.getByPath(ws.projectPath)}
									shown={!remote && !sentryStore.open}
								/>
							</div>
							{#if remote}
								{#key remote}
									<div class={['flex min-h-0 flex-1 flex-col', { hidden: sentryStore.open }]}>
										<RemoteWorkspaceArea instance={remote} shown={!sentryStore.open} />
									</div>
								{/key}
							{/if}
						</main>
					</Resizable.Pane>
					<Resizable.Handle withHandle class={showRightSidebar ? 'cursor-col-resize' : 'hidden'} />
					<Resizable.Pane
						bind:this={githubSidebarPane}
						defaultSize={0}
						minSize={15}
						maxSize={35}
						collapsible
						collapsedSize={0}
						onCollapse={() => {
							if (showRightSidebar) sidebarStore.open = false;
						}}
						onExpand={() => (sidebarStore.open = true)}
						class="h-full"
					>
						{#if remote}
							{#key remote}
								<RemoteRightSidebar instance={remote} onClose={() => sidebarStore.toggle()} />
							{/key}
						{:else if showRightSidebar}
							<RightSidebar onClose={() => sidebarStore.toggle()} />
						{/if}
					</Resizable.Pane>
				</Resizable.PaneGroup>
			</div>
		</div>
		<StatusBar />
	</div>
</Tooltip.Provider>

<ProjectManager />
<WorktreeManager />
<ConnectInstanceDialog bind:open={connectOpen} bind:editing={connectEditing} />
<IntegrationApprovalDialog />
<UpdateDialog />
<Toaster theme={themePrefs.theme} position="bottom-right" />
