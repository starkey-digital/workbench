use std::fs;
use std::path::Path;

use super::*;

const A: &str = "11111111-1111-4111-8111-111111111111";
const B: &str = "22222222-2222-4222-8222-222222222222";

fn git(dir: &Path, args: &[&str]) -> String {
    let mut full = vec![
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "-c",
        "commit.gpgsign=false",
    ];
    full.extend_from_slice(args);
    git_output(&full, dir.to_str().unwrap()).unwrap()
}

fn repo_with(files: &[(&str, &str)]) -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    git(dir.path(), &["init", "-q", "-b", "main"]);
    for (name, text) in files {
        fs::write(dir.path().join(name), text).unwrap();
    }
    git(dir.path(), &["add", "-A"]);
    git(dir.path(), &["commit", "-q", "-m", "base"]);
    dir
}

fn read(dir: &Path, name: &str) -> Option<String> {
    fs::read_to_string(dir.join(name)).ok()
}

#[test]
fn a_checkpoint_leaves_the_index_head_and_status_alone() {
    let repo = repo_with(&[("a.txt", "one\n")]);
    let dir = repo.path();
    fs::write(dir.join("a.txt"), "two\n").unwrap();
    fs::write(dir.join("new.txt"), "fresh\n").unwrap();
    let (head, status) = (
        git(dir, &["rev-parse", "HEAD"]),
        git(dir, &["status", "--porcelain"]),
    );

    assert!(record(dir, A).unwrap());
    assert!(!record(dir, A).unwrap(), "a message has one checkpoint");

    assert_eq!(git(dir, &["rev-parse", "HEAD"]), head);
    assert_eq!(git(dir, &["status", "--porcelain"]), status);
    let files = git(dir, &["ls-tree", "-r", "--name-only", &ref_name(A)]);
    assert_eq!(files, "a.txt\nnew.txt", "untracked files are in it");
    assert!(
        !fs::read_dir(dir.join(".git")).unwrap().any(|e| e
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with("workbench-index")),
        "the temporary index is removed"
    );
}

#[test]
fn a_turn_diff_runs_from_its_message_to_the_next_or_to_now() {
    let repo = repo_with(&[("a.txt", "one\n")]);
    let dir = repo.path();
    record(dir, A).unwrap();
    fs::write(dir.join("a.txt"), "two\n").unwrap();
    record(dir, B).unwrap();
    fs::write(dir.join("b.txt"), "later\n").unwrap();

    let first = diff(
        dir,
        Scope::Turn {
            from: A,
            to: Some(B),
        },
    )
    .unwrap();
    assert!(first.contains("-one") && first.contains("+two"));
    assert!(!first.contains("b.txt"));
    let latest = diff(dir, Scope::Turn { from: B, to: None }).unwrap();
    assert!(latest.contains("+later") && !latest.contains("+two"));

    let missing = diff(
        dir,
        Scope::Turn {
            from: "nope",
            to: None,
        },
    )
    .unwrap_err();
    assert!(missing.to_string().contains("no checkpoint"));
}

#[test]
fn uncommitted_and_branch_diffs_include_untracked_files() {
    let repo = repo_with(&[("a.txt", "one\n")]);
    let dir = repo.path();
    git(dir, &["checkout", "-q", "-b", "feat"]);
    fs::write(dir.join("a.txt"), "committed\n").unwrap();
    git(dir, &["commit", "-qam", "on feat"]);
    fs::write(dir.join("loose.txt"), "untracked\n").unwrap();

    let uncommitted = diff(dir, Scope::Uncommitted).unwrap();
    assert!(uncommitted.contains("+untracked") && !uncommitted.contains("+committed"));
    let branch = diff(dir, Scope::Branch).unwrap();
    assert!(branch.contains("+untracked") && branch.contains("+committed"));
}

#[test]
fn a_restore_puts_files_back_and_removes_ones_made_since() {
    let repo = repo_with(&[("a.txt", "one\n"), ("gone.txt", "keep me\n")]);
    let dir = repo.path();
    record(dir, A).unwrap();
    fs::write(dir.join("a.txt"), "two\nthree\n").unwrap();
    fs::remove_file(dir.join("gone.txt")).unwrap();
    fs::write(dir.join("made.txt"), "since\n").unwrap();

    let preview = restore(dir, A, true).unwrap();
    assert!(preview.can_rewind);
    let mut changed: Vec<_> = preview
        .files_changed
        .iter()
        .map(|f| {
            Path::new(f)
                .file_name()
                .unwrap()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    changed.sort();
    assert_eq!(changed, ["a.txt", "gone.txt", "made.txt"]);
    assert_eq!((preview.insertions, preview.deletions), (2, 3));
    assert_eq!(
        read(dir, "made.txt").as_deref(),
        Some("since\n"),
        "a dry run changes nothing"
    );

    restore(dir, A, false).unwrap();
    assert_eq!(read(dir, "a.txt").as_deref(), Some("one\n"));
    assert_eq!(read(dir, "gone.txt").as_deref(), Some("keep me\n"));
    assert_eq!(read(dir, "made.txt"), None);
    assert_eq!(git(dir, &["status", "--porcelain"]), "");
}

#[test]
fn without_a_checkpoint_a_restore_is_refused_not_failed() {
    let repo = repo_with(&[("a.txt", "one\n")]);
    let refused = restore(repo.path(), A, true).unwrap();
    assert!(!refused.can_rewind && refused.error.is_some());
    let plain = tempfile::tempdir().unwrap();
    assert!(
        !record(plain.path(), A).unwrap(),
        "outside a repository nothing is kept"
    );
    assert!(!restore(plain.path(), A, true).unwrap().can_rewind);
}

#[test]
fn ids_that_are_not_ref_safe_are_refused() {
    let repo = repo_with(&[("a.txt", "one\n")]);
    for bad in ["", "../x", "a b", "a/b", "x~1"] {
        assert!(record(repo.path(), bad).is_err(), "{bad:?}");
    }
}
