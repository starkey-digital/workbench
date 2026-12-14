//! Persistent PTY terminals, streamed over WebSocket.
//!
//! A terminal is a login shell running in a project / worktree directory inside
//! a PTY on the server. Unlike a raw proxy, sessions **persist across WebSocket
//! disconnects**: closing the mobile terminal view detaches but leaves the shell
//! running, so it can be resumed (with scrollback replayed from a ring buffer).
//!
//! Terminals are made and closed only by the workspace service (a pane's
//! process); clients list and attach:
//!   - `GET  /remote/terminals`        → list sessions
//!   - `GET  /remote/terminals/:id/ws` → attach (replays buffer, then streams)
//!
//! WS wire protocol (same as before): client→server JSON text
//! (`{"t":"i","d":..}` input, `{"t":"r","c":..,"r":..}` resize); server→client
//! raw PTY bytes as binary frames. Server→client control frames (text JSON):
//! `{"t":"takeover"}` — another client has attached (epoch bumped, old socket
//! will be closed); `{"t":"exit","code":<n|null>}` — shell exited;
//! `{"t":"revoked"}` — the listener this socket came through stopped (server
//! mode off / token rotated), so the socket is closed; `{"t":"replay"}` — the
//! next binary frame is history (attach replay, lag resync), whose side effects
//! (OSC 52 clipboard writes) a client must not run again.
//!
//! Single-attacher lease: only ONE client may drive input at a time. When a new
//! client attaches the server:
//!   1. Bumps the attacher epoch (watch channel).
//!   2. Sends `{"t":"takeover"}` to the OLD socket and closes it.
//!   3. The new client's attach loop detects its epoch matches the current one
//!      and proceeds normally (input accepted, output streamed).
//!
//! Gated by the same bearer auth as every other route. NOTE: browser WebSocket
//! can't send an `Authorization` header, so query-param auth for the WS is
//! supported via `?token=`. The upgrade also checks `Origin` (see
//! `auth::ws_origin_allowed`).

use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path, Query, State,
    },
    http::HeaderMap,
    response::Response,
    Json,
};
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use tokio::sync::{broadcast, mpsc, watch};

use crate::error::{ApiError, ApiResult};
use crate::state::{ws_close, ws_send, AppState};

mod local;
pub use local::Tap;

/// Scrollback kept per session for replay on reattach.
const BUFFER_CAP: usize = 256 * 1024;
/// The output [`TerminalManager::recent_output`] reads: enough for a screen.
const RECENT: usize = 16 * 1024;

/// Input chunks (one per WS message) queued for a session's writer thread.
const INPUT_QUEUE: usize = 64;

/// Shell-readiness window for the startup command (see `wait_for_shell_prompt`).
const STARTUP_FLOOR: Duration = Duration::from_millis(300);
const STARTUP_QUIET: Duration = Duration::from_millis(150);
const STARTUP_TIMEOUT: Duration = Duration::from_secs(3);
const STARTUP_POLL: Duration = Duration::from_millis(20);

