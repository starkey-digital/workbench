import { expect, it } from 'vitest';
import type { ServerWorkspace, WorkspacePane } from '@workbench/types';
import { paneActivity } from './home-format.ts';
import { paneEntries, panesIn } from './panes.ts';

const workspace = (
	id: string,
	worktreePath?: string,
	pane: Partial<WorkspacePane> = {}
): ServerWorkspace => ({
	id,
	projectPath: '/api',
	projectName: 'api',
	...(worktreePath ? { worktreePath } : {}),
	renderer: 'xterm',
	tabs: [
		{
			id: `tab-${id}`,
			label: 'Claude 1',
			kind: 'claude',
			split: 'horizontal',
			panes: [
				{
					id,
					kind: 'claude',
					sessionId: id,
					terminalId: id,
					status: 'running',
					title: null,
					busy: false,
					busySince: null,
					turnEndedAt: null,
					running: null,
					waiting: null,
					waitingSince: null,
					error: null,
					generation: 1,
					...pane
				}
			]
		}
	]
});

it('keeps the main checkout and each worktree apart, however the host spells the path', () => {
	const entries = paneEntries([workspace('main'), workspace('sso', '/api-sso/')]);
	const ids = (worktreePath?: string) =>
		panesIn(entries, { projectPath: '/api', worktreePath }).map((e) => e.pane.id);
	expect(ids()).toEqual(['main']);
	expect(ids('/api-sso')).toEqual(['sso']);
	expect(ids('/api-gone')).toEqual([]);
});

it('says what a pane is doing, a question to answer first', () => {
	const activity = (pane: Partial<WorkspacePane>) =>
		paneActivity(paneEntries([workspace('p', undefined, pane)])[0]);
	expect(activity({})).toBe('Your turn');
	expect(activity({ busy: true })).toBe('Thinking');
	expect(activity({ kind: 'shell' })).toBe('Terminal');
	expect(activity({ status: 'exited' })).toBe('Exited');
	expect(activity({ busy: true, running: { name: 'Read', detail: '/api/src/a.ts' } })).toBe(
		'src/a.ts'
	);
	expect(activity({ busy: true, waiting: { id: 'r', tool: 'Bash', preview: 'ls' } as never })).toBe(
		'Wants to run a command'
	);
});
