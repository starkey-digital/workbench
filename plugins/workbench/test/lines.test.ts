import { expect, test } from 'bun:test';
import {
	askAnswer,
	asksInTerminalOnly,
	commandRowOutput,
	deniedLine,
	feedbackDraftLine,
	jobIn,
	leadsJob,
	promptCacheLine,
	queuedPrompt,
	withoutAttachments
} from '../hooks/lines';

test("where no classic hook reaches the mod, a person's ask shows as the terminal's", () => {
	for (const mode of ['default', 'acceptEdits', 'plan', 'bypassPermissions', undefined])
		expect(asksInTerminalOnly({ classicReached: false, approver: 'person', mode })).toBe(true);
});

test('PermissionRequest asks in chat where classic hooks reach the mod', () => {
	expect(asksInTerminalOnly({ classicReached: true, approver: 'person', mode: 'default' })).toBe(
		false
	);
});

test("auto mode's classifier, dontAsk, a host's callback or nobody answer it instead", () => {
	for (const mode of ['auto', 'dontAsk'])
		expect(asksInTerminalOnly({ classicReached: false, approver: 'person', mode })).toBe(false);
	for (const approver of ['host', undefined])
		expect(asksInTerminalOnly({ classicReached: false, approver, mode: 'default' })).toBe(false);
});

test('a queued feedback draft is pointed at the terminal, which alone reviews it', () => {
	expect(
		feedbackDraftLine({ title: ' Hooks skipped ' }, { success: true, message: 'queued' }, 'u1')
	).toEqual({
		type: 'system',
		subtype: 'local_command_output',
		content:
			'Claude drafted feedback about Claude Code: "Hooks skipped". Review and send it in the terminal with /feedback.',
		workbench_in_terminal: true,
		uuid: 'u1'
	});
	expect(feedbackDraftLine({}, { success: true }, 'u2')?.content).toBe(
		'Claude drafted feedback about Claude Code. Review and send it in the terminal with /feedback.'
	);
});

test('no draft written (feedback off, a failed write) says nothing', () => {
	expect(
		feedbackDraftLine({ title: 't' }, { success: false, message: 'off' }, 'u')
	).toBeUndefined();
	expect(feedbackDraftLine({ title: 't' }, undefined, 'u')).toBeUndefined();
});

test("a reply that isn't the server's answer throws, for the caller to fall back", () => {
	for (const text of ['<html>502</html>', '', 'null', '7', '[]']) {
		expect(() => askAnswer(text)).toThrow();
	}
});

test("a command's output row gives what it printed", () => {
	expect(
		commandRowOutput('<local-command-stdout>Goal set: tests pass</local-command-stdout>')
	).toBe('Goal set: tests pass');
	expect(commandRowOutput('<local-command-stderr>\nNo goal set\n</local-command-stderr>')).toBe(
		'No goal set'
	);
});

test('its name row, an empty output and mismatched tags give nothing', () => {
	expect(commandRowOutput('<command-name>/goal</command-name>')).toBeUndefined();
	expect(commandRowOutput('<local-command-stdout></local-command-stdout>')).toBeUndefined();
	expect(commandRowOutput('<local-command-stdout>x</local-command-stderr>')).toBeUndefined();
});

test('a prompt folded into a running turn reads as sent, in either frame', () => {
	expect(
		queuedPrompt(
			'<system-reminder>\nThe user sent a new message while you were working:\nalso the logs\n\nThis is how Claude Code surfaces messages the user sends mid-turn. Address the message above as you continue this turn.\n</system-reminder>'
		)
	).toBe('also the logs');
	expect(
		queuedPrompt(
			'The user sent a new message while you were working:\nlook\n\nAttached files (read each with the Read tool):\n- /tmp/a.png\n\nIMPORTANT: After completing your current task, you MUST address it.'
		)
	).toBe('look\n\nAttached files (read each with the Read tool):\n- /tmp/a.png');
	expect(queuedPrompt('<system-reminder>\nSomething else\n</system-reminder>')).toBeUndefined();
	// An older plugin's end marker means nothing inside the CLI's reminder.
	expect(
		queuedPrompt(
			'<system-reminder>\nThe user sent a new message while you were working:\nFix this.\n\nIMPORTANT: keep the API stable\n\nThis is how Claude Code surfaces messages the user sends mid-turn.\n</system-reminder>'
		)
	).toBe('Fix this.\n\nIMPORTANT: keep the API stable');
	expect(
		withoutAttachments('look\n\nAttached files (read each with the Read tool):\n- /tmp/a.png')
	).toBe('look');
});

