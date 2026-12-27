<script lang="ts">
	import { AgentIcon } from '@workbench/ui/agent-icon';
	import { onMount } from 'svelte';
	import type { Attachment } from 'svelte/attachments';
	import BugIcon from '@lucide/svelte/icons/bug';
	import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';
	import SettingsIcon from '@lucide/svelte/icons/settings';
	import { shortPath } from '@workbench/chat-ui';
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
	import { iconButton, primaryButton, secondaryButton } from './controls.ts';
	import MachinesSheet from './MachinesSheet.svelte';
	import MenuGroup from './MenuGroup.svelte';
	import MenuRow from './MenuRow.svelte';
	import Notice from './Notice.svelte';
	import { paneTitle } from './panes.ts';
	import ProjectList from './ProjectList.svelte';
	import ProjectScreen from './ProjectScreen.svelte';
	import RunningList from './RunningList.svelte';
	import { sentrySummary } from './sentry-format.ts';
	import SentryIssueScreen from './SentryIssueScreen.svelte';
	import SentryScreen from './SentryScreen.svelte';
	import SettingsScreen from './SettingsScreen.svelte';
	import Spinner from './Spinner.svelte';

	let { client, updater }: { client: MobileClient; updater: AppUpdater } = $props();

	const store = $derived(client.store!);
	let settingsOpen = $state(false);
	let machinesOpen = $state(false);
	/** Gone from the host (removed here or anywhere): its screen goes too. */
	const project = $derived(store.projects.find((p) => p.path === client.home.project));
	const sentry = $derived(client.sentry);
	const machineName = $derived(client.machine?.name ?? client.connection?.url ?? '');
	const hostUpdate = $derived(!!client.hostUpdate?.status?.available);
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
		<span class="flex min-w-0 items-center gap-1.5 text-[12px] text-wb-ink-mute">
			<span class="size-1.5 shrink-0 animate-pulse rounded-full bg-wb-accent"></span>
			<span class="truncate">{label}</span>
		</span>
	{/if}
{/snippet}

