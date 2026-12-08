import type { EngineInterface } from 'claude-code';

// How long a hook waits on the desktop's hook bridge, and how long it then
// doesn't wait at all once the bridge didn't answer in time.
const BRIDGE_MS = 3_000;
const BRIDGE_PAUSE_MS = 30_000;
let bridgeSlowUntil = 0;

/**
 * Report an event to the desktop's hook bridge, named and shaped as the
 * classic hook it stands for. Sent from engine events, not `classic.*` hooks:
 * Claude Code's `cc-plugin-sec-default` (managed machines, Team and
 * Enterprise orgs) passes every classic event over a plugin the person
 * installed, but not these. They approximate the classic ones: SessionStart
 * once per process (not at `/clear` or `/resume`), UserPromptSubmit at every
 * main-loop turn, with only `session_id` and `cwd` of the classic fields.
 * `cwd` is read in the calling hook, so a subagent's call carries its own.
 *
 * Workbench sets both variables on every shell and chat process it starts;
 * outside Workbench they are unset and this does nothing. The socket is
 * `host:port#secret`, the secret proving the post comes from a process
 * Workbench started. Awaiting the POST (the bridge answers once it has
 * handled the event) keeps events in order; a `$` call doesn't spend a hook's
 * budget, so a hung fetch is raced against a clock wait (which does, at most
 * `BRIDGE_MS`); after one that ran out, events are still sent but not waited
 * on for a while, rather than costing every turn the wait.
 *
 * Never throws: a bridge problem must not cost the hook that reports it.
 */
export async function forward($: EngineInterface, hook: Record<string, unknown>): Promise<void> {
	try {
		const socket = await $.env.get('WORKBENCH_HOOK_SOCKET');
		const paneId = await $.env.get('WORKBENCH_PANE_ID');
		if (!socket || !paneId) return;
		const [address, secret = ''] = socket.split('#');
		const body = JSON.stringify({
			pane_id: paneId,
			hook: { session_id: await $.session.id(), cwd: await $.session.cwd(), ...hook }
		});
		const post = $.http
			.fetch(`http://${address}/hook`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', 'x-workbench-hook-secret': secret },
				body
			})
			.then(
				() => true,
				() => true
			);
		if (Date.now() < bridgeSlowUntil) return;
		const waited = new AbortController();
		const answered = await Promise.race([
			post,
			$.clock.sleep(BRIDGE_MS, { signal: waited.signal }).then(
				() => false,
				() => true
			)
		]);
		waited.abort();
		if (!answered) bridgeSlowUntil = Date.now() + BRIDGE_PAUSE_MS;
	} catch {
		// Reporting is best effort.
	}
}
