<script lang="ts">
	import { indentWithTab } from '@codemirror/commands';
	import { LanguageDescription } from '@codemirror/language';
	import { languages } from '@codemirror/language-data';
	import { Compartment, EditorState } from '@codemirror/state';
	import { EditorView, keymap } from '@codemirror/view';
	import { basicSetup } from 'codemirror';
	import { untrack } from 'svelte';
	import { editorTheme } from './editor-theme';
	import type { FileDoc } from './open-files.svelte';

	/**
	 * One CodeMirror view showing `doc`. Each file keeps its own editor state
	 * (undo history, selection) while another shows; Mod-S saves.
	 */
	let { doc, onSave }: { doc: FileDoc; onSave: () => void } = $props();

	interface Kept {
		state: EditorState;
		/** The doc's `revision` the state holds; a newer one from disk replaces it. */
		revision: number;
	}

	let view = $state.raw<EditorView>();
	let shown: FileDoc | undefined;
	let shownRevision = 0;

	function stateFor(d: FileDoc): EditorState {
		const language = new Compartment();
		const state = EditorState.create({
			doc: d.text,
			extensions: [
				basicSetup,
				keymap.of([
					{
						key: 'Mod-s',
						preventDefault: true,
						run: () => {
							onSave();
							return true;
						}
					},
					indentWithTab
				]),
				editorTheme,
				language.of([]),
				EditorView.updateListener.of((update) => {
					if (update.docChanged) d.text = update.state.doc.toString();
				})
			]
		});
		// Grammars load on demand; one that arrives after its file hid goes into its kept state.
		void LanguageDescription.matchFilename(languages, d.path)
			?.load()
			.then((support) => {
				const effects = language.reconfigure(support);
				if (shown === d && view) view.dispatch({ effects });
				else {
					const kept = d.editorState as Kept | undefined;
					if (kept) kept.state = kept.state.update({ effects }).state;
				}
			})
			.catch(() => {
				// No grammar: plain text.
			});
		return state;
	}

	function keep(d: FileDoc | undefined): void {
		if (d && view) d.editorState = { state: view.state, revision: shownRevision } satisfies Kept;
	}

	/** The jump each doc last went to: a newer `seq` is a new ask. */
	const jumped = new WeakMap<FileDoc, number>();

	function reveal(v: EditorView, d: FileDoc): void {
		const jump = d.jump;
		if (!jump || jumped.get(d) === jump.seq) return;
		jumped.set(d, jump.seq);
		const at = v.state.doc.line(Math.min(Math.max(jump.line, 1), v.state.doc.lines));
		v.dispatch({
			selection: { anchor: at.from },
			effects: EditorView.scrollIntoView(at.from, { y: 'center' })
		});
		v.focus();
	}

	/** Keeps CodeMirror (an outside library) on the doc shown and its text from disk. */
	function sync() {
		const d = doc;
		const revision = d.revision;
		const ready = d.state === 'ready';
		void d.jump;
		const v = view;
		if (!v) return;
		untrack(() => {
			if (shown !== d) {
				keep(shown);
				const kept = d.editorState as Kept | undefined;
				v.setState(kept && kept.revision === revision ? kept.state : stateFor(d));
				shown = d;
				shownRevision = revision;
			} else if (revision !== shownRevision) {
				const selection = Math.min(v.state.selection.main.head, d.text.length);
				v.dispatch({
					changes: { from: 0, to: v.state.doc.length, insert: d.text },
					selection: { anchor: selection }
				});
				shownRevision = revision;
			}
			if (ready) reveal(v, d);
		});
	}

	function mount(node: HTMLElement) {
		view = new EditorView({ parent: node });
		return () => {
			keep(shown);
			shown = undefined;
			view?.destroy();
			view = undefined;
		};
	}
</script>

<div class="h-full min-h-0 overflow-hidden" {@attach mount} {@attach sync}></div>
