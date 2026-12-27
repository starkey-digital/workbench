//! The Workbench tools an agent drives other agents with (`GET /mod/tools`,
//! `POST /mod/tools/call`). A coordinator, the pane whose terminal token
//! calls, makes worktrees of its project (or of another registered one, which
//! it may add: `projects.rs`) and starts Claude or Codex workers in them, then
//! reads, prompts, waits on and stops them. It reaches only the workers it
//! started (`Pane::owner`, saved with the workspace), a worker starts none of
//! its own, and every worker launches as one the person opened would: the
//! saved permission mode and sandbox, never the coordinator's.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use workbench_core::claude_transcript::{ToolStatus, TranscriptItem};
use workbench_core::types::CreateWorktreeRequest;
use workbench_core::workspace::{CodexMode, Command, PaneKind, Target};

use crate::agent::{AgentManager, AgentSession, AgentSummary};
use crate::changes::Changes;
use crate::workspace::{Located, Status, WorkspaceService};

mod projects;

/// Workers one coordinator may have open at once.
pub const MAX_WORKERS: usize = 8;
const READ_DEFAULT: usize = 20;
const READ_MAX: usize = 100;
const WAIT_DEFAULT_SECS: u64 = 300;
/// Under the ten minutes the plugin's `$.http.fetch` allows a request.
pub const WAIT_MAX_SECS: u64 = 540;
const WAIT_TICK: Duration = Duration::from_secs(1);
/// Per item `read_worker` returns, so one long answer doesn't crowd out the rest.
const TEXT_CHARS: usize = 4000;
const TOOL_CHARS: usize = 300;

/// The tools as MCP lists them: `name`, `description`, `inputSchema`.
pub fn specs() -> Value {
    let id = json!({ "type": "string", "description": "The worker's id, from start_worker or list_workers." });
    let project = json!({ "type": "string", "description": "Another project's path, from list_projects or the tool that added it. Defaults to yours." });
    let [list, create, add, clone] = projects::specs();
    json!([
        list,
        create,
        add,
        clone,
        {
            "name": "create_worktree",
            "description": "Create a git worktree of your project on a branch (a new branch unless it exists), \
                for a worker to work in without touching your folder or another worker's. Returns its path.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "branch": { "type": "string", "description": "Branch name, e.g. feat/search." },
                    "base": { "type": "string", "description": "For a new branch: what it starts from. Defaults to the host's worktree setting (usually origin's default branch)." },
                    "project_path": project
                },
                "required": ["branch"],
                "additionalProperties": false
            }
        },
        {
            "name": "start_worker",
            "description": "Start a Claude or Codex session (a worker) in a Workbench tab with a first prompt, \
                in one of your project's worktrees (create_worktree) or, by default, your own folder; \
                with project_path, in that project's folder or one of its worktrees. \
                It runs on its own: check on it with wait_for_workers, list_workers or read_worker. \
                The person sees it in Workbench and answers its permission prompts there. \
                Returns its id.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "agent": { "type": "string", "enum": ["claude", "codex"] },
                    "prompt": { "type": "string", "description": "The task, complete: the worker sees nothing of your conversation." },
                    "project_path": project,
                    "worktree_path": { "type": "string", "description": "A worktree of the project, as create_worktree returned it." },
                    "label": { "type": "string", "description": "Its tab's name." }
                },
                "required": ["agent", "prompt"],
                "additionalProperties": false
            }
        },
        {
            "name": "list_workers",
            "description": "Your workers and what each is doing: starting, working, waiting (on the person: a permission prompt or question), idle (its turn ended) or exited.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        },
        {
            "name": "read_worker",
            "description": "A worker's status and its latest conversation items: its prompts, its answers and the tools it ran.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": id,
                    "last": { "type": "integer", "minimum": 1, "maximum": READ_MAX, "description": format!("How many items, newest last (default {READ_DEFAULT}).") }
                },
                "required": ["id"],
                "additionalProperties": false
            }
        },
        {
            "name": "message_worker",
            "description": "Send a worker a prompt. Mid-turn it joins the running turn, else it starts the next one.",
            "inputSchema": {
                "type": "object",
                "properties": { "id": id, "text": { "type": "string" } },
                "required": ["id", "text"],
                "additionalProperties": false
            }
        },
        {
            "name": "wait_for_workers",
            "description": "Wait until one of the workers is done for now: its turn since your last prompt ended, \
                it waits on the person, or it exited. Returns every one's status, and whether the wait timed out. \
                Pass ids to wait only on those: a worker that is already done returns at once.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "ids": { "type": "array", "items": { "type": "string" } },
                    "timeout_seconds": { "type": "integer", "minimum": 1, "maximum": WAIT_MAX_SECS, "description": format!("Default {WAIT_DEFAULT_SECS}.") }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "stop_worker",
            "description": "End a worker's session and close its tab. Its worktree and commits stay.",
            "inputSchema": {
                "type": "object",
                "properties": { "id": id },
                "required": ["id"],
                "additionalProperties": false
            }
        }
    ])
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Worker {
    pub id: String,
    pub label: String,
    pub agent: &'static str,
    pub folder: String,
    pub status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// What it waits on the person for.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waiting_on: Option<String>,
    /// Why its pane failed to start.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Done for now: what `wait_for_workers` returns on.
    #[serde(skip)]
    pub settled: bool,
}

