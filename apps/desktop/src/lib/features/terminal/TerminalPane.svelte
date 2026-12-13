<script lang="ts">
	import { log } from '$lib/log';
	import { onDestroy, onMount } from 'svelte';
	import { watch } from 'runed';
	import { Terminal } from '@xterm/xterm';
	import { FitAddon } from '@xterm/addon-fit';
	import { WebLinksAddon } from '@xterm/addon-web-links';
	import { LigaturesAddon } from '@xterm/addon-ligatures';
	import { SearchAddon } from '@xterm/addon-search';
	import { Unicode11Addon } from '@xterm/addon-unicode11';
	import { writeText } from '@tauri-apps/plugin-clipboard-manager';
	import { openUrl } from '$lib/utils/open-url';
	import '@xterm/xterm/css/xterm.css';
	import { terminalOptions } from '$lib/terminal-config';
	import { TerminalConnection, type TerminalExitInfo } from './terminal-connection';
	import TerminalSearch from './TerminalSearch.svelte';
	import { registerShellIntegration, type ShellIntegrationState } from './shell-integration';
	import { TerminalInputDedup } from './input-dedup';
	import { parseOsc52Copy } from './osc52';
	import { installTextareaResidueGuard } from './textarea-residue';
	import { isLayoutDisabled } from './layout-guard';
	import { WebglRenderer } from './webgl-atlas';
	import {
		getClaudeSessionStore,
		getWorkbenchServer,
		getWorkbenchSettingsStore
	} from '$stores/context';
	import { fontPrefs, TERMINAL_PALETTES, terminalFont, themePrefs } from '@workbench/chat-ui';

	let {
		paneId,
		terminalId,
		active
	}: {
		paneId: string;
		/** The server terminal the pane runs in; fixed for this component's life (the parent re-keys). */
		terminalId: string;
		active: boolean;
	} = $props();

	let container: HTMLDivElement;
	let terminal: Terminal | null = null;
	let fitAddon: FitAddon | null = null;
	let webgl: WebglRenderer | null = null;
	let ligatures: LigaturesAddon | null = null;
	let conn: TerminalConnection | null = null;
	let resizeObserver: ResizeObserver | null = null;
	let resizeRAFId: number | null = null;
	let intersectionObserver: IntersectionObserver | null = null;
	let searchAddon = $state<SearchAddon | null>(null);
	let searchOpen = $state(false);
	let shellState: ShellIntegrationState | null = null;
	let terminalError = $state('');
	/** Detached until a click re-attaches: another device took it, or the socket dropped. */
	let detached = $state<'taken_over' | 'dropped' | null>(null);
	let removeVisibilityListener: (() => void) | null = null;
	let lastCols = 0;
	let lastRows = 0;
	let documentVisible = document.visibilityState === 'visible';
	let terminalInView = true;
	let perfLogInterval: ReturnType<typeof setInterval> | null = null;
	const claudeSessionStore = getClaudeSessionStore();
	const workbenchSettingsStore = getWorkbenchSettingsStore();
	const server = getWorkbenchServer();
	let inputDedup: TerminalInputDedup;

	// VS Code-style split-axis resize debouncing:
	// Rows resize immediately (cheap — just add/remove viewport lines).
	// Columns debounce at 100ms (expensive — every line must reflow).
	// Short buffers (<200 lines) resize both axes immediately.
	const COL_RESIZE_DEBOUNCE_MS = 100;
	const SHORT_BUFFER_THRESHOLD = 200;
	let colResizeTimeout: ReturnType<typeof setTimeout> | null = null;
	let pendingCols = 0;

	const PERF_LOG_INTERVAL_MS = 10000;
	/** xterm's window size reports, after their `ESC [`. */
	const WINDOW_REPORT = /^[468];\d+;\d+t$/;

	let outputEventsSinceLog = 0;
	let outputBytesSinceLog = 0;
	let outputFlushesSinceLog = 0;
	let outputFlushMsSinceLog = 0;
	let inputEventsSinceLog = 0;
	let inputLatencySamplesSinceLog = 0;
	let inputLatencyTotalMsSinceLog = 0;
	let pendingInputAtMs: number | null = null;

	/**
	 * While xterm parses replayed history: its OSC 52 copies are old and must not
	 * overwrite the clipboard, and its answers to old size queries must not reach
	 * the live program as input.
	 */
	let replaying = false;

	let removeCopyListener: (() => void) | null = null;
	let removeResidueGuard: (() => void) | null = null;
	/** Set by onDestroy: the async onMount checks it after each await, so nothing outlives the pane. */
	let destroyed = false;

	function canFitTerminal(): boolean {
		if (!terminal || !fitAddon || !container) return false;
		if (!active || !terminalInView) return false;
		if (!documentVisible) return false;
		const { width, height } = container.getBoundingClientRect();
		return width > 0 && height > 0;
	}

	function fitTerminal() {
		if (!canFitTerminal()) return;
		fitAddon!.fit();
	}

	// VS Code-style split-axis resize: fit the terminal, then apply
	// row changes immediately and column changes with a short debounce.
	function smartResize() {
		if (isLayoutDisabled()) return;
		if (!canFitTerminal() || !terminal || !fitAddon) return;

		// Use FitAddon to propose new dimensions without applying them
		const dims = fitAddon.proposeDimensions();
		if (!dims || dims.cols <= 0 || dims.rows <= 0) return;

		const colsChanged = dims.cols !== terminal.cols;
		const rowsChanged = dims.rows !== terminal.rows;
		if (!colsChanged && !rowsChanged) return;

		const isShortBuffer = terminal.buffer.normal.length < SHORT_BUFFER_THRESHOLD;

		if (isShortBuffer) {
			// Short buffers: resize both axes immediately (like VS Code)
			terminal.resize(dims.cols, dims.rows);
			return;
		}

		// Rows are cheap — apply immediately
		if (rowsChanged && !colsChanged) {
			terminal.resize(terminal.cols, dims.rows);
			return;
		}

		// Columns are expensive — debounce
		if (colsChanged) {
			// Apply row change immediately if there is one
			if (rowsChanged) {
				terminal.resize(terminal.cols, dims.rows);
			}
			// Debounce column change
			pendingCols = dims.cols;
			if (colResizeTimeout) clearTimeout(colResizeTimeout);
			colResizeTimeout = setTimeout(() => {
				if (!terminal) return;
				terminal.resize(pendingCols, terminal.rows);
				colResizeTimeout = null;
			}, COL_RESIZE_DEBOUNCE_MS);
		}
	}

	// Flush any pending column resize immediately (used on tab switch)
	function flushPendingResize() {
		if (colResizeTimeout && terminal && pendingCols > 0) {
			clearTimeout(colResizeTimeout);
			colResizeTimeout = null;
			terminal.resize(pendingCols, terminal.rows);
		}
	}

	/**
	 * Open a terminal link in the user's browser.
	 *
	 * Used for both link kinds xterm surfaces. Regex-matched plain URLs go through
	 * WebLinksAddon; http(s) OSC 8 hyperlinks (emitted by `gh`, `npm`, `claude`, …)
	 * are handled by xterm core's OscLinkProvider, which — with no `linkHandler`
	 * set — falls back to `confirm()` + `window.open()`. Both fail under Tauri: the
	 * dialog plugin replaces `window.confirm` with an async invoke of
	 * `plugin:dialog|confirm`, a command it never registers, so the click died in
	 * an ACL rejection (an unhandled promise rejection, not even a visible error).
	 *
	 * `openUrl` toasts a refused URL (anything but http(s)/mailto/tel) instead of
	 * reproducing the invisible failure this replaced.
	 */
	function openLink(_event: MouseEvent, uri: string): void {
		void openUrl(uri);
	}

	function logPerfSnapshotIfEnabled() {
		if (!workbenchSettingsStore.terminalTelemetryEnabled) return;
		const avgFlushMs =
			outputFlushesSinceLog > 0 ? outputFlushMsSinceLog / outputFlushesSinceLog : 0;
		const avgInputLatencyMs =
			inputLatencySamplesSinceLog > 0
				? inputLatencyTotalMsSinceLog / inputLatencySamplesSinceLog
				: 0;

		console.info('[TerminalPerf]', {
			paneId,
			outputEvents: outputEventsSinceLog,
			outputBytes: outputBytesSinceLog,
			outputFlushes: outputFlushesSinceLog,
			avgFlushMs: Number(avgFlushMs.toFixed(2)),
			inputEvents: inputEventsSinceLog,
			avgInputLatencyMs: Number(avgInputLatencyMs.toFixed(2))
		});

		outputEventsSinceLog = 0;
		outputBytesSinceLog = 0;
		outputFlushesSinceLog = 0;
		outputFlushMsSinceLog = 0;
		inputEventsSinceLog = 0;
		inputLatencySamplesSinceLog = 0;
		inputLatencyTotalMsSinceLog = 0;
	}

	/** Write PTY bytes into xterm: it batches parsing itself and skips rendering while hidden. */
	function writeTerminalData(bytes: Uint8Array, replay: boolean) {
		outputEventsSinceLog += 1;
		outputBytesSinceLog += bytes.length;

		if (pendingInputAtMs !== null && bytes.length > 0) {
			inputLatencySamplesSinceLog += 1;
			inputLatencyTotalMsSinceLog += performance.now() - pendingInputAtMs;
			pendingInputAtMs = null;
		}

		if (replay) terminal?.write('', () => (replaying = true));
		const start = performance.now();
		terminal?.write(bytes, () => {
			if (replay) replaying = false;
			outputFlushesSinceLog += 1;
			outputFlushMsSinceLog += performance.now() - start;
		});
	}

	// On tab switch: flush pending resizes synchronously and fit the terminal
	watch(
		() => active,
		() => {
			if (!active || !fitAddon || !terminal) return;
			flushPendingResize();
			// With overlay model, the container maintains dimensions when hidden
			// (visibility:hidden instead of display:none). Only re-fit if
			// dimensions actually changed (e.g., window was resized while this
			// tab was inactive).
			const dims = fitAddon.proposeDimensions();
			if (dims && (dims.cols !== terminal.cols || dims.rows !== terminal.rows)) {
				fitTerminal();
			}
		}
	);

	const palette = $derived(TERMINAL_PALETTES[themePrefs.theme]);

	watch(
		() => palette,
		(theme) => {
			if (terminal) terminal.options.theme = theme;
		},
		{ lazy: true }
	);

	watch(
		() => [fontPrefs.terminalFamily, fontPrefs.value.terminalSize] as const,
		() =>
			void terminalFont().then((font) => {
				if (!terminal) return;
				Object.assign(terminal.options, font);
				fitTerminal();
			}),
		{ lazy: true }
	);

	onMount(async () => {
		try {
			inputDedup = new TerminalInputDedup(paneId, () => claudeSessionStore.paneType(paneId));

			// Wait for fonts to load so cell measurements are accurate
			await document.fonts.ready;
			const font = await terminalFont();
			if (destroyed) return;

			terminal = new Terminal({
				...terminalOptions,
				...font,
				theme: palette,
				// Unlike WebLinksAddon's plain URLs, OSC 8 links are handled by xterm
				// core, so they need this handler. Only http(s)
				// OSC 8 links reach us: OscLinkProvider drops other schemes unless the
				// handler sets `allowNonHttpProtocols`, which we deliberately don't —
				// it would hand terminal-controlled URIs (`file:`, Windows `ms-*:`) to
				// the OS opener, and any opt-in needs its own scheme allowlist first.
				linkHandler: { activate: openLink }
			});
			fitAddon = new FitAddon();
			terminal.loadAddon(fitAddon);
			searchAddon = new SearchAddon({ highlightLimit: 1000 });
			terminal.loadAddon(searchAddon);

			terminal.loadAddon(new WebLinksAddon(openLink));
			terminal.loadAddon(new Unicode11Addon());
			terminal.unicode.activeVersion = '11';
			// OSC 52 copy (nvim, tmux, ssh) through the native clipboard: the webview's
			// needs a user gesture, and these writes arrive from the socket. Write-only:
			// a read request is swallowed unanswered.
			terminal.parser.registerOscHandler(52, (data) => {
				const text = parseOsc52Copy(data);
				// Only from a server that marks replays: from an older one, history would
				// set the clipboard back to an old copy.
				if (text === null || replaying || !conn?.marksReplays) return true;
				// A promise, so xterm waits and back-to-back copies land in order.
				return writeText(text).then(
					() => true,
					(error) => {
						log.warn('TerminalPane', 'OSC 52 copy failed', error);
						return true;
					}
				);
			});

			// Intercept a key event: tell xterm.js to skip its own handling AND
			// prevent the browser from firing the follow-up keypress/input event
			// on xterm's hidden textarea (which would otherwise re-emit the key
			// via onData — the root cause of Shift+Enter duplication).
			// This matches VS Code's xterm integration pattern.
			const intercept = (event: KeyboardEvent): false => {
				event.preventDefault();
				event.stopPropagation();
				return false;
			};

			terminal.attachCustomKeyEventHandler((event: KeyboardEvent) => {
				// Ctrl+F / Cmd+F -> open search
				if (event.key === 'f' && (event.ctrlKey || event.metaKey) && !event.shiftKey) {
					if (event.type === 'keydown') {
						searchOpen = true;
					}
					return intercept(event);
				}

				// Escape with search open -> close search instead of forwarding to PTY
				if (event.key === 'Escape' && searchOpen) {
					if (event.type === 'keydown') {
						searchOpen = false;
						terminal?.focus();
					}
					return intercept(event);
				}

				// Always forward Escape directly to PTY. xterm.js may swallow it
				// (e.g. to clear a selection) which makes it feel unresponsive in TUIs.
				if (event.key === 'Escape') {
					if (event.type === 'keydown') {
						const isAI = claudeSessionStore.paneType(paneId) !== null;
						conn?.write(isAI ? '\x1b\x1b' : '\x1b');
					}
					return intercept(event);
				}
				if (
					event.key === 'Enter' &&
					event.shiftKey &&
					!event.altKey &&
					!event.ctrlKey &&
					!event.metaKey
				) {
					const paneType = claudeSessionStore.paneType(paneId);
					// Codex: Ctrl+J (LF).
					// Claude: ESC+CR — same sequence VS Code's `/terminal-setup`
					// keybinding sends; avoids bracketed-paste doubling.
					// Shell: bracketed-paste newline so zsh/bash insert a literal
					// newline into the in-progress command instead of submitting —
					// only when the program asked for bracketed paste, or the markers
					// arrive as literal text; otherwise xterm sends its plain Enter.
					const seq =
						paneType === 'codex'
							? '\x0A'
							: paneType === 'claude'
								? '\x1b\r'
								: terminal?.modes.bracketedPasteMode
									? '\x1b[200~\n\x1b[201~'
									: null;
					if (seq === null) return true;
					if (event.type === 'keydown') conn?.write(seq);
					return intercept(event);
				}
				// Ctrl+Shift+Up/Down -> navigate between prompt boundaries
				if (
					event.ctrlKey &&
					event.shiftKey &&
					(event.key === 'ArrowUp' || event.key === 'ArrowDown')
				) {
					if (event.type === 'keydown' && shellState && terminal) {
						const buf = terminal.buffer.active;
						const currentLine = buf.viewportY;
						const target =
							event.key === 'ArrowUp'
								? shellState.previousPromptLine(currentLine)
								: shellState.nextPromptLine(currentLine);
						if (target !== null) {
							terminal.scrollToLine(target);
						}
					}
					return intercept(event);
				}
				return true;
			});

			// VS Code: open terminal first, THEN load WebGL addon
			// (WebGL needs the canvas element to exist)
			terminal.open(container);
			if (terminal.textarea) removeResidueGuard = installTextareaResidueGuard(terminal.textarea);

			// Ligatures before WebGL, so its texture atlas picks up their styles
			// (VS Code recreates the WebGL renderer whenever ligatures change).
			try {
				const addon = new LigaturesAddon();
				terminal.loadAddon(addon);
				ligatures = addon;
			} catch (error) {
				log.warn('TerminalPane', 'Ligatures addon failed to load:', error);
			}

			// Load addons that require the canvas element to exist
			// After context loss, re-fit to recalculate cell metrics
			// (different renderers may have slightly different measurements)
			webgl = new WebglRenderer(terminal, () => requestAnimationFrame(() => fitTerminal()));
			webgl.load();

			// Shell integration: parse OSC 133 sequences for prompt/command tracking
			shellState = registerShellIntegration(terminal);

			// Sync PTY size whenever xterm resizes (from FitAddon or any source)
			terminal.onResize(({ cols, rows }: { cols: number; rows: number }) => {
				if (cols <= 0 || rows <= 0) return;
				lastCols = cols;
				lastRows = rows;
				// Guard on readyState===OPEN is inside conn.resize()
				conn?.resize(cols, rows);
			});

			terminal.onData((data: string) => {
				// Size reports (`CSI 4|6|8 ; … t`) answering replayed history, or from a
				// server that doesn't mark replays (can't tell history from live), are
				// dropped. Other replies go out: they may answer a query the program sent
				// before this pane attached and still waits on.
				if (
					(replaying || !conn?.marksReplays) &&
					data.startsWith('\x1b[') &&
					WINDOW_REPORT.test(data.slice(2))
				)
					return;
				const now = performance.now();
				// WKWebView occasionally re-emits a just-typed run as one printable
				// blob (xterm textarea/composition quirk). Drop the duplicate so the
				// PTY doesn't see the text twice; the guard reports each drop.
				if (inputDedup.isDuplicateFlush(data, now)) return;
				inputDedup.recordSent(data, now);
				inputEventsSinceLog += 1;
				pendingInputAtMs = now;
				conn?.write(data);
			});

			// Fit before connecting PTY so it starts with the correct size.
			fitTerminal();
			if (terminal.cols <= 0 || terminal.rows <= 0) {
				terminal.resize(lastCols > 0 ? lastCols : 80, lastRows > 0 ? lastRows : 24);
			}

			// On attach the server replays scrollback: reset xterm first so it isn't printed twice.
			conn = new TerminalConnection(
				terminalId,
				(bytes: Uint8Array, replay: boolean) => {
					writeTerminalData(bytes, replay);
				},
				({ reason, code }: TerminalExitInfo) => {
					if (reason === 'taken_over' || reason === 'dropped') {
						// The PTY keeps running; reattaching is an explicit click, never
						// automatic, so two devices can't ping-pong.
						detached = reason;
					} else if (code != null) {
						terminal?.writeln(`\r\n[process exited: ${code}]`);
					} else {
						terminal?.writeln('\r\n[session ended]');
					}
				},
				() => {
					// Reset xterm before the server replays scrollback (re-attach path).
					// In-band (RIS, which runs reset()), so output xterm hasn't parsed
					// yet is cleared with the rest instead of printing after the reset.
					// CAN first: it aborts a sequence the dropped socket cut off, where
					// RIS's ESC would complete it (an OSC 52 copy of old text).
					terminal?.write('\x18\x1bc');
				},
				server.address
			);

			await conn.connect(terminal.cols, terminal.rows);
			// onDestroy already released the terminal and its connection.
			if (destroyed) return;

			// VS Code-style resize: use ResizeObserver but with smart
			// split-axis debouncing instead of a flat 500ms delay
			resizeObserver = new ResizeObserver(() => {
				if (resizeRAFId !== null) return;
				resizeRAFId = requestAnimationFrame(() => {
					resizeRAFId = null;
					smartResize();
				});
			});
			resizeObserver.observe(container);

			// Post-process xterm's copy output for AI panes only: strip trailing
			// whitespace from every line. Claude Code / Codex pad rows with spaces
			// to paint backgrounds, which xterm's selection can't distinguish
			// from real content. Shell copies pass through untouched so that
			// legitimate trailing whitespace (e.g. in code) is preserved.
			// CRLF-safe: xterm joins lines with \r\n on Windows.
			const onCopy = (event: ClipboardEvent) => {
				if (claudeSessionStore.paneType(paneId) === null) return;
				const data = event.clipboardData?.getData('text/plain');
				if (!data) return;
				const cleaned = data.replace(/[ \t]+(?=\r?\n|$)/g, '');
				if (cleaned === data) return;
				event.clipboardData!.setData('text/plain', cleaned);
				event.preventDefault();
			};
			container.addEventListener('copy', onCopy);
			// A real paste legitimately delivers a multi-char run; record its
			// timestamp so the duplicate-flush guard stands down briefly and never
			// drops pasted text. Capture phase so this runs on `container` BEFORE
			// xterm's textarea handler emits the pasted text via onData — otherwise
			// the guard would evaluate the paste with a stale timestamp.
			const onPaste = () => inputDedup.notePaste(performance.now());
			container.addEventListener('paste', onPaste, true);
			removeCopyListener = () => {
				container.removeEventListener('copy', onCopy);
				container.removeEventListener('paste', onPaste, true);
			};

			intersectionObserver = new IntersectionObserver(
				(entries) => {
					const entry = entries[0];
					terminalInView = Boolean(entry?.isIntersecting && entry.intersectionRatio > 0);
					if (!active || !documentVisible || !terminalInView) return;
					fitTerminal();
				},
				{ threshold: 0.01 }
			);
			intersectionObserver.observe(container);

			const onVisibilityChange = () => {
				documentVisible = document.visibilityState === 'visible';
				if (!active || !documentVisible || !terminalInView) return;
				flushPendingResize();
				fitTerminal();
			};
			document.addEventListener('visibilitychange', onVisibilityChange);
			removeVisibilityListener = () => {
				document.removeEventListener('visibilitychange', onVisibilityChange);
			};
			if (workbenchSettingsStore.terminalTelemetryEnabled) {
				perfLogInterval = setInterval(logPerfSnapshotIfEnabled, PERF_LOG_INTERVAL_MS);
			}
		} catch (error) {
			if (!destroyed) terminalError = `Failed to start terminal: ${String(error)}`;
		}
	});

	async function takeControl() {
		if (!conn || !terminal) return;
		const was = detached;
		detached = null;
		try {
			await conn.takeControl(terminal.cols, terminal.rows);
			terminal.focus();
		} catch (error) {
			detached = was;
			terminalError = `Failed to take control: ${String(error)}`;
		}
	}

	onDestroy(() => {
		destroyed = true;
		if (resizeRAFId !== null) cancelAnimationFrame(resizeRAFId);
		if (colResizeTimeout) clearTimeout(colResizeTimeout);
		if (perfLogInterval) clearInterval(perfLogInterval);
		removeVisibilityListener?.();
		removeCopyListener?.();
		removeResidueGuard?.();
		resizeObserver?.disconnect();
		intersectionObserver?.disconnect();
		shellState?.dispose();
		searchAddon?.dispose();
		// Detach only: the terminal is the server's, and ends when its pane closes.
		conn?.dispose();
		// xterm parses queued output on a timer dispose() doesn't cancel; parsed after
		// dispose, it refreshes a renderer that's gone (WORKBENCH-H). Dispose once it's parsed.
		// Ligatures go first too: xterm disposes its addons after its renderer, and
		// this one's dispose refreshes the terminal, running a viewport sync queued
		// before teardown against the renderer that's gone (WORKBENCH-H).
		const t = terminal;
		const w = webgl;
		const l = ligatures;
		const release = () => {
			try {
				l?.dispose();
			} finally {
				w?.drop();
				t?.dispose();
			}
		};
		try {
			if (t) t.write('', release);
			else release();
		} catch {
			release(); // write refuses once its queue passes xterm's limit
		}
	});
