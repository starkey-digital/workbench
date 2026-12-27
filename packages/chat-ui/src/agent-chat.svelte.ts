import type {
	AgentClientMsg,
	CodexAction,
	ChatArtifact,
	AgentKind,
	AgentServerMsg,
	ApprovalDecision,
	CachePolicy,
	ChatFile,
	ChatImage,
	CodexMode,
	EffortLevel,
	ElicitationAction,
	PermissionMode,
	RewindFiles,
	ChatTarget,
	SlashCommand,
	TaskTranscript,
	TranscriptItem,
	TaskInfo,
	TranscriptMeta,
	WorkspacePane
} from '@workbench/types';
import { QUEUED_NUDGE } from '@workbench/types';
import type { AgentApi } from './agent-api';
import {
	activity,
	agentName,
	applyChanges,
	awaitsAnswer,
	chatTitle,
	earlierItems,
	isRunning,
	latestTodos
} from './chat-format';
import type { ElicitationValue } from './elicitation-form';
import { previewUrl } from './attachment-intake';
import { chatArtifacts } from './artifacts';
import { ChatChanges } from './chat-changes.svelte';
import { ChatDraft } from './chat-draft.svelte';
import { codexTaskOutput } from './codex-helpers';
import { settlePending, type PendingPrompt } from './pending';
import { PluginManager } from './plugin-manager.svelte';
import {
	ChatMonitor,
	chatShape,
	type ChatDiagnostic,
	type ChatDiagnostics,
	type ResyncReason,
	type TraceEntry
} from './chat-diagnostics';

/**
 * - `starting`: attaching to the session.
 * - `live`: attached; prompts go straight to the agent.
 * - `reconnecting`: the socket dropped; the agent keeps running server-side.
 * - `exited`: the process ended (crash, `/exit`, server stopped).
 * - `failed`: the session isn't running, so there was nothing to attach to.
 */
export type ChatStatus = 'starting' | 'live' | 'reconnecting' | 'exited' | 'failed';

export type { PendingPrompt } from './pending';

/** First retry after a drop; each failed one doubles it, up to the cap. */
const RECONNECT_MS = 1500;
const MAX_RECONNECT_MS = 30_000;
/** Retries before giving up (about 2.5 min), leaving Restart to the person. */
const MAX_RECONNECT_ATTEMPTS = 8;
/** Retries (about 45s) a relaunching session gets: its new process attaches within 30s. */
const RELAUNCH_ATTEMPTS = 5;
/** How the server closes a socket opened on a session that isn't running. */
const SESSION_GONE = 4404;
/** How often a chat whose pane the host is still starting tries to attach. */
const STARTING_POLL_MS = 1000;
/** Polls (2 min) before a start that never attaches (`claude` failed in a live shell) counts as failed. */
const MAX_STARTING_POLLS = 120;

/** The pane's process as the host's workspace snapshot shows it. */
export type PaneProcess = Pick<WorkspacePane, 'status' | 'generation'>;
/** Hidden this long (a sleeping phone or laptop), the socket may be dead while it still reads open. */
const WAKE_RECONNECT_MS = 10_000;
/** The least time between two `resync`s, so focus flicker doesn't refetch the transcript. */
const RESYNC_MIN_MS = 5_000;
/** How long the `@` menu's file list is reused before it's fetched again. */
const FILES_TTL_MS = 30_000;

export interface TaskOutput {
	text: string;
	/** Total size of the output so far. */
	bytes: number;
}

/** A rewind being set up: `checking` previews the file restore, `working` applies it. */
export interface RewindState {
	messageId: string;
	/** The prompt rewound to; a conversation rewind puts it back in the composer. */
	text: string;
	phase: 'checking' | 'ready' | 'working';
	/** The dry run's answer: which files a code restore would change. */
	files: RewindFiles | null;
	error: string | null;
}

type RewindReply = Extract<AgentServerMsg, { t: 'rewind' }>;

/**
 * One chat view's connection to its Claude or Codex session on a Workbench server.
 * Its deriveds belong to the effect it's made in: one kept past that view's
 * life must be made with `owned`.
 */
