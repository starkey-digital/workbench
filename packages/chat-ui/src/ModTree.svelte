<script lang="ts">
	import type { ModTree } from '@workbench/types';
	import { cn } from '@workbench/ui';

	let { tree }: { tree: ModTree } = $props();

	/** Deeper than this a mod's tree is cut: it's a copy to glance at. */
	const MAX_DEPTH = 24;
	/** A colour only as a name or hex: anything else is ignored. */
	const COLOR = /^(#[0-9a-f]{3,8}|[a-z]+)$/i;

	type Node = ModTree | string | number | null | undefined;

	const prop = (node: ModTree, key: string) => node.props?.[key];
	const text = (node: ModTree, key: string) => {
		const value = prop(node, key);
		return typeof value === 'string' ? value : undefined;
	};
	const color = (node: ModTree) => {
		const value = text(node, 'color');
		return value && COLOR.test(value) ? value : undefined;
	};
	/** A Box stacks its children in a row unless it says column, as a terminal's does. */
	const column = (node: ModTree) =>
		typeof prop(node, 'flexDirection') === 'string' &&
		(prop(node, 'flexDirection') as string).startsWith('column');
</script>

{#snippet draw(node: Node, depth: number)}
	{#if typeof node === 'string' || typeof node === 'number'}
		{node}
	{:else if node && depth < MAX_DEPTH}
		{#if node.type === 'Text'}
			<span
				class={cn(
					'whitespace-pre-wrap',
					prop(node, 'bold') === true && 'font-semibold',
					prop(node, 'italic') === true && 'italic',
					prop(node, 'underline') === true && 'underline',
					prop(node, 'strikethrough') === true && 'line-through',
					prop(node, 'dimColor') === true && 'text-wb-ink-mute'
				)}
				style:color={color(node)}
			>
				{#each node.children ?? [] as child, i (i)}
					{@render draw(child, depth + 1)}
				{/each}
			</span>
		{:else if node.type === 'Button'}
			<span
				class="inline-flex w-fit items-center rounded border border-wb-hair px-1.5 py-0.5 text-wb-ink-mute"
				title="View-only: open the Terminal to use it"
			>
				{text(node, 'label') ?? ''}
				{#each node.children ?? [] as child, i (i)}
					{@render draw(child, depth + 1)}
				{/each}
			</span>
		{:else}
			<div
				class={cn(
					'flex min-w-0 gap-x-1',
					column(node) ? 'flex-col' : 'flex-row flex-wrap items-baseline',
					typeof prop(node, 'borderStyle') === 'string' && 'rounded-md border border-wb-hair p-2'
				)}
			>
				{#if text(node, 'label') && node.type !== 'Box'}
					<span>{text(node, 'label')}</span>
				{/if}
				{#each node.children ?? [] as child, i (i)}
					{@render draw(child, depth + 1)}
				{/each}
			</div>
		{/if}
	{/if}
{/snippet}

<div class="font-mono text-xs leading-relaxed text-wb-ink">
	{@render draw(tree, 0)}
</div>
