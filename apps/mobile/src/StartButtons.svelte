<script lang="ts">
	import { AgentIcon } from '@workbench/ui/agent-icon';
	import SquareTerminalIcon from '@lucide/svelte/icons/square-terminal';
	import type { Folder, MobileClient } from './client.svelte.ts';
	import { primaryButton, secondaryButton } from './controls.ts';

	/** Start Claude (in the phone's default view), Codex or a terminal in a folder: a new tab on the host. */
	let {
		client,
		folder,
		name,
		disabled = false
	}: { client: MobileClient; folder: Folder; name: string; disabled?: boolean } = $props();
	/** One start at a time: the host shows it before another can go. */
	const busy = $derived(disabled || !!client.screens.starting);
</script>

<div class="flex gap-2">
	<button
		type="button"
		class="{primaryButton} flex-[1.3] px-2"
		aria-label="Start Claude in {name}"
		disabled={busy}
		onclick={() => client.start('claude', folder)}
	>
		<AgentIcon agent="claude" class="size-4.5 text-current" />Claude
	</button>
	<button
		type="button"
		class="{secondaryButton} flex-1 px-2"
		aria-label="Start a Codex chat in {name}"
		disabled={busy}
		onclick={() => client.start('codex', folder)}
	>
		<AgentIcon agent="codex" class="size-4.5 text-wb-codex" />Codex
	</button>
	<button
		type="button"
		class="{secondaryButton} flex-1 px-2"
		aria-label="Open a terminal in {name}"
		disabled={busy}
		onclick={() => client.start('shell', folder)}
	>
		<SquareTerminalIcon class="size-4.5 shrink-0 text-wb-ink-mute" />Terminal
	</button>
</div>