export class AgentChat {
	readonly agent: AgentKind;
	items = $state.raw<TranscriptItem[]>([]);
	meta = $state.raw<TranscriptMeta | null>(null);
	// A primitive step between: every meta update replaces the object, which
	// would re-derive `mode` and drop a pick the server hasn't confirmed yet.
	private serverMode = $derived(this.meta?.permissionMode ?? null);
	/** The picker's mode: a pick at once (a restart takes seconds), until the server's moves or refuses it. */
	mode = $derived(this.serverMode);
	/** First item index held; above zero, older history was left out. */
	start = $state(0);
	status = $state<ChatStatus>('starting');
	/** Why the session failed or ended. */
	error = $state<string | null>(null);
	/** A rejected action (bad mode, write failed); cleared on the next success. */
	notice = $state<string | null>(null);
	pending = $state.raw<PendingPrompt[]>([]);
	/** The newest unread message Send now was pressed for: its chip is spent. */
	private sentNowFor = $state<string | null>(null);
	/** When the current turn started (client clock), for the elapsed timer. */
	busySince = $state<number | null>(null);
	/** The session's id, then any new id `/clear` moved it to. The pane follows it. */
	sessionId = $state('');
	/** Slash commands for the composer's `/` menu. */
	commands = $state.raw<SlashCommand[]>([]);
	/** Previews of images sent from here, by the user item that echoed them. */
	imagePreviews = $state.raw<Record<string, string[]>>({});
	/** When each task or running tool was first seen (client clock), for timers. */
	seenAt = $state.raw<Record<string, number>>({});
	delivery = $state<'steer' | 'queue'>('steer');
	historyItems = $state.raw<TranscriptItem[]>([]);
	/** Serialized size of `historyItems`, counted as pages arrive. */
	private historyBytes = 0;
	private historyCursor = $state<string | null | undefined>(undefined);
	private loadingHistory = false;
	onCodexEvent: ((method: string, params: Record<string, unknown>) => void) | null = null;
	private controls = new Map<
		string,
		{
			resolve: (v: unknown) => void;
			reject: (e: Error) => void;
			timer: ReturnType<typeof setTimeout>;
		}
	>();
	private artifactWaiters = new Map<string, (v: ChatArtifact[]) => void>();
	/** The open "Rewind to here" panel, if any. */
	rewind = $state.raw<RewindState | null>(null);
	/** What the server does as the prompt cache nears expiry (Claude only). */
	cachePolicy = $state.raw<CachePolicy>({});

	readonly live = $derived(this.status === 'live');
	/** What the agent is doing now, or the request it waits on. */
	readonly now = $derived(activity(this.items, this.meta));
	/** The oldest approval, question or elicitation still waiting on the person. */
	readonly waiting = $derived(this.items.find(awaitsAnswer) ?? null);
	readonly tasks = $derived(this.meta?.tasks ?? []);
	readonly runningTasks = $derived(this.tasks.filter(isRunning).length);
	/** Stop also ends a Claude chat's background agents (a forked skill's), idle or not. */
	get stoppable(): boolean {
		return (
			this.live &&
			(Boolean(this.meta?.busy) ||
				(this.agent === 'claude' &&
					this.tasks.some((t) => t.kind === 'agent' && t.background && isRunning(t))))
		);
	}
	readonly todos = $derived(latestTodos(this.items));
	readonly artifactList = $derived(chatArtifacts(this.meta?.artifacts));

	private readonly body: ChatTarget;
	private readonly api: AgentApi;
	private ws: WebSocket | null = null;
	private retryTimer: ReturnType<typeof setTimeout> | null = null;
	/** Retries since the last snapshot; sets the next backoff delay. */
	private reconnectAttempts = 0;
	private startingPolls = 0;
	/** `exited` because retries ran out, not because the session ended. */
	private lostConnection = false;
	private disposed = false;
	/** Bumped by every connect; an older one still awaiting the server gives up. */
	private generation = 0;
	/**
	 * Restart of an ended session: the host sends its pane's `restart` command,
	 * then the chat re-attaches once the pane runs again.
	 */
	onRestart: (() => void) | null = null;
	private echoedUsers = new Set<string>();
	/** The Claude login the chat runs under (`undefined`: the default); follows the server's. */
	accountId = $state<string | undefined>(undefined);
	/** The chat moved to another Claude account (from here or another device). */
	onAccount: ((accountId: string | undefined) => void) | null = null;
	/** Callbacks waiting on `output` / `taskOutput` replies; not UI state, so not reactive. */
	private outputWaiters: Record<string, (text: string | null) => void> = {};
	private taskWaiters: Record<string, (out: TaskOutput | null) => void> = {};
	private fileList: { at: number; files: Promise<string[]> } | null = null;
	private pluginManager: { accountId: string | undefined; manager: PluginManager } | null = null;
	private rewindWaiters: Record<string, (reply: RewindReply | null) => void> = {};
	/** Prompts sent from here; the transcript scrolls back to the newest on each. */
	sends = $state(0);
	readonly draft: ChatDraft;
	private hiddenAt = 0;
	/** When the last snapshot came, or a resync was asked for. */
	private resyncedAt = 0;
	private canResync = false;
	private readonly reconnectOnWake: boolean;
	private readonly pane: () => PaneProcess | null | undefined;
	/** The pane's spawn the last snapshot came from; a newer one is a relaunch to wait for. */
	private attachedGeneration: number | undefined;
	/** The server said `replaced`: the session comes back under a new process. */
	private relaunched = false;
	private readonly monitor: ChatMonitor;
	/** Why the snapshot on its way was asked for; it's checked against the chat when it comes. */
	private resyncFor: ResyncReason | null = null;
	/** A resync the throttle held back that can't wait for the chat to be shown again. */
	private owedResync: ReturnType<typeof setTimeout> | null = null;
	/** A conversation rewind cut items here: updates may disagree until the relaunch's snapshot. */
	private cut = false;

