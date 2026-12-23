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
//! Both helpers only run after the search the grammar describes has failed, so a patch that
//! applied before applies the same way now.

use crate::seek_sequence::seek_sequence;

/// Longest line quoted back to the model in a hint.
const QUOTE_LIMIT: usize = 160;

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

    // The block is in the file, above where this hunk was allowed to start.
    let block: Vec<String> = trim_blank_edges(old_lines);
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
    match wanted.iter().copied().find(|&line| !in_file(line)) {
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
