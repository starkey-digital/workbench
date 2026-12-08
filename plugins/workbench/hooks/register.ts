import type { Register } from 'claude-code';
import { forward } from './bridge';
import {
	noteBackgroundTasks,
	noteClassicHook,
	noteTitle,
	promptTitle,
	register as registerChat
} from './chat';
import { register as registerMods } from './mods';

export const register: Register = (on, options) => {
	registerChat(on, options);
	registerMods(on, options);
	// The classic PostToolUse: a call that ran without error. The bridge only
	// needs the tool and a Bash command; a Write's input and any tool's result
	// can be whole files.
	on('tool.call', { tool: ['Bash', 'Write', 'Edit', 'NotebookEdit'] }, async ($, e, next) => {
		const result = await next(e);
		if (result.deny === undefined && !result.isError)
			await forward($, {
				hook_event_name: 'PostToolUse',
				tool_name: e.tool,
				tool_input: { command: (e as { command?: unknown }).command }
			});
		return result;
	});

	// Where classic hooks do reach the mod, they carry the session's title, its
	// background tasks and its live permission mode.
	on('classic.SessionStart', ($, e, next) => {
		noteClassicHook(e.permission_mode, (k, v) => $.store.set(k, v));
		noteTitle(e.session_title);
		return next(e);
	});
	// Both carry the session's title: a generated one reaches chat at the next prompt.
	on('classic.UserPromptSubmit', async ($, e, next) => {
		noteClassicHook(e.permission_mode, (k, v) => $.store.set(k, v));
		const generated = promptTitle(e.session_title);
		const result = await next(e);
		return generated ? { ...result, sessionTitle: generated } : result;
	});
	on('classic.Stop', ($, e, next) => {
		noteClassicHook(e.permission_mode, (k, v) => $.store.set(k, v));
		noteBackgroundTasks(e.background_tasks);
		return next(e);
	});
	// Approvals and MCP forms reach both devices through the mod link (the
	// desktop isn't sent Notification).
	on('classic.Notification', ($, e, next) => {
		noteClassicHook(e.permission_mode, (k, v) => $.store.set(k, v));
		return next(e);
	});
};
