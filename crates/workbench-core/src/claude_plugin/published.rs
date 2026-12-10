//! A released Workbench runs the plugin published with it, never a copy of its
//! own. The release workflow stamps the tag's version into `plugin.json` and
//! pushes that commit as the tag `plugin-v<version>`; this repo, at that tag, is
//! a Claude Code marketplace. Workbench adds it at its own version's tag, so
//! what it installs is always the version it was released with. An
//! organization instead lists the marketplace (at the `release` branch, which
//! follows the newest release) in its managed settings, where
//! `cc-plugin-sec-default` passes over plugins a person installs; its machines
//! then need the newest Workbench. Either way a Claude launch goes ahead only
//! when Claude Code would load the plugin version this build was released with.
//!
//! Claude Code owns its plugin files: Workbench asks the `claude plugin` CLI
//! what loads where (it weighs managed, project, local and user settings),
//! reads its marketplace cache (`plugins/known_marketplaces.json`), and changes
//! them only through the CLI. An install counts as the organization's only
//! once Claude Code shows it (`managed`): nothing on disk says reliably what
//! managed settings declare, so until then Workbench keeps the person's copy.

use std::fs;
use std::path::{Path, PathBuf};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Result};
use serde::Deserialize;
use serde_json::Value;

use super::{is_our_source, run_claude, CLI_DEADLINE, MARKETPLACE, MARKETPLACE_PLUGIN, READ_DEADLINE};

const REPO: &str = "starkey-digital/workbench";

/// The tag a release publishes its plugin at.
fn tag(version: &str) -> String {
    format!("plugin-v{version}")
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
}

