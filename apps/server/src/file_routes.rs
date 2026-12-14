//! The editor's file routes (`@workbench/files-ui`, desktop and phone): list a
//! folder, read, save and search a project's files. Each runs only in a
//! registered project or a known worktree of one (`cwd::resolve_cwd`), on a
//! path that stays inside it (`workbench_core::files`).

use axum::extract::{DefaultBodyLimit, Query};
use axum::routing::{get, put};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::Value;

use crate::error::ApiResult;
use crate::routes::blocking;
use crate::state::AppState;
use workbench_core::files::{self, SearchOptions};

/// A save's JSON body: the largest readable file, escaped, with room to spare.
const MAX_SAVE_BODY: usize = 4 * files::MAX_READ as usize;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/files/list", get(list))
        .route("/files/read", get(read))
        .route(
            "/files/write",
            put(write).layer(DefaultBodyLimit::max(MAX_SAVE_BODY)),
        )
        .route("/files/search", get(search))
}

fn root(project_path: &str, worktree_path: Option<&str>) -> anyhow::Result<String> {
    workbench_core::cwd::resolve_cwd(project_path, worktree_path)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PathQuery {
    project_path: String,
    worktree_path: Option<String>,
    #[serde(default)]
    path: String,
}

async fn list(Query(q): Query<PathQuery>) -> ApiResult<Json<Value>> {
    let entries = blocking(move || {
        files::list(&root(&q.project_path, q.worktree_path.as_deref())?, &q.path)
    })
    .await?;
    Ok(Json(serde_json::to_value(entries)?))
}

async fn read(Query(q): Query<PathQuery>) -> ApiResult<Json<Value>> {
    let file = blocking(move || {
        files::read(&root(&q.project_path, q.worktree_path.as_deref())?, &q.path)
    })
    .await?;
    Ok(Json(serde_json::to_value(file)?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WriteBody {
    project_path: String,
    worktree_path: Option<String>,
    path: String,
    content: String,
    /// The version the client read; absent for a new file.
    version: Option<String>,
}

/// 409 when the file on disk is not the version the client read.
async fn write(Json(b): Json<WriteBody>) -> ApiResult<Json<Value>> {
    let saved = blocking(move || {
        files::write(
            &root(&b.project_path, b.worktree_path.as_deref())?,
            &b.path,
            &b.content,
            b.version.as_deref(),
        )
    })
    .await?;
    Ok(Json(serde_json::to_value(saved)?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SearchQuery {
    project_path: String,
    worktree_path: Option<String>,
    query: String,
    #[serde(default)]
    regex: bool,
    #[serde(default)]
    case_sensitive: bool,
}

async fn search(Query(q): Query<SearchQuery>) -> ApiResult<Json<Value>> {
    let result = blocking(move || {
        files::search(
            &root(&q.project_path, q.worktree_path.as_deref())?,
            &q.query,
            SearchOptions {
                regex: q.regex,
                case_sensitive: q.case_sensitive,
            },
        )
    })
    .await?;
    Ok(Json(serde_json::to_value(result)?))
}
