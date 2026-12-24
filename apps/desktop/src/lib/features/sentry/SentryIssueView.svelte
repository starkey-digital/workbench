<script lang="ts">
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
	import XIcon from '@lucide/svelte/icons/x';
	import { iconButton, outlineButton, sectionLabel } from '$features/sidebar/styles';
	import { formatRelativeTime } from '$lib/utils/format';
	import { openUrl } from '$lib/utils/open-url';
	import { getSentryStore } from '$stores/context';
	import type { SentryFrame, SentryIssue } from '$types/sentry';
	import { compact } from './sentry-view';
	import SentryFixButton from './SentryFixButton.svelte';

	/** One issue with its latest event; key it by the issue. */
	let { issue }: { issue: SentryIssue } = $props();

	const sentry = getSentryStore();
	const detail = $derived(sentry.detail);

	/** Library frames are hidden until asked for, unless there is nothing else. */
	let showLibrary = $state(false);
	const visible = (frames: SentryFrame[]) =>
		showLibrary || !frames.some((f) => f.inApp) ? frames : frames.filter((f) => f.inApp);
	const hasHidden = $derived(
		detail?.exceptions.some((e) => e.frames.some((f) => f.inApp) && e.frames.some((f) => !f.inApp))
	);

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
		const age = formatRelativeTime(at, sentry.now);
		return release ? `${age} · ${release}` : age;
	}
</script>

<aside class="flex h-full min-h-0 flex-col bg-wb-panel" aria-label={issue.shortId}>
	<header class="flex h-[38px] shrink-0 items-center gap-1.5 border-b border-wb-hair px-3">
		<span class="min-w-0 flex-1 truncate font-mono text-[11px] text-wb-ink-mute"
			>{issue.shortId}</span
		>
		<SentryFixButton {issue} />
		<button type="button" class={outlineButton} onclick={() => sentry.settle(issue, 'resolved')}>
			Resolve
		</button>
		<button
			type="button"
			class={outlineButton}
			title="Hide it until it gets worse"
			onclick={() => sentry.settle(issue, 'ignored')}
		>
			Ignore
		</button>
		<button
			type="button"
			class={iconButton}
			aria-label="Open in Sentry"
			title="Open in Sentry"
			onclick={() => openUrl(issue.permalink)}
		>
			<ExternalLinkIcon class="size-3" />
		</button>
		<button
			type="button"
			class={iconButton}
			aria-label="Close issue"
			onclick={() => sentry.select(null)}
		>
			<XIcon class="size-3" />
		</button>
	</header>

	<div class="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
		<div>
			<h2 class="text-sm font-medium break-words text-wb-ink">{issue.title}</h2>
			<p class="mt-1 font-mono text-[11px] break-all text-wb-ink-soft">
				{issue.org}/{issue.project}{issue.culprit && ` · ${issue.culprit}`}
			</p>
		</div>

		{#if sentry.detailError}
			<p class="text-xs text-wb-err">{sentry.detailError}</p>
		{:else if !detail}
			<p class="text-xs text-wb-ink-soft">Reading the latest event…</p>
		{:else}
			<dl class="grid grid-cols-2 gap-x-4 gap-y-2">
				{#each facts as [name, value] (name)}
					<div class="min-w-0">
						<dt class="text-[10.5px] text-wb-ink-soft">{name}</dt>
						<dd class="truncate text-xs text-wb-ink" title={value}>{value}</dd>
					</div>
				{/each}
			</dl>

			{#if detail.message && detail.exceptions.length === 0}
				<p class="font-mono text-[11px] break-words whitespace-pre-wrap text-wb-ink">
					{detail.message}
				</p>
			{/if}

			{#each detail.exceptions as exception, i (i)}
				<section>
					<div class="flex items-baseline gap-2">
						<h3 class="min-w-0 flex-1 font-mono text-[11px] break-words text-wb-err">
							{i > 0 ? 'Caused by ' : ''}{exception.kind}: {exception.value}
						</h3>
						{#if i === 0 && hasHidden}
							<button
								type="button"
								class="shrink-0 text-[11px] text-wb-ink-mute hover:text-wb-ink"
								aria-pressed={showLibrary}
								onclick={() => (showLibrary = !showLibrary)}
							>
								{showLibrary ? 'Hide library frames' : 'Show library frames'}
							</button>
						{/if}
					</div>
					<ol class="mt-1.5 overflow-hidden rounded-md border border-wb-hair">
						{#each visible(exception.frames) as frame, f (f)}
							<li class="border-b border-wb-hair-soft last:border-b-0">
								<p class="bg-wb-panel2 px-2 py-1 font-mono text-[11px] break-all text-wb-ink-mute">
									<span class="text-wb-ink">{frame.function || '(anonymous)'}</span>
									{frame.file}{frame.line === null ? '' : `:${frame.line}`}
								</p>
								{#if frame.inApp && frame.context.length > 0}
									<pre
										class="overflow-x-auto py-1 font-mono text-[11px] leading-[1.6] text-wb-ink-mute">{#each frame.context as [line, code] (line)}<span
												class={['block px-2', line === frame.line && 'bg-wb-err/10 text-wb-ink']}
												><span class="mr-3 inline-block w-8 text-right text-wb-ink-soft select-none"
													>{line}</span
												>{code}</span
											>{/each}</pre>
								{/if}
							</li>
						{/each}
					</ol>
				</section>
			{/each}

			{#if detail.tags.length > 0}
				<section>
					<h3 class={sectionLabel}>Latest event</h3>
					<dl class="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[11px]">
						{#each detail.tags as tag (tag.key)}
							<dt class="text-wb-ink-soft">{tag.key}</dt>
							<dd class="font-mono break-all text-wb-ink">{tag.value}</dd>
						{/each}
					</dl>
				</section>
			{/if}
		{/if}
	</div>
</aside>
