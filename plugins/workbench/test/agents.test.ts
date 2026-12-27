import { beforeEach, expect, test } from 'bun:test';
import type { Register } from 'claude-code';
import { register } from '../hooks/chat';
import * as server from '../hooks/link';
import type { Line } from '../hooks/lines';

// The tasks panel's agents through the hooks, replaying the events CLI 2.1.358
// raises when a message gives an agent a new job.

type Event = Record<string, unknown>;
type Hook = ($: unknown, e: Event, next: unknown) => Promise<unknown>;

const hooks = new Map<string, Hook>();
register(
	((name: string, ...rest: unknown[]) =>
		hooks.set(name, rest.at(-1) as Hook)) as never as Parameters<Register>[0],
	{} as Parameters<Register>[1]
);

const $ = { agent: { list: async () => [] }, env: { get: async () => undefined } };

/** Raises `event`; what the engine does meanwhile happens in `inside`. */
const raise = (event: string, e: Event, result: unknown = {}, inside?: () => Promise<unknown>) =>
	hooks.get(event)!($, e, async () => {
		await inside?.();
		return result;
	});

const spawn = (e: Event, agentId: string, more: Event = {}) =>
	raise('agent.spawn', { subagentType: 'general-purpose', ...e }, { agentId, ...more });

const tasks = (): Line[] =>
	server
		.takeOutbox()
		.flatMap((b) => b.lines)
		.filter((l) => String(l.subtype).startsWith('task_'))
		// As the server reads them: an undefined field isn't sent.
		.map((l) => JSON.parse(JSON.stringify(l)));

beforeEach(() => {
	server.open({ url: 'http://127.0.0.1:1', token: 't', sessionId: 's' });
	server.takeOutbox();
});

test('a message that wakes a finished subagent runs its task again, on the new job', async () => {
	const agentId = 'a57d4351ad39e57ce';
	const description = 'Count to three';
	await raise(
		'tool.call',
		{ tool: 'Agent', tool_use_id: 'toolu_1', description },
		{ result: { status: 'async_launched', agentId } },
		() => spawn({ tool_use_id: 'toolu_1', description }, agentId)
	);
	await raise('turn.complete', { agentId, reason: 'answer' });
	expect(tasks().at(-1)).toMatchObject({ task_id: 'toolu_1', status: 'completed' });

	const wake = (id: string, summary: string) =>
		raise(
			'tool.call',
			{ tool: 'SendMessage', tool_use_id: id, to: agentId, summary, message: 'Go' },
			{ result: { success: true, resumedAgentId: agentId } },
			() => spawn({ tool_use_id: id, description, prompt: 'Go', resume: { agentId } }, agentId)
		);
	for (const [id, job] of [
		['toolu_2', 'New job: name two colours'],
		['toolu_3', 'Third job: name a fruit']
	] as const) {
		await wake(id, job);
		expect(tasks()).toMatchObject([
			{
				subtype: 'task_updated',
				task_id: agentId,
				output_id: agentId,
				patch: { status: 'running', description: job, is_backgrounded: true }
			}
		]);
		await raise('tool.call', { tool: 'Read', tool_use_id: 'toolu_r', agentId });
		await raise('turn.complete', { agentId, reason: 'answer' });
		expect(tasks()).toMatchObject([
			{ subtype: 'task_progress', task_id: agentId, last_tool_name: 'Read' },
			{ subtype: 'task_notification', task_id: agentId, status: 'completed' }
		]);
	}
});

test('a teammate woken by the lead shows its name and new job', async () => {
	const agentId = 'apainter-fe220a5b8b951016';
	const e = { tool_use_id: 'toolu_p', name: 'painter', description: 'Paint the wall' };
	await raise(
		'tool.call',
		{ tool: 'Agent', ...e },
		{ result: { status: 'teammate_spawned', agentId } },
		() => spawn({ ...e, isTeammate: true }, agentId, { teammateId: 'painter-2@session-1' })
	);
	expect(tasks().at(-1)).toMatchObject({ output_id: agentId, name: 'painter-2' });
	await raise('turn.complete', { agentId, reason: 'answer' });
	tasks();

	const turn = (text: string) => raise('turn.start', { agentId, turnId: 't', text });
	await turn(
		'<teammate-message teammate_id="team-lead" summary="New job: sand the floor">\nGo\n</teammate-message>'
	);
	await turn('<teammate-message teammate_id="land" summary="Two lines">\nHi\n</teammate-message>');
	expect(tasks().map((l) => l.patch)).toEqual([
		{ status: 'running', description: 'New job: sand the floor' },
		{ status: 'running' }
	]);

	// Brought back from disk by another teammate's message: no new job either.
	const resume = { agentId };
	await spawn({ ...e, prompt: 'Hi', isTeammate: true, parentAgentId: 'aland', resume }, agentId);
	expect(tasks()[0]?.patch).toEqual({ status: 'running', is_backgrounded: false });
});

test('a message without a summary names the job by its first line', async () => {
	const wake = { tool_use_id: 'x', prompt: 'Varnish the door\nTwice.', resume: { agentId: 'a9' } };
	await spawn(wake, 'a9');
	expect(tasks()[0]).toMatchObject({ patch: { description: 'Varnish the door' } });
	await raise('turn.complete', { agentId: 'a9', reason: 'answer' });
	tasks();

	// Another agent wakes it: it has a task of its own.
	await spawn({ ...wake, prompt: 'Oil the hinge', parentAgentId: 'a1' }, 'a9');
	expect(tasks()).toMatchObject([
		{
			task_id: 'a9',
			patch: { status: 'running', description: 'Oil the hinge', is_backgrounded: false }
		}
	]);
});

test('an agent with no task yet, woken with no job named, shows its own description', async () => {
	const e = { tool_use_id: 'x', description: 'Read a file', prompt: '{"file":"a.ts"}' };
	await spawn({ ...e, resume: { agentId: 'a8' } }, 'a8');
	expect(tasks()[0]).toMatchObject({ patch: { description: 'Read a file' } });
});

test("an agent a subagent started and wakes stays part of that subagent's task", async () => {
	const resume = { agentId: 'a2' };
	await spawn({ tool_use_id: 'x', prompt: 'Go', parentAgentId: 'a1', resume }, 'a2');
	expect(tasks()).toEqual([]);
});
