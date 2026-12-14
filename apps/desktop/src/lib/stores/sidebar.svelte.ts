import { load } from '@tauri-apps/plugin-store';

export type SidebarTab = 'git' | 'files' | 'github' | 'scripts' | 'boards';

/** The right sidebar's UI state: one panel, whichever instance it shows. */
export class SidebarStore {
	activeTab: SidebarTab = $state<SidebarTab>('github');
	open: boolean = $state(false);

	async toggle(): Promise<void> {
		this.open = !this.open;
		await this.persist();
	}

	async init(): Promise<void> {
		try {
			const store = await load('ui-state.json');
			const open = await store.get<boolean>('githubSidebarOpen');
			if (typeof open === 'boolean') {
				this.open = open;
			}
		} catch {
			// Ignore — first run, no persisted state
		}
	}

	private async persist(): Promise<void> {
		try {
			const store = await load('ui-state.json');
			await store.set('githubSidebarOpen', this.open);
			await store.save();
		} catch {
			// Non-critical
		}
	}
}
