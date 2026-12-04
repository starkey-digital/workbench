<script lang="ts">
	import type { ClassValue } from 'svelte/elements';

	/** Takes the text colour, so it shows on any button. */
	let { class: className }: { class?: ClassValue } = $props();
</script>

<span class={['spinner inline-block shrink-0 rounded-full', className]} aria-hidden="true"></span>

<style>
	.spinner {
		border: 1.5px solid currentColor;
		border-right-color: transparent;
		animation: spin 0.8s linear infinite;
	}
	@keyframes spin {
		to {
			transform: rotate(1turn);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.spinner {
			animation: none;
		}
	}
</style>
