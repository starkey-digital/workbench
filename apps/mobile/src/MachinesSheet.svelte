<script lang="ts">
	import PlusIcon from '@lucide/svelte/icons/plus';
	import type { MobileClient } from './client.svelte.ts';
	import { secondaryButton } from './controls.ts';
	import MachineList from './MachineList.svelte';
	import Sheet from './Sheet.svelte';

	/** The home screen's machine switcher: rename, switch, forget, add. */
	let { client, onClose }: { client: MobileClient; onClose: () => void } = $props();
</script>

<Sheet label="Machines" title="Machines" {onClose}>
	<MachineList {client} onPick={onClose} />
	{#snippet footer()}
		<button
			type="button"
			class={secondaryButton}
			onclick={() => {
				onClose();
				client.addMachine();
			}}
		>
			<PlusIcon class="size-4.5" />
			Add machine
		</button>
	{/snippet}
</Sheet>
