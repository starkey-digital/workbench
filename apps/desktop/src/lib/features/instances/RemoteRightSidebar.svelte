<script lang="ts">
	import { onMount } from 'svelte';
	import RightSidebar from '$features/sidebar/RightSidebar.svelte';
	import { getSidebarStore } from '$stores/context';
	import type { RemoteInstance } from './instances.svelte';
	import { provideRemoteSession } from './remote-session.svelte';

	/** The right sidebar on a remote server's git and GitHub; key it by the instance. */
	let { instance, onClose }: { instance: RemoteInstance; onClose: () => void } = $props();

	const sidebar = getSidebarStore();
	// svelte-ignore state_referenced_locally
	const session = provideRemoteSession(instance);

	/** How often an open sidebar re-reads the host's git state. */
	const POLL_MS = 10_000;

	onMount(() => {
		const timer = setInterval(() => {
			if (sidebar.open) session.pollSidebar();
		}, POLL_MS);
		return () => clearInterval(timer);
	});
</script>

<RightSidebar {onClose} />
