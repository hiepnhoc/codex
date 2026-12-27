//! hcodex: finding the lines of a hunk when its `@@` line is a label, and saying why a hunk
//! could not be placed.
//!
//! The grammar reads `@@ <line>` as an anchor: the lines to replace are searched strictly
//! below it. Claude models write it as a label instead. In the cross-harness bench
//! (20/12/2026, claude-haiku-5-5, task `thread-a-parameter`) one attempt sent five patches in
//! a row that failed for this and nothing else:
//!
//! ```text
//! @@ def format_price(cents: int) -> str:          the header repeats the line it changes
//! -def format_price(cents: int) -> str:
//! +def format_price(cents: int, *, currency: str) -> str:
//!
//! @@ def quote(grams: int) -> str:                 the header names the function, the
//! -from shop.money import format_price             change is the import above it
//! ```
//!
//! The answer the model got, "Failed to find expected lines" followed by its own lines, said
//! neither which line was at fault nor where the search had started, so it went looking for
//! CRLF and stray bytes: 16 requests for a task upstream codex finished in 6.
//!
//! A third form showed up when the fix for those two was measured (24/12/2026, same model and
//! task): the header is the start of its line, the way `git diff` heads a hunk.
//!
//! ```text
//! @@ def format_price(                             the line is `def format_price(cents: int) -> str:`
//! @@ def summary(self)                             the line is `    def summary(self) -> str:`
//! ```
//!
//! The helpers only run after the search the grammar describes has failed, so a patch that
//! applied before applies the same way now. One form is refused although the grammar has a
//! place for it, see `explain_unplaced`.

use crate::seek_sequence::seek_sequence;

/// Longest line quoted back to the model in a hint.
const QUOTE_LIMIT: usize = 160;

/// Most line numbers listed in a hint.
const NUMBER_LIMIT: usize = 5;

/// The line a `@@` header means when no line from `start` on is equal to it: the only line
/// that starts with the header's text, or failing any such line, the only one that has it.
///
/// Two lines that start with it are not guessed between, and neither are two that have it.
pub(crate) fn context_by_part(lines: &[String], header: &str, start: usize) -> Option<usize> {
    let header = header.trim();
    if header.is_empty() {
        return None;
    }
    let only = |fits: fn(&str, &str) -> bool| {
        let mut places = lines
            .iter()
            .enumerate()
            .skip(start)
            .filter(|(_, line)| fits(line.trim(), header))
            .map(|(index, _)| index);
        (places.next(), places.next())
    };
    match only(|line, header| line.starts_with(header)) {
        (Some(index), None) => Some(index),
        (Some(_), Some(_)) => None,
        (None, _) => match only(|line, header| line.contains(header)) {
            (Some(index), None) => Some(index),
            _ => None,
        },
    }
}

/// What to tell the model after "Failed to find context": one line naming the cause.
/// `search_from` is where the failed search began.
pub(crate) fn explain_context_miss(lines: &[String], header: &str, search_from: usize) -> String {
    let header = header.trim();
    if header.is_empty() {
        return String::new();
    }
    let having: Vec<usize> = lines
        .iter()
        .enumerate()
        .filter(|(_, line)| line.contains(header))
        .map(|(index, _)| index + 1)
        .collect();
    let below: Vec<usize> = having
        .iter()
        .copied()
        .filter(|number| *number > search_from)
        .collect();

    if below.len() > 1 {
        let mut numbers: Vec<String> = below
            .iter()
            .take(NUMBER_LIMIT)
            .map(usize::to_string)
            .collect();
        if below.len() > NUMBER_LIMIT {
            numbers.push("…".to_string());
        }
        return format!(
            "\nhint: {} lines have this text (lines {}), and a `@@` header has to single out one. Write that line in full, or drop the header and give the lines around the change as context.",
            below.len(),
            numbers.join(", "),
        );
    }
    if below.is_empty()
        && let Some(above) = having.first()
    {
        return format!(
            "\nhint: line {above} has this text, above line {} where this hunk starts looking. Hunks apply from the top of the file down; put the hunks in file order.",
            search_from + 1,
        );
    }
    match closest_line(lines, header) {
        Some((number, closest)) => format!(
            "\nhint: no line of the file has this text; the closest is line {number}: `{}`. A `@@` header is optional: copy a line of the file into it, or drop it.",
            quote(closest)
        ),
        None => "\nhint: no line of the file has this text. A `@@` header is optional: copy a line of the file into it, or drop it.".to_string(),
    }
}

