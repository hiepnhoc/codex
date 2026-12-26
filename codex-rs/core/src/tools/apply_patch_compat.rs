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
        && !has_doubled_file_header(trimmed)
    {
        // The patch itself is fine. If something was wrapped around it (a Markdown fence,
        // a sentence before or after), hand the parser the patch alone.
        return if text.len() == input.len() {
            Cow::Borrowed(input)
        } else {
            Cow::Owned(format!("{trimmed}\n"))
        };
    }

    let mut body: Vec<String> = if looks_like_unified_diff(trimmed) {
        unified_diff_to_hunks(trimmed)
    } else {
        trimmed
            .lines()
            .map(|line| line.trim_end_matches('\r'))
            .filter(|line| *line != BEGIN && *line != END)
            .map(str::to_string)
            .collect()
    };
    if body.is_empty() || !body.iter().any(|line| is_hunk_header(line)) {
        // Nothing recognizable: let the parser report the real problem.
        return Cow::Borrowed(input);
    }
    rewrite_ranges(&mut body);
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

/// What to tell the model when a hunk of a unified diff adds lines and shows no line of the
/// file around them. Only its line numbers say where they go, and apply_patch does not use
/// those: it would put the lines at the end of the file and answer "Success".
pub(crate) fn unplaced_insertion_message(input: &str) -> Option<String> {
    let args = codex_apply_patch::parse_patch(input).ok()?;
    let (path, header) = args.hunks.iter().find_map(|hunk| match hunk {
        codex_apply_patch::Hunk::UpdateFile { path, chunks, .. } => chunks
            .iter()
            .find_map(unplaced_insertion_header)
            .map(|header| (path.display().to_string(), header)),
        _ => None,
    })?;
    Some(format!(
        "apply_patch applied nothing: the hunk `{header}` for `{path}` only adds lines, and line \
         numbers are not used to find the place. Write 1 to 3 unchanged lines of the file next \
         to the new ones, each starting with a space:\n\
         {BEGIN}\n*** Update File: {path}\n@@\n line that is already in the file\n+new line\n{END}\n\
         To add the lines at the end of the file, write `*** End of File` after them instead."
    ))
}

