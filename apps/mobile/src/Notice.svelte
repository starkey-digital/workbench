<script lang="ts">
	import XIcon from '@lucide/svelte/icons/x';
	import type { MobileClient } from './client.svelte.ts';

	/** Why the last action or load failed. */
	let { client }: { client: MobileClient } = $props();

	const text = $derived(client.notice ?? client.store?.error);
</script>

{#if text}
	<div
		class="flex shrink-0 items-start gap-1 rounded-xl border border-wb-err/40 bg-wb-err/10 pl-3.5 text-[13px] text-wb-err"
		role="alert"
	>
		<span class="min-w-0 flex-1 py-3 break-words">{text}</span>
		{#if client.notice}
			<button
				type="button"
				class="grid size-11 shrink-0 place-items-center rounded-xl active:bg-wb-err/20"
				aria-label="Dismiss"
				onclick={() => (client.notice = null)}
			>
				<XIcon class="size-4" />
			</button>
		{/if}
	</div>
{/if}
