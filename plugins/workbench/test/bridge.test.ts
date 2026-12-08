import { expect, test } from 'bun:test';
import type { EngineInterface } from 'claude-code';
import { forward } from '../hooks/bridge';

type Post = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

function fakeEngine(env: Record<string, string>, posts: Post[]) {
	return {
		env: { get: async (k: string) => env[k] },
		session: { id: async () => 'sid', cwd: async () => '/repo' },
		http: {
			fetch: async (url: string, init: { headers: Record<string, string>; body: string }) => {
				posts.push({ url, headers: init.headers, body: JSON.parse(init.body) });
				return { status: 204 };
			}
		},
		clock: { sleep: () => new Promise(() => {}) }
	} as unknown as EngineInterface;
}

test('posts the event as its classic hook, with the session, to the bridge', async () => {
	const posts: Post[] = [];
	const $ = fakeEngine(
		{ WORKBENCH_HOOK_SOCKET: '127.0.0.1:9#s3cret', WORKBENCH_PANE_ID: 'p1' },
		posts
	);
	await forward($, {
		hook_event_name: 'PostToolUse',
		tool_name: 'Bash',
		tool_input: { command: 'git commit' }
	});
	expect(posts).toEqual([
		{
			url: 'http://127.0.0.1:9/hook',
			headers: { 'content-type': 'application/json', 'x-workbench-hook-secret': 's3cret' },
			body: {
				pane_id: 'p1',
				hook: {
					session_id: 'sid',
					cwd: '/repo',
					hook_event_name: 'PostToolUse',
					tool_name: 'Bash',
					tool_input: { command: 'git commit' }
				}
			}
		}
	]);
});

test('outside a Workbench pane nothing is sent', async () => {
	const posts: Post[] = [];
	await forward(fakeEngine({ WORKBENCH_HOOK_SOCKET: '127.0.0.1:9#s' }, posts), {
		hook_event_name: 'Stop'
	});
	await forward(fakeEngine({ WORKBENCH_PANE_ID: 'p1' }, posts), { hook_event_name: 'Stop' });
	expect(posts).toEqual([]);
});

test('a bridge that does not answer is waited on once, then not for a while', async () => {
	const realNow = Date.now;
	let now = 1_000_000;
	Date.now = () => now;
	try {
		let sleeps = 0;
		const env: Record<string, string> = {
			WORKBENCH_HOOK_SOCKET: '127.0.0.1:9#s',
			WORKBENCH_PANE_ID: 'p1'
		};
		const $ = {
			env: { get: async (k: string) => env[k] },
			session: { id: async () => 'sid', cwd: async () => '/repo' },
			http: { fetch: () => new Promise(() => {}) },
			clock: {
				sleep: async () => {
					sleeps++;
				}
			}
		} as unknown as EngineInterface;
		await forward($, { hook_event_name: 'Stop' });
		expect(sleeps).toBe(1);
		await forward($, { hook_event_name: 'Stop' });
		expect(sleeps).toBe(1);
		now += 30_001;
		await forward($, { hook_event_name: 'Stop' });
		expect(sleeps).toBe(2);
	} finally {
		Date.now = realNow;
	}
});

test('a failing engine call never throws out of the hook', async () => {
	const $ = {
		env: {
			get: async () => {
				throw new Error('denied');
			}
		}
	} as unknown as EngineInterface;
	expect(await forward($, { hook_event_name: 'Stop' })).toBeUndefined();
});
