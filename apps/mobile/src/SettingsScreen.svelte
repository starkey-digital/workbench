<script lang="ts">
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import UnplugIcon from '@lucide/svelte/icons/unplug';
	import {
		CHAT_FONT_SIZES,
		CHAT_FONTS,
		fontPrefs,
		TERMINAL_FONT_SIZES,
		TERMINAL_FONTS,
		THEME_CHOICES,
		themePrefs
	} from '@workbench/chat-ui';
	import { onMount } from 'svelte';
	import { updateStatus, type AppUpdater } from './app-updater.svelte.ts';
	import { useBack } from './back-navigation';
	import type { MobileClient } from './client.svelte.ts';
	import HostUpdateRow from './HostUpdateRow.svelte';
	import MenuGroup from './MenuGroup.svelte';
	import MenuRow from './MenuRow.svelte';
	import Notice from './Notice.svelte';
	import ScreenHeader from './ScreenHeader.svelte';
	import Segmented from './Segmented.svelte';
	import SelectRow from './SelectRow.svelte';
	import SwitchRow from './SwitchRow.svelte';

	/** What this phone keeps to itself, then what belongs to the connected machine, then the app. */
	let {
		client,
		updater,
		onClose
	}: { client: MobileClient; updater: AppUpdater; onClose: () => void } = $props();

	const views = [
		{ id: 'chat', label: 'Chat' },
		{ id: 'terminal', label: 'Terminal' }
	] as const;
	const fontRows = [
		{
			label: 'Chat',
			font: 'chatFont',
			size: 'chatSize',
			fonts: CHAT_FONTS,
			sizes: CHAT_FONT_SIZES
		},
		{
			label: 'Terminal',
			font: 'terminalFont',
			size: 'terminalSize',
			fonts: TERMINAL_FONTS,
			sizes: TERMINAL_FONT_SIZES
		}
	] as const;
	const machineName = $derived(client.machine?.name ?? 'This machine');
	const updateLine = $derived(
		updater.state.kind === 'idle' ? null : updateStatus(updater.state, updater.version)
	);

	useBack(() => onClose());
	onMount(() => void client.loadAccounts());
</script>

<div class="screen-in fixed inset-0 z-30 flex flex-col bg-wb-bg text-wb-ink">
	<ScreenHeader title="Settings" onBack={onClose} />
	<main
		class="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain px-4 pt-4"
		style="padding-bottom: calc(1.5rem + env(safe-area-inset-bottom));"
	>
		<Notice {client} />

		<MenuGroup title="On this phone">
			<div class="flex flex-col gap-2.5 p-4">
				<span class="text-[15px]">Theme</span>
				<Segmented
					label="Theme"
					value={themePrefs.choice}
					options={THEME_CHOICES}
					onPick={(id) => themePrefs.set(id)}
				/>
			</div>
			<div class="flex flex-col gap-2.5 p-4">
				<span class="text-[15px]">Open Claude sessions as</span>
				<Segmented
					label="Open Claude sessions as"
					value={client.defaultView}
					options={views}
					onPick={(id) => client.setDefaultView(id)}
				/>
				<span class="text-[13px] text-wb-ink-mute">You can switch from a session's header.</span>
			</div>
			{#if client.notifications.supported}
				<SwitchRow
					label="Notifications"
					detail="Tells you when a session needs an answer or finishes, with the app in the background. Android shows an ongoing notification while it watches."
					bind:checked={
						() => client.notifications.enabled, (on) => client.notifications.setEnabled(on)
					}
				/>
				{#if client.notifications.error}
					<p role="alert" class="px-4 py-3 text-[13px] text-wb-err">
						{client.notifications.error}
					</p>
				{/if}
			{/if}
		</MenuGroup>

		<MenuGroup title="Text on this phone">
			{#each fontRows as row (row.label)}
				<SelectRow
					label="{row.label} font"
					value={fontPrefs.value[row.font]}
					options={row.fonts}
					onPick={(id) => fontPrefs.set({ [row.font]: id })}
				/>
				<SelectRow
					label="{row.label} size"
					value={String(fontPrefs.value[row.size])}
					options={row.sizes.map((size) => ({ id: String(size), label: String(size) }))}
					onPick={(id) => fontPrefs.set({ [row.size]: Number(id) })}
				/>
			{/each}
		</MenuGroup>

		<MenuGroup
			title={machineName}
			note={client.accounts.length > 0
				? `The account is for new Claude sessions on ${machineName}, from any device. A project can pick its own.`
				: undefined}
		>
			{#if client.accounts.length > 0}
				<SelectRow
					label="Claude account"
					value={client.accountId ?? ''}
					options={[
						{ id: '', label: client.defaultAccountName },
						...client.accounts.map(({ id, name }) => ({ id, label: name }))
					]}
					onPick={(id) => void client.setAccount(id)}
				/>
			{/if}
			{#if client.hostUpdate}<HostUpdateRow update={client.hostUpdate} />{/if}
			<MenuRow
				icon={RefreshCwIcon}
				label="Refresh"
				onclick={() => {
					client.refreshAll();
					onClose();
				}}
			/>
			<MenuRow
				icon={UnplugIcon}
				label="Disconnect"
				detail={client.connection?.url}
				danger
				onclick={() => {
					onClose();
					client.disconnect();
				}}
			/>
		</MenuGroup>

		{#if updater.supported}
			<MenuGroup title="Workbench app">
				<div class="flex min-h-13 items-center gap-3 py-2 pr-2 pl-4">
					<div class="flex min-w-0 flex-1 flex-col gap-0.5">
						<span class="text-[15px]">Version {updater.version ?? ''}</span>
						{#if updateLine}
							<span
								class={[
									'text-[13px] break-words',
									updater.state.kind === 'error' ? 'text-wb-err' : 'text-wb-ink-mute'
								]}
								role="status">{updateLine}</span
							>
						{/if}
					</div>
					<button
						type="button"
						class="h-11 shrink-0 rounded-xl px-3 text-[14px] font-semibold text-wb-accent active:bg-wb-panel2 disabled:opacity-50"
						disabled={!updater.canCheck}
						onclick={() => updater.check()}
					>
						Check for updates
					</button>
				</div>
			</MenuGroup>
		{/if}
	</main>
</div>