</script>

<div class="terminal-wrapper" style:background={palette.background}>
	<div
		class="terminal-shell"
		{@attach (el) => {
			container = el;
		}}
	></div>
	{#if terminalError}
		<div class="terminal-error" style:background={palette.background}>
			<div class="text-center">
				<p>{terminalError}</p>
				<button
					class="mt-2 rounded bg-wb-ink/10 px-3 py-1 text-xs hover:bg-wb-ink/20"
					type="button"
					onclick={() => (terminalError = '')}
				>
					Dismiss
				</button>
			</div>
		</div>
	{/if}
	{#if detached && !terminalError}
		<div class="terminal-takeover">
			<div class="text-center">
				<p>{detached === 'dropped' ? 'Connection lost' : 'Opened on another device'}</p>
				<button
					class="mt-2 rounded bg-wb-ink/10 px-3 py-1 text-xs hover:bg-wb-ink/20"
					type="button"
					onclick={takeControl}
				>
					{detached === 'dropped' ? 'Reconnect' : 'Take control'}
				</button>
			</div>
		</div>
	{/if}
	{#if searchOpen && searchAddon}
		<TerminalSearch
			{searchAddon}
			onClose={() => {
				searchOpen = false;
				terminal?.focus();
			}}
		/>
	{/if}
</div>

<style>
	.terminal-wrapper {
		position: relative;
		height: 100%;
		width: 100%;
		padding: 6px 8px;
		overflow: hidden;
		box-sizing: border-box;
		contain: strict;
	}

	/* xterm's WebGL addon gives its full-size canvases an inline z-index; without a
	   stacking context here they paint above (and swallow clicks on) the overlays below. */
	.terminal-shell {
		height: 100%;
		width: 100%;
		isolation: isolate;
	}

	.terminal-takeover {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		background: color-mix(in srgb, var(--wb-bg) 70%, transparent);
		color: var(--wb-ink);
		font-size: 12px;
	}

	.terminal-error {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		color: var(--wb-err);
		font-size: 12px;
		font-family: var(--font-mono, ui-monospace, monospace);
	}
</style>
