import type {
	PermissionRequestDecision,
	PromptSubmitResult,
	Register,
	SessionPromptCache,
	TurnStepInput
} from 'claude-code';
import { forward } from './bridge';
import * as server from './link';
import { PendingAsks } from './asks';
import { notifiedJobs, startJob, stoppedJobs } from './jobs';
import { RUN_TOOL_SPEC, runInput, runResult } from './run';
import {
	callWorkerTool,
	claimWorkerTools,
	giveUpWorkerTools,
	toolArguments,
	type ServerLink
} from './workers';
import { Titles, TITLE_SYSTEM } from './titles';
import {
	askLine,
	asksInTerminalOnly,
	attachedFiles,
	commandRowOutput,
	deniedLine,
	feedbackDraftLine,
	jobIn,
	KEEPALIVE_PROMPT,
	leadsJob,
	modelOption,
	promptText,
	queuedPrompt,
	withoutAttachments,
	QUEUED_NUDGE,
	raisesEffort,
	promptCacheLine,
	rateLimitLine,
	effortFor,
	slimResult,
	slashCommand,
	withAttachments,
	type Line
} from './lines';

// Runs this interactive `claude` as a Workbench chat too: what `claude -p`
// would print as stream-json is posted to the server (`/mod/out`), and what it
// would read is long-polled (`/mod/in`), so the chat view and the terminal are
// one process. Workbench sets both variables on terminal shells it starts;
// outside Workbench the module does nothing.

const { emit } = server;

let polling = false;
let model = '';
// The model and effort last reported, so a change is sent once.
let lastSettings = '';
// The live permission mode, and the one the chat was last told.
let liveMode: string | undefined;
let reportedMode = '';
// Whether a classic hook has ever reached the mod for this login (kept in
// `$.store`, so a reload doesn't forget it). Claude Code's built-in
// `cc-plugin-sec-default` (managed machines, Team and Enterprise orgs) passes
// every classic event over a plugin the person installed, PermissionRequest
// included, and refuses that plugin's `allow` at `tool.check`: approvals can
// only be answered in the terminal, and the chat can only say so.
let classicReached = false;
const CLASSIC_REACHED_KEY = 'classic-hooks-reached';
// Minted ids carry this load's own prefix: Claude Code reloads a plugin
// mid-session (its files change, a worktree switch), and a restarted count
// alone would mint ids the session already used, replacing those chat items.
const load = Math.random().toString(36).slice(2, 8);
let messageSeq = 0;
let currentMessage = '';
const startedBlocks = new Set<number>();
let askSeq = 0;
// Effort picked in chat; applied to each main-thread model request until the
// TUI picks another, which then wins as the later pick does in the TUI.
let effort: TurnStepInput['effort'];
// The effort the engine resolved on its own when the chat's was applied first.
let effortBase: { value: TurnStepInput['effort'] } | undefined;
// The running turn was raised with `ultrathink`.
let raisedTurn = false;
// Model picked in chat, for this session only: the resolved id each
// main-thread request names, the pick as the chat shows it, the effort levels
// that model takes (absent: unknown), and the model the engine names on its
// own (`base`, from the first request after the pick). A request naming
// another (a fallback) keeps it. A pick in the TUI (`/model`, `/config`) clears it.
let modelPick: { id: string; choice: string; effortLevels?: string[]; base?: string } | undefined;
// The slash commands the chat was last sent, to send a changed list once.
let commandList = '';
// The session title the chat was last sent.
let title: string | undefined;
const titles = new Titles();
// The running turn answers the server's cache keep-alive: its reply names nothing.
let keepAliveTurn = false;
// The running main-thread turn, for an interrupt from chat.
let runningTurn: string | undefined;
// The live model's context window, from the latest measurement.
let contextWindow: number | undefined;
// The window the chat was last sent outside a `result`; a model switch
// clears the chat's, so it's sent again.
let sentWindow: number | undefined;
// Why the last turn failed (StopFailure), and the id of the `result` that
// reported it, whose notice takes the reason when StopFailure comes after.
let failure: string | undefined;
let failedResult: string | undefined;
// The parts of tool results the transcript row doesn't carry (an edit's patch,
// an Artifact's link), by call id, until the row and the result have met.
const toolResults = new Map<string, Line>();
const toolRows = new Map<string, Line>();
const callsRunning = new Set<string>();
const TOOL_RESULTS_KEPT = 50;
// Main-thread Agent calls still running (task ids = tool call ids); progress
// goes to the only one when a subagent wasn't linked.
const runningAgents = new Set<string>();
// Running subagents: agent id <-> task id, for progress and their output file.
const agentTasks = new Map<string, string>();
const taskAgents = new Map<string, string>();
// Background agents: their Agent call returned at launch, so their own
// `turn.complete` ends the task.
const asyncAgents = new Set<string>();
// Teammates (a named Agent call) idle after each turn until a message wakes
// them: each turn's end ends the task, and the next turn's start resumes it.
const teammates = new Set<string>();
// SendMessage calls still running, by id: the message's summary, which names the
// new job of an agent it wakes (`agent.spawn` with `resume`).
const sentSummaries = new Map<string, string>();
// Agents whose task this load ended itself: their notification, which comes
// after, isn't reported again (the oldest are forgotten).
const endedAgents = new Set<string>();
const ENDED_AGENTS_KEPT = 200;
// Background agents the chat's Stop asked to end. No call stops one, so each ends
// at its next model request or tool call (`endedByStop`), and then its "finished"
// notification starts no turn. One that answered first keeps its notification.
const stoppedAgents = new Set<string>();
const endedByStop = new Set<string>();
// Main-thread Skill calls still running: call id → the skill and the agents
// there were before it. A forked skill's agent has no `agent.spawn`: the first
// call of an agent new since then names it, and its Skill call is its task.
const runningSkills = new Map<string, { skill: string; before: Set<string> }>();
// Whether the latest prompt came from a chat: what it asks waits for a chat's
// answer even before one has it open (a phone in the background).
let chatTurn = false;
// Marks a turn this plugin submits for the chat as the chat's: its own
// `prompt.submit` hook doesn't see the submit it raises. A refused one isn't.
// Chat prompts submitted whose turn hasn't started yet.
let submitting = 0;
const chatSubmit = (submitted: Promise<PromptSubmitResult>) => {
	submitting++;
	return submitted
		.then((r) => {
			if (r.drop === undefined) chatTurn = true;
			return r;
		})
		.finally(() => submitting--);
};
// The chat's latest command: whether it started a turn or compaction or got its
// `result` (`answered`), and whether `$.command.run` has resolved (`settled`).
type ChatCommand = { answered: boolean; settled: boolean };
let chatCommand: ChatCommand | undefined;
const PANEL_WAIT_MS = 3000;
/** How long Send now waits for the turn to end before sending into it anyway. */
const SEND_NOW_ABORT_MS = 3000;
/** The turn Send now is ending: its end sends no `result`, so the chat stays busy into the next. */
let replacing: string | undefined;
/** A replaced turn's `result` is owed until the next turn starts. */
let owedResult = false;
/** Send now's abort and prompt, which later chat prompts wait behind. */
let sendingNow: Promise<void> | undefined;
const LIVE_AGENT = new Set(['pending', 'running', 'waiting']);
// Chat prompts sent into the running turn (`wait: false`) that haven't
// entered it, or started a turn of their own, yet.
const injected: string[] = [];
// Those prompts' own rows still to come, each kept out of the chat once:
// the chat shows the prompt from the moment it's sent.
const unshown: string[] = [];
// The turn Send now is ending, and whether a chat prompt entered it since:
// the abort leaves such a prompt read and unanswered.
let sendNowTurn: string | undefined;
let sendNowEntered = false;
const take = (list: string[], item: string) => {
	const i = list.indexOf(item);
	if (i >= 0) list.splice(i, 1);
	return i >= 0;
};
// Prompts the plugin submitted itself, kept out of the chat (each echoes once).
const echoed = new Set<string>();
// What the latest command printed, through its `text` or its transcript row,
// whichever came first: the other isn't shown again.
const printed = new Set<string>();

