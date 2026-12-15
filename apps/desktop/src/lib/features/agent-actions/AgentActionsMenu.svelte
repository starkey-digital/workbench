<script lang="ts">
	import PlayIcon from '@lucide/svelte/icons/play';
	import { Button } from '@workbench/ui/button';
	import * as DropdownMenu from '@workbench/ui/dropdown-menu';
	import type { ProjectWorkspace } from '$types/workbench';
	import AgentActionsItems from './AgentActionsItems.svelte';

	let { workspace }: { workspace: ProjectWorkspace } = $props();
</script>

<DropdownMenu.Root>
	<DropdownMenu.Trigger>
		{#snippet child({ props })}
			<Button {...props} type="button" variant="outline">
				<PlayIcon class="size-4" />
				Run Action
			</Button>
		{/snippet}
	</DropdownMenu.Trigger>
	<DropdownMenu.Content align="end" class="max-h-80 w-72 overflow-y-auto">
		<AgentActionsItems {workspace} />
	</DropdownMenu.Content>
</DropdownMenu.Root>
