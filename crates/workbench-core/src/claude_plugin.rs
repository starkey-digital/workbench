//! The `workbench` Claude Code plugin (`plugins/workbench`) reports session
//! activity to the desktop's hook bridge and makes a terminal `claude` a chat.
//!
//! A released Workbench runs the plugin published with it (`published`: this
//! repo's marketplace at the release's `plugin-v<version>` tag, installed by
//! Workbench, or at the `release` branch, listed by an organization) and
//! launches Claude only with the version it was released with.
//! A build from source (`plugin.json` at [`DEV_VERSION`]) loads its embedded
//! copy into every process it starts through `CLAUDE_CODE_PLUGIN_DIRS`.

mod published;

use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use anyhow::Result;
use serde_json::Value;

use crate::paths;

pub const PLUGIN_DIRS_ENV: &str = "CLAUDE_CODE_PLUGIN_DIRS";

const FILES: &[(&str, &str)] = &[
    (
        ".claude-plugin/plugin.json",
        include_str!("../../../plugins/workbench/.claude-plugin/plugin.json"),
    ),
    (
        "hooks/hooks.json",
        include_str!("../../../plugins/workbench/hooks/hooks.json"),
    ),
    (
        "types/workbench.d.ts",
        include_str!("../../../plugins/workbench/types/workbench.d.ts"),
    ),
    (
        "hooks/register.ts",
        include_str!("../../../plugins/workbench/hooks/register.ts"),
    ),
    (
        "hooks/chat.ts",
        include_str!("../../../plugins/workbench/hooks/chat.ts"),
    ),
    (
        "hooks/bridge.ts",
        include_str!("../../../plugins/workbench/hooks/bridge.ts"),
    ),
    (
        "hooks/link.ts",
        include_str!("../../../plugins/workbench/hooks/link.ts"),
    ),
    (
        "hooks/lines.ts",
        include_str!("../../../plugins/workbench/hooks/lines.ts"),
    ),
    (
        "hooks/jobs.ts",
        include_str!("../../../plugins/workbench/hooks/jobs.ts"),
    ),
    (
        "hooks/asks.ts",
        include_str!("../../../plugins/workbench/hooks/asks.ts"),
    ),
    (
        "hooks/titles.ts",
        include_str!("../../../plugins/workbench/hooks/titles.ts"),
    ),
    (
        "hooks/run.ts",
        include_str!("../../../plugins/workbench/hooks/run.ts"),
    ),
    (
        "hooks/mods.ts",
        include_str!("../../../plugins/workbench/hooks/mods.ts"),
    ),
    (
        "hooks/workers.ts",
        include_str!("../../../plugins/workbench/hooks/workers.ts"),
    ),
];

fn ensure_in(dir: &Path) -> Result<()> {
    for (rel, body) in FILES {
        let path = dir.join(rel);
        if fs::read_to_string(&path).ok().as_deref() != Some(*body) {
            paths::atomic_write(&path, body)?;
        }
    }
    Ok(())
}

/// Checked on every spawn (three small reads), so a failed write or a file
/// another Workbench build replaced is repaired on the next one.
fn plugin_dir() -> Option<PathBuf> {
    let dir = paths::workbench_config_dir()
        .join("claude-plugin")
        .join("workbench");
    ensure_in(&dir)
        .map_err(|e| log::warn!("[claude_plugin] Failed to write the Workbench plugin: {e}"))
        .ok()
        .map(|()| dir)
}

/// A Workbench plugin copy (ours, or another build's: a dev build started
/// from the installed app's terminal inherits its dir).
fn is_workbench_dir(dir: &Path) -> bool {
    dir.ends_with(Path::new("claude-plugin").join("workbench"))
}

/// `dirs` without any Workbench plugin copy; `None` when nothing else is left.
pub fn without_workbench_dirs(dirs: &std::ffi::OsStr) -> Option<OsString> {
    let kept: Vec<PathBuf> = std::env::split_paths(dirs)
        .filter(|d| !d.as_os_str().is_empty() && !is_workbench_dir(d))
        .collect();
    if kept.is_empty() {
        return None;
    }
    std::env::join_paths(kept).ok()
}

