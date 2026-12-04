// xterm.js 6 has no working touch scrolling: its Gesture handler ships in the
// bundle but is never attached to the viewport, so a finger drag does nothing.
// Replay one-finger vertical drags as wheel events on the terminal — xterm's own
// wheel path then scrolls the scrollback, or sends arrows / mouse reports when a
// full-screen app (vim, less, a TUI) owns the screen.

// Movement below this stays a tap: cancelling the first touchmove suppresses the
// synthesized mousedown xterm focuses its textarea (and the keyboard) on.
const SLOP_PX = 10;
// xterm emits at most one arrow / mouse report per wheel event in full-screen
// apps, so big swipes are split into roughly line-sized steps.
const STEP_PX = 16;
// A drag released faster than this (px/ms) keeps going and slows down, as a native list does.
export const FLING_MIN = 0.3;
// Speed kept per 16 ms frame of a fling, and the speed it stops at.
const FRICTION = 0.95;
const FLING_STOP = 0.03;
// A finger that paused before lifting doesn't fling.
const FLING_IDLE_MS = 80;

/**
 * `canFling` says whether momentum may follow a release: only while wheel events scroll the
 * scrollback, since in a full-screen or mouse-tracking app each one is a key or a report.
 */
export function touchScroll(el: HTMLElement, canFling: () => boolean = () => true): () => void {
	let startY: number | undefined;
	let lastY = 0;
	let lastT = 0;
	let dragging = false;
	let pending = 0;
	/** px/ms, positive scrolling down the scrollback. */
	let velocity = 0;
	let target: Element = el;
	let point = { clientX: 0, clientY: 0 };
	let frame = 0;

	const stopFling = () => {
		cancelAnimationFrame(frame);
		frame = 0;
	};
	const reset = () => {
		startY = undefined;
		dragging = false;
		pending = 0;
		velocity = 0;
	};
	/** Send whole steps of `pending` as wheel events, keeping the remainder. */
	const flush = () => {
		while (Math.abs(pending) >= STEP_PX) {
			const deltaY = Math.sign(pending) * STEP_PX;
			pending -= deltaY;
			target.dispatchEvent(
				new WheelEvent('wheel', { deltaY, ...point, bubbles: true, cancelable: true })
			);
		}
	};
	const fling = (speed: number) => {
		let last: number | undefined;
		const step = (now: number) => {
			const dt = last === undefined ? 16 : Math.min(now - last, 50);
			last = now;
			pending += speed * dt;
			flush();
			speed *= FRICTION ** (dt / 16);
			frame = Math.abs(speed) > FLING_STOP ? requestAnimationFrame(step) : 0;
		};
		frame = requestAnimationFrame(step);
	};

	const onStart = (e: TouchEvent) => {
		stopFling();
		reset();
		if (e.touches.length === 1) startY = lastY = e.touches[0].clientY;
		lastT = performance.now();
	};
	const onMove = (e: TouchEvent) => {
		if (startY === undefined || e.touches.length !== 1) return reset();
		const { clientX, clientY } = e.touches[0];
		if (!dragging) {
			if (Math.abs(startY - clientY) < SLOP_PX) return;
			dragging = true;
			lastY = clientY;
		}
		e.preventDefault();
		const now = performance.now();
		const dt = now - lastT;
		if (dt > 0) velocity = 0.8 * ((lastY - clientY) / dt) + 0.2 * velocity;
		lastT = now;
		pending += lastY - clientY;
		lastY = clientY;

		// A drag starting on the host's padding targets the host, which is above
		// xterm's wheel listener — aim at the screen instead.
		target =
			e.target instanceof Element && e.target.closest('.xterm')
				? e.target
				: (el.querySelector('.xterm-screen') ?? el);
		point = { clientX, clientY };
		flush();
	};
	const onEnd = () => {
		const speed = velocity;
		const flings =
			dragging &&
			Math.abs(speed) >= FLING_MIN &&
			performance.now() - lastT < FLING_IDLE_MS &&
			canFling();
		reset();
		if (flings) fling(speed);
	};

	el.addEventListener('touchstart', onStart, { passive: true });
	el.addEventListener('touchmove', onMove, { passive: false });
	el.addEventListener('touchend', onEnd);
	el.addEventListener('touchcancel', reset);
	return () => {
		stopFling();
		el.removeEventListener('touchstart', onStart);
		el.removeEventListener('touchmove', onMove);
		el.removeEventListener('touchend', onEnd);
		el.removeEventListener('touchcancel', reset);
	};
}
