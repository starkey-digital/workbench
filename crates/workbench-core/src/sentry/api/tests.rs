use std::sync::{Arc, Mutex};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use super::*;

type Requests = Arc<Mutex<Vec<String>>>;

/// A stand-in server: `answer` gets each request's head and body, and returns
/// the status, an extra header line and the JSON.
async fn sentry(
    answer: impl Fn(&str) -> (u16, String, Value) + Send + Sync + 'static,
) -> (SentryAccount, Requests) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let server = format!("http://{}", listener.local_addr().unwrap());
    let requests = Requests::default();
    let log = requests.clone();
    let answer = Arc::new(answer);
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let (log, answer) = (log.clone(), answer.clone());
            tokio::spawn(async move {
                let mut request = vec![0u8; 16 * 1024];
                let read = socket.read(&mut request).await.unwrap_or(0);
                let request = String::from_utf8_lossy(&request[..read]).into_owned();
                let (status, header, body) = answer(&request);
                log.lock().unwrap().push(request);
                let body = body.to_string();
                let _ = socket
                    .write_all(
                        format!(
                            "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\n{header}\
                             content-length: {}\r\nconnection: close\r\n\r\n{body}",
                            body.len()
                        )
                        .as_bytes(),
                    )
                    .await;
            });
        }
    });
    let account = SentryAccount {
        id: "acc".into(),
        name: "Test".into(),
        server,
        token: "s3cret".into(),
    };
    (account, requests)
}

fn ok(body: Value) -> (u16, String, Value) {
    (200, String::new(), body)
}

fn raw_issue(id: &str) -> Value {
    json!({
        "id": id, "shortId": format!("WEB-{id}"), "title": "TypeError", "culprit": null,
        "level": "error", "substatus": "regressed", "count": "150", "userCount": 3,
        "firstSeen": "2026-12-01T00:00:00Z", "lastSeen": "2026-12-24T00:00:00Z",
        "permalink": "https://x/1", "project": { "id": "1", "slug": "web", "name": "Web" },
        "stats": { "24h": [[1, 4], [2, 6]] }
    })
}

fn projects() -> Value {
    json!([
        { "slug": "web", "name": "Web", "platform": "", "environments": ["production"], "hasAccess": true },
        { "slug": "closed", "name": "Closed", "hasAccess": false }
    ])
}

#[tokio::test]
async fn reads_every_org_and_page_and_reports_the_one_that_fails() {
    let (account, requests) = sentry(|request| {
        let path = request.split_whitespace().nth(1).unwrap_or_default();
        if path.starts_with("/api/0/organizations/?") {
            return ok(json!([{ "slug": "acme" }, { "slug": "locked" }]));
        }
        if path.contains("/locked/") {
            return (403, String::new(), json!({ "detail": "no" }));
        }
        if path.contains("/projects/") {
            return ok(projects());
        }
        if path.contains("cursor=0%3A100%3A0") {
            let last = r#"<http://x/>; rel="next"; results="false"; cursor="0:200:0""#;
            return (200, format!("link: {last}\r\n"), json!([raw_issue("2")]));
        }
        let more = r#"<http://x/>; rel="previous"; results="false"; cursor="0:0:1", <http://x/>; rel="next"; results="true"; cursor="0:100:0""#;
        (200, format!("link: {more}\r\n"), json!([raw_issue("1")]))
    })
    .await;

    let overview = overview(&[account], SentryPeriod::Day, None).await;

    let ids: Vec<_> = overview.issues.iter().map(|i| i.id.as_str()).collect();
    assert_eq!(ids, ["1", "2"]);
    let issue = &overview.issues[0];
    assert_eq!((issue.events, issue.users), (150, 3));
    assert_eq!(issue.trend, [(1, 4), (2, 6)]);
    assert_eq!(
        (issue.org.as_str(), issue.project.as_str()),
        ("acme", "web")
    );
    assert_eq!(overview.projects.len(), 1);
    assert!(overview.truncated.is_empty());
    assert_eq!(overview.failures.len(), 1);
    assert_eq!(overview.failures[0].org.as_deref(), Some("locked"));
    assert!(overview.failures[0].message.contains("event:read"));
    let requests = requests.lock().unwrap();
    assert!(requests
        .iter()
        .all(|r| r.to_lowercase().contains("authorization: bearer s3cret")));
}

