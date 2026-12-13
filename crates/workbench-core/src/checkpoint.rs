//! Worktree checkpoints, one per chat message: what every file looked like
//! when the message was sent. They give a turn's diff (one message's
//! checkpoint to the next) and let a rewind put the files back.
//!
//! A checkpoint is a commit of the whole worktree (tracked files plus
//! untracked ones `.gitignore` doesn't exclude), built in a temporary index so
//! the real index, HEAD and stash are never touched, and kept under
//! `refs/workbench/checkpoints/<message id>`. Refs are shared by every linked
//! worktree of a repository, so each commit names the worktree it was taken
//! in, and a restore or a diff against the files refuses another worktree's.

use std::ffi::OsStr;
use std::fs;
use std::path::{Component, Path, PathBuf};

use anyhow::{bail, Context, Result};
use serde::Serialize;

use crate::git::{git_bytes, git_output, git_output_env};

const PREFIX: &str = "refs/workbench/checkpoints/";
/// Checkpoints kept per repository; the oldest beyond this are dropped.
const KEEP: usize = 500;
/// A diff past this is cut, like a file preview.
const DIFF_LIMIT: usize = 1024 * 1024;
/// Paths per `checkout-index` call, well inside any OS's argument limit.
const CHUNK: usize = 200;
/// The commit message line naming the worktree a checkpoint was taken in.
const WORKTREE: &str = "Workbench-Worktree: ";

/// Which changes a diff shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope<'a> {
    /// From this message's checkpoint to the next message's, or to the
    /// worktree as it is now when `to` is `None` (the latest turn).
    Turn { from: &'a str, to: Option<&'a str> },
    /// HEAD to the worktree, untracked files included.
    Uncommitted,
    /// Where this branch left the default branch, to the worktree.
    Branch,
}

/// A file restore or its preview, in the shape the chat's rewind panel reads
/// (the Agent SDK's `RewindFilesResult`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Restore {
    pub can_rewind: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Absolute paths.
    pub files_changed: Vec<String>,
    /// Lines the restore adds back and takes out.
    pub insertions: u64,
    pub deletions: u64,
}

impl Restore {
    fn refused(error: &str) -> Self {
        Self {
            can_rewind: false,
            error: Some(error.into()),
            files_changed: Vec::new(),
            insertions: 0,
            deletions: 0,
        }
    }
}

const NO_CHECKPOINT: &str =
    "no checkpoint for this message (it was sent before Workbench kept them, or outside a git repository)";
const OTHER_WORKTREE: &str = "this message's checkpoint was taken in another worktree";

struct Repo {
    top: String,
    git_dir: PathBuf,
}

/// The worktree as it was at one moment, not yet saved under a message.
pub struct Snapshot {
    repo: Repo,
    tree: String,
}

/// The repository `cwd` is in; `None` outside one (or in a bare one).
fn repo(cwd: &Path) -> Option<Repo> {
    let out = git_output(
        &["rev-parse", "--show-toplevel", "--absolute-git-dir"],
        cwd.to_str()?,
    )
    .ok()?;
    let mut lines = out.lines();
    Some(Repo {
        top: lines.next()?.to_string(),
        git_dir: PathBuf::from(lines.next()?),
    })
}

/// Message ids become ref names: only the characters a UUID or a Codex item id use.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn ref_name(id: &str) -> String {
    format!("{PREFIX}{id}")
}

/// An index file of our own next to the real one, removed when dropped.
struct TempIndex(PathBuf);

impl TempIndex {
    /// Starts as a copy of the real index, so `git add` reuses its stat cache
    /// instead of hashing every file again.
    fn new(repo: &Repo) -> Result<Self> {
        let path = repo
            .git_dir
            .join(format!("workbench-index-{}", uuid::Uuid::new_v4()));
        let real = repo.git_dir.join("index");
        if real.exists() {
            fs::copy(&real, &path).context("could not copy the git index")?;
        }
        Ok(Self(path))
    }

    fn env(&self) -> [(&str, &str); 1] {
        [("GIT_INDEX_FILE", self.0.to_str().unwrap_or_default())]
    }
}

impl Drop for TempIndex {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
        let _ = fs::remove_file(self.0.with_extension("lock"));
    }
}

/// The worktree as a tree object, untracked files included.
fn worktree_tree(repo: &Repo) -> Result<String> {
    let index = TempIndex::new(repo)?;
    git_output_env(&["add", "-A"], &repo.top, &index.env())?;
    git_output_env(&["write-tree"], &repo.top, &index.env())
}

fn empty_tree(repo: &Repo) -> Result<String> {
    // `mktree` with nothing on stdin; works for SHA-1 and SHA-256 repositories.
    git_output(&["mktree"], &repo.top)
}

