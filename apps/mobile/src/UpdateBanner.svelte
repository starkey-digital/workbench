<script lang="ts">
	import { onMount } from 'svelte';
	import type { AppUpdater } from './app-updater.svelte.ts';

	/**
	 * Shows only when there is something to act on or watch; `persistent` keeps the idle row
	 * and its Check button (the connect screen, which has no Settings).
	 */
	let { updater, persistent = false }: { updater: AppUpdater; persistent?: boolean } = $props();

	const current = $derived(updater.state);
	const shown = $derived(
		persistent || !['idle', 'up-to-date', 'checking'].includes(updater.state.kind)
	);
	const button = 'h-8 shrink-0 rounded-lg px-3 font-medium';
	const percent = $derived(
		current.kind === 'downloading' && current.progress !== null
			? Math.round(current.progress * 100)
			: null
	);

	onMount(() => {
		void updater.checkOnLaunch();
	});
</script>

{#if updater.supported && shown}
	{#if percent !== null}
		<div class="h-0.5 shrink-0 bg-wb-hair">
			<div class="h-full bg-wb-accent transition-[width]" style:width="{percent}%"></div>
		</div>
	{/if}
	<div
		class="flex shrink-0 items-center gap-2 border-t border-wb-hair bg-wb-rail px-3 py-1.5 text-[12px] text-wb-ink-mute"
		style="padding-bottom: calc(0.375rem + env(safe-area-inset-bottom));"
	>
		<span class="min-w-0 flex-1 truncate" role="status">
			{#if current.kind === 'checking'}
				Checking for updates…
			{:else if current.kind === 'up-to-date'}
				Workbench {updater.version} is up to date
			{:else if current.kind === 'available'}
				<span class="text-wb-ink">Update to v{current.update.version}</span>
			{:else if current.kind === 'downloading'}
				Downloading v{current.update.version}{percent === null ? '…' : ` ${percent}%`}
			{:else if current.kind === 'ready'}
				<span class="text-wb-ink">Downloaded v{current.update.version}</span>
			{:else if current.kind === 'installing'}
				Confirm the install in the Android prompt
			{:else if current.kind === 'needs-permission'}
				<span class="text-wb-warn">Allow Workbench to install apps, then retry</span>
			{:else if current.kind === 'error'}
				<span class="text-wb-err">{current.message}</span>
			{:else}
				Workbench {updater.version ?? ''}
			{/if}
		</span>

		{#if current.kind === 'available'}
			<button
				type="button"
				class="{button} bg-wb-accent text-wb-accent-ink active:brightness-90"
				onclick={() => updater.install()}
			>
				Update
			</button>
			<button type="button" class="{button} active:bg-wb-panel2" onclick={() => updater.dismiss()}>
				Later
			</button>
		{:else if current.kind === 'ready'}
			<button
				type="button"
				class="{button} bg-wb-accent text-wb-accent-ink active:brightness-90"
				onclick={() => updater.installDownloaded()}
			>
				Install
			</button>
		{:else if current.kind === 'needs-permission' || current.kind === 'installing' || (current.kind === 'error' && current.update)}
			<button
				type="button"
				class="{button} text-wb-ink active:bg-wb-panel2"
				onclick={() => updater.install()}
			>
				Retry
			</button>
		{:else if current.kind === 'idle' || current.kind === 'up-to-date' || current.kind === 'error'}
			<button type="button" class="{button} active:bg-wb-panel2" onclick={() => updater.check()}>
				Check for updates
			</button>
		{/if}
	</div>
{/if}
