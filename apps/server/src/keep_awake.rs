//! Keeps the host from idle-sleeping while an agent works, so a turn started
//! from the phone isn't cut short by the machine's sleep timer. A closed lid
//! or the user's own Sleep still sleeps it; the display may still turn off.
//!
//! The blocker is tied to this process: `caffeinate -w` and the inhibitor's
//! `tail --pid` end with it, and Windows drops a thread's request when the
//! thread ends, so a crash never leaves the machine unable to sleep.

use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Held this long after the last work: a Codex TUI's busy is only its recent
/// output, so a quiet build mid-turn would otherwise let the host sleep.
const LINGER: Duration = Duration::from_secs(120);
/// The setting is read again this often while held, so turning it off
/// applies even while work never stops.
const RECHECK: Duration = Duration::from_secs(30);

/// Released when dropped.
trait Hold: Send {
    /// Still blocking sleep; a helper that exited (refused, killed) isn't.
    fn alive(&mut self) -> bool;
}

pub struct KeepAwake {
    state: Mutex<Awake>,
    enabled: Box<dyn Fn() -> bool + Send + Sync>,
    acquire: Box<dyn Fn() -> Option<Box<dyn Hold>> + Send + Sync>,
}

#[derive(Default)]
struct Awake {
    hold: Option<Box<dyn Hold>>,
    last_work: Option<Instant>,
    /// The setting as last read, and when.
    setting: Option<(Instant, bool)>,
    /// The blocker failed: not tried again until the work stops.
    failed: bool,
}

impl KeepAwake {
    /// Follows the `keepAwakeWhileWorking` setting with the OS's own blocker.
    pub fn system() -> Self {
        Self {
            state: Mutex::default(),
            enabled: Box::new(|| {
                workbench_core::config::load_workbench_settings()
                    .map(|s| s.keep_awake_while_working)
                    .unwrap_or(true)
            }),
            acquire: Box::new(acquire),
        }
    }

    /// Called after every fold: whether any agent works now.
    pub fn update(&self, working: bool, now: Instant) {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if state.hold.as_mut().is_some_and(|h| !h.alive()) {
            state.hold = None;
            state.failed = true;
        }
        if working {
            state.last_work = Some(now);
        }
        let active = state
            .last_work
            .is_some_and(|at| now.duration_since(at) < LINGER);
        if !active {
            state.hold = None;
            state.failed = false;
            state.setting = None;
            return;
        }
        let enabled = match state.setting {
            Some((at, on)) if now.duration_since(at) < RECHECK => on,
            _ => {
                let on = (self.enabled)();
                state.setting = Some((now, on));
                on
            }
        };
        if !enabled {
            state.hold = None;
        } else if state.hold.is_none() && !state.failed {
            state.hold = (self.acquire)();
            state.failed = state.hold.is_none();
        }
    }

    /// Nothing can be working (no panes): let the host sleep now.
    pub fn release(&self) {
        *self.state.lock().unwrap_or_else(|e| e.into_inner()) = Awake::default();
    }

