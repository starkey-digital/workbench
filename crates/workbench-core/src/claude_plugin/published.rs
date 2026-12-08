//! A released Workbench runs the plugin published with it, never a copy of its
//! own: the release workflow stamps the tag's version into `plugin.json` and
//! moves this repo's `release` branch, a Claude Code marketplace, to it. An
//! organization lists that marketplace in its managed settings, where
//! `cc-plugin-sec-default` passes over plugins a person installs; elsewhere
//! Workbench installs it itself. Either way a Claude launch goes ahead only
//! with the plugin version this build was released with.
//!
//! Claude Code owns its plugin files: Workbench reads its registry
//! (`plugins/known_marketplaces.json`, `plugins/installed_plugins.json`) and
//! changes it only through the `claude plugin` CLI.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use anyhow::{bail, Result};
use serde_json::Value;

use super::{is_our_source, run_claude, MARKETPLACE, MARKETPLACE_PLUGIN};

/// What `claude plugin marketplace add` is given: this repo at its `release` branch.
const MARKETPLACE_SOURCE: &str = "starkey-digital/workbench#release";
const RELEASE_REF: &str = "release";

/// Where `claude_dir`'s registry has the `workbench` marketplace.
#[derive(Debug, PartialEq)]
enum Marketplace {
    Missing,
    /// This repo, but not at the `release` branch (an install from before the
    /// plugin was published, which tracked the default branch).
    Stale,
    Ours,
    /// Another repo took the name.
    Foreign,
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
}

fn marketplace(claude_dir: &Path) -> Marketplace {
    let known = read_json(&claude_dir.join("plugins").join("known_marketplaces.json"));
    let Some(source) = known.as_ref().and_then(|k| k.get(MARKETPLACE)?.get("source")) else {
        return Marketplace::Missing;
    };
    if !is_our_source(source) {
        Marketplace::Foreign
    } else if source.get("ref").and_then(Value::as_str) == Some(RELEASE_REF) {
        Marketplace::Ours
    } else {
        Marketplace::Stale
    }
}

/// Each install of the plugin in `claude_dir`, as `(scope, version)`.
fn installed(claude_dir: &Path) -> Vec<(String, String)> {
    let record = read_json(&claude_dir.join("plugins").join("installed_plugins.json"));
    let entries = record
        .as_ref()
        .and_then(|r| r.get("plugins")?.get(MARKETPLACE_PLUGIN)?.as_array().cloned())
        .unwrap_or_default();
    entries
        .iter()
        .filter_map(|e| {
            let scope = e.get("scope")?.as_str()?.to_string();
            Some((scope, e.get("version")?.as_str()?.to_string()))
        })
        .collect()
}

pub(super) fn is_installed(claude_dir: &Path) -> bool {
    !installed(claude_dir).is_empty()
}

/// `a` against `b` as dotted numbers; text that isn't compares as text.
fn newer(a: &str, b: &str) -> bool {
    let parse = |v: &str| v.split('.').map(str::parse::<u64>).collect::<Result<Vec<_>, _>>();
    match (parse(a), parse(b)) {
        (Ok(a), Ok(b)) => a > b,
        _ => a > b,
    }
}

/// Why a launch can't go ahead with what `installed` holds, or `None` when one
/// install is `want`.
fn mismatch(installed: &[(String, String)], want: &str) -> Option<String> {
    if installed.iter().any(|(_, v)| v == want) {
        return None;
    }
    Some(match installed.first() {
        None => format!(
            "Claude Code's Workbench plugin isn't installed, and installing it failed \
             (`claude plugin install {MARKETPLACE_PLUGIN}`). This Workbench needs version {want}."
        ),
        Some((_, v)) if newer(v, want) => format!(
            "Claude Code's Workbench plugin is version {v}, newer than this Workbench ({want}). \
             Update Workbench."
        ),
        Some((_, v)) => format!(
            "Claude Code's Workbench plugin is version {v}; this Workbench needs {want}, \
             and updating it failed (`claude plugin update {MARKETPLACE_PLUGIN}`)."
        ),
    })
}

/// Installs or updates the plugin in `claude_dir` through the CLI, as far as
/// it can; the caller reads the registry again for the result.
fn bring_to(claude: &Path, account_dir: Option<&Path>, claude_dir: &Path) {
    let run = |args: &[&str]| run_claude(claude, account_dir, claude_dir, args);
    match marketplace(claude_dir) {
        Marketplace::Missing => {
            run(&["plugin", "marketplace", "add", MARKETPLACE_SOURCE]);
        }
        Marketplace::Stale => {
            run(&["plugin", "marketplace", "remove", MARKETPLACE]);
            run(&["plugin", "marketplace", "add", MARKETPLACE_SOURCE]);
        }
        Marketplace::Ours => {
            run(&["plugin", "marketplace", "update", MARKETPLACE]);
        }
        Marketplace::Foreign => {
            log::warn!(
                "[claude_plugin] another marketplace is named {MARKETPLACE} in {}",
                claude_dir.display()
            );
            return;
        }
    }
    match installed(claude_dir).first() {
        None => {
            run(&["plugin", "install", MARKETPLACE_PLUGIN, "--scope", "user"]);
        }
        Some((scope, _)) => {
            run(&["plugin", "update", MARKETPLACE_PLUGIN, "--scope", scope]);
        }
    }
}

/// One fix at a time: two launches at once would run the CLI on one registry.
static FIXING: Mutex<()> = Mutex::new(());

