//! The worker tools (`/mod/tools`): a coordinator's terminal token, with the
//! tools key its `claude` was launched with (its `--settings` file), claimed
//! once by its plugin, starts, reads, prompts, waits on and stops
//! workers, reaches no one else's, and a worker starts none of its own. It
//! also adds projects and starts workers in them. Its own test binary because
//! it sets process-global env.
#![cfg(unix)]

mod support;

use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};
use workbench_server::{spawn_embedded, Managers};

const TOKEN: &str = "e2e-token-0123456789abcdef0123456789";
const COORDINATOR: &str = "5e5e5e5e-0000-4000-8000-0000000003a1";
const STRANGER: &str = "5e5e5e5e-0000-4000-8000-0000000003a2";

/// Hands the test its mod link and the key its settings file gave it (as
/// Claude puts a settings file's `env` in its own), then answers its launch prompt and each
/// prompt after with one turn, as the plugin reports a real one.
const FAKE_CLAUDE: &str = r#"#!/usr/bin/env python3
import json, os, sys, time
args = sys.argv[1:]
sid = next(args[i + 1] for i, a in enumerate(args) if a in ("--session-id", "--resume"))
settings = args[args.index("--settings") + 1] if "--settings" in args else None
key = json.load(open(settings)).get("env", {}).get("WORKBENCH_TOOLS_KEY", "") if settings else ""
link = {"url": os.environ["WORKBENCH_MOD_URL"], "token": os.environ["WORKBENCH_MOD_TOKEN"],
        "key": key, "settings": settings, "envKey": os.environ.get("WORKBENCH_TOOLS_KEY")}
with open(os.path.join(os.environ["FAKE_CLAUDE_LINKS"], sid + ".json"), "w") as f:
    json.dump(link, f)
n = 0
def turn(text):
    global n
    n += 1
    for line in (
        {"type": "user", "uuid": "u%d" % n, "message": {"role": "user", "content": text}},
        {"type": "assistant", "uuid": "a%d" % n, "message": {"id": "m%d" % n, "content": [{"type": "text", "text": "did: " + text}]}},
        {"type": "result", "subtype": "success"},
    ):
        time.sleep(0.2)
        print(json.dumps(line), flush=True)
if "--" in args:
    turn(args[args.index("--") + 1])
for line in sys.stdin:
    message = json.loads(line).get("message", {})
    content = message.get("content")
    if isinstance(content, list):
        content = "".join(c.get("text", "") for c in content if isinstance(c, dict))
    if content:
        turn(content)
"#;

