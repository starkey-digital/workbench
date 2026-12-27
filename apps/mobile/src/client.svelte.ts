import { agentClient, agentName, commandTabLabel } from '@workbench/chat-ui';
import { ControlPlaneStore, HostUpdate } from '@workbench/control-plane-ui';
import { SvelteMap } from 'svelte/reactivity';
import { setExtendedDiagnostics } from '@workbench/telemetry';
import { filesClient } from '@workbench/files-ui';
import { createHttpTransport, type OpenEventSource } from '@workbench/transport';
import type {
	AgentKind,
	ApprovalDecision,
	ClaudeAccount,
	PaneKind,
	ServerWorkspace,
	WorkbenchSettings,
	WorkspaceCommand,
	WorkspacePane
} from '@workbench/types';
import { defaultAccountName, paneNotices } from '@workbench/types';
import { errorText } from './error-text.ts';
import { pathKey } from './home-format.ts';
import { hostOf, normalizeUrl, SavedMachines } from './machines.svelte.ts';
import { HomeView } from './home-view.svelte.ts';
import { findPane, paneEntries, paneTitle, type PaneEntry } from './panes.ts';
import { PaneScreens } from './pane-screens.svelte.ts';
import { MobileFiles } from './mobile-files.svelte.ts';
import { MobileSentry } from './mobile-sentry.svelte.ts';
import { PairingScan, type QrScanner } from './qr-scan.svelte.ts';
import { WorkspaceRemote } from './remote.svelte.ts';
import { verifyServer } from './server-check.ts';
import { lsGet, lsSet } from './storage.ts';
import { ProjectPrefs } from './project-prefs.svelte.ts';
import { Drafts } from './drafts.svelte';
import { SessionNotifications, type NotificationSession } from './session-notifications.svelte';
import { ProjectReview, type ReviewFolder } from './project-review.svelte';
import type { ChatRef, ClaudeView } from './types.ts';

const LS_VIEW = 'wb.claudeView';
/** While a host restarts into its update, check when it is back. */
const UPDATE_CHECK_MS = 4000;
/** How long an approval answered from Home stays disabled waiting for the host to clear it. */
export const ANSWER_HOLD_MS = 15_000;

export type Folder = Pick<ReviewFolder, 'projectPath' | 'worktreePath'>;

/**
 * The phone is a remote for the connected machine's workspaces: it renders
 * them from the host and sends commands; every process lives on the host. Kept
 * out of the components so it can be unit-tested.
 */
export class MobileClient {
	readonly machines = new SavedMachines();
	readonly notifications = new SessionNotifications();
	/** The connect form's fields (they show the last connected machine). */
	url = $state(this.machines.active?.url ?? '');
	token = $state(this.machines.active?.token ?? '');
	nickname = $state('');
	/** The server every request goes to; null while disconnected. */
	connection = $state<{ url: string; token: string } | null>(null);
	store = $state<ControlPlaneStore | null>(null);
	/** The connected machine's workspaces; null while disconnected. */
	remote = $state.raw<WorkspaceRemote | null>(null);
	drafts = new Drafts('disconnected');
	projectPrefs = $state.raw(new ProjectPrefs('disconnected'));
	accounts = $state<Pick<ClaudeAccount, 'id' | 'name'>[]>([]);
	/** What the machine calls its default `~/.claude` account. */
	defaultAccountName = $state(defaultAccountName(null));
	/** The host's active account (absent: the default login); a project's own default still wins. */
	accountId = $state<string | undefined>(undefined);
	/** The connected host's version and update; null while disconnected. */
	hostUpdate = $state.raw<HostUpdate | null>(null);
	/** The connected host's Sentry issues; null while disconnected. */
	sentry = $state.raw<MobileSentry | null>(null);
	connecting = $state(false);
	/** The saved machine a connect is in flight to (null for one not saved yet). */
	connectingTo = $state<string | null>(null);
	connectError = $state<string | null>(null);
	/** The connected machine's id (null while disconnected). */
	machineId = $state<string | null>(null);
	defaultView = $state<ClaudeView>(lsGet(LS_VIEW) === 'terminal' ? 'terminal' : 'chat');
	/** Why the last action failed; shown on whichever screen is up. */
	notice = $state<string | null>(null);
	/** The open screen and a start in flight; it closes when its pane leaves the host's model. */
	screens = $state.raw(this.newScreens());
	/** Home's search, open project and scroll on this machine; kept while a pane's screen is up. */
	home = $state.raw(new HomeView());
	/** Approvals answered from Home, by request id, until the host clears them (or `ANSWER_HOLD_MS`). */
	readonly answering = new SvelteMap<string, ApprovalDecision>();
	/** The hold timers behind `answering`; not reactive. */
	private answerHolds: Record<string, ReturnType<typeof setTimeout>> = {};
	private controlPlane: ReturnType<typeof createHttpTransport> | null = null;
	/** Spawn notices already shown, by pane and spawn. */
	private shownNotices: Record<string, true> = {};

