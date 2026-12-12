//! hcodex: make `apply_patch` input from cheap, non-OpenAI models parse.
//!
//! Models that never saw the apply_patch grammar (it travels as a Lark definition of the
//! OpenAI `custom` tool type, which gateways drop) answer with what they know: a unified
//! diff (`--- a/x`, `+++ b/x`, `@@ -1,3 +1,4 @@`), a patch in a Markdown fence, or hunks
//! without the `*** Begin Patch` / `*** End Patch` lines. In the per-model bench (12/2026)
//! deepseek-3.2 and minimax-m2.5 lost every file-editing task this way while the same
//! models passed with shell edits. The content is right; only the envelope is wrong, so the
//! envelope is repaired here before the patch is parsed. Input that is already a valid
//! apply_patch is returned untouched.

use std::borrow::Cow;

const BEGIN: &str = "*** Begin Patch";
const END: &str = "*** End Patch";

/// Repair an `apply_patch` input a model wrote in another diff dialect: first the envelope,
/// then context lines that lost their leading space.
pub(crate) fn normalize_apply_patch_input(input: &str) -> Cow<'_, str> {
    let enveloped = repair_envelope(input);
    match prefix_bare_context_lines(&enveloped) {
        Some(fixed) => Cow::Owned(fixed),
        None => enveloped,
    }
}

/// Inside an `*** Update File` hunk every line starts with ` `, `-` or `+`. deepseek-3.2
/// drops the space of context lines: an indented line still parses (its first space is read
/// as the prefix, and the matcher forgives the indent), but a line at column 0 (`}`,
/// `def f():`) is "invalid hunk ... Expected update hunk to start with a @@ context marker".
/// In the bench of 12/12/2026 the model sent the same patch three times, then "fixed" it by
/// putting `-` on a context line and deleted a key from config.json. Such a line can only be
/// context, so it gets its space. Indented lines are left alone: apply_patch keeps the
/// file's own text for context lines, so their indent survives either way.
///
/// `None` when nothing had to change.
fn prefix_bare_context_lines(patch: &str) -> Option<String> {
    let mut in_update = false;
    let mut changed = false;
    let mut out = String::with_capacity(patch.len() + 16);
    for raw in patch.split_inclusive('\n') {
        let line = raw.trim_end_matches(['\n', '\r']);
        if line.starts_with("*** ") {
            if is_hunk_header(line) || line == END {
                in_update = line.starts_with("*** Update File: ");
            }
        } else if in_update
            && !line.is_empty()
            && !line.starts_with([' ', '+', '-'])
            && !line.starts_with("@@")
        {
            changed = true;
            if line.starts_with("\\ No newline") {
                continue; // a unified-diff note, not a line of the file
            }
            out.push(' ');
        }
        out.push_str(raw);
    }
    changed.then_some(out)
}

/// Repair the envelope of an `apply_patch` input a model wrote in another diff dialect.
fn repair_envelope(input: &str) -> Cow<'_, str> {
    let text = patch_between_markers(strip_code_fence(input));
    let trimmed = text.trim_matches(['\n', '\r', ' ']);
    if trimmed.starts_with(BEGIN)
        && trimmed.trim_end().ends_with(END)
        && !has_unified_ranges(trimmed)
    {
        // The patch itself is fine. If something was wrapped around it (a Markdown fence,
        // a sentence before or after), hand the parser the patch alone.
        return if text.len() == input.len() {
            Cow::Borrowed(input)
        } else {
            Cow::Owned(format!("{trimmed}\n"))
        };
    }

    let body: Vec<String> = if looks_like_unified_diff(trimmed) {
        unified_diff_to_hunks(trimmed)
    } else {
        trimmed
            .lines()
            .map(|line| line.trim_end_matches('\r'))
            .filter(|line| *line != BEGIN && *line != END)
            .map(rewrite_context_line)
            .collect()
    };
    if body.is_empty() || !body.iter().any(|line| is_hunk_header(line)) {
        // Nothing recognizable: let the parser report the real problem.
        return Cow::Borrowed(input);
    }
    let mut out = String::with_capacity(input.len() + 40);
    out.push_str(BEGIN);
    out.push('\n');
    for line in body {
        out.push_str(&line);
        out.push('\n');
    }
    out.push_str(END);
    out.push('\n');
    Cow::Owned(out)
}

