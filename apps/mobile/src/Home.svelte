<script lang="ts">
	import { AgentIcon } from '@workbench/ui/agent-icon';
	import { Switch } from '@workbench/ui/switch';
	import { onMount } from 'svelte';
	import type { Attachment } from 'svelte/attachments';
	import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';
	import SettingsIcon from '@lucide/svelte/icons/settings';
	import XIcon from '@lucide/svelte/icons/x';
	import {
		CHAT_FONT_SIZES,
		CHAT_FONTS,
		fontPrefs,
		shortPath,
		TERMINAL_FONT_SIZES,
		TERMINAL_FONTS,
		THEME_CHOICES,
		themePrefs
	} from '@workbench/chat-ui';
	import { cn } from '@workbench/ui';
	import type { RunningTasks } from '@workbench/types';
	import type { AppUpdater } from './app-updater.svelte.ts';
	import type { MobileClient } from './client.svelte.ts';
	import {
		age,
		answerableFromHome,
		runningTasksLabel,
		totalRunningTasks,
		waitingLabel
	} from './home-format.ts';
	import MachinesSheet from './MachinesSheet.svelte';
	import { paneTitle } from './panes.ts';
	import ProjectList from './ProjectList.svelte';
	import RunningList from './RunningList.svelte';
	import Sheet from './Sheet.svelte';
	import Spinner from './Spinner.svelte';
	import ProjectReviewSheet from './ProjectReviewSheet.svelte';
	import type { ReviewFolder } from './project-review.svelte';

	let { client, updater }: { client: MobileClient; updater: AppUpdater } = $props();

	const store = $derived(client.store!);
	let settingsOpen = $state(false);
	const fontRows = [
		{
			label: 'Terminal',
			font: 'terminalFont',
			size: 'terminalSize',
			fonts: TERMINAL_FONTS,
			sizes: TERMINAL_FONT_SIZES
		},
		{ label: 'Chat', font: 'chatFont', size: 'chatSize', fonts: CHAT_FONTS, sizes: CHAT_FONT_SIZES }
	] as const;
	let machinesOpen = $state(false);
	let reviewFolder = $state<ReviewFolder | null>(null);
	let reviewTab = $state<'history' | 'changes'>('history');
	const machineName = $derived(client.machine?.name ?? client.connection?.url ?? '');
	const status = $derived(
		client.connecting ? 'switching' : client.online ? 'connected' : 'not responding'
	);

	/** Back from a session lands where Home was left. */
	const keepScroll: Attachment<HTMLElement> = (el) => {
		el.scrollTop = client.home.scrollTop;
		const save = () => (client.home.scrollTop = el.scrollTop);
		el.addEventListener('scroll', save, { passive: true });
		return () => el.removeEventListener('scroll', save);
	};
	const updateStatus = $derived.by(() => {
		const state = updater.state;
		if (state.kind === 'checking') return 'Checking…';
		if (state.kind === 'up-to-date') return 'Up to date';
		if (state.kind === 'error') return state.message;
		if ('update' in state) return `v${state.update.version} available`;
		return null;
	});

	/** Re-render relative times without refetching. */
	let now = $state(Date.now());
	onMount(() => {
		const timer = setInterval(() => (now = Date.now()), 30_000);
		return () => clearInterval(timer);
	});

	const needsYou = $derived(client.panes.filter((e) => e.pane.waiting && e.pane.sessionId));
	/** Every session's unfinished subagents and tasks on this machine, for the top bar;
	 * none while its last snapshot may be stale. */
	const machineTasks = $derived(
		client.online && !client.connecting
			? runningTasksLabel(totalRunningTasks(client.panes.map((e) => e.pane.runningTasks)))
			: null
	);
</script>

