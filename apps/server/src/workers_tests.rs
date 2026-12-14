use serde_json::json;
use workbench_core::claude_transcript::{ToolStatus, TranscriptItem};

use super::{phase, render, specs, Phase};
use crate::agent::LastPrompt;

fn idle(turn_ended_at: Option<u64>, last_prompt: LastPrompt) -> (&'static str, bool) {
    phase(Phase {
        exited: false,
        waiting: false,
        working: false,
        turn_ended_at,
        last_prompt,
    })
}

#[test]
fn a_worker_is_done_once_the_turn_that_took_its_last_prompt_ended() {
    assert_eq!(
        idle(None, LastPrompt::None),
        ("idle", false),
        "its launch turn hasn't ended"
    );
    assert_eq!(
        idle(Some(10), LastPrompt::None),
        ("idle", true),
        "its launch turn ended"
    );
    assert_eq!(
        idle(Some(30), LastPrompt::Sent("more".into())),
        ("idle", false),
        "a turn ended before the CLI took the prompt"
    );
    assert_eq!(
        idle(Some(10), LastPrompt::Echoed(20)),
        ("idle", false),
        "an older turn"
    );
    assert_eq!(idle(Some(30), LastPrompt::Echoed(20)), ("idle", true));
}

#[test]
fn waiting_and_exited_workers_are_done_and_working_ones_are_not() {
    let p = |exited, waiting, working| {
        phase(Phase {
            exited,
            waiting,
            working,
            turn_ended_at: None,
            last_prompt: LastPrompt::Echoed(5),
        })
    };
    assert_eq!(p(false, false, true), ("working", false));
    assert_eq!(p(false, true, true), ("waiting", true));
    assert_eq!(p(true, true, false), ("exited", true));
}

#[test]
fn items_render_as_short_lines_and_thinking_is_left_out() {
    let tool = TranscriptItem::Tool {
        id: "t".into(),
        name: "Bash".into(),
        input: json!({ "command": "cargo test", "description": "run tests" }),
        status: ToolStatus::Error,
        output: None,
        full_output_bytes: None,
        patch: None,
    };
    assert_eq!(render(&tool).unwrap(), "tool Bash (failed): cargo test");
    let long = TranscriptItem::Text {
        id: "a".into(),
        text: "x".repeat(10_000),
    };
    assert!(render(&long).unwrap().chars().count() < 4100);
    let thinking = TranscriptItem::Thinking {
        id: "th".into(),
        text: "hmm".into(),
    };
    assert_eq!(render(&thinking), None);
}

#[test]
fn every_tool_has_a_closed_object_schema() {
    let specs = specs();
    let names: Vec<&str> = specs
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    assert_eq!(
        names,
        [
            "create_worktree",
            "start_worker",
            "list_workers",
            "read_worker",
            "message_worker",
            "wait_for_workers",
            "stop_worker"
        ]
    );
    for tool in specs.as_array().unwrap() {
        assert_eq!(tool["inputSchema"]["type"], "object");
        assert_eq!(tool["inputSchema"]["additionalProperties"], false);
    }
}

fn located(status: crate::workspace::Status) -> crate::workspace::Located {
    crate::workspace::Located {
        pane: workbench_core::workspace::Pane {
            id: "w1".into(),
            kind: workbench_core::workspace::PaneKind::Claude,
            session_id: Some("s1".into()),
            previous_ids: Vec::new(),
            account_id: None,
            prompt: None,
            command: None,
            codex_mode: None,
            owner: Some("c1".into()),
        },
        label: "Claude 1".into(),
        project_path: "/p".into(),
        worktree_path: None,
        status,
        error: None,
    }
}

#[test]
fn a_worker_without_a_session_reports_its_pane() {
    use crate::workspace::Status;
    let trust = super::status(located(Status::NeedsTrust), None);
    assert_eq!((trust.status, trust.settled), ("waiting", true));
    assert!(trust.waiting_on.unwrap().contains("trust"));
    let gone = super::status(located(Status::Exited), None);
    assert_eq!((gone.status, gone.settled), ("exited", true));
    let starting = super::status(located(Status::Starting), None);
    assert_eq!((starting.status, starting.settled), ("starting", false));
}

#[tokio::test]
async fn a_sandboxed_coordinator_makes_no_worktree_and_no_codex_worker() {
    let workspace = crate::workspace::WorkspaceService::default();
    let applied = workspace
        .command(workbench_core::workspace::Command::NewSession {
            target: workbench_core::workspace::Target::Location {
                project_path: "/p".into(),
                worktree_path: None,
                project_name: None,
                branch: None,
            },
            kind: workbench_core::workspace::PaneKind::Shell,
            resume: None,
            prompt: None,
            account_id: None,
            label: None,
            command: None,
            codex_mode: None,
            owner: None,
        })
        .unwrap();
    let tools = super::Tools {
        workspace: workspace.clone(),
        agents: crate::agent::AgentManager::default(),
        coordinator: applied.pane_id.unwrap(),
        sandboxed: true,
    };
    let worktree = tools
        .clone()
        .call("create_worktree", json!({ "branch": "feat/x" }))
        .await
        .unwrap_err();
    assert!(format!("{worktree:#}").contains("sandbox"), "{worktree:#}");
    let codex = tools
        .call("start_worker", json!({ "agent": "codex", "prompt": "go" }))
        .await
        .unwrap_err();
    assert!(format!("{codex:#}").contains("Codex"), "{codex:#}");
    assert!(workspace.panes(|p| p.owner.is_some()).is_empty());
}
