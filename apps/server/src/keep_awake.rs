//! Keeps the host from idle-sleeping while an agent works, so a turn started
//! from the phone isn't cut short by the machine's sleep timer. A closed lid
//! or the user's own Sleep still sleeps it; the display may still turn off.
//!
//! The blocker is tied to this process: `caffeinate -w` and the inhibitor's
//! `tail --pid` end with it, and Windows drops a thread's request when the
//! thread ends, so a crash never leaves the machine unable to sleep.

use std::sync::Mutex;

/// Released when dropped.
type Hold = Box<dyn Send>;

pub struct KeepAwake {
    state: Mutex<Awake>,
    enabled: Box<dyn Fn() -> bool + Send + Sync>,
    acquire: Box<dyn Fn() -> Option<Hold> + Send + Sync>,
}

#[derive(Default)]
struct Awake {
    working: bool,
    hold: Option<Hold>,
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

    /// Something works or nothing does. Only a change does anything, so the
    /// setting is read once per change: it applies from the next turn on.
    pub fn set_working(&self, working: bool) {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if state.working == working {
            return;
        }
        state.working = working;
        state.hold = if working && (self.enabled)() {
            (self.acquire)()
        } else {
            None
        };
    }

    pub fn held(&self) -> bool {
        let state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        state.hold.is_some()
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
struct Child(std::process::Child);

#[cfg(any(target_os = "macos", target_os = "linux"))]
impl Drop for Child {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn spawn(mut cmd: std::process::Command) -> Option<Hold> {
    use std::process::Stdio;
    match cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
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
fn acquire() -> Option<Hold> {
    let mut cmd = workbench_core::shell::command("/usr/bin/caffeinate");
    cmd.args(["-i", "-w", &std::process::id().to_string()]);
    spawn(cmd)
}

#[cfg(target_os = "linux")]
fn acquire() -> Option<Hold> {
    let mut cmd = workbench_core::shell::tool("systemd-inhibit");
    cmd.args([
        "--what=idle:sleep",
        "--who=Workbench",
        "--why=An agent is working",
        "--mode=block",
        "tail",
        "--pid",
        &std::process::id().to_string(),
        "-f",
        "/dev/null",
    ]);
    spawn(cmd)
}

#[cfg(windows)]
fn acquire() -> Option<Hold> {
    use windows_sys::Win32::System::Power::{
        SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED,
    };
    struct Thread(std::sync::mpsc::Sender<()>);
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
            // SAFETY: plain Win32 call with flag constants; no pointers.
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
fn acquire() -> Option<Hold> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::Arc;

    struct Counted(Arc<AtomicUsize>);
    impl Drop for Counted {
        fn drop(&mut self) {
            self.0.fetch_sub(1, Ordering::SeqCst);
        }
    }

    fn fake(enabled: bool) -> (KeepAwake, Arc<AtomicUsize>, Arc<AtomicBool>) {
        let live = Arc::new(AtomicUsize::new(0));
        let on = Arc::new(AtomicBool::new(enabled));
        let (l, o) = (live.clone(), on.clone());
        let awake = KeepAwake {
            state: Mutex::default(),
            enabled: Box::new(move || o.load(Ordering::SeqCst)),
            acquire: Box::new(move || {
                l.fetch_add(1, Ordering::SeqCst);
                Some(Box::new(Counted(l.clone())))
            }),
        };
        (awake, live, on)
    }

    #[test]
    fn holds_one_blocker_while_working_and_releases_it_when_idle() {
        let (awake, live, _) = fake(true);
        awake.set_working(true);
        awake.set_working(true);
        assert_eq!(live.load(Ordering::SeqCst), 1);
        assert!(awake.held());
        awake.set_working(false);
        assert_eq!(live.load(Ordering::SeqCst), 0);
        assert!(!awake.held());
    }

    #[test]
    fn does_nothing_when_the_setting_is_off() {
        let (awake, live, _) = fake(false);
        awake.set_working(true);
        assert_eq!(live.load(Ordering::SeqCst), 0);
        assert!(!awake.held());
    }

    #[test]
    fn reads_the_setting_again_at_the_next_turn() {
        let (awake, live, on) = fake(false);
        awake.set_working(true);
        on.store(true, Ordering::SeqCst);
        awake.set_working(true);
        assert_eq!(live.load(Ordering::SeqCst), 0);
        awake.set_working(false);
        awake.set_working(true);
        assert_eq!(live.load(Ordering::SeqCst), 1);
    }
}