/// Backstop against runaway terminal creation.
/// Overridable via `WORKBENCH_MAX_TERMINALS` (defaults to 64).
fn max_terminals() -> usize {
    std::env::var("WORKBENCH_MAX_TERMINALS")
        .ok()
        .and_then(|v| v.parse::<usize>().ok())
        .filter(|&n| n > 0)
        .unwrap_or(64)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalMeta {
    pub id: String,
    pub name: Option<String>,
    pub cwd: String,
    /// Unix epoch milliseconds.
    pub created_at: u64,
    pub alive: bool,
    /// The Claude session this terminal's `claude` runs, listed before its
    /// plugin attaches.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub claude_session_id: Option<String>,
    /// It printed something lately that wasn't the echo of what was typed:
    /// a TUI (Codex's) is working.
    pub busy: bool,
    /// Enter was typed since the TUI last ended a turn (`turn_ended`).
    #[serde(skip)]
    pub turn_open: bool,
    /// Rendered by the desktop's native view; other devices can still attach.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub native: bool,
}

struct TerminalSession {
    pane_id: Option<String>,
    meta: Mutex<TerminalMeta>,
    /// Input for the PTY, written in order by the session's writer thread
    /// (`spawn_writer`). Never write the PTY directly: see there.
    input: mpsc::Sender<Vec<u8>>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    child: Mutex<Box<dyn portable_pty::Child + Send + Sync>>,
    /// Ring buffer of recent output, replayed when a client (re)attaches.
    buffer: Mutex<VecDeque<u8>>,
    /// Live output fan-out to all attached clients.
    tx: broadcast::Sender<Vec<u8>>,
    /// Flips to `true` when the shell exits (PTY EOF) or the session is killed.
    /// Attached sockets select on this so they close instead of freezing — the
    /// broadcast `tx` lives inside this same Arc, so `rx.recv()` can never observe
    /// `Closed` from within the attach loop.
    done_tx: watch::Sender<bool>,
    /// Single-attacher lease: monotonically increasing epoch counter (atomic, so it
    /// can be read without holding a lock). Each `attach()` call fetch-adds 1. Input
    /// is only accepted when the attacher's ticket matches the current epoch (no newer
    /// client has attached).
    attacher_epoch: AtomicU64,
    /// Notification channel: carries the epoch value so an old attacher's
    /// `epoch_rx.changed()` fires when a new client takes over. A background receiver
    /// (`_epoch_rx_keeper`) keeps the Sender live (watch::Sender::send() is a no-op
    /// when there are zero receivers, which would break the epoch counter).
    attacher_kick_tx: watch::Sender<u64>,
    /// Kept alive purely so `attacher_kick_tx.send()` never sees zero receivers.
    _epoch_rx_keeper: watch::Receiver<u64>,
    /// Real shell exit code, captured by the reader thread when it reaps the child
    /// on PTY EOF (try_wait at exit-frame time often races ahead of the reap and
    /// returns None). Read by `exit_frame`.
    exit_code: Mutex<Option<i64>>,
    activity: local::Activity,
}

#[derive(Clone, Default)]
pub struct TerminalManager {
    inner: Arc<Mutex<HashMap<String, Arc<TerminalSession>>>>,
    /// Terminals still spawning, so concurrent creates count them against the cap.
    starting: Arc<AtomicUsize>,
    /// Bumped when the list changes: a terminal opens, exits or is removed.
    changes: crate::changes::Changes,
}

/// A slot under the cap, held from the check until the terminal is in `inner`.
struct Reservation(Arc<AtomicUsize>);

impl Drop for Reservation {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl TerminalManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn subscribe(&self) -> tokio::sync::watch::Receiver<u64> {
        self.changes.subscribe()
    }

    pub fn terminal_for_pane(&self, pane_id: &str) -> Option<TerminalMeta> {
        lock(&self.inner)
            .values()
            .find(|s| s.pane_id.as_deref() == Some(pane_id))
            .map(|s| lock(&s.meta).clone())
    }

    /// Every terminal started for a pane: more than one while a restart is
    /// in flight.
    pub fn pane_terminals(&self, pane_id: &str) -> Vec<String> {
        lock(&self.inner)
            .iter()
            .filter(|(_, s)| s.pane_id.as_deref() == Some(pane_id))
            .map(|(id, _)| id.clone())
            .collect()
    }

    /// Its TUI was launched with a prompt: a turn starts as Enter would.
    pub fn submitted(&self, id: &str) {
        if let Some(session) = self.get(id) {
            session.activity.submit();
        }
    }

    /// The pane's TUI ended a turn (Codex's `notify`).
    pub fn turn_ended(&self, pane_id: &str) {
        for s in lock(&self.inner).values() {
            if s.pane_id.as_deref() == Some(pane_id) {
                s.activity.turn_ended();
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create(
        &self,
        cwd: String,
        name: Option<String>,
        command: Option<String>,
        cols: u16,
        rows: u16,
        pane_id: Option<String>,
        shell: Option<String>,
        claude_config_dir: Option<&std::path::Path>,
        claude_session_id: Option<String>,
        extra_env: &[(&str, String)],
        native: bool,
    ) -> anyhow::Result<TerminalMeta> {
        let max = max_terminals();
        let slot = {
            // Reserved under the map lock, so two creates can't both see room for one.
            let sessions = lock(&self.inner);
            if sessions.len() + self.starting.load(Ordering::SeqCst) >= max {
                anyhow::bail!("terminal session limit reached ({max})");
            }
            self.starting.fetch_add(1, Ordering::SeqCst);
            Reservation(self.starting.clone())
        };

        let pty = native_pty_system();
        let pair = pty.openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })?;

        // Prefer the caller's shell (desktop forwards the project's configured
        // shell); fall back to the platform default.
        let shell_path = match shell {
            Some(s) if !s.is_empty() => s,
            _ => workbench_core::shell::default_shell(),
        };
        let mut cmd = CommandBuilder::new(&shell_path);
        for arg in workbench_core::shell::login_args() {
            cmd.arg(arg);
        }
        cmd.cwd(&cwd);
        for (key, val) in workbench_core::shell::inherited_env() {
            cmd.env(key, val);
        }
        // CommandBuilder inherits the whole env: only what this pane is given below may reach it.
        for key in workbench_core::shell::PARENT_ONLY_ENV {
            cmd.env_remove(key);
        }
        if let Some(id) = &pane_id {
            cmd.env("WORKBENCH_PANE_ID", id);
        }
        for (key, val) in extra_env {
            cmd.env(key, val);
        }
        // Set on the shell, so every `claude` run in this pane uses that login;
        // the default login is `~/.claude`, not the server's own inherited dir.
        match claude_config_dir {
            Some(dir) => cmd.env(workbench_core::claude_accounts::CONFIG_DIR_ENV, dir),
            None => cmd.env_remove(workbench_core::claude_accounts::CONFIG_DIR_ENV),
        }
        // CommandBuilder inherits the whole server env; never hand the shell the
        // standalone server's bearer token.
        cmd.env_remove("WORKBENCH_TOKEN");

        // Shell integration (OSC 133): when launching a bare zsh (no startup
        // command), point ZDOTDIR at our generated rc dir so prompt/command marks
        // are emitted. The dir resolver lives in workbench-core so the server can
        // call it directly (no frontend seam).
        if command.is_none() && shell_path.contains("zsh") {
            if let Ok(zsh_dir) = workbench_core::shell_integration::ensure_shell_integration_dir() {
                if let Ok(orig) = std::env::var("ZDOTDIR") {
                    cmd.env("WORKBENCH_ORIG_ZDOTDIR", orig);
                } else if let Ok(home) = std::env::var("HOME") {
                    cmd.env("WORKBENCH_ORIG_ZDOTDIR", home);
                }
                cmd.env("ZDOTDIR", zsh_dir.to_string_lossy().as_ref());
            }
        }

        let mut child = workbench_core::pty::spawn(&pair, cmd)?;
        drop(pair.slave);

        let master = pair.master;
        let (reader, writer) = match master
            .try_clone_reader()
            .and_then(|reader| Ok((reader, master.take_writer()?)))
        {
            Ok(io) => io,
            // Not in `inner` yet, so nothing else would ever end this shell.
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(e);
            }
        };
        let (input, input_rx) = mpsc::channel(INPUT_QUEUE);
        spawn_writer(writer, input_rx);

        let id = uuid::Uuid::new_v4().to_string();
        let created_at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let meta = TerminalMeta {
            id: id.clone(),
            name,
            cwd,
            created_at,
            alive: true,
            claude_session_id,
            busy: false,
            turn_open: false,
            native,
        };
        let (tx, _rx) = broadcast::channel::<Vec<u8>>(1024);
        let (done_tx, _done_rx) = watch::channel(false);
        let (attacher_kick_tx, _epoch_rx_keeper) = watch::channel::<u64>(0);

        let session = Arc::new(TerminalSession {
            pane_id,
            meta: Mutex::new(meta.clone()),
            input,
            master: Mutex::new(master),
            child: Mutex::new(child),
            buffer: Mutex::new(VecDeque::new()),
            tx,
            done_tx,
            attacher_epoch: AtomicU64::new(0),
            attacher_kick_tx,
            _epoch_rx_keeper,
            exit_code: Mutex::new(None),
            activity: Default::default(),
        });

        // Drain the PTY on a blocking thread: append to the replay buffer and
        // fan out to attached clients. On EOF mark the session not-alive.
        {
            let session = session.clone();
            let changes = self.changes.clone();
            let mut reader = reader;
            std::thread::spawn(move || {
                let mut buf = [0u8; 8192];
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            let chunk = buf[..n].to_vec();
                            // Append to the replay buffer and fan out to attached
                            // clients while holding the buffer lock, so a client that
                            // attaches (and subscribes under the same lock) sees each
                            // chunk in exactly one of {replay, live stream}.
                            session.activity.output();
                            let mut b = lock(&session.buffer);
                            b.extend(chunk.iter().copied());
                            while b.len() > BUFFER_CAP {
                                b.pop_front();
                            }
                            let _ = session.tx.send(chunk);
                        }
                    }
                }
                // Shell exited (PTY EOF). Sweep the process group (SIGTERM the children
                // BEFORE the leader is reaped, so killpg never targets a freed PID) and
                // capture the leader's real exit code in the same pass, publishing it
                // before waking sockets so the exit frame carries the code.
                terminate_process_group(&session);
                lock(&session.meta).alive = false;
                let _ = session.done_tx.send(true);
                changes.notify();
            });
        }

        // Optionally run an initial command (e.g. `claude`), once the shell is
        // actually reading input.
        if let Some(cmd) = command {
            let session = session.clone();
            std::thread::spawn(move || {
                wait_for_shell_prompt(&session);
                let mut line = Vec::new();
                match workbench_core::shell::submit_line(&mut line, &cmd) {
                    Ok(()) => drop(session.input.blocking_send(line)),
                    Err(e) => tracing::warn!("startup command not typed: {e}"),
                }
            });
        }

        {
            let mut sessions = lock(&self.inner);
            sessions.insert(id, session);
            // Swapped for the entry in one step, so the new terminal is never counted twice.
            drop(slot);
        }
        self.changes.notify();
        Ok(meta)
    }

    pub fn list(&self) -> Vec<TerminalMeta> {
        let map = lock(&self.inner);
        // A shell that exited stops showing as alive. Sessions are kept in the
        // map so they can still be inspected / resumed until the user dismisses them.
        for s in map.values() {
            if s.exited() {
                lock(&s.meta).alive = false;
            }
        }
        let mut out: Vec<TerminalMeta> = map
            .values()
            .map(|s| TerminalMeta {
                busy: s.activity.busy(),
                turn_open: s.activity.turn_open(),
                ..lock(&s.meta).clone()
            })
            .collect();
        out.sort_by_key(|m| m.created_at);
        out
    }

    /// The terminal's latest output (what its screen shows), lossily decoded.
    pub fn recent_output(&self, id: &str) -> Option<String> {
        let session = self.get(id)?;
        let buffer = lock(&session.buffer);
        let tail: Vec<u8> = buffer
            .range(buffer.len().saturating_sub(RECENT)..)
            .copied()
            .collect();
        Some(String::from_utf8_lossy(&tail).into_owned())
    }

    /// Type into the terminal as an attached client would. `false` when it's
    /// gone or its input queue is full.
    pub fn type_keys(&self, id: &str, keys: &[u8]) -> bool {
        self.get(id).is_some_and(|session| {
            session.activity.input(keys);
            session.input.try_send(keys.to_vec()).is_ok()
        })
    }

    /// Shown by the desktop's native view (see [`CreateTerminalBody::native`]).
    pub fn is_native(&self, id: &str) -> bool {
        self.get(id).is_some_and(|s| lock(&s.meta).native)
    }

    fn get(&self, id: &str) -> Option<Arc<TerminalSession>> {
        lock(&self.inner).get(id).cloned()
    }

    pub fn kill(&self, id: &str) -> bool {
        match self.remove(id) {
            Some(s) => {
                // Tear down the whole process GROUP (shell + descendants) on a detached
                // thread so this async route returns at once — the SIGTERM→grace→SIGKILL
                // escalation must not block a tokio worker.
                std::thread::spawn(move || terminate_process_group(&s));
                true
            }
            None => false,
        }
    }

    /// [`Self::kill`], returning only once the process group is gone — so a
    /// client can start another `claude` on the same session without two
    /// writers overlapping. Blocking.
    pub fn kill_and_wait(&self, id: &str) -> bool {
        let Some(s) = self.remove(id) else {
            return false;
        };
        #[cfg(unix)]
        let groups = {
            // Held throughout, so the reader can't reap the shell meanwhile.
            let child = lock(&s.child);
            // Reaped already (its shell exited): the pid may be another process's now.
            let reaped = s.reaped();
            // Under job control the foreground command (`claude`) runs in its own
            // group, which the shell's group signal reaches only indirectly.
            let shell = child
                .process_id()
                .filter(|_| !reaped)
                .map(|p| p as libc::pid_t);
            let foreground = lock(&s.master).process_group_leader().filter(|_| !reaped);
            if let Some(fg) = foreground.filter(|&fg| Some(fg) != shell) {
                unsafe {
                    libc::killpg(fg, libc::SIGHUP);
                    libc::killpg(fg, libc::SIGTERM);
                }
            }
            drop(child);
            [shell, foreground]
        };
        terminate_process_group(&s);
        // The shell can be reaped while the rest (Claude itself) is still exiting.
        #[cfg(unix)]
        wait_for_groups_exit(&groups.into_iter().flatten().collect::<Vec<_>>());
        true
    }

    /// Remove under the map lock, then DROP the guard before the wake — the outer
    /// map lock must never be held during I/O (it would serialize
    /// create/list/attach against every kill).
    fn remove(&self, id: &str) -> Option<Arc<TerminalSession>> {
        let session = lock(&self.inner).remove(id)?;
        // Wake attached sockets immediately (the reader thread's EOF signal can
        // race or be missed if the child is killed before producing EOF).
        let _ = session.done_tx.send(true);
        self.changes.notify();
        Some(session)
    }

    /// Kill every terminal and block until each process group is torn down. For
    /// app shutdown/relaunch: descendants that outlive the app keep its old macOS
    /// Dock tile alive and leave stray console windows on Windows.
    pub fn kill_all(&self) {
        let sessions: Vec<_> = lock(&self.inner).drain().map(|(_, s)| s).collect();
        self.changes.notify();
        let handles: Vec<_> = sessions
            .into_iter()
            .map(|s| {
                let _ = s.done_tx.send(true);
                std::thread::spawn(move || terminate_process_group(&s))
            })
            .collect();
        for handle in handles {
            let _ = handle.join();
        }
    }
}

