use serde_json::json;
use workbench_core::claude_transcript::{ToolStatus, TranscriptItem};

use super::{phase, render, specs, Phase};

fn p(exited: bool, waiting: bool, working: bool, answered: bool) -> (&'static str, bool) {
    phase(Phase {
        exited,
        waiting,
        working,
        answered,
    })
}

#[test]
fn an_idle_worker_is_done_once_its_last_prompt_was_answered() {
    assert_eq!(p(false, false, false, false), ("idle", false));
    assert_eq!(p(false, false, false, true), ("idle", true));
}

#[test]
fn waiting_and_exited_workers_are_done_and_working_ones_are_not() {
    assert_eq!(p(false, false, true, true), ("working", false));
    assert_eq!(p(false, true, true, false), ("waiting", true));
    assert_eq!(p(true, true, false, false), ("exited", true));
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
            "list_projects",
            "create_project",
            "add_project",
            "clone_project",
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
            sandboxed: false,
            pr_watch: None,
        },
        label: "Claude 1".into(),
        project_path: "/p".into(),
        worktree_path: None,
        status,
        spawned: Some(std::time::Instant::now()),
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
async fn a_sandboxed_coordinator_adds_no_project_and_stays_in_its_own() {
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
            sandboxed: false,
        })
        .unwrap();
    let tools = super::Tools {
        workspace: workspace.clone(),
        agents: crate::agent::AgentManager::default(),
        projects: crate::changes::Changes::default(),
        coordinator: applied.pane_id.unwrap(),
        sandboxed: true,
    };
    let worktree = tools
        .clone()
        .call("create_worktree", json!({ "branch": "feat/x" }))
        .await
        .unwrap_err();
    assert!(format!("{worktree:#}").contains("sandbox"), "{worktree:#}");
    let tmp = tempfile::tempdir().unwrap();
    for (name, arguments) in [
        (
            "create_project",
            json!({ "name": "new", "parent": tmp.path() }),
        ),
        ("add_project", json!({ "path": tmp.path() })),
        (
            "clone_project",
            json!({ "url": tmp.path(), "parent": tmp.path(), "folder": "new" }),
        ),
    ] {
        let refused = tools.clone().call(name, arguments).await.unwrap_err();
        assert!(format!("{refused:#}").contains("sandbox"), "{refused:#}");
    }
    assert!(!tmp.path().join("new").exists());
    let codex = tools
        .call("start_worker", json!({ "agent": "codex", "prompt": "go" }))
        .await
        .unwrap_err();
    assert!(format!("{codex:#}").contains("Codex"), "{codex:#}");
    assert!(workspace.panes(|p| p.owner.is_some()).is_empty());
}

#[tokio::test]
async fn naming_its_own_project_from_a_worktree_means_the_projects_folder() {
    use workbench_core::workspace::{Command, PaneKind, Target};
    let workspace = crate::workspace::WorkspaceService::default();
    let applied = workspace
        .command(Command::NewSession {
            target: Target::Location {
                project_path: "/p".into(),
                worktree_path: Some("/p-feat".into()),
                project_name: None,
                branch: Some("feat".into()),
            },
            kind: PaneKind::Shell,
            resume: None,
            prompt: None,
            account_id: None,
            label: None,
            command: None,
            codex_mode: None,
            owner: None,
            sandboxed: false,
        })
        .unwrap();
    let tools = super::Tools {
        workspace: workspace.clone(),
        agents: crate::agent::AgentManager::default(),
        projects: crate::changes::Changes::default(),
        coordinator: applied.pane_id.unwrap(),
        sandboxed: false,
    };
    for (project_path, worktree) in [(None, Some("/p-feat")), (Some("/p"), None)] {
        let answer = tools
            .clone()
            .call(
                "start_worker",
                json!({ "agent": "codex", "prompt": "go", "project_path": project_path }),
            )
            .await
            .unwrap();
        let answer: serde_json::Value = serde_json::from_str(&answer).unwrap();
        let worker = workspace.panes(|p| answer["id"] == p.id).remove(0);
        assert_eq!(worker.project_path, "/p");
        assert_eq!(worker.worktree_path.as_deref(), worktree);
    }
}