/// Where `claude_dir`'s marketplace cache has the `workbench` marketplace.
#[derive(Debug, PartialEq)]
enum Marketplace {
    Missing,
    /// This repo, at `ref` (none: the default branch).
    Ours(Option<String>),
    /// Another repo took the name.
    Foreign,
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

/// A build from source turns an install that applies in `project` off per
/// launch; the registry is enough for that (no CLI on every dev launch).
pub(super) fn is_installed(claude_dir: &Path, project: Option<&Path>) -> bool {
    let record = read_json(&claude_dir.join("plugins").join("installed_plugins.json"));
    let entries = record
        .as_ref()
        .and_then(|r| r.get("plugins")?.get(MARKETPLACE_PLUGIN)?.as_array().cloned())
        .unwrap_or_default();
    let all = entries
        .into_iter()
        .filter_map(|e| serde_json::from_value::<Listed>(e).ok())
        .map(|p| Listed {
            id: MARKETPLACE_PLUGIN.into(),
            ..p
        })
        .collect();
    !applicable(all, project).is_empty()
}

/// One row of `claude plugin list --json`.
#[derive(Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
struct Listed {
    id: String,
    scope: String,
    version: String,
    enabled: bool,
    /// A `project` or `local` install's folder.
    project_path: Option<PathBuf>,
    /// Why Claude Code couldn't load it (kept loose: an unexpected shape
    /// mustn't fail the whole list).
    errors: Value,
    /// Loaded straight from a marketplace folder (a local mirror), at
    /// `folder_version` rather than the version recorded at install.
    read_from_folder: Option<PathBuf>,
    folder_version: Option<String>,
}

impl Listed {
    /// The version Claude Code loads.
    fn loads(&self) -> &str {
        match (&self.read_from_folder, &self.folder_version) {
            (Some(_), Some(v)) => v,
            _ => &self.version,
        }
    }
}

/// The installs of the plugin that apply to a launch in `project`: the
/// organization's and the person's everywhere, a folder's only in that folder.
fn applicable(all: Vec<Listed>, project: Option<&Path>) -> Vec<Listed> {
    all.into_iter()
        .filter(|p| p.id == MARKETPLACE_PLUGIN)
        .filter(|p| match p.scope.as_str() {
            "managed" | "user" => true,
            "project" | "local" => match (project, &p.project_path) {
                (Some(here), Some(there)) => crate::claude_plugins::same_dir(here, there),
                _ => false,
            },
            _ => false,
        })
        .collect()
}

/// Claude Code's own view of the plugin for a launch in `project`, with the
/// settings that apply there already weighed; `None` when the CLI can't say
/// within `deadline`.
fn listed(
    claude: &Path,
    account_dir: Option<&Path>,
    project: Option<&Path>,
    deadline: Duration,
) -> Option<Vec<Listed>> {
    let list = ["plugin", "list", "--json"];
    let out = run_claude(claude, account_dir, project, &list, deadline).ok()?;
    Some(applicable(serde_json::from_str(&out).ok()?, project))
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

#[derive(Debug, PartialEq)]
enum Verdict {
    Ready,
    TurnedOff,
    Wrong(String),
}

/// Scopes from the one that wins down, as Claude Code loads them.
const PRECEDENCE: [&str; 4] = ["managed", "local", "project", "user"];

/// The install Claude Code loads: the enabled one of the highest scope.
fn winner(listed: &[Listed]) -> Option<&Listed> {
    listed.iter().filter(|p| p.enabled).min_by_key(|p| {
        PRECEDENCE
            .iter()
            .position(|s| *s == p.scope)
            .unwrap_or(PRECEDENCE.len())
    })
}

/// Whether a launch can go ahead with the installs that apply to it: the
/// one that loads must be `want` without load errors.
fn verdict(listed: &[Listed], want: &str) -> Verdict {
    let errors = |p: &Listed| p.errors.as_array().cloned().unwrap_or_default();
    let loads = winner(listed);
    if loads.is_none() && !listed.is_empty() {
        return Verdict::TurnedOff;
    }
    if loads.is_some_and(|p| p.loads() == want && errors(p).is_empty()) {
        return Verdict::Ready;
    }
    Verdict::Wrong(match loads {
        Some(p) if !errors(p).is_empty() => format!(
            "Claude Code couldn't load its Workbench plugin ({}): {}",
            p.loads(),
            errors(p)
                .iter()
                .map(|e| e.as_str().map_or_else(|| e.to_string(), String::from))
                .collect::<Vec<_>>()
                .join("; ")
        ),
        None => format!(
            "Claude Code's Workbench plugin isn't installed, and installing it failed \
             (`claude plugin install {MARKETPLACE_PLUGIN}`). This Workbench needs version {want}."
        ),
        Some(p) if newer(p.loads(), want) => format!(
            "Claude Code's Workbench plugin is version {}, newer than this Workbench ({want}). \
             Update Workbench.",
            p.loads()
        ),
        Some(p) => format!(
            "Claude Code's Workbench plugin is version {}; this Workbench needs {want}, \
             and updating it failed (`claude plugin update {MARKETPLACE_PLUGIN}`).",
            p.loads()
        ),
    })
}

fn foreign(claude_dir: &Path) -> String {
    format!(
        "Another Claude Code marketplace is named \"{MARKETPLACE}\" in {}, so the \
         Workbench plugin can't be installed. Remove it with \
         `claude plugin marketplace remove {MARKETPLACE}`.",
        claude_dir.display()
    )
}

/// [`verdict`], and the install that loads must come from this repo's
/// marketplace, unless it's the organization's (which may mirror it).
fn judge(listed: &[Listed], claude_dir: &Path, want: &str) -> Verdict {
    match verdict(listed, want) {
        Verdict::Ready
            if winner(listed).is_some_and(|p| p.scope != "managed")
                && marketplace(claude_dir) == Marketplace::Foreign =>
        {
            Verdict::Wrong(foreign(claude_dir))
        }
        v => v,
    }
}

/// Why [`bring_to`] stopped short.
#[derive(Debug, PartialEq)]
enum Blocked {
    /// Something the person must act on.
    Reason(String),
    /// Settings Claude Code reads (an organization's managed settings) list
    /// the marketplace from their own source, so the CLI won't take it from
    /// Workbench's: Claude Code installs the plugin they turn on as it starts.
    Declared,
}

/// The CLI's refusal to add a marketplace that settings already list (its
/// wording as of Claude Code 2.1.340: "… doesn't match its
/// extraKnownMarketplaces entry in user or managed settings …").
fn declared_elsewhere(said: &str) -> bool {
    said.contains("extraKnownMarketplaces")
}

/// The machine's managed-settings file, where Claude Code reads one.
fn managed_settings_file() -> PathBuf {
    if cfg!(target_os = "macos") {
        PathBuf::from("/Library/Application Support/ClaudeCode/managed-settings.json")
    } else if cfg!(windows) {
        PathBuf::from(r"C:\Program Files\ClaudeCode\managed-settings.json")
    } else {
        PathBuf::from("/etc/claude-code/managed-settings.json")
    }
}

/// `source` (an `extraKnownMarketplaces` entry's) as `marketplace add` takes
/// it: a GitHub repo or git URL, at its `ref`. `None` for anything else, or a
/// field not spelled here (a `path` inside the repo), which an add would drop
/// and so still not match.
fn add_spec(source: &Value) -> Option<String> {
    let entry = source.as_object()?;
    let field = |key: &str| entry.get(key)?.as_str();
    let (base, known): (&str, [&str; 3]) = match field("source")? {
        "github" => (field("repo")?, ["source", "repo", "ref"]),
        "git" => (field("url")?, ["source", "url", "ref"]),
        _ => return None,
    };
    if entry.keys().any(|key| !known.contains(&key.as_str())) {
        return None;
    }
    Some(match field("ref") {
        Some(r) => format!("{base}#{r}"),
        None => base.to_string(),
    })
}

fn declaration_pointer() -> String {
    format!("/extraKnownMarketplaces/{MARKETPLACE}/source")
}

/// The settings files that can list the marketplace, from the one that wins:
/// the organization's from claude.ai (`remote-settings.json`, cached in the
/// config dir), the machine's managed-settings file, the launch folder's, and
/// last the person's (`settings.json` in the config dir).
fn declaration_files(claude_dir: &Path, project: Option<&Path>) -> Vec<PathBuf> {
    let folder = |name: &str| project.map(|p| p.join(".claude").join(name));
    [
        Some(claude_dir.join("remote-settings.json")),
        Some(managed_settings_file()),
        folder("settings.local.json"),
        folder("settings.json"),
        Some(claude_dir.join("settings.json")),
    ]
    .into_iter()
    .flatten()
    .collect()
}

/// Where the settings that win put the marketplace, as `marketplace add`
/// takes it and as listed. `None` when none of those lists it, in a form not
/// spelled here (a device-management profile isn't read), or from another
/// repo (a mirror): added from there, it would be no longer this repo's
/// marketplace, so that's left to the person.
fn declared_source(claude_dir: &Path, project: Option<&Path>) -> Option<(String, Value)> {
    let pointer = declaration_pointer();
    declaration_files(claude_dir, project)
        .iter()
        .find_map(|file| read_json(file)?.pointer(&pointer).cloned())
        .filter(is_our_source)
        .and_then(|source| Some((add_spec(&source)?, source)))
}

/// The `plugin-v` version of a source when it's Workbench's own pin: this
/// repo at a release's tag. Any other ref is the person's or an
/// organization's choice.
fn own_pin_version(source: &Value) -> Option<&str> {
    let version = source.get("ref")?.as_str()?.strip_prefix("plugin-v")?;
    is_our_source(source).then_some(version)
}

/// The person's `settings.json`, symlinks followed (a dotfiles link stays a link).
fn user_settings_file(claude_dir: &Path) -> PathBuf {
    let file = claude_dir.join("settings.json");
    fs::canonicalize(&file).unwrap_or(file)
}

/// Sets the marketplace's listing in `file` (which must already list it) to
/// `pin`, keeping the file's permissions; whether it did.
fn write_pin(file: &Path, pin: &Value) -> bool {
    let Some(mut settings) = read_json(file) else {
        return false;
    };
    let Some(slot) = settings.pointer_mut(&declaration_pointer()) else {
        return false;
    };
    *slot = pin.clone();
    let mode = fs::metadata(file).map(|m| m.permissions());
    let written = crate::paths::save_json(file, &settings).and_then(|()| {
        if let Ok(mode) = mode {
            fs::set_permissions(file, mode)?;
        }
        Ok(())
    });
    if let Err(e) = &written {
        log::warn!("[claude_plugin] couldn't update {}: {e:#}", file.display());
    }
    written.is_ok()
}

/// `marketplace add` (default `--scope user`) records the source it added in
/// the person's `settings.json`, and from then on refuses any other source,
/// so Workbench's own pin (`plugin-v<version>`) would block every later
/// release. Moves that pin to `source` when nothing above the person's
/// settings lists the marketplace from elsewhere, and returns the pin it
/// replaced. A ref the person chose is theirs, and left alone; so is a newer
/// release's pin (another Workbench sharing this config dir), so two
/// versions never take turns re-pointing it.
fn repin_own(claude_dir: &Path, project: Option<&Path>, source: &Value) -> Option<Value> {
    let pointer = declaration_pointer();
    let user_file = user_settings_file(claude_dir);
    // Launched from home, the folder's `.claude/settings.json` is the person's own.
    let above = declaration_files(claude_dir, project)
        .iter()
        .filter(|file| fs::canonicalize(file).map_or(true, |f| f != user_file))
        .find_map(|file| read_json(file)?.pointer(&pointer).cloned());
    if above.is_some_and(|listed| &listed != source) {
        return None;
    }
    let old = read_json(&user_file)?.pointer(&pointer)?.clone();
    let old_version = own_pin_version(&old)?;
    let backwards = own_pin_version(source).is_some_and(|new| newer(old_version, new));
    if &old == source || backwards {
        return None;
    }
    write_pin(&user_file, source).then_some(old)
}

/// `marketplace add <spec>` (`source` as listed), retried once after moving
/// Workbench's own pin when that pin is what the CLI refused it over; a retry
/// that fails puts the pin back, so it never disagrees with Claude Code's cache.
fn add_marketplace(
    claude: &Path,
    account_dir: Option<&Path>,
    claude_dir: &Path,
    project: Option<&Path>,
    spec: &str,
    source: &Value,
) -> std::result::Result<String, String> {
    let add = || {
        run_claude(
            claude,
            account_dir,
            None,
            &["plugin", "marketplace", "add", spec],
            CLI_DEADLINE,
        )
    };
    match add() {
        Err(said) if declared_elsewhere(&said) => {
            let Some(old) = repin_own(claude_dir, project, source) else {
                return Err(said);
            };
            let retried = add();
            if retried.is_err() {
                write_pin(&user_settings_file(claude_dir), &old);
            }
            retried
        }
        added => added,
    }
}

/// What to do by hand when Claude Code ignores the marketplace and Workbench
/// can't add it from the source the settings list (`tried`: the one it did).
fn re_add_by_hand(claude_dir: &Path, account_dir: Option<&Path>, tried: Option<&str>) -> String {
    let tried = tried.map_or_else(String::new, |spec| {
        format!(
            " Workbench added it again from {spec} (read from remote-settings.json, the \
             managed-settings file or settings.json), and it's still ignored."
        )
    });
    let account = account_dir.map_or_else(String::new, |dir| {
        format!(", with CLAUDE_CONFIG_DIR set to \"{}\"", dir.display())
    });
    format!(
        "Claude Code ignores the \"{MARKETPLACE}\" marketplace in {}: it was added from another \
         source than your settings list for it.{tried} Add it again from the source your \
         organization's settings list: run `claude plugin marketplace add <that source>`{account}.",
        claude_dir.display()
    )
}

/// Installs or updates the plugin in `claude_dir` through the CLI, as far as
/// it can; the caller asks the CLI again for the result. Why not, when it
/// stopped short for a reason that matters.
fn bring_to(
    claude: &Path,
    account_dir: Option<&Path>,
    claude_dir: &Path,
    project: Option<&Path>,
    listed: &[Listed],
    want: &str,
) -> Option<Blocked> {
    let run = |cwd: Option<&Path>, args: &[&str]| {
        run_claude(claude, account_dir, cwd, args, CLI_DEADLINE).is_ok()
    };
    // Update the install that loads, where it is (a folder's from that folder).
    let update = |rows: &[Listed]| match winner(rows).map(|p| p.scope.as_str()) {
        Some(scope @ ("local" | "project")) => {
            run(project, &["plugin", "update", MARKETPLACE_PLUGIN, "--scope", scope])
        }
        Some(scope @ "managed") => {
            run(None, &["plugin", "update", MARKETPLACE_PLUGIN, "--scope", scope])
        }
        Some(_) => run(None, &["plugin", "update", MARKETPLACE_PLUGIN, "--scope", "user"]),
        None => run(None, &["plugin", "install", MARKETPLACE_PLUGIN, "--scope", "user"]),
    };
    let ignored = |rows: &[Listed]| {
        winner(rows).is_some_and(|p| declared_elsewhere(&p.errors.to_string()))
    };
    // The organization's install, when it's the one that loads, names its own
    // source (perhaps a mirror): refresh it, never re-point it.
    if !ignored(listed) && winner(listed).is_some_and(|p| p.scope == "managed") {
        run(None, &["plugin", "marketplace", "update", MARKETPLACE]);
        update(listed);
        return None;
    }
    let pinned = Marketplace::Ours(Some(tag(want)));
    let source = format!("{REPO}#{}", tag(want));
    let listed_as = serde_json::json!({ "source": "github", "repo": REPO, "ref": tag(want) });
    let cached = marketplace(claude_dir);
    if cached == Marketplace::Foreign {
        return Some(Blocked::Reason(foreign(claude_dir)));
    }
    // This repo's marketplace, added from another source than settings now
    // list for it (Workbench pinned its own before an organization listed
    // it), is ignored and its plugin won't load: add it again from theirs, in
    // place, then update the install from there.
    if ignored(listed) {
        let Some((spec, declared)) = declared_source(claude_dir, project) else {
            return Some(Blocked::Reason(re_add_by_hand(claude_dir, account_dir, None)));
        };
        // Workbench's own older pin is no source to go back to: add this
        // release's, which moves that pin along.
        let (spec, declared) = match own_pin_version(&declared) {
            Some(_) => (source.clone(), listed_as.clone()),
            None => (spec, declared),
        };
        if let Err(said) = add_marketplace(claude, account_dir, claude_dir, project, &spec, &declared) {
            return Some(Blocked::Reason(format!(
                "Couldn't add the \"{MARKETPLACE}\" marketplace again from {spec}, the source \
                 your settings list for it: {said}"
            )));
        }
        // Unanswered: stop here, so a failed read never passes for nothing
        // installed; the caller asks again.
        let now = self::listed(claude, account_dir, project, READ_DEADLINE)?;
        if ignored(&now) {
            return Some(Blocked::Reason(re_add_by_hand(claude_dir, account_dir, Some(&spec))));
        }
        update(&now);
        return None;
    }
    if cached != pinned {
        // `add` re-points a marketplace of that name in place, keeping its
        // installs; `remove` would uninstall them. Not re-pointed: leave the
        // install alone rather than update it from the old source.
        let added = add_marketplace(
            claude,
            account_dir,
            claude_dir,
            project,
            &source,
            &listed_as,
        );
        if added.as_ref().is_err_and(|said| declared_elsewhere(said)) {
            // Settings list it from their own source, which it already has
            // (else its install would be ignored): update from there.
            if winner(listed).is_none() {
                return Some(Blocked::Declared);
            }
            run(None, &["plugin", "marketplace", "update", MARKETPLACE]);
            update(listed);
            return None;
        }
        if added.is_err() || marketplace(claude_dir) != pinned {
            log::warn!("[claude_plugin] couldn't point {MARKETPLACE} at {source}");
            return None;
        }
    }
    update(listed);
    None
}

/// One repair at a time per Claude config dir (each has its own registry), so
/// a stalled one never holds up another account. Each CLI call has a deadline
/// (`run_claude`), so a wait here is bounded.
static REGISTRIES: Mutex<BTreeMap<PathBuf, Arc<Mutex<()>>>> = Mutex::new(BTreeMap::new());

/// A repair in flight, shared by every launch that needs the same one.
#[derive(Default)]
struct Repair {
    done: Mutex<Option<Result<(), String>>>,
    finished: Condvar,
    /// Launches still waiting on it: none left, a queued repair is dropped.
    waiters: AtomicUsize,
}

type RepairKey = (PathBuf, Option<PathBuf>);

/// In-flight repairs by config dir, and launch folder for a folder's own install.
static REPAIRS: Mutex<BTreeMap<RepairKey, Arc<Repair>>> = Mutex::new(BTreeMap::new());

/// Config dirs whose settings list the marketplace from their own source
/// ([`Blocked::Declared`]) this run, with when a launch first went ahead
/// there for Claude Code to install the plugin.
static DECLARED: Mutex<BTreeMap<PathBuf, Option<Instant>>> = Mutex::new(BTreeMap::new());

/// How long launches go ahead for Claude Code's install from the first; past
/// it nothing came of them (the settings don't turn the plugin on, or the
/// install failed), and one launch is refused saying so, which restarts it.
const DECLARED_GRACE: Duration = Duration::from_secs(5 * 60);

/// Whether a launch with `listed` goes ahead unchecked: nothing is installed
/// yet where settings list the marketplace, and only Claude Code, as it
/// starts, installs the plugin they turn on. Anything installed is judged. A
/// launch in a folder (a real one, not the startup check) starts the grace.
fn awaits_claude(listed: &[Listed], claude_dir: &Path, project: Option<&Path>) -> bool {
    if !listed.is_empty() {
        return false;
    }
    let mut declared = lock(&DECLARED);
    let Some(first) = declared.get_mut(claude_dir) else {
        return false;
    };
    if project.is_some() && first.is_none() {
        *first = Some(Instant::now());
    }
    !first.is_some_and(|at| at.elapsed() >= DECLARED_GRACE)
}

fn never_installed(claude_dir: &Path, account_dir: Option<&Path>) -> String {
    let run = match account_dir {
        Some(dir) => format!("`claude` with CLAUDE_CONFIG_DIR set to \"{}\"", dir.display()),
        None => "`claude`".to_string(),
    };
    format!(
        "Claude Code's settings list the Workbench plugin's marketplace from their own source, \
         but Claude Code hasn't installed {MARKETPLACE_PLUGIN} in {}. Check that those settings \
         also turn it on under enabledPlugins, then run {run} once to install it, or start \
         Claude again.",
        claude_dir.display()
    )
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Drops `key`'s entry if it's still `repair` (a later one may have taken it).
fn forget(repairs: &mut BTreeMap<RepairKey, Arc<Repair>>, key: &RepairKey, repair: &Arc<Repair>) {
    if repairs.get(key).is_some_and(|r| Arc::ptr_eq(r, repair)) {
        repairs.remove(key);
    }
}

/// How long a launch's check may take in all (a client's request gives up at
/// 30s); past it a fix carries on in the background and the launch is refused.
const LAUNCH_BUDGET: Duration = Duration::from_secs(25);

fn ask(
    claude: &Path,
    account_dir: Option<&Path>,
    project: Option<&Path>,
    deadline: Duration,
) -> Result<Vec<Listed>> {
    listed(claude, account_dir, project, deadline).ok_or_else(|| {
        anyhow!(
            "Couldn't ask Claude Code about its Workbench plugin \
             (`claude plugin list --json` failed)."
        )
    })
}

fn turned_off() -> anyhow::Error {
    anyhow!(
        "The Workbench plugin is turned off in Claude Code's settings for this folder. \
         Workbench needs it to run Claude: set \"{MARKETPLACE_PLUGIN}\" to true under \
         enabledPlugins."
    )
}

fn still_installing(want: &str) -> anyhow::Error {
    anyhow!("Claude Code's Workbench plugin {want} is still being installed; try again in a moment.")
}

/// Ok when Claude Code under `claude_dir` loads the plugin at `want` (in
/// `project`, when given), after installing or updating it if it didn't; else
/// why not, for the person.
pub(super) fn ensure_in(
    claude: &Path,
    account_dir: Option<&Path>,
    claude_dir: &Path,
    project: Option<&Path>,
    want: &str,
) -> Result<()> {
    let started = Instant::now();
    let left = || LAUNCH_BUDGET.saturating_sub(started.elapsed());
    let initial = ask(claude, account_dir, project, READ_DEADLINE)?;
    match judge(&initial, claude_dir, want) {
        Verdict::Ready => return Ok(()),
        Verdict::TurnedOff => return Err(turned_off()),
        Verdict::Wrong(_) if awaits_claude(&initial, claude_dir, project) => return Ok(()),
        Verdict::Wrong(_) => {}
    }
    // One repair per account unless the install that loads is this folder's
    // own: launches in other folders and the startup check share it.
    let folders_own =
        winner(&initial).is_some_and(|p| matches!(p.scope.as_str(), "local" | "project"));
    let key = (
        claude_dir.to_path_buf(),
        project.filter(|_| folders_own).map(Path::to_path_buf),
    );
    let repair = {
        let mut repairs = lock(&REPAIRS);
        let repair = match repairs.get(&key) {
            Some(running) => running.clone(),
            None => {
                let repair = Arc::new(Repair::default());
                repairs.insert(key.clone(), repair.clone());
                spawn_repair(claude, account_dir, key, repair.clone(), want);
                repair
            }
        };
        repair.waiters.fetch_add(1, Ordering::SeqCst);
        repair
    };
    let done = repair
        .finished
        .wait_timeout_while(lock(&repair.done), left(), |done| done.is_none())
        .unwrap_or_else(|e| e.into_inner())
        .0
        .clone();
    repair.waiters.fetch_sub(1, Ordering::SeqCst);
    match done {
        Some(Err(e)) => Err(anyhow!(e)),
        // An account-wide repair checked no folder: check this one, in what's left.
        Some(Ok(())) if project.is_some() && !folders_own => {
            if left().is_zero() {
                return Err(still_installing(want));
            }
            let now = ask(claude, account_dir, project, left().min(READ_DEADLINE))?;
            match judge(&now, claude_dir, want) {
                Verdict::Ready => Ok(()),
                Verdict::TurnedOff => Err(turned_off()),
                Verdict::Wrong(_) if awaits_claude(&now, claude_dir, project) => Ok(()),
                Verdict::Wrong(why) => bail!(why),
            }
        }
        Some(Ok(())) => Ok(()),
        None => Err(still_installing(want)),
    }
}

/// Runs `key`'s repair on its own thread, publishing the result to `repair`.
fn spawn_repair(
    claude: &Path,
    account_dir: Option<&Path>,
    key: RepairKey,
    repair: Arc<Repair>,
    want: &str,
) {
    let (claude, account_dir, want) = (
        claude.to_path_buf(),
        account_dir.map(Path::to_path_buf),
        want.to_string(),
    );
    std::thread::spawn(move || {
        // Checked once it's this repair's turn, atomically with launches joining it.
        let wanted = || {
            let mut repairs = lock(&REPAIRS);
            let wanted = repair.waiters.load(Ordering::SeqCst) > 0;
            if !wanted {
                forget(&mut repairs, &key, &repair);
            }
            wanted
        };
        let (claude_dir, project) = &key;
        let done = fix(&claude, account_dir.as_deref(), claude_dir, project.as_deref(), &want, &wanted)
            .map_err(|e| format!("{e:#}"));
        if let Err(e) = &done {
            log::warn!("[claude_plugin] {e}");
        }
        *lock(&repair.done) = Some(done);
        repair.finished.notify_all();
        forget(&mut lock(&REPAIRS), &key, &repair);
    });
}

/// [`ensure_in`]'s repair, under its config dir's lock; skipped when nobody
/// waits for it any more (`wanted`). Account-wide (no `project`), whether the
/// plugin is on is each folder's call, so only its version is repaired here.
fn fix(
    claude: &Path,
    account_dir: Option<&Path>,
    claude_dir: &Path,
    project: Option<&Path>,
    want: &str,
    wanted: &dyn Fn() -> bool,
) -> Result<()> {
    let registry = lock(&REGISTRIES)
        .entry(claude_dir.to_path_buf())
        .or_default()
        .clone();
    let _registry = lock(&registry);
    if !wanted() {
        bail!("no launch waits for this repair any more");
    }
    let look = || -> Result<Vec<Listed>> {
        let rows = ask(claude, account_dir, project, READ_DEADLINE)?;
        Ok(match project {
            Some(_) => rows,
            // The organization turning its own copy off is its call, not a folder's.
            None => rows
                .into_iter()
                .map(|p| Listed {
                    enabled: p.enabled || p.scope != "managed",
                    ..p
                })
                .collect(),
        })
    };
    let now = look()?;
    // Another repair under this registry may have done it meanwhile.
    let blocked = match judge(&now, claude_dir, want) {
        Verdict::Ready => return Ok(()),
        Verdict::TurnedOff => return Err(turned_off()),
        Verdict::Wrong(_) => bring_to(claude, account_dir, claude_dir, project, &now, want),
    };
    if blocked == Some(Blocked::Declared) {
        lock(&DECLARED).entry(claude_dir.to_path_buf()).or_default();
    }
    let after = look()?;
    match judge(&after, claude_dir, want) {
        Verdict::Ready => {
            log::info!(
                "[claude_plugin] Workbench plugin {want} ready in {}",
                claude_dir.display()
            );
            Ok(())
        }
        Verdict::TurnedOff => Err(turned_off()),
        // Waiting on Workbench would never end: the install comes with Claude.
        Verdict::Wrong(_) if awaits_claude(&after, claude_dir, project) => {
            log::info!(
                "[claude_plugin] Claude Code's settings list {MARKETPLACE_PLUGIN} from their own \
                 source; Claude Code installs it as it starts in {}",
                claude_dir.display()
            );
            Ok(())
        }
        Verdict::Wrong(why) => bail!(match blocked {
            Some(Blocked::Reason(reason)) => reason,
            Some(Blocked::Declared) if after.is_empty() => {
                // Said once: the next launch goes ahead again, for Claude Code's install.
                lock(&DECLARED).insert(claude_dir.to_path_buf(), None);
                never_installed(claude_dir, account_dir)
            }
            _ => why,
        }),
    }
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

    fn row(scope: &str, version: &str, enabled: bool) -> Listed {
        Listed {
            id: MARKETPLACE_PLUGIN.into(),
            scope: scope.into(),
            version: version.into(),
            enabled,
            ..Listed::default()
        }
    }

    #[test]
    fn reads_the_marketplace_cache_and_the_registry() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        fs::create_dir_all(dir.join("plugins")).unwrap();
        let write = |name: &str, value: Value| {
            fs::write(dir.join("plugins").join(name), value.to_string()).unwrap()
        };
        assert_eq!(marketplace(dir), Marketplace::Missing);
        let known = |s: Value| json!({ "workbench": { "source": s } });
        write(
            "known_marketplaces.json",
            known(json!({ "source": "github", "repo": "starkey-digital/workbench" })),
        );
        assert_eq!(marketplace(dir), Marketplace::Ours(None));
        write(
            "known_marketplaces.json",
            known(json!({ "source": "github", "repo": "starkey-digital/workbench", "ref": "plugin-v0.70.0" })),
        );
        assert_eq!(
            marketplace(dir),
            Marketplace::Ours(Some("plugin-v0.70.0".into()))
        );
        write(
            "known_marketplaces.json",
            known(json!({ "source": "github", "repo": "someone/workbench" })),
        );
        assert_eq!(marketplace(dir), Marketplace::Foreign);

        assert!(!is_installed(dir, None));
        write(
            "installed_plugins.json",
            json!({ "plugins": { "workbench@workbench": [
                { "scope": "local", "projectPath": "/elsewhere", "version": "0.70.0" }
            ] } }),
        );
        assert!(!is_installed(dir, None), "one folder's install");
        write(
            "installed_plugins.json",
            json!({ "plugins": { "workbench@workbench": [{ "scope": "user", "version": "0.70.0" }] } }),
        );
        assert!(is_installed(dir, None));
    }

    #[test]
    fn a_launch_needs_the_exact_version_of_the_install_that_loads() {
        assert_eq!(verdict(&[row("user", "0.70.0", true)], "0.70.0"), Verdict::Ready);
        assert_eq!(verdict(&[row("user", "0.70.0", false)], "0.70.0"), Verdict::TurnedOff);
        let wrong = |rows: &[Listed], want: &str| match verdict(rows, want) {
            Verdict::Wrong(why) => why,
            other => panic!("{other:?}"),
        };
        assert!(wrong(&[], "0.70.0").contains("isn't installed"));
        assert!(wrong(&[row("user", "0.71.0", true)], "0.70.0").contains("Update Workbench"));
        assert!(wrong(&[row("user", "0.9.0", true)], "0.70.0").contains("updating it failed"));
        // The organization's loads, whatever the person installed; a folder's
        // over the person's.
        let both = [row("user", "0.70.0", true), row("managed", "0.69.0", true)];
        assert!(matches!(verdict(&both, "0.70.0"), Verdict::Wrong(_)));
        assert_eq!(verdict(&both, "0.69.0"), Verdict::Ready);
        let here = [row("user", "0.70.0", true), row("local", "0.69.0", true)];
        assert_eq!(verdict(&here, "0.69.0"), Verdict::Ready);
        // Turned off where it would win: the next one loads.
        let off = [row("user", "0.70.0", true), row("local", "0.69.0", false)];
        assert_eq!(verdict(&off, "0.70.0"), Verdict::Ready);
        // An install Claude Code couldn't load doesn't count.
        let broken = Listed {
            errors: json!(["plugin.json is missing"]),
            ..row("user", "0.70.0", true)
        };
        assert!(wrong(&[broken], "0.70.0").contains("plugin.json is missing"));
    }

    #[test]
    fn only_this_folders_installs_apply() {
        let tmp = tempfile::tempdir().unwrap();
        let (here, there) = (tmp.path().join("here"), tmp.path().join("there"));
        fs::create_dir_all(&here).unwrap();
        let rows = json!([
            { "id": "workbench@workbench", "scope": "user", "version": "0.70.0", "enabled": true },
            { "id": "workbench@workbench", "scope": "local", "version": "0.71.0", "enabled": true,
              "projectPath": here },
            { "id": "workbench@workbench", "scope": "local", "version": "0.72.0", "enabled": false,
              "projectPath": there },
            { "id": "workbench@inline", "scope": "session", "version": "0.0.0-dev", "enabled": true },
            { "id": "other@x", "scope": "user", "version": "1.0.0", "enabled": true, "errors": "?" }
        ]);
        let versions = |project: Option<&Path>| -> Vec<String> {
            let all: Vec<Listed> = serde_json::from_value(rows.clone()).unwrap();
            applicable(all, project).into_iter().map(|p| p.version).collect()
        };
        assert_eq!(versions(Some(here.as_path())), ["0.70.0", "0.71.0"]);
        assert_eq!(versions(None), ["0.70.0"]);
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

    /// A stand-in `claude`: answers `plugin list` from a file in its
    /// `CLAUDE_CONFIG_DIR`, logs every other call to `argv.log`, and an install
    /// or update leaves `installs` as what `plugin list` shows. `add-fails` in
    /// that folder fails `marketplace add`; `add-declared` refuses it as the
    /// CLI does when settings list the marketplace from another source
    /// (`pin-must-match`: unless `settings.json` has the added ref); with
    /// `after-add.json` there, an add leaves that as what `plugin list` shows.
    #[cfg(unix)]
    fn fake_claude(dir: &Path, installs: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        const SCRIPT: &str = r#"#!/bin/sh
d="$CLAUDE_CONFIG_DIR"
case "$*" in
  'plugin list --json') cat "$d/list.json" 2>/dev/null || echo '[]'; exit 0;;
esac
echo "$*" >> "$d/argv.log"
case "$*" in
  'plugin marketplace add '*)
    [ -e "$d/add-fails" ] && exit 1
    if [ -e "$d/add-declared" ] || { [ -e "$d/pin-must-match" ] && ! grep -q "\"${4#*#}\"" "$d/settings.json"; }; then
      echo 'Failed to add marketplace: Cannot add marketplace "workbench": its source does not match its extraKnownMarketplaces entry in user or managed settings' >&2
      exit 1
    fi
    mkdir -p "$d/plugins"
    printf '{"workbench":{"source":{"source":"github","repo":"starkey-digital/workbench","ref":"%s"}}}' "${4#*#}" > "$d/plugins/known_marketplaces.json"
    if [ -e "$d/after-add.json" ]; then cp "$d/after-add.json" "$d/list.json"; fi;;
  'plugin install '*|'plugin update '*) echo 'INSTALLS' > "$d/list.json";;
esac
"#;
        let claude = dir.join("claude");
        fs::write(&claude, SCRIPT.replace("INSTALLS", installs)).unwrap();
        fs::set_permissions(&claude, fs::Permissions::from_mode(0o755)).unwrap();
        claude
    }