	readonly agents = agentClient(() => this.endpoint());
	readonly filesApi = filesClient(() => this.endpoint());
	/** The Files screen, over whatever else shows. */
	files = $state.raw<MobileFiles | null>(null);
	machine = $derived(this.machines.list.find((m) => m.id === this.machineId) ?? null);
	panes = $derived(paneEntries(this.remote?.workspaces ?? []));
	activePane = $derived(this.panes.find((e) => e.pane.id === this.screens.openPaneId) ?? null);
	online = $derived(this.remote?.online ?? true);

	private readonly pairing: PairingScan;
	private readonly openEventSource?: OpenEventSource;
	/** A URL that is already a complete origin (saved, or from a pairing code): never re-normalised. */
	private exactUrl: string | null;
	/** Bumped whenever the connection goes; a response for an older connection is dropped. */
	private generation = 0;
	/** Bumped on every connect attempt; a newer attempt, a disconnect or forgetting its machine supersedes it. */
	private attempt = 0;
	/** Whether the app is in front: the host's model is followed only then. */
	private visible = !document.hidden;
	/** Bumped by each account switch; an account read started before one doesn't undo it. */
	private accountSwitches = 0;

	constructor(scanner?: QrScanner, openEventSource?: OpenEventSource) {
		this.pairing = new PairingScan(scanner);
		this.openEventSource = openEventSource;
		this.exactUrl = this.url || null;
	}

	/** Switch the host's active account, as the desktop's switcher does. */
	async setAccount(id: string): Promise<void> {
		this.accountSwitches++;
		try {
			await this.controlPlane?.invoke('set_active_claude_account', { id: id || null });
			this.accountId = id || undefined;
		} catch (e) {
			this.notice = `Couldn't switch the account: ${errorText(e)}`;
		}
	}

	/** The host's accounts. Re-read on wake and when a picker opens: the host can add one any time. */
	async loadAccounts(): Promise<void> {
		const live = this.live();
		const switches = this.accountSwitches;
		try {
			const settings = (await this.controlPlane?.invoke(
				'load_workbench_settings',
				undefined
			)) as WorkbenchSettings | null;
			if (!live()) return;
			setExtendedDiagnostics(!!settings?.extendedDiagnostics);
			this.accounts = (settings?.claudeAccounts ?? []).map(({ id, name }) => ({ id, name }));
			this.defaultAccountName = defaultAccountName(settings);
			// Read before a switch on this phone: its active account is older than the switch.
			if (switches !== this.accountSwitches) return;
			const active = settings?.activeClaudeAccount;
			this.accountId = this.accounts.some((a) => a.id === active)
				? (active ?? undefined)
				: undefined;
		} catch {
			/* Older servers still support the default account; a failed re-read keeps what was read. */
		}
	}

	review(folder: ReviewFolder): ProjectReview {
		if (!this.controlPlane) throw new Error('Connect to a machine first');
		return new ProjectReview(this.controlPlane, folder);
	}

	/** Whether a machine was saved as active (auto-reconnect on launch). */
	get hasSavedServer(): boolean {
		return !!this.machines.active;
	}

