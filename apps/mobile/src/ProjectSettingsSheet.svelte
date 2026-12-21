<script lang="ts">
	import { onMount } from 'svelte';
	import { baseName, type ProjectConfig } from '@workbench/types';
	import type { MobileClient } from './client.svelte';
	import { dangerButton, field, fieldLabel, primaryButton, secondaryButton } from './controls.ts';
	import { errorText } from './error-text.ts';
	import { tildePath } from './home-format';
	import MenuGroup from './MenuGroup.svelte';
	import {
		accountFromOption,
		accountOption,
		DEFAULT_LOGIN,
		FOLLOW_ACTIVE,
		unknownAccount
	} from './project-account.ts';
	import SelectRow from './SelectRow.svelte';
	import Sheet from './Sheet.svelte';

	/** A project's name, group and Claude account, and taking it out of Workbench. */
	let {
		client,
		project,
		onClose
	}: { client: MobileClient; project: ProjectConfig; onClose: () => void } = $props();

	/** Group `<select>` values that aren't a group's name. */
	const NO_GROUP = '';
	const NEW_GROUP = ':new';

	const store = $derived(client.store!);
	// Seeded once: the sheet is mounted per open.
	// svelte-ignore state_referenced_locally
	const path = project.path;
	// svelte-ignore state_referenced_locally
	let name = $state(project.name);
	// svelte-ignore state_referenced_locally
	let group = $state(project.group ?? '');
	let namingGroup = $state(false);
	// svelte-ignore state_referenced_locally
	let account = $state(accountOption(project.claudeAccountId));
	let saving = $state(false);
	let confirmingRemove = $state(false);
	let error = $state<string | null>(null);

	const groups = $derived([
		{ id: NO_GROUP, label: 'None' },
		...[...new Set(store.projects.flatMap((p) => (p.group ? [p.group] : [])))].map((g) => ({
			id: g,
			label: g
		})),
		{ id: NEW_GROUP, label: 'New group…' }
	]);
	const unknown = $derived(unknownAccount(account, client.accounts));
	const accounts = $derived([
		{ id: FOLLOW_ACTIVE, label: 'Active account' },
		{ id: DEFAULT_LOGIN, label: client.defaultAccountName },
		...client.accounts.map(({ id, name }) => ({ id, label: name })),
		...(unknown ? [{ id: account, label: `Account not on this phone (${account})` }] : [])
	]);

	// The host's accounts can change while the phone is connected: the picker shows them fresh.
	onMount(() => void client.loadAccounts());

	async function run(work: () => Promise<unknown>): Promise<void> {
		saving = true;
		error = null;
		try {
			await work();
			onClose();
		} catch (e) {
			error = errorText(e);
			confirmingRemove = false;
		} finally {
			saving = false;
		}
	}

	function save(e: SubmitEvent) {
		e.preventDefault();
		void run(() =>
			store.updateProject({
				path,
				name: name.trim(),
				group: group.trim() || undefined,
				claudeAccountId: accountFromOption(account)
			})
		);
	}

	function remove() {
		// Read first: the project's screen, and this sheet, go as soon as the store drops it.
		const { home, projectPrefs } = client;
		void run(async () => {
			await store.removeProject(path);
			projectPrefs.forget(path);
			home.closeProject();
		});
	}
</script>

<Sheet
	label="Settings for {project.name || baseName(path)}"
	title="Project settings"
	onClose={saving ? undefined : onClose}
>
	<form id="project-settings" class="flex flex-col gap-5" onsubmit={save}>
		<label class={fieldLabel}
			>Name
			<input class={field} bind:value={name} placeholder={baseName(path)} enterkeyhint="done" />
		</label>
		<MenuGroup>
			<SelectRow
				label="Group"
				value={namingGroup ? NEW_GROUP : group}
				options={groups}
				onPick={(id) => {
					namingGroup = id === NEW_GROUP;
					group = namingGroup ? '' : id;
				}}
			/>
			{#if client.accounts.length || unknown}
				<SelectRow
					label="Claude account"
					value={account}
					options={accounts}
					onPick={(id) => (account = id)}
				/>
			{/if}
		</MenuGroup>
		{#if namingGroup}
			<label class={fieldLabel}
				>New group
				<!-- svelte-ignore a11y_autofocus -->
				<input
					class={field}
					bind:value={group}
					placeholder="Client work"
					autocapitalize="words"
					enterkeyhint="done"
					autofocus
				/>
			</label>
		{/if}
		<p class="px-1 font-mono text-[12px] break-all text-wb-ink-mute">{tildePath(path)}</p>
	</form>
	{#if confirmingRemove}
		<div class="mt-5 flex flex-col gap-3 rounded-2xl border border-wb-err/40 p-4">
			<p class="text-[14px] text-wb-ink-mute">
				Remove {project.name || baseName(path)} from Workbench? Its open sessions end; the folder stays
				on disk.
			</p>
			<div class="flex gap-2">
				<button
					type="button"
					class="{secondaryButton} flex-1"
					disabled={saving}
					onclick={() => (confirmingRemove = false)}>Keep</button
				>
				<button type="button" class="{dangerButton} flex-1" disabled={saving} onclick={remove}
					>Remove</button
				>
			</div>
		</div>
	{:else}
		<button
			type="button"
			class="mt-3 h-12 w-full rounded-xl text-[15px] font-medium text-wb-err active:bg-wb-panel2"
			disabled={saving}
			onclick={() => (confirmingRemove = true)}>Remove project</button
		>
	{/if}
	{#snippet footer()}
		{#if error}<p class="text-[13px] break-words text-wb-err" role="alert">{error}</p>{/if}
		<button type="submit" form="project-settings" class={primaryButton} disabled={saving}
			>Save</button
		>
	{/snippet}
</Sheet>
