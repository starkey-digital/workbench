import { expect, test } from 'bun:test';
import type { Fetch } from '../hooks/link';
import { callWorkerTool, toolArguments, workerTools } from '../hooks/workers';

const link = { url: 'http://127.0.0.1:1', token: 'tok' };

function answering(status: number, text: string, seen: unknown[] = []): Fetch {
	return (async (url: string, init?: unknown) => {
		seen.push({ url, init });
		return { status, ok: status < 300, headers: {}, text };
	}) as unknown as Fetch;
}

test('the tools are what the server lists, malformed entries left out', async () => {
	const seen: unknown[] = [];
	const tools = await workerTools(
		answering(
			200,
			JSON.stringify([
				{ name: 'list_workers', description: 'List.', inputSchema: { type: 'object' } },
				{ name: 'broken' }
			]),
			seen
		),
		link
	);
	expect(tools.map((t) => t.name)).toEqual(['list_workers']);
	expect(seen[0]).toMatchObject({
		url: 'http://127.0.0.1:1/mod/tools',
		init: { headers: { 'x-workbench-mod-token': 'tok' } }
	});
});

test('a server without the tools, or one that is down, offers none', async () => {
	expect(await workerTools(answering(404, ''), link)).toEqual([]);
	expect(await workerTools(answering(200, 'not json'), link)).toEqual([]);
	const down = (async () => {
		throw new Error('refused');
	}) as unknown as Fetch;
	expect(await workerTools(down, link)).toEqual([]);
});

test("a call forwards the tool's own arguments and returns the answer", async () => {
	const seen: { init: { body: string } }[] = [];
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
		'read_worker',
		args
	);
	expect(answer).toEqual({ result: '{"items":[]}' });
	expect(JSON.parse(seen[0].init.body)).toEqual({
		name: 'read_worker',
		arguments: { id: 'w1', last: 3 }
	});
});

test('a refusal or failure reaches the model as an error', async () => {
	const refused = answering(200, JSON.stringify({ text: 'no worker w9 of yours', isError: true }));
	expect(await callWorkerTool(refused, link, 'stop_worker', { id: 'w9' })).toEqual({
		deny: 'no worker w9 of yours'
	});
	expect(await callWorkerTool(answering(403, ''), link, 'list_workers', {})).toEqual({
		deny: 'Workbench refused the call (HTTP 403).'
	});
	const down = (async () => {
		throw new Error('timed out');
	}) as unknown as Fetch;
	expect(await callWorkerTool(down, link, 'list_workers', {})).toEqual({
		deny: "Workbench couldn't be reached: timed out"
	});
});
