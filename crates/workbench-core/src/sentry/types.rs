use serde::{Deserialize, Serialize};

/// A saved login. Never sent to a client, and no `Debug`: it holds the token.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentryAccount {
    pub id: String,
    pub name: String,
    /// The server's origin, e.g. `https://sentry.io`.
    pub server: String,
    pub token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentryAccountInfo {
    pub id: String,
    pub name: String,
    pub server: String,
}

impl From<&SentryAccount> for SentryAccountInfo {
    fn from(account: &SentryAccount) -> Self {
        Self {
            id: account.id.clone(),
            name: account.name.clone(),
            server: account.server.clone(),
        }
    }
}

/// An account to add (no `id`) or change. A blank `token` keeps the saved one.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentryAccountEdit {
    pub id: Option<String>,
    #[serde(default)]
    pub name: String,
    pub server: String,
    #[serde(default)]
    pub token: String,
}

/// A Sentry project a Workbench project is linked to. It names the server, not
/// the account, so a replaced token keeps the link.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentryProjectRef {
    pub server: String,
    pub org: String,
    pub project: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SentryPeriod {
    #[serde(rename = "24h")]
    Day,
    #[serde(rename = "14d")]
    Fortnight,
}

impl SentryPeriod {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Day => "24h",
            Self::Fortnight => "14d",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentryProject {
    /// An account that can read it.
    pub account_id: String,
    pub server: String,
    pub org: String,
    pub project: String,
    pub name: String,
    pub platform: Option<String>,
    pub environments: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentryIssue {
    /// The account that can read and change it.
    pub account_id: String,
    pub server: String,
    pub org: String,
    pub project: String,
    pub id: String,
    pub short_id: String,
    pub title: String,
    pub culprit: String,
    pub level: String,
    /// `new`, `regressed`, `escalating`, `ongoing`; whatever else Sentry adds.
    pub substatus: String,
    pub events: u64,
    pub users: u64,
    pub first_seen: String,
    pub last_seen: String,
    pub permalink: String,
    /// Events per bucket over the period, oldest first: `[unix seconds, count]`.
    pub trend: Vec<(i64, u64)>,
}

/// An account or one of its organizations that couldn't be read.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentryFailure {
    pub account_id: String,
    pub org: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentryOverview {
    pub projects: Vec<SentryProject>,
    pub issues: Vec<SentryIssue>,
    /// Organizations with more unresolved issues than were read.
    pub truncated: Vec<String>,
    pub failures: Vec<SentryFailure>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SentryStatus {
    Resolved,
    /// Archived until it escalates.
    Ignored,
    Unresolved,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentryFrame {
    pub function: String,
    pub file: String,
    pub line: Option<u64>,
    pub in_app: bool,
    /// Source around `line`: `[line number, text]`.
    pub context: Vec<(u64, String)>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentryException {
    pub kind: String,
    pub value: String,
    /// The failing call first.
    pub frames: Vec<SentryFrame>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentryTag {
    pub key: String,
    pub value: String,
}

/// An issue with its latest event.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentryIssueDetail {
    pub short_id: String,
    pub title: String,
    pub culprit: String,
    pub level: String,
    pub permalink: String,
    /// Over the issue's whole life, not the period being shown.
    pub events: u64,
    pub users: u64,
    pub first_seen: String,
    pub last_seen: String,
    pub first_release: Option<String>,
    pub last_release: Option<String>,
    pub message: String,
    pub event_at: Option<String>,
    /// The error thrown last first, then what caused it.
    pub exceptions: Vec<SentryException>,
    /// Without the ones naming the person who hit it.
    pub tags: Vec<SentryTag>,
}
