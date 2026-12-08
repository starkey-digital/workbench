//! A released Workbench runs the plugin published with it, never a copy of its
//! own. The release workflow stamps the tag's version into `plugin.json` and
//! pushes that commit as the tag `plugin-v<version>`; this repo, at that tag, is
//! a Claude Code marketplace. Workbench adds it at its own version's tag, so
//! what it installs is always the version it was released with. An
//! organization instead lists the marketplace (at the `release` branch, which
//! follows the newest release) in its managed settings, where
//! `cc-plugin-sec-default` passes over plugins a person installs; its machines
//! then need the newest Workbench. Either way a Claude launch goes ahead only
//! with the plugin version this build was released with.
//!
//! Claude Code owns its plugin files: Workbench reads its registry
//! (`plugins/known_marketplaces.json`, `plugins/installed_plugins.json`,
//! `settings.json`) and changes it only through the `claude plugin` CLI.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use anyhow::{bail, Result};
use serde_json::Value;

use super::{is_our_source, run_claude, MARKETPLACE, MARKETPLACE_PLUGIN};

const REPO: &str = "starkey-digital/workbench";

/// The tag a release publishes its plugin at.
fn tag(version: &str) -> String {
    format!("plugin-v{version}")
}

/// Where `claude_dir`'s registry has the `workbench` marketplace.
#[derive(Debug, PartialEq)]
enum Marketplace {
    Missing,
    /// This repo, at `ref` (none: the default branch).
    Ours(Option<String>),
    /// Another repo took the name.
    Foreign,
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
}

fn marketplace(claude_dir: &Path) -> Marketplace {
    let known = read_json(&claude_dir.join("plugins").join("known_marketplaces.json"));
    match known.as_ref().and_then(|k| k.get(MARKETPLACE)?.get("source")) {
        None => Marketplace::Missing,
        Some(source) if is_our_source(source) => Marketplace::Ours(
            source.get("ref").and_then(Value::as_str).map(String::from),
        ),
        Some(_) => Marketplace::Foreign,
    }
}

#[derive(Debug, PartialEq)]
struct Install {
    scope: String,
    version: String,
}

/// The installs that apply wherever Claude starts: `user` and an
/// organization's `managed`; a `project` or `local` one belongs to one folder.
fn installed(claude_dir: &Path) -> Vec<Install> {
    let record = read_json(&claude_dir.join("plugins").join("installed_plugins.json"));
    let entries = record
        .as_ref()
        .and_then(|r| r.get("plugins")?.get(MARKETPLACE_PLUGIN)?.as_array().cloned())
        .unwrap_or_default();
    entries
        .iter()
        .filter_map(|e| {
            let scope = e.get("scope")?.as_str()?;
            if scope != "user" && scope != "managed" {
                return None;
            }
            Some(Install {
                scope: scope.to_string(),
                version: e.get("version")?.as_str()?.to_string(),
            })
        })
        .collect()
}

pub(super) fn is_installed(claude_dir: &Path) -> bool {
    !installed(claude_dir).is_empty()
}

/// The organization's install, when it lists the plugin: the one that runs.
fn deciding(installs: &[Install]) -> Vec<&Install> {
    let managed: Vec<_> = installs.iter().filter(|i| i.scope == "managed").collect();
    if managed.is_empty() {
        installs.iter().collect()
    } else {
        managed
    }
}

/// The settings file that turns the plugin off for a launch in `project`
/// (`enabledPlugins`): the first of the project's local and shared settings
/// and the account's own that names it decides, as in Claude Code.
fn turned_off(claude_dir: &Path, project: Option<&Path>) -> Option<PathBuf> {
    let project = project.map(|p| p.join(".claude"));
    let files = project
        .iter()
        .flat_map(|dir| [dir.join("settings.local.json"), dir.join("settings.json")])
        .chain([claude_dir.join("settings.json")]);
    for file in files {
        let enabled = read_json(&file)
            .and_then(|s| s.get("enabledPlugins")?.get(MARKETPLACE_PLUGIN)?.as_bool());
        if let Some(enabled) = enabled {
            return (!enabled).then_some(file);
        }
    }
    None
}

