<script lang="ts">
	import ChevronsUpDownIcon from '@lucide/svelte/icons/chevrons-up-down';

	/** A `MenuGroup` line that opens the phone's own picker; the whole line is the target. */
	let {
		label,
		value,
		options,
		onPick
	}: {
		label: string;
		value: string;
		options: readonly { id: string; label: string }[];
		onPick: (id: string) => void;
	} = $props();
</script>

<label class="relative flex min-h-13 items-center px-4 py-2 focus-within:bg-wb-panel2">
	<span class="w-1/2 pr-2 text-[15px]">{label}</span>
	<select
		class="absolute inset-0 size-full appearance-none bg-transparent pr-11 pl-[50%] text-right text-[16px] text-wb-ink-mute [text-align-last:right] focus:outline-none"
		{value}
		onchange={(e) => onPick(e.currentTarget.value)}
	>
		{#each options as option (option.id)}<option value={option.id}>{option.label}</option>{/each}
	</select>
	<ChevronsUpDownIcon
		class="pointer-events-none absolute right-4 size-4.5 shrink-0 text-wb-ink-soft"
	/>
</label>
