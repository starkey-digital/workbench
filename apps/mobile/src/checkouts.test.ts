import { expect, it } from 'vitest';
import { ownCheckout } from './checkouts.ts';

const list = (...paths: string[]) =>
	paths.map((path, i) => ({ path, branch: `b${i}`, head: '', isMain: i === 0 }));
const own = (project: string, ...paths: string[]) => ownCheckout(list(...paths), project)?.path;

it("is the project's own folder, not always the main checkout", () => {
	expect(own('/repo', '/repo', '/repo-feature')).toBe('/repo');
	expect(own('/repo-feature/', '/repo', '/repo-feature')).toBe('/repo-feature');
});

it('finds it through a symlinked parent folder', () => {
	const real = ['/Volumes/Data/Repos/api', '/Volumes/Data/Repos/api-sso', '/tmp/agents/12/api'];
	expect(own('/Users/me/Repos/api', ...real)).toBe('/Volumes/Data/Repos/api');
	expect(own('/Users/me/Repos/api-sso', ...real)).toBe('/Volumes/Data/Repos/api-sso');
});

it('is nothing for a bare repository, whose own folder is no checkout', () => {
	expect(own('/repo.git', '/repo-main', '/repo-feature')).toBeUndefined();
	expect(own('/plain')).toBeUndefined();
});
