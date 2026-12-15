export { filesClient, type FilesApi, type SearchOptions } from './files-api';
export {
	FileDoc,
	linkedPath,
	OpenFiles,
	relativeTo,
	rootOf,
	splitLine,
	type DocState
} from './open-files.svelte';
export { FileTreeState, fuzzyFilter } from './file-tree.svelte';
export { FileSearchState } from './file-search.svelte';
export { default as CodeEditor } from './CodeEditor.svelte';
export { default as FileEditorPane } from './FileEditorPane.svelte';
export { default as FilesPanel } from './FilesPanel.svelte';
export { default as FileSearch } from './FileSearch.svelte';
export { default as FileTree } from './FileTree.svelte';
export { default as QuickOpen } from './QuickOpen.svelte';