#[derive(Deserialize)]
struct Worktree {
    branch: String,
    base: Option<String>,
    project_path: Option<String>,
}

#[derive(Deserialize)]
struct Start {
    agent: String,
    prompt: String,
    project_path: Option<String>,
    worktree_path: Option<String>,
    label: Option<String>,
}

#[derive(Deserialize)]
struct Read {
    id: String,
    last: Option<usize>,
}

#[derive(Deserialize)]
struct Message {
    id: String,
    text: String,
}

#[derive(Deserialize)]
struct Wait {
    ids: Option<Vec<String>>,
    timeout_seconds: Option<u64>,
}

#[derive(Deserialize)]
struct Id {
    id: String,
}

fn args<T: serde::de::DeserializeOwned>(arguments: Value) -> Result<T> {
    let arguments = if arguments.is_null() {
        json!({})
    } else {
        arguments
    };
    serde_json::from_value(arguments).context("invalid arguments")
}

/// An optional argument, unless blank.
fn given(argument: Option<&str>) -> Option<&str> {
    argument.map(str::trim).filter(|a| !a.is_empty())
}

fn text(value: &impl Serialize) -> Result<String> {
    Ok(serde_json::to_string_pretty(value)?)
}

/// A worker's live session: its summary, and the session to prompt or read.
type Live = (AgentSummary, Arc<AgentSession>);

/// What one coordinator's tools act on.
#[derive(Clone)]
pub struct Tools {
    pub workspace: WorkspaceService,
    pub agents: AgentManager,
    /// Bumped when a tool adds a project (`Managers::projects`).
    pub projects: Changes,
    /// The calling pane.
    pub coordinator: String,
    /// Its `claude` runs under the sandbox runtime.
    pub sandboxed: bool,
}

/// Held from counting a coordinator's workers to opening the next one, so
/// two starts at once can't both get under the cap.
static STARTING: Mutex<()> = Mutex::new(());
/// How long a worker's spawn may take to attach before it counts as stalled:
/// a `claude` that failed in its shell leaves the shell running.
const STALLED_AFTER: Duration = Duration::from_secs(120);

impl Tools {
    /// Run tool `name`; its answer is text for the model. Blocking, except
    /// `wait_for_workers`, which the caller awaits.
    pub async fn call(self, name: &str, arguments: Value) -> Result<String> {
        if name == "wait_for_workers" {
            return self.wait(args(arguments)?).await;
        }
        let name = name.to_string();
        tokio::task::spawn_blocking(move || match name.as_str() {
            "list_projects" => self.list_projects(),
            "create_project" => self.create_project(args(arguments)?),
            "add_project" => self.add_project(args(arguments)?),
            "clone_project" => self.clone_project(args(arguments)?),
            "create_worktree" => self.create_worktree(args(arguments)?),
            "start_worker" => self.start(args(arguments)?),
            "list_workers" => text(&self.list()),
            "read_worker" => self.read(args(arguments)?),
            "message_worker" => self.message(args(arguments)?),
            "stop_worker" => self.stop(args::<Id>(arguments)?.id),
            other => bail!("unknown tool {other}"),
        })
        .await?
    }

    fn me(&self) -> Result<Located> {
        self.workspace
            .panes(|p| p.id == self.coordinator)
            .pop()
            .context("your pane is no longer open in Workbench")
    }

    fn mine(&self) -> Vec<Located> {
        self.workspace
            .panes(|p| p.owner.as_deref() == Some(self.coordinator.as_str()))
    }