    #[cfg(unix)]
    fn account(tmp: &Path) -> PathBuf {
        let dir = tmp.join("account");
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[cfg(unix)]
    fn calls(dir: &Path) -> String {
        fs::read_to_string(dir.join("argv.log")).unwrap_or_default()
    }

    #[cfg(unix)]
    const USER_0_70: &str =
        r#"[{"id":"workbench@workbench","scope":"user","version":"0.70.0","enabled":true}]"#;

    #[cfg(unix)]
    #[test]
    fn installs_its_own_version_then_re_points_in_place() {
        let tmp = tempfile::tempdir().unwrap();
        let claude = fake_claude(tmp.path(), USER_0_70);
        let dir = account(tmp.path());
        let ensure = |want: &str| ensure_in(&claude, Some(dir.as_path()), &dir, None, want);

        ensure("0.70.0").unwrap();
        ensure("0.70.0").unwrap();
        assert_eq!(
            calls(&dir),
            "plugin marketplace add starkey-digital/workbench#plugin-v0.70.0\n\
             plugin install workbench@workbench --scope user\n",
            "installed once, then nothing to do"
        );

        // A newer Workbench re-points the marketplace at its own tag, in place
        // (this fake still installs 0.70.0, so the launch is refused).
        fs::remove_file(dir.join("argv.log")).unwrap();
        let err = ensure("0.71.0").unwrap_err();
        assert!(err.to_string().contains("updating it failed"), "{err}");
        assert_eq!(
            calls(&dir),
            "plugin marketplace add starkey-digital/workbench#plugin-v0.71.0\n\
             plugin update workbench@workbench --scope user\n"
        );

        // A re-point that fails leaves the install alone.
        fs::remove_file(dir.join("argv.log")).unwrap();
        fs::write(dir.join("add-fails"), "").unwrap();
        assert!(ensure("0.72.0").is_err());
        assert_eq!(
            calls(&dir),
            "plugin marketplace add starkey-digital/workbench#plugin-v0.72.0\n"
        );
    }

    #[cfg(unix)]
    #[test]
    fn leaves_an_organizations_listing_its_source() {
        let tmp = tempfile::tempdir().unwrap();
        let claude = fake_claude(
            tmp.path(),
            r#"[{"id":"workbench@workbench","scope":"managed","version":"0.70.0","enabled":true}]"#,
        );
        let dir = account(tmp.path());
        fs::write(
            dir.join("list.json"),
            r#"[{"id":"workbench@workbench","scope":"managed","version":"0.69.0","enabled":true}]"#,
        )
        .unwrap();

        ensure_in(&claude, Some(dir.as_path()), &dir, None, "0.70.0").unwrap();
        assert_eq!(
            calls(&dir),
            "plugin marketplace update workbench\n\
             plugin update workbench@workbench --scope managed\n"
        );
    }

    #[cfg(unix)]
    #[test]
    fn an_organizations_listing_not_yet_installed_lets_claude_install_it() {
        let tmp = tempfile::tempdir().unwrap();
        let claude = fake_claude(tmp.path(), USER_0_70);
        let dir = account(tmp.path());
        let project = tmp.path().join("project");
        fs::create_dir_all(&project).unwrap();
        fs::write(dir.join("add-declared"), "").unwrap();
        let ensure =
            || ensure_in(&claude, Some(dir.as_path()), &dir, Some(project.as_path()), "0.71.0");

        // Nothing installed, and the CLI won't take Workbench's source: the
        // launch goes ahead, for Claude Code to install the organization's copy.
        ensure().unwrap();
        assert_eq!(
            calls(&dir),
            "plugin marketplace add starkey-digital/workbench#plugin-v0.71.0\n",
            "no install of its own over the organization's listing"
        );
        // The next launch, still before Claude Code installed it, asks nothing more.
        fs::remove_file(dir.join("argv.log")).unwrap();
        ensure().unwrap();
        assert_eq!(calls(&dir), "");

        // Something installed is judged: a stale copy still refuses the launch.
        fs::write(dir.join("list.json"), USER_0_70).unwrap();
        assert!(ensure().is_err());
    }

    /// One install row at `scope` and `version`, with load `errors`.
    #[cfg(unix)]
    fn row_json(scope: &str, version: &str, errors: Value) -> String {
        json!([{ "id": "workbench@workbench", "scope": scope, "version": version,
                 "enabled": true, "errors": errors }])
        .to_string()
    }

    /// An account where Workbench pinned its own tag before the organization
    /// listed `release`, so Claude Code ignores the marketplace.
    #[cfg(unix)]
    fn ignored_marketplace(dir: &Path, scope: &str, version: &str) {
        fs::write(
            dir.join("remote-settings.json"),
            json!({ "extraKnownMarketplaces": { "workbench": { "source": {
                "source": "github", "repo": "starkey-digital/workbench", "ref": "release"
            } } } })
            .to_string(),
        )
        .unwrap();
        let ignored = "Marketplace workbench is added but ignored. Its source doesn't match its \
                       extraKnownMarketplaces entry in user or managed settings.";
        fs::write(dir.join("list.json"), row_json(scope, version, json!([ignored]))).unwrap();
        fs::write(dir.join("after-add.json"), row_json(scope, version, json!([]))).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn re_adds_an_ignored_marketplace_from_the_source_settings_list() {
        let tmp = tempfile::tempdir().unwrap();
        let claude = fake_claude(tmp.path(), &row_json("managed", "0.71.0", json!([])));
        let dir = account(tmp.path());
        ignored_marketplace(&dir, "managed", "0.71.0");

        ensure_in(&claude, Some(dir.as_path()), &dir, None, "0.71.0").unwrap();
        assert_eq!(
            calls(&dir),
            "plugin marketplace add starkey-digital/workbench#release\n\
             plugin update workbench@workbench --scope managed\n"
        );
    }

    #[cfg(unix)]
    #[test]
    fn updates_the_persons_stale_copy_once_the_marketplace_is_re_added() {
        let tmp = tempfile::tempdir().unwrap();
        let claude = fake_claude(tmp.path(), &row_json("user", "0.71.0", json!([])));
        let dir = account(tmp.path());
        ignored_marketplace(&dir, "user", "0.70.0");

        ensure_in(&claude, Some(dir.as_path()), &dir, None, "0.71.0").unwrap();
        assert_eq!(
            calls(&dir),
            "plugin marketplace add starkey-digital/workbench#release\n\
             plugin update workbench@workbench --scope user\n"
        );

        // The next Workbench: its own tag is refused, and the install updates
        // from the source the settings list (the fake still installs 0.71.0).
        fs::remove_file(dir.join("argv.log")).unwrap();
        fs::write(dir.join("add-declared"), "").unwrap();
        assert!(ensure_in(&claude, Some(dir.as_path()), &dir, None, "0.72.0").is_err());
        assert_eq!(
            calls(&dir),
            "plugin marketplace add starkey-digital/workbench#plugin-v0.72.0\n\
             plugin marketplace update workbench\n\
             plugin update workbench@workbench --scope user\n"
        );
    }

    #[cfg(unix)]
    #[test]
    fn an_ignored_marketplace_with_no_readable_source_says_what_to_do() {
        let tmp = tempfile::tempdir().unwrap();
        let claude = fake_claude(tmp.path(), USER_0_70);
        let dir = account(tmp.path());
        ignored_marketplace(&dir, "user", "0.70.0");
        fs::remove_file(dir.join("remote-settings.json")).unwrap();

        let err = ensure_in(&claude, Some(dir.as_path()), &dir, None, "0.71.0").unwrap_err();
        assert!(err.to_string().contains("claude plugin marketplace add"), "{err}");
        assert!(err.to_string().contains("CLAUDE_CONFIG_DIR"), "{err}");
        assert_eq!(calls(&dir), "", "nothing re-pointed by guess");
    }

    #[cfg(unix)]
    #[test]
    fn an_ignored_marketplace_listed_from_a_mirror_is_left_to_the_person() {
        let tmp = tempfile::tempdir().unwrap();
        let claude = fake_claude(tmp.path(), USER_0_70);
        let dir = account(tmp.path());
        ignored_marketplace(&dir, "user", "0.70.0");
        fs::write(
            dir.join("remote-settings.json"),
            json!({ "extraKnownMarketplaces": { "workbench": { "source": {
                "source": "git", "url": "https://git.example/mirror/workbench.git", "ref": "release"
            } } } })
            .to_string(),
        )
        .unwrap();

        let err = ensure_in(&claude, Some(dir.as_path()), &dir, None, "0.71.0").unwrap_err();
        assert!(err.to_string().contains("claude plugin marketplace add"), "{err}");
        assert_eq!(calls(&dir), "", "nothing re-pointed at another repo");
    }

    /// The person's `settings.json` with the marketplace listed at `git_ref`.
    #[cfg(unix)]
    fn user_pin(dir: &Path, git_ref: &str) {
        fs::write(
            dir.join("settings.json"),
            json!({ "model": "opus", "extraKnownMarketplaces": {
                "workbench": { "source": {
                    "source": "github", "repo": "starkey-digital/workbench", "ref": git_ref
                } },
                "other": { "source": { "source": "github", "repo": "o/r" } }
            } })
            .to_string(),
        )
        .unwrap();
    }

    #[cfg(unix)]
    fn pinned_ref(dir: &Path) -> Value {
        read_json(&dir.join("settings.json")).unwrap()["extraKnownMarketplaces"]["workbench"]
            ["source"]["ref"]
            .clone()
    }

    #[cfg(unix)]
    #[test]
    fn moves_its_own_pin_in_the_persons_settings_to_the_new_release() {
        let tmp = tempfile::tempdir().unwrap();
        let claude = fake_claude(tmp.path(), &row_json("user", "0.71.0", json!([])));
        let dir = account(tmp.path());
        fs::write(dir.join("list.json"), USER_0_70).unwrap();
        fs::write(dir.join("pin-must-match"), "").unwrap();
        user_pin(&dir, "plugin-v0.70.0");

        ensure_in(&claude, Some(dir.as_path()), &dir, None, "0.71.0").unwrap();
        assert_eq!(
            calls(&dir),
            "plugin marketplace add starkey-digital/workbench#plugin-v0.71.0\n\
             plugin marketplace add starkey-digital/workbench#plugin-v0.71.0\n\
             plugin update workbench@workbench --scope user\n"
        );
        assert_eq!(pinned_ref(&dir), "plugin-v0.71.0");
        let settings = read_json(&dir.join("settings.json")).unwrap();
        assert_eq!(settings["model"], "opus", "the rest of the file kept");
        assert!(settings["extraKnownMarketplaces"]["other"].is_object());
    }

    #[cfg(unix)]
    #[test]
    fn leaves_a_pin_the_person_chose_or_an_organization_overrides() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = account(tmp.path());
        let ours = json!({ "source": "github", "repo": "starkey-digital/workbench", "ref": "plugin-v0.71.0" });

        user_pin(&dir, "release");
        assert_eq!(repin_own(&dir, None, &ours), None, "a ref the person chose");
        assert_eq!(pinned_ref(&dir), "release");

        user_pin(&dir, "plugin-v0.70.0");
        fs::write(
            dir.join("remote-settings.json"),
            json!({ "extraKnownMarketplaces": { "workbench": { "source": {
                "source": "github", "repo": "starkey-digital/workbench", "ref": "release"
            } } } })
            .to_string(),
        )
        .unwrap();
        assert_eq!(repin_own(&dir, None, &ours), None, "the organization lists another source");
        assert_eq!(pinned_ref(&dir), "plugin-v0.70.0");

        // Re-adding from the organization's source moves the old pin to match it.
        let release =
            json!({ "ref": "release", "repo": "starkey-digital/workbench", "source": "github" });
        assert!(repin_own(&dir, None, &release).is_some());
        assert_eq!(pinned_ref(&dir), "release");
    }

    #[cfg(unix)]
    #[test]
    fn moves_the_pin_from_home_but_never_back_to_an_older_release() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        let dir = home.join(".claude");
        fs::create_dir_all(&dir).unwrap();
        let tag = |v: &str| json!({ "source": "github", "repo": "starkey-digital/workbench", "ref": v });

        // From home, the folder's settings are the person's: not a listing above.
        user_pin(&dir, "plugin-v0.70.0");
        assert!(repin_own(&dir, Some(home), &tag("plugin-v0.71.0")).is_some());
        assert_eq!(pinned_ref(&dir), "plugin-v0.71.0");

        assert_eq!(repin_own(&dir, None, &tag("plugin-v0.70.5")), None, "an older Workbench");
        assert_eq!(pinned_ref(&dir), "plugin-v0.71.0");
    }

