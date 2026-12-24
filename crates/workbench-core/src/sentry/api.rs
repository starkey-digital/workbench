//! Sentry's web API. An organization's issues come from one endpoint each, so
//! an overview is a few requests per organization, several of those at a time.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use anyhow::{anyhow, bail, Context, Result};
use futures_util::future::{join_all, BoxFuture, FutureExt};
use futures_util::{stream, StreamExt};
use reqwest::header::{HeaderMap, LINK};
use reqwest::{RequestBuilder, Response, StatusCode, Url};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};

use super::types::*;

const PAGE: &str = "100";
/// Pages of unresolved issues read per organization (`truncated` past them).
const ISSUE_PAGES: usize = 5;
const LIST_PAGES: usize = 10;
const ORGS_AT_ONCE: usize = 4;

#[derive(Deserialize)]
struct RawOrg {
    slug: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawProject {
    slug: String,
    name: String,
    platform: Option<String>,
    environments: Option<Vec<String>>,
    has_access: Option<bool>,
}

#[derive(Deserialize)]
struct RawProjectName {
    slug: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawIssue {
    id: String,
    short_id: Option<String>,
    title: Option<String>,
    culprit: Option<String>,
    level: Option<String>,
    substatus: Option<String>,
    /// A number in a string.
    count: Option<String>,
    user_count: Option<u64>,
    first_seen: Option<String>,
    last_seen: Option<String>,
    permalink: Option<String>,
    project: RawProjectName,
    /// By the period asked for.
    stats: Option<HashMap<String, Vec<(i64, u64)>>>,
    first_release: Option<RawRelease>,
    last_release: Option<RawRelease>,
}

#[derive(Deserialize)]
struct RawRelease {
    version: String,
}

fn client() -> Result<&'static reqwest::Client> {
    static CLIENT: OnceLock<Option<reqwest::Client>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            crate::http::client_builder(crate::http::REQUEST_TIMEOUT)
                .build()
                .ok()
        })
        .as_ref()
        .context("Failed to create the HTTP client")
}

/// `<server>/api/0/<segments>/`, each segment escaped.
fn endpoint(server: &str, segments: &[&str]) -> Result<Url> {
    let mut url = Url::parse(server)?;
    url.path_segments_mut()
        .map_err(|()| anyhow!("not a web address: {server}"))?
        .clear()
        .extend(["api", "0"])
        .extend(segments)
        .push("");
    Ok(url)
}

async fn send(account: &SentryAccount, request: RequestBuilder) -> Result<Response> {
    let response = request
        .bearer_auth(&account.token)
        .send()
        .await
        .map_err(|e| anyhow!("Couldn't reach {}: {}", account.server, e.without_url()))?;
    match response.status() {
        status if status.is_success() => Ok(response),
        StatusCode::UNAUTHORIZED => {
            bail!("Sentry refused the token: it's wrong, expired or revoked")
        }
        StatusCode::FORBIDDEN => bail!(
            "The token isn't allowed to do this: it needs org:read, event:read and event:write"
        ),
        StatusCode::NOT_FOUND => bail!("Sentry has no such item, or the token can't see it"),
        StatusCode::TOO_MANY_REQUESTS => {
            bail!("Sentry is limiting requests: try again in a minute")
        }
        status => bail!("Sentry answered {status}"),
    }
}

async fn read<T: DeserializeOwned>(response: Response) -> Result<T> {
    response
        .json()
        .await
        .map_err(|e| anyhow!("Unexpected answer from Sentry: {}", e.without_url()))
}

async fn get<T: DeserializeOwned>(account: &SentryAccount, segments: &[&str]) -> Result<T> {
    let request = client()?.get(endpoint(&account.server, segments)?);
    read(send(account, request).await?).await
}

/// Up to `max` pages of a list, and whether there was more.
async fn pages<T: DeserializeOwned>(
    account: &SentryAccount,
    segments: &[&str],
    query: &[(&str, &str)],
    max: usize,
) -> Result<(Vec<T>, bool)> {
    let mut all = vec![];
    let mut cursor: Option<String> = None;
    for _ in 0..max {
        let mut request = client()?
            .get(endpoint(&account.server, segments)?)
            .query(query);
        if let Some(cursor) = &cursor {
            request = request.query(&[("cursor", cursor)]);
        }
        let response = send(account, request).await?;
        cursor = next_cursor(response.headers());
        all.extend(read::<Vec<T>>(response).await?);
        if cursor.is_none() {
            return Ok((all, false));
        }
    }
    Ok((all, true))
}

