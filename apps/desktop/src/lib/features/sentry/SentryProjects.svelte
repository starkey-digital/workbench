<script lang="ts">
	import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';
	import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
	import LinkIcon from '@lucide/svelte/icons/link';
	import { outlineButton } from '$features/sidebar/styles';
	import { plural } from '$lib/utils/format';
	import { getSentryStore } from '$stores/context';
	import {
		compact,
		PROBLEM_TONE,
		PROBLEMS,
		type ProjectRow
	} from '@workbench/control-plane-ui/sentry';
	import Sparkline from './Sparkline.svelte';

	const sentry = getSentryStore();

	const rows = $derived(
		sentry.rows.filter(
			(r) => !sentry.filter.org || r.sources.some((s) => s.org === sentry.filter.org)
		)
	);
	const busy = $derived(rows.filter((r) => r.open > 0));
	const quiet = $derived(rows.filter((r) => r.open === 0));
	let showQuiet = $state(false);
</script>

{#snippet projectRow(row: ProjectRow)}
	{@const picked = sentry.filter.row === row.key}
	<li
		class={[
			'flex items-center border-b border-wb-hair-soft pr-3',
			picked ? 'bg-wb-panel2' : 'hover:bg-wb-panel2/60'
		]}
	>
		<button
			type="button"
			class="flex h-11 min-w-0 flex-1 items-center gap-3 pl-3 text-left"
			aria-pressed={picked}
			onclick={() => sentry.setFilter({ row: picked ? null : row.key })}
		>
			<span class="min-w-0 flex-1">
				<span class="block truncate text-xs font-medium text-wb-ink">{row.name}</span>
				<span class="block truncate font-mono text-[10.5px] text-wb-ink-soft">{row.detail}</span>
			</span>
			{#each PROBLEMS as problem (problem)}
				{#if row.problems[problem] > 0}
					<span
						class={[
							'shrink-0 rounded-full border px-1.5 py-px text-[10.5px]',
							PROBLEM_TONE[problem]
						]}
					>
						{row.problems[problem]}
						{problem}
					</span>
				{/if}
			{/each}
			<span class="w-14 shrink-0 text-right text-[11px] text-wb-ink-mute">{row.open} open</span>
			<!-- No room for it beside an open issue. -->
			{#if !sentry.selected}
				<Sparkline trend={row.trend} period={sentry.period} />
			{/if}
			<span
				class="w-12 shrink-0 text-right font-mono text-[11px] text-wb-ink"
				title={plural(row.events, 'event')}>{compact(row.events)}</span
			>
		</button>
		<span class="flex w-16 shrink-0 justify-end">
			{#if !row.path}
				<button
					type="button"
					class={outlineButton}
					title="Link to a Workbench project"
					onclick={() => (sentry.linking = { ref: row.sources[0] })}
				>
					<LinkIcon class="size-3" />
					Link
				</button>
			{/if}
		</span>
	</li>
{/snippet}

<section aria-label="Projects">
	<ul>
		{#each busy as row (row.key)}
			{@render projectRow(row)}
		{/each}
		{#if showQuiet}
			{#each quiet as row (row.key)}
				{@render projectRow(row)}
			{/each}
		{/if}
	</ul>
	{#if quiet.length > 0}
		<button
			type="button"
			class="flex h-8 w-full items-center gap-1.5 border-b border-wb-hair-soft px-3 text-[11px] text-wb-ink-mute hover:text-wb-ink"
			aria-expanded={showQuiet}
			onclick={() => (showQuiet = !showQuiet)}
		>
			{#if showQuiet}
				<ChevronDownIcon class="size-3" />
			{:else}
				<ChevronRightIcon class="size-3" />
			{/if}
			{plural(quiet.length, 'project')} with nothing unresolved
		</button>
	{/if}
</section>
