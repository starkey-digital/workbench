import { expect, test } from 'bun:test';
import { drawsSomething, send, toastLine, TOAST_ROW } from '../hooks/mods';

test('a toast goes to the chat in the shape the session file stores it', () => {
	expect(toastLine('u1', 'second-look', 'Review passed')).toEqual({
		type: 'system',
		subtype: 'informational',
		uuid: 'u1',
		content: 'second-look: Review passed',
		pluginRow: {
			plugin: 'workbench',
			name: TOAST_ROW,
			data: { plugin: 'second-look', text: 'Review passed' }
		}
	});
});

test('a band that draws nothing is no band', () => {
	expect(drawsSomething(null)).toBe(false);
	expect(drawsSomething({ type: 'Box', children: [] })).toBe(false);
	expect(drawsSomething({ type: 'Box', children: [null, ''] })).toBe(false);
	expect(drawsSomething({ type: 'Box', children: [{ type: 'Text', children: ['ok'] }] })).toBe(
		true
	);
	expect(drawsSomething({ type: 'Text', props: { bold: true } })).toBe(true);
});

test('a status or view goes once per change, at most every 500ms, its latest last', () => {
	const line = (text: string) => ({ type: 'workbench_mod_status', plugin: 'p', text });
	expect(send('status\np', line('a'), false, 10_000)).toBe(true);
	expect(send('status\np', line('a'), false, 10_100)).toBe(true); // unchanged: nothing to send
	expect(send('status\np', line('b'), false, 10_200)).toBe(false); // too soon: waits for the flush
	expect(send('status\np', line('c'), false, 10_600)).toBe(true);
});
