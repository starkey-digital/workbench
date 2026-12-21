<script lang="ts" generics="T extends string">
	/** Two or three choices side by side, one always picked. */
	let {
		label,
		value,
		options,
		disabled = false,
		onPick
	}: {
		label: string;
		value: T;
		options: readonly { id: T; label: string }[];
		disabled?: boolean;
		onPick: (id: T) => void;
	} = $props();
</script>

<div class="flex shrink-0 gap-1 rounded-xl bg-wb-panel2 p-1" role="group" aria-label={label}>
	{#each options as option (option.id)}
		<button
			type="button"
			class={[
				'h-11 min-w-0 flex-1 truncate rounded-lg px-2 text-[14px] font-medium',
				value === option.id
					? 'bg-wb-bg text-wb-ink shadow-sm'
					: 'text-wb-ink-mute active:bg-wb-hair-soft'
			]}
			aria-pressed={value === option.id}
			{disabled}
			onclick={() => onPick(option.id)}>{option.label}</button
		>
	{/each}
</div>
