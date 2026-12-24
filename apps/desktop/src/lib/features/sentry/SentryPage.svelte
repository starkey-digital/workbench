<script lang="ts">
	import BugIcon from '@lucide/svelte/icons/bug';
	import LoaderIcon from '@lucide/svelte/icons/loader';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import TrashIcon from '@lucide/svelte/icons/trash-2';
	import XIcon from '@lucide/svelte/icons/x';
	import { Button } from '@workbench/ui/button';
	import * as Popover from '@workbench/ui/popover';
	import * as Select from '@workbench/ui/select';
	import ConfirmDialog from '$components/ConfirmDialog.svelte';
	import { iconButton, outlineButton, sectionLabel } from '$features/sidebar/styles';
	import { ConfirmAction } from '$lib/utils/confirm-action.svelte';
	import { formatRelativeTime, plural } from '$lib/utils/format';
	import { getSentryStore } from '$stores/context';
	import type { SentryAccountInfo, SentryPeriod } from '$types/sentry';
	import type { IssueKind, IssueSort } from './sentry-view';
	import SentryAccountDialog from './SentryAccountDialog.svelte';
	import SentryIssues from './SentryIssues.svelte';
	import SentryIssueView from './SentryIssueView.svelte';
	import SentryLinkDialog from './SentryLinkDialog.svelte';
	import SentryProjects from './SentryProjects.svelte';

	const sentry = getSentryStore();

	const accountName = (id: string) => sentry.accounts.find((a) => a.id === id)?.name ?? 'Sentry';
	const pickedRow = $derived(sentry.rows.find((r) => r.key === sentry.filter.row));

	let accountDialog = $state.raw<{ editing: SentryAccountInfo | null } | null>(null);
	let accountsOpen = $state(false);
	const removal = new ConfirmAction<SentryAccountInfo>();

	function editAccount(editing: SentryAccountInfo | null) {
		accountsOpen = false;
		accountDialog = { editing };
	}

	function removeAccount(account: SentryAccountInfo) {
		accountsOpen = false;
		removal.request(account);
	}

	/** Select values are strings; this one stands for no filter. */
	const ANY = '*';
	const PERIODS: Record<SentryPeriod, string> = { '24h': 'Last 24 hours', '14d': 'Last 14 days' };
	const KINDS: Record<IssueKind, string> = {
		all: 'All unresolved',
		problems: 'Changed for the worse',
		escalating: 'Escalating',
		regressed: 'Regressed',
		new: 'New'
	};
	const SORTS: Record<IssueSort, string> = {
		lastSeen: 'Last seen',
		events: 'Most events',
		users: 'Most users'
	};
</script>

{#snippet picker(
	label: string,
	value: string,
	options: Record<string, string>,
	onPick: (value: string) => void
)}
	<Select.Root type="single" {value} onValueChange={onPick}>
		<Select.Trigger size="sm" class="gap-1 px-2 text-[11px] data-[size=sm]:h-6" aria-label={label}>
			{options[value]}
		</Select.Trigger>
		<Select.Content>
			{#each Object.entries(options) as [key, name] (key)}
				<Select.Item value={key}>{name}</Select.Item>
			{/each}
		</Select.Content>
	</Select.Root>
{/snippet}

{#snippet anyOf(
	label: string,
	names: string[],
	value: string | null,
	onPick: (v: string | null) => void
)}
	{@render picker(
		label,
		value ?? ANY,
		{ [ANY]: label, ...Object.fromEntries(names.map((n) => [n, n])) },
		(v) => onPick(v === ANY ? null : v)
	)}
{/snippet}

