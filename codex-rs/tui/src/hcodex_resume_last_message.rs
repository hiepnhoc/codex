//! hcodex: the resume picker shows what the user said last in a session, not first.
//!
//! The thread list gives the first user message as its preview. In a long session that line
//! no longer says what the session is about, and after a crash that closed several terminals
//! at once the sessions cannot be told apart by time either. The last user message can.
//!
//! The message is read from the end of the session's rollout file, so a session of tens of
//! megabytes costs one read of its tail. A session whose file is missing or remote, or whose
//! tail holds no user message, keeps the preview the server sent.

use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::io::Seek;
use std::io::SeekFrom;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::OnceLock;

use codex_protocol::ThreadId;
use codex_protocol::models::is_audio_close_tag_text;
use codex_protocol::models::is_audio_open_tag_text;
use codex_protocol::models::is_image_close_tag_text;
use codex_protocol::models::is_image_open_tag_text;
use codex_protocol::models::is_local_audio_open_tag_text;
use codex_protocol::models::is_local_image_open_tag_text;

/// How much of the end of a rollout is read, in turn. One long turn of tool output can push
/// the user's message far from the end, so a miss is tried again with a larger tail.
const TAIL_SIZES: &[u64] = &[256 * 1024, 2 * 1024 * 1024, 8 * 1024 * 1024];

/// A picker row is one line; a pasted log would only be cut by the renderer anyway.
const MAX_CHARS: usize = 240;

/// A last message shorter than this ("continue", "ok do it") is shown with the one before it.
const SHORT_CHARS: usize = 24;

/// The first messages of the rows whose preview was replaced, lowercased, so that a search
/// still finds a session by how it began.
fn first_messages() -> &'static Mutex<HashMap<ThreadId, String>> {
    static FIRST: OnceLock<Mutex<HashMap<ThreadId, String>>> = OnceLock::new();
    FIRST.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Keeps the first message of a row whose preview is about to be replaced.
pub(crate) fn remember_first_message(thread_id: ThreadId, first_message: &str) {
    if let Ok(mut first) = first_messages().lock() {
        first.insert(thread_id, first_message.to_lowercase());
    }
}

/// Whether the first message of this session contains `query` (already lowercased).
pub(crate) fn first_message_matches(thread_id: Option<ThreadId>, query: &str) -> bool {
    let Some(thread_id) = thread_id else {
        return false;
    };
    first_messages()
        .lock()
        .ok()
        .and_then(|first| first.get(&thread_id).map(|text| text.contains(query)))
        .unwrap_or(false)
}

/// The last user message of each rollout, in the order of `paths`.
pub(crate) async fn last_user_messages(paths: Vec<Option<PathBuf>>) -> Vec<Option<String>> {
    let count = paths.len();
    tokio::task::spawn_blocking(move || {
        paths
            .iter()
            .map(|path| path.as_deref().and_then(last_user_message))
            .collect()
    })
    .await
    .unwrap_or_else(|_| vec![None; count])
}

/// The last thing the user typed in the session stored at `path`.
pub(crate) fn last_user_message(path: &Path) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    for tail_size in TAIL_SIZES {
        let start = len.saturating_sub(*tail_size);
        file.seek(SeekFrom::Start(start)).ok()?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).ok()?;
        let text = String::from_utf8_lossy(&bytes);
        // A tail that starts inside the file starts inside a line.
        let text = if start == 0 {
            text.as_ref()
        } else {
            text.split_once('\n').map_or("", |(_, rest)| rest)
        };
        let mut messages = text.lines().rev().filter_map(user_message_of_line);
        if let Some(last) = messages.next() {
            // "continue" says nothing about the session; the message before it does.
            if last.chars().count() < SHORT_CHARS
                && let Some(before) = messages.next()
            {
                return Some(cut(format!("{last} ← {before}")));
            }
            return Some(last);
        }
        if start == 0 {
            break;
        }
    }
    None
}

fn user_message_of_line(line: &str) -> Option<String> {
    // Most lines are tool output; only parse the ones that can be a user message.
    if !line.contains("\"role\":\"user\"") {
        return None;
    }
    let value: serde_json::Value = serde_json::from_str(line).ok()?;
    if value.get("type")?.as_str()? != "response_item" {
        return None;
    }
    let payload = value.get("payload")?;
    if payload.get("type")?.as_str()? != "message" || payload.get("role")?.as_str()? != "user" {
        return None;
    }
    let mut parts = Vec::new();
    for item in payload.get("content")?.as_array()? {
        if item.get("type").and_then(|kind| kind.as_str()) != Some("input_text") {
            continue;
        }
        let text = item.get("text").and_then(|text| text.as_str())?.trim();
        if text.is_empty() || labels_a_media_part(text) {
            continue;
        }
        if is_written_by_the_harness(text) {
            return None;
        }
        parts.push(text);
    }
    let message = parts.join(" ");
    let message = message.split_whitespace().collect::<Vec<_>>().join(" ");
    if message.is_empty() {
        return None;
    }
    Some(cut(message))
}

fn cut(message: String) -> String {
    match message.char_indices().nth(MAX_CHARS) {
        Some((end, _)) => format!("{}…", &message[..end]),
        None => message,
    }
}

/// The `<image …>`/`<audio …>` tags around an attachment. They sit in the message the user
/// typed, so they are left out instead of making the whole message look like a context block.
fn labels_a_media_part(text: &str) -> bool {
    is_local_image_open_tag_text(text)
        || is_image_open_tag_text(text)
        || is_image_close_tag_text(text)
        || is_local_audio_open_tag_text(text)
        || is_audio_open_tag_text(text)
        || is_audio_close_tag_text(text)
}

/// User-role messages the harness writes itself: context blocks in a tag
/// (`<environment_context>`, `<turn_aborted>`, `<user_instructions>` and so on), the
/// instruction file, and hcodex's own reminders. Core has the exact list; the picker only
/// needs to skip them, and a wrong guess falls back to an earlier message.
fn is_written_by_the_harness(text: &str) -> bool {
    if text.starts_with("[hcodex]") || text.starts_with("# AGENTS.md") {
        return true;
    }
    let Some(rest) = text.strip_prefix('<') else {
        return false;
    };
    let name_len = rest
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .count();
    name_len > 0 && rest[name_len..].starts_with('>')
}

#[cfg(test)]
#[path = "hcodex_resume_last_message_tests.rs"]
mod tests;