	/**
	 * `draft`: hosts that keep the composer beyond this chat pass their own.
	 * `reconnectOnWake`: re-attach when the page shows again after a long sleep
	 * (a phone), since the socket can read open after the server let it go, and
	 * `resync` after a short one.
	 * `pane`: the pane's process from the host's snapshot. A session that isn't
	 * running is waited for only while the pane runs a newer spawn than the one
	 * attached to (a restart from any device); otherwise the chat ends at once.
	 * `report`: drift and unreadable frames, shape only (the host's Sentry).
	 * `breadcrumb`: socket and state events as they happen, shape only.
	 */
	constructor(
		body: ChatTarget,
		api: AgentApi,
		opts: {
			draft?: ChatDraft;
			reconnectOnWake?: boolean;
			pane?: () => PaneProcess | null | undefined;
			report?: (d: ChatDiagnostic) => void;
			breadcrumb?: (agent: AgentKind, entry: TraceEntry) => void;
		} = {}
	) {
		this.pane = opts.pane ?? (() => null);
		this.body = body;
		this.api = api;
		this.agent = body.agent ?? 'claude';
		this.changes = this.makeChanges();
		this.monitor = new ChatMonitor(this.agent, this.onStale, opts.report, opts.breadcrumb);
		this.sessionId = body.sessionId;
		this.accountId = body.claudeAccountId;
		this.draft = opts.draft ?? new ChatDraft();
		this.reconnectOnWake = !!opts.reconnectOnWake && typeof document !== 'undefined';
		if (this.reconnectOnWake) {
			if (document.hidden) this.hiddenAt = Date.now();
			document.addEventListener('visibilitychange', this.onVisibility);
		}
		void this.open();
	}

	/** Busy and silent for a while: ask for a snapshot, unless the quiet is the person's to end. */
	private onStale = (): boolean => {
		if (!this.canResync) return false;
		if (!this.waiting) this.resync('stale');
		return true;
	};

	private onVisibility = () => {
		if (document.hidden) this.hiddenAt = Date.now();
		else if (Date.now() - this.hiddenAt > WAKE_RECONNECT_MS) this.reconnect();
		else this.resync();
	};

	/**
	 * The "Restart" action: an ended session restarts (`onRestart`); otherwise
	 * (out of retries) re-attach.
	 */
	open(): Promise<void> {
		const ended = this.status === 'failed' || (this.status === 'exited' && !this.lostConnection);
		if (ended && this.onRestart) {
			this.onRestart();
			return Promise.resolve();
		}
		return this.attach();
	}

	/** Attach afresh, e.g. once a restarted session runs. */
	attach(): Promise<void> {
		if (this.retryTimer) clearTimeout(this.retryTimer);
		this.ws?.close(); // a Restart must not leave the old socket behind
		this.ws = null;
		this.status = 'starting';
		this.error = null;
		this.reconnectAttempts = 0;
		this.startingPolls = 0;
		this.lostConnection = false;
		return this.connect();
	}

	/**
	 * Open the session's socket by id (the server follows `/clear`'s old ids);
	 * starting and ending it is the host's (its workspace commands).
	 */
	private async connect(): Promise<void> {
		const generation = ++this.generation;
		const stale = () => this.disposed || generation !== this.generation;
		let url: string;
		try {
			url = await this.api.socketUrl(this.sessionId);
		} catch (e) {
			if (stale()) return;
			if (this.status === 'reconnecting') return this.scheduleReconnect();
			this.status = 'failed';
			this.error = e instanceof Error ? e.message : String(e);
			return;
		}
		if (stale()) return;
		const ws = new WebSocket(url);
		this.ws = ws;
		this.monitor.trace('connect', { attempt: this.reconnectAttempts });
		ws.onmessage = (event) => {
			if (this.ws !== ws) return; // a frame still arriving after a Restart closed it
			try {
				this.receive(JSON.parse(String(event.data)) as AgentServerMsg);
			} catch (e) {
				// Possibly half applied: a fresh snapshot puts it right. A parse
				// error quotes the frame, which a console breadcrumb would carry off.
				console.warn('[AgentChat] bad frame', e instanceof SyntaxError ? 'unparseable' : e);
				this.monitor.frameError(e, event.data);
				this.resync('frame-error');
			}
		};
		ws.onclose = (event?: CloseEvent) => {
			if (this.ws !== ws) return; // replaced by a Restart
			this.monitor.trace('close', { code: event?.code ?? null });
			this.monitor.watchBusy(false); // the next snapshot arms it again
			this.ws = null;
			this.resyncFor = null;
			this.rejectControls('Connection lost');
			this.settleRewinds();
			if (this.status === 'exited' || this.status === 'failed') return;
			if (event?.code === SESSION_GONE) this.notRunning();
			// Waking phones lose the network for a moment, and a stalled server
			// times out: retry with backoff.
			else this.scheduleReconnect();
		};
	}

	/** The server has no such session: wait for a relaunch, else it ended. */
	private notRunning(): void {
		const pane = this.pane();
		// Still starting on the host (`claude` booting, its plugin not attached
		// yet): no retry is spent, and a failed start shows as the pane's exit.
		if (
			pane?.status === 'starting' &&
			this.status === 'starting' &&
			this.startingPolls++ < MAX_STARTING_POLLS
		) {
			if (this.retryTimer) clearTimeout(this.retryTimer);
			this.retryTimer = setTimeout(() => void this.connect(), STARTING_POLL_MS);
			return;
		}
		const newer =
			(pane?.status === 'starting' || pane?.status === 'running') &&
			pane.generation > (this.attachedGeneration ?? -1);
		if ((this.relaunched || newer) && this.reconnectAttempts < RELAUNCH_ATTEMPTS)
			return this.scheduleReconnect();
		this.monitor.trace('not-running', { relaunched: this.relaunched });
		this.status = this.status === 'reconnecting' ? 'exited' : 'failed';
		this.error = null;
	}

