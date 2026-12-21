<script lang="ts">
	import FileCodeIcon from '@lucide/svelte/icons/file-code';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import { onMount } from 'svelte';
	import {
		baseName,
		type AgentKind,
		type DiscoveredClaudeSession,
		type GitFileStatus
	} from '@workbench/types';
	import { DiffView } from '@workbench/chat-ui';
	import type { MobileClient } from './client.svelte';
	import type { ReviewFolder } from './project-review.svelte';
	import { field, secondaryButton } from './controls.ts';
	import MenuGroup from './MenuGroup.svelte';
	import MenuRow from './MenuRow.svelte';
	import Segmented from './Segmented.svelte';
	import SelectRow from './SelectRow.svelte';
	import Sheet from './Sheet.svelte';

	let {
		client,
		folder,
		initialTab = 'history',
		initialAgent = 'claude',
		accountId,
		onClose
	}: {
		client: MobileClient;
		folder: ReviewFolder;
		initialTab?: 'history' | 'changes';
		initialAgent?: AgentKind;
		accountId?: string;
		onClose: () => void;
	} = $props();
	// svelte-ignore state_referenced_locally
	const review = client.review(folder);
	// svelte-ignore state_referenced_locally
	let tab = $state(initialTab);
	// svelte-ignore state_referenced_locally
	let agent = $state<AgentKind>(initialAgent);
	// svelte-ignore state_referenced_locally
	let account = $state(accountId ?? '');
	let query = $state('');
	let selected = $state<{ file: GitFileStatus; staged: boolean } | null>(null);
	const sessions = $derived(
		review.sessions.filter((s) => s.label.toLowerCase().includes(query.trim().toLowerCase()))
	);

	function refresh() {
		selected = null;
		void (tab === 'history' ? review.history(agent, account || undefined) : review.changes());
	}
	/** Continue it on the host: a pane already running it is reused, never a second process. */
	function pick(session: DiscoveredClaudeSession) {
		// Before closing: `folder` is a live prop, and a parent that closes the
		// sheet by clearing it (Home) hands back null at once.
		const where = { projectPath: folder.projectPath, worktreePath: folder.worktreePath };
		onClose();
		void client.resume(agent, where, session.sessionId, session.accountId);
	}
	/** The file in the editor; like `pick`, `folder` is read before the sheet closes. */
	function openFile(path: string) {
		const where = { ...folder };
		onClose();
		client.openFiles(where, path);
	}
	function preview(file: GitFileStatus, staged: boolean) {
		selected = { file, staged };
		void review.preview(file, staged);
	}
	onMount(refresh);
</script>

<Sheet
	label="{folder.name}: {tab === 'history' ? 'past conversations' : 'uncommitted changes'}"
	title={folder.name}
	tall
	{onClose}
>
	<div class="flex flex-col gap-4">
		<Segmented
			label="Show"
			value={tab}
			options={[
				{ id: 'history', label: 'Conversations' },
				{ id: 'changes', label: 'Changes' }
			]}
			onPick={(id) => {
				tab = id;
				refresh();
			}}
		/>
		{#if tab === 'history'}
			<MenuGroup>
				<SelectRow
					label="Agent"
					value={agent}
					options={[
						{ id: 'claude', label: 'Claude' },
						{ id: 'codex', label: 'Codex' }
					]}
					onPick={(id) => {
						agent = id === 'codex' ? 'codex' : 'claude';
						refresh();
					}}
				/>
				{#if agent === 'claude' && client.accounts.length}
					<SelectRow
						label="Account"
						value={account}
						options={[
							{ id: '', label: client.defaultAccountName },
							...client.accounts.map(({ id, name }) => ({ id, label: name }))
						]}
						onPick={(id) => {
							account = id;
							refresh();
						}}
					/>
				{/if}
			</MenuGroup>
			<input
				type="search"
				aria-label="Search conversations"
				placeholder="Search conversations"
				bind:value={query}
				class={field}
			/>
		{/if}
		{#if review.error}
			<p class="text-[14px] break-words text-wb-err" role="alert">{review.error}</p>
		{/if}
		{#if review.loading}
			<p class="px-1 text-[14px] text-wb-ink-mute" role="status">Loading…</p>
		{/if}
		{#if tab === 'history'}
			{#if sessions.length}
				<MenuGroup>
					{#each sessions as session (session.sessionId)}
						<button
							type="button"
							class="flex min-h-14 w-full flex-col justify-center gap-0.5 px-4 py-2.5 text-left active:bg-wb-panel2"
							onclick={() => pick(session)}
						>
							<span class="line-clamp-2 text-[15px]">{session.label}</span>
							<span class="text-[13px] text-wb-ink-mute"
								>{new Date(session.timestamp).toLocaleString()}</span
							>
						</button>
					{/each}
				</MenuGroup>
			{:else if !review.loading && !review.error}
				<p class="px-1 text-[14px] text-wb-ink-mute">
					{query ? 'No matching conversations.' : 'No saved conversations in this folder.'}
				</p>
			{/if}
		{:else if selected}
			{@const path = selected.file.path}
			<p class="px-1 font-mono text-[13px] break-all">
				{path}
				<span class="text-wb-ink-mute">{selected.staged ? 'staged' : 'not staged'}</span>
			</p>
			{#if review.diff !== null}
				<div class="overflow-x-auto"><DiffView text={review.diff} /></div>
			{/if}
		{:else if review.status}
			{#if review.status.files.length}
				<MenuGroup title="{review.status.files.length} changed on {review.status.branch}">
					{#each review.status.files as file (file.path)}
						{#if file.staged}
							<MenuRow
								label={baseName(file.path)}
								detail="{file.path}, {file.status}, staged"
								more
								onclick={() => preview(file, true)}
							/>
						{/if}
						{#if file.unstaged || !file.staged}
							<MenuRow
								label={baseName(file.path)}
								detail="{file.path}, {file.status}"
								more
								onclick={() => preview(file, false)}
							/>
						{/if}
					{/each}
				</MenuGroup>
			{:else}
				<p class="px-1 text-[14px] text-wb-ink-mute">Nothing uncommitted.</p>
			{/if}
		{/if}
	</div>
	{#snippet footer()}
		{#if tab === 'changes' && selected}
			{@const { file } = selected}
			<div class="flex gap-2">
				<button
					type="button"
					class="{secondaryButton} flex-1"
					onclick={() => {
						selected = null;
						void review.changes();
					}}>All changes</button
				>
				{#if file.status !== 'deleted'}
					<button
						type="button"
						class="{secondaryButton} flex-1"
						onclick={() => openFile(file.path)}
					>
						<FileCodeIcon class="size-4.5" />Open file
					</button>
				{/if}
			</div>
		{:else}
			<button type="button" class={secondaryButton} disabled={review.loading} onclick={refresh}>
				<RefreshCwIcon class="size-4.5" />Refresh
			</button>
		{/if}
	{/snippet}
</Sheet>
