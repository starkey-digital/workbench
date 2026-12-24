use std::path::PathBuf;
use std::sync::Mutex;

use anyhow::{bail, Context, Result};
use reqwest::Url;

use super::types::{SentryAccount, SentryAccountEdit};
use crate::paths;

/// One read-modify-write of the accounts at a time.
static WRITING: Mutex<()> = Mutex::new(());

/// Its own folder, so the sandbox can deny the whole of it (`sandbox_runtime`).
fn accounts_dir() -> PathBuf {
    paths::workbench_config_dir().join("sentry")
}

pub fn load_accounts() -> Result<Vec<SentryAccount>> {
    paths::load_json_strict(&accounts_dir().join("accounts.json"), vec![])
}

/// The account to act on one of `server`'s issues with. One since moved to another
/// server is refused: the same ids name other issues there.
pub fn account_on(id: &str, server: &str) -> Result<SentryAccount> {
    let account = account(id)?;
    if account.server != server {
        bail!("This account has moved to another server: refresh the page");
    }
    Ok(account)
}

pub fn account(id: &str) -> Result<SentryAccount> {
    load_accounts()?
        .into_iter()
        .find(|a| a.id == id)
        .context("That Sentry account was removed")
}

fn edit_accounts(change: impl FnOnce(&mut Vec<SentryAccount>)) -> Result<()> {
    let _writing = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let mut accounts = load_accounts()?;
    change(&mut accounts);
    let dir = accounts_dir();
    paths::private_dir(&dir)?;
    paths::save_json(&dir.join("accounts.json"), &accounts)
}

pub fn put_account(account: SentryAccount) -> Result<()> {
    edit_accounts(
        |accounts| match accounts.iter_mut().find(|a| a.id == account.id) {
            Some(saved) => *saved = account,
            None => accounts.push(account),
        },
    )
}

pub fn remove_account(id: &str) -> Result<()> {
    edit_accounts(|accounts| accounts.retain(|a| a.id != id))
}

/// The account `edit` describes, not saved yet.
pub fn draft(edit: SentryAccountEdit) -> Result<SentryAccount> {
    let server = server_origin(&edit.server)?;
    let saved = edit.id.as_deref().map(account).transpose()?;
    let token = match (edit.token.trim(), &saved) {
        // A saved token only ever goes to the server it was entered for.
        ("", Some(saved)) if saved.server == server => saved.token.clone(),
        ("", _) => bail!("Enter an auth token for {server}"),
        (token, _) => token.to_string(),
    };
    let name = match edit.name.trim() {
        "" => server.trim_start_matches("https://").to_string(),
        name => name.to_string(),
    };
    Ok(SentryAccount {
        id: saved.map_or_else(|| uuid::Uuid::new_v4().to_string(), |s| s.id),
        name,
        server,
        token,
    })
}

/// The origin of a pasted Sentry address: any page of it will do. Plain http
/// is refused off this machine, since the token goes with every request.
fn server_origin(address: &str) -> Result<String> {
    let address = address.trim();
    let url = if address.contains("://") {
        Url::parse(address)
    } else {
        Url::parse(&format!("https://{address}"))
    }
    .context("That isn't a web address")?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    match url.scheme() {
        "https" => {}
        "http" if local => {}
        "http" => bail!("Use an https address: over http the token would be sent unencrypted"),
        _ => bail!("That isn't a web address"),
    }
    Ok(url.origin().ascii_serialization())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn edit(id: Option<&str>, server: &str, token: &str) -> SentryAccountEdit {
        SentryAccountEdit {
            id: id.map(String::from),
            name: String::new(),
            server: server.into(),
            token: token.into(),
        }
    }

    #[test]
    fn takes_the_origin_of_any_page_and_refuses_plain_http() {
        let origin = |a: &str| server_origin(a).unwrap();
        assert_eq!(origin("sentry.io"), "https://sentry.io");
        assert_eq!(
            origin(" https://sentry.example.com/organizations/acme/issues/?project=1 "),
            "https://sentry.example.com"
        );
        assert_eq!(origin("http://localhost:9000/"), "http://localhost:9000");
        for bad in ["http://sentry.example.com", "ftp://sentry.io", ""] {
            assert!(server_origin(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn accounts_are_saved_privately_changed_and_removed() {
        let _dir = paths::test_config_dir();
        let added = draft(edit(None, "sentry.io", " tok ")).unwrap();
        assert_eq!(added.name, "sentry.io");
        assert_eq!(added.token, "tok");
        put_account(added.clone()).unwrap();

        let changed = draft(SentryAccountEdit {
            name: "Work".into(),
            ..edit(Some(&added.id), "sentry.io", "")
        })
        .unwrap();
        assert_eq!(changed.token, "tok", "a blank token keeps the saved one");
        put_account(changed).unwrap();
        assert_eq!(account(&added.id).unwrap().name, "Work");

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(accounts_dir())
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o700);
        }

        remove_account(&added.id).unwrap();
        assert!(account(&added.id).is_err());
    }

    #[test]
    fn a_saved_token_is_never_sent_to_another_server() {
        let _dir = paths::test_config_dir();
        let added = draft(edit(None, "sentry.io", "tok")).unwrap();
        put_account(added.clone()).unwrap();
        assert!(draft(edit(Some(&added.id), "evil.example", "")).is_err());
        assert!(account_on(&added.id, "https://sentry.io").is_ok());
        assert!(account_on(&added.id, "https://evil.example").is_err());
    }
}
