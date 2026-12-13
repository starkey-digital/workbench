<script lang="ts">
	import { onMount } from 'svelte';
	import { getWorkbenchSettingsStore } from '$stores/context';
	import { isNativeTerminalAvailable } from '$lib/utils/terminal';
	import type { TerminalRenderer } from '$types/workbench';
	import SettingsSection from './SettingsSection.svelte';
	import SettingsSelect from './SettingsSelect.svelte';
	import SettingsToggle from './SettingsToggle.svelte';

	const store = getWorkbenchSettingsStore();

	let nativeAvailable = $state(false);

	onMount(async () => {
		try {
			nativeAvailable = await isNativeTerminalAvailable();
		} catch {
			nativeAvailable = false;
		}
	});

	const rendererOptions = [
		{ value: 'xterm', label: 'xterm.js (Web)' },
		{ value: 'native', label: 'Native (SwiftTerm)' }
	];
</script>

{#if nativeAvailable}
	<SettingsSection title="Rendering">
		<SettingsSelect
			label="Renderer"
			description="Native uses macOS SwiftTerm and has no split panes. Applies to new workspaces."
			options={rendererOptions}
			value={store.terminalRenderer}
			onValueChange={(v) => store.set('terminalRenderer', v as TerminalRenderer)}
		/>
	</SettingsSection>
{/if}

<SettingsSection title="Diagnostics">
	<SettingsToggle
		label="Terminal telemetry"
		description="Log throughput and latency to the developer console."
		checked={store.terminalTelemetryEnabled}
		onCheckedChange={(checked) => store.set('terminalTelemetryEnabled', checked)}
	/>
</SettingsSection>