/// A pane's terminal, as the workspace service starts it.
#[derive(Debug)]
pub struct CreateTerminalBody {
    pub project_path: String,
    pub worktree_path: Option<String>,
    pub name: Option<String>,
    /// Optional command to run once the shell starts (e.g. `claude`).
    pub command: Option<String>,
    /// Run Claude on this session instead of `command`; the server builds the
    /// command so the sandbox wrapper and permission mode can't be skipped.
    pub claude_session: Option<ClaudeSessionLaunch>,
    /// Run the Codex TUI on this thread (or a new one), built from the saved settings.
    pub codex_session: Option<CodexSessionLaunch>,
    pub cols: u16,
    pub rows: u16,
    /// Forwarded as `WORKBENCH_PANE_ID` env var into the shell so hook scripts
    /// can identify which terminal pane they belong to.
    pub pane_id: Option<String>,
    /// Shell to launch (desktop forwards the project's configured shell). Empty /
    /// absent falls back to the platform default (`workbench_core::shell`).
    pub shell: Option<String>,
    /// Saved Claude account whose config dir becomes the shell's
    /// `CLAUDE_CONFIG_DIR`. An id, never a path (`""`: the default login).
    pub claude_account_id: Option<String>,
    /// Shown by a renderer in this process (the desktop's native view), never
    /// another device's xterm: a restart can't move it to a new terminal.
    pub native: bool,
    /// The plugin check the caller already ran (a chat restart, before it
    /// stopped the running `claude`); it counts only if this launch resolves to
    /// the same config dir and folder.
    pub plugin_checked: Option<PluginChecked>,
    /// Start only a Claude session under the sandbox runtime, or nothing (a
    /// sandboxed coordinator's worker, `workers.rs`).
    pub require_sandbox: bool,
}