// A question is asked from `tool.call` and its answer is the call's result:
// since 2.1.292 a plugin's `allow` doesn't dismiss the dialog of a tool that
// requires the person. A plan is approved in the terminal (PermissionRequest).
const ASKED_IN_CALL = 'AskUserQuestion';
// `mcp__<plugin>__run_in_terminal`, once registered (`run.ts`).
let runTool: string | undefined;
// The worker tools the server offers this pane (`workers.ts`): registered name → its own.
const workerToolNames = new Map<string, string>();
const WORKER_TOOLS_MS = 5_000;
let workerLink: ServerLink | undefined;
// Their key, claimed once per terminal and kept in `$.state` for a reload.
let workerKey = '';
const WORKER_TOOLS = { plugin: 'workbench', key: 'workerTools' } as const;
const pendingAsks = new PendingAsks();
// Approvals the terminal's own dialog asks (no chat was open): tool call id →
// request id, and whether the main thread asked it (a background agent's
// outlives the turn).
const askedInTerminal = new Map<string, { requestId: string; main: boolean }>();
// MCP elicitations the terminal shows, by server and elicitation id, oldest first.
const terminalElicitations = new Map<string, string[]>();
// Model switches the person made (`/model`, `/config`, the chat's pick); an
// automatic fallback or a resume keeps the pick the chat shows.
const PICKED_MODEL = new Set(['command', 'picker', 'sdk']);

// Without `model`: the TUI names the bare id, and resending it would drop
// the `[1m]` the chat's model carries.
let cacheWarmSeen = false;
// Before its first request a new process knows of no cache, while the one its
// history wrote may still be warm: cold is told only once warm has been.
function sendPromptCache(cache: SessionPromptCache | undefined) {
	cacheWarmSeen ||= cache?.isWarm === true;
	const line = cacheWarmSeen ? promptCacheLine(cache) : undefined;
	if (line) emit(line);
}

function sendWindow(window: number | undefined) {
	if (window === undefined || window === sentWindow) return;
	sentWindow = window;
	emit({ type: 'system', subtype: 'init', contextWindow: window });
}

function reply(requestId: unknown, error?: string, response: Line = {}) {
	emit({
		type: 'control_response',
		response: error
			? { subtype: 'error', request_id: requestId, error }
			: { subtype: 'success', request_id: requestId, response }
	});
}

/**
 * A chat prompt that started no turn: the chat shows why and goes idle. Mid-turn
 * (a turn typed at the terminal) that turn's own `result` ends the wait.
 */
function promptFailed(why: string) {
	const uuid = `wbmod-failed-${load}-${++askSeq}`;
	if (!runningTurn) emit({ type: 'result', subtype: 'error', is_error: true, result: why, uuid });
	else emit({ type: 'system', subtype: 'local_command_output', content: why, uuid });
}

function linkAgent(agent: string, task: string) {
	agentTasks.set(agent, task);
	taskAgents.set(task, agent);
}

// What a command printed, and the agents it started (a forked skill's has no
// `agent.spawn`): each joins the tasks panel, and its own `turn.complete` ends it.
function commandRan(
	command: string,
	args: string,
	text: string | undefined,
	agents: readonly {
		id: string;
		parentId?: string;
		description?: string;
		type?: string;
		status: string;
	}[],
	before: Set<string>
) {
	for (const agent of agents) {
		// A finished one is a turn's that ran while the command waited, not the command's.
		if (before.has(agent.id) || agent.parentId || agentTasks.has(agent.id)) continue;
		if (!LIVE_AGENT.has(agent.status)) continue;
		linkAgent(agent.id, agent.id);
		asyncAgents.add(agent.id);
		emit(
			{
				type: 'system',
				subtype: 'task_started',
				task_id: agent.id,
				description: agent.description || `/${command}`,
				subagent_type: agent.type,
				task_type: 'local_agent',
				is_backgrounded: true,
				uuid: `wbmod-task-${agent.id}`
			},
			{
				type: 'system',
				subtype: 'task_updated',
				task_id: agent.id,
				output_id: agent.id,
				uuid: `wbmod-task-out-${agent.id}`
			}
		);
	}
	// Written to the JSONL only: the chat would see it on its next load.
	if (command === 'rename') noteTitle(args);
	if (text !== undefined) printOnce(text);
}

function printOnce(text: string) {
	const key = text.trim();
	if (printed.has(key)) return;
	printed.add(key);
	commandOutput(text);
}

function commandOutput(content: string, inTerminal = false) {
	emit({
		type: 'system',
		subtype: 'local_command_output',
		content,
		...(inTerminal && { workbench_in_terminal: true }),
		uuid: `wbmod-command-${load}-${++askSeq}`
	});
}

// The `result` a chat's command that ran no turn ends with, once.
function answerCommand(command: ChatCommand, failed = false) {
	command.answered = true;
	emit(
		failed
			? { type: 'result', subtype: 'error_during_execution', is_error: true }
			: { type: 'result', subtype: 'success', is_error: false }
	);
}

function startSkillTask(task: string, agent: string) {
	linkAgent(agent, task);
	emit(
		{
			type: 'system',
			subtype: 'task_started',
			task_id: task,
			tool_use_id: task,
			description: `/${runningSkills.get(task)?.skill ?? 'skill'}`,
			task_type: 'local_agent',
			uuid: `wbmod-task-${task}`
		},
		{
			type: 'system',
			subtype: 'task_updated',
			task_id: task,
			output_id: agent,
			uuid: `wbmod-task-out-${task}`
		}
	);
}

function unlinkTask(task: string) {
	const agent = taskAgents.get(task);
	taskAgents.delete(task);
	if (agent) {
		asyncAgents.delete(agent);
		teammates.delete(agent);
		endedAgents.add(agent);
		if (endedAgents.size > ENDED_AGENTS_KEPT)
			endedAgents.delete(endedAgents.values().next().value!);
	}
	// The task's own agent and any it spawned (see `agent.spawn`).
	for (const [a, t] of agentTasks) if (t === task) agentTasks.delete(a);
}

const elicitationKey = (e: { mcp_server_name: string; elicitation_id?: string }) =>
	`${e.mcp_server_name}\0${e.elicitation_id ?? ''}`;

/**
 * The session's live permission mode, from a classic hook's input: the
 * `/config` row holds only the settings default (`defaultMode`), not a mode
 * the session was launched in or switched to.
 */
function notePermissionMode(mode: string | undefined) {
	if (!mode) return;
	liveMode = mode;
	if (!server.current() || mode === reportedMode) return;
	reportedMode = mode;
	emit({ type: 'permission-mode', permissionMode: mode });
}

/**
 * A classic hook reached the mod: called from each `classic.*` hook, and
 * nowhere else. `remember` is `$.store.set`, spelled in the hook.
 */
export function noteClassicHook(
	mode: string | undefined,
	remember: (key: string, value: true) => Promise<unknown>
) {
	if (!classicReached) {
		classicReached = true;
		void remember(CLASSIC_REACHED_KEY, true).catch(() => {});
	}
	notePermissionMode(mode);
}

/**
 * Show a call's ask in the chat as the terminal's dialog, waiting there: the
 * call's result, or its cancel as it starts, settles it. `id` is the call's,
 * where known.
 */
async function showInTerminal(
	fetch: server.Fetch,
	after: server.After,
	tool: string,
	input: unknown,
	ask: { id?: string; main: boolean; reason?: string }
) {
	const requestId = `wbmod-ask-${load}-${++askSeq}`;
	if (tool === 'ExitPlanMode')
		emit({
			type: 'system',
			subtype: 'local_command_output',
			content: 'Claude has a plan for you to review. Approve it in the terminal.',
			workbench_in_terminal: true,
			uuid: `wbmod-plan-${requestId}`
		});
	if (ask.id) askedInTerminal.set(ask.id, { requestId, main: ask.main });
	await server.askInTerminal(
		fetch,
		after,
		requestId,
		askLine(requestId, tool, input, ask.id, ask.reason)
	);
}

/**
 * A task's agent runs on after the call: its result wakes the next turn, so a
 * turn's end alerts no one until then (`wakes_parent`).
 */
function markBackground(task: string) {
	emit({
		type: 'system',
		subtype: 'task_updated',
		task_id: task,
		patch: { is_backgrounded: true },
		uuid: `wbmod-bg-agent-${task}`
	});
}

