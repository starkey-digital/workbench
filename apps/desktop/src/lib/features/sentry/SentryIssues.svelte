<script lang="ts">
	import UsersIcon from '@lucide/svelte/icons/users';
	import { formatRelativeTime, plural } from '$lib/utils/format';
	import { getSentryStore } from '$stores/context';
	import { compact, issueKey, PROBLEM_TONE, problemOf } from '@workbench/control-plane-ui/sentry';
	import SentryFixButton from './SentryFixButton.svelte';
	import Sparkline from './Sparkline.svelte';

	const sentry = getSentryStore();

	/** Rows drawn before "Show more": thousands of issues would stall the page. */
	const PAGE = 100;
	let shown = $state(PAGE);

	const LEVEL_DOT: Record<string, string> = {
		fatal: 'bg-wb-err',
		error: 'bg-wb-err',
		warning: 'bg-wb-warn'
	};
</script>

<ul aria-label="Issues">
	{#each sentry.issues.slice(0, shown) as issue (issueKey(issue))}
		{@const problem = problemOf(issue)}
		{@const picked = !!sentry.selected && issueKey(sentry.selected) === issueKey(issue)}
		<li
			class={[
				'group relative border-b border-wb-hair-soft',
				picked ? 'bg-wb-panel2' : 'hover:bg-wb-panel2/60'
			]}
		>
			<button
				type="button"
				class="flex h-12 w-full items-center gap-3 px-3 text-left"
				aria-pressed={picked}
				onclick={() => sentry.select(picked ? null : issue)}
			>
				<span
					class={['size-1.5 shrink-0 rounded-full', LEVEL_DOT[issue.level] ?? 'bg-wb-ink-soft']}
					title={issue.level}
				></span>
				<span class="min-w-0 flex-1">
					<span class="block truncate text-xs text-wb-ink">{issue.title}</span>
					<span class="block truncate font-mono text-[10.5px] text-wb-ink-soft">
						{issue.shortId}{issue.culprit && ` · ${issue.culprit}`}
					</span>
				</span>
				{#if problem}
					<span
						class={[
							'shrink-0 rounded-full border px-1.5 py-px text-[10.5px]',
							PROBLEM_TONE[problem]
						]}>{problem}</span
					>
				{/if}
				<!-- With an issue open beside the list there's room for only what tells rows apart. -->
				{#if !sentry.selected}
					<Sparkline trend={issue.trend} period={sentry.period} />
				{/if}
				<span
					class="w-12 shrink-0 text-right font-mono text-[11px] text-wb-ink"
					title={plural(issue.events, 'event')}>{compact(issue.events)}</span
				>
				{#if !sentry.selected}
					<span
						class="flex w-14 shrink-0 items-center justify-end gap-1 font-mono text-[11px] text-wb-ink-mute"
						aria-label={plural(issue.users, 'user')}
					>
						<UsersIcon class="size-3" />
						{compact(issue.users)}
					</span>
				{/if}
				<span class="w-9 shrink-0 text-right text-[11px] text-wb-ink-mute"
					>{formatRelativeTime(issue.lastSeen, sentry.now)}</span
				>
			</button>
			<!-- Over the last cells, so it takes no room from the title. -->
			{#if !sentry.selected}
				<SentryFixButton
					{issue}
					class="absolute top-3 right-3 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
				/>
			{/if}
		</li>
	{:else}
		<li class="px-3 py-8 text-center text-xs text-wb-ink-soft">
			{sentry.failures.length > 0
				? 'Nothing here in what could be read.'
				: 'No unresolved issues here.'}
		</li>
	{/each}
</ul>
{#if sentry.issues.length > shown}
	<button
		type="button"
		class="h-9 w-full text-[11px] text-wb-ink-mute hover:text-wb-ink"
		onclick={() => (shown += PAGE)}
	>
		Show more ({sentry.issues.length - shown} left)
	</button>
{/if}