/// The worktree `cwd` is in, as it is now; `None` outside a repository.
pub fn capture(cwd: &Path) -> Result<Option<Snapshot>> {
    let Some(repo) = repo(cwd) else {
        return Ok(None);
    };
    let tree = worktree_tree(&repo)?;
    Ok(Some(Snapshot { repo, tree }))
}

/// A message's checkpoint and the worktree it was taken in.
fn checkpoint(repo: &Repo, id: &str) -> Option<(String, String)> {
    if !valid_id(id) {
        return None;
    }
    let spec = format!("{}^{{commit}}", ref_name(id));
    let commit = git_output(&["rev-parse", "--verify", "--quiet", &spec], &repo.top).ok()?;
    let body = git_output(&["cat-file", "commit", &commit], &repo.top).ok()?;
    let worktree = body
        .lines()
        .find_map(|l| l.strip_prefix(WORKTREE))
        .unwrap_or_default()
        .to_string();
    Some((commit, worktree))
}

/// This worktree's checkpoint for `id`: `Err` when it belongs to another.
fn own_checkpoint(repo: &Repo, id: &str) -> Result<Option<String>> {
    match checkpoint(repo, id) {
        Some((commit, worktree)) if worktree == repo.top => Ok(Some(commit)),
        Some(_) => bail!("{OTHER_WORKTREE}"),
        None => Ok(None),
    }
}

/// Save the worktree as it is now as `message_id`'s checkpoint.
pub fn record(cwd: &Path, message_id: &str) -> Result<bool> {
    if !valid_id(message_id) {
        bail!("not a message id: {message_id}");
    }
    match capture(cwd)? {
        Some(snapshot) => save(&snapshot, message_id),
        None => Ok(false),
    }
}

/// Save a snapshot taken earlier (as a prompt was sent) as `message_id`'s
/// checkpoint. False when the message already has one.
pub fn save(snapshot: &Snapshot, message_id: &str) -> Result<bool> {
    if !valid_id(message_id) {
        bail!("not a message id: {message_id}");
    }
    let repo = &snapshot.repo;
    if checkpoint(repo, message_id).is_some() {
        return Ok(false);
    }
    let who = [
        ("GIT_AUTHOR_NAME", "Workbench"),
        ("GIT_AUTHOR_EMAIL", "workbench@localhost"),
        ("GIT_COMMITTER_NAME", "Workbench"),
        ("GIT_COMMITTER_EMAIL", "workbench@localhost"),
    ];
    let message = format!(
        "Workbench checkpoint {message_id}\n\n{WORKTREE}{}",
        repo.top
    );
    let commit = git_output_env(
        &[
            "-c",
            "commit.gpgSign=false",
            "commit-tree",
            &snapshot.tree,
            "-m",
            &message,
        ],
        &repo.top,
        &who,
    )?;
    git_output(&["update-ref", &ref_name(message_id), &commit], &repo.top)?;
    prune(repo);
    Ok(true)
}

/// Drop the oldest checkpoints past [`KEEP`]; best effort.
fn prune(repo: &Repo) {
    let Ok(refs) = git_output(
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname)",
            PREFIX,
        ],
        &repo.top,
    ) else {
        return;
    };
    for old in refs.lines().skip(KEEP) {
        if let Err(e) = git_output(&["update-ref", "-d", old], &repo.top) {
            log::warn!("could not drop an old checkpoint: {e}");
        }
    }
}

/// The diff `scope` names, cut at 1 MiB.
pub fn diff(cwd: &Path, scope: Scope) -> Result<String> {
    let Some(repo) = repo(cwd) else {
        bail!("not a git repository");
    };
    let (from, to) = match scope {
        Scope::Turn { from, to } => {
            let from = own_checkpoint(&repo, from)?.context(NO_CHECKPOINT)?;
            let to = match to {
                Some(next) => own_checkpoint(&repo, next)?
                    .context("the next message has no checkpoint, so this turn's end is unknown")?,
                None => worktree_tree(&repo)?,
            };
            (from, to)
        }
        Scope::Uncommitted => {
            let head = git_output(
                &["rev-parse", "--verify", "--quiet", "HEAD^{tree}"],
                &repo.top,
            );
            (head.or_else(|_| empty_tree(&repo))?, worktree_tree(&repo)?)
        }
        Scope::Branch => (branch_base(&repo)?, worktree_tree(&repo)?),
    };
    let mut diff = git_output(
        &[
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--find-renames",
            &from,
            &to,
        ],
        &repo.top,
    )?;
    if diff.len() > DIFF_LIMIT {
        let mut end = DIFF_LIMIT;
        while !diff.is_char_boundary(end) {
            end -= 1;
        }
        diff.truncate(end);
        diff.push_str("\n… Diff truncated");
    }
    Ok(diff)
}

