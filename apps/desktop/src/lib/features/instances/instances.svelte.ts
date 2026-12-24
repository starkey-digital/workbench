import {
	createHttpTransport,
	DEFAULT_TIMEOUT_MS,
	withTimeout,
	type ControlPlaneTransport
} from '@workbench/transport';
import { ControlPlaneStore, HostUpdate } from '@workbench/control-plane-ui';
import { owned } from '@workbench/chat-ui';
import { RemoteSession, type RemoteSessionDeps } from './remote-session.svelte';
import { uid } from '$lib/utils/uid';
import { log } from '$lib/log';

export type InstanceStatus = 'connecting' | 'online' | 'offline';

/** How often a connected host's update status is re-read. */
const UPDATE_RECHECK_MS = 10 * 60_000;

export interface RemoteInstanceConfig {
	id: string;
	name: string;
	url: string;
	token?: string;
	/** Where "Copy to server" puts projects by default. */
	copyFolder?: string;
}

/** A connected remote Workbench server: its config, live status, and a
 *  transport-driven control-plane store for its projects. */
/** A server's `/health`, with its token if it has one, giving up after 10s. */
export function probeHealth(base: string, token?: string): Promise<Response> {
	const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
	return withTimeout('GET /health', DEFAULT_TIMEOUT_MS, (signal) =>
		fetch(`${base}/health`, { headers, signal })
	);
}

export class RemoteInstance {
	/** Replaced in place when only its name or copy folder change. */
	config: RemoteInstanceConfig;
	status = $state<InstanceStatus>('connecting');
	readonly store: ControlPlaneStore;
	/** The host's Workbench version, and installing its update from here. */
	readonly hostUpdate: HostUpdate;
	private updateCheckedAt = 0;
	private readonly transport: ControlPlaneTransport;
	private remoteSession: { session: RemoteSession; destroy: () => void } | null = null;
	private disposed = false;

	constructor(config: RemoteInstanceConfig) {
		this.config = $state.raw(config);
		this.transport = createHttpTransport({ baseUrl: config.url, token: config.token });
		this.store = new ControlPlaneStore(this.transport);
		this.hostUpdate = new HostUpdate(this.transport);
	}

	get base(): string {
		return this.config.url.replace(/\/$/, '');
	}

	/** `WorkspaceStore.visits` of its workspaces. */
	get visits(): number {
		return this.remoteSession?.session.workspaces.visits ?? 0;
	}

	/** Its workspaces, made on first use. */
	session(deps: RemoteSessionDeps): RemoteSession {
		if (!this.remoteSession) {
			// Its own reactive root: it outlives the component that first asks for it.
			const [session, destroy] = owned(
				() =>
					new RemoteSession(
						this.config.id,
						{ baseUrl: this.base, token: this.config.token },
						this.transport,
						this.store,
						deps
					)
			);
			this.remoteSession = { session, destroy };
		}
		return this.remoteSession.session;
	}

	/** The server was removed. */
	dispose(): void {
		this.disposed = true;
		this.remoteSession?.session.dispose();
		this.remoteSession?.destroy();
		this.remoteSession = null;
	}

	/** Ping /health; (re)load its projects on any transition into online —
	 *  the first connect AND every recovery after an outage, so a server that comes
	 *  back doesn't keep showing stale pre-outage data. */
	async checkHealth(): Promise<void> {
		const prev = this.status;
		try {
			const res = await probeHealth(this.base, this.config.token);
			this.status = res.ok ? 'online' : 'offline';
		} catch {
			this.status = 'offline';
		}
		// Removed or replaced while the probe was out: its store and update are retired.
		if (this.status !== 'online' || this.disposed) return;
		// While it installs, every poll checks: the host answering on another version ends it.
		// Otherwise now and then, so a release out since connecting shows up.
		const now = Date.now();
		if (
			prev !== 'online' ||
			this.hostUpdate.updating ||
			now - this.updateCheckedAt >= UPDATE_RECHECK_MS
		) {
			this.updateCheckedAt = now;
			void this.hostUpdate.check();
		}
		// Every poll re-reads the accounts (one small GET): the host can add one at any time, and
		// nothing pushes that to its clients.
		await Promise.all([
			prev !== 'online' && this.store.refresh(),
			this.remoteSession?.session.loadAccounts()
		]);
	}
}