/** Report background jobs that finished; called from the Stop hook with its job list. */
export function noteBackgroundTasks(tasks: readonly { id: string; status: string }[] = []) {
	if (server.current()) emit(...stoppedJobs(tasks));
}

/**
 * The session's title (a `/rename`, or the generated one) as a hook input
 * carries it; the chat folds it as the JSONL's rename.
 */
export function noteTitle(next: string | undefined) {
	const trimmed = next?.trim();
	if (!trimmed || trimmed === title || !server.current()) return;
	title = trimmed;
	emit({ type: 'custom-title', customTitle: trimmed });
}

/**
 * The title for a prompt's `sessionTitle`: one generated since the last prompt
 * (shown in chat at once, made the engine's own here), else the engine's.
 */
export function promptTitle(current: string | undefined): string | undefined {
	const generated = titles.takePending();
	noteTitle(generated ?? current);
	return generated;
}

function commandsLine(commands: readonly { name: string; description: string }[]) {
	const list = commands.map((c) => ({ name: c.name, description: c.description }));
	const text = JSON.stringify(list);
	if (text === commandList) return undefined;
	commandList = text;
	return { type: 'workbench_commands', commands: list };
}

export const register: Register = (on) => {
	on('session.start', async ($, e, next) => {
		// Out of the environment before the session starts its hooks.
		const launchKey = await $.env.get('WORKBENCH_TOOLS_KEY').catch(() => undefined);
		const hidden = await $.env.set('WORKBENCH_TOOLS_KEY', undefined).then(
			(r) => !r?.deny,
			() => false
		);
		const result = await next(e);
		// Not awaited: the chat's hello below mustn't wait on the bridge.
		void forward($, { hook_event_name: 'SessionStart' });
		const url = await $.env.get('WORKBENCH_MOD_URL');
		const token = await $.env.get('WORKBENCH_MOD_TOKEN');
		if (!url || !token) return result;
		const sessionId = await $.session.id();
		model = await $.session.model();
		// Set for this process only: a hot reload finds it, a new `claude` doesn't,
		// so the server can tell the two apart.
		let process = await $.env.get('WORKBENCH_MOD_PROCESS').catch(() => undefined);
		if (!process) {
			const minted = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
			process = await $.env.set('WORKBENCH_MOD_PROCESS', minted).then(
				// Since 2.1.301 a refused write resolves `{ deny }` instead of rejecting.
				(r) => (r?.deny ? undefined : minted),
				() => undefined
			);
		}
		server.open({ url, token, sessionId, process });
		runTool = (await $.tool.register(RUN_TOOL_SPEC).catch(() => undefined))?.tool;
		const fetch = (u: string, i: Parameters<typeof $.http.fetch>[1]) => $.http.fetch(u, i);
		const after: server.After = (ms, fn) => $.clock.after(ms, fn);
		// Before the first prompt, which may already ask to delegate; bounded, as
		// `claude` waits on this hook (a server that is down offers none).
		workerLink = { url, token };
		if (!workerKey) {
			const claim = claimWorkerTools({
				fetch,
				link: workerLink,
				launchKey,
				hidden,
				kept: async () => (await $.state.get(WORKER_TOOLS)).value,
				keep: async (claimed) => {
					await $.state.set(WORKER_TOOLS, claimed);
				}
			});
			const workers = await server.within(WORKER_TOOLS_MS, claim, after);
			// Too slow: given up, so it isn't left for another process to claim,
			// and nothing is kept should the claim still land.
			if (!workers && launchKey) {
				void giveUpWorkerTools(fetch, workerLink, launchKey);
				void claim
					.finally(() => $.state.set(WORKER_TOOLS, { key: '', tools: [] }))
					.catch(() => undefined);
			}
			workerKey = workers?.key ?? '';
			for (const spec of workers?.tools ?? []) {
				const registered = await $.tool.register(spec).catch(() => undefined);
				if (registered) workerToolNames.set(registered.tool, spec.name);
			}
		}
		// Bounded: `claude` waits on this hook before its first prompt. A failed
		// hello (the server is down, or another terminal still holds the session)
		// is said again from the timer below, so the session still becomes a chat.
		await server.attach(fetch, false, after);

		// A chat prompt. Mid-turn it joins the running turn as a typed prompt
		// would: at its next step, or as the next turn if this one ends first
		// (a Stop included).
		const chatPrompt = async (line: Line, sentNow = false) => {
			const message = line.message as { content?: unknown } | undefined;
			const text = promptText(message?.content);
			const files = attachedFiles(line);
			if (!text) return;
			if (sendingNow && !sentNow) await sendingNow;
			// Send now (the TUI's ctrl+enter): the running turn ends, its running
			// Bash moves to the background, and this prompt (or command) comes next.
			// The abort runs off the poll loop, which answers approvals and stops;
			// a prompt sent meanwhile waits behind it.
			if (line.workbench_now === true && runningTurn !== undefined) {
				const turnId = runningTurn;
				replacing = turnId;
				sendNowTurn = turnId;
				sendNowEntered = false;
				// The chat's ask for an answer to prompts already sent: those still
				// pending run next once the turn ends.
				const asked = text === QUEUED_NUDGE && injected.length > 0;
				const after = { ...line, workbench_now: false };
				sendingNow = (async () => {
					await Promise.race([
						$.turn.abort({ turnId }).catch(() => {}),
						$.clock.sleep(SEND_NOW_ABORT_MS)
					]);
					// Still running: it ends on its own, with its own `result`, and
					// this prompt joins it as any mid-turn prompt does.
					if (replacing === turnId) replacing = undefined;
					if (!asked) await chatPrompt(after, true);
				})().finally(() => (sendingNow = undefined));
				return;
			}
			// A plugin's submit refuses a leading `/`, so a known command runs as one
			// (queued until idle); `/tmp is full` stays a prompt. A command that starts
			// no turn (a forked skill, `/rename`) resolves to nothing for the model, so
			// the chat gets its `result` here; a prompt-type one's turn ends with its own.
			const slash = slashCommand(text);
			if (slash && (await $.command.list()).some((c) => c.name === slash.command)) {
				const before = new Set((await $.agent.list()).map((a) => a.id));
				const command: ChatCommand = { answered: false, settled: false };
				chatCommand = command;
				printed.clear();
				// Queued behind a turn typed at the terminal, it isn't that turn's to ask for.
				if (!runningTurn) chatTurn = true;
				const idle = (async () => {
					while (runningTurn) await $.clock.sleep(250);
				})();
				const args = withAttachments(slash.args, files);
				void $.command.run({ command: slash.command, args }).then(
					async (result) => {
						command.settled = true;
						if (!server.current()) return;
						await server.rekey(() => $.session.id());
						commandRan(slash.command, slash.args, result.text, await $.agent.list(), before);
						if (slash.command === 'rename' && slash.args.trim())
							await titles.nameByPerson({
								get: (k) => $.store.get(k),
								set: (k, v) => $.store.set(k, v)
							});
						// Notes for the model may start a turn a moment later (`/goal`),
						// whose `result` ends the command; a `/rename`'s start none.
						for (let i = 0; result.context?.length && i < 4; i++) {
							if (command.answered || runningTurn) break;
							await $.clock.sleep(250);
						}
						if (!command.answered && !runningTurn) answerCommand(command);
					},
					(err: unknown) => {
						command.settled = true;
						if (!server.current()) return;
						commandOutput(`/${slash.command} failed: ${String(err)}`);
						if (!command.answered) answerCommand(command, true);
					}
				);
				// A panel (`/usage`, `/config`) resolves only once it's closed in the TUI,
				// and nothing tells it from a slow command: the chat is told where it is.
				void (async () => {
					await idle;
					await $.clock.sleep(PANEL_WAIT_MS);
					if (command.settled || command.answered || runningTurn || !server.current()) return;
					commandOutput(
						`/${slash.command} opened in the terminal: switch to Terminal to use or close it.`,
						true
					);
					answerCommand(command);
				})();
				return;
			}
			// The running turn keeps the cache warm itself, and a keep-alive put
			// into it would hide its reply: its `result` ends the chat's wait.
			if (text === KEEPALIVE_PROMPT && runningTurn) return;
			const sent = withAttachments(text, files);
			const into = runningTurn !== undefined;
			if (into) {
				injected.push(sent);
				unshown.push(sent);
				emit({
					type: 'user',
					uuid: `wbmod-queued-${load}-${++askSeq}`,
					workbench_queued: true,
					session_id: server.current()?.sessionId,
					message: { role: 'user', content: text }
				});
			}
			// Refused (a hook's drop) or failed: no turn starts, so none ends the
			// chat's wait. A replaced turn sent no `result` either; it's owed now.
			// One sent mid-turn is no longer waiting to be read.
			const refused = (why: string) => {
				if (into) {
					take(injected, sent);
					take(unshown, sent);
					emit({ type: 'workbench_queued_read' });
				}
				if (owedResult && !runningTurn) owedResult = false;
				promptFailed(why);
			};
			const submitted = $.prompt.submit({ text: sent, asUser: true, ...(into && { wait: false }) });
			// Not awaited: it resolves as it enters a turn, and polling must go on
			// meanwhile (approval answers, interrupts). Entering a turn typed at the
			// terminal doesn't make that turn the chat's; starting one of its own does.
			void (into ? submitted : chatSubmit(submitted)).then(
				(r) => {
					if (r.drop !== undefined) return refused(r.drop || 'The prompt was not sent.');
					if (!into) return;
					take(injected, sent);
					if (!runningTurn) chatTurn = true;
					else {
						emit({ type: 'workbench_queued_read' });
						if (runningTurn === sendNowTurn) sendNowEntered = true;
					}
				},
				(err: unknown) => refused(`The prompt was not sent: ${String(err)}`)
			);
		};

		const controlRequest = async (line: Line) => {
			const req = (line.request ?? {}) as {
				subtype?: string;
				model?: string;
				resolvedModel?: string;
				effortLevels?: string[];
				settings?: { effortLevel?: string };
			};
			const sub = req.subtype;
			if (sub === 'interrupt') {
				if (runningTurn) await $.turn.abort({ turnId: runningTurn }).catch(() => {});
				// No turn runs or is about to (the chat lost track, or this load never
				// saw it start): Stop still ends the chat's wait.
				else if (submitting === 0) emit({ type: 'result', subtype: 'success', is_error: false });
				// A background agent, and the agents it spawned.
				for (const agent of await $.agent.list().catch(() => [])) {
					const task = agentTasks.get(agent.id);
					const root = task && taskAgents.get(task);
					if (root && asyncAgents.has(root) && LIVE_AGENT.has(agent.status))
						stoppedAgents.add(agent.id);
				}
				reply(line.request_id);
			} else if (sub === 'initialize') {
				// A fallback list: the server replaces it with the CLI's own.
				const row = (await $.config.list()).find((r) => r.key === 'model');
				const models = (row?.options ?? []).map(modelOption);
				const commands = (await $.command.list()).map((c) => ({
					name: c.name,
					description: c.description
				}));
				commandList = JSON.stringify(commands);
				const modelChoice =
					modelPick?.choice ?? (typeof row?.value === 'string' ? row.value : undefined);
				reply(line.request_id, undefined, { models, commands, modelChoice });
			} else if (sub === 'set_model' && req.model) {
				// `turn.step` takes an id, not an alias: the server resolves the pick.
				if (!req.resolvedModel) {
					reply(line.request_id, `Model: ${req.model} isn't in Claude's model list.`);
					return;
				}
				modelPick = { id: req.resolvedModel, choice: req.model, effortLevels: req.effortLevels };
				model = req.resolvedModel;
				sentWindow = undefined;
				reply(line.request_id);
				emit({ type: 'system', subtype: 'init', model, modelChoice: req.model });
			} else if (sub === 'apply_flag_settings' && req.settings?.effortLevel) {
				effort = req.settings.effortLevel as TurnStepInput['effort'];
				effortBase = undefined;
				reply(line.request_id);
			} else {
				reply(line.request_id, `${sub ?? 'This'} isn't available in a terminal session yet.`);
			}
		};

		$.clock.every(50, () => {
			server.tick();
			if (!server.isFlushing()) void server.flush(fetch);
		});
		$.clock.every(300, () => {
			if (polling || !server.current()) return;
			polling = true;
			void (async () => {
				await server.rekey(() => $.session.id());
				if (server.hello.needed) {
					if (Date.now() - server.hello.last < server.HELLO_EVERY_MS) return;
					if (await server.attach(fetch, true, after)) await reattached();
					return;
				}
				for (const line of await server.poll(fetch)) {
					try {
						if (line.type === 'user') await chatPrompt(line);
						else if (line.type === 'control_request') await controlRequest(line);
					} catch (err) {
						// Not run again: a line that fails would fail every time. The chat
						// hears why, rather than wait on a turn that never starts.
						if (line.type === 'user')
							promptFailed(`Workbench couldn't send the prompt: ${String(err)}`);
						else if (line.type === 'control_request') reply(line.request_id, String(err));
					} finally {
						server.handled(line);
					}
				}
			})()
				.catch(() => {})
				.finally(() => (polling = false));
		});

		// The server lost the session and loaded it again from its file: what it
		// was told outside the history is told again.
		const reattached = async () => {
			lastSettings = '';
			reportedMode = '';
			sentWindow = undefined;
			notePermissionMode(liveMode);
			if (title) emit({ type: 'custom-title', customTitle: title });
			// A restarted server has no plan usage reading until a window moves.
			const usage = await $.session.usage().catch(() => undefined);
			const limits = usage && rateLimitLine(usage.rateLimits);
			if (limits) emit(limits);
			sendPromptCache(usage?.promptCache);
			sendWindow(contextWindow ?? usage?.context.window);
		};

		// No hook has named the live mode yet: the one Workbench started `claude`
		// in beats the settings default.
		liveMode ??= (await $.env.get('WORKBENCH_PERMISSION_MODE')) || undefined;
		classicReached ||= (await $.store.get(CLASSIC_REACHED_KEY).catch(() => undefined)) === true;
		const rows = await $.config.list().catch(() => []);
		const configMode = rows.find((r) => r.key === 'permissionMode')?.value;
		const permissionMode = liveMode ?? (typeof configMode === 'string' ? configMode : undefined);
		reportedMode = permissionMode ?? '';
		emit({ type: 'system', subtype: 'init', session_id: sessionId, model, permissionMode });
		const usage = await $.session.usage().catch(() => undefined);
		const limits = usage && rateLimitLine(usage.rateLimits);
		if (limits) emit(limits);
		// A measurement taken meanwhile is newer.
		contextWindow ??= usage?.context.window;
		sentWindow = undefined;
		sendWindow(contextWindow);
		return result;
	});

	on('session.end', async ($, e, next) => {
		const link = server.current();
		if (link && (e.reason === 'clear' || e.reason === 'resume')) {
			server.expectRekey(e.reason);
			titles.reset();
			for (const task of [...taskAgents.keys()]) unlinkTask(task);
			stoppedAgents.clear();
			endedByStop.clear();
			// A prompt still queued may not survive the switch: none waits on it.
			injected.length = 0;
			unshown.length = 0;
			sendNowTurn = undefined;
			return next(e);
		}
		if (link) {
			// Inside the short bound an exit gets: what's queued, in bounded bodies, the last with the bye.
			const bodies = server.takeOutbox().map((body) => server.init('POST', body));
			const bye = bodies.pop();
			server.open(null);
			const left = Math.max(0, next.budget.remainingMs - 100);
			await Promise.race([
				(async () => {
					await server.flush((u, i) => $.http.fetch(u, i));
					// In order, a lost or failed (5xx) one tried again a little, so the bye doesn't
					// skip a gap; one the server refused (4xx: another worker holds the session) isn't.
					for (const body of bodies)
						for (let tries = 0; tries < 3; tries++) {
							const res = await $.http.fetch(`${link.url}/mod/out`, body).catch(() => undefined);
							if (res && res.status < 500) break;
							await $.clock.sleep(100);
						}
					await $.http.fetch(`${link.url}/mod/bye`, bye).catch(() => {});
				})(),
				$.clock.sleep(left)
			]);
		}
		return next(e);
	});

	on('session.measure', ($, e, next) => {
		if (server.current()) {
			contextWindow = e.context.window;
			sendWindow(contextWindow);
			const limit = e.changed.includes('rateLimits') ? rateLimitLine(e.rateLimits) : undefined;
			if (limit) emit(limit);
			if (e.changed.includes('promptCache')) sendPromptCache(e.promptCache);
		}
		return next(e);
	});

	// Subagents' and teammates' turns raise it too (CLI 2.1.299+), with an
	// `agentId`: only the main thread's turn is the chat's. Commands come and go
	// (a plugin or skill loaded), so the chat's list is re-read here.
	on('turn.start', async ($, e, next) => {
		if (e.agentId) {
			const task = teammates.has(e.agentId) ? agentTasks.get(e.agentId) : undefined;
			if (task && server.current())
				emit({
					type: 'system',
					subtype: 'task_updated',
					task_id: task,
					patch: { status: 'running', description: leadsJob(e.text) },
					uuid: `wbmod-task-wake-${load}-${++askSeq}`
				});
			return next(e);
		}
		runningTurn = e.turnId;
		raisedTurn = raisesEffort(e.text);
		owedResult = false;
		// A prompt-type command's turn ends with its own `result`.
		if (chatCommand) chatCommand.answered = true;
		failure = undefined;
		failedResult = undefined;
		// Not at `prompt.submit`: the chat's prompts are this plugin's own submits,
		// which its own hooks don't hear. Not awaited: no turn waits on the bridge.
		void forward($, { hook_event_name: 'UserPromptSubmit' });
		const result = await next(e);
		const commands = server.current() ? commandsLine(await $.command.list()) : undefined;
		if (commands) emit(commands);
		return result;
	});

	on('turn.step', async function* ($, e, next) {
		if (e.agentId && stoppedAgents.has(e.agentId)) {
			endedByStop.add(e.agentId);
			return {
				turnId: e.turnId,
				index: e.index,
				answer: '',
				toolUses: [],
				stopReason: 'end_turn',
				usage: null
			};
		}
		if (!server.current() || e.agentId) return yield* next(e);
		await server.rekey(() => $.session.id());
		const sessionId = server.current()?.sessionId ?? '';
		// The TUI picked another effort (or an admin cap lowered it): the chat's is
		// dropped and the server forgets it. An `ultrathink` turn only raises itself.
		const resolved = effortFor(effort, e.effort, effortBase, raisedTurn);
		effortBase = resolved.base;
		const effortCleared = resolved.cleared;
		if (effortCleared) effort = undefined;
		if (modelPick && modelPick.base === undefined) modelPick.base = e.model;
		const pick = modelPick && e.model === modelPick.base ? modelPick : undefined;
		// What this request really runs with: the engine resolved both. A picked
		// model that doesn't take the effort goes without.
		let sent = resolved.sent;
		if (pick?.effortLevels && !(typeof sent === 'string' && pick.effortLevels.includes(sent)))
			sent = undefined;
		const step = { ...e, ...(pick ? { model: pick.id } : {}) };
		if (sent !== e.effort) step.effort = sent;
		const stream = next(step);
		currentMessage = `wbmod-${sessionId.slice(0, 8)}-${load}-${++messageSeq}`;
		startedBlocks.clear();
		model = step.model || model;
		const settings = `${model} ${sent ?? ''}`;
		if (settings !== lastSettings) {
			lastSettings = settings;
			emit({
				type: 'system',
				subtype: 'init',
				model,
				// `null`: this model runs without effort.
				effort: typeof sent === 'string' ? sent : null,
				...(effortCleared ? { effortCleared } : {})
			});
		}
		emit({
			type: 'stream_event',
			event: { type: 'message_start', message: { id: currentMessage, model } }
		});
		for await (const chunk of stream) {
			if (chunk.kind === 'text' || chunk.kind === 'thinking') {
				if (!startedBlocks.has(chunk.index)) {
					startedBlocks.add(chunk.index);
					emit({
						type: 'stream_event',
						event: {
							type: 'content_block_start',
							index: chunk.index,
							content_block: { type: chunk.kind, text: '' }
						}
					});
				}
				emit({
					type: 'stream_event',
					event: {
						type: 'content_block_delta',
						index: chunk.index,
						delta:
							chunk.kind === 'text'
								? { type: 'text_delta', text: chunk.text }
								: { type: 'thinking_delta', thinking: chunk.text }
					}
				});
			} else if (chunk.kind === 'tool') {
				emit({
					type: 'stream_event',
					event: {
						type: 'content_block_start',
						index: chunk.index,
						content_block: { type: 'tool_use', id: chunk.id, name: chunk.name, input: {} }
					}
				});
			} else if (chunk.kind === 'stop') {
				if (chunk.usage?.model) model = chunk.usage.model;
				// The response's rows were appended block by block before its usage
				// was known: the context size and cache timer read it from here.
				if (chunk.usage)
					emit({
						type: 'assistant',
						uuid: `${currentMessage}-usage`,
						session_id: sessionId,
						message: { id: currentMessage, model, content: [], usage: chunk.usage }
					});
			}
			yield chunk;
		}
		return stream.result;
	});

	on('session.append', async ($, e, next) => {
		const m = e.message;
		if (!server.current() || e.agentId) return next(e);
		await server.rekey(() => $.session.id());
		const sessionId = server.current()?.sessionId;
		if (!sessionId) return next(e);
		if (m.type === 'attachment' && m.name === 'goal_status') {
			// The hook's view has none of its fields: the server reads the row
			// from the session file, written once `next` returns.
			const result = await next(e);
			emit({ type: 'workbench_goal_status', uuid: e.uuid });
			return result;
		}
		if (e.door === 'command') {
			// A command's own rows: its name, the chat's echo of a command it sent,
			// and what it printed, which `$.command.run` and the `command.run` hook
			// may not return as `text` (`/goal`, `/rename`).
			const text = promptText(m.content);
			const out = commandRowOutput(text);
			if (text.includes('<command-name>'))
				emit({
					type: 'user',
					uuid: e.uuid,
					session_id: sessionId,
					message: { role: 'user', content: text }
				});
			else if (out) printOnce(out);
			return next(e);
		}
		if (m.type === 'attachment' && m.name === 'queued_command') {
			// A prompt folded into the running turn: typed in the terminal, or a
			// chat's, which the chat shows already. Only a prompt is framed so
			// (history shows only those too).
			const prompt = queuedPrompt(promptText(m.content));
			if (prompt !== undefined) {
				if (!take(unshown, prompt))
					emit({
						type: 'user',
						uuid: e.uuid,
						session_id: sessionId,
						message: { role: 'user', content: prompt }
					});
				await titles.use(sessionId, (k) => $.store.get(k));
				titles.notePrompt(withoutAttachments(prompt));
			}
		} else if (m.isMeta) {
			return next(e);
		} else if (m.type === 'assistant' && e.door === 'response') {
			if (!keepAliveTurn) titles.noteReply(promptText(m.content));
			emit({
				type: 'assistant',
				uuid: e.uuid,
				session_id: sessionId,
				message: { ...m, id: currentMessage || `wbmod-${e.uuid}`, model }
			});
		} else if (m.type === 'user' && e.door === 'prompt') {
			const text = promptText(m.content);
			keepAliveTurn = text === KEEPALIVE_PROMPT;
			if (!keepAliveTurn && text !== QUEUED_NUDGE) {
				await titles.use(sessionId, (k) => $.store.get(k));
				titles.notePrompt(text);
			}
			if (echoed.delete(text) || take(unshown, text)) return next(e);
			emit({ type: 'user', uuid: e.uuid, session_id: sessionId, message: m });
		} else if (m.type === 'user' && e.door === 'tool-result') {
			const row: Line = { type: 'user', uuid: e.uuid, session_id: sessionId, message: m };
			const id = (m.content as { tool_use_id?: string }[] | undefined)?.find(
				(b) => b.tool_use_id
			)?.tool_use_id;
			const result = id ? toolResults.get(id) : undefined;
			if (id) toolResults.delete(id);
			// Still running: its structured result is sent with the row once it returns.
			if (id && result === undefined && callsRunning.has(id)) toolRows.set(id, row);
			emit(result === undefined ? row : { ...row, tool_use_result: result });
		}
		return next(e);
	});

	on('prompt.suggest', async ($, e, next) => {
		const shown = await next(e);
		if (server.current()) emit({ type: 'prompt_suggestion', suggestion: e.text });
		return shown;
	});

	on('turn.complete', async ($, e, next) => {
		const linked = server.current() !== null;
		const task = e.agentId && asyncAgents.has(e.agentId) ? agentTasks.get(e.agentId) : undefined;
		if (e.agentId) stoppedAgents.delete(e.agentId);
		// An agent a subagent spawned is done with its root task (`agent.spawn`).
		const root = e.agentId && agentTasks.get(e.agentId);
		if (root && taskAgents.get(root) !== e.agentId) agentTasks.delete(e.agentId!);
		if (linked && task && e.agentId) {
			const teammate = teammates.has(e.agentId);
			if (!teammate) unlinkTask(task);
			emit({
				type: 'system',
				subtype: 'task_notification',
				task_id: task,
				status:
					e.reason === 'aborted' || endedByStop.has(e.agentId)
						? 'stopped'
						: e.reason === 'answer'
							? 'completed'
							: 'failed',
				uuid: `wbmod-done-${task}-${load}-${++askSeq}`
			});
		}
		// A call denied in the terminal's dialog never reaches `tool.call`.
		if (!e.agentId)
			for (const [id, asked] of askedInTerminal) if (asked.main) askedInTerminal.delete(id);
		if (linked && !e.agentId) {
			runningTurn = undefined;
			if (e.reason === 'refusal')
				emit({
					type: 'system',
					subtype: 'model_refusal_no_fallback',
					original_model: model,
					api_refusal_explanation: e.refusal.explanation,
					uuid: `wbmod-refusal-${load}-${++askSeq}`
				});
			const modelUsage = contextWindow ? { [model]: { contextWindow } } : undefined;
			const replaced = e.reason === 'aborted' && e.turnId === replacing;
			if (replaced) {
				// Send now's next turn follows at once: no idle flash, no "finished" alert.
				replacing = undefined;
				owedResult = true;
			} else if (e.reason === 'error') {
				failedResult = `wbmod-result-${load}-${++askSeq}`;
				emit({
					type: 'result',
					subtype: 'error_during_execution',
					is_error: true,
					result: failure ?? 'The turn failed.',
					uuid: failedResult,
					modelUsage
				});
			} else {
				emit({ type: 'result', subtype: 'success', is_error: false, modelUsage });
			}
			keepAliveTurn = false;
			// Not awaited: the title follows the turn, nothing waits on it.
			if (e.reason === 'answer')
				void titles
					.retitle(
						title,
						(prompt) =>
							$.model
								.complete({
									model: 'haiku',
									system: TITLE_SYSTEM,
									prompt,
									maxTokens: 40,
									effort: 'low',
									timeoutMs: 20_000
								})
								.then((r) => (r.isAnswered ? r.text : undefined)),
						{
							get: (k) => $.store.get(k),
							set: (k, v) => $.store.set(k, v),
							keys: () => $.store.keys(),
							delete: (k) => $.store.delete(k)
						}
					)
					.then((generated) => generated && noteTitle(generated))
					.catch(() => {});
			// Entries live one turn at most, so a stale one can't hide a later prompt.
			echoed.clear();
			// Chat prompts this turn didn't read start the next one (after a Stop
			// too); one Send now's abort cut off after it was read is asked about.
			const unanswered = e.reason === 'aborted' && e.turnId === sendNowTurn && sendNowEntered;
			if (e.turnId === sendNowTurn) sendNowTurn = undefined;
			if (unanswered) {
				echoed.add(QUEUED_NUDGE);
				void chatSubmit($.prompt.submit({ text: QUEUED_NUDGE, asUser: true })).catch(() => {});
			}
		}
		const result = await next(e);
		// The classic Stop: not after an interrupt or an API error.
		if (!e.agentId && (e.reason === 'answer' || e.reason === 'refusal'))
			await forward($, { hook_event_name: 'Stop' });
		return result;
	});

	// An API error ended the turn: the chat says why instead of a bare failure.
	on('classic.StopFailure', ($, e, next) => {
		if (server.current()) {
			failure = e.error_details || `The turn failed: ${e.error.replace(/_/g, ' ')}.`;
			// The turn's `result` went out already: only its notice takes the reason.
			if (failedResult)
				emit({
					type: 'system',
					subtype: 'local_command_output',
					content: failure,
					uuid: failedResult
				});
		}
		return next(e);
	});

	on('classic.PostModelSwitch', ($, e, next) => {
		// The later pick wins, as it does in the TUI.
		if (PICKED_MODEL.has(e.source)) modelPick = undefined;
		if (server.current()) {
			model = e.to_model;
			sentWindow = undefined;
			emit({
				type: 'system',
				subtype: 'init',
				model: e.to_model,
				...(PICKED_MODEL.has(e.source) ? { modelChoice: e.requested_model ?? 'default' } : {})
			});
		}
		return next(e);
	});

	// Fires when auto mode's classifier denies a call.
	on('classic.PermissionDenied', ($, e, next) => {
		noteClassicHook(e.permission_mode, (k, v) => $.store.set(k, v));
		pendingAsks.drop(e.tool_use_id);
		if (server.current() && !e.agent_id) emit(deniedLine(e.tool_name, e.tool_use_id, e.reason));
		return next(e);
	});

	// An MCP server asks for input. The terminal's dialog answers it; the chat
	// shows a read-only card, and the session waits on it until it's answered.
	on('classic.Elicitation', ($, e, next) => {
		if (server.current()) {
			const id = `wbmod-elicit-${load}-${++askSeq}`;
			const key = elicitationKey(e);
			terminalElicitations.set(key, [...(terminalElicitations.get(key) ?? []), id]);
			emit({
				type: 'workbench_terminal_elicitation',
				id,
				mcp_server_name: e.mcp_server_name,
				message: e.message,
				mode: e.mode,
				url: e.url,
				requested_schema: e.requested_schema
			});
		}
		return next(e);
	});

	on('classic.ElicitationResult', ($, e, next) => {
		const key = elicitationKey(e);
		const id = terminalElicitations.get(key)?.shift();
		if (terminalElicitations.get(key)?.length === 0) terminalElicitations.delete(key);
		if (server.current() && id)
			emit({ type: 'workbench_terminal_elicitation_result', id, action: e.action });
		return next(e);
	});

	// A command typed at the terminal. A chat's runs through `$.command.run`, which
	// skips this plugin's own hook, so `chatPrompt` does the same itself.
	on('command.run', async ($, e, next) => {
		if (e.origin.kind === 'composer') chatTurn = false;
		if (!server.current()) return next(e);
		await server.rekey(() => $.session.id());
		printed.clear();
		const before = new Set((await $.agent.list()).map((a) => a.id));
		const result = await next(e);
		if (!server.current()) return result;
		await server.rekey(() => $.session.id());
		commandRan(e.command, e.args, result.text, await $.agent.list(), before);
		// A bare `/rename` asks the engine for a name: not a person's.
		if (e.command === 'rename' && e.args.trim()) {
			const id = server.current()?.sessionId;
			if (id) await titles.use(id, (k) => $.store.get(k));
			await titles.nameByPerson({ get: (k) => $.store.get(k), set: (k, v) => $.store.set(k, v) });
		}
		return result;
	});

	// `/compact` and Claude Code's idle compaction run no turn: the chat needs the
	// boundary and a `result`. Auto compaction mid-turn ends with the turn's own.
	on('session.compact', async ($, e, next) => {
		const ours = !e.agentId && e.trigger !== 'precompute';
		// The chat's `/compact` running: not a panel waiting to be closed, however long it takes.
		if (ours && e.trigger === 'manual' && chatCommand) chatCommand.answered = true;
		// The chat's "Compacting" bar: the engine reports no progress, only the start and end.
		const status = (s: 'compacting' | null) =>
			ours && server.current() && emit({ type: 'system', subtype: 'status', status: s });
		status('compacting');
		let result: Awaited<ReturnType<typeof next>>;
		try {
			result = await next(e);
		} finally {
			status(null);
		}
		if (!server.current() || !ours) return result;
		if (!result.messages) {
			emit({
				type: 'system',
				subtype: 'local_command_output',
				content: result.skip,
				uuid: `wbmod-compact-${load}-${++askSeq}`
			});
		} else {
			emit({
				type: 'system',
				subtype: 'compact_boundary',
				compact_metadata: { trigger: e.trigger, pre_tokens: result.tokensBefore },
				uuid: `wbmod-compact-${load}-${++askSeq}`
			});
		}
		if (!runningTurn) emit({ type: 'result', subtype: 'success', is_error: false });
		return result;
	});

	// A chat's prompt reaches the session through this plugin's own submit;
	// one typed at the terminal hands what the turn asks back to the terminal.
	// A background task's notification comes through here, dequeued at idle or
	// delivered into the running turn: it names how each task ended (a killed one
	// too); the Stop hook's job list can only tell running from gone.
	on('prompt.submit', async ($, e, next) => {
		const notified = e.origin.kind === 'task-notification';
		if (notified && server.current())
			emit(
				...notifiedJobs(
					e.text,
					(id) => agentTasks.has(id) || endedAgents.has(id) || endedByStop.has(id)
				)
			);
		const tasks = notified
			? [...e.text.matchAll(/<task-id>([^<]+)<\/task-id>/g)].map((m) => m[1] ?? '')
			: [];
		if (tasks.length && tasks.every((t) => endedByStop.has(t))) {
			for (const t of tasks) endedByStop.delete(t);
			return { drop: 'Stopped in Workbench chat' };
		}
		if (e.origin.kind === 'plugin') chatTurn = e.origin.name === $.plugin.name;
		else if (e.origin.kind === 'composer') chatTurn = false;
		// Typed while Claude works, it raises the rest of the running turn.
		if (runningTurn && raisesEffort(e.text)) raisedTurn = true;
		return next(e);
	});

	// A worker tool acts only once its call is allowed: after PreToolUse, the
	// permission rules and any approval, as any tool that changes something.
	on('tool.run', { tool: /^mcp__workbench__/ }, async ($, e, next) => {
		const worker = workerToolNames.get(e.tool);
		if (!worker || !workerLink) return next(e);
		const fetch = (u: string, i: Parameters<typeof $.http.fetch>[1]) => $.http.fetch(u, i);
		return callWorkerTool(fetch, workerLink, workerKey, worker, toolArguments(e));
	});

	// Structured results (an Artifact's link) and subagents for the tasks panel.
	on('tool.call', async ($, e, next) => {
		if (e.agentId && stoppedAgents.has(e.agentId)) return { deny: 'Stopped in Workbench chat' };
		const id = e.tool_use_id;
		// A command for the person: the chat's card answers it (Run, then Done or Skip).
		if (runTool && e.tool === runTool) {
			const run = runInput(e);
			if (typeof run === 'string') return { deny: run };
			if (!server.current() || !id) return { result: runResult(run.command, null) };
			const requestId = `wbmod-ask-${load}-${++askSeq}`;
			const answer = await server.askInChat(
				(u, i) => $.http.fetch(u, i),
				(ms, fn) => $.clock.after(ms, fn),
				requestId,
				askLine(requestId, e.tool, run, id),
				next.signal,
				chatTurn
			);
			return { result: runResult(run.command, answer, next.signal.aborted) };
		}
		if (!server.current()) return next(e);
		// Approved in the terminal's dialog: it no longer waits, however long the call runs.
		// The call goes ahead: whatever settled it, it no longer waits on a dialog.
		if (id) pendingAsks.drop(id);
		const asked = id ? askedInTerminal.get(id) : undefined;
		if (id && asked) {
			askedInTerminal.delete(id);
			emit({ type: 'control_cancel_request', request_id: asked.requestId });
		}
		if (e.tool === ASKED_IN_CALL && !e.agentId && id) {
			const { tool: _tool, tool_use_id: _id, agentId: _agent, ...input } = e;
			const requestId = `wbmod-ask-${load}-${++askSeq}`;
			const answer = await server.askInChat(
				(u, i) => $.http.fetch(u, i),
				(ms, fn) => $.clock.after(ms, fn),
				requestId,
				askLine(requestId, e.tool, input, id),
				next.signal,
				chatTurn
			);
			if (answer) {
				if (answer.behavior !== 'allow')
					return { deny: answer.message || 'Declined in Workbench chat' };
				const answered = { ...e, ...(answer.updatedInput ?? {}) } as typeof e;
				return {
					result: {
						questions: answered.questions,
						answers: answered.answers ?? {},
						...(answered.annotations ? { annotations: answered.annotations } : {})
					}
				};
			}
		}
		const input = e as unknown as { description?: string; subagent_type?: string };
		const isAgent = !e.agentId && e.tool === 'Agent';
		const isSkill = !e.agentId && e.tool === 'Skill';
		if (isSkill && id) {
			const before = new Set((await $.agent.list()).map((a) => a.id));
			runningSkills.set(id, {
				skill: (e as unknown as { skill?: string }).skill ?? 'skill',
				before
			});
		}
		const skillTask = runningSkills.size === 1 ? [...runningSkills.keys()][0] : undefined;
		if (e.agentId && skillTask && !taskAgents.has(skillTask) && !agentTasks.has(e.agentId)) {
			const agent = (await $.agent.list()).find((a) => a.id === e.agentId);
			if (agent && !agent.parentId && !runningSkills.get(skillTask)!.before.has(agent.id))
				startSkillTask(skillTask, agent.id);
		}
		if (isAgent && id) {
			runningAgents.add(id);
			emit({
				type: 'system',
				subtype: 'task_started',
				task_id: id,
				tool_use_id: id,
				description: input.description ?? 'Agent',
				subagent_type: input.subagent_type,
				task_type: 'local_agent',
				uuid: `wbmod-task-${id}`
			});
		} else if (e.agentId && (agentTasks.has(e.agentId) || runningAgents.size === 1)) {
			emit({
				type: 'system',
				subtype: 'task_progress',
				task_id: agentTasks.get(e.agentId) ?? [...runningAgents][0],
				last_tool_name: e.tool,
				uuid: `wbmod-progress-${load}-${++askSeq}`
			});
		}
		const main = id && !e.agentId ? id : undefined;
		if (main) callsRunning.add(main);
		const { summary } = e as unknown as { summary?: string };
		if (e.tool === 'SendMessage' && id && summary) sentSummaries.set(id, summary);
		let result: Awaited<ReturnType<typeof next>>;
		try {
			result = await next(e);
		} catch (err) {
			// No result comes: what the call holds goes, or the one-running-call
			// guesses above would pin later progress on it.
			if (id && (isAgent || (isSkill && taskAgents.has(id)))) {
				unlinkTask(id);
				emit({
					type: 'system',
					subtype: 'task_notification',
					task_id: id,
					status: 'failed',
					uuid: `wbmod-done-${id}`
				});
			}
			if (id) {
				runningAgents.delete(id);
				runningSkills.delete(id);
			}
			if (main) {
				callsRunning.delete(main);
				toolRows.delete(main);
			}
			throw err;
		} finally {
			if (id) sentSummaries.delete(id);
		}
		const launched = result.result as
			{ status?: string; agentId?: string; success?: boolean; background?: boolean } | undefined;
		if (isAgent && id) {
			runningAgents.delete(id);
		}
		if (isSkill && id) {
			const forked = launched?.status === 'forked' ? launched.agentId : undefined;
			const guessed = taskAgents.get(id);
			if (guessed && guessed !== forked) unlinkTask(id);
			if (forked && guessed !== forked) startSkillTask(id, forked);
			if (forked && launched?.background) {
				asyncAgents.add(forked);
				markBackground(id);
			} else if (taskAgents.has(id) || guessed) {
				unlinkTask(id);
				emit({
					type: 'system',
					subtype: 'task_notification',
					task_id: id,
					status:
						launched?.success === false || result.isError || result.deny ? 'failed' : 'completed',
					uuid: `wbmod-done-${id}`
				});
			}
			runningSkills.delete(id);
		}
		const teammate = launched?.status === 'teammate_spawned';
		if (isAgent && id && (launched?.status === 'async_launched' || teammate) && launched.agentId) {
			asyncAgents.add(launched.agentId);
			if (teammate) teammates.add(launched.agentId);
			linkAgent(launched.agentId, id);
			// A teammate may never end, as a dev server.
			if (!teammate) markBackground(id);
		} else if (isAgent && id) {
			unlinkTask(id);
			emit({
				type: 'system',
				subtype: 'task_notification',
				task_id: id,
				status: result.deny || result.isError ? 'failed' : 'completed',
				uuid: `wbmod-done-${id}`
			});
		}
		const bg = (result.result as { backgroundTaskId?: string } | undefined)?.backgroundTaskId;
		if (e.tool === 'Bash' && bg && startJob(bg)) {
			emit({
				type: 'system',
				subtype: 'task_started',
				task_id: bg,
				tool_use_id: id,
				description: (e as { command?: string }).command ?? 'Background command',
				task_type: 'local_bash',
				is_backgrounded: true,
				uuid: `wbmod-bg-${bg}`
			});
		}
		if (e.tool === 'SendFeedback' && id) {
			const notice = feedbackDraftLine(e, result.result, `wbmod-feedback-${id}`);
			if (notice) emit(notice);
		}
		if (main) {
			callsRunning.delete(main);
			const slim = slimResult(result.result);
			const row = toolRows.get(main);
			toolRows.delete(main);
			if (row && slim) emit({ ...row, tool_use_result: slim });
			else if (slim) {
				// The row comes after the call returns.
				toolResults.set(main, slim);
				if (toolResults.size > TOOL_RESULTS_KEPT)
					toolResults.delete(toolResults.keys().next().value!);
			}
		}
		return result;
	});

	on('agent.spawn', async ($, e, next) => {
		const result = await next(e);
		// An agent a subagent spawned isn't a task of its own: its calls show as
		// progress on the task of the agent that spawned it (its own loop shows in
		// that agent's conversation).
		const parentTask = e.parentAgentId ? agentTasks.get(e.parentAgentId) : undefined;
		// One woken by a message has its own task if the main thread started it or wakes it.
		const known =
			!!e.resume && (endedAgents.has(e.resume.agentId) || teammates.has(e.resume.agentId));
		const woken = e.resume && (!e.parentAgentId || known);
		if (parentTask && result.agentId && !woken) agentTasks.set(result.agentId, parentTask);
		// The spawn names its Agent call; only the main thread's calls are tasks.
		const task = runningAgents.has(e.tool_use_id) ? e.tool_use_id : undefined;
		if (server.current() && task && result.agentId) {
			linkAgent(result.agentId, task);
			// The CLI writes a subagent's log as `<agent id>.output`.
			emit({
				type: 'system',
				subtype: 'task_updated',
				task_id: task,
				output_id: result.agentId,
				name: result.teammateId?.split('@')[0] ?? e.name,
				uuid: `wbmod-task-out-${task}`
			});
		}
		// The server finds its task by the agent's id: it runs again, on the job the message gives it.
		if (server.current() && woken && result.agentId) {
			linkAgent(result.agentId, result.agentId);
			asyncAgents.add(result.agentId);
			if (e.isTeammate) teammates.add(result.agentId);
			emit({
				type: 'system',
				subtype: 'task_updated',
				task_id: result.agentId,
				output_id: result.agentId,
				subagent_type: e.subagentType,
				name: e.name,
				patch: {
					status: 'running',
					// A peer's message gives a teammate no new job (`leadsJob`).
					description:
						e.isTeammate && e.parentAgentId
							? undefined
							: (sentSummaries.get(e.tool_use_id) ??
								jobIn(e.prompt) ??
								(known ? undefined : e.description)),
					// Its end starts a main-thread turn only if that thread woke it, and a
					// teammate may never end, as a dev server.
					is_backgrounded: !e.isTeammate && !e.parentAgentId
				},
				uuid: `wbmod-task-wake-${load}-${++askSeq}`
			});
		}
		return result;
	});

	on('tool.check', async ($, e, next) => {
		const verdict = await next(e);
		// It runs nothing: the person's Run in the chat is the consent.
		if (runTool && e.tool === runTool && verdict.decision === 'ask')
			return { ...verdict, decision: 'allow' as const };
		if (
			verdict.decision === 'ask' &&
			server.current() &&
			e.tool_use_id &&
			e.tool !== ASKED_IN_CALL
		) {
			pendingAsks.note(e.tool, e.input, { id: e.tool_use_id, reason: verdict.reason });
			// No PermissionRequest will come to ask in chat: the card shows the
			// terminal's dialog waiting. Awaited, so it is posted before the call's
			// cancel or result can settle it.
			if (
				asksInTerminalOnly({ classicReached, approver: e.approver, mode: liveMode }) &&
				!askedInTerminal.has(e.tool_use_id)
			)
				await showInTerminal(
					(u, i) => $.http.fetch(u, i),
					(ms, fn) => $.clock.after(ms, fn),
					e.tool,
					e.input,
					{ id: e.tool_use_id, main: !e.agentId, reason: verdict.reason }
				);
		}
		return verdict;
	});

	// Auto mode's classifier, after `tool.check`: where classic hooks don't
	// reach the mod, its `ask` (no verdict) goes to the terminal's dialog, and
	// its allow answers a card a stale mode put up (a Shift+Tab into auto that
	// no classic hook reported). Its deny's refused result settles one.
	on('tool.judge', async ($, e, next) => {
		const verdict = await next(e);
		if (classicReached || !server.current() || e.tool === ASKED_IN_CALL) return verdict;
		const shown = askedInTerminal.get(e.tool_use_id);
		// The classifier's deny, which `classic.PermissionDenied` reports where it
		// reaches the mod.
		if (verdict.decision === 'deny' && !verdict.plugin) {
			pendingAsks.drop(e.tool_use_id);
			if (!e.agentId) emit(deniedLine(e.tool, e.tool_use_id, verdict.reason));
		} else if (verdict.decision === 'ask' && !shown && e.approver === 'person')
			await showInTerminal(
				(u, i) => $.http.fetch(u, i),
				(ms, fn) => $.clock.after(ms, fn),
				e.tool,
				e.input,
				{ id: e.tool_use_id, main: !e.agentId, reason: verdict.reason }
			);
		else if (verdict.decision === 'allow' && shown) {
			askedInTerminal.delete(e.tool_use_id);
			emit({ type: 'control_cancel_request', request_id: shown.requestId });
		}
		return verdict;
	});

	// Fires only when the mode's decider would show its dialog: rules, the mode
	// and auto mode's classifier have all had their say. Asked in chat while one
	// is open; the server answers `fallback` when none has shown it, and the
	// terminal's dialog asks instead. A held request in flight doesn't spend the
	// hook's time budget, however long the person takes.
	on('classic.PermissionRequest', async ($, e, next) => {
		noteClassicHook(e.permission_mode, (k, v) => $.store.set(k, v));
		if (!server.current() || e.tool_name === ASKED_IN_CALL) return next(e);
		const pending = pendingAsks.take(e.tool_name, e.tool_input);
		// Already shown as the terminal's at `tool.check` (before this login's
		// first classic hook): the card stands, and the terminal answers it.
		if (pending && askedInTerminal.has(pending.id)) return next(e);
		// Approving a plan is what leaves plan mode, and since 2.1.292 only the
		// dialog does that (a hook's allow doesn't dismiss it): it stays the
		// terminal's, and the chat says where to answer it.
		if (e.tool_name === 'ExitPlanMode') {
			await showInTerminal(
				(u, i) => $.http.fetch(u, i),
				(ms, fn) => $.clock.after(ms, fn),
				e.tool_name,
				e.tool_input,
				{ id: pending?.id, main: !e.agent_id }
			);
			return next(e);
		}
		const requestId = `wbmod-ask-${load}-${++askSeq}`;
		const line = askLine(
			requestId,
			e.tool_name,
			e.tool_input,
			pending?.id,
			pending?.reason,
			e.permission_suggestions
		);
		const answer = await server.askInChat(
			(u, i) => $.http.fetch(u, i),
			(ms, fn) => $.clock.after(ms, fn),
			requestId,
			line,
			next.signal,
			chatTurn
		);
		if (!answer) {
			// The terminal asks now; the server shows it waiting until it's answered.
			if (pending && !next.signal.aborted)
				askedInTerminal.set(pending.id, { requestId, main: !e.agent_id });
			return next(e);
		}
		const decision: PermissionRequestDecision =
			answer.behavior === 'allow'
				? { behavior: 'allow', updatedPermissions: answer.updatedPermissions }
				: { behavior: 'deny', message: answer.message || 'Denied in Workbench chat' };
		return { decision };
	});
};
