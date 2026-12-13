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

#[test]
fn a_snapshot_taken_as_the_prompt_went_out_is_what_gets_saved() {
    let repo = repo_with(&[("a.txt", "one\n")]);
    let dir = repo.path();
    let snapshot = capture(dir).unwrap().unwrap();
    // The turn starts editing before the message's id is known.
    fs::write(dir.join("a.txt"), "edited\n").unwrap();
    assert!(save(&snapshot, A).unwrap());
    let turn = diff(dir, Scope::Turn { from: A, to: None }).unwrap();
    assert!(turn.contains("-one") && turn.contains("+edited"), "{turn}");
}

#[test]
fn another_worktrees_checkpoint_is_neither_restored_nor_diffed_against() {
    let repo = repo_with(&[("a.txt", "one\n")]);
    let dir = repo.path();
    record(dir, A).unwrap();
    let sibling = tempfile::tempdir().unwrap();
    let linked = sibling.path().join("linked");
    git(
        dir,
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "other",
            linked.to_str().unwrap(),
        ],
    );
    fs::write(linked.join("only-here.txt"), "mine\n").unwrap();

    let refused = restore(&linked, A, false).unwrap();
    assert!(!refused.can_rewind, "{refused:?}");
    assert!(refused.error.unwrap().contains("another worktree"));
    assert!(linked.join("only-here.txt").exists());
    assert!(diff(&linked, Scope::Turn { from: A, to: None }).is_err());
    assert!(
        restore(dir, A, true).unwrap().can_rewind,
        "its own worktree still can"
    );
}

#[test]
fn a_branch_diff_finds_a_local_master() {
    let dir = tempfile::tempdir().unwrap();
    git(dir.path(), &["init", "-q", "-b", "master"]);
    fs::write(dir.path().join("a.txt"), "one\n").unwrap();
    git(dir.path(), &["add", "-A"]);
    git(dir.path(), &["commit", "-q", "-m", "base"]);
    git(dir.path(), &["checkout", "-q", "-b", "feat"]);
    fs::write(dir.path().join("a.txt"), "two\n").unwrap();
    assert!(diff(dir.path(), Scope::Branch).unwrap().contains("+two"));
}

#[test]
fn a_case_only_rename_restores_to_the_old_name() {
    let repo = repo_with(&[("keep.txt", "k\n")]);
    let dir = repo.path();
    fs::write(dir.join("notes.txt"), "saved\n").unwrap();
    if !dir.join("NOTES.txt").exists() {
        return; // a case-sensitive volume: the two names are two files
    }
    record(dir, A).unwrap();
    fs::rename(dir.join("notes.txt"), dir.join("NOTES.txt")).unwrap();
    assert!(restore(dir, A, false).unwrap().can_rewind);
    let names: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert!(names.contains(&"notes.txt".to_string()), "{names:?}");
    assert_eq!(read(dir, "notes.txt").as_deref(), Some("saved\n"));
}

#[cfg(target_os = "linux")]
#[test]
fn names_that_are_not_utf8_are_removed_by_their_own_bytes() {
    use std::os::unix::ffi::OsStrExt;
    let repo = repo_with(&[("draft\u{FFFD}.txt", "saved\n")]);
    let dir = repo.path();
    record(dir, A).unwrap();
    let raw = dir.join(std::ffi::OsStr::from_bytes(b"draft\xff.txt"));
    fs::write(&raw, "made since\n").unwrap();
    restore(dir, A, false).unwrap();
    assert!(!raw.exists());
    assert_eq!(read(dir, "draft\u{FFFD}.txt").as_deref(), Some("saved\n"));
}

#[test]
fn a_file_git_now_ignores_is_never_overwritten() {
    let repo = repo_with(&[("a.txt", "one\n")]);
    let dir = repo.path();
    fs::write(dir.join("settings.local"), "saved\n").unwrap();
    record(dir, A).unwrap();
    fs::write(dir.join(".git/info/exclude"), "settings.local\n").unwrap();
    fs::write(dir.join("settings.local"), "mine now\n").unwrap();

    let refused = restore(dir, A, false).unwrap();
    assert!(!refused.can_rewind);
    assert!(refused.error.unwrap().contains("settings.local"));
    assert_eq!(read(dir, "settings.local").as_deref(), Some("mine now\n"));
}

#[test]
fn a_new_worktree_at_an_old_ones_path_gets_none_of_its_checkpoints() {
    let repo = repo_with(&[("a.txt", "one\n")]);
    let dir = repo.path();
    let parent = tempfile::tempdir().unwrap();
    let linked = parent.path().join("linked");
    let at = linked.to_str().unwrap();
    git(dir, &["worktree", "add", "-q", "-b", "first", at]);
    record(&linked, A).unwrap();
    assert!(restore(&linked, A, true).unwrap().can_rewind);
    git(dir, &["worktree", "remove", "--force", at]);
    git(dir, &["worktree", "add", "-q", "-b", "second", at]);

    assert!(!restore(&linked, A, true).unwrap().can_rewind);
}

#[test]
fn a_backup_puts_the_worktree_back_and_is_then_dropped() {
    let repo = repo_with(&[("a.txt", "one\n")]);
    let dir = repo.path();
    fs::write(dir.join("a.txt"), "agent's\n").unwrap();
    fs::write(dir.join("new.txt"), "agent's too\n").unwrap();
    let backup = Backup::take(dir).unwrap().unwrap();
    fs::write(dir.join("a.txt"), "rewound\n").unwrap();
    fs::remove_file(dir.join("new.txt")).unwrap();

    backup.put_back().unwrap();
    assert_eq!(read(dir, "a.txt").as_deref(), Some("agent's\n"));
    assert_eq!(read(dir, "new.txt").as_deref(), Some("agent's too\n"));
    assert_eq!(git(dir, &["for-each-ref", BACKUPS]), "");
}

#[test]
fn a_folder_made_since_gives_way_to_the_file_it_replaced() {
    let repo = repo_with(&[("a.txt", "one\n")]);
    let dir = repo.path();
    fs::write(dir.join("config"), "a file\n").unwrap();
    record(dir, A).unwrap();
    fs::remove_file(dir.join("config")).unwrap();
    fs::create_dir(dir.join("config")).unwrap();
    fs::write(dir.join("config/settings.json"), "{}\n").unwrap();

    assert!(restore(dir, A, false).unwrap().can_rewind);
    assert_eq!(read(dir, "config").as_deref(), Some("a file\n"));
}

#[cfg(target_os = "linux")]
#[test]
fn an_ignored_file_differing_only_in_case_from_one_made_since_stays() {
    let repo = repo_with(&[("a.txt", "one\n")]);
    let dir = repo.path();
    fs::write(dir.join("settings.local"), "saved\n").unwrap();
    record(dir, A).unwrap();
    fs::write(dir.join(".git/info/exclude"), "settings.local\n").unwrap();
    fs::write(dir.join("settings.local"), "mine now\n").unwrap();
    fs::write(dir.join("SETTINGS.local"), "made since\n").unwrap();

    assert!(!restore(dir, A, false).unwrap().can_rewind);
    assert_eq!(read(dir, "settings.local").as_deref(), Some("mine now\n"));
}