/// `a` newer than `b`: the dotted numbers first, then a release over a
/// prerelease (`1.0.0` over `1.0.0-rc.1`), then the prerelease text.
fn newer(a: &str, b: &str) -> bool {
    let split = |v: &str| {
        let (core, pre) = v.split_once('-').unwrap_or((v, ""));
        let nums: Vec<u64> = core.split('.').map(|n| n.parse().unwrap_or(0)).collect();
        (nums, pre.to_string())
    };
    let ((a_nums, a_pre), (b_nums, b_pre)) = (split(a), split(b));
    if a_nums != b_nums {
        return a_nums > b_nums;
    }
    match (a_pre.is_empty(), b_pre.is_empty()) {
        (true, false) => true,
        (false, true) => false,
        _ => a_pre > b_pre,
    }
}

/// Why a launch can't go ahead with `installs`, or `None` when the one that
/// runs is `want`.
fn mismatch(installs: &[Install], want: &str) -> Option<String> {
    let deciding = deciding(installs);
    if deciding.iter().any(|i| i.version == want) {
        return None;
    }
    Some(match deciding.first() {
        None => format!(
            "Claude Code's Workbench plugin isn't installed, and installing it failed \
             (`claude plugin install {MARKETPLACE_PLUGIN}`). This Workbench needs version {want}."
        ),
        Some(i) if newer(&i.version, want) => format!(
            "Claude Code's Workbench plugin is version {}, newer than this Workbench ({want}). \
             Update Workbench.",
            i.version
        ),
        Some(i) => format!(
            "Claude Code's Workbench plugin is version {}; this Workbench needs {want}, \
             and updating it failed (`claude plugin update {MARKETPLACE_PLUGIN}`).",
            i.version
        ),
    })
}

/// Installs or updates the plugin in `claude_dir` through the CLI, as far as
/// it can; the caller reads the registry again for the result.
fn bring_to(claude: &Path, account_dir: Option<&Path>, claude_dir: &Path, want: &str) {
    let run = |args: &[&str]| run_claude(claude, account_dir, args);
    // The organization's listing names its own source: only refresh it.
    if installed(claude_dir).iter().any(|i| i.scope == "managed") {
        run(&["plugin", "marketplace", "update", MARKETPLACE]);
        run(&["plugin", "update", MARKETPLACE_PLUGIN, "--scope", "managed"]);
        return;
    }
    let source = format!("{REPO}#{}", tag(want));
    match marketplace(claude_dir) {
        Marketplace::Foreign => {
            log::warn!(
                "[claude_plugin] another marketplace is named {MARKETPLACE} in {}",
                claude_dir.display()
            );
            return;
        }
        Marketplace::Ours(at) if at.as_deref() == Some(tag(want).as_str()) => {}
        // `add` re-points a marketplace of that name in place, keeping its
        // installs; `remove` would uninstall them.
        Marketplace::Ours(_) | Marketplace::Missing => {
            run(&["plugin", "marketplace", "add", source.as_str()]);
        }
    }
    if installed(claude_dir).is_empty() {
        run(&["plugin", "install", MARKETPLACE_PLUGIN, "--scope", "user"]);
    } else {
        run(&["plugin", "update", MARKETPLACE_PLUGIN, "--scope", "user"]);
    }
}

/// One fix at a time: two launches at once would run the CLI on one registry.
/// Each CLI call has a deadline (`run_claude`), so a wait here is bounded.
static FIXING: Mutex<()> = Mutex::new(());

