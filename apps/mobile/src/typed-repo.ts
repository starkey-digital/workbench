/** What was typed in the clone box when it names a repository itself (a URL, `git@…` or
 *  `owner/repo`), so it can be cloned as it is; null while it is only a search. */
export function typedRepo(text: string): string | null {
	const s = text.trim();
	return /^(\w+:\/\/\S+|git@\S+|[\w.-]+\/[\w.-]+)$/.test(s) ? s : null;
}
