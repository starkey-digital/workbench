<script lang="ts">
	import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';
	import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import SlidersHorizontalIcon from '@lucide/svelte/icons/sliders-horizontal';
	import XIcon from '@lucide/svelte/icons/x';
	import {
		compact,
		issueKey,
		PERIOD_LABELS,
		PROBLEM_TONE,
		problemOf,
		PROBLEMS,
		type Problem,
		type ProjectRow
	} from '@workbench/control-plane-ui/sentry';
	import { useBack } from './back-navigation';
	import type { MobileClient } from './client.svelte.ts';
	import { iconButton, secondaryButton } from './controls.ts';
	import { age } from './home-format.ts';
	import MenuGroup from './MenuGroup.svelte';
	import MenuRow from './MenuRow.svelte';
	import type { MobileSentry } from './mobile-sentry.svelte.ts';
	import Notice from './Notice.svelte';
	import ScreenHeader from './ScreenHeader.svelte';
	import Segmented from './Segmented.svelte';
	import SentryFilterSheet from './SentryFilterSheet.svelte';
	import Spinner from './Spinner.svelte';

	/** What is going wrong in every project the machine's Sentry accounts see. */
	let { client, sentry }: { client: MobileClient; sentry: MobileSentry } = $props();

	/** Rows drawn before "Show more". */
	const PAGE = 50;
	const LEVEL_DOT: Record<string, string> = {
		fatal: 'bg-wb-err',
		error: 'bg-wb-err',
		warning: 'bg-wb-warn'
	};

	let shown = $state(PAGE);
	let showQuiet = $state(false);
	let filtering = $state(false);

	const rows = $derived(
		sentry.rows.filter(
			(r) => !sentry.filter.org || r.sources.some((s) => s.org === sentry.filter.org)
		)
	);
	const busy = $derived(rows.filter((r) => r.open > 0));
	const quiet = $derived(rows.filter((r) => r.open === 0));
	const pickedRow = $derived(sentry.rows.find((r) => r.key === sentry.filter.row));
	const filtered = $derived(
		!!sentry.filter.org || !!sentry.environment || sentry.filter.kind !== 'all'
	);
	const updated = $derived.by(() => {
		if (!sentry.fetchedAt) return '';
		const ago = age(sentry.fetchedAt, sentry.now);
		return ago === 'now' ? ', updated now' : `, updated ${ago} ago`;
	});

	const accountName = (id: string) => sentry.accounts.find((a) => a.id === id)?.name ?? 'Sentry';

	useBack(() => sentry.back());
</script>