/// The `@@ -a,b +c,d @@` header of a chunk that has nothing else to be found by.
/// `rewrite_ranges` leaves that header only on such a chunk.
fn unplaced_insertion_header(chunk: &codex_apply_patch::UpdateFileChunk) -> Option<String> {
    let header = format!("@@ {}", chunk.change_context.as_deref()?);
    let has_no_place = !chunk.is_end_of_file
        && chunk.old_lines.iter().all(|line| line.trim().is_empty())
        && unified_range(&header).is_some();
    has_no_place.then_some(header)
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

#[derive(PartialEq, Eq, Clone, Copy)]
enum Section {
    Update,
    Add,
    Delete,
}

/// The section an apply_patch file header opens, and the path it names.
fn section_of(line: &str) -> Option<(Section, &str)> {
    [
        ("*** Update File: ", Section::Update),
        ("*** Add File: ", Section::Add),
        ("*** Delete File: ", Section::Delete),
    ]
    .into_iter()
    .find_map(|(prefix, section)| Some((section, line.strip_prefix(prefix)?)))
}

fn is_hunk_header(line: &str) -> bool {
    section_of(line).is_some()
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
    text.lines().any(|line| unified_range(line).is_some())
}

/// The old and new line counts of a unified hunk header, `(7, 9)` for `@@ -12,7 +12,9 @@`.
fn unified_range(line: &str) -> Option<(usize, usize)> {
    let rest = line.strip_prefix("@@ -")?;
    let ranges = &rest[..rest.find(" @@")?];
    if !ranges
        .chars()
        .all(|c| c.is_ascii_digit() || matches!(c, ',' | ' ' | '+' | '-'))
    {
        return None;
    }
    // A range without a count is one line long; one that makes no sense promises nothing.
    let count = |range: &str| match range.trim().split_once(',') {
        Some((_, count)) => count.trim().parse().unwrap_or(0),
        None => 1,
    };
    let (old, new) = ranges.split_once('+').unwrap_or((ranges, ",0"));
    Some((count(old), count(new)))
}

/// A unified hunk header becomes a bare `@@`: its function context usually repeats the
/// hunk's first context line, and apply_patch would look for the chunk *after* a line that
/// matches the `@@` text, so the chunk would miss. The hunk's own lines locate it.
///
/// A hunk that only adds lines has none, and under a bare `@@` its lines would go to the end
/// of the file. It keeps its header, so `unplaced_insertion_message` can refuse it.
fn rewrite_ranges(body: &mut [String]) {
    let located: Vec<usize> = body
        .iter()
        .enumerate()
        .filter(|(index, line)| unified_range(line).is_some() && has_a_place(&body[index + 1..]))
        .map(|(index, _)| index)
        .collect();
    for index in located {
        body[index] = "@@".to_string();
    }
}

/// Whether the hunk at the start of `lines` shows a line the file must already have, or says
/// that it goes at the end of the file.
fn has_a_place(lines: &[String]) -> bool {
    for line in lines {
        if line == "*** End of File" {
            return true;
        }
        if line.starts_with("@@") || line.starts_with("*** ") {
            return false;
        }
        let old_line = line.strip_prefix([' ', '-']).unwrap_or(line);
        if !line.starts_with('+') && !line.starts_with('\\') && !old_line.trim().is_empty() {
            return true;
        }
    }
    false
}

fn strip_diff_prefix(path: &str) -> &str {
    let path = path.trim();
    let path = path.split('\t').next().unwrap_or(path).trim();
    path.strip_prefix("a/")
        .or_else(|| path.strip_prefix("b/"))
        .unwrap_or(path)
}

/// What a `--- old` / `+++ new` pair says: the kind of change, the file, and its new name.
fn file_pair<'a>(old: &'a str, new: &'a str) -> (Section, &'a str, Option<&'a str>) {
    match (strip_diff_prefix(old), strip_diff_prefix(new)) {
        ("/dev/null", new) => (Section::Add, new, None),
        (old, "/dev/null") => (Section::Delete, old, None),
        (old, new) if old != new && !old.is_empty() => (Section::Update, old, Some(new)),
        (_, new) => (Section::Update, new, None),
    }
}

/// Whether two spellings name one file: `a.py`, `./a.py`, `/work/a.py`.
fn is_same_file(one: &str, other: &str) -> bool {
    let plain = |path: &str| {
        let path = path.trim().replace('\\', "/");
        path.strip_prefix("./").map(str::to_string).unwrap_or(path)
    };
    let (one, other) = (plain(one), plain(other));
    one == other || one.ends_with(&format!("/{other}")) || other.ends_with(&format!("/{one}"))
}

/// Some models write both headers for one file: `*** Update File: a.py`, then `--- a/a.py` and
/// `+++ b/a.py`. The parser reads the second as a new section and calls the first one empty.
fn has_doubled_file_header(text: &str) -> bool {
    let lines: Vec<&str> = text.lines().collect();
    lines.windows(3).any(|lines| {
        let (Some((section, path)), Some(old), Some(new)) = (
            section_of(lines[0]),
            lines[1].strip_prefix("--- "),
            lines[2].strip_prefix("+++ "),
        ) else {
            return false;
        };
        let (kind, file, _) = file_pair(old, new);
        kind == section && is_same_file(path, file)
    })
}

/// Push the header lines for a `--- old` / `+++ new` pair, less what the header right above it
/// already said.
fn push_file_header(out: &mut Vec<String>, old: &str, new: &str) -> Section {
    let (section, file, new_name) = file_pair(old, new);
    let is_move = |line: &String| line.starts_with("*** Move to: ");
    let has_move = out.last().is_some_and(is_move);
    let header_above = out.iter().rev().find(|line| !is_move(line));
    let is_repeated = header_above
        .and_then(|line| section_of(line))
        .is_some_and(|(kind, path)| kind == section && is_same_file(path, file));
    if !is_repeated {
        out.push(match section {
            Section::Update => format!("*** Update File: {file}"),
            Section::Add => format!("*** Add File: {file}"),
            Section::Delete => format!("*** Delete File: {file}"),
        });
    }
    if let Some(new_name) = new_name
        && !(is_repeated && has_move)
    {
        out.push(format!("*** Move to: {new_name}"));
    }
    section
}

