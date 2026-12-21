import { isRunCommandTool, shortPath } from '@workbench/chat-ui';
import { baseName, type AgentSummary, type RunningTasks } from '@workbench/types';
import type { PaneEntry } from './panes.ts';

type Waiting = NonNullable<AgentSummary['waiting']>;

/** "2 agents · 1 task"; null when nothing runs (or an older host sent no counts). */
export function runningTasksLabel(counts: RunningTasks | undefined): string | null {
	if (!counts) return null;
	const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
	const parts = [
		counts.agents ? plural(counts.agents, 'agent') : '',
		counts.tasks ? plural(counts.tasks, 'task') : ''
	].filter(Boolean);
	return parts.length ? parts.join(' · ') : null;
}

/** Every pane's running counts added up. */
export function totalRunningTasks(all: (RunningTasks | undefined)[]): RunningTasks {
	return all.reduce<RunningTasks>(
		(sum, c) => ({ agents: sum.agents + (c?.agents ?? 0), tasks: sum.tasks + (c?.tasks ?? 0) }),
		{ agents: 0, tasks: 0 }
	);
}

/** "now", "4m", "2h", "3d": how long since `then` (both unix ms). */
export function age(then: number, now: number): string {
	const mins = Math.floor((now - then) / 60_000);
	if (mins < 1) return 'now';
	if (mins < 60) return `${mins}m`;
	const hours = Math.floor(mins / 60);
	return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** What a pane is doing, in a few words. */
export function paneActivity({ pane, workspace }: PaneEntry): string {
	if (pane.status === 'needsTrust') return 'Needs folder trust';
	if (pane.status === 'starting') return 'Starting';
	if (pane.status === 'exited') return 'Exited';
	if (pane.waiting) return waitingLabel(pane.waiting);
	if (pane.kind === 'shell') return 'Terminal';
	if (pane.running)
		return (
			shortPath(pane.running.detail, workspace.worktreePath ?? workspace.projectPath) ||
			pane.running.name
		);
	return pane.busy ? 'Thinking' : 'Your turn';
}

/** "github.com/o/r": a repo web URL without its scheme. */
export function repoLabel(url: string): string {
	return url.replace(/^https?:\/\//, '');
}

/** What Claude is waiting on, in a few words. */
export function waitingLabel(item: Waiting): string {
	const label = toolLabel(item.tool);
	return item.inTerminal ? `${label} (answer in its terminal)` : label;
}

function toolLabel(tool: string): string {
	if (isRunCommandTool(tool)) return 'Has a command for you to run';
	switch (tool) {
		case 'AskUserQuestion':
			return 'Has a question';
		case 'ExitPlanMode':
			return 'Plan ready for review';
		case 'Elicitation':
			return 'Needs your input';
		case 'Bash':
			return 'Wants to run a command';
		case 'Edit':
		case 'Write':
		case 'MultiEdit':
		case 'NotebookEdit':
			return 'Wants to edit a file';
		default:
			return `Wants to use ${tool}`;
	}
}

/**
 * Questions, plans and MCP forms need the full view to answer; plain permissions can be
 * answered from home. One the terminal's own dialog asks can only be answered there.
 */
export function answerableFromHome(item: Waiting): boolean {
	// A command to run needs its card's Run: an Allow here would report it run.
	return (
		!item.inTerminal &&
		!isRunCommandTool(item.tool) &&
		!['AskUserQuestion', 'ExitPlanMode', 'Elicitation'].includes(item.tool)
	);
}

export { baseName };

/** A path with the home directory shown as `~`. */
export function tildePath(path: string): string {
	return path.replace(
		/^(\/Users|\/home)\/(?!Shared(?:\/|$))[^/]+(?=\/|$)|^[A-Za-z]:\\Users\\[^\\]+(?=\\|$)/,
		'~'
	);
}

export { pathKey } from '@workbench/control-plane-ui';