/// Why a terminal that must run sandboxed didn't start.
pub const SANDBOX_REQUIRED: &str = "This worker runs only in Workbench's sandbox, which is turned off now (or can't wrap it): its coordinator runs in the sandbox.";

/// Where a plugin check ran: a Claude config dir (`None`: the default) and a folder.
#[derive(Debug, Clone, PartialEq)]
pub struct PluginChecked {
    pub config_dir: Option<std::path::PathBuf>,
    pub cwd: String,
}

/// A Claude session's command, or any command in a pane with an account (its
/// login task), set to that account first (`claude_accounts::shell_preamble`),
/// so the `--resume` check and the CLI read one config dir.
fn under_account(
    command: Option<String>,
    account_scoped: bool,
    shell: Option<&str>,
    config_dir: Option<&std::path::Path>,
) -> Option<String> {
    let command = command?;
    if !account_scoped {
        return Some(command);
    }
    let shell = shell
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(workbench_core::shell::default_shell);
    let preamble = workbench_core::claude_accounts::shell_preamble(&shell, config_dir);
    Some(preamble.unwrap_or_default() + &command)
}

pub use workbench_core::claude_launch::ClaudeSessionLaunch;
pub use workbench_core::codex_launch::CodexSessionLaunch;

pub async fn terminal_list(State(state): State<AppState>) -> ApiResult<Json<Vec<TerminalMeta>>> {
    Ok(Json(state.terminals.list()))
}

/// Create a pane's terminal (a Claude chat's too: its terminal runs `claude`
/// and the plugin makes it the chat), its `claude_account_id` already decided
/// (`claude_accounts::for_launch`). Blocking.
pub fn create_from_body(
    terminals: &TerminalManager,
    agents: &crate::agent::AgentManager,
    body: CreateTerminalBody,
) -> anyhow::Result<TerminalMeta> {
    let settings = workbench_core::config::load_workbench_settings()?;
    let projects = workbench_core::config::load_projects()?;
    let cwd =
        crate::cwd::resolve_cwd_in(&projects, &body.project_path, body.worktree_path.as_deref())?;
    create(terminals, agents, body, cwd, &settings, &projects)
}

