//! Prompt cache timing: when the cache the latest API call used expires, and
//! the keep-alive turn that refreshes it without showing in the chat.

use std::path::Path;

use serde_json::Value;

use super::parse::find_in_tail;
use super::{str_at, Transcript, TranscriptItem};

/// What a keep-alive turn sends. Any call that reads the cached prefix starts
/// its lifetime over; the chat shows the turn as one notice.
pub const KEEPALIVE_PROMPT: &str = "Workbench cache keep-alive. Reply with only \"ok\".";

/// Assumed until a call writes the cache and so names its lifetime.
const DEFAULT_TTL_SECS: u64 = 300;

impl Transcript {
    pub(super) fn note_cache(&mut self, obj: &Value, usage: &Value) {
        if self.cache_reported {
            return;
        }
        let n = |k| usage.get(k).and_then(Value::as_u64).unwrap_or(0);
        if n("cache_read_input_tokens") + n("cache_creation_input_tokens") == 0 {
            return;
        }
        let ttl = written_ttl_secs(usage)
            .or(self.meta.cache_ttl_secs)
            .unwrap_or(DEFAULT_TTL_SECS);
        self.meta.cache_ttl_secs = Some(ttl);
        self.meta.cache_expires_at = Some(line_time_ms(obj) + ttl * 1000);
    }

    /// The plugin's report of the CLI's own cache state (Claude Code 2.1.339+):
    /// its lifetime, and when it expires (`null` once it's cold).
    pub(super) fn apply_prompt_cache(&mut self, obj: &Value) {
        self.cache_reported = true;
        if let Some(ttl) = obj.get("ttl").and_then(Value::as_u64) {
            self.meta.cache_ttl_secs = Some(ttl);
        }
        self.meta.cache_expires_at = obj.get("expiresAt").and_then(Value::as_u64);
    }

    /// The CLI reports its cache itself, so nothing needs reading from the file.
    pub fn cache_reported(&self) -> bool {
        self.cache_reported
    }

    /// Set the cache's lifetime learned elsewhere (a terminal's plugin reports
    /// usage without the split, so its session reads the transcript file),
    /// moving the expiry to match. False when nothing changed.
    pub fn learn_cache_ttl(&mut self, ttl: u64) -> bool {
        if self.meta.cache_ttl_secs == Some(ttl) {
            return false;
        }
        let old = self
            .meta
            .cache_ttl_secs
            .replace(ttl)
            .unwrap_or(DEFAULT_TTL_SECS);
        if let Some(at) = &mut self.meta.cache_expires_at {
            *at = (*at + ttl * 1000).saturating_sub(old * 1000);
        }
        true
    }

    /// A keep-alive prompt's echo: true if `text` is one, after recording it.
    pub(super) fn start_keepalive(
        &mut self,
        id: String,
        text: &str,
        changed: &mut Vec<usize>,
    ) -> bool {
        if text != KEEPALIVE_PROMPT {
            return false;
        }
        self.keepalive = true;
        self.meta.busy = true;
        let text = "Cache kept warm".to_string();
        self.upsert(
            TranscriptItem::Notice {
                id,
                text,
                in_terminal: false,
            },
            changed,
        );
        true
    }
}

/// The lifetime a call wrote its cache with; `None` when it only read, or
/// its usage has no `cache_creation` split (a terminal's plugin) to say.
fn written_ttl_secs(usage: &Value) -> Option<u64> {
    let split = usage.get("cache_creation")?;
    let n = |k| split.get(k).and_then(Value::as_u64).unwrap_or(0);
    if n("ephemeral_1h_input_tokens") > 0 {
        Some(3600)
    } else if n("ephemeral_5m_input_tokens") > 0 {
        Some(300)
    } else {
        None
    }
}

/// The lifetime the newest call near the end of a session JSONL wrote its
/// cache with, or (CLI 2.1.300+) asked for, before its reply is written.
pub fn written_cache_ttl(path: &Path) -> Option<u64> {
    find_in_tail(path, |obj| match str_at(&obj, "type") {
        Some("assistant") => written_ttl_secs(obj.pointer("/message/usage")?),
        Some("api-request") => requested_ttl_secs(&obj),
        _ => None,
    })
}