/// What to tell the model when a hunk names a line (at `index`) in its header and has only `+`
/// lines.
///
/// minimax-m2.5 writes the line it wants replaced in the header, others the line to add below;
/// the two look the same, so neither is guessed. In the 753 recorded patches of the bench of
/// 27/12/2026 there were 35 such hunks and none was meant for the end of the file, where the
/// grammar puts them.
pub(crate) fn explain_unplaced(index: usize) -> String {
    let line = index + 1;
    format!(
        "\nhint: a `@@` header only names line {line}, it does not change it, and this hunk has only `+` lines. To replace line {line}, write it as a `-` line above them. To keep it and add them below it, write it as a line that starts with a space. To add them at the end of the file, write `*** End of File` after them.",
    )
}

/// The place of `pattern` at or above the `@@` line, for a hunk whose lines were not found
/// below it.
///
/// `chunk_start` is where the hunk's search began (the end of the hunk before it) and
/// `below_context` the line after the `@@` line. The lines must be there exactly once: with
/// two candidates the header was the only thing telling them apart, and it pointed elsewhere.
pub(crate) fn at_or_above_context(
    lines: &[String],
    pattern: &[String],
    chunk_start: usize,
    below_context: usize,
) -> Option<usize> {
    if pattern.is_empty() {
        return None;
    }
    let first = seek_sequence(lines, pattern, chunk_start, /*eof*/ false)?;
    if first >= below_context {
        return None;
    }
    match seek_sequence(lines, pattern, first + 1, /*eof*/ false) {
        Some(_) => None,
        None => Some(first),
    }
}

/// The places, from `start` on, where the lines of a hunk cut out of a longer one fit; at most
/// one more than a hint lists. Lines equal to the ones written count alone when there are any.
pub(crate) fn places(lines: &[String], pattern: &[String], start: usize) -> Vec<usize> {
    if pattern.is_empty() {
        return Vec::new();
    }
    let mut found: Vec<usize> = Vec::new();
    let mut from = start;
    while found.len() <= NUMBER_LIMIT {
        let Some(at) = seek_sequence(lines, pattern, from, /*eof*/ false) else {
            break;
        };
        found.push(at);
        from = at + 1;
    }
    let is_equal = |at: usize| lines[at..at + pattern.len()] == *pattern;
    if found.first().is_some_and(|&at| is_equal(at)) {
        found.retain(|&at| is_equal(at));
    }
    found
}

/// What to tell the model when a cut-out hunk fits more than one of `places`.
pub(crate) fn explain_many_places(old_lines: &[String], places: &[usize]) -> String {
    let mut numbers: Vec<String> = places
        .iter()
        .take(NUMBER_LIMIT)
        .map(|at| (at + 1).to_string())
        .collect();
    if places.len() > NUMBER_LIMIT {
        numbers.push("…".to_string());
    }
    let first = old_lines.first().map(String::as_str).unwrap_or_default();
    format!(
        "\nhint: `{}` fits more than one place (lines {}). Give this change a hunk of its own with the lines around it, or a `@@` header that singles out the place.",
        quote(first.trim()),
        numbers.join(", "),
    )
}