/// What to tell the model when a patch has an `*** Update File` hunk that leaves the file as
/// it is: only context lines, or removed and added lines that are the same. `None` for any
/// other patch (a rename with no edits is a real change and passes).
///
/// The parser accepts such a hunk, the context matches, and the tool answers "Success.
/// Updated the following files" with nothing changed. deepseek-3.2 writes the whole function
/// again as unprefixed lines; told "Success" it either believes the fix is in or sends the
/// same patch again (6 of 64 bench attempts, 08/12/2026).
pub(crate) fn unchanged_update_message(input: &str) -> Option<String> {
    let args = codex_apply_patch::parse_patch(input).ok()?;
    let unchanged: Vec<String> = args
        .hunks
        .iter()
        .filter_map(|hunk| match hunk {
            codex_apply_patch::Hunk::UpdateFile {
                path,
                move_path: None,
                chunks,
            } if chunks
                .iter()
                .all(|chunk| chunk.old_lines == chunk.new_lines) =>
            {
                Some(format!("`{}`", path.display()))
            }
            _ => None,
        })
        .collect();
    let first = unchanged.first()?.trim_matches('`').to_string();
    Some(format!(
        "apply_patch applied nothing: the Update hunk for {} changes no line. \
         Lines without a `-` or `+` prefix are context that must already be in the file. \
         To change a line, write the old line with `-` and the new line with `+`:\n\
         {BEGIN}\n*** Update File: {first}\n@@\n-old line\n+new line\n{END}",
        unchanged.join(", ")
    ))
}

fn strip_code_fence(input: &str) -> &str {
    let trimmed = input.trim();
    if !trimmed.starts_with("```") {
        return input;
    }
    let Some(first_newline) = trimmed.find('\n') else {
        return input;
    };
    let inner = &trimmed[first_newline + 1..];
    match inner.rfind("```") {
        Some(close) => &inner[..close],
        None => inner,
    }
}

/// The text from the first `*** Begin Patch` line to the last `*** End Patch` line, when
/// both are there: a model's sentence before or after its patch ("Here is the fix:",
/// "Done.") is not part of it. Anything else is returned as is.
fn patch_between_markers(text: &str) -> &str {
    let mut start = None;
    let mut end = None;
    let mut offset = 0;
    for line in text.split_inclusive('\n') {
        let bare = line.trim_end();
        if bare == BEGIN && start.is_none() {
            start = Some(offset);
        } else if bare == END && start.is_some() {
            end = Some(offset + bare.len());
        }
        offset += line.len();
    }
    match (start, end) {
        (Some(start), Some(end)) => &text[start..end],
        _ => text,
    }
}

fn is_hunk_header(line: &str) -> bool {
    line.starts_with("*** Add File: ")
        || line.starts_with("*** Update File: ")
        || line.starts_with("*** Delete File: ")
}

/// A `--- old` line directly followed by a `+++ new` line, or a `diff --git` line.
fn looks_like_unified_diff(text: &str) -> bool {
    let mut after_old = false;
    for line in text.lines() {
        if line.starts_with("diff --git ") || (after_old && line.starts_with("+++ ")) {
            return true;
        }
        after_old = line.starts_with("--- ");
    }
    false
}

/// `@@ -12,7 +12,9 @@ def f():` carries line ranges apply_patch does not use.
fn has_unified_ranges(text: &str) -> bool {
    text.lines()
        .any(|line| unified_range_context(line).is_some())
}