{#snippet sectionTitle(label: string, count?: number, dot?: boolean)}
	<h2 class="flex items-center gap-2 px-1 text-[17px] font-semibold">
		{#if dot}<span class="size-2 animate-pulse rounded-full bg-wb-warn"></span>{/if}
		{label}
		{#if count !== undefined}<span class="font-normal text-wb-ink-mute">{count}</span>{/if}
	</h2>
{/snippet}

<!-- Inert while a screen covers it, so focus and screen readers stay on that one. -->
<div
	class="screen-fade flex h-full flex-col bg-wb-bg text-wb-ink"
	inert={!!project || settingsOpen || sentry?.open}
>
	<header
		class="flex shrink-0 items-center gap-1.5 border-b border-wb-hair bg-wb-rail pr-1 pl-4"
		style="padding-top: env(safe-area-inset-top); min-height: calc(3.5rem + env(safe-area-inset-top));"
	>
		<span class="text-[15px] font-semibold tracking-tight">Workbench</span>
		{#if machineTasks}
			<span
				class="flex min-w-0 shrink items-center gap-1.5 rounded-full bg-wb-panel2 px-2 py-0.5 text-[12px] text-wb-ink-mute"
			>
				<span class="size-1.5 shrink-0 animate-pulse rounded-full bg-wb-accent"></span>
				<span class="truncate"
					><span class="sr-only">Running on this machine: </span>{machineTasks}</span
				>
			</span>
		{/if}
		<button
			type="button"
			class="ml-auto flex h-11 min-w-0 items-center gap-2 rounded-xl px-3 text-[14px] text-wb-ink-mute active:bg-wb-panel2"
			aria-label="Machine: {machineName}, {status}. Switch machine"
			onclick={() => (machinesOpen = true)}
		>
			<span
				class={cn(
					'size-2 shrink-0 rounded-full',
					client.connecting ? 'animate-pulse bg-wb-warn' : client.online ? 'bg-wb-ok' : 'bg-wb-err'
				)}
			></span>
			<span class="truncate font-medium">{machineName}</span>
			<ChevronDownIcon class="size-4 shrink-0" />
		</button>
		<button
			type="button"
			class="{iconButton} relative"
			aria-label={hostUpdate ? 'Settings, host update available' : 'Settings'}
			onclick={() => (settingsOpen = true)}
		>
			<SettingsIcon class="size-5" />
			{#if hostUpdate}
				<span class="absolute top-2 right-2 size-2 rounded-full bg-wb-accent"></span>
			{/if}
		</button>
	</header>

	<main
		{@attach keepScroll}
		class="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain px-4 py-4"
	>
		<Notice {client} />

		{#if needsYou.length > 0}
			<section class="flex flex-col gap-2">
				{@render sectionTitle('Needs you', needsYou.length, true)}
				{#each needsYou as entry (entry.pane.id)}
					{@const pane = entry.pane}
					{@const waiting = pane.waiting!}
					{@const sessionId = pane.sessionId!}
					{@const answered = client.answering.get(waiting.id)}
					<div
						class="flex flex-col gap-3 rounded-2xl border border-wb-warn/35 bg-wb-warn/[0.07] p-4"
					>
						<div class="flex items-center gap-2 text-[13px]">
							{#if pane.kind !== 'shell'}<AgentIcon agent={pane.kind} class="size-3.5" />{/if}
							<span class="font-semibold text-wb-warn">{waitingLabel(waiting)}</span>
							{#if pane.kind === 'codex'}
								<span class="rounded bg-wb-panel2 px-1.5 py-px font-mono text-[12px] text-wb-codex"
									>codex</span
								>
							{/if}
							{#if pane.waitingSince}
								<span class="ml-auto text-[13px] text-wb-ink-mute"
									>{age(pane.waitingSince, now)}</span
								>
							{/if}
						</div>
						<span class="truncate text-[15px] font-semibold">{paneTitle(entry)}</span>
						{@render runningTasks(pane.runningTasks)}
						{#if answerableFromHome(waiting)}
							<code
								class="truncate rounded-md border border-wb-hair bg-wb-rail px-3 py-2 font-mono text-[12.5px]"
								>{shortPath(
									waiting.preview,
									entry.workspace.worktreePath ?? entry.workspace.projectPath
								)}</code
							>
						{/if}
						<div class="flex gap-2">
							{#if answerableFromHome(waiting)}
								<button
									type="button"
									class="{primaryButton} flex-1 px-2"
									disabled={!!answered}
									onclick={() => client.answer(sessionId, waiting.id, 'allow')}
								>
									{#if answered === 'allow'}<Spinner class="size-3.5" />{/if}
									Allow
								</button>
							{/if}
							<button
								type="button"
								class="{secondaryButton} flex-1 px-2"
								onclick={() => client.openPane(pane.id, waiting.inTerminal ? 'terminal' : 'chat')}
							>
								{answerableFromHome(waiting) ? 'Open' : 'Review'}
							</button>
							{#if answerableFromHome(waiting)}
								<button
									type="button"
									class="{secondaryButton} flex-1 px-2 text-wb-err"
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

		{#if sentry && sentry.accounts.length > 0}
			<MenuGroup>
				<MenuRow
					icon={BugIcon}
					label="Sentry"
					detail={sentrySummary(sentry)}
					more
					onclick={() => sentry.show()}
				/>
			</MenuGroup>
		{/if}

		<ProjectList {client} />
	</main>
</div>

{#if machinesOpen}
	<MachinesSheet {client} onClose={() => (machinesOpen = false)} />
{/if}

{#if project}
	<ProjectScreen {client} {project} />
{/if}

{#if sentry?.open}
	<SentryScreen {client} {sentry} />
	{#if sentry.selected}
		{#key sentry.selected}
			<SentryIssueScreen {client} {sentry} issue={sentry.selected} />
		{/key}
	{/if}
{/if}

{#if settingsOpen}
	<SettingsScreen {client} {updater} onClose={() => (settingsOpen = false)} />
{/if}
