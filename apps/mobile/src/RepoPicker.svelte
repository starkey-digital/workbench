<script lang="ts">
	import CheckIcon from '@lucide/svelte/icons/check';
	import LockIcon from '@lucide/svelte/icons/lock';
	import type { NewProjectFlow } from '@workbench/control-plane-ui';
	import { field, secondaryButton } from './controls.ts';
	import { typedRepo } from './typed-repo.ts';

	/** What to clone: a repo from the host's `gh` login, or a URL / `owner/repo` typed in the same
	 *  box. Picking one clears the typed one and typing clears the pick. */
	let { flow }: { flow: NewProjectFlow } = $props();

	// Seeded, so choosing where the clone goes and coming back keeps what was typed.
	// svelte-ignore state_referenced_locally
	let text = $state(flow.url);
	const repos = $derived.by(() => {
		const q = text.trim().toLowerCase();
		return q
			? flow.repos.filter(
					(r) =>
						r.nameWithOwner.toLowerCase().includes(q) ||
						(r.description ?? '').toLowerCase().includes(q)
				)
			: flow.repos;
	});
</script>

<div class="flex flex-col gap-3">
	<input
		class={field}
		type="search"
		value={text}
		oninput={(e) => {
			text = e.currentTarget.value;
			flow.url = typedRepo(text) ?? '';
			flow.repo = null;
		}}
		aria-label="Search repositories, or type a URL or owner/repo"
		placeholder="Search, or paste a URL"
		autocapitalize="off"
		autocorrect="off"
		spellcheck={false}
		disabled={flow.busy}
	/>
	{#if flow.reposError}
		<div class="flex flex-col gap-3 rounded-2xl border border-wb-err/40 bg-wb-err/10 p-4">
			<p class="text-[14px] font-medium text-wb-err">
				Couldn't list the host's GitHub repositories
			</p>
			<p class="font-mono text-[12px] break-all text-wb-ink-mute">{flow.reposError}</p>
			<button type="button" class={secondaryButton} onclick={() => flow.loadRepos()}>Retry</button>
		</div>
	{:else}
		<ul
			class="divide-y divide-wb-hair-soft overflow-hidden rounded-2xl border border-wb-hair-soft"
			aria-label="Repositories"
		>
			{#each repos as repo (repo.nameWithOwner)}
				{@const picked = flow.repo?.nameWithOwner === repo.nameWithOwner}
				<li>
					<button
						type="button"
						class={[
							'flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left active:bg-wb-panel2',
							picked && 'bg-wb-accent/[0.07]'
						]}
						aria-pressed={picked}
						disabled={flow.busy}
						onclick={() => {
							flow.repo = picked ? null : repo;
							flow.url = '';
						}}
					>
						<span class="flex min-w-0 flex-1 flex-col gap-0.5">
							<span class="flex items-center gap-1.5 font-mono text-[14px]">
								<span class="truncate">{repo.nameWithOwner}</span>
								{#if repo.isPrivate}
									<LockIcon class="size-3.5 shrink-0 text-wb-ink-soft" aria-label="Private" />
								{/if}
							</span>
							{#if repo.description}
								<span class="truncate text-[13px] text-wb-ink-mute">{repo.description}</span>
							{/if}
						</span>
						{#if picked}<CheckIcon class="size-5 shrink-0 text-wb-accent" />{/if}
					</button>
				</li>
			{:else}
				<li class="px-4 py-4 text-[14px] text-wb-ink-mute" role="status">
					{#if flow.reposLoading}
						Loading repositories…
					{:else if flow.url}
						Not in this host's list. It clones as typed, with the host's own git login.
					{:else if text}
						No repositories match “{text}”.
					{:else}
						No repositories.
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
</div>