test("a teammate's turn is for the newest thing the lead asked", () => {
	const from = (who: string, summary: string, body = 'Do it.') =>
		`<teammate-message teammate_id="${who}"${summary && ` summary="${summary}"`}>\n${body}\n</teammate-message>`;
	expect(leadsJob(from('team-lead', 'New job: sand the floor'))).toBe('New job: sand the floor');
	expect(
		leadsJob(
			[
				from('team-lead', 'Yours is live'),
				from('team-lead', 'Fix the crystal&apos;s &lt;b&gt; &amp;amp; &quot;ring&quot;'),
				from('land', 'Two lines for you')
			].join('\n\n')
		)
	).toBe('Fix the crystal\'s <b> &amp; "ring"');
	expect(
		leadsJob('<teammate-message teammate_id="team-lead" color="blue" summary="Varnish">\nGo')
	).toBe('Varnish');
});

test('a message sent without a summary is labelled by its first line', () => {
	expect(leadsJob('<teammate-message teammate_id="team-lead">\n\nSand it.\nThen sweep.')).toBe(
		'Sand it.'
	);
	expect(jobIn('\n Sand it. \nThen sweep.')).toBe('Sand it.');
	expect(jobIn('x'.repeat(100))).toBe('x'.repeat(79) + '…');
	expect(jobIn('<Button> loses focus')).toBe('<Button> loses focus');
	expect(jobIn('<task-notification>\n<task-id>b1</task-id>')).toBeUndefined();
	expect(jobIn('<agent-message from="a1">\nDone')).toBeUndefined();
	expect(jobIn('  ')).toBeUndefined();
});

test('a turn the lead gave no new job keeps the old one', () => {
	expect(leadsJob('<teammate-message teammate_id="land" summary="Hi">\nHi')).toBeUndefined();
	const empty = '<teammate-message teammate_id="team-lead">\n\n</teammate-message>';
	expect(leadsJob(empty)).toBeUndefined();
	const plan = '{"type":"plan_approval_response","approve":true}';
	expect(leadsJob(`<teammate-message teammate_id="team-lead">\n${plan}`)).toBeUndefined();
	expect(leadsJob('Reply with just: painted')).toBeUndefined();
});

test('the prompt cache is told with its lifetime in seconds, and no expiry once cold', () => {
	expect(promptCacheLine({ isWarm: true, expiresAt: 1_000, ttl: '1h' })).toEqual({
		type: 'workbench_prompt_cache',
		ttl: 3600,
		expiresAt: 1_000
	});
	expect(promptCacheLine({ isWarm: false, ttl: '5m' })).toEqual({
		type: 'workbench_prompt_cache',
		ttl: 300,
		expiresAt: null
	});
	expect(promptCacheLine({ isWarm: true, expiresAt: 1_000, ttl: '30m' as '5m' })).toBeUndefined();
	expect(promptCacheLine(undefined)).toBeUndefined();
});

test('a classifier denial is one card per call', () => {
	expect(deniedLine('Bash', 'toolu_1', 'Deletes files outside the project')).toEqual({
		type: 'system',
		subtype: 'permission_denied',
		tool_name: 'Bash',
		tool_use_id: 'toolu_1',
		decision_reason_type: 'classifier',
		decision_reason: 'Deletes files outside the project',
		uuid: 'wbmod-denied-toolu_1'
	});
});
