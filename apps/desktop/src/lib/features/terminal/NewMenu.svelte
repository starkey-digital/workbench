<script lang="ts">
	import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';
	import Columns2Icon from '@lucide/svelte/icons/columns-2';
	import PlayIcon from '@lucide/svelte/icons/play';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import Rows2Icon from '@lucide/svelte/icons/rows-2';
	import SquareTerminalIcon from '@lucide/svelte/icons/square-terminal';
	import { AgentIcon } from '@workbench/ui/agent-icon';
	import * as DropdownMenu from '@workbench/ui/dropdown-menu';
	import AgentActionsItems from '$features/agent-actions/AgentActionsItems.svelte';
	import ClaudeSessionMenu from '$features/claude/ClaudeSessionMenu.svelte';
	import { getClaudeSessionStore, getWorkspaceStore } from '$stores/context';
	import { effectivePath } from '$lib/utils/path';
	import { visibleSplit } from './split-view';
	import type { ProjectWorkspace } from '$types/workbench';

	/** Everything that starts something in a workspace: one click for a terminal, the rest under the chevron. */
	let { workspace }: { workspace: ProjectWorkspace } = $props();

	const workspaceStore = getWorkspaceStore();
	const claudeSessionStore = getClaudeSessionStore();

	let cwd = $derived(effectivePath(workspace));
	let split = $derived(visibleSplit(workspace));
	// Native panes are OS views CSS can't split.
	let canSplit = $derived(workspace.renderer !== 'native');

	const SPLITS = [
		{ direction: 'horizontal', label: 'Split right', Icon: Columns2Icon },
		{ direction: 'vertical', label: 'Split down', Icon: Rows2Icon }
	] as const;

	const half =
		'flex h-6 items-center bg-wb-accent text-wb-accent-ink transition-[transform,opacity] duration-100 ease-wb-out hover:opacity-90 focus-visible:ring-2 focus-visible:ring-wb-accent/50 focus-visible:outline-none active:scale-[0.97] motion-reduce:transition-none';
</script>

<div class="flex items-center">
	<button
		type="button"
		class={[half, 'gap-1 rounded-l-md pr-2 pl-1.5 text-[12px] font-semibold']}
		aria-label="New terminal"
		title="New terminal"
		onclick={() => void workspaceStore.addTerminalTab(workspace.id)}
	>
		<PlusIcon class="size-3.5" />
		New
	</button>
	<DropdownMenu.Root>
		<DropdownMenu.Trigger>
			{#snippet child({ props })}
				<button
					{...props}
					type="button"
					class={[half, 'rounded-r-md border-l border-wb-accent-ink/25 px-1']}
					aria-label="More ways to start"
				>
					<ChevronDownIcon class="size-3.5" />
				</button>
			{/snippet}
		</DropdownMenu.Trigger>
		<DropdownMenu.Content align="end" class="w-60">
			<DropdownMenu.Group>
				<DropdownMenu.GroupHeading class="text-[11px] font-medium text-muted-foreground"
					>Start</DropdownMenu.GroupHeading
				>
				<DropdownMenu.Item onclick={() => void workspaceStore.addTerminalTab(workspace.id)}>
					<SquareTerminalIcon class="size-3.5 text-wb-shell" />
					Terminal
				</DropdownMenu.Item>
				<DropdownMenu.Item onclick={() => claudeSessionStore.startSession(workspace.id)}>
					<AgentIcon agent="claude" class="size-3.5" />
					Claude session
				</DropdownMenu.Item>
				<DropdownMenu.Item onclick={() => claudeSessionStore.startSession(workspace.id, 'codex')}>
					<AgentIcon agent="codex" class="size-3.5" />
					Codex session
				</DropdownMenu.Item>
				<DropdownMenu.Sub>
					<DropdownMenu.SubTrigger>
						<PlayIcon class="size-3.5" />
						Agent action
					</DropdownMenu.SubTrigger>
					<DropdownMenu.SubContent class="max-h-80 w-72 overflow-y-auto">
						<AgentActionsItems {workspace} />
					</DropdownMenu.SubContent>
				</DropdownMenu.Sub>
			</DropdownMenu.Group>
			<DropdownMenu.Separator />
			<DropdownMenu.Group>
				<DropdownMenu.GroupHeading class="text-[11px] font-medium text-muted-foreground"
					>Resume</DropdownMenu.GroupHeading
				>
				<ClaudeSessionMenu
					type="claude"
					{cwd}
					onResume={(id, label) => claudeSessionStore.resumeSession(workspace.id, id, label)}
				/>
				<ClaudeSessionMenu
					type="codex"
					{cwd}
					onResume={(id, label) =>
						claudeSessionStore.resumeSession(workspace.id, id, label, 'codex')}
				/>
			</DropdownMenu.Group>
			{#if canSplit}
				<DropdownMenu.Separator />
				<DropdownMenu.Group>
					<DropdownMenu.GroupHeading class="text-[11px] font-medium text-muted-foreground"
						>Layout</DropdownMenu.GroupHeading
					>
					{#each SPLITS as s (s.direction)}
						<DropdownMenu.Item
							onclick={() => void workspaceStore.splitTerminal(workspace.id, s.direction)}
						>
							<s.Icon class="size-3.5" />
							{split?.direction === s.direction ? 'Unsplit' : s.label}
						</DropdownMenu.Item>
					{/each}
				</DropdownMenu.Group>
			{/if}
		</DropdownMenu.Content>
	</DropdownMenu.Root>
</div>
