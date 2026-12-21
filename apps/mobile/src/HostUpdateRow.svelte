<script lang="ts">
	import type { HostUpdate } from '@workbench/control-plane-ui';
	import { dangerButton, secondaryButton } from './controls.ts';

	/** The connected host's Workbench version, with Update (after a confirm) when one is available. */
	let { update }: { update: HostUpdate } = $props();

	let confirming = $state(false);
</script>

{#if update.status}
	{@const { current, available } = update.status}
	<div class="flex flex-col gap-3 px-4 py-2">
		<div class="flex min-h-11 items-center gap-3">
			<div class="flex min-w-0 flex-1 flex-col gap-0.5">
				<span class="text-[15px]">Workbench on the host</span>
				<span class="font-mono text-[12px] text-wb-ink-mute">v{current}</span>
			</div>
			{#if update.updating}
				<span class="animate-pulse text-[14px] font-medium text-wb-warn">Updating host…</span>
			{:else if available && !confirming}
				<button
					type="button"
					class="h-11 shrink-0 rounded-xl bg-wb-accent px-3.5 text-[14px] font-semibold text-wb-accent-ink active:brightness-90"
					onclick={() => (confirming = true)}
				>
					Update to v{available}
				</button>
			{:else if !available}
				<span class="text-[14px] text-wb-ink-mute">Up to date</span>
			{/if}
		</div>
		{#if confirming && available && !update.updating}
			<p class="text-[14px] text-wb-ink-mute">
				Every terminal and chat running on this host will end, then Workbench restarts on v{available}.
				Conversations stay on disk and can be resumed.
			</p>
			<div class="flex flex-col gap-2 pb-2">
				<button
					type="button"
					class={dangerButton}
					onclick={() => {
						confirming = false;
						void update.install();
					}}
				>
					End sessions and update
				</button>
				<button type="button" class={secondaryButton} onclick={() => (confirming = false)}>
					Cancel
				</button>
			</div>
		{/if}
		{#if update.error}
			<p role="alert" class="pb-1 text-[13px] text-wb-err">{update.error}</p>
		{/if}
	</div>
{/if}