	private scheduleReconnect(): void {
		if (this.disposed) return;
		if (this.retryTimer) clearTimeout(this.retryTimer);
		if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
			this.status = 'exited';
			this.error = `Lost the connection to ${agentName(this.agent)}. Restart to try again.`;
			this.lostConnection = true;
			this.monitor.trace('gave-up');
			return;
		}
		this.status = 'reconnecting';
		const delay = Math.min(RECONNECT_MS * 2 ** this.reconnectAttempts++, MAX_RECONNECT_MS);
		this.monitor.trace('retry', { delay, attempt: this.reconnectAttempts });
		this.retryTimer = setTimeout(() => void this.connect(), delay);
	}

	receive(msg: AgentServerMsg): void {
		this.monitor.received(msg);
		switch (msg.t) {
			case 'codexResult': {
				const pending = this.controls.get(msg.requestId);
				if (!pending) break;
				clearTimeout(pending.timer);
				this.controls.delete(msg.requestId);
				if (msg.error) {
					this.notice = msg.error;
					pending.reject(new Error(msg.error));
				} else pending.resolve(msg.result);
				break;
			}
			case 'codexEvent':
				this.onCodexEvent?.(msg.method, msg.params);
				break;
			case 'artifacts':
				this.artifactWaiters.get(msg.id)?.(msg.content);
				this.artifactWaiters.delete(msg.id);
				break;
			case 'snapshot': {
				const reason = this.resyncFor;
				this.resyncFor = null;
				// Only a chat that looked fine can show unexplained drift: a misaligned
				// update or a bad frame was traced already. A change still on its way
				// (a turn starting as the pane is shown) isn't drift either.
				const check =
					!msg.inFlight && (reason === 'show' || reason === 'stale' || reason === 'manual');
				if (check && this.status === 'live' && msg.sessionId === this.sessionId)
					this.monitor.checkDrift(reason, this.shape(), chatShape(msg.items, msg.start, msg.meta));
				this.clearOwedResync();
				this.cut = false;
				const earlier = msg.sessionId === this.sessionId ? earlierItems(this.items, msg) : [];
				// `/clear` re-keys to a new, empty transcript. The `/clear` and prompts
				// queued after it echo only in the new one.
				if (msg.sessionId !== this.sessionId) {
					this.historyItems = [];
					this.historyBytes = 0;
					this.historyCursor = undefined;
					this.echoedUsers.clear();
					const clear = this.pending.findIndex((p) => /^\/clear(\s|$)/.test(p.text));
					this.pending = this.pending.slice(clear + 1).map((p) => ({ ...p, after: 0, at: 0 }));
				}
				this.sessionId = msg.sessionId;
				this.items = [...earlier, ...msg.items];
				this.start = msg.start - earlier.length;
				this.canResync = !!msg.resync;
				this.resyncedAt = Date.now();
				this.commands = msg.commands;
				this.cachePolicy = msg.cachePolicy ?? {};
				if (msg.claudeAccountId !== undefined) this.followAccount(msg.claudeAccountId ?? undefined);
				this.setMeta(msg.meta);
				this.status = msg.exited ? 'exited' : 'live';
				this.reconnectAttempts = 0;
				this.startingPolls = 0;
				this.relaunched = false;
				this.attachedGeneration = this.pane()?.generation;
				this.settlePending();
				break;
			}
			case 'update': {
				const { items, aligned } = applyChanges(this.items, this.start, msg.changes);
				this.items = items;
				if (!aligned && !this.cut) {
					this.monitor.trace('misaligned');
					this.resync('misaligned');
				}
				this.markSeen(
					msg.changes.flatMap(([, i]) =>
						i.kind === 'tool' && i.status === 'running' ? [i.id] : []
					)
				);
				// Sent only when it changed (the socket asks for `meta=changed`).
				if (msg.meta) this.setMeta(msg.meta);
				this.notice = null;
				this.settlePending();
				break;
			}
			case 'exit':
				this.rejectControls(`The ${agentName(this.agent)} session ended`);
				this.status = 'exited';
				this.error = msg.message;
				this.pending = [];
				this.busySince = null;
				this.monitor.watchBusy(false);
				this.ws?.close();
				break;
			case 'error':
				this.notice = msg.message;
				// A refused switch puts the server's mode back.
				this.mode = this.serverMode;
				break;
			case 'commands':
				this.commands = msg.commands;
				break;
			case 'cachePolicy':
				this.cachePolicy = msg.policy;
				break;
			case 'output':
				this.outputWaiters[msg.toolId]?.(msg.text);
				delete this.outputWaiters[msg.toolId];
				break;
			case 'taskOutput':
				this.taskWaiters[msg.taskId]?.(
					msg.text === null ? null : { text: msg.text, bytes: msg.bytes ?? msg.text.length }
				);
				delete this.taskWaiters[msg.taskId];
				break;
			case 'rewind':
				this.rewindWaiters[msg.messageId]?.(msg);
				delete this.rewindWaiters[msg.messageId];
				break;
			case 'replaced':
				// A rewind, mode switch or restart relaunches the process under the same id.
				// Mid-relaunch the session isn't running: re-attaching retries until it is.
				this.relaunched = true;
				this.reattach();
				break;
			case 'revoked':
				this.rejectControls('The connection was revoked');
				this.status = 'exited';
				this.error = 'The connection to Workbench was closed.';
				this.monitor.watchBusy(false);
				this.ws?.close();
				break;
		}
	}

	private setMeta(meta: TranscriptMeta): void {
		if (meta.busy && !this.meta?.busy) this.busySince = Date.now();
		if (!meta.busy) this.busySince = null;
		this.monitor.watchBusy(meta.busy);
		this.markSeen(meta.tasks.map((t) => t.id));
		this.restartTimers(meta.tasks);
		this.meta = meta;
	}

	/**
	 * A finished agent woken with a new job is timed from then. Its end and its
	 * waking can come in one update, which shows only the job changed.
	 */
	private restartTimers(tasks: TaskInfo[]): void {
		const before = this.tasks;
		const woken = tasks.filter((t) => {
			const was = before.find((b) => b.id === t.id);
			return was && isRunning(t) && (!isRunning(was) || was.description !== t.description);
		});
		if (woken.length === 0) return;
		const now = Date.now();
		this.seenAt = { ...this.seenAt, ...Object.fromEntries(woken.map((t) => [t.id, now])) };
	}

	private markSeen(ids: string[]): void {
		const unseen = ids.filter((id) => !(id in this.seenAt));
		if (unseen.length === 0) return;
		const now = Date.now();
		this.seenAt = { ...this.seenAt, ...Object.fromEntries(unseen.map((id) => [id, now])) };
	}

	/** Drop optimistic prompts the agent has echoed back. */
	private settlePending(): void {
		if (this.pending.length === 0) return;
		const idle = !this.meta?.busy;
		const settled = settlePending(this.pending, this.items, this.start, !idle, this.echoedUsers);
		this.pending = settled.pending;
		// No turn came of it (a command answered with a notice, meta unchanged):
		// the next turn's timer mustn't count from this send.
		if (this.pending.length === 0 && idle) this.busySince = null;
		if (Object.keys(settled.previews).length > 0)
			this.imagePreviews = { ...this.imagePreviews, ...settled.previews };
	}

	get title(): string {
		return chatTitle(this.items, this.meta, this.agent);
	}

	/**
	 * The conversation has something on disk to resume. A snapshot that starts
	 * past item 0 left older history out, prompts included.
	 */
	get hasHistory(): boolean {
		return (
			this.start > 0 ||
			this.hasOlderHistory ||
			this.historyItems.length > 0 ||
			this.items.some((i) => i.kind === 'user')
		);
	}

	private userTexts(): string[] {
		return this.items.flatMap((i) => (i.kind === 'user' ? [i.text] : []));
	}

	private send(msg: AgentClientMsg): boolean {
		if (this.ws?.readyState !== WebSocket.OPEN) {
			this.notice = `Not connected to ${agentName(this.agent)} yet. Try again in a moment.`;
			return false;
		}
		this.ws.send(JSON.stringify(msg));
		return true;
	}

	/** Whether a prompt may end the running turn instead of joining it (the TUI's send now). */
	get canSendNow(): boolean {
		return this.agent === 'claude' && Boolean(this.meta?.busy);
	}

	/** Messages put into the running turn that no model request has read yet, by user item id. */
	get unread(): string[] {
		const ids = this.meta?.unreadQueued ?? [];
		return ids[ids.length - 1] === this.sentNowFor ? [] : ids;
	}

	/**
	 * Send now for messages already put into the running turn (the TUI's
	 * ctrl+enter, after the fact): the turn stops, and Claude answers what it
	 * hadn't read. Background work keeps running.
	 */
	sendNow(): void {
		const last = this.unread[this.unread.length - 1];
		if (!this.canSendNow || !last) return;
		if (this.send({ t: 'prompt', text: QUEUED_NUDGE, now: true })) this.sentNowFor = last;
	}

	prompt(
		text: string,
		images: ChatImage[] = [],
		files: ChatFile[] = [],
		now = false
	): boolean | Promise<boolean> {
		const model = this.meta?.models.find(
			(m) =>
				m.value === (this.meta?.modelChoice ?? this.meta?.model) ||
				m.resolvedModel === this.meta?.model
		);
		if (
			this.agent === 'codex' &&
			images.length &&
			model?.inputModalities?.length &&
			!model.inputModalities.includes('image')
		) {
			this.notice =
				'The selected Codex model does not accept images. Choose a model with image support.';
			return false;
		}
		const trimmed = text.trim();
		if (!trimmed && images.length === 0 && files.length === 0) return false;
		if (
			this.agent === 'codex' &&
			this.delivery === 'queue' &&
			(this.meta?.busy || this.meta?.codex?.queuePaused)
		) {
			return this.codexAction('queueAdd', {
				text: trimmed,
				images: images.map(({ mediaType, data }) => ({ mediaType, data })),
				files
			}).then(
				() => {
					this.sends++;
					return true;
				},
				() => false
			);
		}
		const payload = images.map(({ mediaType, data }) => ({ mediaType, data }));
		const msg: AgentClientMsg = { t: 'prompt', text: trimmed };
		if (payload.length > 0) msg.images = payload;
		if (files.length > 0) msg.files = files;
		if (now && this.canSendNow) msg.now = true;
		if (!this.send(msg)) return false;
		this.monitor.trace('prompt', { images: images.length, files: files.length, now: !!msg.now });
		this.pending = [
			...this.pending,
			{
				id: crypto.randomUUID(),
				text: trimmed,
				previews: images.map(previewUrl),
				files: files.map((f) => f.name),
				after: this.userTexts().length,
				at: this.start + this.items.length
			}
		];
		this.busySince ??= Date.now();
		this.sends++;
		return true;
	}

	/**
	 * The session cwd's files for the composer's `@` menu, fetched at most
	 * every 30s; empty when the server can't list them.
	 */
	listFiles(): Promise<string[]> {
		const now = Date.now();
		if (!this.fileList || now - this.fileList.at > FILES_TTL_MS) {
			const { projectPath, worktreePath } = this.body;
			const files = this.api.files?.({ projectPath, worktreePath }) ?? Promise.resolve([]);
			this.fileList = { at: now, files: files.catch(() => []) };
		}
		return this.fileList.files;
	}

	/** The changes panel; null on a server without the diff route. */
	readonly changes: ChatChanges | null;

	private makeChanges(): ChatChanges | null {
		const diff = this.api.diff;
		if (!diff) return null;
		return new ChatChanges(
			(scope, messageId) => diff.call(this.api, this.agent, this.sessionId, scope, messageId),
			() => {
				for (let i = this.items.length - 1; i >= 0; i--) {
					if (this.items[i].kind === 'user') return this.items[i].id;
				}
				return null;
			}
		);
	}

	/**
	 * The `/plugin` sheet's state for this chat's folder and account (a new one
	 * when the chat moves to another account, whose plugins are its own); null
	 * for Codex or a server without the plugin routes.
	 */
	plugins(): PluginManager | null {
		const { plugins, changePlugin } = this.api;
		if (this.agent !== 'claude' || !plugins || !changePlugin) return null;
		const accountId = this.accountId;
		let entry = this.pluginManager;
		if (!entry || entry.accountId !== accountId) {
			entry?.manager.dispose();
			entry = {
				accountId,
				manager: new PluginManager(
					{ plugins: plugins.bind(this.api), changePlugin: changePlugin.bind(this.api) },
					() => ({
						projectPath: this.body.projectPath,
						worktreePath: this.body.worktreePath,
						claudeAccountId: accountId
					})
				)
			};
			this.pluginManager = entry;
		}
		return entry.manager;
	}

	approve(requestId: string, decision: ApprovalDecision, answers?: Record<string, string>): void {
		this.send({ t: 'approve', requestId, decision, ...(answers ? { answers } : {}) });
	}

	/** Answer an MCP elicitation; `content` only with `accept` on a form. */
	elicit(
		requestId: string,
		action: ElicitationAction,
		content?: Record<string, ElicitationValue>
	): Promise<void> {
		if (this.agent === 'codex')
			return this.codexAction('elicitation', {
				id: requestId,
				choice: action,
				...(content ? { content } : {})
			}).then(() => {});
		if (!this.send({ t: 'elicit', requestId, action, ...(content ? { content } : {}) }))
			return Promise.reject(new Error(this.notice ?? 'Disconnected'));
		return Promise.resolve();
	}

	interrupt(): void {
		this.send({ t: 'interrupt' });
	}

	/**
	 * Restart the session's `claude`, a stuck turn included; the server's
	 * `replaced` re-attaches. False when it couldn't be sent (not connected).
	 */
	restart(): boolean {
		return this.send({ t: 'restart' });
	}

	setMode(mode: PermissionMode | CodexMode): void {
		if (this.send({ t: 'mode', mode })) this.mode = mode;
	}

	/** Carry the chat on under another Claude account; the server restarts it there (`replaced`). */
	setAccount(accountId: string | undefined): void {
		if (accountId !== this.accountId) this.send({ t: 'account', accountId: accountId ?? null });
	}

	private followAccount(accountId: string | undefined): void {
		if (accountId === this.accountId) return;
		this.accountId = accountId;
		this.onAccount?.(accountId);
	}

	setModel(model: string): void {
		this.send({ t: 'model', model });
	}

	setEffort(effort: EffortLevel): void {
		this.send({ t: 'effort', effort });
	}

	codexAction(action: CodexAction, params: Record<string, unknown> = {}): Promise<unknown> {
		const requestId = crypto.randomUUID();
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.controls.delete(requestId);
				const error = new Error('Codex action timed out');
				this.notice = error.message;
				reject(error);
			}, 35000);
			this.controls.set(requestId, { resolve, reject, timer });
			if (!this.send({ t: 'codex', requestId, action, params })) {
				clearTimeout(timer);
				this.controls.delete(requestId);
				reject(new Error(this.notice ?? 'Disconnected'));
			}
		});
	}
	get hasOlderHistory(): boolean {
		return this.historyCursor === undefined
			? !!this.meta?.codex?.hasOlderHistory
			: this.historyCursor !== null;
	}
	async loadOlder(): Promise<void> {
		if (this.loadingHistory) return;
		if (this.historyItems.length >= 2000 || this.historyBytes >= 16 * 1024 * 1024) {
			throw new Error(
				'Earlier history display limit reached. Open this thread in the Codex terminal to read more.'
			);
		}
		this.loadingHistory = true;
		const sessionId = this.sessionId;
		try {
			const result = (await this.codexAction(
				'history',
				this.historyCursor === undefined ? {} : { cursor: this.historyCursor }
			)) as { items: TranscriptItem[]; nextCursor: string | null };
			if (sessionId !== this.sessionId) return;
			this.historyItems = [...result.items, ...this.historyItems];
			this.historyBytes += JSON.stringify(result.items).length;
			this.historyCursor = result.nextCursor ?? null;
		} finally {
			this.loadingHistory = false;
		}
	}

	artifacts(id: string): Promise<ChatArtifact[]> {
		return new Promise((resolve) => {
			if (!this.send({ t: 'artifacts', id })) return resolve([]);
			const timer = setTimeout(() => {
				// A later call for the same id chained onto this one and still waits.
				if (this.artifactWaiters.get(id) === waiter) this.artifactWaiters.delete(id);
				resolve([]);
			}, 30000);
			const waiter = chain(this.artifactWaiters.get(id), (v: ChatArtifact[]) => {
				clearTimeout(timer);
				resolve(v);
			});
			this.artifactWaiters.set(id, waiter);
		});
	}
	private rejectControls(message: string): void {
		for (const pending of this.controls.values()) {
			clearTimeout(pending.timer);
			pending.reject(new Error(message));
		}
		this.controls.clear();
		for (const waiter of this.artifactWaiters.values()) waiter([]);
		this.artifactWaiters.clear();
		Object.values(this.outputWaiters).forEach((v) => v(null));
		this.outputWaiters = {};
		Object.values(this.taskWaiters).forEach((v) => v(null));
		this.taskWaiters = {};
	}
	/** Refresh the prompt cache now with a hidden keep-alive turn. */
	pingCache(): void {
		this.send({ t: 'cachePing' });
	}

	setCachePolicy(policy: CachePolicy): void {
		if (this.send({ t: 'cachePolicy', policy })) this.cachePolicy = policy;
	}

	/** The whole output of a tool shown as a preview; null if it's gone. */
	fullOutput(toolId: string): Promise<string | null> {
		return new Promise((resolve) => {
			if (!this.send({ t: 'output', toolId })) return resolve(null);
			this.outputWaiters[toolId] = chain(this.outputWaiters[toolId], resolve);
		});
	}

	/** The end of a background task's live output; null until the CLI writes it. */
	taskOutput(taskId: string): Promise<TaskOutput | null> {
		if (this.agent === 'codex')
			return this.codexAction('inspect', { section: 'task', threadId: taskId })
				.then(codexTaskOutput)
				.catch(() => null);
		return new Promise((resolve) => {
			if (!this.send({ t: 'taskOutput', taskId })) return resolve(null);
			this.taskWaiters[taskId] = chain(this.taskWaiters[taskId], resolve);
		});
	}

	/** A subagent's own conversation; null until it exists or when it can't be read. */
	async taskTranscript(taskId: string): Promise<TaskTranscript | null> {
		if (!this.sessionId || !this.api.taskTranscript) return null;
		return this.api.taskTranscript(this.sessionId, taskId).catch(() => null);
	}

	/** Rewind is offered only for Claude, attached, idle and not waiting on an answer. */
	get canRewind(): boolean {
		return (
			this.agent === 'claude' &&
			this.status === 'live' &&
			!this.meta?.busy &&
			this.pending.length === 0 &&
			!this.items.some(awaitsAnswer)
		);
	}

	/** Open the rewind panel for a prompt and preview what a code restore would change. */
	async beginRewind(messageId: string, text: string): Promise<void> {
		if (!this.canRewind) return;
		const base: RewindState = { messageId, text, phase: 'checking', files: null, error: null };
		this.rewind = base;
		const reply = await this.requestRewind(messageId, true, false, true);
		if (this.rewind !== base) return; // cancelled or another prompt picked
		this.rewind = {
			...base,
			phase: 'ready',
			files: reply?.files ?? null,
			error: reply ? reply.error : 'Not connected.'
		};
	}

	/**
	 * Apply the open rewind. Resolves to the prompt's text after a conversation
	 * rewind (for the composer), else null. The cut tail is dropped at once;
	 * the server's restart then sends `replaced` and the re-attach confirms it.
	 */
	async confirmRewind(code: boolean, conversation: boolean): Promise<string | null> {
		const open = this.rewind;
		if (!open || open.phase !== 'ready' || (!code && !conversation)) return null;
		const working: RewindState = { ...open, phase: 'working', error: null };
		this.rewind = working;
		const reply = await this.requestRewind(open.messageId, code, conversation, false);
		if (this.rewind !== working) return null;
		const error = reply ? reply.error : 'Not connected.';
		if (error) {
			this.rewind = { ...open, error };
			return null;
		}
		this.rewind = null;
		if (!conversation) return null;
		const at = this.items.findIndex((i) => i.id === open.messageId);
		if (at >= 0) {
			this.items = this.items.slice(0, at);
			this.cut = true;
		}
		return open.text;
	}

	cancelRewind(): void {
		this.rewind = null;
	}

	private requestRewind(
		messageId: string,
		code: boolean,
		conversation: boolean,
		dryRun: boolean
	): Promise<RewindReply | null> {
		return new Promise((resolve) => {
			if (!this.send({ t: 'rewind', messageId, code, conversation, dryRun })) return resolve(null);
			this.rewindWaiters[messageId] = chain(this.rewindWaiters[messageId], resolve);
		});
	}

	/** The socket closed: no reply is coming. */
	private settleRewinds(): void {
		const waiters = Object.values(this.rewindWaiters);
		this.rewindWaiters = {};
		for (const resolve of waiters) resolve(null);
	}

	/**
	 * Re-attach now, e.g. when a phone wakes: after a long sleep the socket can
	 * still read OPEN while the server has let it go. Also retries a chat that
	 * ran out of retries while the phone slept.
	 */
	reconnect(): void {
		this.reattach();
	}

	/**
	 * Ask for a fresh snapshot when the chat is shown again, so a view that
	 * drifted from the server (a turn shown as still thinking, subagents
	 * missing) is put right; the snapshot is compared with the chat and any
	 * drift reported. Same socket: nothing in flight is dropped. Only a live
	 * chat on a server that offers it, and at most every few seconds.
	 */
	resync(reason: ResyncReason = 'show'): void {
		if (!this.canResync || this.status !== 'live' || this.ws?.readyState !== WebSocket.OPEN) return;
		const wait = this.resyncedAt + RESYNC_MIN_MS - Date.now();
		if (reason !== 'manual' && wait > 0) {
			// Drift seen on the socket can't wait for the chat to be shown again.
			if ((reason === 'misaligned' || reason === 'frame-error') && !this.owedResync)
				this.owedResync = setTimeout(() => {
					this.owedResync = null;
					this.resync(reason);
				}, wait);
			return;
		}
		this.clearOwedResync();
		this.resyncedAt = Date.now();
		this.monitor.trace(`resync:${reason}`);
		if (this.send({ t: 'resync' })) this.resyncFor = reason;
	}

	/** The menu's "Resync now": a fresh snapshot, or a re-attach on a server without resync. */
	resyncNow(): void {
		if (this.canResync && this.status === 'live' && this.ws?.readyState === WebSocket.OPEN)
			this.resync('manual');
		else this.reattach();
	}

	private clearOwedResync(): void {
		if (this.owedResync) clearTimeout(this.owedResync);
		this.owedResync = null;
	}

	private shape() {
		return chatShape(this.items, this.start, this.meta);
	}

	/** The chat's recent events alone; safe to read when its items are what failed. */
	trace(): TraceEntry[] {
		return this.monitor.entries();
	}

	diagnostics(): ChatDiagnostics {
		const since = this.busySince;
		return this.monitor.describe({
			...this.shape(),
			status: this.status,
			canResync: this.canResync,
			start: this.start,
			items: this.items.length,
			historyItems: this.historyItems.length,
			pending: this.pending.length,
			busyForMs: since === null ? null : Date.now() - since,
			tasks: this.meta?.tasks.length ?? 0
		});
	}

	private reattach(): void {
		const ended = ['failed', 'exited'].includes(this.status) && !this.lostConnection;
		if (this.disposed || ended) return;
		if (this.retryTimer) clearTimeout(this.retryTimer);
		this.reconnectAttempts = 0;
		this.startingPolls = 0;
		this.lostConnection = false;
		this.error = null;
		const old = this.ws;
		this.ws = null;
		if (old) {
			old.onclose = null;
			old.close();
			this.monitor.watchBusy(false);
			// No reply comes over the old socket now.
			this.rejectControls('Connection lost');
			this.settleRewinds();
		}
		this.status = 'reconnecting';
		void this.connect();
	}

	dispose(): void {
		this.rejectControls('Chat closed');
		this.disposed = true;
		this.monitor.dispose();
		this.pluginManager?.manager.dispose();
		this.clearOwedResync();
		if (this.reconnectOnWake) document.removeEventListener('visibilitychange', this.onVisibility);
		if (this.retryTimer) clearTimeout(this.retryTimer);
		this.ws?.close();
		this.ws = null;
	}
}

/** Two requests for the same id share one reply; both callers get it. */
function chain<T>(prev: ((v: T) => void) | undefined, next: (v: T) => void): (v: T) => void {
	return prev ? (v) => (prev(v), next(v)) : next;
}