/// Ours first, so it wins Claude Code's one-plugin-per-name pick, and no other
/// Workbench copy.
fn with_dir(existing: Option<OsString>, dir: &Path) -> Option<OsString> {
    let mut dirs = vec![dir.to_path_buf()];
    if let Some(rest) = existing.as_deref().and_then(without_workbench_dirs) {
        dirs.extend(std::env::split_paths(&rest));
    }
    std::env::join_paths(dirs).ok()
}

/// `plugin.json`'s version in a build from source; the release workflow
/// stamps the tag's over it.
pub const DEV_VERSION: &str = "0.0.0-dev";

/// The plugin version this build was released with ([`DEV_VERSION`] from source).
pub fn version() -> &'static str {
    static VERSION: OnceLock<String> = OnceLock::new();
    VERSION.get_or_init(|| {
        serde_json::from_str::<Value>(FILES[0].1)
            .ok()
            .and_then(|m| m.get("version")?.as_str().map(String::from))
            .unwrap_or_else(|| DEV_VERSION.to_string())
    })
}

/// Whether this build runs the published plugin rather than its own copy.
pub fn uses_published_plugin() -> bool {
    version() != DEV_VERSION
}

/// `CLAUDE_CODE_PLUGIN_DIRS` for a process Workbench starts: from source, the
/// embedded plugin, then this process's other dirs (`None` if the plugin
/// couldn't be written); released, just the other dirs.
pub fn plugin_dirs_env() -> Option<OsString> {
    let existing = std::env::var_os(PLUGIN_DIRS_ENV);
    if uses_published_plugin() {
        return existing.as_deref().and_then(without_workbench_dirs);
    }
    with_dir(existing, &plugin_dir()?)
}

/// Before a Claude launch under `account_dir` (`None`: the default
/// `~/.claude`) in `project`: Ok once that config dir has the plugin this
/// build was released with, turned on there, installing or updating it first;
/// else why not. Blocking (it may run the CLI); always Ok from source.
pub fn ensure_for_launch(account_dir: Option<&Path>, project: Option<&Path>) -> Result<()> {
    if !uses_published_plugin() {
        return Ok(());
    }
    let (account_dir, claude_dir) = published::dirs_for(account_dir);
    published::ensure_in(
        &crate::claude_accounts::claude_binary(),
        account_dir.as_deref(),
        &claude_dir,
        project,
        version(),
    )
}

const MARKETPLACE: &str = "workbench";
const MARKETPLACE_PLUGIN: &str = "workbench@workbench";
const MARKETPLACE_REPOS: [&str; 2] = ["datstarkey/workbench", "starkey-digital/workbench"];

/// `owner/name` of a GitHub marketplace source: its `repo`, or a `url` such as
/// `https://github.com/owner/name.git` or `git@github.com:owner/name`.
fn github_repo(source: &Value) -> Option<String> {
    let raw = source.get("repo").or_else(|| source.get("url"))?.as_str()?;
    let lower = raw.trim().to_ascii_lowercase();
    let repo = [
        "https://github.com/",
        "http://github.com/",
        "git@github.com:",
    ]
    .iter()
    .find_map(|prefix| lower.strip_prefix(prefix))
    .unwrap_or(&lower)
    .trim_end_matches('/');
    Some(repo.strip_suffix(".git").unwrap_or(repo).to_string())
}

fn is_our_source(source: &Value) -> bool {
    github_repo(source).is_some_and(|repo| MARKETPLACE_REPOS.contains(&repo.as_str()))
}

/// How long a `claude plugin` call that changes something may take (it clones
/// from GitHub) before it's killed, so a stalled network can't hold a fix.
const CLI_DEADLINE: Duration = Duration::from_secs(60);
/// How long one that only reads may take: a launch waits on it.
const READ_DEADLINE: Duration = Duration::from_secs(10);

