<script lang="ts">
	let {
		label,
		body = $bindable(),
		onSave,
		onCancel
	}: {
		/** What the note is on, e.g. "lines 12–14". */
		label: string;
		body: string;
		onSave: () => void;
		onCancel: () => void;
	} = $props();

	/** On every control in the box: Esc here closes the note, not the agent's turn. */
	function escape(e: KeyboardEvent) {
		if (e.key !== 'Escape') return;
		e.preventDefault();
		e.stopPropagation();
		onCancel();
	}

	function keydown(e: KeyboardEvent) {
		escape(e);
		if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
			e.preventDefault();
			onSave();
		}
	}
</script>

<div class="sticky left-0 border-y border-wb-hair bg-wb-panel px-2.5 py-2 font-sans">
	<p class="mb-1 text-[11px] text-wb-ink-mute">
		Note on {label} · Shift+click another line's + to cover a range
	</p>
	<textarea
		class="block w-full resize-y rounded-md border border-wb-hair bg-wb-bg px-2 py-1.5 text-xs text-wb-ink focus-visible:ring-1 focus-visible:ring-wb-accent focus-visible:outline-none"
		rows="2"
		placeholder="What should change here?"
		aria-label="Note on {label}"
		bind:value={body}
		onkeydown={keydown}
		{@attach (node: HTMLTextAreaElement) => node.focus()}></textarea>
	<div class="mt-1.5 flex justify-end gap-1.5 text-xs">
		<button
			type="button"
			class="rounded px-2 py-0.5 text-wb-ink-mute hover:text-wb-ink focus-visible:ring-1 focus-visible:ring-wb-accent focus-visible:outline-none"
			onkeydown={escape}
			onclick={onCancel}>Cancel</button
		>
		<button
			type="button"
			class="rounded bg-wb-accent px-2 py-0.5 font-semibold text-wb-accent-ink hover:brightness-110 focus-visible:ring-2 focus-visible:ring-wb-accent/50 focus-visible:outline-none disabled:opacity-50"
			disabled={!body.trim()}
			onkeydown={escape}
			onclick={onSave}>Add note</button
		>
	</div>
</div>