<div class="flex h-full min-h-0 flex-col bg-wb-bg">
	<header
		class="flex h-[38px] shrink-0 items-center gap-1.5 border-b border-wb-hair bg-wb-panel px-3"
	>
		<BugIcon class="size-3.5 text-wb-ink-mute" />
		<h1 class="mr-2 text-xs font-semibold text-wb-ink">Sentry</h1>
		{#if sentry.accounts.length > 0}
			{@render picker('Period', sentry.period, PERIODS, (v) => sentry.setPeriod(v as SentryPeriod))}
			{@render anyOf('All organizations', sentry.orgs, sentry.filter.org, (org) =>
				sentry.setFilter({ org, row: null })
			)}
			{@render anyOf('All environments', sentry.environments, sentry.environment, (v) =>
				sentry.setEnvironment(v)
			)}
			<div class="flex-1"></div>
			{#if sentry.fetchedAt}
				<span class="text-[11px] text-wb-ink-soft">
					Updated {formatRelativeTime(new Date(sentry.fetchedAt).toISOString(), sentry.now)}
				</span>
			{/if}
			<button
				type="button"
				class={iconButton}
				aria-label="Refresh"
				title="Refresh"
				disabled={sentry.loading}
				onclick={() => sentry.refresh()}
			>
				<RefreshCwIcon class={['size-3', sentry.loading && 'animate-spin']} />
			</button>
			<Popover.Root bind:open={accountsOpen}>
				<Popover.Trigger class={outlineButton}>
					{plural(sentry.accounts.length, 'account')}
				</Popover.Trigger>
				<Popover.Content align="end" class="w-72 p-1">
					<ul>
						{#each sentry.accounts as account (account.id)}
							<li class="flex items-center gap-1 px-2 py-1.5">
								<span class="min-w-0 flex-1">
									<span class="block truncate text-xs text-wb-ink">{account.name}</span>
									<span class="block truncate font-mono text-[10.5px] text-wb-ink-soft"
										>{account.server}</span
									>
								</span>
								<button
									type="button"
									class={iconButton}
									aria-label="Edit {account.name}"
									onclick={() => editAccount(account)}
								>
									<PencilIcon class="size-3" />
								</button>
								<button
									type="button"
									class={iconButton}
									aria-label="Remove {account.name}"
									onclick={() => removeAccount(account)}
								>
									<TrashIcon class="size-3" />
								</button>
							</li>
						{/each}
					</ul>
					<button
						type="button"
						class="flex h-8 w-full items-center gap-1.5 rounded-[5px] px-2 text-xs text-wb-ink-mute hover:bg-wb-panel2 hover:text-wb-ink"
						onclick={() => editAccount(null)}
					>
						<PlusIcon class="size-3" />
						Add account
					</button>
				</Popover.Content>
			</Popover.Root>
		{:else}
			<div class="flex-1"></div>
		{/if}
		<button
			type="button"
			class={iconButton}
			aria-label="Close Sentry"
			title="Back to the terminals"
			onclick={() => sentry.toggle()}
		>
			<XIcon class="size-3" />
		</button>
	</header>

	{#if sentry.accounts.length === 0}
		<div class="m-auto max-w-sm text-center">
			<p class="text-sm text-wb-ink">See what's going wrong in every project</p>
			<p class="mt-1 text-xs text-wb-ink-mute">
				Add a Sentry account to list the issues of all its organizations here. You can add several,
				self-hosted or sentry.io.
			</p>
			<Button size="sm" class="mt-4" onclick={() => editAccount(null)}>Add a Sentry account</Button>
		</div>
	{:else}
		{#if sentry.error || sentry.failures.length > 0 || sentry.truncated.length > 0}
			<div
				class="shrink-0 border-b border-wb-hair bg-wb-warn/10 px-3 py-1.5 text-[11px] text-wb-ink"
			>
				{#if sentry.error}
					<p>Couldn't read Sentry: {sentry.error}</p>
				{/if}
				{#each sentry.failures as failure (`${failure.accountId}/${failure.org}`)}
					<p>
						<span class="font-medium"
							>{accountName(failure.accountId)}{failure.org && ` · ${failure.org}`}:</span
						>
						{failure.message}
					</p>
				{/each}
				{#if sentry.truncated.length > 0}
					<p>
						Only the 500 most recent issues of {sentry.truncated.join(', ')} are shown and counted.
					</p>
				{/if}
			</div>
		{/if}

		{#if !sentry.fetchedAt}
			{#if sentry.loading}
				<p class="m-auto flex items-center gap-2 text-xs text-wb-ink-soft">
					<LoaderIcon class="size-3 animate-spin" />
					Reading every organization…
				</p>
			{/if}
		{:else}
			<div class="flex min-h-0 flex-1">
				<div class="min-w-0 flex-1 overflow-y-auto">
					<SentryProjects />
					<div
						class="sticky top-0 z-20 flex h-9 items-center gap-1.5 border-b border-wb-hair bg-wb-bg px-3"
					>
						<h2 class={sectionLabel}>Issues</h2>
						<span class="font-mono text-[11px] text-wb-ink-soft">{sentry.issues.length}</span>
						{#if pickedRow}
							<button
								type="button"
								class={outlineButton}
								aria-label="Show every project's issues"
								onclick={() => sentry.setFilter({ row: null })}
							>
								{pickedRow.name}
								<XIcon class="size-3" />
							</button>
						{/if}
						<div class="flex-1"></div>
						{@render picker('Which issues', sentry.filter.kind, KINDS, (kind) =>
							sentry.setFilter({ kind: kind as IssueKind })
						)}
						{@render picker('Sort by', sentry.sort, SORTS, (v) => (sentry.sort = v as IssueSort))}
					</div>
					<SentryIssues />
				</div>
				{#if sentry.selected}
					<div class="w-[46%] shrink-0 border-l border-wb-hair">
						{#key sentry.selected}
							<SentryIssueView issue={sentry.selected} />
						{/key}
					</div>
				{/if}
			</div>
		{/if}
	{/if}
</div>

{#if accountDialog}
	<SentryAccountDialog editing={accountDialog.editing} onClose={() => (accountDialog = null)} />
{/if}
{#if sentry.linking}
	<SentryLinkDialog linking={sentry.linking} />
{/if}
<ConfirmDialog
	bind:open={removal.open}
	title="Remove Sentry account"
	description="Workbench deletes its token from this computer. Project links are kept for if you add it again."
	confirmLabel="Remove"
	destructive
	busy={removal.busy}
	error={removal.error}
	onConfirm={() => removal.confirm((account) => sentry.removeAccount(account.id))}
/>
