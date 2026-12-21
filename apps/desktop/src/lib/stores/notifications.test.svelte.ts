import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
	invokeSpy,
	mockInvoke,
	clearInvokeMocks,
	emitMockEvent,
	clearListeners
} from '../../test/tauri-mocks';

const sendNotification = vi.fn();
const isPermissionGranted = vi.fn(async () => true);
const requestPermission = vi.fn(async () => 'granted');
const onAction = vi.fn(async () => () => {});

vi.mock('@tauri-apps/plugin-notification', () => ({
	isPermissionGranted: (...a: unknown[]) => isPermissionGranted(...(a as [])),
	requestPermission: (...a: unknown[]) => requestPermission(...(a as [])),
	sendNotification: (...a: unknown[]) => sendNotification(...(a as [])),
	onAction: (...a: unknown[]) => onAction(...(a as []))
}));

const isFocused = vi.fn(async () => false);
const setFocus = vi.fn();
const requestUserAttention = vi.fn(async () => {});
vi.mock('@tauri-apps/api/window', () => ({
	UserAttentionType: { Critical: 1, Informational: 2 },
	getCurrentWindow: () => ({
		isFocused: () => isFocused(),
		unminimize: vi.fn(),
		show: vi.fn(),
		setFocus: () => setFocus(),
		requestUserAttention: (...a: unknown[]) => requestUserAttention(...(a as []))
	})
}));

const toast = vi.hoisted(() => ({ warning: vi.fn(), info: vi.fn(), dismiss: vi.fn() }));
vi.mock('svelte-sonner', () => ({ toast }));

import { NotificationStore } from './notifications.svelte';
import type { AttentionTarget, ClaudeSessionStore } from './claudeSessions.svelte';
import type { WorkspaceStore } from './workspaces.svelte';
import type { AgentAttention } from '$types/workbench';

const PANE = 'pane-1';

function mockWorkspaces() {
	return {
		workspaces: [
			{
				id: 'ws-1',
				projectPath: '/test',
				projectName: 'Workbench',
				terminalTabs: [{ id: 'tab-1', label: 'Claude 1', panes: [{ id: PANE, type: 'claude' }] }],
				activeTerminalTabId: 'tab-1'
			}
		],
		activeWorkspace: null,
		focusPane: vi.fn()
	} as unknown as WorkspaceStore;
}

type Fire = (target: AttentionTarget, kind?: AgentAttention['kind']) => void;

/** Captures the store's attention callback so tests can drive it directly. */
function mockSessions() {
	const holder: { fire?: Fire } = {};
	const sessions = {
		onAttention: (cb: (target: AttentionTarget, kind: AgentAttention['kind']) => void) => {
			holder.fire = (target, kind = 'waiting') => cb(target, kind);
		}
	} as unknown as ClaudeSessionStore;
	return { sessions, holder };
}

/** Route delivery through the native UNUserNotificationCenter bridge. */
function useNativePath(delivered = true) {
	mockInvoke('is_native_notification_available', () => true);
	mockInvoke('send_native_notification', () => delivered);
}