{#snippet runningTasks(counts: RunningTasks | undefined)}
	{@const label = runningTasksLabel(counts)}
	{#if label}
		<span class="flex min-w-0 items-center gap-1.5 text-[11px] text-wb-ink-soft">
			<span class="size-1.5 shrink-0 animate-pulse rounded-full bg-wb-accent"></span>
			<span class="truncate">{label}</span>
		</span>
	{/if}
{/snippet}

{#snippet sectionTitle(label: string, count?: number, dot?: boolean)}
	<h2
		class="flex items-center gap-2 px-0.5 text-[11px] font-semibold tracking-[0.08em] text-wb-ink-soft uppercase"
	>
		{#if dot}<span class="size-1.5 animate-pulse rounded-full bg-wb-warn"></span>{/if}
		{label}
		{#if count !== undefined}<span class="font-mono tracking-normal text-wb-ink-mute">{count}</span
			>{/if}
	</h2>
{/snippet}

<div class="screen-fade flex h-full flex-col bg-wb-bg text-wb-ink">
	<header
		class="flex shrink-0 items-center gap-2 border-b border-wb-hair bg-wb-rail pr-2 pl-4"
		style="padding-top: env(safe-area-inset-top); min-height: calc(3rem + env(safe-area-inset-top));"
	>
		<span class="text-[15px] font-semibold tracking-tight">Workbench</span>
		{#if machineTasks}
			<span
				class="flex min-w-0 shrink items-center gap-1.5 rounded-full bg-wb-panel2 px-2 py-0.5 text-[11px] text-wb-ink-mute"
			>
				<span class="size-1.5 shrink-0 animate-pulse rounded-full bg-wb-accent"></span>
				<span class="truncate"
					><span class="sr-only">Running on this machine: </span>{machineTasks}</span
				>
			</span>
		{/if}
		<button
			type="button"
			class="ml-auto flex h-9 min-w-0 items-center gap-1.5 rounded-full border border-wb-hair px-3 text-[12px] text-wb-ink-mute active:bg-wb-panel2"
			aria-label="Machine: {machineName}, {status}. Switch machine"
			onclick={() => (machinesOpen = true)}
		>
			<span
				class={cn(
					'size-1.5 shrink-0 rounded-full',
					client.connecting ? 'animate-pulse bg-wb-warn' : client.online ? 'bg-wb-ok' : 'bg-wb-err'
				)}
			></span>
			<span class="truncate font-medium">{machineName}</span>
			<ChevronDownIcon class="size-3.5 shrink-0" />
		</button>
		<button
			type="button"
			class="grid size-9 shrink-0 place-items-center rounded-lg text-wb-ink-mute active:bg-wb-panel2"
			aria-label="Settings"
			onclick={() => {
				settingsOpen = true;
				void client.loadAccounts();
			}}
		>
			<SettingsIcon class="size-4.5" />
		</button>
	</header>

	<main
		{@attach keepScroll}
		class="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-3.5 py-4"
	>
		{#if store.error || client.notice}
			<div
				class="flex items-start gap-2 rounded-lg border border-wb-err/40 bg-wb-err/10 py-1 pr-1 pl-3 text-xs text-wb-err"
				role="alert"
			>
				<span class="min-w-0 flex-1 py-1.5 break-words">{client.notice ?? store.error}</span>
				{#if client.notice}
					<button
						type="button"
						class="grid size-7 shrink-0 place-items-center rounded-md active:bg-wb-err/20"
						aria-label="Dismiss"
						onclick={() => (client.notice = null)}
					>
						<XIcon class="size-3.5" />
					</button>
				{/if}
			</div>
		{/if}

		{#if needsYou.length > 0}
			<section class="flex flex-col gap-2">
				{@render sectionTitle('Needs you', needsYou.length, true)}
				{#each needsYou as entry (entry.pane.id)}
					{@const pane = entry.pane}
					{@const waiting = pane.waiting!}
					{@const sessionId = pane.sessionId!}
					{@const answered = client.answering.get(waiting.id)}
					<div
						class="flex flex-col gap-2.5 rounded-xl border border-wb-warn/35 bg-wb-warn/[0.07] p-3"
					>
						<div class="flex items-center gap-2 text-xs">
							{#if pane.kind !== 'shell'}<AgentIcon agent={pane.kind} class="size-3.5" />{/if}
							<span class="font-semibold text-wb-warn">{waitingLabel(waiting)}</span>
							{#if pane.kind === 'codex'}
								<span class="rounded bg-wb-panel2 px-1.5 py-px font-mono text-[10px] text-wb-codex"
									>codex</span
								>
							{/if}
							{#if pane.waitingSince}
								<span class="ml-auto font-mono text-[11px] text-wb-ink-soft"
									>{age(pane.waitingSince, now)}</span
								>
							{/if}
						</div>
						<span class="truncate text-[14px] font-semibold">{paneTitle(entry)}</span>
						{@render runningTasks(pane.runningTasks)}
						{#if answerableFromHome(waiting)}
							<code
								class="truncate rounded-md border border-wb-hair bg-wb-rail px-2.5 py-1.5 font-mono text-[11.5px]"
								>{shortPath(
									waiting.preview,
									entry.workspace.worktreePath ?? entry.workspace.projectPath
								)}</code
							>
						{/if}
						<div class="flex gap-1.5">
							{#if answerableFromHome(waiting)}
								<button
									type="button"
									class="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg bg-wb-accent text-[13px] font-semibold text-wb-accent-ink active:brightness-90 disabled:opacity-60"
									disabled={!!answered}
									onclick={() => client.answer(sessionId, waiting.id, 'allow')}
								>
									{#if answered === 'allow'}<Spinner class="size-3.5" />{/if}
									Allow
								</button>
							{/if}
							<button
								type="button"
								class="h-9 flex-1 rounded-lg border border-wb-hair bg-wb-panel text-[13px] font-semibold text-wb-ink-mute active:bg-wb-panel2"
								onclick={() => client.openPane(pane.id, waiting.inTerminal ? 'terminal' : 'chat')}
							>
								{answerableFromHome(waiting) ? 'Open' : 'Review'}
							</button>
							{#if answerableFromHome(waiting)}
								<button
									type="button"
									class="flex h-9 items-center gap-1.5 rounded-lg border border-wb-hair bg-wb-panel px-3.5 text-[13px] font-semibold text-wb-err active:bg-wb-panel2 disabled:opacity-60"
									disabled={!!answered}
									onclick={() => client.answer(sessionId, waiting.id, 'deny')}
								>
									{#if answered === 'deny'}<Spinner class="size-3.5" />{/if}
									Deny
								</button>
							{/if}
						</div>
					</div>
				{/each}
			</section>
		{/if}

		<RunningList {client} {now} {sectionTitle} {runningTasks} />

		<ProjectList
			{client}
			onReview={(folder, tab) => {
				reviewTab = tab;
				reviewFolder = folder;
			}}
		/>
	</main>
</div>

{#if machinesOpen}
	<MachinesSheet {client} onClose={() => (machinesOpen = false)} />
{/if}

{#if settingsOpen}
	<Sheet label="Settings" onClose={() => (settingsOpen = false)}>
		<div class="flex flex-col gap-5 pb-2">
			<div class="flex flex-col gap-2">
				<span class="text-[13px] font-semibold">Open new Claude sessions as</span>
				<div class="grid grid-cols-2 gap-1 rounded-xl border border-wb-hair bg-wb-panel2 p-1">
					{#each [{ id: 'chat', label: 'Chat' }, { id: 'terminal', label: 'Terminal' }] as const as option (option.id)}
						<button
							type="button"
							class={cn(
								'h-9 rounded-lg text-[13px] font-medium',
								client.defaultView === option.id
									? 'bg-wb-bg text-wb-ink shadow-sm'
									: 'text-wb-ink-soft'
							)}
							aria-pressed={client.defaultView === option.id}
							onclick={() => client.setDefaultView(option.id)}
						>
							{option.label}
						</button>
					{/each}
				</div>
				<p class="text-xs text-wb-ink-mute">
					Claude sessions can switch between chat and terminal from their header.
				</p>
			</div>
			<div class="flex flex-col gap-2">
				<span class="text-[13px] font-semibold">Theme on this phone</span>
				<div class="grid grid-cols-3 gap-1 rounded-xl border border-wb-hair bg-wb-panel2 p-1">
					{#each THEME_CHOICES as option (option.id)}
						<button
							type="button"
							class={cn(
								'h-9 rounded-lg text-[13px] font-medium',
								themePrefs.choice === option.id
									? 'bg-wb-bg text-wb-ink shadow-sm'
									: 'text-wb-ink-soft'
							)}
							aria-pressed={themePrefs.choice === option.id}
							onclick={() => themePrefs.set(option.id)}
						>
							{option.label}
						</button>
					{/each}
				</div>
			</div>
			<div class="flex flex-col gap-2">
				<span class="text-[13px] font-semibold">Fonts on this phone</span>
				{#each fontRows as row (row.label)}
					<div class="grid grid-cols-[4.5rem_1fr_5rem] items-center gap-2 text-[13px]">
						<span class="text-wb-ink-mute">{row.label}</span>
						<select
							class="h-10 min-w-0 rounded-lg border border-wb-hair bg-wb-panel2 px-3"
							aria-label="{row.label} font"
							value={fontPrefs.value[row.font]}
							onchange={(e) => fontPrefs.set({ [row.font]: e.currentTarget.value })}
						>
							{#each row.fonts as font (font.id)}<option value={font.id}>{font.label}</option
								>{/each}
						</select>
						<select
							class="h-10 rounded-lg border border-wb-hair bg-wb-panel2 px-3"
							aria-label="{row.label} size"
							value={String(fontPrefs.value[row.size])}
							onchange={(e) => fontPrefs.set({ [row.size]: Number(e.currentTarget.value) })}
						>
							{#each row.sizes as size (size)}<option value={String(size)}>{size}</option>{/each}
						</select>
					</div>
				{/each}
			</div>
			{#if client.notifications.supported}
				<label class="flex min-h-10 items-center justify-between gap-3 text-[13px] font-semibold">
					Approval and completion notifications
					<Switch
						bind:checked={
							() => client.notifications.enabled, (on) => client.notifications.setEnabled(on)
						}
						class="h-6 w-10 [&>span]:size-5"
					/>
				</label>
				<p class="text-xs text-wb-ink-mute">
					Watch every session on the connected machine while the app is in the background. Android
					shows an ongoing notification while monitoring is active.
				</p>
				{#if client.notifications.error}<p role="alert" class="text-xs text-wb-err">
						{client.notifications.error}
					</p>{/if}
			{/if}
			<label class="flex flex-col gap-2 text-[13px] font-semibold"
				>Claude account for new sessions
				<select
					class="h-10 rounded-lg border border-wb-hair bg-wb-panel2 px-3 font-normal"
					value={client.accountId ?? ''}
					onchange={(e) => client.setAccount(e.currentTarget.value)}
				>
					<option value="">{client.defaultAccountName}</option>
					{#each client.accounts as account (account.id)}<option value={account.id}
							>{account.name}</option
						>{/each}
				</select>
			</label>
			{#if updater.supported}
				<div class="flex items-center gap-3">
					<div class="flex min-w-0 flex-1 flex-col gap-0.5">
						<span class="text-[13px] font-semibold">Workbench {updater.version ?? ''}</span>
						{#if updateStatus}
							<span
								class={[
									'text-xs break-words',
									updater.state.kind === 'error' ? 'text-wb-err' : 'text-wb-ink-mute'
								]}
								role="status">{updateStatus}</span
							>
						{/if}
					</div>
					<button
						type="button"
						class="h-10 shrink-0 rounded-lg border border-wb-hair bg-wb-panel2 px-3 text-[13px] font-medium active:bg-wb-panel disabled:opacity-50"
						disabled={!updater.canCheck}
						onclick={() => updater.check()}
					>
						Check for updates
					</button>
				</div>
			{/if}
			<div class="flex flex-col gap-1">
				<span class="text-[13px] font-semibold">Server</span>
				<span class="font-mono text-xs break-all text-wb-ink-mute">{client.connection?.url}</span>
			</div>
			<div class="flex gap-2">
				<button
					type="button"
					class="h-10 flex-1 rounded-lg border border-wb-hair bg-wb-panel2 text-[13px] font-medium active:bg-wb-panel"
					onclick={() => {
						client.refreshAll();
						settingsOpen = false;
					}}
				>
					Refresh
				</button>
				<button
					type="button"
					class="h-10 flex-1 rounded-lg border border-wb-hair bg-wb-panel2 text-[13px] font-medium text-wb-err active:bg-wb-panel"
					onclick={() => {
						settingsOpen = false;
						client.disconnect();
					}}
				>
					Disconnect
				</button>
			</div>
		</div>
	</Sheet>
{/if}

{#if reviewFolder}
	<ProjectReviewSheet
		{client}
		folder={reviewFolder}
		initialTab={reviewTab}
		accountId={client.accountId}
		onClose={() => (reviewFolder = null)}
	/>
{/if}
