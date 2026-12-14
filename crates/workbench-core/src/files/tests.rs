use super::*;

fn repo() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_str().unwrap();
    crate::git::git_output(&["init", "-q"], root).unwrap();
    std::fs::create_dir_all(dir.path().join("src/deep")).unwrap();
    std::fs::create_dir(dir.path().join("target")).unwrap();
    std::fs::write(dir.path().join(".gitignore"), "target/\n*.log\n").unwrap();
    std::fs::write(dir.path().join("src/main.rs"), "fn main() {\n    hello();\n}\n").unwrap();
    std::fs::write(dir.path().join("src/deep/lib.rs"), "pub fn Hello() {}\n").unwrap();
    std::fs::write(dir.path().join("README.md"), "hello world\n").unwrap();
    std::fs::write(dir.path().join("debug.log"), "hello log\n").unwrap();
    std::fs::write(dir.path().join("target/out"), "hello target\n").unwrap();
    dir
}

fn root(dir: &tempfile::TempDir) -> &str {
    dir.path().to_str().unwrap()
}

#[test]
fn lists_folders_first_marks_ignored_and_hides_git() {
    let dir = repo();
    let names: Vec<(String, bool, bool)> = list(root(&dir), "")
        .unwrap()
        .into_iter()
        .map(|e| (e.path, e.dir, e.ignored))
        .collect();
    assert_eq!(
        names,
        [
            ("src".into(), true, false),
            ("target".into(), true, true),
            (".gitignore".into(), false, false),
            ("debug.log".into(), false, true),
            ("README.md".into(), false, false),
        ]
    );
    let src: Vec<String> = list(root(&dir), "src")
        .unwrap()
        .into_iter()
        .map(|e| e.path)
        .collect();
    assert_eq!(src, ["src/deep", "src/main.rs"]);
}

#[test]
fn refuses_paths_that_leave_the_root() {
    let dir = repo();
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("secret"), "x").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(outside.path(), dir.path().join("escape")).unwrap();
    for rel in ["../x", "/etc/passwd", "src/../../x"] {
        let err = read(root(&dir), rel).unwrap_err();
        assert!(err.downcast_ref::<NotAllowed>().is_some(), "{rel}: {err}");
    }
    #[cfg(unix)]
    {
        let err = read(root(&dir), "escape/secret").unwrap_err();
        assert!(err.downcast_ref::<NotAllowed>().is_some(), "{err}");
        let err = write(root(&dir), "escape/new", "x", None).unwrap_err();
        assert!(err.downcast_ref::<NotAllowed>().is_some(), "{err}");
        assert!(!outside.path().join("new").exists());
    }
    let err = write(root(&dir), ".git/config", "x", None).unwrap_err();
    assert!(err.downcast_ref::<NotAllowed>().is_some(), "{err}");
}

#[test]
fn saves_over_the_version_read_and_refuses_a_stale_one() {
    let dir = repo();
    let first = read(root(&dir), "README.md").unwrap();
    assert_eq!(first.content.as_deref(), Some("hello world\n"));

    let saved = write(root(&dir), "README.md", "edited\n", Some(&first.version)).unwrap();
    assert_eq!(read(root(&dir), "README.md").unwrap().version, saved.version);

    // The client's base is now stale: the file changed after it read it.
    let err = write(root(&dir), "README.md", "again\n", Some(&first.version)).unwrap_err();
    assert!(err.downcast_ref::<Conflict>().is_some(), "{err}");
    // A new file over an existing one, or a save of a deleted one, conflicts too.
    let err = write(root(&dir), "README.md", "x", None).unwrap_err();
    assert!(err.downcast_ref::<Conflict>().is_some());
    let err = write(root(&dir), "gone.md", "x", Some(&saved.version)).unwrap_err();
    assert!(err.downcast_ref::<Conflict>().is_some());
    assert_eq!(
        std::fs::read_to_string(dir.path().join("README.md")).unwrap(),
        "edited\n"
    );

    write(root(&dir), "src/new.rs", "// new\n", None).unwrap();
    assert!(dir.path().join("src/new.rs").exists());
}

#[cfg(unix)]
#[test]
fn a_save_keeps_permissions_and_symlinks() {
    use std::os::unix::fs::PermissionsExt;
    let dir = repo();
    let script = dir.path().join("run.sh");
    std::fs::write(&script, "#!/bin/sh\n").unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::os::unix::fs::symlink("run.sh", dir.path().join("link.sh")).unwrap();

    let base = read(root(&dir), "link.sh").unwrap().version;
    write(root(&dir), "link.sh", "#!/bin/sh\necho hi\n", Some(&base)).unwrap();

    assert!(std::fs::symlink_metadata(dir.path().join("link.sh"))
        .unwrap()
        .file_type()
        .is_symlink());
    assert_eq!(
        std::fs::read_to_string(&script).unwrap(),
        "#!/bin/sh\necho hi\n"
    );
    let mode = std::fs::metadata(&script).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o755);
}

#[test]
fn binary_and_large_files_are_not_sent() {
    let dir = repo();
    std::fs::write(dir.path().join("img.bin"), [0u8, 1, 2, 3]).unwrap();
    let bin = read(root(&dir), "img.bin").unwrap();
    assert_eq!((bin.content, bin.reason), (None, Some("binary")));
    std::fs::write(
        dir.path().join("big.txt"),
        vec![b'a'; MAX_READ as usize + 1],
    )
    .unwrap();
    let big = read(root(&dir), "big.txt").unwrap();
    assert_eq!((big.content, big.reason), (None, Some("tooLarge")));
    assert!(read(root(&dir), "src").is_err());
}

#[test]
fn searches_files_git_does_not_ignore() {
    let dir = repo();
    let found = search(root(&dir), "hello", SearchOptions::default()).unwrap();
    let mut where_: Vec<(String, u32, u32)> = found
        .hits
        .iter()
        .map(|h| (h.path.clone(), h.line, h.column))
        .collect();
    where_.sort();
    assert_eq!(
        where_,
        [
            ("README.md".into(), 1, 1),
            ("src/deep/lib.rs".into(), 1, 8),
            ("src/main.rs".into(), 2, 5),
        ]
    );
    assert_eq!(
        found.hits.iter().find(|h| h.path == "src/main.rs").unwrap().text,
        "    hello();"
    );

    let exact = search(
        root(&dir),
        "Hello",
        SearchOptions {
            case_sensitive: true,
            regex: false,
        },
    )
    .unwrap();
    assert_eq!(exact.hits.len(), 1);
    let regex = search(
        root(&dir),
        "^hello (world|log)$",
        SearchOptions {
            regex: true,
            case_sensitive: false,
        },
    )
    .unwrap();
    assert_eq!(regex.hits.len(), 1);
    assert!(search(root(&dir), "nothing-like-this", SearchOptions::default())
        .unwrap()
        .hits
        .is_empty());
    // A query that looks like a flag is still a query.
    assert!(search(root(&dir), "--version", SearchOptions::default())
        .unwrap()
        .hits
        .is_empty());
}

#[test]
fn searches_outside_a_repo() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("notes.txt"), "find me\n").unwrap();
    let found = search(root(&dir), "find", SearchOptions::default()).unwrap();
    assert_eq!(found.hits.len(), 1);
    assert_eq!(found.hits[0].path, "notes.txt");
}

#[test]
fn parse_caps_hits() {
    let out: String = (0..MAX_HITS + 5)
        .map(|i| format!("f\0{}\01\0x\n", i + 1))
        .collect();
    let parsed = parse_hits(&out);
    assert_eq!(parsed.hits.len(), MAX_HITS);
    assert!(parsed.truncated);
}
