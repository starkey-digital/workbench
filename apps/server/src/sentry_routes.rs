//! The Sentry page's routes for a client on another machine (the phone). This
//! host asks Sentry with its saved accounts: their tokens never leave it, and
//! accounts are only added on the desktop.

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde::Deserialize;

use crate::error::{ApiError, ApiResult};
use crate::routes::blocking;
use crate::state::AppState;
use workbench_core::sentry::{api, brief, config, types::*};
use workbench_core::types::ProjectConfig;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/sentry/accounts", get(accounts))
        .route("/sentry/overview", get(overview))
        .route("/sentry/issue", get(issue))
        .route("/sentry/status", put(set_status))
        .route("/sentry/fix-prompt", post(fix_prompt))
        .route("/projects/sentry-link", put(link))
}

/// Sentry refused or didn't answer, not this server.
fn upstream(e: anyhow::Error) -> ApiError {
    ApiError {
        status: StatusCode::BAD_GATEWAY,
        message: format!("{e:#}"),
    }
}

async fn accounts() -> ApiResult<Json<Vec<SentryAccountInfo>>> {
    let accounts = blocking(config::load_accounts).await?;
    Ok(Json(accounts.iter().map(Into::into).collect()))
}

#[derive(Deserialize)]
struct OverviewQuery {
    period: SentryPeriod,
    environment: Option<String>,
}

async fn overview(Query(q): Query<OverviewQuery>) -> ApiResult<Json<SentryOverview>> {
    let accounts = blocking(config::load_accounts).await?;
    Ok(Json(
        api::overview(&accounts, q.period, q.environment.as_deref()).await,
    ))
}

/// An issue, and the account to read it with.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Target {
    account_id: String,
    server: String,
    org: String,
    issue_id: String,
}

impl Target {
    async fn account(&self) -> ApiResult<SentryAccount> {
        let (id, server) = (self.account_id.clone(), self.server.clone());
        blocking(move || config::account_on(&id, &server)).await
    }

    async fn detail(&self) -> ApiResult<SentryIssueDetail> {
        api::issue_detail(&self.account().await?, &self.org, &self.issue_id)
            .await
            .map_err(upstream)
    }
}

async fn issue(Query(target): Query<Target>) -> ApiResult<Json<SentryIssueDetail>> {
    Ok(Json(target.detail().await?))
}

#[derive(Deserialize)]
struct StatusBody {
    #[serde(flatten)]
    target: Target,
    status: SentryStatus,
}

async fn set_status(
    Json(StatusBody { target, status }): Json<StatusBody>,
) -> ApiResult<StatusCode> {
    api::set_status(
        &target.account().await?,
        &target.org,
        &target.issue_id,
        status,
    )
    .await
    .map_err(upstream)?;
    Ok(StatusCode::NO_CONTENT)
}

/// Writes the issue out on this host and answers the prompt for a session on it.
async fn fix_prompt(Json(target): Json<Target>) -> ApiResult<Json<String>> {
    let issue = target.detail().await?;
    Ok(Json(blocking(move || brief::write(&issue)).await?))
}

#[derive(Deserialize)]
struct LinkBody {
    path: String,
    link: SentryProjectRef,
}

async fn link(
    State(state): State<AppState>,
    Json(LinkBody { path, link }): Json<LinkBody>,
) -> ApiResult<Json<ProjectConfig>> {
    let project = blocking(move || workbench_core::projects::link_sentry(&path, link)).await?;
    state.projects.notify();
    Ok(Json(project))
}