    #[cfg(unix)]
    #[test]
    fn a_retry_that_fails_puts_the_pin_back() {
        let tmp = tempfile::tempdir().unwrap();
        let claude = fake_claude(tmp.path(), USER_0_70);
        let dir = account(tmp.path());
        fs::write(dir.join("list.json"), USER_0_70).unwrap();
        fs::write(dir.join("add-declared"), "").unwrap();
        user_pin(&dir, "plugin-v0.70.0");

        assert!(ensure_in(&claude, Some(dir.as_path()), &dir, None, "0.71.0").is_err());
        assert_eq!(
            calls(&dir),
            "plugin marketplace add starkey-digital/workbench#plugin-v0.71.0\n\
             plugin marketplace add starkey-digital/workbench#plugin-v0.71.0\n\
             plugin marketplace update workbench\n\
             plugin update workbench@workbench --scope user\n"
        );
        assert_eq!(pinned_ref(&dir), "plugin-v0.70.0");
    }

    #[test]
    fn spells_a_listed_source_as_marketplace_add_takes_it() {
        let spec = |v: Value| add_spec(&v);
        assert_eq!(
            spec(json!({ "source": "github", "repo": "o/r", "ref": "release" })).as_deref(),
            Some("o/r#release")
        );
        assert_eq!(
            spec(json!({ "source": "git", "url": "https://git.example/o/r.git" })).as_deref(),
            Some("https://git.example/o/r.git")
        );
        // A field an add would drop, or another kind: by hand.
        assert_eq!(spec(json!({ "source": "github", "repo": "o/r", "path": "x" })), None);
        assert_eq!(spec(json!({ "source": "url", "url": "https://x/marketplace.json" })), None);
        assert_eq!(spec(json!({ "source": "directory", "path": "/x" })), None);
    }