{#snippet problemTag(problem: Problem, text: string)}
	<span class={['shrink-0 rounded-full border px-1.5 text-[12px]', PROBLEM_TONE[problem]]}
		>{text}</span
	>
{/snippet}

{#snippet projectRow(row: ProjectRow)}
	<button
		type="button"
		class="flex min-h-15 w-full items-center gap-3 px-4 py-2.5 text-left active:bg-wb-panel2"
		onclick={() => sentry.showProject(row.key)}
	>
		<span class="flex min-w-0 flex-1 flex-col gap-1">
			<span class="truncate text-[15px] font-medium">{row.name}</span>
			<span class="flex flex-wrap items-center gap-1.5 text-[13px] text-wb-ink-mute">
				{#each PROBLEMS as problem (problem)}
					{#if row.problems[problem] > 0}
						{@render problemTag(problem, `${row.problems[problem]} ${problem}`)}
					{/if}
				{/each}
				{row.open} unresolved
			</span>
		</span>
		<span class="flex shrink-0 flex-col items-end">
			<span class="font-mono text-[14px]">{compact(row.events)}</span>
			<span class="text-[12px] text-wb-ink-mute">{row.events === 1 ? 'event' : 'events'}</span>
		</span>
		<ChevronRightIcon class="size-4.5 shrink-0 text-wb-ink-soft" />
	</button>
{/snippet}

<!-- Inert while an issue covers it. -->
<div
	class="screen-in fixed inset-0 z-30 flex flex-col bg-wb-bg text-wb-ink"
	inert={!!sentry.selected}
>
	<ScreenHeader
		title="Sentry"
		subtitle="{PERIOD_LABELS[sentry.period]}{updated}"
		onBack={sentry.back}
	>
		{#snippet actions()}
			<button
				type="button"
				class={iconButton}
				aria-label="Refresh"
				disabled={sentry.loading}
				onclick={() => sentry.refresh()}
			>
				{#if sentry.loading}<Spinner class="size-5" />{:else}<RefreshCwIcon class="size-5" />{/if}
			</button>
			<button
				type="button"
				class="{iconButton} relative"
				aria-label={filtered ? 'Filters, some on' : 'Filters'}
				onclick={() => (filtering = true)}
			>
				<SlidersHorizontalIcon class="size-5" />
				{#if filtered}
					<span class="absolute top-2 right-2 size-2 rounded-full bg-wb-accent"></span>
				{/if}
			</button>
		{/snippet}
	</ScreenHeader>

	<!-- A picked tab starts at its top. -->
	{#key sentry.tab}<main
			class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-4 pt-4"
			style="padding-bottom: calc(1.5rem + env(safe-area-inset-bottom));"
		>
			<Notice {client} />

			{#if sentry.error || sentry.failures.length > 0 || sentry.truncated.length > 0}
				<div
					class="flex shrink-0 flex-col gap-1.5 rounded-xl border border-wb-warn/35 bg-wb-warn/[0.07] px-3.5 py-3 text-[13px] break-words"
				>
					{#if sentry.error}<p>Couldn't read Sentry: {sentry.error}</p>{/if}
					{#each sentry.failures as failure (`${failure.accountId}/${failure.org}`)}
						<p>
							<span class="font-semibold"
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
					<p class="px-1 text-[14px] text-wb-ink-mute" role="status">Reading every organization…</p>
				{/if}
			{:else}
				<Segmented
					label="Show"
					value={sentry.tab}
					options={[
						{ id: 'projects', label: 'Projects' },
						{ id: 'issues', label: `Issues (${sentry.issues.length})` }
					]}
					onPick={(tab) => (sentry.tab = tab)}
				/>

				{#if sentry.tab === 'projects'}
					{#if busy.length > 0}
						<MenuGroup>
							{#each busy as row (row.key)}{@render projectRow(row)}{/each}
						</MenuGroup>
					{/if}
					{#if quiet.length > 0}
						<MenuGroup>
							<MenuRow
								label="{quiet.length} {quiet.length === 1
									? 'project'
									: 'projects'} with nothing unresolved"
								onclick={() => (showQuiet = !showQuiet)}
							>
								{#snippet trailing()}
									<ChevronDownIcon
										class={['size-4.5 shrink-0 text-wb-ink-soft', showQuiet && 'rotate-180']}
									/>
								{/snippet}
							</MenuRow>
							{#if showQuiet}
								{#each quiet as row (row.key)}<MenuRow
										label={row.name}
										detail={row.detail}
									/>{/each}
							{/if}
						</MenuGroup>
					{/if}
				{:else}
					{#if pickedRow}
						<button
							type="button"
							class="{secondaryButton} shrink-0 self-start"
							aria-label="Show every project's issues, not only {pickedRow.name}"
							onclick={() => sentry.setFilter({ row: null })}
						>
							<span class="truncate">{pickedRow.name}</span>
							<XIcon class="size-4.5 shrink-0" />
						</button>
					{/if}
					{#if sentry.issues.length > 0}
						<MenuGroup>
							{#each sentry.issues.slice(0, shown) as issue (issueKey(issue))}
								{@const problem = problemOf(issue)}
								<button
									type="button"
									class="flex w-full gap-3 px-4 py-3 text-left active:bg-wb-panel2"
									onclick={() => sentry.select(issue)}
								>
									<span
										class={[
											'mt-[7px] size-2 shrink-0 rounded-full',
											LEVEL_DOT[issue.level] ?? 'bg-wb-ink-soft'
										]}
									></span>
									<span class="flex min-w-0 flex-1 flex-col gap-1">
										<span class="sr-only">{issue.level}</span>
										<span class="line-clamp-2 text-[15px] break-words">{issue.title}</span>
										<span
											class="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-wb-ink-mute"
										>
											{#if problem}{@render problemTag(problem, problem)}{/if}
											<span class="font-mono text-[12px]">{issue.shortId}</span>
											<span>{compact(issue.events)} {issue.events === 1 ? 'event' : 'events'}</span>
											<span>{compact(issue.users)} {issue.users === 1 ? 'user' : 'users'}</span>
										</span>
									</span>
									<span class="shrink-0 text-[13px] text-wb-ink-mute"
										>{age(Date.parse(issue.lastSeen), sentry.now)}</span
									>
								</button>
							{/each}
						</MenuGroup>
						{#if sentry.issues.length > shown}
							<button
								type="button"
								class="{secondaryButton} shrink-0"
								onclick={() => (shown += PAGE)}
							>
								Show more ({sentry.issues.length - shown} left)
							</button>
						{/if}
					{:else}
						<p class="px-1 text-[14px] text-wb-ink-mute">
							{sentry.failures.length > 0
								? 'Nothing here in what could be read.'
								: 'No unresolved issues here.'}
						</p>
					{/if}
				{/if}
			{/if}
		</main>{/key}

	{#if sentry.settledLast}
		<div
			class="flex shrink-0 items-center gap-3 border-t border-wb-hair bg-wb-rail pt-1 pr-2 pl-4"
			style="padding-bottom: calc(0.25rem + env(safe-area-inset-bottom));"
			role="status"
		>
			<span class="min-w-0 flex-1 truncate text-[14px]"
				>{sentry.settledLast.issue.shortId} {sentry.settledLast.status}</span
			>
			<button
				type="button"
				class="h-11 shrink-0 rounded-xl px-3 text-[14px] font-semibold text-wb-accent active:bg-wb-panel2"
				onclick={() => sentry.undo()}>Undo</button
			>
		</div>
	{/if}
</div>

{#if filtering}
	<SentryFilterSheet {sentry} onClose={() => (filtering = false)} />
{/if}
