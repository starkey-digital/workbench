import { describe, expect, it } from 'vitest';
import { CLOSE_PX, CLOSE_VELOCITY, shouldClose } from './sheet-drag.ts';

describe('shouldClose', () => {
	it('closes when pulled far enough or flicked down', () => {
		expect(shouldClose(CLOSE_PX + 1, 0)).toBe(true);
		expect(shouldClose(10, CLOSE_VELOCITY + 0.1)).toBe(true);
	});

	it('springs back from a short, slow or upward drag', () => {
		expect(shouldClose(CLOSE_PX, 0.1)).toBe(false);
		expect(shouldClose(30, -2)).toBe(false);
	});
});