/// The next page's cursor. Sentry always names a next page; `results` says
/// whether it has anything on it.
fn next_cursor(headers: &HeaderMap) -> Option<String> {
    headers
        .get(LINK)?
        .to_str()
        .ok()?
        .split(", <")
        .find(|link| link.contains(r#"rel="next""#) && link.contains(r#"results="true""#))?
        .split_once(r#"cursor=""#)?
        .1
        .split('"')
        .next()
        .map(String::from)
}

/// The slugs of the organizations the account sees; fails if its token doesn't work.
pub async fn organizations(account: &SentryAccount) -> Result<Vec<String>> {
    let (orgs, _) = pages::<RawOrg>(
        account,
        &["organizations"],
        &[("per_page", PAGE)],
        LIST_PAGES,
    )
    .await?;
    Ok(orgs.into_iter().map(|o| o.slug).collect())
}

/// Every project and unresolved issue the accounts see. One that can't be read
/// is a `failure` beside the others' results.
pub async fn overview(
    accounts: &[SentryAccount],
    period: SentryPeriod,
    environment: Option<&str>,
) -> SentryOverview {
    let mut overview = SentryOverview::default();
    let listed = join_all(accounts.iter().map(organizations)).await;

    let mut orgs = vec![];
    for (account, listed) in accounts.iter().zip(listed) {
        match listed {
            Ok(slugs) => orgs.extend(slugs.into_iter().map(|org| (account, org))),
            Err(e) => overview.failures.push(failure(account, None, &e)),
        }
    }

    // Collected first: a closure held over an await stops the whole future being `Send`.
    let reads: Vec<BoxFuture<_>> = orgs
        .into_iter()
        .map(|(account, org)| {
            async move {
                let result = organization(account, &org, period, environment).await;
                (account, org, result)
            }
            .boxed()
        })
        .collect();
    let read: Vec<_> = stream::iter(reads).buffered(ORGS_AT_ONCE).collect().await;
    // Two accounts can share an organization but not every project in it: both are
    // read, and what both see is shown once.
    let mut seen_projects = HashSet::new();
    let mut seen_issues = HashSet::new();
    for (account, org, result) in read {
        match result {
            Ok((projects, issues, more)) => {
                overview.projects.extend(projects.into_iter().filter(|p| {
                    seen_projects.insert((p.server.clone(), p.org.clone(), p.project.clone()))
                }));
                overview.issues.extend(
                    issues
                        .into_iter()
                        .filter(|i| seen_issues.insert((i.server.clone(), i.id.clone()))),
                );
                if more && !overview.truncated.contains(&org) {
                    overview.truncated.push(org);
                }
            }
            Err(e) => overview.failures.push(failure(account, Some(org), &e)),
        }
    }
    overview
}

fn failure(account: &SentryAccount, org: Option<String>, error: &anyhow::Error) -> SentryFailure {
    SentryFailure {
        account_id: account.id.clone(),
        org,
        message: format!("{error:#}"),
    }
}

async fn organization(
    account: &SentryAccount,
    org: &str,
    period: SentryPeriod,
    environment: Option<&str>,
) -> Result<(Vec<SentryProject>, Vec<SentryIssue>, bool)> {
    let (projects, _) = pages::<RawProject>(
        account,
        &["organizations", org, "projects"],
        &[
            ("per_page", PAGE),
            ("collapse", "latestDeploys"),
            ("collapse", "unusedFeatures"),
        ],
        LIST_PAGES,
    )
    .await?;
    let projects: Vec<SentryProject> = projects
        .into_iter()
        // Listed all the same, but without its issues: it would look like it has none.
        .filter(|p| p.has_access != Some(false))
        .map(|p| SentryProject {
            account_id: account.id.clone(),
            server: account.server.clone(),
            org: org.to_string(),
            project: p.slug,
            name: p.name,
            platform: p.platform.filter(|p| !p.is_empty()),
            environments: p.environments.unwrap_or_default(),
        })
        .collect();

    let mut query = vec![
        ("project", "-1"),
        ("query", "is:unresolved"),
        ("sort", "date"),
        ("limit", PAGE),
        ("statsPeriod", period.as_str()),
        ("groupStatsPeriod", period.as_str()),
    ];
    if let Some(environment) = environment {
        // Sentry answers an environment the organization doesn't have with an error.
        let known = |p: &SentryProject| p.environments.iter().any(|e| e == environment);
        if !projects.iter().any(known) {
            return Ok((projects, vec![], false));
        }
        query.push(("environment", environment));
    }
    let (issues, more) = pages::<RawIssue>(
        account,
        &["organizations", org, "issues"],
        &query,
        ISSUE_PAGES,
    )
    .await?;
    let issues = issues
        .into_iter()
        .map(|raw| issue(account, org, period, raw))
        .collect();
    Ok((projects, issues, more))
}

fn count(raw: &Option<String>) -> u64 {
    raw.as_deref().and_then(|c| c.parse().ok()).unwrap_or(0)
}

fn issue(
    account: &SentryAccount,
    org: &str,
    period: SentryPeriod,
    mut raw: RawIssue,
) -> SentryIssue {
    let trend = raw
        .stats
        .as_mut()
        .and_then(|s| s.remove(period.as_str()))
        .unwrap_or_default();
    SentryIssue {
        account_id: account.id.clone(),
        server: account.server.clone(),
        org: org.to_string(),
        project: raw.project.slug,
        events: count(&raw.count),
        short_id: raw.short_id.unwrap_or_else(|| raw.id.clone()),
        id: raw.id,
        title: raw.title.unwrap_or_default(),
        culprit: raw.culprit.unwrap_or_default(),
        level: raw.level.unwrap_or_else(|| "error".into()),
        substatus: raw.substatus.unwrap_or_else(|| "ongoing".into()),
        users: raw.user_count.unwrap_or(0),
        first_seen: raw.first_seen.unwrap_or_default(),
        last_seen: raw.last_seen.unwrap_or_default(),
        permalink: raw.permalink.unwrap_or_default(),
        trend,
    }
}

pub async fn set_status(
    account: &SentryAccount,
    org: &str,
    issue_id: &str,
    status: SentryStatus,
) -> Result<()> {
    let body = match status {
        SentryStatus::Resolved => json!({ "status": "resolved" }),
        SentryStatus::Unresolved => json!({ "status": "unresolved" }),
        SentryStatus::Ignored => {
            json!({ "status": "ignored", "substatus": "archived_until_escalating" })
        }
    };
    let url = endpoint(&account.server, &["organizations", org, "issues", issue_id])?;
    send(account, client()?.put(url).json(&body)).await?;
    Ok(())
}

pub async fn issue_detail(
    account: &SentryAccount,
    org: &str,
    issue_id: &str,
) -> Result<SentryIssueDetail> {
    let path = ["organizations", org, "issues", issue_id];
    let latest = [&path[..], &["events", "latest"]].concat();
    let (issue, event) = tokio::join!(
        get::<RawIssue>(account, &path),
        get::<Value>(account, &latest)
    );
    let (raw, event) = (issue?, event?);
    Ok(SentryIssueDetail {
        events: count(&raw.count),
        short_id: raw.short_id.unwrap_or(raw.id),
        title: raw.title.unwrap_or_default(),
        culprit: raw.culprit.unwrap_or_default(),
        level: raw.level.unwrap_or_else(|| "error".into()),
        permalink: raw.permalink.unwrap_or_default(),
        users: raw.user_count.unwrap_or(0),
        first_seen: raw.first_seen.unwrap_or_default(),
        last_seen: raw.last_seen.unwrap_or_default(),
        first_release: raw.first_release.map(|r| r.version),
        last_release: raw.last_release.map(|r| r.version),
        message: text(&event["message"]),
        event_at: event["dateCreated"].as_str().map(String::from),
        exceptions: exceptions(&event),
        tags: tags(&event),
    })
}

/// Longest text kept from an event: minified source lines run to megabytes.
const TEXT_MAX: usize = 2000;

fn text(value: &Value) -> String {
    value
        .as_str()
        .unwrap_or_default()
        .chars()
        .take(TEXT_MAX)
        .collect()
}

fn list(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

/// Sentry lists causes and callers first; people read the failure first.
fn exceptions(event: &Value) -> Vec<SentryException> {
    list(&event["entries"])
        .iter()
        .filter(|entry| entry["type"] == "exception")
        .flat_map(|entry| list(&entry["data"]["values"]).iter().rev())
        .map(|exception| SentryException {
            kind: text(&exception["type"]),
            value: text(&exception["value"]),
            frames: list(&exception["stacktrace"]["frames"])
                .iter()
                .rev()
                .map(frame)
                .collect(),
        })
        .collect()
}

fn frame(frame: &Value) -> SentryFrame {
    let first = |keys: [&str; 3]| {
        keys.iter()
            .map(|k| text(&frame[*k]))
            .find(|t| !t.is_empty())
            .unwrap_or_default()
    };
    SentryFrame {
        function: text(&frame["function"]),
        file: first(["filename", "absPath", "module"]),
        line: frame["lineNo"].as_u64(),
        in_app: frame["inApp"].as_bool().unwrap_or(false),
        context: list(&frame["context"])
            .iter()
            .filter_map(|line| Some((line[0].as_u64()?, text(&line[1]))))
            .collect(),
    }
}

fn tags(event: &Value) -> Vec<SentryTag> {
    list(&event["tags"])
        .iter()
        .map(|tag| SentryTag {
            key: text(&tag["key"]),
            value: text(&tag["value"]),
        })
        .filter(|tag| tag.key != "user" && !tag.value.is_empty())
        .collect()
}

#[cfg(test)]
mod tests;