/// Runs `claude <args>` under `account_dir`'s config, in `cwd` (else the temp
/// dir: an account's folder may not exist yet, and no project's settings
/// should apply), killed past `deadline`; its stdout when it succeeds, else
/// what it said went wrong.
fn run_claude(
    claude: &Path,
    account_dir: Option<&Path>,
    cwd: Option<&Path>,
    args: &[&str],
    deadline: Duration,
) -> std::result::Result<String, String> {
    let mut cmd = crate::shell::tool(claude);
    cmd.args(args)
        .current_dir(cwd.map_or_else(std::env::temp_dir, Path::to_path_buf));
    match account_dir {
        Some(dir) => cmd.env(crate::claude_accounts::CONFIG_DIR_ENV, dir),
        None => cmd.env_remove(crate::claude_accounts::CONFIG_DIR_ENV),
    };
    let shown = args.join(" ");
    match crate::shell::run_with_timeout(&mut cmd, deadline) {
        Ok(out) if out.status.success() => Ok(String::from_utf8_lossy(&out.stdout).into_owned()),
        Ok(out) => {
            let said = String::from_utf8_lossy(&out.stderr).trim().to_string();
            log::warn!("`claude {shown}` failed ({}): {said}", out.status);
            Err(said)
        }
        Err(e) => {
            log::warn!("`claude {shown}`: {e}");
            Err(e.to_string())
        }
    }
}

/// The settings [`dev_launch_settings`] writes.
pub static DEV_SETTINGS: std::sync::LazyLock<serde_json::Value> = std::sync::LazyLock::new(
    || serde_json::json!({"enabledPlugins": {"workbench@workbench": false}}),
);

/// From source, whether a launch in `cwd` must turn the published plugin off
/// (the released Workbench on this machine installed it there).
pub fn turns_published_off(account_dir: Option<&Path>, cwd: Option<&Path>) -> bool {
    !uses_published_plugin() && published::is_installed(&published::dirs_for(account_dir).1, cwd)
}

/// From source, the `--settings` file that turns the published plugin off
/// where it applies in `cwd` (the released Workbench on this machine put it
/// there), so a launch runs the embedded copy alone. `None` when released, not
/// installed, or the file couldn't be written. An organization's listing can't
/// be turned off: there both run.
pub fn dev_launch_settings(account_dir: Option<&Path>, cwd: Option<&Path>) -> Option<PathBuf> {
    if !turns_published_off(account_dir, cwd) {
        return None;
    }
    let file = paths::workbench_config_dir()
        .join("claude-plugin")
        .join("dev-settings.json");
    paths::atomic_write(&file, &DEV_SETTINGS.to_string())
        .map_err(|e| log::warn!("[claude_plugin] Failed to write {}: {e}", file.display()))
        .ok()
        .map(|()| file)
}

/// In the background, brings each of `dirs` ([`crate::claude_accounts::config_dirs`]
/// as it lists them) to the published plugin, so a first launch rarely waits
/// on the CLI. Nothing from source.
pub fn spawn_ensure_installed(dirs: Vec<(Option<String>, PathBuf)>) {
    if !uses_published_plugin() {
        return;
    }
    std::thread::spawn(move || {
        for (id, dir) in dirs {
            let account_dir = id.is_some().then_some(dir.as_path());
            if let Err(e) = ensure_for_launch(account_dir, None) {
                log::warn!("[claude_plugin] {e:#}");
            }
        }
    });
}

