<script lang="ts">
	import type { Snippet } from 'svelte';
	import { cubicIn, quintOut } from 'svelte/easing';
	import { prefersReducedMotion } from 'svelte/motion';
	import { fade, fly, type FlyParams } from 'svelte/transition';
	import { useBack } from './back-navigation';
	import { sheetDrag } from './sheet-drag.ts';

	/** A bottom sheet over the current screen; `onClose` makes the backdrop, Esc and a drag down dismiss it. */
	let {
		label,
		onClose,
		children
	}: {
		label: string;
		onClose?: () => void;
		children: Snippet;
	} = $props();
	const back = useBack(() => onClose?.(), 1);
	/**
	 * Animating out: Back, Esc and taps go to the screen below. Set by hand, not through the
	 * template: an outroing block's effects are inert, so a class would only land on a reopen.
	 */
	let closing = false;
	function setClosing(on: boolean, panel: HTMLElement) {
		closing = on;
		if (panel.parentElement) panel.parentElement.style.pointerEvents = on ? 'none' : '';
		back(!on);
	}

	/** `fly` in, from a clean panel: one reopened mid-outro still carries its drag offset, which
	 * `fly` would otherwise measure and settle at. */
	function rise(node: HTMLElement, params: FlyParams) {
		// The outro's animation outranks inline styles, so it goes too.
		for (const animation of node.getAnimations()) animation.cancel();
		node.style.transform = '';
		node.style.transition = '';
		return fly(node, params);
	}

	// Svelte transitions run on the Web Animations API, which the reduced-motion media query doesn't reach.
	const still = $derived(prefersReducedMotion.current);
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && !closing && onClose?.()} />

<div class="fixed inset-0 z-40 flex flex-col justify-end">
	<button
		type="button"
		class="absolute inset-0 bg-black/60"
		aria-label="Close"
		tabindex="-1"
		disabled={!onClose}
		onclick={onClose}
		transition:fade={{ duration: still ? 0 : 160 }}
	></button>
	<div
		role="dialog"
		aria-modal="true"
		aria-label={label}
		class="relative flex max-h-[85%] flex-col rounded-t-2xl border-t border-wb-hair bg-wb-panel shadow-2xl"
		style="padding-bottom: env(safe-area-inset-bottom)"
		in:rise={{ y: '100%', duration: still ? 0 : 280, easing: quintOut }}
		out:fly={{ y: '100%', duration: still ? 0 : 200, easing: cubicIn }}
		onoutrostart={(e) => setClosing(true, e.currentTarget)}
		onintrostart={(e) => setClosing(false, e.currentTarget)}
	>
		{#if onClose}
			<div
				class="flex h-6 shrink-0 touch-none items-center justify-center"
				{@attach sheetDrag(onClose)}
			>
				<span class="h-1 w-9 rounded-full bg-wb-hair"></span>
			</div>
		{:else}
			<span class="mx-auto mt-2 mb-2 h-1 w-9 shrink-0 rounded-full bg-wb-hair"></span>
		{/if}
		<div class="min-h-0 overflow-y-auto overscroll-contain px-4 pb-4">
			{@render children()}
		</div>
	</div>
</div>