	/** True while the connection it was taken on is still the current one. */
	private live(): () => boolean {
		const generation = this.generation;
		return () => generation === this.generation;
	}

	/** Connect to the form's server; on success it is saved and active. */
	connect(): Promise<void> {
		// Only hand-typed input gets a scheme and the default port added: a scanned
		// `https://box.ts.net` must not become `https://box.ts.net:4317`.
		return this.open(this.url, this.token, this.url === this.exactUrl, this.nickname);
	}

	/** Switch to a saved machine. The current connection stays until the new one has answered. */
	async switchTo(id: string): Promise<void> {
		const machine = this.machines.list.find((m) => m.id === id);
		if (machine) await this.open(machine.url, machine.token, true);
	}

	/**
	 * Verify a server (health + token), then replace the current connection with
	 * it. A failure leaves the current connection as it was.
	 */
	private async open(
		rawUrl: string,
		rawToken: string,
		exact: boolean,
		nickname = ''
	): Promise<void> {
		const attempt = ++this.attempt;
		const superseded = () => attempt !== this.attempt;
		const base = exact ? rawUrl : normalizeUrl(rawUrl);
		const token = rawToken.trim();
		const saved = this.machines.find(base, token);
		this.connectingTo = saved?.id ?? null;
		this.connecting = true;
		this.connectError = null;
		try {
			if (!base) throw new Error('enter a server address');
			// Every Workbench server requires a token (see Settings → Server mode).
			if (!token) throw new Error('enter the server token');
			await verifyServer(base, token);
			if (superseded()) return;
			const next = new ControlPlaneStore(createHttpTransport({ baseUrl: base, token }));
			await next.refresh();
			if (superseded()) return;

			this.teardown();
			const machine = this.machines.save(base, token, nickname);
			this.nickname = '';
			this.url = base;
			this.exactUrl = base;
			this.token = token;
			this.connection = { url: base, token };
			this.machineId = machine.id;
			this.drafts = new Drafts(machine.id);
			this.projectPrefs = new ProjectPrefs(machine.id);
			const controlPlane = createHttpTransport({
				baseUrl: base,
				token,
				openEventSource: this.openEventSource
			});
			this.controlPlane = controlPlane;
			this.store = next;
			this.hostUpdate = new HostUpdate(controlPlane);
			void this.hostUpdate.check();
			const live = this.live();
			this.sentry = new MobileSentry(controlPlane, {
				store: next,
				start: async (projectPath, label, prompt) => {
					if (live()) await this.newSession('claude', { projectPath }, { label, prompt });
				},
				notify: (text) => {
					if (live()) this.notice = text;
				}
			});
			this.loadSentry();
			const remote = new WorkspaceRemote(controlPlane);
			this.remote = remote;
			remote.onChange = () => {
				this.screens.reconcile();
				this.showNotices(remote.workspaces);
			};
			remote.follow(this.visible);
			// Off until this host says otherwise: another host's opt-in isn't this one's.
			setExtendedDiagnostics(false);
			await this.loadAccounts();
		} catch (e) {
			if (superseded()) return;
			if (this.store)
				this.notice = `Couldn't switch to ${saved?.name ?? hostOf(base)}: ${errorText(e)}`;
			else this.connectError = saved ? `${saved.name}: ${errorText(e)}` : errorText(e);
		} finally {
			if (!superseded()) this.endConnecting();
		}
	}

	/** Quiet: an older host has no Sentry routes, and one that didn't answer is asked again on wake. */
	private loadSentry(): void {
		this.sentry?.load().catch(() => {});
	}

	/** Each spawn's notice (a prompt the host's shell couldn't take), once. */
	private showNotices(workspaces: ServerWorkspace[]): void {
		for (const { key, notice } of paneNotices(workspaces)) {
			if (key in this.shownNotices) continue;
			this.shownNotices[key] = true;
			this.notice = notice;
		}
	}

	private endConnecting(): void {
		this.connecting = false;
		this.connectingTo = null;
	}