/// Startup entry point (desktop and standalone server): every saved account.
pub fn ensure_installed_at_startup() {
    spawn_ensure_installed(crate::claude_accounts::saved_config_dirs());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_the_plugin_and_rewrites_a_stale_file() {
        let tmp = tempfile::tempdir().unwrap();
        ensure_in(tmp.path()).unwrap();
        let module = tmp.path().join("hooks/bridge.ts");
        assert!(fs::read_to_string(&module)
            .unwrap()
            .contains("WORKBENCH_HOOK_SOCKET"));

        fs::write(&module, "stale").unwrap();
        ensure_in(tmp.path()).unwrap();
        assert_ne!(fs::read_to_string(&module).unwrap(), "stale");
        assert!(tmp.path().join(".claude-plugin/plugin.json").exists());
    }

    #[test]
    fn embeds_every_hooks_file() {
        let hooks = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins/workbench/hooks");
        for entry in fs::read_dir(hooks).unwrap() {
            let rel = format!("hooks/{}", entry.unwrap().file_name().to_string_lossy());
            assert!(
                FILES.iter().any(|(r, _)| *r == rel),
                "{rel} is missing from FILES"
            );
        }
    }

    #[test]
    fn every_relative_import_is_embedded() {
        for (rel, body) in FILES.iter().filter(|(r, _)| r.ends_with(".ts")) {
            let dir = Path::new(rel).parent().unwrap();
            let specs = body.lines().filter_map(|l| {
                let rest = l.split_once(" from ")?.1.trim_start();
                let quote = rest.chars().next().filter(|c| *c == '\'' || *c == '"')?;
                rest[1..].split(quote).next()
            });
            for spec in specs.filter(|s| s.starts_with("./")) {
                let target = format!("{}/{}.ts", dir.display(), &spec[2..]);
                assert!(
                    FILES.iter().any(|(r, _)| *r == target),
                    "{rel} imports {spec}, which is missing from FILES"
                );
            }
        }
    }

    #[test]
    fn puts_the_plugin_first_and_drops_another_workbench_copy() {
        let dir = Path::new("/wb/claude-plugin/workbench");
        let user = std::env::join_paths([
            Path::new("/installed/.workbench/claude-plugin/workbench"),
            Path::new("/mine"),
        ])
        .unwrap();
        let joined = with_dir(Some(user), dir).unwrap();
        let dirs: Vec<PathBuf> = std::env::split_paths(&joined).collect();
        assert_eq!(dirs, [dir.to_path_buf(), PathBuf::from("/mine")]);

        let again = with_dir(Some(joined), dir).unwrap();
        assert_eq!(std::env::split_paths(&again).count(), 2);
        assert_eq!(
            with_dir(None, dir).unwrap(),
            OsString::from(dir.as_os_str())
        );
        assert_eq!(
            without_workbench_dirs(dir.as_os_str()),
            None,
            "nothing of the user's"
        );
    }

    #[test]
    fn matches_only_this_repo_as_a_marketplace_source() {
        let ours = [
            serde_json::json!({ "source": "github", "repo": "datstarkey/workbench" }),
            serde_json::json!({ "source": "github", "repo": "Starkey-Digital/Workbench" }),
            serde_json::json!({ "source": "url", "url": "https://github.com/starkey-digital/workbench.git" }),
            serde_json::json!({ "source": "url", "url": "https://github.com/datstarkey/workbench/" }),
            serde_json::json!({ "source": "url", "url": "git@github.com:datstarkey/workbench.git" }),
        ];
        for source in &ours {
            assert!(is_our_source(source), "{source}");
        }
        let others = [
            serde_json::json!({ "source": "github", "repo": "datstarkey/workbench-plugins" }),
            serde_json::json!({ "source": "github", "repo": "someone/workbench" }),
            serde_json::json!({ "source": "github", "repo": "fork-of-datstarkey/workbench" }),
            serde_json::json!({ "source": "url", "url": "https://example.com/datstarkey/workbench" }),
            serde_json::json!({ "source": "url", "url": "https://github.com/datstarkey/workbench/tree/main" }),
            serde_json::json!({ "source": "directory", "path": "/src/datstarkey/workbench" }),
        ];
        for source in &others {
            assert!(!is_our_source(source), "{source}");
        }
    }

    #[test]
    fn a_build_from_source_uses_its_own_copy() {
        assert_eq!(version(), DEV_VERSION);
        assert!(!uses_published_plugin());
        assert!(ensure_for_launch(None, None).is_ok());
    }
}
