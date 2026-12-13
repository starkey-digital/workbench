//! Worktree checkpoints per user message (`workbench_core::checkpoint`): the
//! worktree as a chat prompt went out, saved under the message's id once its
//! echo arrives; read for a turn's diff and a file rewind. A prompt typed in
//! the terminal gets none: nothing runs before Claude has it, so any
//! snapshot could already hold its turn's edits.

use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use anyhow::{bail, Result};
use workbench_core::checkpoint::{self, Snapshot};
use workbench_core::claude_transcript::{ChatView, TranscriptItem};

use super::super::lock;
use super::AgentSession;

/// The plugin's stand-in id for a prompt sent mid-turn: the file has
/// another, so a checkpoint under it could never be found again. Such a
/// prompt gets none.
const QUEUED_ID: &str = "wbmod-";
/// A prompt's echo comes within seconds; an older snapshot's never came.
const SNAPSHOT_FOR: Duration = Duration::from_secs(300);
/// Snapshots waiting for their echo; more means echoes stopped coming.
const WAITING: usize = 8;

fn stands_in(id: &str) -> bool {
    id.starts_with(QUEUED_ID)
}

/// The worktree as one prompt went out, for the echo with the same text.
pub(super) struct PromptSnapshot {
    seq: u64,
    at: Instant,
    text: String,
    snapshot: Snapshot,
}

/// Holds off prompts while a file rewind runs; dropped when it ends.
pub struct Rewinding<'a>(&'a AgentSession);

impl Drop for Rewinding<'_> {
    fn drop(&mut self) {
        self.0.rewinding.store(false, Ordering::SeqCst);
    }
}

impl AgentSession {
    /// Take the worktree as a chat prompt goes out, before the CLI has it.
    /// Its sequence number, to drop it if the prompt isn't sent.
    pub(super) fn snapshot_for_prompt(&self, text: &str) -> Option<u64> {
        let snapshot = checkpoint::capture(&self.cwd()).unwrap_or_else(|e| {
            tracing::warn!("could not snapshot the worktree: {e:#}");
            None
        })?;
        static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let mut waiting = lock(&self.prompt_snapshots);
        waiting.retain(|p| p.at.elapsed() < SNAPSHOT_FOR);
        if waiting.len() >= WAITING {
            waiting.remove(0);
        }
        waiting.push(PromptSnapshot {
            seq,
            at: Instant::now(),
            text: text.trim().to_string(),
            snapshot,
        });
        Some(seq)
    }

    pub(super) fn drop_prompt_snapshot(&self, seq: Option<u64>) {
        if let Some(seq) = seq {
            lock(&self.prompt_snapshots).retain(|p| p.seq != seq);
        }
    }

    /// A user message just arrived (not history being loaded): its prompt's
    /// snapshot, matched by text, is saved under its id off the driver lock.
    pub(super) fn checkpoint_new(&self, view: &dyn ChatView, changed: &[usize]) {
        let items = view.items();
        let mut seen = lock(&self.checkpointed);
        for &i in changed {
            let Some(TranscriptItem::User { id, text, .. }) = items.get(i) else {
                continue;
            };
            if !seen.insert(id.clone()) {
                continue;
            }
            let snapshot = {
                let mut waiting = lock(&self.prompt_snapshots);
                let text = text.trim();
                waiting
                    .iter()
                    .position(|p| p.text == text && p.at.elapsed() < SNAPSHOT_FOR)
                    .map(|at| waiting.remove(at).snapshot)
            };
            let Some(snapshot) = snapshot else {
                continue;
            };
            if stands_in(id) || !checkpoint::valid_id(id) {
                continue;
            }
            let id = id.clone();
            std::thread::spawn(move || {
                if let Err(e) = checkpoint::save(&snapshot, &id) {
                    tracing::warn!("could not checkpoint the worktree: {e:#}");
                }
            });
        }
    }

    /// Hold off prompts for a file rewind; refused while another runs.
    pub fn begin_rewind(&self) -> Result<Rewinding<'_>> {
        if self.rewinding.swap(true, Ordering::SeqCst) {
            bail!("A rewind is already running.");
        }
        Ok(Rewinding(self))
    }

    /// The user messages after `message_id`: the first with a checkpoint
    /// ends its turn (prompts sent mid-turn, or typed in the terminal, have none).
    pub fn later_messages(&self, message_id: &str) -> Result<Vec<String>> {
        let d = lock(&self.driver);
        let mut users = d.view().items().iter().filter_map(|item| match item {
            TranscriptItem::User { id, .. } => Some(id.as_str()),
            _ => None,
        });
        if !users.any(|id| id == message_id) {
            bail!("no message {message_id} in this chat");
        }
        Ok(users
            .filter(|id| !stands_in(id))
            .map(String::from)
            .collect())
    }
}