/// Ok when `claude_dir` runs the plugin at `want` (in `project`, when
/// given), after installing or updating it if it didn't; else why not, for
/// the person.
pub(super) fn ensure_in(
    claude: &Path,
    account_dir: Option<&Path>,
    claude_dir: &Path,
    project: Option<&Path>,
    want: &str,
) -> Result<()> {
    if let Some(file) = turned_off(claude_dir, project) {
        bail!(
            "The Workbench plugin is turned off in {}. Workbench needs it to run Claude: \
             set \"{MARKETPLACE_PLUGIN}\" to true under enabledPlugins there.",
            file.display()
        );
    }
    if mismatch(&installed(claude_dir), want).is_none() {
        return Ok(());
    }
    let _fixing = FIXING.lock().unwrap_or_else(|e| e.into_inner());
    if mismatch(&installed(claude_dir), want).is_some() {
        bring_to(claude, account_dir, claude_dir, want);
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
    use serde_json::json;

    fn write(dir: &Path, name: &str, value: Value) {
        fs::create_dir_all(dir.join("plugins")).unwrap();
        fs::write(dir.join("plugins").join(name), value.to_string()).unwrap();
    }

    fn at(scope: &str, version: &str) -> Install {
        Install {
            scope: scope.into(),
            version: version.into(),
        }
    }

    #[test]
    fn reads_the_marketplace_and_the_installs_that_apply_everywhere() {
        let tmp = tempfile::tempdir().unwrap();
        assert_eq!(marketplace(tmp.path()), Marketplace::Missing);
        let known = |s: Value| json!({ "workbench": { "source": s } });
        write(
            tmp.path(),
            "known_marketplaces.json",
            known(json!({ "source": "github", "repo": "starkey-digital/workbench" })),
        );
        assert_eq!(marketplace(tmp.path()), Marketplace::Ours(None));
        write(
            tmp.path(),
            "known_marketplaces.json",
            known(json!({ "source": "github", "repo": "starkey-digital/workbench", "ref": "plugin-v0.70.0" })),
        );
        assert_eq!(
            marketplace(tmp.path()),
            Marketplace::Ours(Some("plugin-v0.70.0".into()))
        );
        write(
            tmp.path(),
            "known_marketplaces.json",
            known(json!({ "source": "github", "repo": "someone/workbench" })),
        );
        assert_eq!(marketplace(tmp.path()), Marketplace::Foreign);

        write(
            tmp.path(),
            "installed_plugins.json",
            json!({ "version": 2, "plugins": {
                "workbench@workbench": [
                    { "scope": "local", "projectPath": "/elsewhere", "version": "0.70.0" },
                    { "scope": "managed", "version": "0.69.0" }
                ],
                "other@x": [{ "scope": "user", "version": "1.0.0" }]
            }}),
        );
        assert_eq!(installed(tmp.path()), [at("managed", "0.69.0")]);
    }

    #[test]
    fn a_launch_needs_the_exact_version_of_the_install_that_runs() {
        assert_eq!(mismatch(&[at("user", "0.70.0")], "0.70.0"), None);
        assert!(mismatch(&[], "0.70.0").unwrap().contains("isn't installed"));
        assert!(mismatch(&[at("user", "0.71.0")], "0.70.0")
            .unwrap()
            .contains("Update Workbench"));
        assert!(mismatch(&[at("user", "0.9.0")], "0.70.0")
            .unwrap()
            .contains("updating it failed"));
        // The organization's runs, whatever the person installed.
        let both = [at("user", "0.70.0"), at("managed", "0.69.0")];
        assert!(mismatch(&both, "0.70.0").is_some());
        assert_eq!(mismatch(&both, "0.69.0"), None);
    }

    #[test]
    fn compares_versions_as_numbers_then_prereleases() {
        assert!(newer("0.10.0", "0.9.0"));
        assert!(!newer("0.9.0", "0.10.0"));
        assert!(!newer("0.9.0", "0.9.0"));
        assert!(newer("0.100.0-rc.1", "0.99.0"));
        assert!(newer("1.0.0", "1.0.0-rc.1"));
        assert!(!newer("1.0.0-rc.1", "1.0.0"));
        assert!(newer("1.0.0-rc.2", "1.0.0-rc.1"));
    }

    #[test]
    fn a_plugin_turned_off_is_named_not_launched_without() {
        let tmp = tempfile::tempdir().unwrap();
        let (account, project) = (tmp.path().join("account"), tmp.path().join("project"));
        let set = |file: PathBuf, on: bool| {
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(
                file,
                json!({ "enabledPlugins": { "workbench@workbench": on } }).to_string(),
            )
            .unwrap();
        };
        set(account.join("settings.json"), false);
        assert_eq!(
            turned_off(&account, Some(project.as_path())),
            Some(account.join("settings.json"))
        );
        // The project's own settings win over the account's, its local ones over both.
        set(project.join(".claude/settings.json"), true);
        assert_eq!(turned_off(&account, Some(project.as_path())), None);
        set(project.join(".claude/settings.local.json"), false);
        assert_eq!(
            turned_off(&account, Some(project.as_path())),
            Some(project.join(".claude/settings.local.json"))
        );

        let err = ensure_in(Path::new("/nonexistent"), None, &account, Some(project.as_path()), "0.70.0")
            .unwrap_err();
        assert!(err.to_string().contains("turned off"), "{err}");
    }

    #[cfg(unix)]
    fn fake_claude(dir: &Path, installs_as: &str) -> (PathBuf, PathBuf) {
        use std::os::unix::fs::PermissionsExt;
        let log = dir.join("argv.log");
        let claude = dir.join("claude");
        // Records its argv; an install or update leaves `installs_as`.
        fs::write(
            &claude,
            format!(
                "#!/bin/sh\necho \"$*\" >> '{log}'\n\
                 case \"$*\" in 'plugin install'*|'plugin update'*) \
                 printf '%s' '{{\"plugins\":{{\"workbench@workbench\":[{installs_as}]}}}}' \
                 > \"$CLAUDE_CONFIG_DIR/plugins/installed_plugins.json\";; esac\n",
                log = log.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&claude, fs::Permissions::from_mode(0o755)).unwrap();
        (claude, log)
    }

    #[cfg(unix)]
    #[test]
    fn installs_its_own_version_through_the_cli() {
        let tmp = tempfile::tempdir().unwrap();
        let (claude, log) =
            fake_claude(tmp.path(), r#"{"scope":"user","version":"0.70.0"}"#);
        let dir = tmp.path().join("account");
        fs::create_dir_all(dir.join("plugins")).unwrap();

        ensure_in(&claude, Some(dir.as_path()), &dir, None, "0.70.0").unwrap();
        ensure_in(&claude, Some(dir.as_path()), &dir, None, "0.70.0").unwrap();
        assert_eq!(
            fs::read_to_string(&log).unwrap(),
            "plugin marketplace add starkey-digital/workbench#plugin-v0.70.0\n\
             plugin install workbench@workbench --scope user\n",
            "installed once, then nothing to do"
        );

        // A newer Workbench re-points the marketplace at its own tag, in place
        // (this fake still installs 0.70.0, so the launch is refused).
        write(
            &dir,
            "known_marketplaces.json",
            json!({ "workbench": { "source": { "source": "github", "repo": "starkey-digital/workbench", "ref": "plugin-v0.70.0" } } }),
        );
        fs::remove_file(&log).unwrap();
        let err = ensure_in(&claude, Some(dir.as_path()), &dir, None, "0.71.0").unwrap_err();
        assert!(err.to_string().contains("updating it failed"), "{err}");
        assert_eq!(
            fs::read_to_string(&log).unwrap(),
            "plugin marketplace add starkey-digital/workbench#plugin-v0.71.0\n\
             plugin update workbench@workbench --scope user\n"
        );
    }

    #[cfg(unix)]
    #[test]
    fn leaves_an_organizations_listing_its_source() {
        let tmp = tempfile::tempdir().unwrap();
        let (claude, log) =
            fake_claude(tmp.path(), r#"{"scope":"managed","version":"0.70.0"}"#);
        let dir = tmp.path().join("account");
        write(
            &dir,
            "installed_plugins.json",
            json!({ "plugins": { "workbench@workbench": [{ "scope": "managed", "version": "0.69.0" }] } }),
        );

        ensure_in(&claude, Some(dir.as_path()), &dir, None, "0.70.0").unwrap();
        assert_eq!(
            fs::read_to_string(&log).unwrap(),
            "plugin marketplace update workbench\n\
             plugin update workbench@workbench --scope managed\n"
        );
    }
}