    pub fn held(&self) -> bool {
        let state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        state.hold.is_some()
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
struct Child(std::process::Child);

#[cfg(any(target_os = "macos", target_os = "linux"))]
impl Hold for Child {
    /// Never reads its output: a helper's own child (`tail`) may hold the pipe
    /// open after it died, and this runs on the workspace publisher. Never
    /// reaps it either (`WNOWAIT`): until `Drop` kills its group, the zombie
    /// keeps its pid, so that group id can't go to another process.
    fn alive(&mut self) -> bool {
        // SAFETY: zeroed `siginfo_t` is valid; waitid only writes into it.
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        let flags = libc::WEXITED | libc::WNOHANG | libc::WNOWAIT;
        let id = self.0.id() as libc::id_t;
        if unsafe { libc::waitid(libc::P_PID, id, &mut info, flags) } != 0 {
            let e = std::io::Error::last_os_error();
            tracing::warn!("keep awake: can't check the sleep blocker: {e}");
            return false;
        }
        // SAFETY: filled in by waitid; 0 means the child hasn't exited.
        if unsafe { info.si_pid() } == 0 {
            return true;
        }
        tracing::warn!("keep awake: the sleep blocker exited");
        false
    }
}

/// The whole group: a helper's `tail` would otherwise outlive it.
#[cfg(any(target_os = "macos", target_os = "linux"))]
impl Drop for Child {
    fn drop(&mut self) {
        // SAFETY: signals the group `spawn` made for this child alone; its
        // leader is unreaped until the `wait` below, so the id is still ours.
        unsafe { libc::killpg(self.0.id() as libc::pid_t, libc::SIGKILL) };
        let _ = self.0.wait();
    }
}

/// In its own process group (`posix_spawnattr_setpgroup`, no fork), so its
/// release reaches everything it started.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn spawn(mut cmd: std::process::Command) -> Option<Box<dyn Hold>> {
    use std::os::unix::process::CommandExt;
    use std::process::Stdio;
    match cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
    {
        Ok(child) => Some(Box::new(Child(child))),
        Err(e) => {
            tracing::warn!("keep awake: couldn't start the sleep blocker: {e}");
            None
        }
    }
}

#[cfg(target_os = "macos")]
fn acquire() -> Option<Box<dyn Hold>> {
    let mut cmd = workbench_core::shell::command("/usr/bin/caffeinate");
    cmd.args(["-i", "-w", &std::process::id().to_string()]);
    spawn(cmd)
}

/// logind's `idle` lock, which it grants any user (a service outside a login
/// session included) and which leaves an explicit suspend alone; plus, in a
/// GNOME session, GNOME's `suspend` one, since its suspend timer doesn't ask
/// logind. Never GNOME's `idle`: that would also stop the screen locking.
#[cfg(target_os = "linux")]
fn acquire() -> Option<Box<dyn Hold>> {
    /// Either one blocks sleep on its own: a host may refuse one and grant the other.
    struct Linux(Vec<Box<dyn Hold>>);
    impl Hold for Linux {
        fn alive(&mut self) -> bool {
            self.0.retain_mut(|h| h.alive());
            !self.0.is_empty()
        }
    }
    let pid = std::process::id().to_string();
    let until_exit = ["tail", "--pid", pid.as_str(), "-f", "/dev/null"];
    let mut logind = workbench_core::shell::tool("systemd-inhibit");
    logind
        .args([
            "--what=idle",
            "--who=Workbench",
            "--why=An agent is working",
            "--mode=block",
        ])
        .args(until_exit);
    let logind = spawn(logind);
    let gnome = workbench_core::paths::find_on_path(&["gnome-session-inhibit"]).and_then(|bin| {
        let mut cmd = workbench_core::shell::command(bin);
        cmd.args([
            "--inhibit",
            "suspend",
            "--app-id",
            "Workbench",
            "--reason",
            "An agent is working",
        ])
        .args(until_exit);
        spawn(cmd)
    });
    let holds: Vec<_> = logind.into_iter().chain(gnome).collect();
    (!holds.is_empty()).then(|| Box::new(Linux(holds)) as Box<dyn Hold>)
}

#[cfg(windows)]
fn acquire() -> Option<Box<dyn Hold>> {
    use windows_sys::Win32::System::Power::{
        SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED,
    };
    struct Thread(std::sync::mpsc::Sender<()>);
    impl Hold for Thread {
        fn alive(&mut self) -> bool {
            true
        }
    }
    impl Drop for Thread {
        fn drop(&mut self) {
            let _ = self.0.send(());
        }
    }
    // The request belongs to the thread that made it: park one until released.
    let (release, released) = std::sync::mpsc::channel::<()>();
    let started = std::thread::Builder::new()
        .name("keep-awake".into())
        .spawn(move || {
            // SAFETY: plain Win32 calls with flag constants; no pointers.
            unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) };
            let _ = released.recv();
            unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
        });
    match started {
        Ok(_) => Some(Box::new(Thread(release))),
        Err(e) => {
            tracing::warn!("keep awake: couldn't start its thread: {e}");
            None
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn acquire() -> Option<Box<dyn Hold>> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::Arc;

    struct Fake {
        live: Arc<AtomicUsize>,
        dead: Arc<AtomicBool>,
    }
    impl Hold for Fake {
        fn alive(&mut self) -> bool {
            !self.dead.load(Ordering::SeqCst)
        }
    }
    impl Drop for Fake {
        fn drop(&mut self) {
            self.live.fetch_sub(1, Ordering::SeqCst);
        }
    }

    struct Rig {
        awake: KeepAwake,
        live: Arc<AtomicUsize>,
        spawned: Arc<AtomicUsize>,
        on: Arc<AtomicBool>,
        dead: Arc<AtomicBool>,
        t0: Instant,
    }

    impl Rig {
        fn new(enabled: bool) -> Self {
            let live = Arc::new(AtomicUsize::new(0));
            let spawned = Arc::new(AtomicUsize::new(0));
            let on = Arc::new(AtomicBool::new(enabled));
            let dead = Arc::new(AtomicBool::new(false));
            let (l, s, o, d) = (live.clone(), spawned.clone(), on.clone(), dead.clone());
            let awake = KeepAwake {
                state: Mutex::default(),
                enabled: Box::new(move || o.load(Ordering::SeqCst)),
                acquire: Box::new(move || {
                    l.fetch_add(1, Ordering::SeqCst);
                    s.fetch_add(1, Ordering::SeqCst);
                    Some(Box::new(Fake {
                        live: l.clone(),
                        dead: d.clone(),
                    }))
                }),
            };
            Self {
                awake,
                live,
                spawned,
                on,
                dead,
                t0: Instant::now(),
            }
        }

        fn at(&self, secs: u64, working: bool) {
            self.awake
                .update(working, self.t0 + Duration::from_secs(secs));
        }

        fn live(&self) -> usize {
            self.live.load(Ordering::SeqCst)
        }
    }

    #[test]
    fn holds_one_blocker_while_working_and_lingers_after() {
        let rig = Rig::new(true);
        rig.at(0, true);
        rig.at(1, true);
        assert_eq!(rig.live(), 1);
        rig.at(60, false);
        assert!(rig.awake.held(), "a quiet stretch keeps it");
        rig.at(121, false);
        assert_eq!(rig.live(), 0);
        assert!(!rig.awake.held());
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn a_helper_dies_with_its_children_and_its_exit_is_seen() {
        let dir = tempfile::tempdir().unwrap();
        let pid_file = dir.path().join("pid");
        let mut cmd = workbench_core::shell::command("/bin/sh");
        cmd.arg("-c")
            .arg(r#"sleep 30 & echo $! > "$0"; wait"#)
            .arg(&pid_file);
        let mut hold = spawn(cmd).unwrap();
        let child: libc::pid_t = (0..100)
            .find_map(|_| {
                std::thread::sleep(Duration::from_millis(20));
                std::fs::read_to_string(&pid_file).ok()?.trim().parse().ok()
            })
            .unwrap();
        assert!(hold.alive());
        drop(hold);
        // SAFETY: signal 0 only checks the pid exists.
        let gone = (0..100).any(|_| {
            std::thread::sleep(Duration::from_millis(20));
            (unsafe { libc::kill(child, 0) }) != 0
        });
        assert!(gone, "the helper's child outlived its release");

        let mut done = spawn(workbench_core::shell::command("/usr/bin/true")).unwrap();
        let exited = (0..100).any(|_| {
            std::thread::sleep(Duration::from_millis(20));
            !done.alive()
        });
        assert!(exited);
    }

    #[test]
    fn release_drops_it_at_once() {
        let rig = Rig::new(true);
        rig.at(0, true);
        rig.awake.release();
        assert_eq!(rig.live(), 0);
        rig.at(1, true);
        assert_eq!(rig.live(), 1, "the next work takes it again");
    }

    #[test]
    fn does_nothing_when_the_setting_is_off() {
        let rig = Rig::new(false);
        rig.at(0, true);
        assert_eq!(rig.live(), 0);
    }

    #[test]
    fn turning_the_setting_off_releases_it_while_work_goes_on() {
        let rig = Rig::new(true);
        rig.at(0, true);
        rig.on.store(false, Ordering::SeqCst);
        rig.at(10, true);
        assert_eq!(rig.live(), 1, "read at most every RECHECK");
        rig.at(31, true);
        assert_eq!(rig.live(), 0);
        rig.on.store(true, Ordering::SeqCst);
        rig.at(62, true);
        assert_eq!(rig.live(), 1);
    }

    #[test]
    fn a_blocker_that_dies_is_not_respawned_until_the_work_stops() {
        let rig = Rig::new(true);
        rig.at(0, true);
        rig.dead.store(true, Ordering::SeqCst);
        rig.at(1, true);
        rig.at(2, true);
        assert!(!rig.awake.held());
        assert_eq!(rig.spawned.load(Ordering::SeqCst), 1);
        rig.dead.store(false, Ordering::SeqCst);
        rig.at(200, false);
        rig.at(201, true);
        assert_eq!(rig.spawned.load(Ordering::SeqCst), 2);
        assert!(rig.awake.held());
    }
}