/// What to tell the model after "Failed to find expected lines": one line naming the cause,
/// or nothing when no cause can be named. `search_from` is where the failed search began.
pub(crate) fn explain_miss(lines: &[String], old_lines: &[String], search_from: usize) -> String {
    let wanted: Vec<&str> = old_lines
        .iter()
        .map(|line| line.trim())
        .filter(|line| !line.is_empty())
        .collect();
    if wanted.is_empty() {
        return String::new();
    }

    let block: Vec<String> = trim_blank_edges(old_lines);
    // The block is where this hunk may go; something around it kept it from being found.
    if let Some(at) = seek_sequence(lines, &block, search_from, /*eof*/ false) {
        let without_last = match old_lines.split_last() {
            Some((last, rest)) if last.is_empty() => rest,
            _ => old_lines,
        };
        // Only `*** End of File` refuses lines that are there as written.
        let only_at_the_end = [old_lines, without_last]
            .iter()
            .any(|written| seek_sequence(lines, written, search_from, /*eof*/ false).is_some());
        let cause = if only_at_the_end {
            "but not at the end of the file, where `*** End of File` puts this hunk; drop that line"
        } else {
            "but not with the blank line this hunk has before or after them; copy the blank lines as they are in the file"
        };
        return format!("\nhint: these lines are at line {}, {cause}.", at + 1);
    }
    // The block is in the file, above where this hunk was allowed to start.
    if let Some(at) = seek_sequence(lines, &block, /*start*/ 0, /*eof*/ false)
        && at < search_from
    {
        return format!(
            "\nhint: these lines are at line {}, above line {} where this hunk starts looking. Hunks apply from the top of the file down, and a `@@ <line>` header moves the start to just below that line; drop the header or put the hunks in file order.",
            at + 1,
            search_from + 1,
        );
    }

    let in_file = |line: &str| lines.iter().any(|candidate| candidate.trim() == line);
    let missing = wanted.iter().copied().find(|&line| !in_file(line));
    if missing.is_none()
        && let Some(line) = line_but_for_blanks(lines, &wanted, search_from)
    {
        return format!(
            "\nhint: these lines are at line {line}, but the blank lines between them are not the same there. Copy the blank lines as they are in the file.",
        );
    }
    match missing {
        Some(missing) => {
            let hint = format!(
                "\nhint: this line is not in the file: `{}`",
                quote(missing)
            );
            match closest_line(lines, missing) {
                Some((number, closest)) => {
                    format!("{hint}; the closest is line {number}: `{}`", quote(closest))
                }
                None => hint,
            }
        }
        None if wanted.len() > 1 => "\nhint: each of these lines is in the file, but not one after another in this order. Lines that are apart need a hunk each (start it with `@@`), or the lines between them as context.".to_string(),
        None => String::new(),
    }
}

/// The line number where `wanted` (trimmed lines, none of them blank) follow one another once
/// blank lines are left out of the count.
fn line_but_for_blanks(lines: &[String], wanted: &[&str], search_from: usize) -> Option<usize> {
    if wanted.is_empty() {
        return None;
    }
    let solid: Vec<(usize, &str)> = lines
        .iter()
        .enumerate()
        .skip(search_from)
        .map(|(index, line)| (index + 1, line.trim()))
        .filter(|(_, line)| !line.is_empty())
        .collect();
    solid.windows(wanted.len()).find_map(|window| {
        let same = window.iter().map(|(_, line)| line).eq(wanted);
        same.then_some(window[0].0)
    })
}

fn trim_blank_edges(lines: &[String]) -> Vec<String> {
    let is_blank = |line: &String| line.trim().is_empty();
    let start = lines
        .iter()
        .position(|line| !is_blank(line))
        .unwrap_or(lines.len());
    let end = lines
        .iter()
        .rposition(|line| !is_blank(line))
        .map_or(start, |index| index + 1);
    lines[start..end].to_vec()
}

/// The file line that starts like `wanted` for the longest stretch, when that stretch is long
/// enough to be the same line with a different ending (a renamed argument, another quote).
fn closest_line<'a>(lines: &'a [String], wanted: &str) -> Option<(usize, &'a str)> {
    let needed = (wanted.chars().count() / 2).max(8);
    lines
        .iter()
        .enumerate()
        .map(|(index, line)| {
            let line = line.trim();
            let shared = line
                .chars()
                .zip(wanted.chars())
                .take_while(|(a, b)| a == b)
                .count();
            (shared, index + 1, line)
        })
        .filter(|(shared, _, _)| *shared >= needed)
        // The first of equally close lines: `max_by_key` alone would keep the last.
        .max_by_key(|(shared, number, _)| (*shared, std::cmp::Reverse(*number)))
        .map(|(_, number, line)| (number, line))
}

fn quote(line: &str) -> String {
    if line.chars().count() <= QUOTE_LIMIT {
        return line.to_string();
    }
    let mut cut: String = line.chars().take(QUOTE_LIMIT).collect();
    cut.push('…');
    cut
}

#[cfg(test)]
#[path = "hcodex_locate_hcodex_tests.rs"]
mod hcodex_tests;
