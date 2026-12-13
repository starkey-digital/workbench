//! Worktree checkpoints per user message (`workbench_core::checkpoint`): taken
//! as a chat prompt goes out (or, for one typed in the terminal, as it
//! arrives), read for a turn's diff and a file rewind.

use std::path::Path;
use std::time::{Duration, Instant};

use anyhow::{bail, Result};
use workbench_core::checkpoint::{self, Snapshot};
use workbench_core::claude_transcript::{ChatView, TranscriptItem};

use super::super::lock;
use super::AgentSession;

/// The plugin's stand-in id for a prompt sent mid-turn: the file has
/// another, so a checkpoint under it could never be found again. Such a
/// prompt joins the running turn and gets none.
const QUEUED_ID: &str = "wbmod-";

/// A prompt's echo comes within seconds; an older snapshot is some other
/// prompt's, whose echo never came.
const SNAPSHOT_FOR: Duration = Duration::from_secs(300);

fn stands_in(id: &str) -> bool {
    id.starts_with(QUEUED_ID)
}

impl AgentSession {
    /// Take the worktree as a chat prompt goes out, before the CLI can act on it.
    pub(super) fn snapshot_for_prompt(&self) {
        let snapshot = checkpoint::capture(&self.cwd()).unwrap_or_else(|e| {
            tracing::warn!("could not snapshot the worktree: {e:#}");
            None
        });
        *lock(&self.prompt_snapshot) = snapshot.map(|s| (Instant::now(), s));
    }

    pub(super) fn drop_prompt_snapshot(&self) {
        lock(&self.prompt_snapshot).take();
    }

    /// A user message just arrived (not history being loaded): save its
    /// checkpoint off the driver lock, from the snapshot its prompt took, or
    /// (typed in the terminal) from the worktree now.
    pub(super) fn checkpoint_new(&self, view: &dyn ChatView, changed: &[usize]) {
        let items = view.items();
        let mut seen = lock(&self.checkpointed);
        for &i in changed {
            let Some(TranscriptItem::User { id, .. }) = items.get(i) else {
                continue;
            };
            if !seen.insert(id.clone()) {
                continue;
            }
            let snapshot = lock(&self.prompt_snapshot)
                .take()
                .filter(|(at, _)| at.elapsed() < SNAPSHOT_FOR)
                .map(|(_, snapshot)| snapshot);
            if stands_in(id) || !checkpoint::valid_id(id) {
                continue;
            }
            let (cwd, id) = (self.cwd(), id.clone());
            std::thread::spawn(move || record(&cwd, &id, snapshot));
        }
    }

    /// The user message after `message_id` whose checkpoint ends its turn
    /// (prompts sent mid-turn joined it); `None` for the latest.
    pub fn next_message(&self, message_id: &str) -> Result<Option<String>> {
        let d = lock(&self.driver);
        let mut users = d.view().items().iter().filter_map(|item| match item {
            TranscriptItem::User { id, .. } => Some(id.as_str()),
            _ => None,
        });
        if !users.any(|id| id == message_id) {
            bail!("no message {message_id} in this chat");
        }
        Ok(users.find(|id| !stands_in(id)).map(String::from))
    }
}

fn record(cwd: &Path, id: &str, snapshot: Option<Snapshot>) {
    let saved = match snapshot {
        Some(snapshot) => checkpoint::save(&snapshot, id),
        None => checkpoint::record(cwd, id),
    };
    if let Err(e) = saved {
        tracing::warn!("could not checkpoint the worktree: {e:#}");
    }
}