    fn worker(&self, id: &str) -> Result<Located> {
        self.mine()
            .into_iter()
            .find(|w| w.pane.id == id)
            .with_context(|| format!("no worker {id} of yours (list_workers shows them)"))
    }

    fn create_worktree(&self, a: Worktree) -> Result<String> {
        let branch = a.branch.trim();
        if branch.is_empty() || branch.starts_with('-') {
            bail!("invalid branch name");
        }
        // The sandbox keeps the session from registering worktrees: one made
        // for it, git dir included, would be writable to it on Linux.
        if self.sandboxed {
            bail!("this chat runs in Workbench's sandbox, which keeps it from making worktrees: ask the person to create one in Workbench, then start a worker in it");
        }
        let me = self.me()?;
        let repo_path = self
            .other_project(&me, a.project_path.as_deref())?
            .map_or(me.project_path, |p| p.path);
        let exists = workbench_core::git::list_branches(&repo_path)?
            .iter()
            .any(|b| !b.is_remote && b.name == branch);
        let path = workbench_core::worktrees::create(CreateWorktreeRequest {
            repo_path,
            branch: branch.to_string(),
            new_branch: !exists,
            copy_options: None,
            strategy: None,
            start_point: a.base.filter(|b| !b.trim().is_empty()),
            fetch_before_create: None,
        })?;
        text(&json!({ "path": path, "branch": branch, "newBranch": !exists }))
    }

    fn start(&self, a: Start) -> Result<String> {
        let me = self.me()?;
        if me.pane.owner.is_some() {
            bail!("a worker can't start workers of its own");
        }
        let prompt = a.prompt.trim();
        if prompt.is_empty() {
            bail!("the prompt is empty");
        }
        let kind = match a.agent.as_str() {
            "claude" => PaneKind::Claude,
            "codex" => PaneKind::Codex,
            other => bail!("unknown agent {other}: claude or codex"),
        };
        // Nothing a sandboxed coordinator starts may run outside the sandbox:
        // Codex never runs under it, and a Claude worker launches under the
        // settings as they are now.
        if self.sandboxed {
            if kind == PaneKind::Codex {
                bail!("this chat runs in Workbench's sandbox, which Codex doesn't run under: start a Claude worker");
            }
            let settings = workbench_core::config::load_workbench_settings()?;
            if !workbench_core::claude_launch::sandboxed(&settings) {
                bail!("this chat runs in Workbench's sandbox, which is now turned off: a worker would run outside it. Ask the person to restart this chat first");
            }
        }
        // A Claude worker gets its first prompt on its command line, which
        // Windows can't carry every character on.
        let launchable = workbench_core::launch_prompt::normalize(Some(prompt))
            .and_then(|p| workbench_core::launch_prompt::arg(&p));
        if kind == PaneKind::Claude && launchable.is_none() {
            bail!("on this host a Claude worker's first prompt can't hold a line break or any of \" % $ ` !: start it with a short one-line task, then send the rest with message_worker");
        }
        let own = me.worktree_path.as_deref().unwrap_or(&me.project_path);
        let other = self.other_project(&me, a.project_path.as_deref())?;
        let project_path = other.as_ref().map_or(&me.project_path, |p| &p.path).clone();
        // A project named alone means its folder, even from a worktree of it.
        let folder = given(a.worktree_path.as_deref()).or(given(a.project_path.as_deref()));
        let (worktree_path, branch) = match folder {
            None => (me.worktree_path.clone(), None),
            Some(path) if other.is_none() && workbench_core::projects::same_folder(path, own) => {
                (me.worktree_path.clone(), None)
            }
            // On Linux the sandbox's limits are fixed at launch: a worktree
            // made since may have git files this chat can write, which host
            // git in a worker's folder would then trust.
            Some(_) if self.sandboxed => {
                bail!("this chat runs in Workbench's sandbox, so its workers run in its own folder")
            }
            Some(path) => worktree_of(&project_path, path)?,
        };
        let _starting = STARTING.lock().unwrap_or_else(|e| e.into_inner());
        if self.mine().len() >= MAX_WORKERS {
            bail!("you have {MAX_WORKERS} workers open: stop one first");
        }
        let applied = self.workspace.command(Command::NewSession {
            target: Target::Location {
                project_path,
                worktree_path,
                project_name: other.map(|p| p.name),
                branch,
            },
            kind,
            resume: None,
            prompt: Some(prompt.to_string()),
            account_id: None,
            label: a.label,
            command: None,
            codex_mode: (kind == PaneKind::Codex).then_some(CodexMode::AppServer),
            owner: Some(self.coordinator.clone()),
            sandboxed: self.sandboxed,
        })?;
        let id = applied.pane_id.context("the worker's pane didn't open")?;
        text(&json!({ "id": id, "status": "starting" }))
    }

