//! Rewinding a Claude chat against a fake `claude` (set via
//! `WORKBENCH_CLAUDE_BIN`): files come back from the message's worktree
//! checkpoint (and a message without one says so), a turn's diff runs from
//! that checkpoint, a conversation rewind restarts the terminal resumed before the prompt, and
//! a `/resume` in the terminal shows the resumed session's history. Its own
//! test binary because it points `HOME` at a temp dir.
#![cfg(unix)]

mod support;

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::{Error, Message};
use workbench_server::{spawn_embedded, Managers};

const TOKEN: &str = "e2e-token-0123456789abcdef0123456789";
const SID: &str = "5e5e5e5e-0000-4000-8000-000000000001";
const FIRST: &str = "11111111-1111-4111-8111-111111111111";
const SECOND: &str = "22222222-2222-4222-8222-222222222222";
const REPLY: &str = "33333333-3333-4333-8333-333333333333";
const OTHER: &str = "5e5e5e5e-0000-4000-8000-000000000002";
/// Has a checkpoint but isn't in the conversation, so its rewind can't cut.
const LOST: &str = "44444444-4444-4444-8444-444444444444";

/// Logs its argv to `$FAKE_CLAUDE_ARGS` and every stdin line to
/// `$FAKE_CLAUDE_LOG`; `/resume` moves it to the other session, as the
/// plugin reports a TUI `/resume`.
const FAKE_CLAUDE: &str = r#"#!/bin/sh
echo "$*" >> "$FAKE_CLAUDE_ARGS"
while IFS= read -r line; do
  printf '%s\n' "$line" >> "$FAKE_CLAUDE_LOG"
  case "$line" in
    *'"content":"/resume"'*)
      echo '{"type":"conversation_reset","new_conversation_id":"5e5e5e5e-0000-4000-8000-000000000002","resumed":true}'
      ;;
  esac
done
"#;

fn history() -> String {
    let entry = |kind: &str, id: &str, parent: Option<&str>, content: Value| {
        let message = if kind == "user" {
            json!({"role": "user", "content": content})
        } else {
            json!({"id": format!("m-{id}"), "content": [content]})
        };
        json!({"type": kind, "uuid": id, "parentUuid": parent, "message": message}).to_string()
    };
    let text = |t: &str| json!({"type": "text", "text": t});
    [
        entry("user", FIRST, None, json!("first")),
        entry("assistant", REPLY, Some(FIRST), text("one")),
        entry("user", SECOND, Some(REPLY), json!("second")),
        entry("assistant", "a2", Some(SECOND), text("two")),
    ]
    .join("\n")
}

async fn next_json(ws: &mut (impl StreamExt<Item = Result<Message, Error>> + Unpin)) -> Value {
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(10), ws.next())
            .await
            .expect("frame within 10s")
            .expect("stream open")
            .expect("frame ok");
        if let Message::Text(text) = frame {
            return serde_json::from_str(&text).unwrap();
        }
    }
}

