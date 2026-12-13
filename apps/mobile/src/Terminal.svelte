<script lang="ts">
	import ChevronLeftIcon from '@lucide/svelte/icons/chevron-left';
	import { cn } from '@workbench/ui';
	import type { Attachment } from 'svelte/attachments';
	import { Terminal } from '@xterm/xterm';
	import { FitAddon } from '@xterm/addon-fit';
	import { Unicode11Addon } from '@xterm/addon-unicode11';
	import '@xterm/xterm/css/xterm.css';
	import { terminalWsUrl } from '@workbench/transport';
	import { breadcrumb } from '@workbench/telemetry';
	import {
		fontPrefs,
		TERMINAL_OPTIONS,
		TERMINAL_PALETTES,
		terminalFont,
		themePrefs
	} from '@workbench/chat-ui';
	import { watch } from 'runed';
	import { untrack } from 'svelte';
	import { touchScroll } from './touch-scroll.ts';
	import ViewSwitch from './ViewSwitch.svelte';
	import { ctrlApplies, TERMINAL_KEYS, withCtrl } from './terminal-keys.ts';
	import {
		reconnectDelay,
		statusForTextFrame,
		statusLabel,
		statusOnClose,
		type TerminalStatus
	} from './terminal-status.ts';

	let {
		serverUrl,
		token,
		id,
		name,
		onClose,
		onShowChat,
		notice = null
	}: {
		serverUrl: string;
		token?: string;
		id: string;
		name: string;
		onClose: () => void;
		/** Set when this terminal runs a Claude conversation that can show as chat. */
		onShowChat?: () => void;
		/** Why the last action failed. */
		notice?: string | null;
	} = $props();

	let status = $state<TerminalStatus>('connecting');
	let ws: WebSocket | undefined;
	/** Re-attach after a takeover, kicking the device that holds the terminal now. */
	let takeControl = () => {};

	/** Ctrl from the keys row: held for the next character typed on the soft keyboard. */
	let ctrl = $state(false);

	function send(data: string) {
		if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'i', d: data }));
	}

	/** The mounted terminal, for font changes. */
	let view: { term: Terminal; fit: FitAddon } | undefined;

	const palette = $derived(TERMINAL_PALETTES[themePrefs.theme]);

	watch(
		() => palette,
		(theme) => {
			if (view) view.term.options.theme = theme;
		},
		{ lazy: true }
	);

	watch(
		() => [fontPrefs.terminalFamily, fontPrefs.value.terminalSize] as const,
		() =>
			void terminalFont().then((font) => {
				if (!view) return;
				Object.assign(view.term.options, font);
				view.fit.fit();
			}),
		{ lazy: true }
	);

	const mountTerminal: Attachment<HTMLDivElement> = (host) => {
		const term = new Terminal({
			...TERMINAL_OPTIONS,
			// Untracked: theme changes go through the watch above, not a remount.
			theme: untrack(() => palette)
		});
		const fit = new FitAddon();
		term.loadAddon(fit);
		term.loadAddon(new Unicode11Addon());
		term.unicode.activeVersion = '11';
		view = { term, fit };
		// Open once the font has loaded: xterm measures its cells at open, and
		// setting the same font again later wouldn't measure them anew.
		// Untracked: font changes go through the watch above, not a remount.
		void untrack(terminalFont).then((font) => {
			if (view?.term !== term) return;
			Object.assign(term.options, font);
			term.open(host);
			fit.fit();
		});

		let retry: ReturnType<typeof setTimeout> | undefined;
		let attempt = 0;

		// Attach to the persistent session; the server replays scrollback first.
		const attach = () => {
			clearTimeout(retry);
			status = 'connecting';
			let replayed = false;
			const socket = new WebSocket(terminalWsUrl(serverUrl, id, token));
			ws = socket;
			socket.binaryType = 'arraybuffer';

			socket.onopen = () => {
				breadcrumb('terminal.ws', 'open', { attempt });
				status = 'open';
				attempt = 0;
				// No focus here: it would raise the keyboard on every open and re-attach. A tap does.
				socket.send(JSON.stringify({ t: 'r', c: term.cols, r: term.rows }));
			};
			socket.onmessage = (ev) => {
				if (ev.data instanceof ArrayBuffer) {
					// A re-attach replays the whole scrollback; clear the old copy first.
					if (!replayed) term.reset();
					replayed = true;
					term.write(new Uint8Array(ev.data));
				} else {
					status = statusForTextFrame(ev.data) ?? status;
					breadcrumb('terminal.ws', status);
				}
			};
			socket.onclose = (ev) => {
				breadcrumb('terminal.ws', 'closed', { code: ev.code });
				status = statusOnClose(status);
				// Hidden (phone locked): wait for `resume` instead of retrying in the dark.
				if (status === 'reconnecting' && !document.hidden)
					retry = setTimeout(attach, reconnectDelay(attempt++));
			};
		};
		const reattach = () => {
			if (ws) ws.onopen = ws.onmessage = ws.onclose = null;
			ws?.close();
			attempt = 0;
			attach();
		};
		takeControl = reattach;
		attach();

		// After a long sleep the socket can still read OPEN while the server has
		// dropped it, so re-attach rather than trust it.
		let hiddenAt = 0;
		const resume = () => {
			if (document.hidden) {
				hiddenAt = Date.now();
				return;
			}
			const slept = Date.now() - hiddenAt > 10_000;
			if (status === 'reconnecting' || (slept && status === 'open')) reattach();
		};
		document.addEventListener('visibilitychange', resume);

		// Only a typed character takes the latch: xterm's own replies (focus, mouse, cursor reports)
		// pass through and leave it armed.
		term.onData((d) => {
			if (!ctrl || !ctrlApplies(d)) return send(d);
			ctrl = false;
			send(withCtrl(d));
		});
		term.onResize(({ cols, rows }) => {
			if (ws && ws.readyState === WebSocket.OPEN)
				ws.send(JSON.stringify({ t: 'r', c: cols, r: rows }));
		});

		const ro = new ResizeObserver(() => fit.fit());
		ro.observe(host);

		// Re-fit when the soft keyboard shows/hides (visualViewport shrinks).
		const vv = window.visualViewport;
		const onVv = () => fit.fit();
		vv?.addEventListener('resize', onVv);

		return () => {
			ro.disconnect();
			vv?.removeEventListener('resize', onVv);
			document.removeEventListener('visibilitychange', resume);
			clearTimeout(retry);
			// Detach the socket handlers before disposing the terminal so a frame that
			// arrives during teardown can't call term.write() on a disposed terminal.
			// Closing the socket only detaches — the server keeps the shell alive.
			if (ws) {
				ws.onopen = ws.onmessage = ws.onclose = null;
				ws.close();
			}
			ws = undefined;
			view = undefined;
			term.dispose();
		};
	};
