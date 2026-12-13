//! Worktree checkpoints per user message (`workbench_core::checkpoint`): taken
//! as each message arrives live, read for a turn's diff and a file rewind.

use std::path::Path;

use anyhow::{bail, Result};
use workbench_core::checkpoint;
use workbench_core::claude_transcript::{ChatView, TranscriptItem};

use super::super::lock;
use super::AgentSession;

impl AgentSession {
    /// A user message just arrived (not history being loaded): save the
    /// worktree as it is, off the driver lock. The CLI echoes a prompt before
    /// its first model call, so no tool has run yet.
    pub(super) fn checkpoint_new(&self, view: &dyn ChatView, changed: &[usize]) {
        let items = view.items();
        let mut seen = lock(&self.checkpointed);
        let new: Vec<String> = changed
            .iter()
            .filter_map(|&i| match items.get(i) {
                Some(TranscriptItem::User { id, .. }) if seen.insert(id.clone()) => {
                    Some(id.clone())
                }
                _ => None,
            })
            .collect();
        if new.is_empty() {
            return;
        }
        let cwd = self.cwd();
        std::thread::spawn(move || record(&cwd, &new));
    }

    /// The user message after `message_id`, whose checkpoint ends its turn;
    /// `None` for the latest.
    pub fn next_message(&self, message_id: &str) -> Result<Option<String>> {
        let d = lock(&self.driver);
        let mut users = d.view().items().iter().filter_map(|item| match item {
            TranscriptItem::User { id, .. } => Some(id.as_str()),
            _ => None,
        });
        if !users.any(|id| id == message_id) {
            bail!("no message {message_id} in this chat");
        }
        Ok(users.next().map(String::from))
    }
}

fn record(cwd: &Path, ids: &[String]) {
    for id in ids {
        if let Err(e) = checkpoint::record(cwd, id) {
            tracing::warn!("could not checkpoint the worktree: {e:#}");
        }
    }
}