/// What a terminal's `claude` was handed: `url`, `token`, `key`, `settings`.
async fn link(dir: &Path, sid: &str) -> Value {
    let file = dir.join(format!("{sid}.json"));
    for _ in 0..100 {
        if let Ok(read) =
            serde_json::from_str::<Value>(&std::fs::read_to_string(&file).unwrap_or_default())
        {
            return read;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("{sid}'s terminal never started");
}

/// `POST /mod/tools` with a terminal's token and a key: its status and body.
async fn claim(url: &str, token: &str, key: &str) -> (u16, Value) {
    let res = reqwest::Client::new()
        .post(format!("{url}/mod/tools"))
        .header("x-workbench-mod-token", token)
        .header("x-workbench-tools-key", key)
        .send()
        .await
        .unwrap();
    let status = res.status().as_u16();
    (status, res.json().await.unwrap_or(Value::Null))
}

struct Agent {
    url: String,
    token: String,
    key: String,
}

impl Agent {
    /// The terminal's agent, its plugin having claimed the tools with its launch's key.
    async fn claimed(link: Value) -> Self {
        let field = |name: &str| link[name].as_str().unwrap().to_string();
        let (url, token, key) = (field("url"), field("token"), field("key"));
        assert!(!key.is_empty(), "the launch hands its claude a key: {link}");
        assert!(link["envKey"].is_null(), "and its terminal's env has none");
        let (status, body) = claim(&url, &token, &key).await;
        assert_eq!(status, 200, "{body}");
        assert_eq!(body["tools"].as_array().unwrap().len(), 11);
        let settings = std::fs::read_to_string(field("settings")).unwrap();
        assert!(
            !settings.contains(&key),
            "claimed, the key leaves the file: {settings}"
        );
        Self { url, token, key }
    }

    async fn post_call(&self, key: &str, name: &str, arguments: Value) -> reqwest::Response {
        reqwest::Client::new()
            .post(format!("{}/mod/tools/call", self.url))
            .header("x-workbench-mod-token", &self.token)
            .header("x-workbench-tools-key", key)
            .json(&json!({ "name": name, "arguments": arguments }))
            .send()
            .await
            .unwrap()
    }

    async fn call(&self, name: &str, arguments: Value) -> (Value, bool) {
        let res = self.post_call(&self.key, name, arguments).await;
        assert_eq!(res.status(), 200);
        let body: Value = res.json().await.unwrap();
        let text = body["text"].as_str().unwrap().to_string();
        let error = body["isError"] == true;
        (
            serde_json::from_str(&text).unwrap_or(Value::String(text)),
            error,
        )
    }

    async fn ok(&self, name: &str, arguments: Value) -> Value {
        let (answer, error) = self.call(name, arguments).await;
        assert!(!error, "{name}: {answer}");
        answer
    }

    async fn refused(&self, name: &str, arguments: Value) -> String {
        let (answer, error) = self.call(name, arguments).await;
        assert!(error, "{name} should be refused: {answer}");
        answer.as_str().unwrap().to_string()
    }
}

#[tokio::test]
async fn a_coordinator_drives_only_its_own_workers() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let fake = tmp.path().join("fake-claude.py");
    std::fs::write(&fake, FAKE_CLAUDE).unwrap();
    std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
    let project = tmp.path().join("project");
    std::fs::create_dir(&project).unwrap();
    std::fs::write(
        tmp.path().join("projects.json"),
        json!({ "projects": [{ "name": "test", "path": project }] }).to_string(),
    )
    .unwrap();
    let links = tmp.path().join("links");
    std::fs::create_dir(&links).unwrap();
    std::env::set_var("HOME", tmp.path());
    std::env::set_var("WORKBENCH_FAKE_CLAUDE", &fake);
    std::env::set_var("WORKBENCH_CLAUDE_BIN", support::mod_bridge(tmp.path()));
    std::env::set_var("WORKBENCH_CONFIG_DIR", tmp.path());
    std::env::set_var("FAKE_CLAUDE_LINKS", &links);

    let managers = Managers::default();
    let handle = spawn_embedded("127.0.0.1", 0, managers.clone(), TOKEN.to_string())
        .await
        .expect("server should bind");
    let base = format!("http://{}", handle.addr());
    support::start_claude(&base, &project, COORDINATOR).await;
    support::start_claude(&base, &project, STRANGER).await;
    let agent = |sid: &'static str| {
        let links = links.clone();
        async move { Agent::claimed(link(&links, sid).await).await }
    };
    let coordinator = agent(COORDINATOR).await;
    let stranger = agent(STRANGER).await;

    // Another process in the terminal has the token but not the key: it can
    // claim nothing and call nothing.
    assert_eq!(claim(&coordinator.url, &coordinator.token, "").await.0, 403);
    assert_eq!(
        claim(&coordinator.url, &coordinator.token, "guess").await.0,
        403
    );
    assert_eq!(
        claim(&coordinator.url, "not-a-terminal-token", &coordinator.key)
            .await
            .0,
        403
    );
    let keyless = coordinator
        .post_call("", "list_workers", json!({}))
        .await
        .status();
    assert_eq!(keyless, 403);
    let wrong = coordinator
        .post_call(&stranger.key, "list_workers", json!({}))
        .await
        .status();
    assert_eq!(wrong, 403);

    let started = coordinator
        .ok(
            "start_worker",
            json!({ "agent": "claude", "prompt": "fix the bug", "label": "Bugfix" }),
        )
        .await;
    let id = started["id"].as_str().unwrap().to_string();
    let owned = managers.workspace.panes(|p| p.id == id);
    assert_eq!(
        owned[0].pane.owner.as_deref().map(|o| !o.is_empty()),
        Some(true)
    );
    assert_eq!(owned[0].label, "Bugfix");

    let waited = coordinator
        .ok(
            "wait_for_workers",
            json!({ "ids": [id], "timeout_seconds": 30 }),
        )
        .await;
    assert_eq!(waited["timedOut"], false, "{waited}");
    assert_eq!(waited["workers"][0]["status"], "idle");
    let read = coordinator.ok("read_worker", json!({ "id": id })).await;
    let items: Vec<&str> = read["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i.as_str().unwrap())
        .collect();
    assert!(items.contains(&"assistant: did: fix the bug"), "{items:?}");

    // A prompt after the launch one: the earlier turn no longer counts as its answer.
    assert_eq!(
        coordinator
            .ok("message_worker", json!({ "id": id, "text": "and test it" }))
            .await,
        "Sent."
    );
    // One at a time, so each wait is on that prompt's own turn.
    let busy = coordinator
        .refused("message_worker", json!({ "id": id, "text": "and more" }))
        .await;
    assert!(busy.contains("still on its last prompt"), "{busy}");
    let waited = coordinator
        .ok(
            "wait_for_workers",
            json!({ "ids": [id], "timeout_seconds": 30 }),
        )
        .await;
    assert_eq!(waited["timedOut"], false);
    let read = coordinator
        .ok("read_worker", json!({ "id": id, "last": 1 }))
        .await;
    assert_eq!(read["items"], json!(["assistant: did: and test it"]));

    // Another agent sees none of it and touches none of it.
    assert_eq!(stranger.ok("list_workers", json!({})).await, json!([]));
    for (name, args) in [
        ("read_worker", json!({ "id": id })),
        ("message_worker", json!({ "id": id, "text": "stop" })),
        ("stop_worker", json!({ "id": id })),
    ] {
        assert!(stranger.refused(name, args).await.contains("no worker"));
    }

    // The worker itself starts none of its own.
    let worker_sid = owned[0].pane.session_id.clone().unwrap();
    let worker = Agent::claimed(link(&links, &worker_sid).await).await;
    let refused = worker
        .refused(
            "start_worker",
            json!({ "agent": "claude", "prompt": "more" }),
        )
        .await;
    assert!(refused.contains("can't start workers"), "{refused}");

    // Only its own project's worktrees.
    let elsewhere = coordinator
        .refused(
            "start_worker",
            json!({ "agent": "claude", "prompt": "x", "worktree_path": tmp.path() }),
        )
        .await;
    assert!(!elsewhere.is_empty());

    assert_eq!(
        coordinator.ok("stop_worker", json!({ "id": id })).await,
        "Stopped."
    );
    assert!(managers.workspace.panes(|p| p.id == id).is_empty());
    assert_eq!(coordinator.ok("list_workers", json!({})).await, json!([]));
    let none = coordinator
        .refused("wait_for_workers", json!({ "timeout_seconds": 1 }))
        .await;
    assert!(none.contains("no workers"), "{none}");

    projects_are_added_and_worked_in(&coordinator, &managers, tmp.path()).await;

    // A second claim means another process has the key: it's withdrawn.
    assert_eq!(
        claim(&stranger.url, &stranger.token, &stranger.key).await.0,
        403
    );
    let withdrawn = stranger
        .post_call(&stranger.key, "list_workers", json!({}))
        .await;
    assert_eq!(withdrawn.status(), 403);
}

async fn projects_are_added_and_worked_in(coordinator: &Agent, managers: &Managers, root: &Path) {
    let mut changes = managers.projects.subscribe();
    let parent = root.join("repos");
    std::fs::create_dir(&parent).unwrap();
    let new = parent.join("new-app");

    let unknown = coordinator
        .refused(
            "start_worker",
            json!({ "agent": "claude", "prompt": "x", "project_path": new }),
        )
        .await;
    assert!(unknown.contains("not a project"), "{unknown}");

    let made = coordinator
        .ok(
            "create_project",
            json!({ "name": "new-app", "parent": parent }),
        )
        .await;
    assert_eq!(made["name"], "new-app");
    assert_eq!(made["path"], json!(new));
    assert!(new.join(".git").is_dir());
    assert!(
        changes.has_changed().unwrap(),
        "the desktop reloads its list"
    );
    changes.mark_unchanged();
    let taken = coordinator
        .refused(
            "create_project",
            json!({ "name": "new-app", "parent": parent }),
        )
        .await;
    assert!(taken.contains("already exists"), "{taken}");

    let started = coordinator
        .ok(
            "start_worker",
            json!({ "agent": "claude", "prompt": "scaffold it", "project_path": new }),
        )
        .await;
    let id = started["id"].as_str().unwrap();
    let waited = coordinator
        .ok(
            "wait_for_workers",
            json!({ "ids": [id], "timeout_seconds": 30 }),
        )
        .await;
    assert_eq!(waited["workers"][0]["status"], "idle", "{waited}");
    assert_eq!(waited["workers"][0]["folder"], json!(new));
    coordinator.ok("stop_worker", json!({ "id": id })).await;

    let git = |args: &[&str]| {
        let ran = std::process::Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@example.com"])
            .args(args)
            .current_dir(&new)
            .output()
            .unwrap();
        assert!(ran.status.success(), "{ran:?}");
    };
    git(&["commit", "--allow-empty", "-m", "first"]);
    let worktree = coordinator
        .ok(
            "create_worktree",
            json!({ "branch": "feat/x", "base": "HEAD", "project_path": new }),
        )
        .await;
    let started = coordinator
        .ok(
            "start_worker",
            json!({ "agent": "claude", "prompt": "go", "project_path": new, "worktree_path": worktree["path"] }),
        )
        .await;
    let id = started["id"].as_str().unwrap();
    let pane = managers.workspace.panes(|p| p.id == id).remove(0);
    assert_eq!(Path::new(&pane.project_path), new);
    // Git lists it with symlinks resolved (macOS's /var).
    assert_eq!(
        Path::new(&pane.worktree_path.unwrap()),
        std::fs::canonicalize(worktree["path"].as_str().unwrap()).unwrap()
    );
    coordinator.ok("stop_worker", json!({ "id": id })).await;

    let cloned = coordinator
        .ok(
            "clone_project",
            json!({ "url": new, "parent": parent, "folder": "copy" }),
        )
        .await;
    assert_eq!(cloned["path"], json!(parent.join("copy")));
    assert!(changes.has_changed().unwrap());

    let existing = root.join("existing");
    std::fs::create_dir(&existing).unwrap();
    coordinator
        .ok(
            "add_project",
            json!({ "path": existing, "name": "Existing" }),
        )
        .await;
    let listed = coordinator.ok("list_projects", json!({})).await;
    let names: Vec<_> = listed
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["test", "new-app", "copy", "Existing"]);
}
