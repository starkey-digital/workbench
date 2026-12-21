<script lang="ts">
	import { AgentIcon } from '@workbench/ui/agent-icon';
	import type { ProjectConfig } from '@workbench/types';
	import type { MobileClient } from './client.svelte.ts';
	import { baseName, tildePath } from './home-format.ts';
	import { matchParts } from './match-parts.ts';

	/** A project on Home: tap it for its screen, or its button to start Claude straight away. */
	let {
		client,
		project,
		live,
		highlight = ''
	}: {
		client: MobileClient;
		project: ProjectConfig;
		/** Chats running in this project. */
		live: number;
		/** Search text to mark in the project name. */
		highlight?: string;
	} = $props();

	const name = $derived(project.name || baseName(project.path));
</script>

<div class="flex items-stretch">
	<button
		type="button"
		class="flex min-h-15 min-w-0 flex-1 flex-col justify-center gap-0.5 py-2 pr-2 pl-4 text-left active:bg-wb-panel2"
		onclick={() => client.home.openProject(project.path)}
	>
		<span class="w-full truncate text-[15px] font-medium"
			>{#each matchParts(name, highlight) as part, i (i)}{#if part.match}<mark
						class="rounded-sm bg-wb-accent/25 text-wb-ink">{part.text}</mark
					>{:else}{part.text}{/if}{/each}</span
		>
		<span class="flex w-full items-center gap-2 text-[12px]">
			{#if live > 0}<span class="shrink-0 font-medium text-wb-ok">{live} live</span>{/if}
			<span class="truncate font-mono text-wb-ink-mute">{tildePath(project.path)}</span>
		</span>
	</button>
	<button
		type="button"
		class="grid w-14 shrink-0 place-items-center text-wb-claude active:bg-wb-panel2 disabled:opacity-50"
		aria-label="Start Claude in {name}"
		disabled={!!client.screens.starting}
		onclick={() => client.start('claude', { projectPath: project.path })}
	>
		<span class="grid size-9 place-items-center rounded-xl bg-wb-panel2">
			<AgentIcon agent="claude" class="size-4.5" />
		</span>
	</button>
</div>