/// Whether the hunk goes on after a line without a prefix: more of its lines come before the
/// next header.
fn hunk_goes_on(rest: &[&str]) -> bool {
    for (index, line) in rest.iter().enumerate() {
        let is_file_pair = line.starts_with("--- ")
            && rest
                .get(index + 1)
                .is_some_and(|next| next.starts_with("+++ "));
        if is_file_pair
            || line.starts_with("@@")
            || line.starts_with("*** ")
            || line.starts_with("diff --git ")
        {
            return false;
        }
        if line.starts_with([' ', '+', '-']) && !line.trim().is_empty() {
            return true;
        }
    }
    false
}

/// Turn `--- a/x` / `+++ b/x` / `@@` blocks into apply_patch hunks. Unified `@@` lines are kept
/// as they are; `rewrite_ranges` deals with them.
///
/// A line without a prefix is either context that lost its space or prose. Dropping context
/// is not harmless: a hunk that is left with less of it can match another place in the file.
/// So it is context while the counts of the `@@` line have room for it, or while the hunk
/// goes on after it.
fn unified_diff_to_hunks(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut old_path: Option<&str> = None;
    let mut section = Section::Update;
    let mut in_file = false;
    let mut in_hunk = false;
    // Old and new lines the open hunk still has to show, by the counts of its `@@` line.
    let mut owed = (0_usize, 0_usize);
    let lines: Vec<&str> = text.lines().map(|raw| raw.trim_end_matches('\r')).collect();
    for (index, line) in lines.iter().copied().enumerate() {
        let rest = &lines[index + 1..];
        if line == BEGIN || line == END || line.starts_with("\\ No newline") {
            continue;
        }
        if line.starts_with("diff --git ") {
            in_hunk = false;
            owed = (0, 0);
            continue;
        }
        if line.starts_with("index ") && !in_hunk {
            continue;
        }
        // File headers come as a pair. On its own, `--- x` is a removed line that reads
        // `-- x` (a SQL or Lua comment) and `+++ x` an added line that reads `++ x`.
        if let Some(path) = line.strip_prefix("--- ")
            && rest.first().is_some_and(|next| next.starts_with("+++ "))
        {
            old_path = Some(path);
            continue;
        }
        if let Some(new) = line.strip_prefix("+++ ")
            && let Some(old) = old_path.take()
        {
            section = push_file_header(&mut out, old, new);
            in_file = true;
            in_hunk = false;
            owed = (0, 0);
            continue;
        }
        if let Some((kind, _)) = section_of(line) {
            section = kind;
            in_file = true;
            in_hunk = false;
            owed = (0, 0);
            out.push(line.to_string());
            continue;
        }
        if line.starts_with("*** ") || line.starts_with("@@") {
            if line.starts_with("@@") {
                in_hunk = true;
                owed = unified_range(line).unwrap_or((0, 0));
            }
            if section == Section::Update {
                out.push(line.to_string());
            }
            continue;
        }
        match section {
            Section::Update => {}
            Section::Add => {
                if line.starts_with('+') {
                    owed.1 = owed.1.saturating_sub(1);
                    out.push(line.to_string());
                } else if line.trim().is_empty() {
                    // A blank line of the new file, unless the file ends here.
                    let next = rest.iter().find(|next| !next.trim().is_empty());
                    if next.is_some_and(|next| next.starts_with('+')) {
                        owed.1 = owed.1.saturating_sub(1);
                        out.push("+".to_string());
                    }
                } else if owed.1 > 0 {
                    // A line the counts promise, without its `+`. The parser refuses it, which
                    // is better than a new file with a line missing.
                    out.push(line.to_string());
                }
                continue;
            }
            // A deleted file's old lines carry nothing apply_patch needs.
            Section::Delete => continue,
        }
        let has_room = owed.0 > 0 && owed.1 > 0;
        if !line.starts_with('+') {
            owed.0 = owed.0.saturating_sub(1);
        }
        if !line.starts_with('-') {
            owed.1 = owed.1.saturating_sub(1);
        }
        if line.starts_with([' ', '+', '-']) {
            out.push(line.to_string());
        } else if in_file && (has_room || hunk_goes_on(rest)) {
            out.push(format!(" {line}"));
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
