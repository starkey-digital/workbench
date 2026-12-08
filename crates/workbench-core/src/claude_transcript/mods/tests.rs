use serde_json::{json, Value};

use crate::claude_transcript::{ChatView, EventKind, Transcript, TranscriptItem};

fn status(plugin: &str, text: Value) -> Value {
    json!({"type": "workbench_mod_status", "plugin": plugin, "text": text})
}

fn pane(plugin: &str, id: &str, tree: Value) -> Value {
    json!({"type": "workbench_mod_view", "plugin": plugin, "view": "pane", "id": id, "title": "Deploys", "tree": tree})
}

fn band(plugin: &str, tree: Value) -> Value {
    json!({"type": "workbench_mod_view", "plugin": plugin, "view": "band", "tree": tree})
}

fn text(s: &str) -> Value {
    json!({"type": "Text", "children": [s]})
}

#[test]
fn keeps_each_mods_status_band_and_panes_until_cleared() {
    let mut t = Transcript::default();
    t.apply(&status("second-look", json!("review: claude Read src/auth.js")));
    t.apply(&band("second-look", text("2 reviewers running")));
    t.apply(&pane("deploys", "main", text("api: live")));
    t.apply(&pane("deploys", "main", text("api: rolling back")));

    let mods = &t.meta().mods;
    assert_eq!(mods.len(), 2);
    assert_eq!(
        mods[0].status.as_deref(),
        Some("review: claude Read src/auth.js")
    );
    assert_eq!(mods[0].band, Some(text("2 reviewers running")));
    assert_eq!(mods[1].panes.len(), 1, "one pane per id");
    assert_eq!(mods[1].panes[0].tree, text("api: rolling back"));
    assert_eq!(mods[1].panes[0].title.as_deref(), Some("Deploys"));

    t.apply(&status("second-look", Value::Null));
    t.apply(&band("second-look", Value::Null));
    t.apply(&pane("deploys", "main", Value::Null));
    assert!(t.meta().mods.is_empty(), "a mod with nothing left to show goes");
}

#[test]
fn a_new_process_clears_every_mod() {
    let mut t = Transcript::default();
    t.apply(&status("second-look", json!("review: passed")));
    t.restarted(Transcript::default());
    assert!(t.meta().mods.is_empty());
}

#[test]
fn a_tree_too_big_to_send_is_dropped() {
    let mut t = Transcript::default();
    t.apply(&band("big", text(&"x".repeat(20 * 1024))));
    assert!(t.meta().mods.is_empty());
}

#[test]
fn a_stored_toast_row_is_an_event_from_its_mod() {
    let mut t = Transcript::default();
    t.apply(&json!({
        "type": "system", "subtype": "informational", "uuid": "t1",
        "content": "second-look: review: passed",
        "pluginRow": {"plugin": "workbench", "name": "workbench.toast",
                      "data": {"plugin": "second-look", "text": "review: passed"}}
    }));
    // Any other informational row (the CLI's own notices) stays out.
    t.apply(&json!({
        "type": "system", "subtype": "informational", "uuid": "n1",
        "content": "workbench: its classic.Stop hook was skipped."
    }));
    match t.items() {
        [TranscriptItem::Event {
            id,
            event,
            title,
            source,
            ..
        }] => {
            assert_eq!(id, "t1");
            assert_eq!(*event, EventKind::Toast);
            assert_eq!(title, "review: passed");
            assert_eq!(source.as_deref(), Some("second-look"));
        }
        other => panic!("{other:?}"),
    }
}