#[tokio::test]
async fn accounts_sharing_an_org_add_up_without_repeats() {
    let (first, _) = sentry(|request| {
        // The second account also sees a project the first can't.
        let second = request.to_lowercase().contains("bearer second");
        if request.starts_with("GET /api/0/organizations/?") {
            return ok(json!([{ "slug": "acme" }]));
        }
        if request.contains("/projects/") {
            let mut all = projects().as_array().unwrap().clone();
            if second {
                all.push(json!({ "slug": "api", "name": "Api" }));
            }
            return ok(json!(all));
        }
        ok(if second {
            json!([raw_issue("1"), raw_issue("2")])
        } else {
            json!([raw_issue("1")])
        })
    })
    .await;
    let second = SentryAccount {
        id: "second".into(),
        token: "second".into(),
        ..first.clone()
    };

    let overview = overview(&[first, second], SentryPeriod::Day, None).await;

    let projects: Vec<_> = overview
        .projects
        .iter()
        .map(|p| p.project.as_str())
        .collect();
    assert_eq!(projects, ["web", "api"]);
    let issues: Vec<_> = overview
        .issues
        .iter()
        .map(|i| (i.id.as_str(), i.account_id.as_str()))
        .collect();
    assert_eq!(issues, [("1", "acc"), ("2", "second")]);
}

#[tokio::test]
async fn an_environment_an_org_lacks_is_not_asked_for() {
    let (account, requests) = sentry(|request| {
        if request.starts_with("GET /api/0/organizations/?") {
            ok(json!([{ "slug": "acme" }]))
        } else if request.contains("/projects/") {
            ok(projects())
        } else {
            ok(json!([raw_issue("1")]))
        }
    })
    .await;
    let accounts = [account];

    let none = overview(&accounts, SentryPeriod::Day, Some("staging")).await;
    assert!(none.issues.is_empty() && none.failures.is_empty());
    assert!(!requests
        .lock()
        .unwrap()
        .iter()
        .any(|r| r.contains("/issues/")));

    let some = overview(&accounts, SentryPeriod::Day, Some("production")).await;
    assert_eq!(some.issues.len(), 1);
    assert!(requests
        .lock()
        .unwrap()
        .iter()
        .any(|r| r.contains("environment=production")));
}

#[tokio::test]
async fn a_refused_token_says_so_without_showing_it() {
    let (account, _) = sentry(|_| (401, String::new(), json!({}))).await;
    let error = organizations(&account).await.unwrap_err().to_string();
    assert!(error.contains("refused the token"), "{error}");
    assert!(!error.contains("s3cret"), "{error}");
}

#[tokio::test]
async fn ignoring_archives_until_it_escalates() {
    let (account, requests) = sentry(|_| ok(json!({}))).await;
    set_status(&account, "acme", "7", SentryStatus::Ignored)
        .await
        .unwrap();
    let request = requests.lock().unwrap()[0].clone();
    assert!(
        request.starts_with("PUT /api/0/organizations/acme/issues/7/ "),
        "{request}"
    );
}

#[tokio::test]
async fn a_detail_puts_the_failure_first_and_drops_the_user() {
    let (account, _) = sentry(|request| {
        if !request.contains("/events/latest/") {
            return ok(raw_issue("1"));
        }
        ok(json!({
            "message": "", "dateCreated": "2026-12-24T00:00:00Z",
            "tags": [{ "key": "user", "value": "email:a@b.c" }, { "key": "browser", "value": "Safari" }],
            "entries": [
                { "type": "breadcrumbs", "data": {} },
                { "type": "exception", "data": { "values": [
                    { "type": "Cause", "value": "first", "stacktrace": null },
                    { "type": "TypeError", "value": "last", "stacktrace": { "frames": [
                        { "function": "main", "filename": "main.ts", "lineNo": 1, "inApp": true, "context": [] },
                        { "function": null, "filename": null, "absPath": "/x/lib.js", "lineNo": null,
                          "inApp": false, "context": [[4, "code"], [5, null]] }
                    ] } }
                ] } }
            ]
        }))
    })
    .await;

    let detail = issue_detail(&account, "acme", "1").await.unwrap();

    let kinds: Vec<_> = detail.exceptions.iter().map(|e| e.kind.as_str()).collect();
    assert_eq!(kinds, ["TypeError", "Cause"]);
    let frames = &detail.exceptions[0].frames;
    assert_eq!(frames[0].file, "/x/lib.js");
    assert_eq!(frames[0].context, [(4, "code".into()), (5, String::new())]);
    assert_eq!(frames[1].function, "main");
    let tags: Vec<_> = detail.tags.iter().map(|t| t.key.as_str()).collect();
    assert_eq!(tags, ["browser"]);
}

#[test]
fn endpoint_segments_cant_climb_out_of_the_api() {
    let url = endpoint(
        "https://sentry.io",
        &["organizations", "a/../b", "..", "issues"],
    )
    .unwrap();
    assert_eq!(
        url.as_str(),
        "https://sentry.io/api/0/organizations/a%2F..%2Fb/issues/"
    );
}
