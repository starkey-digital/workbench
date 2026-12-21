<script lang="ts">
	import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import SearchIcon from '@lucide/svelte/icons/search';
	import StarIcon from '@lucide/svelte/icons/star';
	import XIcon from '@lucide/svelte/icons/x';
	import { projectSections } from '@workbench/control-plane-ui';
	import AddProjectSheet from './AddProjectSheet.svelte';
	import type { MobileClient } from './client.svelte.ts';
	import { primaryButton } from './controls.ts';
	import ProjectRow from './ProjectRow.svelte';

	/** Home's projects: favourites, then groups, then the rest. */
	let { client }: { client: MobileClient } = $props();

	/** A list this short is quicker to read than to search. */
	const SEARCH_FROM = 6;

	const store = $derived(client.store!);
	const prefs = $derived(client.projectPrefs);
	/** On the client, so the search outlives Home while a session is open. */
	const home = $derived(client.home);
	let adding = $state(false);
	const searching = $derived(home.query.trim() !== '');
	const sections = $derived(projectSections(store.projects, prefs.favourites, home.query));
	/** Nothing to tell apart: one section that isn't favourites or a group has no heading. */
	const plain = $derived(sections.length === 1 && sections[0].kind === 'other');
	const live = $derived.by(() => {
		const counts: Record<string, number> = {};
		for (const { workspace, pane } of client.panes) {
			if (pane.kind !== 'shell' && pane.status !== 'exited')
				counts[workspace.projectPath] = (counts[workspace.projectPath] ?? 0) + 1;
		}
		return counts;
	});
</script>

<section class="flex flex-col gap-2" aria-label="Projects">
	<div class="flex items-center justify-between pl-1">
		<h2 class="text-[17px] font-semibold">Projects</h2>
		{#if store.projects.length > 0}
			<button
				type="button"
				class="-mr-1 flex h-11 items-center gap-1.5 rounded-xl px-3 text-[14px] font-semibold text-wb-accent active:bg-wb-panel2"
				onclick={() => (adding = true)}
			>
				<PlusIcon class="size-4.5" />Add<span class="sr-only">project</span>
			</button>
		{/if}
	</div>
	{#if store.projects.length >= SEARCH_FROM || home.query}
		<div
			class="flex h-12 min-w-0 items-center gap-2.5 rounded-xl border border-wb-hair bg-wb-panel pl-3.5 text-wb-ink-soft focus-within:border-wb-ink-soft"
		>
			<SearchIcon class="size-4.5 shrink-0" />
			<input
				bind:value={home.query}
				type="search"
				aria-label="Search projects"
				placeholder="Search {store.projects.length} projects"
				autocapitalize="off"
				autocorrect="off"
				spellcheck={false}
				enterkeyhint="search"
				class="h-full min-w-0 flex-1 bg-transparent text-[16px] text-wb-ink placeholder:text-wb-ink-soft focus:outline-none [&::-webkit-search-cancel-button]:hidden"
			/>
			{#if home.query}
				<button
					type="button"
					class="grid size-11 shrink-0 place-items-center rounded-xl active:bg-wb-panel2"
					aria-label="Clear search"
					onpointerdown={(e) => e.preventDefault()}
					onclick={() => (home.query = '')}
				>
					<XIcon class="size-4.5" />
				</button>
			{/if}
		</div>
	{/if}
	{#if store.projects.length === 0}
		<div class="flex flex-col gap-4 rounded-2xl border border-wb-hair-soft bg-wb-panel p-4">
			<p class="text-[14px] text-wb-ink-mute">
				No projects on this machine yet. Add a folder it already has, or clone a repository to it.
			</p>
			<button type="button" class={primaryButton} onclick={() => (adding = true)}>
				Add project
			</button>
		</div>
	{:else if sections.length === 0}
		<p class="px-1 py-2 text-[14px] text-wb-ink-mute">No projects match “{home.query}”.</p>
	{/if}
	{#each sections as section (section.key)}
		{@const collapsed = !searching && !plain && prefs.collapsed.has(section.key)}
		<div class="flex flex-col">
			{#if !plain}
				<h3>
					<button
						type="button"
						class="flex h-11 w-full items-center gap-2 px-1 text-[13px] font-semibold text-wb-ink-mute"
						aria-expanded={!collapsed}
						disabled={searching}
						onclick={() => prefs.toggleSection(section.key)}
					>
						{#if section.kind === 'favourites'}
							<StarIcon class="size-3.5 fill-wb-warn text-wb-warn" />
						{/if}
						<span class="truncate">{section.title}</span>
						<span class="font-normal">{section.projects.length}</span>
						{#if !searching}
							<ChevronDownIcon
								class={[
									'ml-auto size-4.5 shrink-0 transition-transform motion-reduce:transition-none',
									collapsed && '-rotate-90'
								]}
							/>
						{/if}
					</button>
				</h3>
			{/if}
			{#if !collapsed}
				<div
					class="divide-y divide-wb-hair-soft overflow-hidden rounded-2xl border border-wb-hair-soft bg-wb-panel"
				>
					{#each section.projects as project (project.path)}
						<ProjectRow {client} {project} live={live[project.path] ?? 0} highlight={home.query} />
					{/each}
				</div>
			{/if}
		</div>
	{/each}
</section>

{#if adding}
	<AddProjectSheet
		{client}
		onClose={() => (adding = false)}
		onAdded={(path) => home.openProject(path)}
	/>
{/if}
