import { expect, it } from 'vitest';
import { typedRepo } from './typed-repo.ts';

it('takes a URL, an SSH address or owner/repo as the repository to clone', () => {
	for (const typed of [
		'https://github.com/acme/api',
		'ssh://git@example.com/acme/api.git',
		'git@github.com:acme/api.git',
		'acme/api.js'
	]) {
		expect(typedRepo(`  ${typed} `)).toBe(typed);
	}
});

it('leaves anything else as a search', () => {
	for (const typed of ['', 'api', 'acme/', 'acme/api/src', 'billing api', 'https://']) {
		expect(typedRepo(typed)).toBeNull();
	}
});