    /// Each worker with its live session, if it has one yet.
    fn sessions(&self) -> Vec<(Located, Option<Live>)> {
        let summaries = self.agents.summaries();
        self.mine()
            .into_iter()
            .map(|w| {
                // Newest first: a live session before one a restart left behind.
                let mut own = summaries
                    .iter()
                    .filter(|s| s.pane_id.as_deref() == Some(w.pane.id.as_str()));
                let summary = own
                    .clone()
                    .find(|s| !s.exited)
                    .or_else(|| own.next())
                    .cloned();
                let live = summary.and_then(|s| {
                    let session = self.agents.get(&s.session_id)?;
                    Some((s, session))
                });
                (w, live)
            })
            .collect()
    }

    fn list(&self) -> Vec<Worker> {
        self.sessions()
            .into_iter()
            .map(|(w, live)| status(w, live.as_ref()))
            .collect()
    }

    fn read(&self, a: Read) -> Result<String> {
        self.worker(&a.id)?;
        let (w, live) = self
            .sessions()
            .into_iter()
            .find(|(w, _)| w.pane.id == a.id)
            .context("the worker is gone")?;
        let n = a.last.unwrap_or(READ_DEFAULT).clamp(1, READ_MAX);
        let items: Vec<String> = live
            .as_ref()
            .map(|(_, s)| s.recent_items(n).iter().filter_map(render).collect())
            .unwrap_or_default();
        text(&json!({ "worker": status(w, live.as_ref()), "items": items }))
    }

    fn message(&self, a: Message) -> Result<String> {
        self.worker(&a.id)?;
        let text = a.text.trim();
        if text.is_empty() {
            bail!("the message is empty");
        }
        let session = self
            .sessions()
            .into_iter()
            .find(|(w, _)| w.pane.id == a.id)
            .and_then(|(_, live)| live)
            .filter(|(s, _)| !s.exited)
            .map(|(_, session)| session)
            .context("the worker isn't running (still starting, or it exited)")?;
        // Checked on the session the prompt goes to, so a restart in between
        // can't swap in another. One started before this chat was sandboxed
        // may run outside it.
        let launch = self.agents.launch_of(&session);
        if self.sandboxed && !launch.is_some_and(|(sandboxed, _)| sandboxed) {
            bail!("this worker runs outside the sandbox this chat runs in, so it can't be sent prompts from here");
        }
        // One prompt at a time, so each wait is on a turn of its own: its
        // last one, or its launch prompt, answered first.
        let sent = session.prompt_if(text, |s| {
            if s.sent_prompt() {
                return s.answered();
            }
            // A Claude launch prompt is on its command line; Codex sends
            // one as a chat prompt just after it starts. Answered first.
            let prompted = launch.map_or_else(|| s.launch_prompted(), |(_, prompted)| prompted);
            !prompted || s.answered()
        })?;
        if !sent {
            bail!("the worker is still on its last prompt: wait_for_workers, then send this");
        }
        Ok("Sent.".into())
    }

    fn stop(&self, id: String) -> Result<String> {
        self.worker(&id)?;
        self.workspace.command(Command::ClosePane {
            pane_id: id.clone(),
        })?;
        Ok("Stopped.".into())
    }

    async fn wait(self, a: Wait) -> Result<String> {
        let secs = a
            .timeout_seconds
            .unwrap_or(WAIT_DEFAULT_SECS)
            .clamp(1, WAIT_MAX_SECS);
        let deadline = Instant::now() + Duration::from_secs(secs);
        loop {
            let tools = self.clone();
            let ids = a.ids.clone();
            let workers = tokio::task::spawn_blocking(move || -> Result<Vec<Worker>> {
                let all = tools.list();
                if let Some(ids) = &ids {
                    if let Some(id) = ids.iter().find(|id| !all.iter().any(|w| w.id == **id)) {
                        bail!("no worker {id} of yours (list_workers shows them)");
                    }
                }
                Ok(all)
            })
            .await??;
            let watched = |w: &&Worker| a.ids.as_ref().is_none_or(|ids| ids.contains(&w.id));
            if !workers.iter().any(|w| watched(&w)) {
                bail!("you have no workers to wait for");
            }
            let done = workers.iter().filter(watched).any(|w| w.settled);
            let timed_out = !done && Instant::now() >= deadline;
            if done || timed_out {
                return text(&json!({ "timedOut": timed_out, "workers": workers }));
            }
            tokio::time::sleep(WAIT_TICK).await;
        }
    }
}

