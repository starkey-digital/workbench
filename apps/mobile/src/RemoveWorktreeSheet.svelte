<script lang="ts">
	import type { WorktreeInfo } from '@workbench/types';
	import type { MobileClient } from './client.svelte.ts';
	import { baseName, tildePath } from './home-format.ts';
	import { dangerButton, secondaryButton } from './controls.ts';
	import MenuGroup from './MenuGroup.svelte';
	import Sheet from './Sheet.svelte';
	import SwitchRow from './SwitchRow.svelte';
	import { WorktreeRemoval } from './worktree-flows.svelte.ts';

	/** Confirms removing a worktree: its folder, optionally its branch, and the sessions in it. */
	let {
		client,
		projectPath,
		worktree,
		onRemoved,
		onClose
	}: {
		client: MobileClient;
		projectPath: string;
		worktree: WorktreeInfo;
		onRemoved: () => void;
		onClose: () => void;
	} = $props();

	// svelte-ignore state_referenced_locally
	const removal = new WorktreeRemoval(client.store!, projectPath, worktree, (path) =>
		client.closeWorktreeWorkspaces(path)
	);
	const label = $derived(worktree.branch || baseName(worktree.path));
	const sessions = $derived(client.sessionsIn(worktree.path));

	async function remove() {
		const finished = await removal.remove();
		if (removal.done) onRemoved();
		if (finished) onClose();
	}
</script>

<Sheet
	label="Remove worktree {label}"
	title={removal.done ? 'Worktree removed' : 'Remove worktree'}
	onClose={removal.busy ? undefined : onClose}
>
	<div class="flex flex-col gap-4 text-[14px]">
		<div class="flex flex-col gap-0.5 rounded-xl bg-wb-panel2 px-4 py-3">
			<span class="truncate font-mono text-[14px]">{label}</span>
			<span class="truncate font-mono text-[12px] text-wb-ink-mute">{tildePath(worktree.path)}</span
			>
		</div>

		{#if removal.done}
			{#if removal.done.sessionsOpen}
				<div class="flex flex-col gap-3 rounded-2xl border border-wb-err/40 bg-wb-err/10 p-4">
					<p class="text-wb-err" role="alert">
						The folder is gone, but its sessions didn't all close. They're still running on the
						host.
					</p>
					<button
						type="button"
						class={dangerButton}
						disabled={removal.busy}
						onclick={async () => {
							if ((await removal.closeSessions()) && !removal.done?.branchKept) onClose();
						}}>{removal.busy ? 'Closing…' : 'Close its sessions'}</button
					>
				</div>
			{/if}
			{#if removal.done.branchKept}
				<p class="text-wb-ink-mute" role="status">
					Kept branch <span class="font-mono">{worktree.branch}</span>:
					{removal.done.oldHost
						? 'this Workbench on the host is too old to delete branches. Update it, or delete the branch there.'
						: "it has commits that aren't merged, or it's checked out somewhere else."}
				</p>
			{/if}
		{:else}
			<ul class="flex list-disc flex-col gap-1 pl-5 text-wb-ink-mute">
				<li>The folder is deleted from the host.</li>
				{#if sessions > 0}
					<li class="text-wb-warn">
						{sessions === 1 ? '1 session' : `${sessions} sessions`} open in it will end, on every device.
					</li>
				{/if}
			</ul>
			{#if worktree.branch}
				<MenuGroup>
					<SwitchRow
						label="Also delete branch {worktree.branch}"
						detail="Only if it's merged: unmerged commits keep it."
						bind:checked={removal.deleteBranch}
						disabled={removal.busy}
					/>
				</MenuGroup>
			{/if}
			{#if removal.error}
				<p class="break-words text-wb-err" role="alert">{removal.error}</p>
			{/if}
			{#if removal.needsForce}
				<p class="text-wb-ink-mute">
					It has changes that aren't committed. Removing it anyway deletes them for good.
				</p>
			{/if}
		{/if}
	</div>
	{#snippet footer()}
		{#if removal.done}
			<button type="button" class={secondaryButton} disabled={removal.busy} onclick={onClose}
				>Done</button
			>
		{:else}
			<button type="button" class={dangerButton} disabled={removal.busy} onclick={remove}>
				{removal.busy ? 'Removing…' : removal.needsForce ? 'Remove anyway' : 'Remove worktree'}
			</button>
		{/if}
	{/snippet}
</Sheet>