fn create(
    terminals: &TerminalManager,
    agents: &crate::agent::AgentManager,
    mut body: CreateTerminalBody,
    cwd: String,
    settings: &workbench_core::types::WorkbenchSettings,
    projects: &[workbench_core::types::ProjectConfig],
) -> anyhow::Result<TerminalMeta> {
    let claude_config_dir =
        workbench_core::claude_accounts::config_dir(settings, body.claude_account_id.as_deref())?;
    // A released Workbench runs Claude only with the plugin it was released with.
    let checked = body
        .plugin_checked
        .as_ref()
        .is_some_and(|c| c.config_dir == claude_config_dir && c.cwd == cwd);
    if body.claude_session.is_some() && !checked {
        workbench_core::claude_plugin::ensure_for_launch(
            claude_config_dir.as_deref(),
            Some(std::path::Path::new(&cwd)),
        )?;
    }
    // Resume whatever has a transcript, as a chat start does: a client can't
    // know whether its session ever got a message written.
    if let Some(session) = body.claude_session.as_mut() {
        session.resume =
            crate::agent::claude_history_exists(claude_config_dir.as_deref(), &session.id);
    }
    // A thread nobody wrote to yet has nothing to resume.
    if let Some(codex) = body.codex_session.as_mut() {
        codex.id = codex
            .id
            .take()
            .filter(|id| workbench_core::codex_launch::thread_exists(id));
    }
    let starts_turn = body
        .codex_session
        .as_ref()
        .is_some_and(workbench_core::codex_launch::starts_turn);
    // A Claude pane's worker tools key reaches its `claude` alone, in a
    // settings file of this launch's: rc files and direnv never see it.
    let tools = match (&body.claude_session, &body.pane_id, agents.mod_port()) {
        (Some(_), Some(_), Some(_)) => {
            let dev = workbench_core::claude_plugin::turns_published_off(
                claude_config_dir.as_deref(),
                Some(std::path::Path::new(&cwd)),
            );
            workbench_core::token::generate()
                .and_then(|key| {
                    let file = workbench_core::launch_settings::write(dev, &key)?;
                    Ok((key, (file, dev)))
                })
                .map_err(|e| tracing::warn!("no worker tools for this launch: {e:#}"))
                .ok()
        }
        _ => None,
    };
    let unclaimed = workbench_core::launch_settings::Unclaimed::new(
        tools.as_ref().map(|(_, (file, _))| file.clone()),
    );
    let command = match body.codex_session.take() {
        Some(codex) => Some(workbench_core::codex_launch::terminal_command(
            &codex,
            settings,
            workbench_core::codex_config::supports_no_daemon(),
        )?),
        None => workbench_core::claude_launch::startup_command(
            body.command,
            body.claude_session.as_ref(),
            settings,
            projects,
            claude_config_dir.as_deref(),
            Some(std::path::Path::new(&cwd)),
            tools.as_ref().map(|(_, (file, _))| file.as_path()),
        )?,
    };
    // Decided from the settings this launch is built from, so no change in
    // between can let it start unwrapped.
    if body.require_sandbox
        && !(body.claude_session.is_some() && workbench_core::claude_launch::sandboxed(settings))
    {
        anyhow::bail!(SANDBOX_REQUIRED);
    }
    let command = under_account(
        command,
        body.claude_session.is_some() || body.claude_account_id.is_some(),
        body.shell.as_deref(),
        claude_config_dir.as_deref(),
    );
    // The plugin reads no live mode until a hook reports one, so it's told the
    // one `claude` starts in rather than guessing the settings default. Read
    // before a token is granted: an error returns past the revoke below.
    let launch_mode = match body.claude_session.as_ref() {
        Some(session) => {
            workbench_core::claude_launch::launch_mode(session.permission_mode.as_deref(), settings)
                .map(String::from)
        }
        None => None,
    };
    // The Workbench plugin in this pane's `claude` runs the session as a
    // chat through `mod_routes`, with a token good for this terminal only.
    let (token, mod_env) = agents
        .mod_env(crate::agent::ModGrant {
            pane_id: body.pane_id.clone(),
            project_path: body.project_path.clone(),
            worktree_path: body.worktree_path.clone(),
            claude_account_id: body.claude_account_id.clone(),
            cwd: cwd.clone(),
            resume_at: body
                .claude_session
                .as_ref()
                .and_then(|s| s.resume_at.clone()),
            permission_mode: body
                .claude_session
                .as_ref()
                .and_then(|s| s.permission_mode.clone()),
            terminal_id: None,
            session_ids: body.claude_session.iter().map(|s| s.id.clone()).collect(),
            sandboxed: body.claude_session.is_some()
                && workbench_core::claude_launch::sandboxed(settings),
            require_sandbox: body.require_sandbox,
            // What its command carries: a resume or a dropped prompt has none.
            prompted: body
                .claude_session
                .as_ref()
                .is_some_and(workbench_core::claude_launch::starts_turn),
            tools_key: tools.as_ref().map(|(key, _)| key.clone()),
            tools_claimed: false,
            launch_settings: tools.map(|(_, file)| file),
        })?
        .unzip();
    if token.is_some() {
        unclaimed.granted();
    }
    let mut mod_env = mod_env.unwrap_or_default();
    if let (Some(mode), Some(_)) = (launch_mode, token.as_ref()) {
        mod_env.push(("WORKBENCH_PERMISSION_MODE", mode));
    }
    // The host picks a session's account and moves its file there (an account
    // switch): CLI 2.1.339+ would stop the chat at a dialog asking to confirm it.
    if body.claude_session.is_some() && token.is_some() {
        mod_env.push(("CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG", "1".to_string()));
    }
    let created = terminals.create(
        cwd,
        body.name,
        command,
        body.cols,
        body.rows,
        body.pane_id,
        body.shell,
        claude_config_dir.as_deref(),
        // Only a terminal its plugin can attach becomes a chat.
        body.claude_session
            .as_ref()
            .filter(|_| token.is_some())
            .map(|s| s.id.clone()),
        &mod_env,
        body.native,
    );
    if let (Ok(meta), true) = (&created, starts_turn) {
        terminals.submitted(&meta.id);
    }
    match (&created, &token) {
        (Ok(meta), Some(token)) => agents.set_grant_terminal(token, &meta.id),
        (Err(_), Some(token)) => agents.revoke_grant(token),
        _ => {}
    }
    created
}

