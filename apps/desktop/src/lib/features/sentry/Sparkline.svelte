<script lang="ts">
	import type { SentryPeriod, SentryTrend } from '$types/sentry';
	import { compact } from '@workbench/control-plane-ui/sentry';

	/** Events per bucket, scaled to this line's own peak. */
	let { trend, period }: { trend: SentryTrend; period: SentryPeriod } = $props();

	const WIDTH = 96;
	const HEIGHT = 20;
	const GAP = 1.5;

	const peak = $derived(Math.max(1, ...trend.map(([, count]) => count)));
	const total = $derived(trend.reduce((sum, [, count]) => sum + count, 0));
	const step = $derived(WIDTH / Math.max(1, trend.length));

	function bucketLabel(at: number): string {
		return new Date(at * 1000).toLocaleString(
			'en-US',
			period === '24h' ? { hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric' }
		);
	}
</script>

<svg
	viewBox="0 0 {WIDTH} {HEIGHT}"
	width={WIDTH}
	height={HEIGHT}
	class="shrink-0"
	role="img"
	aria-label="{compact(total)} events over {period}, at most {compact(peak)} at once"
>
	<line x1="0" x2={WIDTH} y1={HEIGHT - 0.5} y2={HEIGHT - 0.5} class="stroke-wb-hair" />
	{#each trend as [at, count], i (at)}
		{@const height = count === 0 ? 0 : Math.max(2, (count / peak) * (HEIGHT - 2))}
		<g class="group/bar">
			<rect
				x={i * step + GAP / 2}
				y={HEIGHT - 1 - height}
				width={step - GAP}
				{height}
				rx="1"
				class="fill-wb-ink-soft group-hover/bar:fill-wb-ink"
			/>
			<!-- The whole column is the hover target, not the bar. -->
			<rect x={i * step} y="0" width={step} height={HEIGHT} fill="transparent">
				<title>{bucketLabel(at)}: {count} {count === 1 ? 'event' : 'events'}</title>
			</rect>
		</g>
	{/each}
</svg>
