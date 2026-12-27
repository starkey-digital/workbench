<script lang="ts">
	import XIcon from '@lucide/svelte/icons/x';
	import * as Select from '@workbench/ui/select';
	import { iconButton } from '$features/sidebar/styles';
	import { getSentryStore } from '$stores/context';
	import type { SentryProjectRef } from '$types/sentry';
	import { sentryKey } from '@workbench/control-plane-ui/sentry';

	/** The Sentry projects a Workbench project is linked to, in its dialog. */
	let {
		links,
		onChange
	}: { links: SentryProjectRef[]; onChange: (links: SentryProjectRef[]) => void } = $props();

	const sentry = getSentryStore();
	const linked = $derived(links.map(sentryKey));
	const others = $derived(sentry.projects.filter((p) => !linked.includes(sentryKey(p))));

	function add(key: string) {
		const project = others.find((p) => sentryKey(p) === key);
		if (!project) return;
		const { server, org, project: slug } = project;
		onChange([...links, { server, org, project: slug }]);
	}
</script>

<div class="grid gap-1.5">
	<label class="text-sm font-medium" for="project-sentry"
		>Sentry projects <span class="font-normal text-muted-foreground">(optional)</span></label
	>
	{#if links.length > 0}
		<ul class="grid gap-1">
			{#each links as link (sentryKey(link))}
				<li class="flex items-center gap-2 rounded-md border border-border px-2 py-1 text-xs">
					<span class="min-w-0 flex-1 truncate font-mono" title={link.server}
						>{link.org}/{link.project}</span
					>
					<button
						type="button"
						class={iconButton}
						aria-label="Unlink {link.org}/{link.project}"
						onclick={() => onChange(links.filter((l) => l !== link))}
					>
						<XIcon class="size-3" />
					</button>
				</li>
			{/each}
		</ul>
	{/if}
	<!-- Stays blank: picking one adds it to the list above. -->
	<Select.Root type="single" value="" onValueChange={add} disabled={others.length === 0}>
		<Select.Trigger id="project-sentry" class="w-full">Link a Sentry project</Select.Trigger>
		<Select.Content>
			{#each others as project (sentryKey(project))}
				<Select.Item value={sentryKey(project)}>{project.org}/{project.project}</Select.Item>
			{/each}
		</Select.Content>
	</Select.Root>
</div>
