//! What runs beside the WebSocket attach: output activity (a pane's busy), and
//! an in-process view of a terminal for a renderer in this process (the
//! desktop's native macOS views), which sees the same PTY a socket would.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

use portable_pty::PtySize;
use tokio::sync::{broadcast, watch};

use super::{lock, TerminalManager, TerminalSession};

/// Output this soon after input is its echo, or a redraw it caused.
const ECHO_MS: u64 = 300;
/// Busy until output has been quiet this long.
const QUIET_MS: u64 = 1500;
/// A TUI turn closes after this long without output: it ended without a
/// `notify` (an interrupt, a crash, `/quit`, a host without the notify
/// bridge). Long, because a TUI may print nothing while it works (Codex with
/// `tui.animations` off, from any config layer): better a host awake for
/// nothing than one asleep mid-turn.
const TURN_CAP_MS: u64 = 30 * 60 * 1000;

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
    /// When the TUI's open turn was submitted (an Enter typed, or its launch
    /// prompt); `None` once it ended (its `notify`, or [`TURN_CAP_MS`] quiet).
    turn: Mutex<Option<u64>>,
}

impl Activity {
    pub(super) fn input(&self, bytes: &[u8]) {
        let now = now_ms();
        self.input.store(now, Ordering::Relaxed);
        // No key ends a turn here: Esc and Ctrl-C may only clear a draft or
        // close a menu. An interrupted turn stops redrawing and expires.
        if bytes.contains(&b'\r') {
            // A turn the TUI already answered stays open from where it began;
            // an Enter mid-turn (an empty composer) must not reset it.
            let mut turn = lock(&self.turn);
            self.expire(&mut turn, now);
            let output = self.output.load(Ordering::Relaxed);
            if !turn.is_some_and(|at| output > at) {
                *turn = Some(now);
            }
        }
    }

    pub(super) fn submit(&self) {
        *lock(&self.turn) = Some(now_ms());
    }

    pub(super) fn turn_ended(&self) {
        *lock(&self.turn) = None;
    }

    /// Enter (or a launch prompt) since the TUI last ended a turn, and the TUI
    /// answered with more than its echo: it may still be working while its
    /// output is quiet (a build that prints nothing for minutes). An Enter on
    /// an empty prompt or a menu draws nothing after the echo, so opens none.
    pub(super) fn turn_open(&self) -> bool {
        let mut turn = lock(&self.turn);
        self.expire(&mut turn, now_ms());
        turn.is_some_and(|at| self.output.load(Ordering::Relaxed) > at)
    }

    /// A submit quiet for [`TURN_CAP_MS`] ends, checked before newer output is
    /// stored, so a later redraw (a resize) can't revive it.
    fn expire(&self, turn: &mut Option<u64>, now: u64) {
        if let Some(at) = *turn {
            let last = at.max(self.output.load(Ordering::Relaxed));
            if now.saturating_sub(last) >= TURN_CAP_MS {
                *turn = None;
            }
        }
    }

    pub(super) fn output(&self) {
        let now = now_ms();
        if now.saturating_sub(self.input.load(Ordering::Relaxed)) > ECHO_MS {
            let mut turn = lock(&self.turn);
            self.expire(&mut turn, now);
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

    /// A turn submitted `submitted` ms ago whose last output was `output` ms ago.
    fn turn(submitted: u64, output: u64) -> Activity {
        let a = Activity::default();
        *lock(&a.turn) = Some(ago(submitted));
        a.output.store(ago(output), Ordering::Relaxed);
        a
    }

    #[test]
    fn a_tui_turn_runs_from_an_answered_enter_to_its_end() {
        let a = Activity::default();
        a.output();
        assert!(!a.turn_open(), "output alone starts no turn");
        a.input(b"fix it");
        assert!(lock(&a.turn).is_none(), "typing isn't sending");
        a.input(b"\r");
        assert!(!a.turn_open(), "nothing past the echo yet: an empty Enter");
        let a = turn(5000, 1000);
        assert!(a.turn_open());
        a.turn_ended();
        assert!(!a.turn_open());
    }

    #[test]
    fn enter_mid_turn_keeps_it_open() {
        let a = turn(5000, 1000);
        a.input(b"\r");
        assert!(a.turn_open());
    }

    #[test]
    fn enter_after_an_expired_turn_starts_a_new_one() {
        let a = turn(TURN_CAP_MS + 2000, TURN_CAP_MS + 1000);
        a.input(b"\r");
        assert!(lock(&a.turn).is_some_and(|at| at > ago(1000)));
    }

    #[test]
    fn no_key_ends_a_turn() {
        let a = turn(5000, 1000);
        a.input(b"\x1b");
        a.input(&[0x03]);
        assert!(a.turn_open(), "Esc or Ctrl-C may only clear a draft");
    }

    #[test]
    fn a_quiet_turn_expires_and_a_redraw_does_not_revive_it() {
        let a = turn(TURN_CAP_MS + 2000, TURN_CAP_MS + 1000);
        // The redraw lands before anyone asked whether the turn is open.
        a.output();
        assert!(!a.turn_open(), "a resize's redraw is no new submit");
    }

    #[test]
    fn an_old_unanswered_enter_is_not_answered_by_a_redraw() {
        let a = Activity::default();
        *lock(&a.turn) = Some(ago(TURN_CAP_MS + 1000));
        a.output();
        assert!(!a.turn_open());
    }

    #[test]
    fn a_launch_prompt_opens_a_turn() {
        let a = Activity::default();
        a.submit();
        assert!(lock(&a.turn).is_some());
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
