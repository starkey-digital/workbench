<script lang="ts">
	import {
		KIND_LABELS,
		PERIOD_LABELS,
		SORT_LABELS,
		type IssueKind,
		type IssueSort
	} from '@workbench/control-plane-ui/sentry';
	import type { SentryPeriod } from '@workbench/types';
	import MenuGroup from './MenuGroup.svelte';
	import type { MobileSentry } from './mobile-sentry.svelte.ts';
	import SelectRow from './SelectRow.svelte';
	import Sheet from './Sheet.svelte';

	/** Which issues the Sentry screen shows, and in what order. */
	let { sentry, onClose }: { sentry: MobileSentry; onClose: () => void } = $props();

	const labelled = (labels: Record<string, string>) =>
		Object.entries(labels).map(([id, label]) => ({ id, label }));
	/** `''` stands for no filter. */
	const anyOf = (all: string, names: string[]) => [
		{ id: '', label: all },
		...names.map((name) => ({ id: name, label: name }))
	];
</script>

<Sheet label="Filters" title="Filters" {onClose}>
	<MenuGroup>
		<SelectRow
			label="Period"
			value={sentry.period}
			options={labelled(PERIOD_LABELS)}
			onPick={(id) => sentry.setPeriod(id as SentryPeriod)}
		/>
		<SelectRow
			label="Organization"
			value={sentry.filter.org ?? ''}
			options={anyOf('All', sentry.orgs)}
			onPick={(id) => sentry.setFilter({ org: id || null, row: null })}
		/>
		<SelectRow
			label="Environment"
			value={sentry.environment ?? ''}
			options={anyOf('All', sentry.environments)}
			onPick={(id) => sentry.setEnvironment(id || null)}
		/>
		<SelectRow
			label="Issues"
			value={sentry.filter.kind}
			options={labelled(KIND_LABELS)}
			onPick={(id) => sentry.setFilter({ kind: id as IssueKind })}
		/>
		<SelectRow
			label="Sort by"
			value={sentry.sort}
			options={labelled(SORT_LABELS)}
			onPick={(id) => (sentry.sort = id as IssueSort)}
		/>
	</MenuGroup>
</Sheet>
