<script lang="ts">
	import CheckIcon from '@lucide/svelte/icons/check';
	import XIcon from '@lucide/svelte/icons/x';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import type { MobileClient } from './client.svelte.ts';
	import { field, iconButton } from './controls.ts';

	/** Saved machines: tap one to switch to it, × then Forget to remove it. `onPick` runs before switching. */
	let { client, onPick }: { client: MobileClient; onPick?: () => void } = $props();

	/** The machine whose × was tapped; its row asks before forgetting. */
	let confirming = $state<string | null>(null);
	let editing = $state<string | null>(null);
	let nickname = $state('');
</script>

<ul
	class="divide-y divide-wb-hair-soft overflow-hidden rounded-2xl border border-wb-hair-soft bg-wb-panel"
>
	{#each client.machines.list as m (m.id)}
		{@const current = m.id === client.machineId}
		<li class={['flex min-h-15 items-center py-1 pr-1 pl-4', current && 'bg-wb-accent/[0.07]']}>
			{#if editing === m.id}
				<form
					class="flex min-w-0 flex-1 items-center gap-1"
					onsubmit={(event) => {
						event.preventDefault();
						client.machines.rename(m.id, nickname);
						editing = null;
					}}
				>
					<input
						aria-label="Nickname for {m.name}"
						bind:value={nickname}
						{@attach (node) => node.focus()}
						onkeydown={(event) => {
							if (event.key === 'Escape') {
								event.preventDefault();
								editing = null;
							}
						}}
						autocapitalize="words"
						class="{field} flex-1"
						enterkeyhint="done"
					/>
					<button
						type="submit"
						disabled={!nickname.trim()}
						class="h-11 rounded-xl px-3 text-[14px] font-semibold text-wb-accent disabled:opacity-40"
						>Save</button
					>
					<button
						type="button"
						class="h-11 rounded-xl px-2 text-[14px] text-wb-ink-mute"
						onclick={() => (editing = null)}>Cancel</button
					>
				</form>
			{:else if confirming === m.id}
				<span class="min-w-0 flex-1 truncate text-[15px]">Forget {m.name}?</span>
				<button
					type="button"
					class="h-11 rounded-xl px-3 text-[14px] font-semibold text-wb-err active:bg-wb-panel2"
					onclick={() => {
						confirming = null;
						client.forget(m.id);
					}}
				>
					Forget
				</button>
				<button
					type="button"
					class="h-11 rounded-xl px-3 text-[14px] font-medium text-wb-ink-mute active:bg-wb-panel2"
					onclick={() => (confirming = null)}
				>
					Cancel
				</button>
			{:else}
				<button
					type="button"
					class="flex min-h-13 min-w-0 flex-1 flex-col justify-center gap-0.5 text-left"
					aria-current={current}
					onclick={() => {
						onPick?.();
						if (!current) void client.switchTo(m.id);
					}}
				>
					<span class="flex items-center gap-1.5 text-[15px] font-medium">
						<span class="truncate">{m.name}</span>
						{#if current}<CheckIcon class="size-4.5 shrink-0 text-wb-accent" />{/if}
					</span>
					<span class="truncate font-mono text-[12px] text-wb-ink-mute">
						{client.connectingTo === m.id ? 'Connecting…' : m.url}
					</span>
				</button>
				<button
					type="button"
					class={iconButton}
					aria-label="Rename {m.name}"
					onclick={() => {
						nickname = m.name;
						editing = m.id;
						confirming = null;
					}}><PencilIcon class="size-4.5" /></button
				>
				<button
					type="button"
					class={iconButton}
					aria-label="Forget {m.name}"
					onclick={() => (confirming = m.id)}
				>
					<XIcon class="size-4.5" />
				</button>
			{/if}
		</li>
	{/each}
</ul>
