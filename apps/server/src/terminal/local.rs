//! What runs beside the WebSocket attach: output activity (a pane's busy), and
//! an in-process view of a terminal for a renderer in this process (the
//! desktop's native macOS views), which sees the same PTY a socket would.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Instant;

use portable_pty::PtySize;
use tokio::sync::{broadcast, watch};

use super::{lock, TerminalManager, TerminalSession};

/// Output this soon after input is its echo, or a redraw it caused.
const ECHO_MS: u64 = 300;
/// Busy until output has been quiet this long.
const QUIET_MS: u64 = 1500;
/// A TUI turn closes after this long without output: a working Codex redraws
/// its elapsed-time status every second, so this is a turn that ended without
/// a `notify` (a crash, `/quit`, a host without the notify bridge).
const TURN_CAP_MS: u64 = 5 * 60 * 1000;

/// Monotonic, so a clock stepped back (NTP, a wake) can't hold a pane busy.
/// Counted from an hour in, so 0 still means never and a test can step back.
fn now_ms() -> u64 {
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_millis() as u64 + 3_600_000
}

#[derive(Default)]
pub(super) struct Activity {
    output: AtomicU64,
    input: AtomicU64,
    /// The last Enter typed: a TUI's turn starts there.
    submitted: AtomicU64,
    /// The TUI said its turn ended (Codex's `notify`).
    turn_ended: AtomicU64,
}

impl Activity {
    pub(super) fn input(&self, bytes: &[u8]) {
        let now = now_ms();
        self.input.store(now, Ordering::Relaxed);
        if bytes.contains(&b'\r') {
            self.submitted.store(now, Ordering::Relaxed);
        }
        // Esc alone (not a key's escape sequence) or Ctrl-C interrupts a turn.
        if bytes == b"\x1b" || bytes.contains(&0x03) {
            self.turn_ended.store(now, Ordering::Relaxed);
        }
    }

    pub(super) fn submit(&self) {
        self.submitted.store(now_ms(), Ordering::Relaxed);
    }

    pub(super) fn turn_ended(&self) {
        self.turn_ended.store(now_ms(), Ordering::Relaxed);
    }

    /// Enter (or a launch prompt) since the TUI last ended a turn, and the TUI
    /// answered with more than its echo: it may still be working while its
    /// output is quiet (a build that prints nothing for minutes). An Enter on
    /// an empty prompt or a menu draws nothing after the echo, so opens none.
    pub(super) fn turn_open(&self) -> bool {
        self.expire(now_ms());
        let submitted = self.submitted.load(Ordering::Relaxed);
        submitted > self.turn_ended.load(Ordering::Relaxed)
            && self.output.load(Ordering::Relaxed) > submitted
    }

    /// A submit quiet for [`TURN_CAP_MS`] ends there, before any newer output
    /// is stored, so a later redraw (a resize) can't revive it. It ends that
    /// submit only: a newer one can still open a turn.
    fn expire(&self, now: u64) {
        let submitted = self.submitted.load(Ordering::Relaxed);
        if submitted <= self.turn_ended.load(Ordering::Relaxed) {
            return;
        }
        let last = submitted.max(self.output.load(Ordering::Relaxed));
        if now.saturating_sub(last) >= TURN_CAP_MS {
            self.turn_ended.fetch_max(submitted, Ordering::Relaxed);
        }
    }

    pub(super) fn output(&self) {
        let now = now_ms();
        if now.saturating_sub(self.input.load(Ordering::Relaxed)) > ECHO_MS {
            self.expire(now);
            self.output.store(now, Ordering::Relaxed);
        }
    }

    pub(super) fn busy(&self) -> bool {
        let last = self.output.load(Ordering::Relaxed);
        last != 0 && now_ms().saturating_sub(last) < QUIET_MS
    }
}

/// A terminal seen from this process: its scrollback, then its live output
/// until `done` flips.
pub struct Tap {
    pub replay: Vec<u8>,
    pub output: broadcast::Receiver<Vec<u8>>,
    pub done: watch::Receiver<bool>,
    session: Arc<TerminalSession>,
}

impl Tap {
    /// The shell's exit code, once it has one.
    pub fn exit_code(&self) -> Option<i64> {
        *lock(&self.session.exit_code)
    }

