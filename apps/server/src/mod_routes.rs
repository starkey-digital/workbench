//! Endpoints the `workbench` plugin inside a terminal pane's interactive
//! `claude` uses to run that session as a chat (see `agent::modlink`).
//! Exempt from the bearer check: each request carries the terminal's own
//! token, which only reaches that pane's shell.

use std::time::Duration;

use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use workbench_core::claude_accounts::RateWindow;
use workbench_core::claude_transcript::WaitingSummary;

use crate::agent::{short_id, AgentSession, OtherWorker};
use crate::error::{ApiError, ApiResult};
use crate::state::AppState;

pub const TOKEN_HEADER: &str = "x-workbench-mod-token";
/// How long a poll waits for a line before answering empty.
const POLL_WAIT: Duration = Duration::from_secs(20);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HelloBody {
    session_id: String,
    /// The plugin worker's numbering (absent: an older plugin).
    epoch: Option<String>,
    /// The `claude` process the worker runs in, the same across its hot
    /// reloads (absent: an older plugin).
    process: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutBody {
    session_id: String,
    #[serde(default)]
    lines: Vec<Value>,
    /// The first line's number, the rest following, in the worker's `epoch`
    /// (absent: an older plugin).
    seq: Option<u64>,
    /// Each line's own number, where the plugin dropped some in between.
    seqs: Option<Vec<u64>>,
    epoch: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PollQuery {
    session_id: String,
    /// The newest line the plugin handled; absent from an older plugin, whose
    /// lines are taken as they're answered.
    ack: Option<u64>,
    /// The polling worker's, as on `/mod/out` (absent: an older plugin).
    epoch: Option<String>,
}

fn err(status: StatusCode, message: &str) -> ApiError {
    ApiError {
        status,
        message: message.to_string(),
    }
}

fn token(headers: &HeaderMap) -> ApiResult<&str> {
    headers
        .get(TOKEN_HEADER)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| err(StatusCode::UNAUTHORIZED, "missing terminal token"))
}

const TOOLS_KEY_HEADER: &str = "x-workbench-tools-key";

fn tools_key(headers: &HeaderMap) -> &str {
    headers
        .get(TOOLS_KEY_HEADER)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
}

/// The worker tools of the pane this terminal's token was issued to, for the
/// holder of its key.
fn coordinator(state: &AppState, headers: &HeaderMap) -> ApiResult<crate::workers::Tools> {
    let (pane, sandboxed) = state
        .agents
        .grant_pane(token(headers)?, tools_key(headers))
        .ok_or_else(|| err(StatusCode::FORBIDDEN, "no worker tools for this terminal"))?;
    Ok(crate::workers::Tools {
        workspace: state.workspace.clone(),
        agents: state.agents.clone(),
        projects: state.projects.clone(),
        coordinator: pane,
        sandboxed,
    })
}

/// `POST /mod/tools`: the worker tools, for the plugin to register, claimed
/// with the key its `claude` was launched with; answered once per terminal
/// (`AgentManager::claim_tools`).
pub async fn tools(State(state): State<AppState>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    if !state
        .agents
        .claim_tools(token(&headers)?, tools_key(&headers))
    {
        return Err(err(
            StatusCode::FORBIDDEN,
            "no worker tools for this terminal",
        ));
    }
    Ok(Json(json!({ "tools": crate::workers::specs() })))
}

/// `DELETE /mod/tools`: the plugin couldn't keep the key from the processes
/// its `claude` starts, so nobody may use it.
pub async fn drop_tools(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> ApiResult<StatusCode> {
    state
        .agents
        .drop_tools(token(&headers)?, tools_key(&headers));
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct ToolCall {
    name: String,
    #[serde(default)]
    arguments: Value,
}

/// `POST /mod/tools/call`: one tool's answer, `{text}`, or `{text, isError}`
/// for a refusal the model should read.
pub async fn tool_call(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<ToolCall>,
) -> ApiResult<Json<Value>> {
    let tools = coordinator(&state, &headers)?;
    Ok(Json(match tools.call(&body.name, body.arguments).await {
        Ok(text) => json!({ "text": text }),
        Err(e) => json!({ "text": format!("{e:#}"), "isError": true }),
    }))
}

fn session(
    state: &AppState,
    headers: &HeaderMap,
    id: &str,
    epoch: Option<&str>,
) -> ApiResult<std::sync::Arc<AgentSession>> {
    state
        .agents
        .mod_session(token(headers)?, id, epoch)
        .ok_or_else(|| {
            // The plugin says hello again.
            tracing::info!("chat link: no session {} for this terminal", short_id(id));
            err(StatusCode::NOT_FOUND, "no such terminal session")
        })
}

/// Lines from a plugin worker another has replaced: it says hello again.
fn other_worker(_: OtherWorker) -> ApiError {
    err(
        StatusCode::CONFLICT,
        "another plugin worker holds this session",
    )
}

pub async fn hello(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<HelloBody>,
) -> ApiResult<Json<Value>> {
    let token = token(&headers)?.to_string();
    // Still attached (the plugin's worker restarted, or an earlier hello's
    // reply was lost): nothing is loaded again.
    let loaded = state
        .agents
        .mod_session(&token, &body.session_id, None)
        .is_none();
    let agents = state.agents.clone();
    let session_id = body.session_id.clone();
    // `hello_from` waits for a batch `/mod/out` is folding, which may read the
    // JSONL or wait for a process: never on an async worker.
    let hello = crate::routes::blocking(move || {
        let session = agents.attach_mod(&token, &session_id)?;
        let link = session.mod_link();
        let restarted = link.map_or(Ok(false), |l| {
            l.hello_from(body.epoch.as_deref(), body.process.as_deref())
        });
        if restarted == Ok(true) {
            session.restarted();
        }
        // Where its `/mod/in` lines stand: 0 for a new link.
        let in_seq = link.map_or(0, |l| l.acked());
        Ok(restarted.map(|restarted| (session, in_seq, restarted)))
    })
    .await?;
    let (session, in_seq, restarted) = hello.map_err(other_worker)?;
    tracing::info!(
        "chat {}: plugin hello (loaded: {loaded}, new claude process: {restarted})",
        short_id(&body.session_id)
    );
    let loaded = loaded || restarted;
    // The plugin can only guess the model list; the CLI's own replaces it
    // when the (cached) probe answers.
    // A stale list is pinned at once; a newer one fetched behind it goes to
    // every session of that account and cwd.
    tokio::spawn(async move {
        let (account, cwd) = (session.claude_account_id(), session.cwd());
        let agents = state.agents.clone();
        // Pinning takes each session's driver lock: off the async workers.
        let repin = {
            let (account, cwd) = (account.clone(), cwd.clone());
            Box::new(move |models: Vec<_>| {
                tokio::task::spawn_blocking(move || agents.pin_models_for(&account, &cwd, &models));
            })
        };
        match state.models.get(account, cwd, repin).await {
            Ok(models) => {
                let _ = tokio::task::spawn_blocking(move || session.pin_models(models)).await;
            }
            Err(e) => tracing::warn!("could not list Claude models: {e:#}"),
        }
    });
    Ok(Json(json!({ "inSeq": in_seq, "loaded": loaded })))
}

pub async fn out(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<OutBody>,
) -> ApiResult<StatusCode> {
    let session = session(&state, &headers, &body.session_id, body.epoch.as_deref())?;
    note_usage(&state, &session, &body.lines);
    let agents = state.agents.clone();
    crate::routes::blocking(move || {
        let seqs = body.seqs.as_deref();
        Ok(agents.feed_mod(&session, &body.lines, body.epoch.as_deref(), body.seq, seqs))
    })
    .await?
    .map_err(other_worker)?;
    Ok(StatusCode::NO_CONTENT)
}

/// The plan usage windows a `rate_limit_event` carries, as the account's
/// latest reading (`GET /agent/usage` answers from it).
fn note_usage(state: &AppState, session: &AgentSession, lines: &[Value]) {
    for line in lines.iter().filter(|l| l["type"] == "rate_limit_event") {
        let windows = line
            .get("windows")
            .and_then(|w| Vec::<RateWindow>::deserialize(w).ok());
        if let Some(windows) = windows {
            state.usage.note(session.claude_account_id(), &windows);
        }
    }
}

pub async fn poll(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<PollQuery>,
) -> ApiResult<Json<Vec<Value>>> {
    let session = session(&state, &headers, &q.session_id, q.epoch.as_deref())?;
    let link = session
        .mod_link()
        .cloned()
        .ok_or_else(|| err(StatusCode::NOT_FOUND, "no such terminal session"))?;
    Ok(Json(link.take(POLL_WAIT, q.ack).await))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AskBody {
    session_id: String,
    request_id: String,
    /// The `can_use_tool` request, on the first call; later calls keep waiting.
    line: Option<Value>,
    /// Lines queued before it (the tool's card), fed first: waiting on the
    /// plugin's queue would spend the asking hook's budget.
    #[serde(default)]
    lines: Vec<Value>,
    /// The first of `lines`' numbers, as for `/mod/out`.
    seq: Option<u64>,
    seqs: Option<Vec<u64>>,
    epoch: Option<String>,
    /// A chat's to answer even before one has it open: its turn came from chat.
    #[serde(default)]
    hold: bool,
    /// Only the terminal's dialog can answer it (a plan): shown as waiting
    /// there, with no card in chat.
    #[serde(default)]
    terminal: bool,
}

/// How long one `/mod/ask` call waits before answering `pending`.
const ASK_WAIT: Duration = Duration::from_secs(20);

/// An approval the terminal's `claude` asks in chat. Answers `{answer}` once a
/// client answers, `{fallback: true}` when no chat has shown it (the TUI asks
/// instead; the card is withdrawn, but the session list still shows it as
/// waiting, `inTerminal`), or `{pending: true}` to be called again. Once a chat
/// has shown it, or its turn came from chat (`hold`), it waits for a chat's
/// answer even while none is open.
/// A held request is how the plugin waits without spending its hook budget.
pub async fn ask(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<AskBody>,
) -> ApiResult<Json<Value>> {
    let session = session(&state, &headers, &body.session_id, body.epoch.as_deref())?;
    let link = session
        .mod_link()
        .cloned()
        .ok_or_else(|| err(StatusCode::NOT_FOUND, "no such terminal session"))?;
    let epoch = body.epoch.clone();
    let feed = |lines: Vec<Value>, seq: Option<u64>, seqs: Option<Vec<u64>>| {
        let agents = state.agents.clone();
        let session = session.clone();
        let epoch = epoch.clone();
        async move {
            crate::routes::blocking(move || {
                let seqs = seqs.as_deref();
                Ok(agents.feed_mod(&session, &lines, epoch.as_deref(), seq, seqs))
            })
            .await?
            .map_err(other_worker)
        }
    };
    // Numbered lines fold once however often a retry brings them; an older
    // plugin's only come with the request's first call.
    let numbered = body.seq.is_some();
    if numbered {
        note_usage(&state, &session, &body.lines);
        feed(body.lines.clone(), body.seq, body.seqs.clone()).await?;
    }
    if let Some(line) = body.line {
        let tool_use_id = line
            .pointer("/request/tool_use_id")
            .and_then(Value::as_str)
            .map(String::from);
        let new = link.expect_answer(&body.request_id, tool_use_id);
        if new && body.terminal {
            if !numbered {
                note_usage(&state, &session, &body.lines);
                feed(body.lines, None, None).await?;
            }
            let tool = line.pointer("/request/tool_name").and_then(Value::as_str);
            link.fall_back(
                &body.request_id,
                Some(WaitingSummary {
                    id: body.request_id.clone(),
                    tool: tool.unwrap_or("tool").to_string(),
                    preview: "Waiting in the terminal".to_string(),
                    in_terminal: true,
                }),
            );
            refresh_attention(&session).await?;
        } else if new {
            if body.hold {
                link.shown(&body.request_id, true);
            }
            let mut lines = if numbered { Vec::new() } else { body.lines };
            if !numbered {
                note_usage(&state, &session, &lines);
            }
            lines.push(line);
            feed(lines, None, None).await?;
        }
    }
    // The terminal asks it (and a retry after a lost reply hears so again).
    if link.fell_back(&body.request_id) {
        return Ok(Json(json!({ "fallback": true })));
    }
    let deadline = tokio::time::Instant::now() + ASK_WAIT;
    loop {
        if let Some(answer) = link
            .wait_answer(&body.request_id, Duration::from_secs(1))
            .await
        {
            return Ok(Json(json!({ "answer": answer })));
        }
        if !link.shown(&body.request_id, session.has_viewers()) {
            // Both read the session under its driver lock: off the async workers.
            let (asking, request_id) = (session.clone(), body.request_id.clone());
            let waiting =
                crate::routes::blocking(move || Ok(asking.waiting_for(&request_id))).await?;
            if let Some(answer) = link.fall_back(&body.request_id, waiting) {
                return Ok(Json(json!({ "answer": answer })));
            }
            tracing::info!(
                "chat {}: no chat showed an approval; the terminal asks it",
                short_id(&body.session_id)
            );
            feed(
                vec![
                    json!({"type": "control_cancel_request", "request_id": body.request_id,
                    "workbench_in_terminal": true}),
                ],
                None,
                None,
            )
            .await?;
            refresh_attention(&session).await?;
            return Ok(Json(json!({ "fallback": true })));
        }
        if tokio::time::Instant::now() >= deadline {
            return Ok(Json(json!({ "pending": true })));
        }
    }
}

async fn refresh_attention(session: &std::sync::Arc<AgentSession>) -> ApiResult<()> {
    let session = session.clone();
    crate::routes::blocking(move || {
        session.refresh_attention();
        Ok(())
    })
    .await
}

/// The terminal's `claude` is leaving: its last lines, then the chat detaches.
pub async fn bye(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<OutBody>,
) -> ApiResult<StatusCode> {
    let session = session(&state, &headers, &body.session_id, body.epoch.as_deref())?;
    note_usage(&state, &session, &body.lines);
    let agents = state.agents.clone();
    crate::routes::blocking(move || {
        let seqs = body.seqs.as_deref();
        // Its last lines may come from a replaced worker: the chat detaches all the same.
        let _ = agents.feed_mod(&session, &body.lines, body.epoch.as_deref(), body.seq, seqs);
        agents.detach(&session);
        Ok(())
    })
    .await?;
    Ok(StatusCode::NO_CONTENT)
}