#[derive(Debug, Deserialize)]
#[serde(tag = "t")]
enum ClientMsg {
    #[serde(rename = "i")]
    Input { d: String },
    #[serde(rename = "r")]
    Resize { c: u16, r: u16 },
}

#[derive(Debug, Deserialize)]
pub struct WsAuthQuery {
    /// Browser WebSocket can't send an Authorization header, so the bearer token
    /// (when the server is started with one) is carried here instead.
    pub(crate) token: Option<String>,
}

pub async fn terminal_attach(
    ws: WebSocketUpgrade,
    Path(id): Path<String>,
    Query(auth): Query<WsAuthQuery>,
    headers: HeaderMap,
    State(state): State<AppState>,
) -> Result<Response, ApiError> {
    crate::auth::authorize_ws(&headers, auth.token.as_deref(), &state)?;

    let session = state
        .terminals
        .get(&id)
        .ok_or_else(|| anyhow::anyhow!("no terminal with id {id}"))?;
    let revoked = state.revoked.clone();
    Ok(ws.on_upgrade(move |socket| attach(socket, session, revoked)))
}

/// Build the `{"t":"exit","code":<n|null>}` control frame, reading the child's real
/// exit status if it has been reaped. Falls back to `null` when the status isn't yet
/// available (e.g. PTY EOF observed a moment before the child is fully reaped).
fn exit_frame(session: &TerminalSession) -> Message {
    // The code the reader thread captured when it reaped the child (it does so
    // before waking sockets). Never reaped here: see `TerminalSession::exited`.
    let code = *lock(&session.exit_code);
    let json = match code {
        Some(c) => format!(r#"{{"t":"exit","code":{c}}}"#),
        None => r#"{"t":"exit","code":null}"#.to_string(),
    };
    Message::Text(json)
}

fn revoked_frame() -> Message {
    Message::Text(r#"{"t":"revoked"}"#.to_string())
}

/// Send history as one binary frame, marked by `{"t":"replay"}` before it.
async fn send_replay(socket: &mut WebSocket, bytes: Vec<u8>) -> bool {
    ws_send(socket, Message::Text(r#"{"t":"replay"}"#.to_string())).await
        && ws_send(socket, Message::Binary(bytes)).await
}

/// Block until a freshly spawned shell is ready for input: a settling delay,
/// then its startup output (banner, prompt) going quiet.
///
/// Windows is why this exists. cmd.exe and PSReadLine drain the console input
/// buffer while they initialise, so a startup command written into a shell that
/// has only just spawned is swallowed and the pane sits at an idle prompt — the
/// "startup command never ran" bug. Waiting for output to go quiet (rather than
/// sleeping a fixed interval) also covers a slow PowerShell profile; the floor
/// covers the ConPTY preamble, which arrives before the shell has printed
/// anything and would otherwise read as a prompt. Capped, so a shell that never
/// prints still gets its command.
fn wait_for_shell_prompt(session: &TerminalSession) {
    std::thread::sleep(STARTUP_FLOOR);

    let deadline = Instant::now() + STARTUP_TIMEOUT;
    let mut last_len = 0;
    let mut quiet = Duration::ZERO;
    while Instant::now() < deadline {
        let len = lock(&session.buffer).len();
        if len != last_len {
            last_len = len;
            quiet = Duration::ZERO;
        } else if len > 0 && quiet >= STARTUP_QUIET {
            return;
        } else {
            quiet += STARTUP_POLL;
        }
        std::thread::sleep(STARTUP_POLL);
    }
}

/// Terminate the shell AND its descendants, capturing the leader's exit code into
/// `session.exit_code` when it is reaped. The PTY slave calls `setsid()`, so the
/// child PID is its process-group id; signalling the GROUP reaps detached children
/// (a backgrounded `vite &`, language servers) that a single-PID kill would orphan.
///
/// Signal-BEFORE-reap is load-bearing: the group is signalled while the leader still
/// holds the pgid, so `killpg` never targets a freed (and possibly recycled) PID.
/// Best-effort; the SIGTERM→grace→SIGKILL
/// escalation blocks, so callers run it on a dedicated thread or the reader thread.
#[cfg(unix)]
fn terminate_process_group(session: &TerminalSession) {
    let child = lock(&session.child);
    // Reaped by an earlier call (the reader's EOF, then a kill): its pid is free.
    if session.reaped() {
        return;
    }
    let pgid = match child.process_id() {
        Some(pid) => pid as libc::pid_t,
        None => return,
    };
    // SIGHUP + SIGTERM the whole group FIRST — before any try_wait reaps the leader
    // and frees its PID. On a natural exit the leader is already a zombie (still
    // occupying the pgid), so this reaches surviving children without racing a reap.
    unsafe {
        libc::killpg(pgid, libc::SIGHUP);
        libc::killpg(pgid, libc::SIGTERM);
    }
    drop(child);
    // Wait briefly for graceful exit (reaping the leader for its real code), then
    // SIGKILL anything still alive, and reap that.
    if reap_within(session, Duration::from_millis(500)) {
        return;
    }
    unsafe {
        libc::killpg(pgid, libc::SIGKILL);
    }
    reap_within(session, Duration::from_millis(500));
}

/// Reap the shell, recording its exit code, if it exits within `wait`.
#[cfg(unix)]
fn reap_within(session: &TerminalSession, wait: Duration) -> bool {
    let deadline = Instant::now() + wait;
    loop {
        // Recorded under the child lock (order: child, then exit_code), so a
        // concurrent call sees the reap and doesn't signal the freed pid.
        let mut child = lock(&session.child);
        match child.try_wait() {
            Ok(Some(status)) => {
                lock(&session.exit_code).get_or_insert(status.exit_code() as i64);
                return true;
            }
            Ok(None) if Instant::now() < deadline => {
                drop(child);
                std::thread::sleep(Duration::from_millis(25));
            }
            _ => return false,
        }
    }
}

/// Whether `pid` (our child) has exited, without reaping it.
#[cfg(unix)]
fn peek_exited(pid: libc::pid_t) -> bool {
    let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
    let flags = libc::WEXITED | libc::WNOHANG | libc::WNOWAIT;
    let ok = unsafe { libc::waitid(libc::P_PID, pid as libc::id_t, &mut info, flags) } == 0;
    // WNOHANG with nothing to report leaves the zeroed `si_pid`.
    ok && unsafe { info.si_pid() } != 0
}

/// Poll until no process is left in `groups`, SIGKILLing stragglers after a
/// grace period. Safe after a leader is reaped: a pid is never reused while a
/// process group with that id still exists.
#[cfg(unix)]
fn wait_for_groups_exit(groups: &[libc::pid_t]) {
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        let alive: Vec<_> = groups
            .iter()
            .copied()
            .filter(|&g| unsafe { libc::killpg(g, 0) } == 0)
            .collect();
        if alive.is_empty() {
            return;
        }
        if Instant::now() >= deadline {
            for g in alive {
                unsafe {
                    libc::killpg(g, libc::SIGKILL);
                }
            }
            return;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

#[cfg(windows)]
fn terminate_process_group(session: &TerminalSession) {
    // taskkill /T terminates the PID and its whole descendant tree.
    let pid = lock(&session.child).process_id();
    match pid {
        Some(pid) => {
            let _ = workbench_core::shell::command("taskkill")
                .args(["/T", "/F", "/PID", &pid.to_string()])
                .output();
        }
        None => return,
    }
    session.exited();
}

async fn attach(
    mut socket: WebSocket,
    session: Arc<TerminalSession>,
    mut revoked: watch::Receiver<bool>,
) {
    // An upgrade that raced the listener stopping must not kick the live attacher.
    if *revoked.borrow_and_update() {
        ws_close(socket, Some(revoked_frame())).await;
        return;
    }

    // --- Single-attacher lease -------------------------------------------------
    // Subscribe to the kick channel BEFORE bumping the epoch. tokio's `watch` marks
    // the value present at subscribe time as "seen", so a receiver created AFTER our
    // own send could miss a concurrent later attacher's send and then block on
    // `changed()` forever — leaving the old socket attached and violating the
    // single-attacher invariant. Subscribing first guarantees we observe every send
    // that follows, including our own (filtered out in the `changed()` arm below).
    let mut epoch_rx = session.attacher_kick_tx.subscribe();
    // Fetch-add the epoch atomically. The NEW value is our ticket; the OLD value was
    // held by any previously attached client.
    let my_epoch = session.attacher_epoch.fetch_add(1, Ordering::SeqCst) + 1;
    // Notify any previously attached client so its `epoch_rx.changed()` fires and it
    // closes. The _epoch_rx_keeper receiver keeps the channel alive, so send() never
    // returns Err (it is a no-op only when there are zero receivers).
    let _ = session.attacher_kick_tx.send(my_epoch);

    // --- Scrollback replay -----------------------------------------------------
    // Subscribe and snapshot the scrollback under the same buffer lock the reader
    // holds when it appends+broadcasts. This makes the handoff atomic: output
    // produced during attach can't slip between the snapshot and the subscription
    // (which would drop it) nor land in both (which would duplicate it).
    let (replay, mut rx) = session.follow();

    // Replay scrollback so a resumed terminal shows its history. Sent even when
    // empty, so the client learns that this server marks its replays.
    if !send_replay(&mut socket, replay).await {
        return;
    }

    // Watch for shell-exit / kill so we close the socket instead of hanging: the
    // broadcast `tx` lives inside `session`, so `rx.recv()` can't see `Closed` here.
    let mut done_rx = session.done_tx.subscribe();
    if *done_rx.borrow_and_update() {
        // Already dead: history is replayed; send exit frame then close.
        ws_close(socket, Some(exit_frame(&session))).await;
        return;
    }

    // Input the writer's queue had no room for. While it's held the socket isn't
    // read, so a big paste into a shell that isn't reading pushes back on the
    // client instead of blocking this task (output, takeover and revoke still flow).
    let mut pending: Option<Vec<u8>> = None;
    let mut heartbeat = crate::state::Heartbeat::new();
    loop {
        tokio::select! {
            alive = heartbeat.due(pending.is_none()) => {
                if !alive || !ws_send(&mut socket, Message::Ping(Vec::new())).await {
                    return;
                }
            }
            // Epoch changed → our own send fires this once; a LATER attacher's send
            // means we've been displaced. The atomic is the source of truth.
            _ = epoch_rx.changed() => {
                if session.attacher_epoch.load(Ordering::SeqCst) == my_epoch {
                    // Our own epoch notification — we are still the current attacher.
                    continue;
                }
                // A newer client has attached; we are the old one. Send the takeover
                // control frame so the client knows it was displaced, then close the
                // socket. Do NOT kill the PTY — it keeps running for the new attacher.
                // Then a WS Close frame so the client can distinguish a clean kick
                // from a dropped connection.
                ws_close(socket, Some(Message::Text(r#"{"t":"takeover"}"#.to_string()))).await;
                return;
            }
            _ = crate::state::wait_revoked(&mut revoked) => {
                // The listener stopped (server mode off / token rotated): cut this
                // client off. The PTY keeps running for other listeners' clients.
                ws_close(socket, Some(revoked_frame())).await;
                return;
            }
            _ = done_rx.changed() => {
                // Shell exited or the session was killed → send exit frame (with the
                // child's real exit code when available) then close so the client
                // surfaces the end of the session instead of freezing.
                // Explicit close so the client sees a proper WS close frame.
                ws_close(socket, Some(exit_frame(&session))).await;
                return;
            }
            out = rx.recv() => {
                match out {
                    Ok(bytes) => {
                        if !ws_send(&mut socket, Message::Binary(bytes)).await {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        // Client fell behind and missed output; resync from the
                        // scrollback buffer (clear screen + replay) rather than
                        // leaving the terminal corrupted.
                        let (resync, fresh) = session.resync();
                        rx = fresh;
                        if !send_replay(&mut socket, resync).await {
                            break;
                        }
                        continue;
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            permit = session.input.reserve(), if pending.is_some() => {
                // An error means the writer is gone (the shell exited): drop it.
                // So is input held past a takeover: it's no longer ours to type.
                let current = session.attacher_epoch.load(Ordering::SeqCst) == my_epoch;
                if let (Ok(permit), Some(bytes), true) = (permit, pending.take(), current) {
                    permit.send(bytes);
                }
            }
            inbound = socket.recv(), if pending.is_none() => {
                heartbeat.heard();
                match inbound {
                    Some(Ok(Message::Text(t))) => {
                        // Only accept input from the current attacher (epoch guard).
                        if session.attacher_epoch.load(Ordering::SeqCst) != my_epoch {
                            // We've been superseded — our epoch_rx.changed() arm will
                            // fire shortly and clean up; ignore this input.
                        } else if let Ok(msg) = serde_json::from_str::<ClientMsg>(&t) {
                            match msg {
                                ClientMsg::Input { d } => pending = enqueue(&session, d.into_bytes()),
                                ClientMsg::Resize { c, r } => {
                                    let _ = lock(&session.master).resize(PtySize {
                                        rows: r,
                                        cols: c,
                                        pixel_width: 0,
                                        pixel_height: 0,
                                    });
                                }
                            }
                        }
                    }
                    Some(Ok(Message::Binary(b))) => {
                        // Only accept raw binary input from the current attacher.
                        if session.attacher_epoch.load(Ordering::SeqCst) == my_epoch {
                            pending = enqueue(&session, b);
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    _ => {}
                }
            }
        }
    }
    // Detach only — the shell keeps running so the session can be resumed.
}

impl TerminalSession {
    /// The scrollback and a live subscription, taken under the buffer lock the
    /// reader appends under, so each chunk is in exactly one of them.
    fn follow(&self) -> (Vec<u8>, broadcast::Receiver<Vec<u8>>) {
        let buffer = lock(&self.buffer);
        (replay_of(&buffer), self.tx.subscribe())
    }

    /// For a receiver that lagged: clear the screen and replay, on a fresh
    /// subscription (the old one would repeat what the replay holds).
    fn resync(&self) -> (Vec<u8>, broadcast::Receiver<Vec<u8>>) {
        let (replay, rx) = self.follow();
        ([b"\x1b[2J\x1b[H".as_slice(), &replay].concat(), rx)
    }

    /// The shell has exited. Unix only peeks: the zombie keeps its pid, and so
    /// its group id, ours until `terminate_process_group` has signalled the
    /// group and reaped it. Windows' process handle keeps its pid ours anyway.
    fn exited(&self) -> bool {
        #[cfg(unix)]
        {
            let child = lock(&self.child);
            self.reaped()
                || child
                    .process_id()
                    .is_some_and(|p| peek_exited(p as libc::pid_t))
        }
        #[cfg(windows)]
        {
            let mut child = lock(&self.child);
            match child.try_wait() {
                Ok(Some(status)) => {
                    lock(&self.exit_code).get_or_insert(status.exit_code() as i64);
                    true
                }
                _ => self.reaped(),
            }
        }
    }

    /// Reaped (its exit code recorded): never signal its pid again.
    fn reaped(&self) -> bool {
        lock(&self.exit_code).is_some()
    }
}

/// Scrollback to replay. Once the ring has dropped its oldest bytes it may
/// start mid-line (mid escape sequence or character), so it starts at the next.
fn replay_of(buffer: &VecDeque<u8>) -> Vec<u8> {
    let start = if buffer.len() >= BUFFER_CAP {
        buffer.iter().position(|&b| b == b'\n').map_or(0, |i| i + 1)
    } else {
        0
    };
    buffer.range(start..).copied().collect()
}

/// Queue input for the writer thread; hands it back when the queue is full.
fn enqueue(session: &TerminalSession, bytes: Vec<u8>) -> Option<Vec<u8>> {
    session.activity.input(&bytes);
    match session.input.try_send(bytes) {
        Err(mpsc::error::TrySendError::Full(bytes)) => Some(bytes),
        // Closed: the shell is gone and the socket is about to hear so.
        Ok(()) | Err(mpsc::error::TrySendError::Closed(_)) => None,
    }
}

/// Write a session's input on its own thread. The PTY master blocks once the
/// shell's input queue is full (a paste while a foreground job isn't reading),
/// and that must never hold a tokio worker, or several such panes stall the server.
/// Ends when the session (the only sender) is dropped or the PTY closes.
fn spawn_writer(mut writer: Box<dyn Write + Send>, mut rx: mpsc::Receiver<Vec<u8>>) {
    std::thread::spawn(move || {
        while let Some(bytes) = rx.blocking_recv() {
            if writer
                .write_all(&bytes)
                .and_then(|()| writer.flush())
                .is_err()
            {
                break;
            }
        }
    });
}

#[cfg(test)]
mod tests;
