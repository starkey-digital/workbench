//! A project's files for the editor: list a folder, read, save and search.
//! Every path is relative to a root the caller resolved through
//! [`crate::cwd::resolve_cwd`], and must stay inside it once symlinks resolve.

use std::hash::{Hash, Hasher};
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use anyhow::{bail, Context, Result};
use serde::Serialize;

use crate::cwd::NotAllowed;

/// The largest file the editor opens; bigger ones are listed but not read.
pub const MAX_READ: u64 = 4 * 1024 * 1024;
/// Search stops collecting here and says it was cut off.
pub const MAX_HITS: usize = 500;
/// A folder shows at most this many entries.
const MAX_ENTRIES: usize = 5_000;
/// A hit's line is cut to this many characters.
const MAX_LINE: usize = 300;
const SEARCH_TIMEOUT: Duration = Duration::from_secs(30);

/// A save whose base is not what is on disk: the file changed (or appeared, or
/// went) since the client read it. The server answers it with 409.
#[derive(Debug)]
pub struct Conflict(pub String);

impl std::fmt::Display for Conflict {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Conflict {}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    /// Relative to the root, `/`-separated.
    pub path: String,
    pub dir: bool,
    /// Excluded by `.gitignore` (shown dimmed).
    pub ignored: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    /// Absent for a binary or too-large file (`reason` says which).
    pub content: Option<String>,
    pub reason: Option<&'static str>,
    /// The base a save must name: what the client read.
    pub version: String,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    pub version: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub path: String,
    /// 1-based.
    pub line: u32,
    pub column: u32,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub hits: Vec<Hit>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct SearchOptions {
    pub regex: bool,
    pub case_sensitive: bool,
}

/// `rel` inside `root`, refused when it leaves it (`..`, an absolute path, a
/// symlink pointing out). A path that doesn't exist yet is checked by its folder.
fn inside(root: &str, rel: &str) -> Result<PathBuf> {
    let root = Path::new(root)
        .canonicalize()
        .with_context(|| format!("project folder is missing: {root}"))?;
    let rel_path = Path::new(rel);
    if rel_path
        .components()
        .any(|c| !matches!(c, Component::Normal(_) | Component::CurDir))
    {
        return Err(NotAllowed(format!("not a path inside the project: {rel}")).into());
    }
    let joined = root.join(rel_path);
    let resolved = match joined.canonicalize() {
        Ok(p) => p,
        Err(_) => {
            let name = joined.file_name().context("no file name")?;
            let parent = joined.parent().context("no folder")?;
            parent
                .canonicalize()
                .with_context(|| format!("folder is missing: {}", parent.display()))?
                .join(name)
        }
    };
    if !resolved.starts_with(&root) {
        return Err(NotAllowed(format!("outside the project: {rel}")).into());
    }
    Ok(resolved)
}

fn is_git_dir(rel: &str) -> bool {
    Path::new(rel).components().any(|c| c.as_os_str() == ".git")
}

/// A file's version: its length and a hash of its bytes.
pub fn version_of(bytes: &[u8]) -> String {
    // SipHash with fixed keys: the same bytes give the same version in every run.
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    bytes.hash(&mut hasher);
    format!("{:x}-{:016x}", bytes.len(), hasher.finish())
}

/// The entries of `dir` (the root when empty): folders first, then by name; never `.git`.
pub fn list(root: &str, dir: &str) -> Result<Vec<Entry>> {
    let path = inside(root, dir)?;
    let prefix = dir.trim_matches('/');
    let mut entries: Vec<Entry> = std::fs::read_dir(&path)
        .with_context(|| format!("can't read folder {dir}"))?
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let name = e.file_name().to_str()?.to_string();
            if name == ".git" {
                return None;
            }
            // A symlink to a folder lists as one; `file_type` doesn't follow it.
            let dir = e.path().is_dir();
            let path = if prefix.is_empty() {
                name.clone()
            } else {
                format!("{prefix}/{name}")
            };
            Some(Entry {
                name,
                path,
                dir,
                ignored: false,
            })
        })
        .collect();
    entries.sort_by(|a, b| {
        b.dir
            .cmp(&a.dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    entries.truncate(MAX_ENTRIES);
    let ignored = ignored_children(root, prefix);
    for e in &mut entries {
        e.ignored = ignored.iter().any(|p| p == &e.path);
    }
    Ok(entries)
}

/// The paths `.gitignore` excludes directly under `prefix`; none outside a repo.
fn ignored_children(root: &str, prefix: &str) -> Vec<String> {
    let spec = if prefix.is_empty() { "." } else { prefix };
    let Ok(out) = crate::git::git_bytes(
        &[
            "ls-files",
            "--others",
            "--ignored",
            "--exclude-standard",
            "--directory",
            "-z",
            "--",
            spec,
        ],
        root,
        &[],
    ) else {
        return Vec::new();
    };
    String::from_utf8_lossy(&out)
        .split('\0')
        .map(|p| p.trim_end_matches('/').to_string())
        .filter(|p| !p.is_empty())
        .collect()
}

/// The file's text and version, or only its version when it is binary or too large.
pub fn read(root: &str, rel: &str) -> Result<FileContent> {
    let path = inside(root, rel)?;
    let meta = std::fs::metadata(&path).with_context(|| format!("can't open {rel}"))?;
    if meta.is_dir() {
        bail!("{rel} is a folder");
    }
    if meta.len() > MAX_READ {
        return Ok(FileContent {
            content: None,
            reason: Some("tooLarge"),
            version: format!("{:x}-large", meta.len()),
            size: meta.len(),
        });
    }
    let bytes = std::fs::read(&path).with_context(|| format!("can't read {rel}"))?;
    let version = version_of(&bytes);
    let size = bytes.len() as u64;
    let text = (!bytes.iter().take(8000).any(|b| *b == 0))
        .then(|| String::from_utf8(bytes).ok())
        .flatten();
    Ok(FileContent {
        reason: text.is_none().then_some("binary"),
        content: text,
        version,
        size,
    })
}

/// Save `content` over the version the client read (`None`: a new file). A
/// different file on disk is a [`Conflict`]; nothing is written then. The
/// file keeps its permissions, and a symlink stays a link to the saved file.
pub fn write(root: &str, rel: &str, content: &str, base: Option<&str>) -> Result<Saved> {
    if rel.trim_matches('/').is_empty() || is_git_dir(rel) {
        return Err(NotAllowed(format!("can't save {rel}")).into());
    }
    let path = inside(root, rel)?;
    let existing = match std::fs::read(&path) {
        Ok(bytes) => Some(bytes),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e).with_context(|| format!("can't read {rel}")),
    };
    match (&existing, base) {
        (Some(bytes), Some(base)) if version_of(bytes) == base => {}
        (None, None) => {}
        (Some(_), _) => return Err(Conflict(format!("{rel} changed on disk")).into()),
        (None, Some(_)) => return Err(Conflict(format!("{rel} was deleted on disk")).into()),
    }
    let permissions = std::fs::metadata(&path).ok().map(|m| m.permissions());
    crate::paths::atomic_write(&path, content)?;
    if let Some(permissions) = permissions {
        std::fs::set_permissions(&path, permissions)?;
    }
    Ok(Saved {
        version: version_of(content.as_bytes()),
    })
}

/// Lines matching `query` in files `.gitignore` doesn't exclude (binary files
/// skipped), at most [`MAX_HITS`]. Works outside a repo too.
pub fn search(root: &str, query: &str, options: SearchOptions) -> Result<SearchResult> {
    if query.is_empty() {
        bail!("nothing to search for");
    }
    let root = inside(root, "")?;
    let mut args = vec![
        "grep",
        "-n",
        "--column",
        "-I",
        "-z",
        "--no-color",
        "--full-name",
    ];
    if !options.case_sensitive {
        args.push("-i");
    }
    args.push(if options.regex { "-E" } else { "-F" });
    let run = |scope: &[&str]| {
        let mut all = args.clone();
        all.extend_from_slice(scope);
        all.extend_from_slice(&["-e", query]);
        crate::shell::run_with_timeout(
            crate::shell::tool("git")
                .args(&all)
                .current_dir(&root)
                .env("GIT_OPTIONAL_LOCKS", "0"),
            SEARCH_TIMEOUT,
        )
    };
    let mut output = run(&["--untracked"])?;
    // 128: not a repository.
    if output.status.code() == Some(128) {
        output = run(&["--no-index", "--exclude-standard"])?;
    }
    match output.status.code() {
        Some(0) => {}
        Some(1) => {
            return Ok(SearchResult {
                hits: Vec::new(),
                truncated: false,
            })
        }
        _ => bail!("{}", String::from_utf8_lossy(&output.stderr).trim()),
    }
    Ok(parse_hits(&String::from_utf8_lossy(&output.stdout)))
}

/// `git grep -z -n --column` lines: `path\0line\0column\0text`.
fn parse_hits(out: &str) -> SearchResult {
    let mut hits = Vec::new();
    let mut truncated = false;
    for line in out.lines() {
        let mut parts = line.splitn(4, '\0');
        let (Some(path), Some(no), Some(col), Some(text)) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        let (Ok(line), Ok(column)) = (no.parse(), col.parse()) else {
            continue;
        };
        if hits.len() == MAX_HITS {
            truncated = true;
            break;
        }
        hits.push(Hit {
            path: path.to_string(),
            line,
            column,
            text: text.chars().take(MAX_LINE).collect(),
        });
    }
    SearchResult { hits, truncated }
}

#[cfg(test)]
#[path = "files/tests.rs"]
mod tests;
