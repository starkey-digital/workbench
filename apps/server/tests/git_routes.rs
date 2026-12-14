//! The right sidebar's git and Scripts operations over HTTP: a remote client
//! stages, commits, stashes and reads the log of a registered project, and is
//! refused anywhere else. Its own test binary because it points
//! `WORKBENCH_CONFIG_DIR` at a temp dir.

use std::path::Path;

use serde_json::{json, Value};
use workbench_server::{spawn_embedded, Managers};

const TOKEN: &str = "e2e-token-0123456789abcdef0123456789";

fn git(dir: &Path, args: &[&str]) {
    let ok = std::process::Command::new("git")
        .args(["-c", "user.name=t", "-c", "user.email=t@t", "-C"])
        .arg(dir)
        .args(args)
        .status()
        .unwrap()
        .success();
    assert!(ok, "git {args:?}");
}

#[tokio::test]
async fn a_remote_client_runs_git_in_registered_projects_only() {
    let tmp = tempfile::tempdir().unwrap();
    let config = tmp.path().join("config");
    let project = tmp.path().join("project");
    let stranger = tmp.path().join("stranger");
    for dir in [&config, &project, &stranger] {
        std::fs::create_dir_all(dir).unwrap();
    }
    for dir in [&project, &stranger] {
        git(dir, &["init", "-q", "-b", "main"]);
        git(dir, &["config", "user.name", "t"]);
        git(dir, &["config", "user.email", "t@t"]);
    }
    std::fs::write(
        config.join("projects.json"),
        json!({ "projects": [{ "name": "project", "path": project }] }).to_string(),
    )
    .unwrap();
    std::env::set_var("WORKBENCH_CONFIG_DIR", &config);

    let handle = spawn_embedded("127.0.0.1", 0, Managers::default(), TOKEN.into())
        .await
        .unwrap();
    let base = format!("http://{}", handle.addr());
    let http = reqwest::Client::new();
    let op = |op: &str, body: Value| {
        http.post(format!("{base}/projects/git/{op}"))
            .bearer_auth(TOKEN)
            .json(&body)
            .send()
    };
    let get = |path: &str, query: Vec<(&str, String)>| {
        http.get(format!("{base}{path}"))
            .query(&query)
            .bearer_auth(TOKEN)
            .send()
    };
    let at = json!({ "projectPath": project });

    std::fs::write(project.join("a.txt"), "one").unwrap();
    std::fs::write(
        project.join("package.json"),
        r#"{"scripts":{"test":"echo hi"}}"#,
    )
    .unwrap();
    let staged = op(
        "stage",
        json!({ "projectPath": project, "files": ["a.txt", "package.json"] }),
    )
    .await
    .unwrap();
    assert_eq!(staged.status(), 200);
    let committed: Value = op(
        "commit",
        json!({ "projectPath": project, "message": "first" }),
    )
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    assert!(committed.is_object(), "{committed}");

    let log: Value = get(
        "/projects/git-log",
        vec![("projectPath", project.display().to_string())],
    )
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    assert_eq!(log[0]["message"], "first", "{log}");

    // A change stashed and listed.
    std::fs::write(project.join("a.txt"), "two").unwrap();
    assert_eq!(op("stash-push", at.clone()).await.unwrap().status(), 200);
    let stashes: Value = get(
        "/projects/git-stashes",
        vec![("projectPath", project.display().to_string())],
    )
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    assert_eq!(stashes.as_array().unwrap().len(), 1, "{stashes}");

    let scripts: Value = get(
        "/projects/package-info",
        vec![("projectPath", project.display().to_string())],
    )
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    assert!(scripts.to_string().contains("test"), "{scripts}");

    // Not a registered project, nor a worktree of one: refused.
    let refused = op("stage", json!({ "projectPath": stranger, "files": ["x"] }))
        .await
        .unwrap();
    assert_eq!(refused.status(), 403);
    let elsewhere = op(
        "fetch",
        json!({ "projectPath": project, "worktreePath": stranger }),
    )
    .await
    .unwrap();
    assert_eq!(elsewhere.status(), 403);
    let read = get(
        "/projects/git-log",
        vec![("projectPath", stranger.display().to_string())],
    )
    .await
    .unwrap();
    assert_eq!(read.status(), 403);
    let gh = http
        .post(format!("{base}/projects/github/rerun"))
        .bearer_auth(TOKEN)
        .json(&json!({ "projectPath": stranger, "runId": 1 }))
        .send()
        .await
        .unwrap();
    assert_eq!(gh.status(), 403);

    assert_eq!(op("rm-rf", at.clone()).await.unwrap().status(), 404);
    let missing = op("commit", at).await.unwrap();
    assert_eq!(missing.status(), 500);
    let unauthenticated = http
        .post(format!("{base}/projects/git/fetch"))
        .json(&json!({ "projectPath": project }))
        .send()
        .await
        .unwrap();
    assert_eq!(unauthenticated.status(), 401);
}