	/** Leave the current machine for an empty connect form (scan or type a new one). */
	addMachine(): void {
		this.disconnect();
		this.url = '';
		this.token = '';
		this.nickname = '';
		this.exactUrl = null;
	}

	/** Forget a saved machine; forgetting the connected one returns to the connect form. */
	forget(id: string): void {
		if (id === this.connectingTo) {
			this.attempt++;
			this.endConnecting();
		}
		const current = id === this.machineId;
		this.machines.remove(id);
		if (current) this.addMachine();
	}

	/** Scan the desktop's pairing QR code, then connect to (and save) that machine. */
	async scanAndConnect(): Promise<void> {
		this.connectError = null;
		try {
			const pairing = await this.pairing.scan();
			if (!pairing) return;
			this.url = pairing.url;
			this.exactUrl = pairing.url;
			this.token = pairing.token;
			await this.connect();
		} catch (e) {
			this.connectError = errorText(e);
		}
	}

	get scanning(): boolean {
		return this.pairing.scanning;
	}

	/** Overlay Cancel / Android back. */
	cancelScan = (): Promise<void> => this.pairing.cancel();

	/**
	 * Open the Files screen on a folder of the host, at `path` (absolute, or
	 * relative to the folder) when given. `false`: the path is outside it.
	 */
	openFiles(
		folder: { projectPath: string; worktreePath?: string; name: string },
		path?: string,
		line?: number
	): boolean {
		const target = folder.worktreePath
			? { projectPath: folder.projectPath, worktreePath: folder.worktreePath }
			: { projectPath: folder.projectPath };
		const screen = new MobileFiles(this.filesApi, target, folder.name);
		if (path && !screen.open(path, line)) return false;
		this.files = screen;
		return true;
	}

	closeFiles = (): void => {
		this.files = null;
	};

	private endpoint() {
		return { baseUrl: this.connection?.url ?? '', token: this.connection?.token ?? '' };
	}

	/** Close the connection (and any connect in flight). */
	disconnect(): void {
		this.attempt++;
		this.endConnecting();
		this.connectError = null;
		this.teardown();
	}

	/** Drop the connection: every screen of it goes, and late responses for it are dropped. */
	private teardown(): void {
		this.generation++;
		this.remote?.dispose();
		this.remote = null;
		this.store = null;
		this.connection = null;
		this.controlPlane = null;
		this.hostUpdate = null;
		this.sentry?.dispose();
		this.sentry = null;
		this.accounts = [];
		this.defaultAccountName = defaultAccountName(null);
		this.accountId = undefined;
		this.machineId = null;
		this.projectPrefs = new ProjectPrefs('disconnected');
		this.screens.close();
		this.screens = this.newScreens();
		this.files = null;
		this.notice = null;
		this.home = new HomeView();
		for (const hold of Object.values(this.answerHolds)) clearTimeout(hold);
		this.answerHolds = {};
		this.answering.clear();
	}

	setDefaultView(view: ClaudeView): void {
		this.defaultView = view;
		lsSet(LS_VIEW, view);
	}

	/**
	 * Follow the host while the app is in front, and catch up as soon as it
	 * comes back from the lock screen. Returns a stop function.
	 */
	watch(): () => void {
		this.remote?.follow(this.visible);
		const timer = setInterval(() => {
			// The host is restarting into its update: its first answer ends "Updating host…".
			if (!document.hidden && this.hostUpdate?.updating) void this.hostUpdate.check();
		}, UPDATE_CHECK_MS);
		const wake = () => {
			this.visible = !document.hidden;
			this.remote?.follow(this.visible);
			if (this.visible) {
				void this.store?.refresh();
				void this.hostUpdate?.check();
				void this.loadAccounts();
				this.loadSentry();
			}
		};
		document.addEventListener('visibilitychange', wake);
		return () => {
			clearInterval(timer);
			document.removeEventListener('visibilitychange', wake);
			this.remote?.follow(false);
		};
	}

