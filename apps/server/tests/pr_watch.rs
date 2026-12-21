//! "Watch PR" against a fake `claude` and a fake `gh`: a failed check starts
//! one turn, and turning the watch off stops them. Its own test binary because
//! it points `HOME` (where the fake `gh` is found first) at a temp dir.
#![cfg(unix)]

mod support;

use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::time::Duration;

use serde_json::json;
use workbench_server::{spawn_embedded, Managers};

const SID: &str = "5e5e5e5e-0000-4000-8000-0000000000af";

/// Logs each prompt to `$FAKE_CLAUDE_PROMPTS` and answers it with one turn.
const FAKE_CLAUDE: &str = r#"#!/usr/bin/env python3
import json, os, sys
n = 0
for line in sys.stdin:
    content = json.loads(line).get("message", {}).get("content")
    if isinstance(content, list):
        content = "".join(c.get("text", "") for c in content if isinstance(c, dict))
    if not content:
        continue
    n += 1
    with open(os.environ["FAKE_CLAUDE_PROMPTS"], "a") as f:
        f.write(json.dumps(content) + "\n")
    for out in (
        {"type": "user", "uuid": "u%d" % n, "message": {"role": "user", "content": content}},
        {"type": "assistant", "uuid": "a%d" % n, "message": {"id": "m%d" % n, "content": [{"type": "text", "text": "ok"}]}},
        {"type": "result", "subtype": "success"},
    ):
        print(json.dumps(out), flush=True)
"#;

fn script(path: &Path, body: &str) {
    std::fs::write(path, body).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

fn git(dir: &Path, args: &[&str]) -> String {
    let done = std::process::Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    assert!(done.status.success(), "git {args:?}: {done:?}");
    String::from_utf8(done.stdout).unwrap().trim().to_string()
}

/// The PR as `gh api graphql` answers, its one check failed at `ended`.
fn failed_at(head: &str, ended: &str) -> String {
    json!({ "data": {
        "viewer": { "login": "me" },
        "repository": { "pullRequests": { "nodes": [{
            "number": 7, "url": "https://github.com/me/app/pull/7", "state": "OPEN",
            "headRefOid": head, "own": { "nodes": [{ "commit": { "oid": head } }] }, "baseRefName": "main", "mergeable": "MERGEABLE",
            "headRepositoryOwner": { "login": "me" },
            "commits": { "nodes": [{ "commit": { "statusCheckRollup": { "contexts": { "nodes": [{
                "__typename": "CheckRun", "name": "rust", "status": "COMPLETED",
                "conclusion": "FAILURE", "completedAt": ended, "detailsUrl": "https://ci/rust",
            }]}}}}]},
        }]}},
    }})
    .to_string()
}

#[tokio::test]
async fn a_watching_chat_is_told_once_about_a_failed_check() {
    let tmp = tempfile::tempdir().unwrap();
    let fake = tmp.path().join("fake-claude.py");
    script(&fake, FAKE_CLAUDE);
    let bin = tmp.path().join(".local/bin");
    std::fs::create_dir_all(&bin).unwrap();
    let answer = tmp.path().join("gh.json");
    script(
        &bin.join("gh"),
        &format!("#!/bin/sh\ncat '{}'\n", answer.display()),
    );
    let project = tmp.path().join("project");
    std::fs::create_dir(&project).unwrap();
    git(&project, &["init", "-b", "feat/x"]);
    let who = ["-c", "user.name=t", "-c", "user.email=t@t"];
    let empty = [
        "-c",
        "commit.gpgsign=false",
        "commit",
        "--allow-empty",
        "-m",
        "x",
    ];
    git(&project, &[&who[..], &empty[..]].concat());
    git(
        &project,
        &["remote", "add", "origin", "git@github.com:me/app.git"],
    );
    std::fs::write(
        tmp.path().join("projects.json"),
        json!({ "projects": [{ "name": "test", "path": project }] }).to_string(),
    )
    .unwrap();
    let head = git(&project, &["rev-parse", "HEAD"]);
    std::fs::write(&answer, failed_at(&head, "2026-12-20T11:00:00Z")).unwrap();
    let log = tmp.path().join("prompts.log");
    std::env::set_var("HOME", tmp.path());
    std::env::set_var("WORKBENCH_FAKE_CLAUDE", &fake);
    std::env::set_var("WORKBENCH_CLAUDE_BIN", support::mod_bridge(tmp.path()));
    std::env::set_var("WORKBENCH_CONFIG_DIR", tmp.path());
    std::env::set_var("FAKE_CLAUDE_PROMPTS", &log);

    let managers = Managers::default();
    let handle = spawn_embedded("127.0.0.1", 0, managers.clone(), support::TOKEN.to_string())
        .await
        .expect("server should bind");
    let base = format!("http://{}", handle.addr());
    let (pane, _) = support::start_claude(&base, &project, SID).await;
    let watch = |on: bool| {
        let cmd = json!({ "type": "watchPr", "paneId": pane, "on": on });
        support::command(&base, cmd)
    };
    let prompts = || -> Vec<String> {
        std::fs::read_to_string(&log)
            .unwrap_or_default()
            .lines()
            .map(String::from)
            .collect()
    };
    let told = || {
        let panes = managers.workspace.panes(|p| p.id == pane);
        let watch = panes[0].pane.pr_watch.clone().unwrap_or_default();
        watch.told.get("7").map_or(0, |t| t.rounds)
    };

    watch(true).await;
    // At once, or at the next minute's look if the session wasn't ready yet.
    for _ in 0..800 {
        if told() == 1 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert_eq!(told(), 1);
    support::wait_for_pane(&base, &pane, "the watched PR", |p| p["prWatch"]["pr"] == 7).await;
    tokio::time::sleep(Duration::from_secs(1)).await;
    let sent = prompts();
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert!(
        sent[0].contains("PR #7") && sent[0].contains("rust (https://ci/rust)"),
        "{sent:?}"
    );

    // Off: a new failure, and a client's own fold-in, change nothing.
    watch(false).await;
    std::fs::write(&answer, failed_at(&head, "2026-12-20T11:30:00Z")).unwrap();
    let forged = reqwest::Client::new()
        .post(format!("{base}/workspace/commands"))
        .bearer_auth(support::TOKEN)
        .json(&json!({ "type": "prWatched", "paneId": pane, "was": {}, "watch": null }))
        .send()
        .await
        .unwrap();
    assert_eq!(forged.status(), 400);
    let panes = managers.workspace.panes(|p| p.id == pane);
    assert_eq!(panes[0].pane.pr_watch, None);
    assert_eq!(prompts().len(), 1);

    support::close_pane(&base, &pane).await;
    handle.stop().await;
}
