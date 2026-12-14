use serde_json::json;
use workbench_core::claude_transcript::{ToolStatus, TranscriptItem};

use super::{phase, render, specs, Phase};

fn idle(turn_ended_at: Option<u64>, prompted_at: u64) -> (&'static str, bool) {
    phase(Phase {
        exited: false,
        waiting: false,
        working: false,
        turn_ended_at,
        prompted_at,
    })
}

#[test]
fn a_worker_is_done_once_a_turn_since_its_last_prompt_ended() {
    assert_eq!(
        idle(None, 0),
        ("idle", false),
        "its launch turn hasn't ended"
    );
    assert_eq!(idle(Some(10), 0), ("idle", true), "its launch turn ended");
    assert_eq!(
        idle(Some(10), 20),
        ("idle", false),
        "prompted after that turn"
    );
    assert_eq!(idle(Some(30), 20), ("idle", true));
}

#[test]
fn waiting_and_exited_workers_are_done_and_working_ones_are_not() {
    let p = |exited, waiting, working| {
        phase(Phase {
            exited,
            waiting,
            working,
            turn_ended_at: None,
            prompted_at: 5,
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
