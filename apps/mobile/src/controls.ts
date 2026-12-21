/** Class strings shared by the phone's sheets and screens: 44px or taller, and 16px in inputs so
 *  focusing one never zooms the page. */
const button =
	'flex h-12 min-w-0 items-center justify-center gap-2 rounded-xl px-4 text-[15px] font-semibold disabled:opacity-50';

export const primaryButton = `${button} bg-wb-accent text-wb-accent-ink active:brightness-90`;
export const secondaryButton = `${button} border border-wb-hair bg-wb-panel2 text-wb-ink active:bg-wb-hair-soft`;
export const dangerButton = `${button} bg-wb-err/10 text-wb-err active:bg-wb-err/20`;
export const iconButton =
	'grid size-11 shrink-0 place-items-center rounded-xl text-wb-ink-mute active:bg-wb-panel2 disabled:opacity-40';

export const field =
	'h-12 w-full min-w-0 rounded-xl border border-wb-hair bg-wb-panel2 px-3.5 text-[16px] font-normal text-wb-ink placeholder:text-wb-ink-soft focus:border-wb-ink-soft focus:outline-none disabled:opacity-60';
export const fieldLabel = 'flex flex-col gap-2 text-[14px] font-medium text-wb-ink-mute';
