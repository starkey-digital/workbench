<script lang="ts">
	import MessageSquareIcon from '@lucide/svelte/icons/message-square';
	import SquareTerminalIcon from '@lucide/svelte/icons/square-terminal';
	import { toast } from 'svelte-sonner';
	import { getWorkspaceStore } from '$stores/context';
	import type { PaneView, TerminalPaneState } from '$types/workbench';
	import { chatAgent, paneView, switching, switchPaneView } from './pane-view.svelte';

	/** A pane's Terminal | Chat switch; the highlight slides to the view it shows, or is moving to. */
	let { pane }: { pane: TerminalPaneState } = $props();

	const workspaceStore = getWorkspaceStore();
	const agent = $derived(chatAgent(pane));
	const view = $derived(switching.get(pane.id) ?? paneView(pane));

	const VIEWS = [
		{ view: 'terminal', label: 'Terminal', Icon: SquareTerminalIcon },
		{ view: 'chat', label: 'Chat', Icon: MessageSquareIcon }
	] as const;

	async function show(next: PaneView) {
		try {
			await switchPaneView(workspaceStore, pane.id, next);
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	}
</script>

{#if agent}
	<div
		class="relative grid shrink-0 grid-cols-2 rounded-md border border-wb-hair bg-wb-bg p-0.5"
		role="group"
		aria-label="Session view"
	>
		<span
			aria-hidden="true"
			class={[
				'pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded-[4px] transition-transform duration-200 ease-wb-in-out motion-reduce:transition-none',
				agent === 'codex' ? 'bg-wb-codex/20' : 'bg-wb-accent-soft',
				view === 'chat' && 'translate-x-full'
			]}
		></span>
		{#each VIEWS as v (v.view)}
			{@const selected = view === v.view}
			<button
				type="button"
				class={[
					'relative flex h-5 items-center justify-center rounded-[4px] px-1.5 transition-colors focus-visible:ring-1 focus-visible:ring-wb-accent focus-visible:outline-none',
					selected
						? agent === 'codex'
							? 'text-wb-codex'
							: 'text-wb-ink'
						: 'text-wb-ink-soft hover:text-wb-ink'
				]}
				aria-label={v.label}
				aria-pressed={selected}
				title={v.label}
				disabled={switching.has(pane.id)}
				onclick={(e) => {
					e.stopPropagation();
					void show(v.view);
				}}
			>
				<v.Icon class="size-3" />
			</button>
		{/each}
	</div>
{/if}
