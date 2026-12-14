//! The right sidebar's git, GitHub and Scripts operations for a client on
//! another machine (the desktop's `GitStore`, `GitHubStore` and
//! `PackageScripts` over `HttpTransport`). Each runs only in a registered
//! project or a known worktree of one (`cwd::resolve_cwd`).

use axum::extract::{Path, Query};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::error::{ApiError, ApiResult};
use crate::routes::blocking;
use crate::state::AppState;
use workbench_core::types::MergePrOptions;
use workbench_core::{git, github};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/projects/git-log", get(log))
        .route("/projects/git-stashes", get(stashes))
        .route("/projects/git-show", get(show))
        .route("/projects/git/:op", post(git_op))
        .route("/projects/package-info", get(package_info))
        .route("/github/available", get(gh_available))
        .route("/projects/github-status", get(github_status))
        .route("/projects/github/:op", post(github_op))
}

/// A project's folder, or one of its worktrees.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Target {
    project_path: String,
    worktree_path: Option<String>,
}

fn dir(project_path: &str, worktree_path: Option<&str>) -> anyhow::Result<String> {
    workbench_core::cwd::resolve_cwd(project_path, worktree_path)
}

fn value<T: serde::Serialize>(v: T) -> ApiResult<Json<Value>> {
    Ok(Json(serde_json::to_value(v)?))
}

fn known(op: &str, ops: &[&str]) -> ApiResult<()> {
    if ops.contains(&op) {
        return Ok(());
    }
    Err(ApiError {
        status: StatusCode::NOT_FOUND,
        message: format!("no operation {op}"),
    })
}

const GIT_OPS: &[&str] = &[
    "stage",
    "unstage",
    "commit",
    "amend",
    "revert",
    "checkout",
    "create-branch",
    "stash-push",
    "stash-pop",
    "stash-drop",
    "discard",
    "fetch",
    "pull",
    "push",
];

const GITHUB_OPS: &[&str] = &[
    "rerun",
    "checkout-pr",
    "fetch-pr-branch",
    "update-branch",
    "mark-ready",
    "merge",
];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LogQuery {
    project_path: String,
    worktree_path: Option<String>,
    max_count: Option<u32>,
}

async fn log(Query(q): Query<LogQuery>) -> ApiResult<Json<Value>> {
    let entries = blocking(move || {
        let path = dir(&q.project_path, q.worktree_path.as_deref())?;
        git::git_log(&path, q.max_count.unwrap_or(50).min(500))
    })
    .await?;
    value(entries)
}

async fn stashes(Query(q): Query<Target>) -> ApiResult<Json<Value>> {
    let list =
        blocking(move || git::git_stash_list(&dir(&q.project_path, q.worktree_path.as_deref())?))
            .await?;
    value(list)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShowQuery {
    project_path: String,
    worktree_path: Option<String>,
    sha: String,
}

async fn show(Query(q): Query<ShowQuery>) -> ApiResult<Json<Value>> {
    let files = blocking(move || {
        git::git_show_files(&dir(&q.project_path, q.worktree_path.as_deref())?, &q.sha)
    })
    .await?;
    value(files)
}

async fn package_info(Query(q): Query<Target>) -> ApiResult<Json<Value>> {
    let info = blocking(move || {
        let path = dir(&q.project_path, q.worktree_path.as_deref())?;
        workbench_core::package_scripts::read(std::path::Path::new(&path))
    })
    .await?;
    value(info)
}

/// One git change; the fields each `op` reads are the desktop command's arguments.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GitOp {
    #[serde(flatten)]
    target: Target,
    #[serde(default)]
    files: Vec<String>,
    message: Option<String>,
    branch: Option<String>,
    index: Option<u32>,
    file: Option<String>,
    #[serde(default)]
    set_upstream: bool,
    sha: Option<String>,
    name: Option<String>,
    #[serde(default = "yes")]
    checkout: bool,
}

fn yes() -> bool {
    true
}

fn required<'a>(field: &'a Option<String>, name: &str) -> anyhow::Result<&'a str> {
    field
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow::anyhow!("{name} is required"))
}

