<script lang="ts">
	import LoaderIcon from '@lucide/svelte/icons/loader';
	import SparklesIcon from '@lucide/svelte/icons/sparkles';
	import { getSentryStore } from '$stores/context';
	import type { SentryIssue } from '$types/sentry';

	let { issue, class: className }: { issue: SentryIssue; class?: string } = $props();

	const sentry = getSentryStore();
	const starting = $derived(sentry.fixing === issue.id);
</script>

<button
	type="button"
	class={[
		'flex h-6 shrink-0 items-center gap-1.5 rounded-[5px] bg-wb-accent px-2 text-[11px] font-semibold text-wb-accent-ink hover:bg-wb-accent/90 disabled:pointer-events-none disabled:opacity-50',
		className
	]}
	title="Start a Claude session on this issue in its linked project"
	disabled={sentry.fixing !== null}
	onclick={() => sentry.fix(issue)}
>
	{#if starting}
		<LoaderIcon class="size-3 animate-spin" />
	{:else}
		<SparklesIcon class="size-3" />
	{/if}
	Fix with Claude
</button>
