<script lang="ts">
	import CheckIcon from '@lucide/svelte/icons/check';
	import CloudIcon from '@lucide/svelte/icons/cloud';
	import GitBranchIcon from '@lucide/svelte/icons/git-branch';
	import { AgentIcon } from '@workbench/ui/agent-icon';
	import type { MobileClient } from './client.svelte.ts';
	import { field, fieldLabel, primaryButton, secondaryButton } from './controls.ts';
	import Segmented from './Segmented.svelte';
	import Sheet from './Sheet.svelte';
	import { NewWorktreeFlow } from './worktree-flows.svelte.ts';

	/** A new worktree for `projectPath`: a new branch, or one that exists; optionally Claude in it. */
	let {
		client,
		projectPath,
		name,
		onCreated,
		onClose
	}: {
		client: MobileClient;
		projectPath: string;
		name: string;
		onCreated: (worktreePath: string) => void;
		onClose: () => void;
	} = $props();

	// svelte-ignore state_referenced_locally
	const flow = new NewWorktreeFlow(client.store!, projectPath);

	async function create(startClaude: boolean) {
		const worktreePath = await flow.create();
		if (!worktreePath) return;
		onCreated(worktreePath);
		onClose();
		if (startClaude) await client.start('claude', { projectPath, worktreePath });
	}
</script>

<Sheet
	label="New worktree in {name}"
	title="New worktree in {name}"
	tall={flow.mode === 'existing'}
	onClose={flow.busy ? undefined : onClose}
>
	<form
		id="new-worktree"
		class="flex flex-col gap-4"
		onsubmit={(e) => {
			e.preventDefault();
			void create(false);
		}}
	>
		<Segmented
			label="Branch"
			value={flow.mode}
			options={[
				{ id: 'new', label: 'New branch' },
				{ id: 'existing', label: 'Existing branch' }
			]}
			disabled={flow.busy}
			onPick={(mode) => flow.setMode(mode)}
		/>

		{#if flow.mode === 'new'}
			<label class={fieldLabel}
				>Branch name
				<!-- svelte-ignore a11y_autofocus -->
				<input
					class="{field} font-mono"
					enterkeyhint="done"
					bind:value={flow.name}
					placeholder="feature/my-change"
					autocapitalize="off"
					autocorrect="off"
					spellcheck={false}
					autofocus
					disabled={flow.busy}
				/>
			</label>
			<p class="text-[13px] text-wb-ink-mute">
				Starts from the base branch in the host's worktree settings, in a folder of its own.
			</p>
		{:else if flow.branchesError}
			<div class="flex flex-col gap-3 rounded-2xl border border-wb-err/40 bg-wb-err/10 p-4">
				<p class="font-mono text-[12px] break-all text-wb-err">{flow.branchesError}</p>
				<button type="button" class={secondaryButton} onclick={() => flow.loadBranches()}
					>Retry</button
				>
			</div>
		{:else}
			<ul
				class="divide-y divide-wb-hair-soft overflow-hidden rounded-2xl border border-wb-hair-soft"
				aria-label="Branches"
			>
				{#each flow.free as b (b.name)}
					{@const picked = flow.existing === b.name}
					<li>
						<button
							type="button"
							class={[
								'flex min-h-12 w-full items-center gap-3 px-4 text-left active:bg-wb-panel2',
								picked && 'bg-wb-accent/[0.07]'
							]}
							aria-pressed={picked}
							disabled={flow.busy}
							onclick={() => (flow.existing = b.name)}
						>
							{#if b.remote}
								<CloudIcon class="size-4.5 shrink-0 text-wb-ink-soft" />
							{:else}
								<GitBranchIcon class="size-4.5 shrink-0 text-wb-ink-soft" />
							{/if}
							<span class="min-w-0 flex-1 truncate font-mono text-[14px]">{b.name}</span>
							{#if b.remote}<span class="shrink-0 text-[13px] text-wb-ink-mute">remote</span>{/if}
							{#if picked}<CheckIcon class="size-5 shrink-0 text-wb-accent" />{/if}
						</button>
					</li>
				{:else}
					<li class="px-4 py-4 text-[14px] text-wb-ink-mute" role="status">
						{flow.branchesLoading
							? 'Loading branches…'
							: 'Every branch is already checked out somewhere.'}
					</li>
				{/each}
			</ul>
		{/if}
	</form>
	{#snippet footer()}
		{#if flow.error}
			<p class="text-[13px] break-words text-wb-err" role="alert">{flow.error}</p>
		{/if}
		<div class="flex gap-2">
			<button
				type="submit"
				form="new-worktree"
				class="{secondaryButton} flex-1"
				disabled={!flow.branch || flow.busy}
			>
				{flow.busy ? 'Creating…' : 'Create'}
			</button>
			<button
				type="button"
				class="{primaryButton} flex-[1.6] px-2"
				disabled={!flow.branch || flow.busy || !!client.screens.starting}
				onclick={() => create(true)}
			>
				<AgentIcon agent="claude" class="size-4.5 text-current" />Create, start Claude
			</button>
		</div>
	{/snippet}
</Sheet>
