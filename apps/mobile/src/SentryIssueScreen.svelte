<script lang="ts">
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
	import SparklesIcon from '@lucide/svelte/icons/sparkles';
	import { compact, hidesFrames, visibleFrames } from '@workbench/control-plane-ui/sentry';
	import type { SentryIssue } from '@workbench/types';
	import { useBack } from './back-navigation';
	import type { MobileClient } from './client.svelte.ts';
	import { iconButton, primaryButton, secondaryButton } from './controls.ts';
	import { age } from './home-format.ts';
	import type { MobileSentry } from './mobile-sentry.svelte.ts';
	import Notice from './Notice.svelte';
	import { openExternal } from './open-external.ts';
	import ScreenHeader from './ScreenHeader.svelte';
	import SentryLinkSheet from './SentryLinkSheet.svelte';
	import Spinner from './Spinner.svelte';

	/** One issue with its latest event; key it by the issue. */
	let {
		client,
		sentry,
		issue
	}: { client: MobileClient; sentry: MobileSentry; issue: SentryIssue } = $props();

	const detail = $derived(sentry.detail);

	/** Library frames are hidden until asked for, unless there is nothing else. */
	let showLibrary = $state(false);
	const hasHidden = $derived(!!detail && hidesFrames(detail.exceptions));

	const facts = $derived(
		detail
			? [
					['Events', compact(detail.events)],
					['Users', compact(detail.users)],
					['First seen', seen(detail.firstSeen, detail.firstRelease)],
					['Last seen', seen(detail.lastSeen, detail.lastRelease)]
				]
			: []
	);

	function seen(at: string, release: string | null): string {
		const when = age(Date.parse(at), sentry.now);
		const text = when === 'now' ? 'Just now' : `${when} ago`;
		return release ? `${text}, ${release}` : text;
	}

	const back = () => sentry.select(null);
	useBack(back);
</script>

<div class="screen-in fixed inset-0 z-30 flex flex-col bg-wb-bg text-wb-ink">
	<ScreenHeader title={issue.shortId} subtitle="{issue.org}/{issue.project}" onBack={back}>
		{#snippet actions()}
			<button
				type="button"
				class={iconButton}
				aria-label="Open in Sentry"
				onclick={() => openExternal(issue.permalink)}
			>
				<ExternalLinkIcon class="size-5" />
			</button>
		{/snippet}
	</ScreenHeader>

	<main class="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-4 py-4">
		<Notice {client} />

		<div class="flex flex-col gap-1">
			<h2 class="text-[17px] font-semibold break-words">{issue.title}</h2>
			{#if issue.culprit}
				<p class="font-mono text-[13px] break-all text-wb-ink-mute">{issue.culprit}</p>
			{/if}
		</div>

		{#if sentry.detailError}
			<p class="text-[14px] break-words text-wb-err" role="alert">{sentry.detailError}</p>
		{:else if !detail}
			<p class="text-[14px] text-wb-ink-mute" role="status">Reading the latest event…</p>
		{:else}
			<dl class="grid grid-cols-2 gap-x-4 gap-y-3">
				{#each facts as [name, value] (name)}
					<div class="min-w-0">
						<dt class="text-[13px] text-wb-ink-mute">{name}</dt>
						<dd class="text-[15px] break-words">{value}</dd>
					</div>
				{/each}
			</dl>

			{#if detail.message && detail.exceptions.length === 0}
				<p class="font-mono text-[13px] break-words whitespace-pre-wrap">{detail.message}</p>
			{/if}

			{#each detail.exceptions as exception, i (i)}
				<section class="flex flex-col gap-2">
					<h3 class="font-mono text-[13px] break-words text-wb-err">
						{i > 0 ? 'Caused by ' : ''}{exception.kind}: {exception.value}
					</h3>
					<ol
						class="divide-y divide-wb-hair-soft overflow-hidden rounded-xl border border-wb-hair-soft bg-wb-panel"
					>
						{#each visibleFrames(exception.frames, showLibrary) as frame, f (f)}
							<li>
								<p class="px-3 py-2 font-mono text-[12px] break-all text-wb-ink-mute">
									<span class="text-wb-ink">{frame.function || '(anonymous)'}</span>
									{frame.file}{frame.line === null ? '' : `:${frame.line}`}
								</p>
								{#if frame.inApp && frame.context.length > 0}
									<pre
										class="overflow-x-auto bg-wb-bg py-1.5 font-mono text-[12px] leading-[1.6] text-wb-ink-mute"><code
											class="block w-max min-w-full"
											>{#each frame.context as [line, code] (line)}<span
													class={['block px-3', line === frame.line && 'bg-wb-err/10 text-wb-ink']}
													><span
														class="mr-3 inline-block w-8 text-right text-wb-ink-soft select-none"
														>{line}</span
													>{code}</span
												>{/each}</code
										></pre>
								{/if}
							</li>
						{/each}
					</ol>
				</section>
			{/each}
			{#if hasHidden}
				<button
					type="button"
					class="{secondaryButton} shrink-0"
					aria-pressed={showLibrary}
					onclick={() => (showLibrary = !showLibrary)}
				>
					{showLibrary ? 'Hide library frames' : 'Show library frames'}
				</button>
			{/if}

			{#if detail.tags.length > 0}
				<section class="flex flex-col gap-2">
					<h3 class="text-[13px] font-semibold text-wb-ink-mute">Latest event</h3>
					<dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[13px]">
						{#each detail.tags as tag (tag.key)}
							<dt class="text-wb-ink-mute">{tag.key}</dt>
							<dd class="font-mono break-all">{tag.value}</dd>
						{/each}
					</dl>
				</section>
			{/if}
		{/if}
	</main>

	<div
		class="flex shrink-0 flex-col gap-2 border-t border-wb-hair bg-wb-rail px-4 pt-3"
		style="padding-bottom: calc(0.75rem + env(safe-area-inset-bottom));"
	>
		<button
			type="button"
			class={primaryButton}
			disabled={sentry.fixing || !!client.screens.starting}
			onclick={() => sentry.fix(issue)}
		>
			{#if sentry.fixing}<Spinner class="size-4" />{:else}<SparklesIcon class="size-4.5" />{/if}
			Fix with Claude
		</button>
		<div class="flex gap-2">
			<button
				type="button"
				class="{secondaryButton} flex-1"
				onclick={() => sentry.settle(issue, 'resolved')}>Resolve</button
			>
			<button
				type="button"
				class="{secondaryButton} flex-1"
				onclick={() => sentry.settle(issue, 'ignored')}>Ignore</button
			>
		</div>
	</div>
</div>

{#if sentry.linking}
	<SentryLinkSheet {client} {sentry} issue={sentry.linking} />
{/if}
