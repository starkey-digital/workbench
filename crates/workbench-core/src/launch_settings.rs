//! One Claude launch's own `--settings` file, the channel the worker tools'
//! key reaches that `claude` by. The terminal's shell, its rc files and
//! anything they started (direnv, a watcher) run before the file exists and
//! never learn its name: only the command typed for `claude` carries it. Claude
//! puts the key in its own environment (the file's `env`); the plugin takes it
//! out before any tool can run (`plugins/workbench/hooks/workers.ts`), and the
//! server rewrites the file without it as the plugin claims it ([`spend`]).

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use anyhow::{Context, Result};
use serde_json::{json, Value};

use crate::paths;

/// The variable the key reaches `claude` in.
pub const TOOLS_KEY_ENV: &str = "WORKBENCH_TOOLS_KEY";

/// A file this old belongs to a `claude` long gone (or a launch that failed).
const STALE: Duration = Duration::from_secs(30 * 24 * 60 * 60);

fn dir() -> PathBuf {
    paths::workbench_config_dir().join("claude-launch")
}

/// The settings a launch carries besides the key: the published plugin off
/// when built from source ([`crate::claude_plugin::turns_published_off`]).
fn base(dev: bool) -> Value {
    if dev {
        crate::claude_plugin::DEV_SETTINGS.clone()
    } else {
        json!({})
    }
}

/// Write a launch's file, readable by this user only, under a name nobody
/// can guess, and return its path for `claude --settings`.
pub fn write(dev: bool, tools_key: &str) -> Result<PathBuf> {
    let dir = dir();
    fs::create_dir_all(&dir).with_context(|| format!("couldn't create {}", dir.display()))?;
    restrict(&dir, 0o700);
    purge(&dir);
    let mut settings = base(dev);
    settings["env"] = json!({ TOOLS_KEY_ENV: tools_key });
    let path = dir.join(format!("{}.json", crate::token::generate()?));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options
        .open(&path)
        .with_context(|| format!("couldn't create {}", path.display()))?;
    file.write_all(settings.to_string().as_bytes())?;
    Ok(path)
}

/// The key was claimed (or given up): the file keeps only what the running
/// `claude` still needs, since Claude Code re-reads a settings file that changes.
pub fn spend(path: &Path, dev: bool) {
    if let Err(e) = paths::atomic_write(path, &base(dev).to_string()) {
        log::warn!(
            "[launch_settings] couldn't rewrite {}: {e:#}",
            path.display()
        );
    }
}

/// A launch's file until a grant holds it: a launch that fails first spends
/// it, so no key is left on disk with nothing to spend it (and a `claude` that
/// still starts finds its file).
pub struct Unclaimed(Option<(PathBuf, bool)>);

impl Unclaimed {
    pub fn new(file: Option<(PathBuf, bool)>) -> Self {
        Self(file)
    }

    /// A grant holds the file now, and spends it.
    pub fn granted(mut self) {
        self.0 = None;
    }
}

impl Drop for Unclaimed {
    fn drop(&mut self) {
        if let Some((path, dev)) = self.0.take() {
            spend(&path, dev);
        }
    }
}

/// Drop the files of launches long over.
fn purge(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .is_ok_and(|at| now.duration_since(at).unwrap_or_default() > STALE);
        if old {
            let _ = fs::remove_file(entry.path());
        }
    }
}

#[cfg(unix)]
fn restrict(path: &Path, mode: u32) {
    use std::os::unix::fs::PermissionsExt;
    if let Err(e) = fs::set_permissions(path, fs::Permissions::from_mode(mode)) {
        log::warn!(
            "[launch_settings] couldn't restrict {}: {e}",
            path.display()
        );
    }
}

#[cfg(not(unix))]
fn restrict(_path: &Path, _mode: u32) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_launch_file_holds_the_key_until_spent_and_is_private() {
        let _guard = crate::paths::test_config_dir();
        let path = write(true, "k3y").unwrap();
        let read =
            |p: &Path| serde_json::from_str::<Value>(&fs::read_to_string(p).unwrap()).unwrap();
        let held = read(&path);
        assert_eq!(held["env"][TOOLS_KEY_ENV], "k3y");
        assert_eq!(held["enabledPlugins"]["workbench@workbench"], false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
            assert_eq!(
                fs::metadata(dir()).unwrap().permissions().mode() & 0o777,
                0o700
            );
        }
        assert_ne!(
            path,
            write(false, "k3y").unwrap(),
            "a name of its own per launch"
        );

        spend(&path, true);
        let spent = read(&path);
        assert!(spent.get("env").is_none());
        assert_eq!(
            spent["enabledPlugins"]["workbench@workbench"], false,
            "the plugin stays off"
        );

        let granted = write(false, "k3y").unwrap();
        Unclaimed::new(Some((granted.clone(), false))).granted();
        assert_eq!(
            read(&granted)["env"][TOOLS_KEY_ENV],
            "k3y",
            "its grant spends it"
        );
        drop(Unclaimed::new(Some((granted.clone(), false))));
        assert!(
            read(&granted).get("env").is_none(),
            "a launch that failed first"
        );
    }
}
