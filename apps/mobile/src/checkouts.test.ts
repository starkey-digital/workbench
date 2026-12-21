import { expect, it } from 'vitest';
import { ownCheckout } from './checkouts.ts';

const list = (...paths: string[]) =>
	paths.map((path, i) => ({ path, branch: `b${i}`, head: '', isMain: i === 0 }));
const own = (project: string, root: string | undefined, ...paths: string[]) =>
	ownCheckout(list(...paths), project, root)?.path;

it("is the project's own folder, not always the main checkout", () => {
	expect(own('/repo', undefined, '/repo', '/repo-feature')).toBe('/repo');
	expect(own('/repo-feature/', undefined, '/repo', '/repo-feature')).toBe('/repo-feature');
});

it('finds a project behind a symlink, or in a subfolder, by the root the host gave', () => {
	expect(own('/repos/api', '/work/api', '/src/api', '/work/api')).toBe('/work/api');
	expect(own('/mono/apps/mobile', '/mono', '/mono', '/mono/.claude/worktrees/mobile')).toBe(
		'/mono'
	);
});

it('is nothing rather than a checkout that only shares its name', () => {
	expect(own('/repos/api', undefined, '/src/api', '/work/api')).toBeUndefined();
	expect(own('/repo.git', undefined, '/repo-main')).toBeUndefined();
	expect(own('/plain', undefined)).toBeUndefined();
});