/// `POST /projects/git/:op`: the commit ops answer a `GitCommitResult`, the rest `true`.
async fn git_op(Path(op): Path<String>, Json(b): Json<GitOp>) -> ApiResult<Json<Value>> {
    known(&op, GIT_OPS)?;
    blocking(move || {
        let path = dir(&b.target.project_path, b.target.worktree_path.as_deref())?;
        let path = path.as_str();
        let done = Ok(json!(true));
        match op.as_str() {
            "stage" => git::git_stage(path, &b.files).and(done),
            "unstage" => git::git_unstage(path, &b.files).and(done),
            "commit" => Ok(json!(git::git_commit(
                path,
                required(&b.message, "message")?
            )?)),
            "amend" => Ok(json!(git::git_commit_amend(
                path,
                required(&b.message, "message")?
            )?)),
            "revert" => Ok(json!(git::git_revert(path, required(&b.sha, "sha")?)?)),
            "checkout" => git::git_checkout(path, required(&b.branch, "branch")?).and(done),
            "create-branch" => {
                git::git_create_branch(path, required(&b.name, "name")?, b.checkout).and(done)
            }
            "stash-push" => git::git_stash_push(path, b.message.as_deref()).and(done),
            "stash-pop" => git::git_stash_pop(path, b.index.unwrap_or(0)).and(done),
            "stash-drop" => git::git_stash_drop(path, b.index.unwrap_or(0)).and(done),
            "discard" => git::git_discard_file(path, required(&b.file, "file")?).and(done),
            "fetch" => git::git_fetch(path).and(done),
            "pull" => git::git_pull(path).and(done),
            "push" => git::git_push(path, b.set_upstream).and(done),
            _ => unreachable!("checked by `known`"),
        }
    })
    .await
    .map(Json)
}

async fn gh_available() -> ApiResult<Json<bool>> {
    Ok(Json(blocking(|| Ok(github::is_gh_available())).await?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectQuery {
    project_path: String,
}

/// The project's PRs, runs and checks. A failed PR listing is an error, so the
/// client keeps what it showed rather than an empty list.
async fn github_status(Query(q): Query<ProjectQuery>) -> ApiResult<Json<Value>> {
    let status = blocking(move || {
        let path = dir(&q.project_path, None)?;
        let (status, listed) = github::project_status(&path);
        if !listed {
            anyhow::bail!("gh couldn't list the pull requests");
        }
        Ok(status)
    })
    .await
    .map_err(|e| match e.status {
        // gh failed, not the server: a refused path stays 403.
        StatusCode::INTERNAL_SERVER_ERROR => ApiError {
            status: StatusCode::BAD_GATEWAY,
            ..e
        },
        _ => e,
    })?;
    value(status)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GitHubOp {
    project_path: String,
    pr_number: Option<u64>,
    run_id: Option<u64>,
    branch: Option<String>,
    options: Option<MergePrOptions>,
}

/// `POST /projects/github/:op`, as the desktop's `github_*` commands.
async fn github_op(Path(op): Path<String>, Json(b): Json<GitHubOp>) -> ApiResult<Json<bool>> {
    known(&op, GITHUB_OPS)?;
    blocking(move || {
        let path = dir(&b.project_path, None)?;
        let pr = || {
            b.pr_number
                .ok_or_else(|| anyhow::anyhow!("prNumber is required"))
        };
        match op.as_str() {
            "rerun" => github::rerun_workflow(
                &path,
                b.run_id
                    .ok_or_else(|| anyhow::anyhow!("runId is required"))?,
            ),
            "checkout-pr" => github::checkout_pr(&path, pr()?),
            "fetch-pr-branch" => {
                github::fetch_pr_branch(&path, pr()?, required(&b.branch, "branch")?)
            }
            "update-branch" => github::update_pr_branch(&path, pr()?),
            "mark-ready" => github::mark_pr_ready(&path, pr()?),
            "merge" => github::merge_pr(
                &path,
                pr()?,
                b.options
                    .as_ref()
                    .ok_or_else(|| anyhow::anyhow!("options is required"))?,
            ),
            _ => unreachable!("checked by `known`"),
        }
    })
    .await?;
    Ok(Json(true))
}
