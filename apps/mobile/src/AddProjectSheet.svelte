<script lang="ts">
	import FolderIcon from '@lucide/svelte/icons/folder';
	import FolderPlusIcon from '@lucide/svelte/icons/folder-plus';
	import { baseName } from '@workbench/types';
	import { NewProjectFlow } from '@workbench/control-plane-ui';
	import type { MobileClient } from './client.svelte';
	import { field, fieldLabel, primaryButton, secondaryButton } from './controls.ts';
	import FolderPicker from './FolderPicker.svelte';
	import { tildePath } from './home-format';
	import MenuGroup from './MenuGroup.svelte';
	import MenuRow from './MenuRow.svelte';
	import RepoPicker from './RepoPicker.svelte';
	import Segmented from './Segmented.svelte';
	import Sheet from './Sheet.svelte';
	import Spinner from './Spinner.svelte';
	import SwitchRow from './SwitchRow.svelte';

	/** Adds a project: a folder on the host, a new one, or a clone. `onAdded` gets its path. */
	let {
		client,
		onClose,
		onAdded
	}: { client: MobileClient; onClose: () => void; onAdded: (path: string) => void } = $props();

	// svelte-ignore state_referenced_locally
	const flow = new NewProjectFlow(client.store!);
	/** Naming a new folder inside the one shown. */
	let naming = $state(false);
	/** Choosing where a clone goes. */
	let placing = $state(false);
	const hereName = $derived(flow.here ? baseName(flow.here) || flow.here : 'this folder');

	async function add(step: Promise<void>) {
		await step;
		if (!flow.added) return;
		onClose();
		onAdded(flow.added.path);
	}
</script>

<Sheet label="Add project" title="Add project" tall onClose={flow.busy ? undefined : onClose}>
	<div class="flex flex-col gap-4">
		<Segmented
			label="Where the project comes from"
			value={flow.mode}
			options={[
				{ id: 'folder', label: 'Folder on host' },
				{ id: 'clone', label: 'Clone a repo' }
			]}
			disabled={flow.busy}
			onPick={(mode) => {
				naming = placing = false;
				flow.setMode(mode);
			}}
		/>
		{#if naming}
			<form
				id="new-folder"
				class="flex flex-col gap-4"
				onsubmit={(e) => {
					e.preventDefault();
					void add(flow.createHere());
				}}
			>
				<label class={fieldLabel}
					>New folder in {hereName}
					<!-- svelte-ignore a11y_autofocus -->
					<input
						class={field}
						bind:value={flow.newFolder}
						placeholder="my-project"
						autocapitalize="off"
						autocorrect="off"
						spellcheck={false}
						enterkeyhint="done"
						autofocus
						disabled={flow.busy}
					/>
				</label>
				<MenuGroup>
					<SwitchRow
						label="Make it a git repository"
						bind:checked={flow.gitInit}
						disabled={flow.busy}
					/>
				</MenuGroup>
			</form>
		{:else if flow.mode === 'folder' || placing}
			<FolderPicker {flow} />
		{:else}
			<MenuGroup>
				<MenuRow
					icon={FolderIcon}
					label="Clone into"
					detail={flow.here ? tildePath(flow.here) : 'Loading…'}
					more
					disabled={flow.busy}
					onclick={() => (placing = true)}
				/>
			</MenuGroup>
			<RepoPicker {flow} />
		{/if}
	</div>
	{#snippet footer()}
		{#if flow.error}
			<p class="text-[13px] break-words text-wb-err" role="alert">{flow.error}</p>
		{/if}
		{#if naming}
			<div class="flex gap-2">
				<button
					type="button"
					class="{secondaryButton} flex-1"
					disabled={flow.busy}
					onclick={() => (naming = false)}>Back</button
				>
				<button
					type="submit"
					form="new-folder"
					class="{primaryButton} flex-[2]"
					disabled={!flow.here || !flow.newFolder.trim() || flow.busy}
				>
					{flow.busy ? 'Creating…' : 'Create and add'}
				</button>
			</div>
		{:else if flow.mode === 'folder'}
			<div class="flex gap-2">
				<button
					type="button"
					class="{secondaryButton} shrink-0"
					disabled={!flow.here || flow.busy}
					onclick={() => (naming = true)}
				>
					<FolderPlusIcon class="size-4.5" />New
					<span class="sr-only">folder in {hereName}</span>
				</button>
				<button
					type="button"
					class="{primaryButton} flex-1"
					disabled={!flow.here || flow.hereIsProject || flow.busy}
					onclick={() => add(flow.addHere())}
				>
					<span class="truncate"
						>{flow.hereIsProject
							? 'Already a project'
							: flow.busy
								? 'Adding…'
								: `Add ${hereName}`}</span
					>
				</button>
			</div>
		{:else if placing}
			<button
				type="button"
				class={primaryButton}
				disabled={!flow.here}
				onclick={() => (placing = false)}
			>
				<span class="truncate">Clone into {hereName}</span>
			</button>
		{:else}
			<button
				type="button"
				class={primaryButton}
				disabled={!flow.here || !flow.cloneUrl || flow.busy}
				onclick={() => add(flow.cloneHere())}
			>
				{#if flow.busy}<Spinner class="size-4" />{/if}
				<span class="truncate"
					>{flow.busy ? 'Cloning' : 'Clone'}
					{flow.repo?.nameWithOwner ?? (flow.url || 'a repository')}</span
				>
			</button>
		{/if}
	{/snippet}
</Sheet>
