<script lang="ts">
	import { Button } from '@workbench/ui/button';
	import * as Dialog from '@workbench/ui/dialog';
	import * as Select from '@workbench/ui/select';
	import { attempt } from '$lib/utils/attempt';
	import { getProjectStore, getSentryStore } from '$stores/context';
	import type { SentryIssue, SentryProjectRef } from '$types/sentry';

	/** Picks the Workbench project a Sentry project reports to. */
	let { linking }: { linking: { ref: SentryProjectRef; fix?: SentryIssue } } = $props();

	const sentry = getSentryStore();
	const projects = getProjectStore();

	let path = $state('');
	const picked = $derived(projects.getByPath(path));

	const close = () => (sentry.linking = null);
</script>

<Dialog.Root open onOpenChange={(open) => !open && close()}>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>Link {linking.ref.org}/{linking.ref.project}</Dialog.Title>
			<Dialog.Description>
				Choose the project whose code reports these errors. A project can have several Sentry
				projects.
			</Dialog.Description>
		</Dialog.Header>
		<Select.Root type="single" bind:value={path}>
			<Select.Trigger class="w-full" aria-label="Workbench project">
				{picked?.name ?? 'Choose a project'}
			</Select.Trigger>
			<Select.Content>
				{#each projects.projects as project (project.path)}
					<Select.Item value={project.path}>{project.name}</Select.Item>
				{/each}
			</Select.Content>
		</Select.Root>
		<Dialog.Footer>
			<Button type="button" variant="ghost" onclick={close}>Cancel</Button>
			<Button
				type="button"
				disabled={!path}
				onclick={() => attempt('link the project', () => sentry.link(path))}
			>
				{linking.fix ? 'Link and fix with Claude' : 'Link'}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
