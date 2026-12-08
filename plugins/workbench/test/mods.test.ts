import { expect, test } from 'bun:test';
import { drawsSomething, toastLine, TOAST_ROW } from '../hooks/mods';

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