	/** Send a command; a refusal or failure shows as a notice and resolves null. */
	private async send(cmd: WorkspaceCommand, failure: string) {
		const live = this.live();
		const remote = this.remote;
		if (!remote) return null;
		this.notice = null;
		try {
			const result = await remote.command(cmd);
			return live() ? result : null;
		} catch (e) {
			if (live()) this.notice = `${failure}: ${errorText(e)}`;
			return null;
		}
	}

	/** A new session in a folder; it opens here as a tab on the host, too. */
	start = (kind: PaneKind, folder: Folder, view?: ClaudeView) =>
		this.newSession(kind, folder, {}, view);

	/** Continue a past conversation (the history sheet). A pane already running it is reused. */
	resume(kind: AgentKind, folder: Folder, sessionId: string, accountId?: string): Promise<void> {
		return this.newSession(kind, folder, { resume: sessionId, accountId });
	}

	/** A command the chat hands over: a new terminal in the pane's workspace, opened here. */
	async runCommand(workspaceId: string, command: string): Promise<void> {
		if (!this.remote || !this.screens.begin('shell')) return;
		const screens = this.screens;
		const result = await this.send(
			{ type: 'newSession', workspaceId, kind: 'shell', label: commandTabLabel(command), command },
			"Couldn't open a terminal"
		);
		screens.started(result?.paneId);
	}

	private async newSession(
		kind: PaneKind,
		{ projectPath, worktreePath }: Folder,
		opts: { resume?: string; accountId?: string; label?: string; prompt?: string },
		view?: ClaudeView
	): Promise<void> {
		if (!this.remote || !this.screens.begin(kind)) return;
		const screens = this.screens;
		const project = this.store?.projects.find((p) => p.path === projectPath);
		const branch = worktreePath
			? this.store?.worktrees[projectPath]?.find((w) => w.path === worktreePath)?.branch
			: undefined;
		// A new session's account is the host's to pick; a resume keeps its own.
		const accountId = kind === 'claude' ? opts.accountId : undefined;
		const result = await this.send(
			{
				type: 'newSession',
				projectPath,
				...(worktreePath ? { worktreePath } : {}),
				...(project ? { projectName: project.name } : {}),
				...(branch ? { branch } : {}),
				kind,
				...(opts.resume ? { resume: opts.resume } : {}),
				...(opts.label ? { label: opts.label } : {}),
				...(opts.prompt ? { prompt: opts.prompt } : {}),
				...(accountId ? { accountId } : {}),
				...(kind === 'codex' ? { codexMode: 'appServer' as const } : {})
			},
			kind === 'shell' ? "Couldn't open a terminal" : `Couldn't start ${agentName(kind)}`
		);
		screens.started(result?.paneId, view);
	}

	private newScreens(): PaneScreens {
		return new PaneScreens(
			() => this.panes,
			() => (this.notice = 'The new session did not show up on the host in time.')
		);
	}

	/** Show a pane's screen; `view` picks Chat or Terminal for a Claude pane. */
	openPane(paneId: string, view?: ClaudeView): void {
		this.notice = null;
		this.screens.open(paneId, view);
	}

	/** Back: navigation only. The session keeps running on the host. */
	closeScreen = (): void => this.screens.close();

	/** What the phone shows for a pane: Claude per the phone's pick, Codex by its process. */
	paneView = (pane: WorkspacePane): ClaudeView => this.screens.paneView(pane, this.defaultView);

	setView(paneId: string, view: ClaudeView): void {
		this.notice = null;
		this.screens.setView(paneId, view);
	}

	/** End: the pane goes on every device, like the desktop's ×; its screen closes when it leaves. */
	endPane = (paneId: string) =>
		this.send({ type: 'closePane', paneId }, "Couldn't end the session");

	/** Have the session told when its branch's PR needs work, or stop. */
	watchPr = (paneId: string, on: boolean) =>
		this.send({ type: 'watchPr', paneId, on }, "Couldn't change the PR watch");

	/** Closes a workspace on every device, ending each session in it. */
	closeWorkspace = (workspaceId: string) =>
		this.send({ type: 'closeWorkspace', workspaceId }, "Couldn't close the workspace");