    #[cfg(unix)]
    #[test]
    fn any_other_failed_add_refuses_a_launch_with_nothing_installed() {
        let tmp = tempfile::tempdir().unwrap();
        let claude = fake_claude(tmp.path(), USER_0_70);
        let dir = account(tmp.path());
        fs::write(dir.join("add-fails"), "").unwrap();
        let err = ensure_in(&claude, Some(dir.as_path()), &dir, None, "0.71.0").unwrap_err();
        assert!(err.to_string().contains("isn't installed"), "{err}");
    }

    #[cfg(unix)]
    #[test]
    fn updates_this_folders_own_install_where_it_is() {
        let tmp = tempfile::tempdir().unwrap();
        let claude = fake_claude(
            tmp.path(),
            r#"[{"id":"workbench@workbench","scope":"local","version":"0.71.0","enabled":true,"projectPath":"PROJECT"}]"#,
        );
        let dir = account(tmp.path());
        let project = tmp.path().join("project");
        fs::create_dir_all(&project).unwrap();
        // The fake writes its rows verbatim: put the folder in.
        let script = fs::read_to_string(&claude).unwrap();
        fs::write(&claude, script.replace("PROJECT", &project.display().to_string())).unwrap();
        fs::write(
            dir.join("list.json"),
            json!([
                { "id": "workbench@workbench", "scope": "user", "version": "0.71.0", "enabled": true },
                { "id": "workbench@workbench", "scope": "local", "version": "0.70.0", "enabled": true,
                  "projectPath": project }
            ])
            .to_string(),
        )
        .unwrap();

        ensure_in(&claude, Some(dir.as_path()), &dir, Some(project.as_path()), "0.71.0").unwrap();
        assert_eq!(
            calls(&dir),
            "plugin marketplace add starkey-digital/workbench#plugin-v0.71.0\n\
             plugin update workbench@workbench --scope local\n"
        );

        // Turned off there, it doesn't load: the person's install is the one to update.
        fs::remove_file(dir.join("argv.log")).unwrap();
        fs::write(
            dir.join("list.json"),
            json!([
                { "id": "workbench@workbench", "scope": "user", "version": "0.70.0", "enabled": true },
                { "id": "workbench@workbench", "scope": "local", "version": "0.69.0", "enabled": false,
                  "projectPath": project }
            ])
            .to_string(),
        )
        .unwrap();
        let _ = ensure_in(&claude, Some(dir.as_path()), &dir, Some(project.as_path()), "0.71.0");
        assert_eq!(calls(&dir), "plugin update workbench@workbench --scope user\n");
    }

    #[cfg(unix)]
    #[test]
    fn a_plugin_turned_off_is_named_not_launched_without() {
        let tmp = tempfile::tempdir().unwrap();
        let claude = fake_claude(tmp.path(), USER_0_70);
        let dir = account(tmp.path());
        fs::write(
            dir.join("list.json"),
            r#"[{"id":"workbench@workbench","scope":"user","version":"0.70.0","enabled":false}]"#,
        )
        .unwrap();

        let err = ensure_in(&claude, Some(dir.as_path()), &dir, None, "0.70.0").unwrap_err();
        assert!(err.to_string().contains("turned off"), "{err}");
        assert_eq!(calls(&dir), "", "nothing to fix");
    }
}