/// The lifetime a main-thread request asked for at its conversation's cache
/// breakpoint: Claude Code 2.1.300+ writes an `api-request` row before each
/// call, so this is known before the reply's usage.
fn requested_ttl_secs(obj: &Value) -> Option<u64> {
    // An output style suffixes the source: `repl_main_thread:outputStyle:…`.
    let main = |s: &str| s == "repl_main_thread" || s.starts_with("repl_main_thread:");
    if str_at(obj, "querySource").is_some_and(|s| !main(s)) {
        return None;
    }
    // The system prompt's marks (`scope: global`) say nothing of the conversation's.
    let mark = obj
        .get("cacheControl")?
        .as_array()?
        .iter()
        .rev()
        .find(|m| m.pointer("/path/0").and_then(Value::as_str) == Some("messages"))?;
    match mark.pointer("/value/ttl").and_then(Value::as_str) {
        Some("1h") => Some(3600),
        Some("5m") | None => Some(300),
        Some(_) => None,
    }
}

/// When a line was written: its `timestamp` (JSONL history), else now (a live event).
fn line_time_ms(obj: &Value) -> u64 {
    str_at(obj, "timestamp")
        .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
        .map_or_else(
            || chrono::Utc::now().timestamp_millis(),
            |t| t.timestamp_millis(),
        )
        .max(0) as u64
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude_transcript::ChatView;
    use serde_json::json;

    fn call(timestamp: &str, usage: Value) -> Value {
        json!({"type":"assistant","uuid":"a","timestamp":timestamp,"message":{"id":"m",
            "content":[{"type":"text","text":"ok"}],"usage":usage}})
    }

    const T0: u64 = 1_790_888_830_000; // 2026-10-01T21:07:10Z

    #[test]
    fn expiry_follows_the_ttl_the_cache_was_written_with() {
        let mut t = Transcript::default();
        t.apply(&call(
            "2026-10-01T21:07:10Z",
            json!({"cache_creation_input_tokens":500,
                "cache_creation":{"ephemeral_5m_input_tokens":0,"ephemeral_1h_input_tokens":500}}),
        ));
        assert_eq!(t.meta().cache_ttl_secs, Some(3600));
        assert_eq!(t.meta().cache_expires_at, Some(T0 + 3_600_000));

        // A read-only call keeps the lifetime and restarts it.
        t.apply(&call(
            "2026-10-01T21:17:10Z",
            json!({"cache_read_input_tokens":500}),
        ));
        assert_eq!(t.meta().cache_expires_at, Some(T0 + 600_000 + 3_600_000));
    }

    #[test]
    fn the_clis_own_cache_report_replaces_usage_guesses() {
        let mut t = Transcript::default();
        assert!(!t.cache_reported());
        t.apply(&json!({"type":"workbench_prompt_cache","ttl":3600,"expiresAt":T0}));
        assert!(t.cache_reported());
        assert_eq!(t.meta().cache_ttl_secs, Some(3600));
        assert_eq!(t.meta().cache_expires_at, Some(T0));

        // Usage no longer moves the expiry.
        t.apply(&call(
            "2026-10-01T21:17:10Z",
            json!({"cache_read_input_tokens":500}),
        ));
        assert_eq!(t.meta().cache_expires_at, Some(T0));

        // A cold cache has no expiry, so nothing keeps it warm.
        t.apply(&json!({"type":"workbench_prompt_cache","ttl":300,"expiresAt":null}));
        assert_eq!(t.meta().cache_ttl_secs, Some(300));
        assert_eq!(t.meta().cache_expires_at, None);

        // After a `/clear` usage counts again until the CLI next reports.
        t.apply(&json!({"type":"conversation_reset","new_conversation_id":"s2"}));
        assert!(!t.cache_reported());
    }

    #[test]
    fn flat_usage_keeps_the_ttl_until_one_is_learned() {
        // A terminal's plugin: counts only, no `cache_creation` split.
        let flat = json!({"cache_creation_input_tokens":500});
        let mut t = Transcript::default();
        t.apply(&call("2026-10-01T21:07:10Z", flat.clone()));
        assert_eq!(t.meta().cache_expires_at, Some(T0 + 300_000));

        assert!(t.learn_cache_ttl(3600));
        assert_eq!(t.meta().cache_ttl_secs, Some(3600));
        assert_eq!(t.meta().cache_expires_at, Some(T0 + 3_600_000));
        assert!(!t.learn_cache_ttl(3600));

        // Later flat writes keep the learned lifetime.
        t.apply(&call("2026-10-01T21:17:10Z", flat));
        assert_eq!(t.meta().cache_expires_at, Some(T0 + 600_000 + 3_600_000));
    }

    #[test]
    fn the_newest_split_in_a_jsonl_names_the_ttl() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.jsonl");
        let lines = [
            call(
                "2026-10-01T21:07:10Z",
                json!({"cache_creation_input_tokens":500,
                "cache_creation":{"ephemeral_5m_input_tokens":500,"ephemeral_1h_input_tokens":0}}),
            ),
            call(
                "2026-10-01T21:08:10Z",
                json!({"cache_creation_input_tokens":500,
                "cache_creation":{"ephemeral_5m_input_tokens":0,"ephemeral_1h_input_tokens":500}}),
            ),
            call(
                "2026-10-01T21:09:10Z",
                json!({"cache_read_input_tokens":500,
                "cache_creation":{"ephemeral_5m_input_tokens":0,"ephemeral_1h_input_tokens":0}}),
            ),
        ];
        let text: Vec<String> = lines.iter().map(Value::to_string).collect();
        std::fs::write(&path, text.join("\n")).unwrap();
        assert_eq!(written_cache_ttl(&path), Some(3600));
        assert_eq!(written_cache_ttl(&dir.path().join("missing.jsonl")), None);
    }

    #[test]
    fn a_request_row_names_the_ttl_before_its_reply() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.jsonl");
        let mark =
            |at: &str, ttl: &str| json!({"path":[at,1],"value":{"type":"ephemeral","ttl":ttl}});
        let lines = [
            call(
                "2026-10-01T21:07:10Z",
                json!({"cache_read_input_tokens":500}),
            ),
            json!({"type":"api-request","querySource":"repl_main_thread",
                "cacheControl":[mark("system","1h"), mark("messages","1h")]}),
            // A side request (a title, a compaction) doesn't speak for the chat.
            json!({"type":"api-request","querySource":"generate_session_title",
                "cacheControl":[mark("messages","5m")]}),
            // Nor does a request whose only marks are the system prompt's.
            json!({"type":"api-request","querySource":"repl_main_thread",
                "cacheControl":[mark("system","5m")]}),
        ];
        let text: Vec<String> = lines.iter().map(Value::to_string).collect();
        std::fs::write(&path, text.join("\n")).unwrap();
        assert_eq!(written_cache_ttl(&path), Some(3600));

        // An output style suffixes the main thread's source.
        let styled = json!({"type":"api-request",
            "querySource":"repl_main_thread:outputStyle:Concise",
            "cacheControl":[mark("messages","5m")]});
        std::fs::write(&path, format!("{}\n{styled}", text.join("\n"))).unwrap();
        assert_eq!(written_cache_ttl(&path), Some(300));
    }

    #[test]
    fn unknown_ttl_assumes_five_minutes_and_a_compact_clears_it() {
        let mut t = Transcript::default();
        t.apply(&call(
            "2026-10-01T21:07:10Z",
            json!({"cache_read_input_tokens":500}),
        ));
        assert_eq!(t.meta().cache_expires_at, Some(T0 + 300_000));
        t.apply(&json!({"type":"system","subtype":"compact_boundary","uuid":"c"}));
        assert_eq!(t.meta().cache_expires_at, None);
        assert_eq!(t.meta().context_tokens, None);
    }

    #[test]
    fn a_keepalive_turn_shows_as_one_notice() {
        let mut t = Transcript::default();
        t.apply(&json!({"type":"user","uuid":"k","message":{"content":KEEPALIVE_PROMPT}}));
        assert!(t.meta().busy);
        t.apply(
            &json!({"type":"stream_event","event":{"type":"message_start","message":{"id":"m"}}}),
        );
        t.apply(
            &json!({"type":"stream_event","event":{"type":"content_block_start","index":0,
            "content_block":{"type":"text","text":""}}}),
        );
        t.apply(&call(
            "2026-10-01T21:07:10Z",
            json!({"cache_read_input_tokens":500}),
        ));
        t.apply(&json!({"type":"result","subtype":"success"}));

        assert_eq!(t.items().len(), 1);
        assert!(
            matches!(&t.items()[0], TranscriptItem::Notice { text, .. } if text == "Cache kept warm")
        );
        assert!(t.meta().cache_expires_at.is_some());
        assert!(!t.meta().busy);

        // A prompt queued into a keep-alive turn shows its reply.
        let mut queued = Transcript::default();
        queued.apply(&json!({"type":"user","uuid":"k","message":{"content":KEEPALIVE_PROMPT}}));
        queued.apply(&json!({"type":"attachment","uuid":"q","attachment":{
            "type":"queued_command","commandMode":"prompt","prompt":"real question"}}));
        queued.apply(&call("2026-10-01T21:07:10Z", json!({})));
        assert_eq!(queued.items().len(), 3);

        // The next real turn shows again.
        t.apply(&json!({"type":"user","uuid":"u","message":{"content":"next"}}));
        t.apply(&call("2026-10-01T21:08:10Z", json!({})));
        assert_eq!(t.items().len(), 3);
    }
}
