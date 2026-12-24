use workbench_core::sentry::{api, brief, config, types::*};

async fn account(id: String, server: String) -> Result<SentryAccount, String> {
    crate::blocking(move || config::account_on(&id, &server).map_err(|e| format!("{e:#}"))).await
}

/// The saved accounts, without their tokens.
#[tauri::command]
pub async fn sentry_accounts() -> Result<Vec<SentryAccountInfo>, String> {
    crate::blocking(|| {
        config::load_accounts()
            .map(|accounts| accounts.iter().map(Into::into).collect())
            .map_err(|e| format!("{e:#}"))
    })
    .await
}

/// Add or change an account, once its token is seen to work.
#[tauri::command]
pub async fn sentry_put_account(edit: SentryAccountEdit) -> Result<SentryAccountInfo, String> {
    let account = crate::blocking(move || config::draft(edit))
        .await
        .map_err(|e| format!("{e:#}"))?;
    if api::organizations(&account)
        .await
        .map_err(|e| format!("{e:#}"))?
        .is_empty()
    {
        return Err("The token works but sees no organizations".into());
    }
    let info = SentryAccountInfo::from(&account);
    crate::blocking(move || config::put_account(account))
        .await
        .map_err(|e| format!("{e:#}"))?;
    Ok(info)
}

#[tauri::command]
pub async fn sentry_remove_account(id: String) -> Result<(), String> {
    crate::blocking(move || config::remove_account(&id).map_err(|e| format!("{e:#}"))).await
}

#[tauri::command]
pub async fn sentry_overview(
    period: SentryPeriod,
    environment: Option<String>,
) -> Result<SentryOverview, String> {
    let accounts = crate::blocking(config::load_accounts)
        .await
        .map_err(|e| format!("{e:#}"))?;
    Ok(api::overview(&accounts, period, environment.as_deref()).await)
}

#[tauri::command]
pub async fn sentry_issue(
    account_id: String,
    server: String,
    org: String,
    issue_id: String,
) -> Result<SentryIssueDetail, String> {
    api::issue_detail(&account(account_id, server).await?, &org, &issue_id)
        .await
        .map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub async fn sentry_set_status(
    account_id: String,
    server: String,
    org: String,
    issue_id: String,
    status: SentryStatus,
) -> Result<(), String> {
    api::set_status(&account(account_id, server).await?, &org, &issue_id, status)
        .await
        .map_err(|e| format!("{e:#}"))
}

/// Writes the issue out for a new Claude session and returns the prompt for it.
#[tauri::command]
pub async fn sentry_fix_prompt(
    account_id: String,
    server: String,
    org: String,
    issue_id: String,
) -> Result<String, String> {
    let issue = sentry_issue(account_id, server, org, issue_id).await?;
    crate::blocking(move || brief::write(&issue).map_err(|e| format!("{e:#}"))).await
}
