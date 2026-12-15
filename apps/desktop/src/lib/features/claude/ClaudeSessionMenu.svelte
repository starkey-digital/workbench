<script lang="ts">
	import HistoryIcon from '@lucide/svelte/icons/history';
	import * as DropdownMenu from '@workbench/ui/dropdown-menu';
	import { getClaudeSessionStore } from '$stores/context';
	import { formatSessionDate } from '$lib/utils/format';

	const claudeSessionStore = getClaudeSessionStore();

	/** A submenu of a workspace's past Claude or Codex sessions, looked up as it opens. */
	let {
		type = 'claude',
		cwd,
		onResume
	}: {
		type?: 'claude' | 'codex';
		/** The workspace's cwd, whose sessions it lists. */
		cwd: string;
		onResume: (sessionId: string, label: string) => void;
	} = $props();

	const sessions = $derived(claudeSessionStore.discoveredFor(cwd, type));
</script>

<DropdownMenu.Sub
	onOpenChange={(open) => {
		if (open) void claudeSessionStore.discoverSessions(cwd, type);
	}}
>
	<DropdownMenu.SubTrigger>
		<HistoryIcon class="size-3.5" />
		{type === 'codex' ? 'Codex' : 'Claude'} history
	</DropdownMenu.SubTrigger>
	<DropdownMenu.SubContent class="max-h-80 w-72 overflow-y-auto">
		{#if sessions.length === 0}
			<div class="px-2 py-3 text-center text-xs text-muted-foreground">No past sessions found</div>
		{:else}
			{#each sessions as session (session.sessionId)}
				<DropdownMenu.Item onclick={() => onResume(session.sessionId, session.label)}>
					<div class="flex flex-col gap-0.5">
						<span class="line-clamp-1 text-xs font-medium">{session.label}</span>
						<span class="text-[10px] text-muted-foreground"
							>{formatSessionDate(session.timestamp)}</span
						>
					</div>
				</DropdownMenu.Item>
			{/each}
		{/if}
	</DropdownMenu.SubContent>
</DropdownMenu.Sub>