</script>

<div class="flex h-full flex-col bg-wb-bg">
	<header
		class="flex shrink-0 items-center gap-2 border-b border-wb-hair bg-wb-rail pr-2 pl-1"
		style="padding-top: env(safe-area-inset-top); min-height: calc(3rem + env(safe-area-inset-top));"
	>
		<button
			type="button"
			class="grid size-9 shrink-0 place-items-center rounded-lg text-wb-ink-mute active:bg-wb-panel2"
			aria-label="Back"
			onclick={onClose}
		>
			<ChevronLeftIcon class="size-5" />
		</button>
		<div class="flex min-w-0 flex-1 flex-col">
			<span class="truncate font-mono text-[13px] font-semibold">{name}</span>
			<span class="flex items-center gap-1.5 truncate text-[10.5px] text-wb-ink-soft" role="status">
				<span
					class={cn(
						'size-1.5 shrink-0 rounded-full',
						status === 'open' && 'bg-wb-ok',
						(status === 'connecting' || status === 'reconnecting') && 'animate-pulse bg-wb-warn',
						status === 'taken_over' && 'bg-wb-warn',
						(status === 'revoked' || status === 'exited') && 'bg-wb-err'
					)}
				></span>
				{statusLabel(status)}
			</span>
		</div>
		{#if status === 'taken_over'}
			<button
				type="button"
				class="h-9 shrink-0 rounded-lg bg-wb-panel2 px-3 text-[12px] font-medium text-wb-ink active:bg-wb-panel"
				onclick={() => takeControl()}
			>
				Take control
			</button>
		{/if}
		{#if onShowChat}
			<ViewSwitch view="terminal" onSwitch={onShowChat} />
		{/if}
	</header>
	{#if notice}
		<p
			class="shrink-0 border-b border-wb-err/30 bg-wb-err/10 px-3 py-2 text-xs text-wb-err"
			role="alert"
		>
			{notice}
		</p>
	{/if}

	<div
		{@attach mountTerminal}
		{@attach (el) =>
			touchScroll(
				el,
				() =>
					view?.term.buffer.active.type === 'normal' && view.term.modes.mouseTrackingMode === 'none'
			)}
		class="min-h-0 flex-1 overflow-hidden p-1"
		style:background={palette.background}
	></div>

	<!-- Above the soft keyboard. pointerdown+preventDefault keeps focus where it is, so a key
	     neither dismisses the keyboard nor raises it. -->
	<div
		class="flex shrink-0 gap-1 overflow-x-auto overscroll-contain border-t border-wb-hair bg-wb-rail px-2 pt-1.5"
		style="padding-bottom: calc(0.375rem + env(safe-area-inset-bottom));"
	>
		<button
			type="button"
			class={cn(
				'h-9 min-w-11 shrink-0 rounded-md border px-2.5 font-mono text-[13px]',
				ctrl
					? 'border-wb-accent bg-wb-accent text-wb-accent-ink'
					: 'border-wb-hair bg-wb-panel2 text-wb-ink active:bg-wb-panel'
			)}
			aria-label="Control, for the next key typed"
			aria-pressed={ctrl}
			onpointerdown={(e) => {
				e.preventDefault();
				ctrl = !ctrl;
			}}
			onclick={(e) => {
				// Keyboard or switch access: no pointerdown came first.
				if (e.detail === 0) ctrl = !ctrl;
			}}
		>
			Ctrl
		</button>
		{#each TERMINAL_KEYS as k (k.label)}
			<button
				type="button"
				class="h-9 min-w-11 shrink-0 rounded-md border border-wb-hair bg-wb-panel2 px-2.5 font-mono text-[13px] text-wb-ink active:bg-wb-panel"
				aria-label={k.name}
				onpointerdown={(e) => {
					e.preventDefault();
					ctrl = false;
					send(k.seq);
				}}
				onclick={(e) => {
					if (e.detail === 0) send(k.seq);
				}}
			>
				{k.label}
			</button>
		{/each}
	</div>
</div>
