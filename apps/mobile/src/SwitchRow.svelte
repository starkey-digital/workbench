<script lang="ts">
	import { Switch } from '@workbench/ui/switch';

	let {
		label,
		detail,
		checked = $bindable(),
		disabled = false
	}: { label: string; detail?: string; checked: boolean; disabled?: boolean } = $props();
</script>

<label class="flex min-h-13 items-center gap-4 px-4 py-2.5">
	<span class="flex min-w-0 flex-1 flex-col gap-0.5">
		<span class="text-[15px] break-words">{label}</span>
		{#if detail}<span class="text-[13px] text-wb-ink-mute">{detail}</span>{/if}
	</span>
	<Switch bind:checked {disabled} class="h-7 w-12 [&>span]:size-6" />
</label>