fn prompts(snapshot: &Value) -> Vec<String> {
    snapshot["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| i["kind"] == "user")
        .map(|i| i["text"].as_str().unwrap().to_string())
        .collect()
}

#[tokio::test]
async fn rewind_restores_files_and_restarts_before_the_prompt() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let fake = tmp.path().join("fake-claude.sh");
    std::fs::write(&fake, FAKE_CLAUDE).unwrap();
    std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
    let project = tmp.path().join("project");
    std::fs::create_dir(&project).unwrap();
    let ok = std::process::Command::new("git")
        .args(["init", "-q"])
        .current_dir(&project)
        .status()
        .unwrap()
        .success();
    assert!(ok, "git init");
    // The second prompt's checkpoint, as its live arrival takes one; the
    // turn then edits a file and makes another.
    std::fs::write(project.join("a.txt"), "before\n").unwrap();
    assert!(workbench_core::checkpoint::record(&project, SECOND).unwrap());
    assert!(workbench_core::checkpoint::record(&project, LOST).unwrap());
    std::fs::write(project.join("a.txt"), "after\n").unwrap();
    std::fs::write(project.join("made.txt"), "new\n").unwrap();
    std::fs::write(
        tmp.path().join("projects.json"),
        json!({ "projects": [{ "name": "test", "path": project }] }).to_string(),
    )
    .unwrap();
    let sessions = tmp.path().join(".claude/projects/-project");
    std::fs::create_dir_all(&sessions).unwrap();
    std::fs::write(sessions.join(format!("{SID}.jsonl")), history()).unwrap();
    let other = json!({"type": "user", "uuid": "o1", "parentUuid": null,
        "message": {"role": "user", "content": "from the other session"}});
    std::fs::write(sessions.join(format!("{OTHER}.jsonl")), other.to_string()).unwrap();
    let args = tmp.path().join("args.log");
    let log = tmp.path().join("received.jsonl");
    std::env::set_var("HOME", tmp.path());
    std::env::set_var("WORKBENCH_FAKE_CLAUDE", &fake);
    std::env::set_var("WORKBENCH_CLAUDE_BIN", support::mod_bridge(tmp.path()));
    std::env::set_var("WORKBENCH_CONFIG_DIR", tmp.path());
    std::env::set_var("FAKE_CLAUDE_ARGS", &args);
    std::env::set_var("FAKE_CLAUDE_LOG", &log);

    let handle = spawn_embedded("127.0.0.1", 0, Managers::default(), TOKEN.to_string())
        .await
        .expect("server should bind");
    let base = format!("http://{}", handle.addr());
    let ws_url = format!("ws://{}/agent/claude/{SID}/ws?token={TOKEN}", handle.addr());
    let (pane, _) = support::start_claude(&base, &project, SID).await;
    let (mut ws, _) = tokio_tungstenite::connect_async(&ws_url).await.unwrap();
    let snapshot = next_json(&mut ws).await;
    assert_eq!(prompts(&snapshot), ["first", "second"]);

    let rewind = |message: &str, code: bool, dry_run: bool| {
        json!({"t": "rewind", "messageId": message, "code": code, "conversation": true,
            "dryRun": dry_run})
        .to_string()
    };
    // History from before checkpoints: the files can't come back.
    ws.send(Message::Text(rewind(FIRST, true, true)))
        .await
        .unwrap();
    let reply = next_json(&mut ws).await;
    assert_eq!(reply["t"], "rewind");
    assert_eq!(reply["error"], Value::Null);
    assert_eq!(reply["files"]["canRewind"], false, "{reply}");
    assert!(reply["files"]["error"]
        .as_str()
        .unwrap()
        .contains("checkpoint"));
    ws.send(Message::Text(rewind(FIRST, true, false)))
        .await
        .unwrap();
    let reply = next_json(&mut ws).await;
    assert!(reply["error"].as_str().is_some(), "{reply}");
    assert!(
        project.join("made.txt").exists(),
        "a refused restore touches nothing"
    );
    // Files and conversation: the conversation can't be cut at a message it
    // doesn't have, so the files stay too.
    ws.send(Message::Text(rewind(LOST, true, false)))
        .await
        .unwrap();
    let reply = next_json(&mut ws).await;
    assert!(reply["error"].as_str().is_some(), "{reply}");
    assert!(
        project.join("made.txt").exists(),
        "a conversation rewind that fails its checks leaves the files"
    );

    let turn = support::get(
        &base,
        &format!("/agent/claude/{SID}/diff?scope=turn&messageId={SECOND}"),
    )
    .await;
    let turn = turn.as_str().unwrap();
    assert!(
        turn.contains("-before") && turn.contains("+after") && turn.contains("+new"),
        "{turn}"
    );
    let uncommitted = support::get(
        &base,
        &format!("/agent/claude/{SID}/diff?scope=uncommitted"),
    )
    .await;
    assert!(
        uncommitted.as_str().unwrap().contains("+after"),
        "{uncommitted}"
    );

    ws.send(Message::Text(rewind(SECOND, true, true)))
        .await
        .unwrap();
    let reply = next_json(&mut ws).await;
    assert_eq!(reply["files"]["canRewind"], true, "{reply}");
    assert_eq!(
        reply["files"]["filesChanged"].as_array().unwrap().len(),
        2,
        "{reply}"
    );
    assert!(
        project.join("made.txt").exists(),
        "a preview touches nothing"
    );

    ws.send(Message::Text(rewind(SECOND, true, false)))
        .await
        .unwrap();
    let reply = next_json(&mut ws).await;
    assert_eq!(reply["error"], Value::Null, "{reply}");
    assert_eq!(next_json(&mut ws).await["t"], "replaced");
    assert_eq!(
        std::fs::read_to_string(project.join("a.txt")).unwrap(),
        "before\n"
    );
    assert!(!project.join("made.txt").exists());

    // Re-attaching (as clients do on `replaced`) finds the conversation cut
    // before the prompt, under the same id.
    assert_eq!(support::start_claude(&base, &project, SID).await.0, pane);
    let (mut ws, _) = tokio_tungstenite::connect_async(&ws_url).await.unwrap();
    let snapshot = next_json(&mut ws).await;
    assert_eq!(snapshot["sessionId"], SID);
    assert_eq!(prompts(&snapshot), ["first"]);

    let mut launches = String::new();
    for _ in 0..50 {
        launches = std::fs::read_to_string(&args).unwrap();
        if launches.lines().count() >= 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let launches: Vec<&str> = launches.lines().collect();
    assert_eq!(launches.len(), 2, "{launches:?}");
    assert!(launches[1].contains(&format!("--resume {SID} --resume-session-at={REPLY}")));
    let received = std::fs::read_to_string(&log).unwrap();
    assert!(!received.contains("rewind_files"), "{received}");

    ws.send(Message::Text(
        json!({"t": "prompt", "text": "/resume"}).to_string(),
    ))
    .await
    .unwrap();
    let snapshot = loop {
        let frame = next_json(&mut ws).await;
        if frame["t"] == "snapshot" {
            break frame;
        }
    };
    assert_eq!(snapshot["sessionId"], OTHER);
    assert_eq!(prompts(&snapshot), ["from the other session"]);
    // Another conversation, not a continuation: the old id is free again.
    let listed = support::get(&base, "/agent").await;
    assert!(
        !listed.to_string().contains(SID),
        "the old id is no session's: {listed}"
    );

    support::close_pane(&base, &pane).await;
    handle.stop().await;
}
