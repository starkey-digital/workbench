<script lang="ts">
	import LoaderIcon from '@lucide/svelte/icons/loader';
	import { Button } from '@workbench/ui/button';
	import * as Dialog from '@workbench/ui/dialog';
	import { Input } from '@workbench/ui/input';
	import { openUrl } from '$lib/utils/open-url';
	import { getSentryStore } from '$stores/context';
	import type { SentryAccountInfo } from '$types/sentry';

	const DEFAULT_SERVER = 'https://sentry.io';

	/** Mount it per open: its fields start from `editing`, or blank to add an account. */
	let { editing, onClose }: { editing: SentryAccountInfo | null; onClose: () => void } = $props();

	const sentry = getSentryStore();

	let name = $derived(editing?.name ?? '');
	let server = $derived(editing?.server ?? DEFAULT_SERVER);
	let token = $state('');
	let saving = $state(false);
	let error = $state('');

	const tokenPage = $derived.by(() => {
		try {
			return `${new URL(server.trim()).origin}/settings/account/api/auth-tokens/`;
		} catch {
			return null;
		}
	});

	async function save(event: SubmitEvent) {
		event.preventDefault();
		saving = true;
		error = '';
		try {
			await sentry.putAccount({ id: editing?.id, name, server, token });
			onClose();
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		} finally {
			saving = false;
		}
	}
</script>

<Dialog.Root open onOpenChange={(open) => !open && onClose()}>
	<Dialog.Content class="sm:max-w-md">
		<form onsubmit={save} class="grid gap-4">
			<Dialog.Header>
				<Dialog.Title>{editing ? 'Edit Sentry account' : 'Add a Sentry account'}</Dialog.Title>
				<Dialog.Description>
					Shows every organization its token can see. The token stays on this computer.
				</Dialog.Description>
			</Dialog.Header>

			<label class="grid gap-1.5 text-sm font-medium">
				Server
				<Input bind:value={server} placeholder={DEFAULT_SERVER} required />
			</label>
			<label class="grid gap-1.5 text-sm font-medium">
				<span>Name <span class="font-normal text-muted-foreground">(optional)</span></span>
				<Input bind:value={name} placeholder="Work" />
			</label>
			<div class="grid gap-1.5">
				<label class="text-sm font-medium" for="sentry-token">Personal token</label>
				<Input
					id="sentry-token"
					type="password"
					autocomplete="off"
					bind:value={token}
					placeholder={editing ? 'Leave blank to keep the saved one' : ''}
					required={!editing}
				/>
				<p class="text-xs text-muted-foreground">
					Give it Organization: Read and Issue &amp; Event: Read &amp; Write.
					{#if tokenPage}
						<button type="button" class="underline" onclick={() => openUrl(tokenPage)}>
							Create one in Sentry
						</button>
					{/if}
				</p>
			</div>

			{#if error}
				<p class="text-sm text-destructive" role="alert">{error}</p>
			{/if}

			<Dialog.Footer>
				<Button type="button" variant="ghost" onclick={onClose}>Cancel</Button>
				<Button type="submit" class="gap-1.5" disabled={saving}>
					{#if saving}
						<LoaderIcon class="size-3 animate-spin" />
						Checking the token…
					{:else}
						{editing ? 'Save' : 'Add account'}
					{/if}
				</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