/** Let the store's async probe and notify chain settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('NotificationStore', () => {
	beforeEach(() => {
		sendNotification.mockClear();
		isPermissionGranted.mockReset().mockResolvedValue(true);
		requestPermission.mockReset().mockResolvedValue('granted');
		onAction.mockClear();
		isFocused.mockReset().mockResolvedValue(false);
		setFocus.mockClear();
		requestUserAttention.mockClear();
		toast.warning.mockClear();
		toast.info.mockClear();
		toast.dismiss.mockClear();
	});

	afterEach(() => {
		clearInvokeMocks();
		clearListeners();
		localStorage.clear();
	});

	describe('native path (macOS)', () => {
		it('delivers through the native bridge, keyed by pane id', async () => {
			useNativePath();
			const { sessions, holder } = mockSessions();
			new NotificationStore(mockWorkspaces(), sessions);
			await settle();

			holder.fire?.({ paneId: PANE, sessionId: 'sess-pane' });
			await settle();

			// The pane id doubles as the replace key, so a repeat notification for the
			// same pane replaces its banner instead of stacking.
			expect(invokeSpy).toHaveBeenCalledWith('send_native_notification', {
				identifier: PANE,
				title: 'Workbench — Claude 1',
				body: 'Approval or answer needed'
			});
			// The plugin's macOS path posts to an API macOS no longer delivers on.
			expect(sendNotification).not.toHaveBeenCalled();
		});

		it('names a session no pane shows (started on the phone) by its project', async () => {
			useNativePath();
			const { sessions, holder } = mockSessions();
			new NotificationStore(mockWorkspaces(), sessions);
			await settle();

			holder.fire?.({ id: 'sess-1', projectPath: '/repos/app', label: 'Fix the build' });
			await settle();

			expect(invokeSpy).toHaveBeenCalledWith('send_native_notification', {
				identifier: 'sess-1',
				title: 'app — Fix the build',
				body: 'Approval or answer needed'
			});
		});

		it('says a turn ended, and takes the notification down once resolved', async () => {
			useNativePath();
			mockInvoke('remove_native_notification', () => undefined);
			const { sessions, holder } = mockSessions();
			new NotificationStore(mockWorkspaces(), sessions);
			await settle();

			holder.fire?.({ paneId: PANE, sessionId: 'sess-pane' }, 'turnEnded');
			holder.fire?.({ id: 'sess-1', projectPath: '/repos/app', label: 'Phone' }, 'resolved');
			// The phone's session is open here by now: withdraw what either id posted.
			holder.fire?.({ paneId: PANE, sessionId: 'sess-1' }, 'resolved');
			await settle();

			expect(invokeSpy).toHaveBeenCalledWith(
				'send_native_notification',
				expect.objectContaining({ identifier: PANE, body: 'Turn complete' })
			);
			expect(invokeSpy).toHaveBeenCalledWith('remove_native_notification', {
				identifier: 'sess-1'
			});
			expect(invokeSpy).toHaveBeenCalledWith('remove_native_notification', { identifier: PANE });
		});

		it('takes a notification down even when it is answered while still being posted', async () => {
			useNativePath();
			mockInvoke('remove_native_notification', () => undefined);
			let focused: (v: boolean) => void = () => {};
			isFocused.mockImplementationOnce(() => new Promise((r) => (focused = r)));
			const { sessions, holder } = mockSessions();
			new NotificationStore(mockWorkspaces(), sessions);
			await settle();

			holder.fire?.({ paneId: PANE, sessionId: 'sess-pane' });
			holder.fire?.({ paneId: PANE, sessionId: 'sess-pane' }, 'resolved');
			await settle();
			focused(false);
			await settle();

			const calls = invokeSpy.mock.calls.map(([cmd]) => cmd);
			expect(calls.indexOf('send_native_notification')).toBeGreaterThan(-1);
			expect(calls.indexOf('remove_native_notification')).toBeGreaterThan(
				calls.indexOf('send_native_notification')
			);
		});

		it('focuses the pane when its notification is clicked', async () => {
			useNativePath();
			const workspaces = mockWorkspaces();
			const { sessions } = mockSessions();
			new NotificationStore(workspaces, sessions);
			await settle();

			emitMockEvent('notification:action', PANE);
			await settle();

			expect(setFocus).toHaveBeenCalled();
			expect(workspaces.focusPane).toHaveBeenCalledWith(PANE);
		});

		it('says once that macOS blocks notifications, and again only after one got through', async () => {
			let allowed: boolean | null = false;
			mockInvoke('is_native_notification_available', () => true);
			mockInvoke('send_native_notification', () => allowed);
			mockInvoke('open_notification_settings', () => undefined);
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
			const { sessions, holder } = mockSessions();
			new NotificationStore(mockWorkspaces(), sessions);
			const post = async () => {
				holder.fire?.({ paneId: PANE, sessionId: 'sess-pane' });
				await settle();
			};

			await post();
			await post();
			expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('not delivered'));
			expect(toast.warning).toHaveBeenCalledTimes(1);
			const [title, options] = toast.warning.mock.calls[0];
			expect(title).toContain('blocking');
			options.action.onClick();
			expect(invokeSpy).toHaveBeenCalledWith('open_notification_settings');

			toast.dismiss.mockClear();
			allowed = null;
			await post();
			expect(toast.dismiss).not.toHaveBeenCalledWith(options.id);

			allowed = true;
			await post();
			expect(toast.dismiss).toHaveBeenCalledWith(options.id);
			allowed = false;
			await post();
			expect(toast.warning).toHaveBeenCalledTimes(2);
			warn.mockRestore();
		});

		it('does not notify before the availability probe resolves', async () => {
			let resolveProbe: (v: boolean) => void = () => {};
			mockInvoke(
				'is_native_notification_available',
				() =>
					new Promise<boolean>((resolve) => {
						resolveProbe = resolve;
					})
			);
			mockInvoke('send_native_notification', () => true);

			const { sessions, holder } = mockSessions();
			new NotificationStore(mockWorkspaces(), sessions);

			holder.fire?.({ paneId: PANE, sessionId: 'sess-pane' });
			await settle();
			expect(invokeSpy).not.toHaveBeenCalledWith('send_native_notification', expect.anything());

			resolveProbe(true);
			await settle();

			expect(invokeSpy).toHaveBeenCalledWith('send_native_notification', expect.anything());
		});
	});

	describe('plugin path (non-macOS)', () => {
		// The native command isn't registered off macOS, so `invoke` rejects and the
		// store falls through to the plugin, which does deliver on Windows and Linux.
		beforeEach(() => {
			mockInvoke('is_native_notification_available', () => {
				throw new Error('command not found');
			});
		});

		it('uses the notification plugin when permission is granted', async () => {
			const { sessions, holder } = mockSessions();
			new NotificationStore(mockWorkspaces(), sessions);
			await settle();

			holder.fire?.({ paneId: PANE, sessionId: 'sess-pane' });
			await settle();

			expect(sendNotification).toHaveBeenCalledWith(
				expect.objectContaining({
					title: 'Workbench — Claude 1',
					body: 'Approval or answer needed'
				})
			);
		});

		it('focuses the pane when its notification is clicked', async () => {
			const workspaces = mockWorkspaces();
			const { sessions, holder } = mockSessions();
			new NotificationStore(workspaces, sessions);
			await settle();
			holder.fire?.({ paneId: PANE, sessionId: 'sess-pane' });
			await settle();

			const { id } = sendNotification.mock.calls[0][0] as { id: number };
			const onClick = (onAction.mock.calls[0] as unknown as [(e: unknown) => void])[0];
			onClick({ actionId: 'tap', inputValue: null, notification: { id } });
			await settle();

			expect(workspaces.focusPane).toHaveBeenCalledWith(PANE);
		});

		it('has nothing to take down when resolved (only the native path removes)', async () => {
			const { sessions, holder } = mockSessions();
			new NotificationStore(mockWorkspaces(), sessions);
			await settle();

			holder.fire?.({ paneId: PANE, sessionId: 'sess-pane' }, 'resolved');
			await settle();

			expect(sendNotification).not.toHaveBeenCalled();
			expect(invokeSpy).not.toHaveBeenCalledWith('remove_native_notification', expect.anything());
		});

		it('respects an explicit permission denial', async () => {
			isPermissionGranted.mockResolvedValue(false);
			requestPermission.mockResolvedValue('denied');

			const { sessions, holder } = mockSessions();
			new NotificationStore(mockWorkspaces(), sessions);
			await settle();

			holder.fire?.({ paneId: PANE, sessionId: 'sess-pane' });
			await settle();

			expect(sendNotification).not.toHaveBeenCalled();
		});

		it('stays quiet when the permission probe itself throws', async () => {
			isPermissionGranted.mockRejectedValue(new Error('unavailable'));
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

			const { sessions, holder } = mockSessions();
			new NotificationStore(mockWorkspaces(), sessions);
			await settle();

			holder.fire?.({ paneId: PANE, sessionId: 'sess-pane' });
			await settle();

			expect(sendNotification).not.toHaveBeenCalled();
			warn.mockRestore();
		});
	});

	describe('suppression', () => {
		beforeEach(() => useNativePath());

		it('stays silent for a pane the user is already looking at', async () => {
			isFocused.mockResolvedValue(true);
			const workspaces = mockWorkspaces();
			(workspaces as { activeWorkspace: unknown }).activeWorkspace = workspaces.workspaces[0];

			const { sessions, holder } = mockSessions();
			new NotificationStore(workspaces, sessions);
			await settle();

			holder.fire?.({ paneId: PANE, sessionId: 'sess-pane' });
			await settle();

			expect(invokeSpy).not.toHaveBeenCalledWith('send_native_notification', expect.anything());
		});

		it('shows a background pane in an in-app toast while the window is focused', async () => {
			isFocused.mockResolvedValue(true);
			const workspaces = mockWorkspaces();
			// Active tab holds a different pane, so PANE is not what the user is watching.
			(workspaces as { activeWorkspace: unknown }).activeWorkspace = {
				...workspaces.workspaces[0],
				terminalTabs: [{ id: 'tab-2', label: 'Other', panes: [{ id: 'pane-2', type: 'claude' }] }],
				activeTerminalTabId: 'tab-2'
			};

			const { sessions, holder } = mockSessions();
			new NotificationStore(workspaces, sessions);
			await settle();

			holder.fire?.({ paneId: PANE, sessionId: 'sess-pane' });
			await settle();

			expect(invokeSpy).not.toHaveBeenCalledWith('send_native_notification', expect.anything());
			expect(requestUserAttention).not.toHaveBeenCalled();
			expect(toast.warning).toHaveBeenCalledWith(
				'Workbench — Claude 1',
				expect.objectContaining({ id: 'attention:sess-pane', duration: Infinity })
			);

			// Its Show button goes to the pane.
			const [, options] = toast.warning.mock.calls[0] as unknown as [
				string,
				{ action: { onClick: () => void } }
			];
			options.action.onClick();
			await settle();
			expect(workspaces.focusPane).toHaveBeenCalledWith(PANE);

			holder.fire?.({ paneId: PANE, sessionId: 'sess-pane' }, 'resolved');
			await settle();
			expect(toast.dismiss).toHaveBeenCalledWith('attention:sess-pane');
			expect(requestUserAttention).toHaveBeenCalledWith(null);
		});

		it('still posts a finished turn natively for a background pane', async () => {
			isFocused.mockResolvedValue(true);
			const workspaces = mockWorkspaces();
			(workspaces as { activeWorkspace: unknown }).activeWorkspace = {
				...workspaces.workspaces[0],
				terminalTabs: [{ id: 'tab-2', label: 'Other', panes: [{ id: 'pane-2', type: 'claude' }] }],
				activeTerminalTabId: 'tab-2'
			};

			const { sessions, holder } = mockSessions();
			new NotificationStore(workspaces, sessions);
			await settle();

			holder.fire?.({ paneId: PANE, sessionId: 'sess-pane' }, 'turnEnded');
			await settle();

			expect(invokeSpy).toHaveBeenCalledWith('send_native_notification', expect.anything());
			expect(toast.warning).not.toHaveBeenCalled();
		});

		it('gives a session no pane shows a toast without a Show button', async () => {
			isFocused.mockResolvedValue(true);
			const { sessions, holder } = mockSessions();
			new NotificationStore(mockWorkspaces(), sessions);
			await settle();

			holder.fire?.({ id: 'sess-phone', projectPath: '/test/app', label: 'Phone chat' });
			await settle();

			expect(toast.warning).toHaveBeenCalledWith(
				'app — Phone chat',
				expect.objectContaining({ id: 'attention:sess-phone', action: undefined })
			);
		});

		it('asks for the dock when a question arrives in the background', async () => {
			const { sessions, holder } = mockSessions();
			new NotificationStore(mockWorkspaces(), sessions);
			await settle();

			holder.fire?.({ paneId: PANE, sessionId: 'sess-pane' }, 'turnEnded');
			await settle();
			expect(requestUserAttention).not.toHaveBeenCalled();

			holder.fire?.({ paneId: PANE, sessionId: 'sess-pane' });
			await settle();
			expect(requestUserAttention).toHaveBeenCalledTimes(1);
			expect(toast.warning).not.toHaveBeenCalled();
		});
	});
});