    /// After `output` lagged: what to show instead (clear screen, scrollback),
    /// following on from a fresh subscription.
    pub fn resync(&mut self) -> Vec<u8> {
        let (resync, output) = self.session.resync();
        self.output = output;
        resync
    }
}

impl TerminalManager {
    /// Follow a terminal's output, as a socket attach does but without taking
    /// the single-attacher lease: the view and a remote client both see it.
    pub fn tap(&self, id: &str) -> Option<Tap> {
        let session = self.get(id)?;
        let (replay, output) = session.follow();
        let done = session.done_tx.subscribe();
        Some(Tap {
            replay,
            output,
            done,
            session,
        })
    }

    /// Type into a terminal, waiting for room in its input queue. Blocking:
    /// never call it from an async task. `false` once it's gone.
    pub fn write(&self, id: &str, bytes: Vec<u8>) -> bool {
        let Some(session) = self.get(id) else {
            return false;
        };
        session.activity.input(&bytes);
        session.input.blocking_send(bytes).is_ok()
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> anyhow::Result<()> {
        let session = self
            .get(id)
            .ok_or_else(|| anyhow::anyhow!("no terminal with id {id}"))?;
        let size = PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        };
        let resized = lock(&session.master).resize(size);
        resized
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `ms` before now on the activity clock.
    fn ago(ms: u64) -> u64 {
        now_ms() - ms
    }

    /// A turn submitted 5s ago that has answered since.
    fn answered() -> Activity {
        let a = Activity::default();
        a.submitted.store(ago(5000), Ordering::Relaxed);
        a.output.store(ago(1000), Ordering::Relaxed);
        a
    }

    #[test]
    fn a_tui_turn_runs_from_an_answered_enter_to_its_end() {
        let a = Activity::default();
        a.output();
        assert!(!a.turn_open(), "output alone starts no turn");
        a.input(b"fix it");
        assert_eq!(
            a.submitted.load(Ordering::Relaxed),
            0,
            "typing isn't sending"
        );
        a.input(b"\r");
        assert!(!a.turn_open(), "nothing past the echo yet: an empty Enter");
        let a = answered();
        assert!(a.turn_open());
        a.turn_ended();
        assert!(!a.turn_open());
    }

    #[test]
    fn esc_or_ctrl_c_ends_a_turn_but_an_arrow_key_does_not() {
        let a = answered();
        a.input(b"\x1b[A");
        assert!(a.turn_open(), "an arrow key is no interrupt");
        a.input(b"\x1b");
        assert!(!a.turn_open());
        let b = answered();
        b.input(&[0x03]);
        assert!(!b.turn_open());
    }

    #[test]
    fn a_quiet_turn_expires_and_a_redraw_does_not_revive_it() {
        let a = Activity::default();
        a.submitted
            .store(ago(TURN_CAP_MS + 2000), Ordering::Relaxed);
        a.output.store(ago(TURN_CAP_MS + 1000), Ordering::Relaxed);
        // The redraw lands before anyone asked whether the turn is open.
        a.output();
        assert!(!a.turn_open(), "a resize's redraw is no new submit");
        a.submitted.store(ago(1000), Ordering::Relaxed);
        a.output.store(ago(500), Ordering::Relaxed);
        assert!(a.turn_open(), "a newer submit still opens one");
    }

    #[test]
    fn an_old_unanswered_enter_is_not_answered_by_a_redraw() {
        let a = Activity::default();
        a.submitted
            .store(ago(TURN_CAP_MS + 1000), Ordering::Relaxed);
        a.output();
        assert!(!a.turn_open());
    }

    #[test]
    fn a_launch_prompt_opens_a_turn() {
        let a = Activity::default();
        a.submit();
        assert!(a.submitted.load(Ordering::Relaxed) > 0);
        a.submitted.store(ago(1000), Ordering::Relaxed);
        a.output.store(ago(500), Ordering::Relaxed);
        assert!(a.turn_open());
    }

    #[test]
    fn echo_is_not_activity() {
        let a = Activity::default();
        assert!(!a.busy());
        a.input(b"x");
        a.output();
        assert!(!a.busy(), "output right after a keystroke is its echo");
        a.input.store(now_ms() - 2 * ECHO_MS, Ordering::Relaxed);
        a.output();
        assert!(a.busy());
        a.output.store(now_ms() - 2 * QUIET_MS, Ordering::Relaxed);
        assert!(!a.busy(), "quiet again");
    }
}
