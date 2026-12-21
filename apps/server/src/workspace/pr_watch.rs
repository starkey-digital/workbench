//! Tells each watching pane's session about its pull request
//! (`workbench_core::pr_watch`: failed checks, conflicts, review feedback, a
//! merge). Only while the session is idle, so news it is already dealing with
//! is never queued behind its turn. It needs no client: it runs on the host.

use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use workbench_core::pr_watch;
use workbench_core::workspace::Command;

use super::{Located, WorkspaceService};
use crate::agent::AgentSession;

const POLL: Duration = Duration::from_secs(60);

pub(super) fn start(service: WorkspaceService) {
    let Ok(runtime) = tokio::runtime::Handle::try_current() else {
        return;
    };
    runtime.spawn(async move {
        let mut failing = HashSet::new();
        loop {
            // Turning a watch on looks at once.
            tokio::select! {
                _ = tokio::time::sleep(POLL) => {}
                _ = service.0.watch_pr.notified() => {}
            }
            let s = service.clone();
            let polled = tokio::task::spawn_blocking(move || {
                s.poll_prs(&mut failing);
                failing
            });
            failing = polled.await.unwrap_or_default();
        }
    });
}

impl WorkspaceService {
    /// `failing`: the panes whose last look failed, so an outage logs once.
    fn poll_prs(&self, failing: &mut HashSet<String>) {
        let watching = self.panes(|p| p.pr_watch.is_some());
        failing.retain(|id| watching.iter().any(|w| w.pane.id == *id));
        for w in watching {
            let Some(session) = self.idle_session(&w.pane.id) else {
                continue;
            };
            let id = w.pane.id.clone();
            match self.look(w, &session) {
                Ok(()) => {
                    failing.remove(&id);
                }
                Err(e) => {
                    if failing.insert(id) {
                        tracing::warn!("a watched PR couldn't be read: {e:#}");
                    }
                }
            }
        }
    }

    fn look(&self, w: Located, session: &AgentSession) -> anyhow::Result<()> {
        let Some(watch) = w.pane.pr_watch else {
            return Ok(());
        };
        let cwd = w.worktree_path.as_deref().unwrap_or(&w.project_path);
        let Some(next) = pr_watch::look(cwd, &watch)? else {
            return Ok(());
        };
        if let Some(prompt) = &next.prompt {
            // Turned off (and on again), or a turn started, while GitHub was asked.
            let watching = !self
                .panes(|p| p.id == w.pane.id && p.pr_watch.as_ref() == Some(&watch))
                .is_empty();
            if !watching || !session.prompt_if(prompt, |s| self.idle(s))? {
                return Ok(());
            }
        }
        self.fold_in(Command::PrWatched {
            pane_id: w.pane.id,
            was: watch,
            watch: next.watch,
        })
    }

    /// The pane's live session, if it could take a prompt now.
    fn idle_session(&self, pane_id: &str) -> Option<Arc<AgentSession>> {
        let agents = &self.ctx()?.agents;
        let summary = agents
            .summaries()
            .into_iter()
            .find(|s| s.pane_id.as_deref() == Some(pane_id) && !s.exited)?;
        if summary.waiting.is_some() {
            return None;
        }
        agents.get(&summary.session_id).filter(|s| self.idle(s))
    }

    /// No turn runs, nor is one about to: a launch prompt's comes first.
    fn idle(&self, s: &AgentSession) -> bool {
        let prompted = self
            .ctx()
            .and_then(|ctx| ctx.agents.launch_of(s))
            .map_or_else(|| s.launch_prompted(), |(_, prompted)| prompted);
        !s.in_turn() && (!prompted || s.sent_prompt() || s.answered())
    }
}