const STORAGE_KEY = 'workbench.instances';

function isConfig(c: unknown): c is RemoteInstanceConfig {
	if (!c || typeof c !== 'object') return false;
	const { id, name, url, token, copyFolder } = c as Record<string, unknown>;
	return (
		typeof id === 'string' &&
		typeof name === 'string' &&
		typeof url === 'string' &&
		(token === undefined || typeof token === 'string') &&
		(copyFolder === undefined || typeof copyFolder === 'string')
	);
}

/**
 * Owns the set of instances shown in the left sidebar: the implicit local
 * instance ("This Mac") plus connected remote servers. Remotes are persisted to
 * localStorage and health-polled.
 */
export class InstancesStore {
	readonly localId = 'local';
	localName = $state('This Mac');
	remotes = $state<RemoteInstance[]>([]);
	private active = $state<string>('local');
	/** Counts each time a server is made the active one, the active one again included. */
	visits = $state(0);

	private pollHandle: ReturnType<typeof setInterval> | null = null;

	get activeId(): string {
		return this.active;
	}

	set activeId(id: string) {
		this.visits += 1;
		this.active = id;
	}

	get activeIsLocal(): boolean {
		return this.activeId === this.localId;
	}

	get activeRemote(): RemoteInstance | undefined {
		return this.remotes.find((r) => r.config.id === this.activeId);
	}

	load(): void {
		let configs: RemoteInstanceConfig[] = [];
		try {
			const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
			// Guard against corrupt / schema-drifted localStorage: a bad entry would
			// otherwise blow up the .map below (outside any try/catch) at startup.
			if (Array.isArray(parsed)) configs = parsed.filter(isConfig);
		} catch {
			configs = [];
		}
		this.remotes = configs.map((c) => new RemoteInstance(c));
		void this.pollAll();
		this.startPolling();
	}

	private persist(): void {
		try {
			localStorage.setItem(STORAGE_KEY, JSON.stringify(this.remotes.map((r) => r.config)));
		} catch (e) {
			// Blocked storage: the server stays connected until the app quits.
			log.warn('InstancesStore', 'Failed to save servers:', e);
		}
	}

	add(config: Omit<RemoteInstanceConfig, 'id'>): RemoteInstance {
		const instance = new RemoteInstance({ ...config, id: uid() });
		this.remotes = [...this.remotes, instance];
		this.persist();
		void instance.checkHealth();
		return instance;
	}

	/** Change a server's settings. A new URL or token reconnects it (a fresh transport and
	 *  workspaces); a new name or copy folder doesn't. A new URL may be another host, so it
	 *  also gets a new id: nothing cached under the old one (tab layout, plan usage) carries over. */
	update(id: string, changes: Partial<Omit<RemoteInstanceConfig, 'id'>>): void {
		const old = this.remotes.find((r) => r.config.id === id);
		if (!old) return;
		const config = { ...old.config, ...changes };
		if (config.url === old.config.url && config.token === old.config.token) {
			old.config = config;
		} else {
			old.dispose();
			if (config.url !== old.config.url) config.id = uid();
			const instance = new RemoteInstance(config);
			this.remotes = this.remotes.map((r) => (r === old ? instance : r));
			if (this.activeId === id) this.activeId = config.id;
			void instance.checkHealth();
		}
		this.persist();
	}

	remove(id: string): void {
		this.remotes.find((r) => r.config.id === id)?.dispose();
		this.remotes = this.remotes.filter((r) => r.config.id !== id);
		if (this.activeId === id) this.activeId = this.localId;
		this.persist();
	}

	setActive(id: string): void {
		this.activeId = id;
		const remote = this.remotes.find((r) => r.config.id === id);
		if (remote) void remote.checkHealth();
	}

	private async pollAll(): Promise<void> {
		await Promise.all(this.remotes.map((r) => r.checkHealth()));
	}

	private startPolling(): void {
		if (this.pollHandle) return;
		this.pollHandle = setInterval(() => void this.pollAll(), 15000);
	}

	/** Stop health polling. */
	dispose(): void {
		if (this.pollHandle) {
			clearInterval(this.pollHandle);
			this.pollHandle = null;
		}
	}
}
