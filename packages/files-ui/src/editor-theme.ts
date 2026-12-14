import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';

const mix = (color: string, pct: number) =>
	`color-mix(in oklab, var(${color}) ${pct}%, transparent)`;

/** The editor in Workbench's tokens: every colour follows the light/dark theme and accent. */
const chrome = EditorView.theme({
	'&': {
		height: '100%',
		fontSize: '13px',
		backgroundColor: 'var(--wb-bg)',
		color: 'var(--wb-ink)'
	},
	'.cm-scroller': { fontFamily: 'var(--font-mono, ui-monospace, monospace)', lineHeight: '1.55' },
	'.cm-content': { caretColor: 'var(--wb-accent)' },
	'.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--wb-accent)' },
	'.cm-gutters': {
		backgroundColor: 'var(--wb-panel)',
		color: 'var(--wb-ink-soft)',
		border: 'none',
		borderRight: '1px solid var(--wb-hair)'
	},
	'.cm-activeLine': { backgroundColor: mix('--wb-panel2', 55) },
	'.cm-activeLineGutter': { backgroundColor: 'var(--wb-panel2)', color: 'var(--wb-ink)' },
	'&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
		backgroundColor: mix('--wb-accent', 28)
	},
	'.cm-searchMatch': { backgroundColor: mix('--wb-warn', 30) },
	'.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: mix('--wb-accent', 40) },
	'.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
		backgroundColor: mix('--wb-accent', 22),
		outline: 'none'
	},
	'.cm-foldPlaceholder': {
		backgroundColor: 'var(--wb-panel2)',
		border: '1px solid var(--wb-hair)',
		color: 'var(--wb-ink-mute)'
	},
	'.cm-panels': {
		backgroundColor: 'var(--wb-panel)',
		color: 'var(--wb-ink)',
		borderColor: 'var(--wb-hair)'
	},
	'.cm-panels input, .cm-panels button': { fontSize: '12px' },
	'.cm-textfield': {
		backgroundColor: 'var(--wb-bg)',
		border: '1px solid var(--wb-hair)',
		color: 'var(--wb-ink)'
	},
	'.cm-button': {
		backgroundImage: 'none',
		backgroundColor: 'var(--wb-panel2)',
		border: '1px solid var(--wb-hair)',
		color: 'var(--wb-ink)'
	},
	'.cm-tooltip': {
		backgroundColor: 'var(--wb-panel)',
		border: '1px solid var(--wb-hair)',
		color: 'var(--wb-ink)'
	},
	'.cm-tooltip-autocomplete > ul > li[aria-selected]': {
		backgroundColor: mix('--wb-accent', 25),
		color: 'var(--wb-ink)'
	}
});

const syntax = HighlightStyle.define([
	{ tag: [t.keyword, t.modifier, t.operatorKeyword, t.controlKeyword], color: 'var(--wb-accent)' },
	{ tag: [t.string, t.special(t.string), t.regexp, t.inserted], color: 'var(--wb-ok)' },
	{ tag: [t.number, t.bool, t.null, t.atom, t.unit], color: 'var(--wb-warn)' },
	{ tag: [t.comment, t.meta, t.docComment], color: 'var(--wb-ink-soft)', fontStyle: 'italic' },
	{
		tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName],
		color: 'var(--wb-claude)'
	},
	{ tag: [t.typeName, t.className, t.namespace, t.tagName], color: 'var(--wb-codex)' },
	{ tag: [t.attributeName, t.propertyName, t.labelName], color: 'var(--wb-ink)' },
	{ tag: [t.deleted, t.invalid], color: 'var(--wb-err)' },
	{ tag: t.heading, fontWeight: '600', color: 'var(--wb-ink)' },
	{ tag: t.link, color: 'var(--wb-accent)', textDecoration: 'underline' },
	{ tag: t.emphasis, fontStyle: 'italic' },
	{ tag: t.strong, fontWeight: '600' }
]);

export const editorTheme = [chrome, syntaxHighlighting(syntax)];
