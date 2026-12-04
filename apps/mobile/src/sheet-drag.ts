import type { Attachment } from 'svelte/attachments';

/** A drag past this many pixels closes the sheet. */
export const CLOSE_PX = 80;
/** So does a flick faster than this, in px/ms, however short. */
export const CLOSE_VELOCITY = 0.5;
/** A finger still for this long before lifting has no flick left. */
const IDLE_MS = 80;

export const shouldClose = (dy: number, velocity: number): boolean =>
	dy > CLOSE_PX || velocity > CLOSE_VELOCITY;

/**
 * Drag a bottom sheet down by its handle: it follows the finger, closes when pulled far or
 * flicked, and springs back otherwise. The closing slide starts from where the finger left it.
 */
export function sheetDrag(onClose: () => void): Attachment<HTMLElement> {
	return (handle) => {
		const panel = handle.closest<HTMLElement>('[role="dialog"]');
		if (!panel) return;
		let startY: number | null = null;
		let lastY = 0;
		let lastT = 0;
		let velocity = 0;

		const down = (e: PointerEvent) => {
			startY = lastY = e.clientY;
			lastT = e.timeStamp;
			velocity = 0;
			handle.setPointerCapture(e.pointerId);
			panel.style.transition = 'none';
		};
		const move = (e: PointerEvent) => {
			if (startY === null) return;
			const dt = e.timeStamp - lastT;
			if (dt > 0) velocity = (e.clientY - lastY) / dt;
			lastY = e.clientY;
			lastT = e.timeStamp;
			const dy = Math.max(0, e.clientY - startY);
			panel.style.transform = dy ? `translateY(${dy}px)` : '';
		};
		const up = (e: PointerEvent) => {
			if (startY === null) return;
			const dy = Math.max(0, e.clientY - startY);
			startY = null;
			if (e.timeStamp - lastT > IDLE_MS) velocity = 0;
			if (e.type === 'pointerup' && shouldClose(dy, velocity)) return onClose();
			panel.style.transition = 'transform 200ms var(--wb-ease-drawer)';
			panel.style.transform = '';
		};

		handle.addEventListener('pointerdown', down);
		handle.addEventListener('pointermove', move);
		handle.addEventListener('pointerup', up);
		handle.addEventListener('pointercancel', up);
		return () => {
			handle.removeEventListener('pointerdown', down);
			handle.removeEventListener('pointermove', move);
			handle.removeEventListener('pointerup', up);
			handle.removeEventListener('pointercancel', up);
		};
	};
}