/// Where HEAD left the default branch: its remote copy if there is one, else
/// a local `main` or `master`.
fn branch_base(repo: &Repo) -> Result<String> {
    let default = crate::git::get_default_branch(&repo.top)?;
    let remote = format!("origin/{default}");
    [remote.as_str(), default.as_str(), "main", "master"]
        .iter()
        .find_map(|base| git_output(&["merge-base", "HEAD", base], &repo.top).ok())
        .with_context(|| format!("no common history with {default}"))
}

/// A path as git wrote it in `-z` output.
fn path_of(bytes: &[u8]) -> PathBuf {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        PathBuf::from(OsStr::from_bytes(bytes))
    }
    // Git for Windows writes paths as UTF-8.
    #[cfg(not(unix))]
    {
        PathBuf::from(String::from_utf8_lossy(bytes).into_owned())
    }
}

/// Put the worktree back as it was at `message_id`'s checkpoint: changed and
/// deleted files are written back, files made since are removed. The index
/// and HEAD stay as they are. `dry_run` only says what would change.
pub fn restore(cwd: &Path, message_id: &str, dry_run: bool) -> Result<Restore> {
    let Some(repo) = repo(cwd) else {
        return Ok(Restore::refused(NO_CHECKPOINT));
    };
    let saved = match own_checkpoint(&repo, message_id) {
        Ok(Some(commit)) => commit,
        Ok(None) => return Ok(Restore::refused(NO_CHECKPOINT)),
        Err(e) => return Ok(Restore::refused(&e.to_string())),
    };
    let now = worktree_tree(&repo)?;
    // Now to the checkpoint: the change a restore makes.
    let range = [now.as_str(), saved.as_str()];
    let changes = name_status(&repo, &range)?;
    let (insertions, deletions) = line_counts(&repo, &range)?;
    let files_changed = changes
        .iter()
        .map(|(_, path)| {
            Path::new(&repo.top)
                .join(path)
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    if !dry_run && !changes.is_empty() {
        write_back(&repo, &saved, &changes)?;
    }
    Ok(Restore {
        can_rewind: true,
        error: None,
        files_changed,
        insertions,
        deletions,
    })
}

/// `(status, path)` per changed file, renames split into a delete and an add.
fn name_status(repo: &Repo, range: &[&str; 2]) -> Result<Vec<(u8, PathBuf)>> {
    let out = git_bytes(
        &[
            "diff",
            "--name-status",
            "-z",
            "--no-renames",
            range[0],
            range[1],
        ],
        &repo.top,
        &[],
    )?;
    let mut fields = out.split(|&b| b == 0).filter(|f| !f.is_empty());
    let mut changes = Vec::new();
    while let (Some(status), Some(path)) = (fields.next(), fields.next()) {
        changes.push((status[0], path_of(path)));
    }
    Ok(changes)
}

fn line_counts(repo: &Repo, range: &[&str; 2]) -> Result<(u64, u64)> {
    let out = git_output(
        &[
            "diff",
            "--numstat",
            "-z",
            "--no-renames",
            range[0],
            range[1],
        ],
        &repo.top,
    )?;
    // Binary files count `-`, which parses as nothing.
    Ok(out
        .split('\0')
        .filter_map(|entry| {
            let mut cols = entry.split('\t');
            Some((
                cols.next()?.parse::<u64>().ok()?,
                cols.next()?.parse::<u64>().ok()?,
            ))
        })
        .fold((0, 0), |(a, d), (i, x)| (a + i, d + x)))
}

fn write_back(repo: &Repo, saved: &str, changes: &[(u8, PathBuf)]) -> Result<()> {
    // `D` here: the file isn't in the checkpoint, so it was made since.
    let (made, kept): (Vec<_>, Vec<_>) = changes.iter().partition(|(status, _)| *status == b'D');
    // Removed first: on a case-insensitive volume a file renamed only in case
    // is one file under both names, and removing it after writing the old
    // name back would take the restored file with it.
    for (_, path) in made {
        if path
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
        {
            continue;
        }
        let file = Path::new(&repo.top).join(path);
        match fs::symlink_metadata(&file) {
            // A submodule's folder is left alone.
            Ok(meta) if !meta.is_dir() => fs::remove_file(&file)
                .with_context(|| format!("could not remove {}", path.display()))?,
            _ => {}
        }
    }
    let index = TempIndex::new(repo)?;
    git_output_env(&["read-tree", saved], &repo.top, &index.env())?;
    for chunk in kept.chunks(CHUNK) {
        let mut args: Vec<&OsStr> = vec![
            OsStr::new("checkout-index"),
            OsStr::new("-f"),
            OsStr::new("--"),
        ];
        args.extend(chunk.iter().map(|(_, path)| path.as_os_str()));
        git_bytes(&args, &repo.top, &index.env())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