/// The worktree of `project` at `path`, and its branch; `None` for the
/// project's own folder. Git's main checkout is a worktree too when the
/// project is one of its linked checkouts.
fn worktree_of(project: &str, path: &str) -> Result<(Option<String>, Option<String>)> {
    if workbench_core::projects::same_folder(project, path) {
        return Ok((None, None));
    }
    let found = workbench_core::git::list_worktrees(project)?
        .into_iter()
        .find(|w| workbench_core::projects::same_folder(&w.path, path))
        .with_context(|| format!("{path} is not a worktree of {project}"))?;
    Ok((
        Some(found.path),
        Some(found.branch).filter(|b| !b.is_empty()),
    ))
}

fn status(w: Located, live: Option<&Live>) -> Worker {
    let (status, settled, title, waiting_on) = match live {
        // No session yet: what its pane shows.
        None => match w.status {
            Status::NeedsTrust => (
                "waiting",
                true,
                None,
                Some("the person to trust this folder in Workbench".to_string()),
            ),
            Status::Exited => ("exited", true, None, None),
            Status::Starting | Status::Running
                if w.spawned.is_some_and(|at| at.elapsed() >= STALLED_AFTER) =>
            {
                (
                    "stalled",
                    true,
                    None,
                    Some(
                        "it hasn't started after 2 minutes: the person should look at its tab"
                            .to_string(),
                    ),
                )
            }
            Status::Starting | Status::Running => ("starting", false, None, None),
        },
        Some((s, session)) => {
            let waiting_on = s
                .waiting
                .as_ref()
                .map(|w| format!("{}: {}", w.tool, w.preview));
            let (status, settled) = phase(Phase {
                exited: s.exited,
                waiting: waiting_on.is_some(),
                working: session.in_turn(),
                answered: session.answered(),
            });
            (status, settled, s.title.clone(), waiting_on)
        }
    };
    Worker {
        id: w.pane.id,
        label: w.label,
        agent: match w.pane.kind {
            PaneKind::Codex => "codex",
            _ => "claude",
        },
        folder: w.worktree_path.unwrap_or(w.project_path),
        status,
        title,
        waiting_on,
        error: w.error,
        settled,
    }
}

struct Phase {
    exited: bool,
    waiting: bool,
    working: bool,
    /// The turn that took its last prompt ended (`AgentSession::answered`).
    answered: bool,
}

/// A worker's status, and whether it is done for now: exited, waiting on the
/// person, or idle once the turn that took its last prompt ended.
fn phase(p: Phase) -> (&'static str, bool) {
    if p.exited {
        ("exited", true)
    } else if p.waiting {
        ("waiting", true)
    } else if p.working {
        ("working", false)
    } else {
        ("idle", p.answered)
    }
}

/// One transcript item as a line for the coordinator; `None` for what it
/// needn't read (thinking, events).
fn render(item: &TranscriptItem) -> Option<String> {
    let clip = workbench_core::text::truncate_chars;
    match item {
        TranscriptItem::User { text, .. } => Some(format!("user: {}", clip(text, TEXT_CHARS))),
        TranscriptItem::Text { text, .. } => Some(format!("assistant: {}", clip(text, TEXT_CHARS))),
        TranscriptItem::Tool {
            name,
            input,
            status,
            ..
        } => {
            let what = ["command", "file_path", "pattern", "description", "url"]
                .iter()
                .find_map(|k| input.get(k).and_then(Value::as_str))
                .map(str::to_string)
                .unwrap_or_else(|| input.to_string());
            let status = match status {
                ToolStatus::Running => "running",
                ToolStatus::Ok => "ok",
                ToolStatus::Error => "failed",
            };
            Some(format!(
                "tool {name} ({status}): {}",
                clip(&what, TOOL_CHARS)
            ))
        }
        TranscriptItem::Approval {
            tool,
            expired: false,
            decision: None,
            ..
        } => Some(format!("waiting on the person to approve {tool}")),
        _ => None,
    }
}

#[cfg(test)]
#[path = "workers_tests.rs"]
mod tests;