/// Ok when `claude_dir` has the plugin at `want`, after installing or updating
/// it if it hadn't; else why not, for the person.
pub(super) fn ensure_in(
    claude: &Path,
    account_dir: Option<&Path>,
    claude_dir: &Path,
    want: &str,
) -> Result<()> {
    if mismatch(&installed(claude_dir), want).is_none() {
        return Ok(());
    }
    let _fixing = FIXING.lock().unwrap_or_else(|e| e.into_inner());
    if mismatch(&installed(claude_dir), want).is_some() {
        bring_to(claude, account_dir, claude_dir);
    }
    if let Some(why) = mismatch(&installed(claude_dir), want) {
        if marketplace(claude_dir) == Marketplace::Foreign {
            bail!(
                "Another Claude Code marketplace is named \"{MARKETPLACE}\" in {}, so the \
                 Workbench plugin can't be installed. Remove it with \
                 `claude plugin marketplace remove {MARKETPLACE}`.",
                claude_dir.display()
            );
        }
        bail!(why);
    }
    log::info!(
        "[claude_plugin] Workbench plugin {want} ready in {}",
        claude_dir.display()
    );
    Ok(())
}

/// The `(account dir, Claude config dir)` pair for a launch's `CLAUDE_CONFIG_DIR`.
pub(super) fn dirs_for(account_dir: Option<&Path>) -> (Option<PathBuf>, PathBuf) {
    match account_dir {
        Some(dir) => (Some(dir.to_path_buf()), dir.to_path_buf()),
        None => (None, crate::paths::claude_user_dir()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(dir: &Path, name: &str, value: Value) {
        fs::create_dir_all(dir.join("plugins")).unwrap();
        fs::write(dir.join("plugins").join(name), value.to_string()).unwrap();
    }

    #[test]
    fn reads_the_marketplace_and_the_installs() {
        let tmp = tempfile::tempdir().unwrap();
        assert_eq!(marketplace(tmp.path()), Marketplace::Missing);
        let source = |s: Value| serde_json::json!({ "workbench": { "source": s } });
        write(
            tmp.path(),
            "known_marketplaces.json",
            source(serde_json::json!({ "source": "github", "repo": "starkey-digital/workbench" })),
        );
        assert_eq!(marketplace(tmp.path()), Marketplace::Stale);
        write(
            tmp.path(),
            "known_marketplaces.json",
            source(serde_json::json!({ "source": "github", "repo": "starkey-digital/workbench", "ref": "release" })),
        );
        assert_eq!(marketplace(tmp.path()), Marketplace::Ours);
        write(
            tmp.path(),
            "known_marketplaces.json",
            source(serde_json::json!({ "source": "github", "repo": "someone/workbench", "ref": "release" })),
        );
        assert_eq!(marketplace(tmp.path()), Marketplace::Foreign);

        write(
            tmp.path(),
            "installed_plugins.json",
            serde_json::json!({ "version": 2, "plugins": {
                "workbench@workbench": [{ "scope": "managed", "version": "0.70.0" }],
                "other@x": [{ "scope": "user", "version": "1.0.0" }]
            }}),
        );
        assert_eq!(installed(tmp.path()), [("managed".into(), "0.70.0".into())]);
    }

    #[test]
    fn a_launch_needs_the_exact_version() {
        let at = |v: &str| vec![("user".to_string(), v.to_string())];
        assert_eq!(mismatch(&at("0.70.0"), "0.70.0"), None);
        assert!(mismatch(&[], "0.70.0").unwrap().contains("isn't installed"));
        assert!(mismatch(&at("0.71.0"), "0.70.0").unwrap().contains("Update Workbench"));
        assert!(mismatch(&at("0.9.0"), "0.70.0").unwrap().contains("updating it failed"));
        let both = vec![
            ("managed".to_string(), "0.69.0".to_string()),
            ("user".to_string(), "0.70.0".to_string()),
        ];
        assert_eq!(mismatch(&both, "0.70.0"), None);
    }

    #[test]
    fn compares_versions_as_numbers() {
        assert!(newer("0.10.0", "0.9.0"));
        assert!(!newer("0.9.0", "0.10.0"));
        assert!(!newer("0.9.0", "0.9.0"));
    }

    #[cfg(unix)]
    #[test]
    fn installs_and_updates_through_the_cli() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = tempfile::tempdir().unwrap();
        let log = tmp.path().join("argv.log");
        let claude = tmp.path().join("claude");
        // A fake CLI that records its argv and installs 0.70.0 when asked.
        fs::write(
            &claude,
            format!(
                "#!/bin/sh\necho \"$*\" >> '{log}'\n\
                 case \"$*\" in 'plugin install'*|'plugin update'*) \
                 printf '%s' '{{\"plugins\":{{\"workbench@workbench\":[{{\"scope\":\"user\",\"version\":\"0.70.0\"}}]}}}}' \
                 > \"$CLAUDE_CONFIG_DIR/plugins/installed_plugins.json\";; esac\n",
                log = log.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&claude, fs::Permissions::from_mode(0o755)).unwrap();
        let dir = tmp.path().join("account");
        fs::create_dir_all(dir.join("plugins")).unwrap();

        ensure_in(&claude, Some(&dir), &dir, "0.70.0").unwrap();
        ensure_in(&claude, Some(&dir), &dir, "0.70.0").unwrap();
        assert_eq!(
            fs::read_to_string(&log).unwrap(),
            "plugin marketplace add starkey-digital/workbench#release\n\
             plugin install workbench@workbench --scope user\n",
            "installed once, then nothing to do"
        );

        let err = ensure_in(&claude, Some(&dir), &dir, "0.69.0").unwrap_err();
        assert!(err.to_string().contains("Update Workbench"), "{err}");
    }
}
