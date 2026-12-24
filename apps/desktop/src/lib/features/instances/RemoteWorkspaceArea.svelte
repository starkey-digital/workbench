<script lang="ts">
	import WorkspaceArea from '$features/workspaces/WorkspaceArea.svelte';
	import type { RemoteInstance } from './instances.svelte';
	import { provideRemoteSession } from './remote-session.svelte';

	/** A remote server's workspaces in the views the local ones use; key it by the instance. */
	let { instance, shown }: { instance: RemoteInstance; shown: boolean } = $props();

	// svelte-ignore state_referenced_locally
	const session = provideRemoteSession(instance);
</script>

<WorkspaceArea projectFor={(ws) => session.projectFor(ws)} {shown} />
