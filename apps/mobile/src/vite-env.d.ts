/// <reference types="svelte" />
/// <reference types="vite/client" />

declare const __APP_VERSION__: string;

interface Window {
	/** Added by the Android app's MainActivity; absent elsewhere. */
	WorkbenchSystemBars?: { setDark(dark: boolean): void };
}