fn unified_range_context(line: &str) -> Option<&str> {
    let rest = line.strip_prefix("@@ -")?;
    let close = rest.find(" @@")?;
    let ranges = &rest[..close];
    if !ranges
        .chars()
        .all(|c| c.is_ascii_digit() || c == ',' || c == ' ' || c == '+' || c == '-')
    {
        return None;
    }
    Some(rest[close + 3..].trim())
}

/// A unified hunk header becomes a bare `@@`: its function context usually repeats the
/// hunk's first context line, and apply_patch would look for the chunk *after* a line that
/// matches the `@@` text, so the chunk would miss. The hunk's own context lines locate it.
fn rewrite_context_line(line: &str) -> String {
    match unified_range_context(line) {
        Some(_) => "@@".to_string(),
        None => line.to_string(),
    }
}

fn strip_diff_prefix(path: &str) -> &str {
    let path = path.trim();
    let path = path.split('\t').next().unwrap_or(path).trim();
    path.strip_prefix("a/")
        .or_else(|| path.strip_prefix("b/"))
        .unwrap_or(path)
}

#[derive(PartialEq, Eq, Clone, Copy)]
enum Section {
    Update,
    Add,
    Delete,
}

/// Turn `--- a/x` / `+++ b/x` / `@@` blocks into apply_patch hunks.
fn unified_diff_to_hunks(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut old_path: Option<&str> = None;
    let mut section = Section::Update;
    let lines: Vec<&str> = text.lines().map(|raw| raw.trim_end_matches('\r')).collect();
    for (index, line) in lines.iter().copied().enumerate() {
        if line.starts_with("diff --git ")
            || line.starts_with("index ")
            || line.starts_with("\\ No newline")
        {
            continue;
        }
        if line == BEGIN || line == END {
            continue;
        }
        // File headers come as a pair. On its own, `--- x` is a removed line that reads
        // `-- x` (a SQL or Lua comment) and `+++ x` an added line that reads `++ x`.
        if let Some(path) = line.strip_prefix("--- ")
            && lines
                .get(index + 1)
                .is_some_and(|next| next.starts_with("+++ "))
        {
            old_path = Some(path);
            continue;
        }
        if let Some(path) = line.strip_prefix("+++ ")
            && old_path.is_some()
        {
            let new = strip_diff_prefix(path);
            let old = old_path.take().map(strip_diff_prefix);
            section = Section::Update;
            match (old, new) {
                (Some("/dev/null"), new) => {
                    out.push(format!("*** Add File: {new}"));
                    section = Section::Add;
                }
                (Some(old), "/dev/null") => {
                    out.push(format!("*** Delete File: {old}"));
                    section = Section::Delete;
                }
                (Some(old), new) if old != new && !old.is_empty() => {
                    out.push(format!("*** Update File: {old}"));
                    out.push(format!("*** Move to: {new}"));
                }
                (_, new) => out.push(format!("*** Update File: {new}")),
            }
            continue;
        }
        if unified_range_context(line).is_some() {
            if section == Section::Update {
                out.push("@@".to_string());
            }
            continue;
        }
        match section {
            Section::Add => {
                if line.starts_with('+') {
                    out.push(line.to_string());
                }
                continue;
            }
            // A deleted file's old lines carry nothing apply_patch needs.
            Section::Delete if !is_hunk_header(line) => continue,
            _ => {}
        }
        if line.starts_with('+')
            || line.starts_with('-')
            || line.starts_with(' ')
            || line.starts_with("@@")
            || line.is_empty()
        {
            // An empty line inside a hunk is an empty context line.
            out.push(if line.is_empty() {
                " ".to_string()
            } else {
                line.to_string()
            });
        } else if is_hunk_header(line) || line.starts_with("*** ") {
            out.push(line.to_string());
        } else {
            // Prose between hunks (a model explaining itself): drop it.
        }
    }
    // Trailing empty context lines added for a blank line at the end of the text are harmless
    // only if the file has them; drop them to be safe.
    while out.last().map(|l| l == " ").unwrap_or(false) {
        out.pop();
    }
    out
}

#[cfg(test)]
#[path = "apply_patch_compat_tests.rs"]
mod tests;
