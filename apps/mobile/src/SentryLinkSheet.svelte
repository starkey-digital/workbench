<script lang="ts">
	import type { SentryIssue } from '@workbench/types';
	import type { MobileClient } from './client.svelte.ts';
	import { baseName, tildePath } from './home-format.ts';
	import MenuGroup from './MenuGroup.svelte';
	import MenuRow from './MenuRow.svelte';
	import type { MobileSentry } from './mobile-sentry.svelte.ts';
	import Sheet from './Sheet.svelte';

	/** Picks the project whose code reports an issue; the fix then starts there. */
	let {
		client,
		sentry,
		issue
	}: { client: MobileClient; sentry: MobileSentry; issue: SentryIssue } = $props();

	const projects = $derived(
		client
			.store!.projects.map((project) => ({ project, name: project.name || baseName(project.path) }))
			.sort((a, b) => a.name.localeCompare(b.name))
	);
	const close = () => (sentry.linking = null);
</script>

<Sheet
	label="Which project is {issue.project}?"
	title="Which project is {issue.project}?"
	onClose={sentry.fixing ? undefined : close}
>
	<MenuGroup
		note="{issue.org}/{issue.project} is linked to the one you pick, and Claude starts there. Next time it starts straight away."
	>
		{#each projects as { project, name } (project.path)}
			<MenuRow
				label={name}
				detail={tildePath(project.path)}
				disabled={sentry.fixing}
				onclick={() => sentry.link(project)}
			/>
		{/each}
	</MenuGroup>
</Sheet>
