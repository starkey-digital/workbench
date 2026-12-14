import { expect, test } from 'bun:test';
import type { Fetch } from '../hooks/link';
import {
	callWorkerTool,
	claimWorkerTools,
	toolArguments,
	type Claim,
	type WorkerTools,
	workerTools
} from '../hooks/workers';

const link = { url: 'http://127.0.0.1:1', token: 'tok' };

function answering(status: number, text: string, seen: unknown[] = []): Fetch {
	return (async (url: string, init?: unknown) => {
		seen.push({ url, init });
		return { status, ok: status < 300, headers: {}, text };
	}) as unknown as Fetch;
}

const none = { key: '', tools: [] };

test('the tools are what the server lists for the key, malformed entries left out', async () => {
	const seen: unknown[] = [];
	const offered = await workerTools(
		answering(
			200,
			JSON.stringify({
				tools: [
					{ name: 'list_workers', description: 'List.', inputSchema: { type: 'object' } },
					{ name: 'broken' }
				]
			}),
			seen
		),
		link,
		'k1'
	);
	expect(offered.key).toBe('k1');
	expect(offered.tools.map((t) => t.name)).toEqual(['list_workers']);
	expect(seen[0]).toMatchObject({
		url: 'http://127.0.0.1:1/mod/tools',
		init: {
			method: 'POST',
			headers: { 'x-workbench-mod-token': 'tok', 'x-workbench-tools-key': 'k1' }
		}
	});
});

const listed = JSON.stringify({
	tools: [{ name: 'list_workers', description: 'List.', inputSchema: { type: 'object' } }]
});

function claimWith(over: Partial<Claim>, seen: unknown[] = []) {
	const kept: WorkerTools[] = [];
	const claim: Claim = {
		fetch: answering(200, listed, seen),
		link,
		launchKey: async () => 'launch-key',
		hideKey: async () => true,
		kept: async () => undefined,
		keep: async (w) => {
			kept.push(w);
		},
		...over
	};
	return { claim, kept };
}

test("the launch's key is hidden, claims the tools once and is kept for a reload", async () => {
	const order: string[] = [];
	const seen: unknown[] = [];
	const { claim, kept } = claimWith(
		{
			hideKey: async () => {
				order.push('hide');
				return true;
			}
		},
		seen
	);
	claim.fetch = (async (url: string, init?: unknown) => {
		order.push('claim');
		seen.push({ url, init });
		return { status: 200, ok: true, headers: {}, text: listed };
	}) as unknown as Fetch;
	const claimed = await claimWorkerTools(claim);
	expect(claimed.key).toBe('launch-key');
	expect(order).toEqual(['hide', 'claim']);
	expect(kept).toEqual([claimed]);

	// A reload finds them kept and asks the server for nothing.
	const reload = claimWith({ kept: async () => claimed, launchKey: async () => undefined });
	const fetched: unknown[] = [];
	reload.claim.fetch = answering(500, '', fetched);
	expect(await claimWorkerTools(reload.claim)).toEqual(claimed);
	expect(fetched).toEqual([]);
});

test('a key that stays in the environment is given up, and no launch key claims nothing', async () => {
	const seen: { init: { method: string } }[] = [];
	const { claim, kept } = claimWith({ hideKey: async () => false }, seen);
	expect(await claimWorkerTools(claim)).toEqual(none);
	expect(seen.map((s) => s.init.method)).toEqual(['DELETE']);
	expect(kept).toEqual([]);

	const fetched: unknown[] = [];
	const bare = claimWith({ launchKey: async () => undefined }, fetched);
	expect(await claimWorkerTools(bare.claim)).toEqual(none);
	expect(fetched).toEqual([]);
});

test('a server without the tools, one that refuses the key, or one that is down offers none', async () => {
	expect(await workerTools(answering(404, ''), link, 'k')).toEqual(none);
	expect(await workerTools(answering(403, ''), link, 'k')).toEqual(none);
	expect(await workerTools(answering(200, 'not json'), link, 'k')).toEqual(none);
	expect(await workerTools(answering(200, '{"tools":[]}'), link, 'k')).toEqual(none);
	const down = (async () => {
		throw new Error('refused');
	}) as unknown as Fetch;
	expect(await workerTools(down, link, 'k')).toEqual(none);
});

test("a call forwards the tool's own arguments and returns the answer", async () => {
	const seen: { init: { body: string; headers: Record<string, string> } }[] = [];
	const args = toolArguments({
		tool: 'mcp__workbench__read_worker',
		tool_use_id: 'toolu_1',
		agentId: 'a1',
		consent: 'pressed',
		id: 'w1',
		last: 3
	});
	expect(args).toEqual({ id: 'w1', last: 3 });
	const answer = await callWorkerTool(
		answering(200, JSON.stringify({ text: '{"items":[]}' }), seen),
		link,
		'k1',
		'read_worker',
		args
	);
	expect(answer).toEqual({ result: '{"items":[]}' });
	expect(seen[0].init.headers['x-workbench-tools-key']).toBe('k1');
	expect(JSON.parse(seen[0].init.body)).toEqual({
		name: 'read_worker',
		arguments: { id: 'w1', last: 3 }
	});
});

test('a refusal or failure reaches the model as an error', async () => {
	const refused = answering(200, JSON.stringify({ text: 'no worker w9 of yours', isError: true }));
	expect(await callWorkerTool(refused, link, 'k1', 'stop_worker', { id: 'w9' })).toEqual({
		deny: 'no worker w9 of yours'
	});
	expect(await callWorkerTool(answering(403, ''), link, 'k1', 'list_workers', {})).toEqual({
		deny: 'Workbench refused the call (HTTP 403).'
	});
	const down = (async () => {
		throw new Error('timed out');
	}) as unknown as Fetch;
	expect(await callWorkerTool(down, link, 'k1', 'list_workers', {})).toEqual({
		deny: "Workbench couldn't be reached: timed out"
	});
});