	/** The host's workspaces open in a worktree (paths compared as `pathKey`s: git and the host
	 *  can spell one folder differently). */
	workspacesIn(worktreePath: string): ServerWorkspace[] {
		const key = pathKey(worktreePath);
		return (this.remote?.workspaces ?? []).filter(
			(w) => w.worktreePath !== undefined && pathKey(w.worktreePath) === key
		);
	}

	/** Sessions open in a worktree: what removing it ends. */
	sessionsIn = (worktreePath: string): number =>
		this.workspacesIn(worktreePath).reduce(
			(n, w) => n + w.tabs.reduce((m, t) => m + t.panes.length, 0),
			0
		);

	/** After a worktree is removed: its sessions can't outlive their folder. False when one
	 *  wouldn't close (the notice says why), so the caller can offer to try again. */
	async closeWorktreeWorkspaces(worktreePath: string): Promise<boolean> {
		const results = await Promise.all(
			this.workspacesIn(worktreePath).map((w) => this.closeWorkspace(w.id))
		);
		return results.every((r) => r !== null);
	}

	canRestart = (pane: WorkspacePane): boolean => pane.kind !== 'shell';

	restart = (tabId: string) =>
		this.send({ type: 'restart', tabId }, "Couldn't restart the session");

	trustFolder = (paneId: string) =>
		this.send({ type: 'trustFolder', paneId }, "Couldn't trust the folder");

	chatRef(entry: PaneEntry): ChatRef {
		const { workspace, pane } = entry;
		return {
			sessionId: pane.sessionId ?? '',
			...(pane.kind === 'codex' ? { agent: 'codex' as const } : {}),
			projectPath: workspace.projectPath,
			...(workspace.worktreePath ? { worktreePath: workspace.worktreePath } : {}),
			name: paneTitle(entry),
			...(pane.accountId ? { claudeAccountId: pane.accountId } : {})
		};
	}

	/** A notification opens the pane that runs its session; it never starts one. */
	async openNotification(chat: NotificationSession): Promise<void> {
		const live = this.live();
		const remote = this.remote;
		if (!remote) return;
		const find = () =>
			findPane(this.panes, {
				sessionId: chat.sessionId,
				terminalId: chat.terminalOnly ? chat.terminalId : null
			});
		// A just-switched machine may not have shown its workspaces yet.
		if (!find()) {
			await remote.refresh();
			if (!live()) return;
		}
		const found = find();
		if (!found) {
			this.screens.close();
			this.notice = chat.terminalOnly
				? 'This Codex terminal is available on the desktop.'
				: 'That session is no longer running.';
			return;
		}
		this.openPane(found.pane.id, chat.terminalOnly ? 'terminal' : 'chat');
	}

	/** Answer an approval from the home screen, without opening the chat. */
	async answer(sessionId: string, requestId: string, decision: ApprovalDecision): Promise<void> {
		if (this.answering.has(requestId)) return;
		const live = this.live();
		const kind = findPane(this.panes, { sessionId })?.pane.kind;
		this.notice = null;
		this.answering.set(requestId, decision);
		try {
			await this.agents.send(sessionId, { t: 'approve', requestId, decision });
		} catch (e) {
			if (!live()) return;
			this.answering.delete(requestId);
			this.notice = `Couldn't answer ${agentName(kind === 'codex' ? 'codex' : 'claude')}: ${errorText(e)}`;
			return;
		}
		if (!live()) return;
		// The card leaves when the host clears the request; if it never does, let it be answered again.
		const hold = setTimeout(() => {
			delete this.answerHolds[requestId];
			this.answering.delete(requestId);
		}, ANSWER_HOLD_MS);
		this.answerHolds[requestId] = hold;
	}

	/** Reload the projects, the workspaces, the host's update and its Sentry accounts. */
	refreshAll(): void {
		void this.store?.refresh();
		void this.remote?.refresh();
		void this.loadAccounts();
		void this.hostUpdate?.check();
		this.loadSentry();
	}
}
