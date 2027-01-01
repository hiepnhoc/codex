//! hcodex: a second reading of a patch whose hunk lists changes that are apart in the file.
//!
//! A hunk is one block: its ` ` and `-` lines must follow each other in the file. Claude
//! models also write a hunk as a list of replacements and leave out what lies between them
//! (cross-harness bench, 20/12/2026, claude-haiku-5-5):
//!
//! ```text
//! *** Update File: shop/email/confirm.py
//! -    rows = [f"- {name}: {format_price(cents)}" ...]
//! +    rows = [f"- {name}: {format_price(cents, currency=order['currency'])}" ...]
//! -    return "\n".join([..., "Total: " + format_price(total)])
//! +    return "\n".join([..., "Total: " + format_price(total, currency=order["currency"])])
//! ```
//!
//! with a `total = ...` line between the two in the file. Read as one block that is "Failed to
//! find expected lines"; the model then sends each replacement as a hunk of its own, which
//! works. That second patch is written here instead: a `-` line right after a `+` line starts
//! a new hunk. It is only tried after the patch as written has failed to apply, so a patch
//! that applied before applies the same way now.
//!
//! A hunk cut in pieces has lost what tied the pieces to one place, so the reading is kept
//! narrow: a patch that could mean two things has to fail, not be guessed at.
//!
//! - Only a hunk that cannot be placed as written is cut. Its neighbours stay whole: they may
//!   well fit somewhere else once cut.
//! - A hunk whose block is in the file, only above the hunk before it, is not cut either. It is
//!   out of order, not a list: cut, its pieces went looking below and changed a look-alike there
//!   (two hunks in the wrong order edited another function, and the answer was "Success").
//! - Every piece has lines to look for, and they are in the file exactly once from where the
//!   search for that piece begins.
//! - A hunk that starts with an addition and ends with a removal is left alone. That is also
//!   what new lines written before the old ones look like, and then each addition would go
//!   with the wrong removal.

use codex_exec_server::ExecutorFileSystem;
use codex_exec_server::FileSystemSandboxContext;
use codex_utils_path_uri::PathUri;

use crate::file_update::compute_replacements;
use crate::hcodex_locate::context_by_part;
use crate::hcodex_locate::explain_many_places;
use crate::hcodex_locate::places;
use crate::parser::Hunk;
use crate::parser::UpdateFileChunk;
use crate::parser::parse_patch;
use crate::seek_sequence::seek_sequence;
use crate::text_file::SourceFile;

const UPDATE_FILE: &str = "*** Update File: ";

/// The patch with the hunks that list changes which are apart cut into one hunk per change, or
/// else what to add to the error about the patch as written (possibly nothing).
pub(crate) async fn second_reading(
    patch: &str,
    cwd: &PathUri,
    fs: &dyn ExecutorFileSystem,
    sandbox: Option<&FileSystemSandboxContext>,
) -> Result<String, String> {
    let Some(all_cut) = split_change_groups(patch) else {
        return Err(String::new());
    };
    let (Ok(written), Ok(all_cut)) = (parse_patch(patch), parse_patch(&all_cut)) else {
        return Err(String::new());
    };
    // One entry per place where the patch could be cut, in the order of its text.
    let mut wanted: Vec<bool> = Vec::new();
    for (section, cut_section) in written.hunks.iter().zip(&all_cut.hunks) {
        let (
            Hunk::UpdateFile { chunks, .. },
            Hunk::UpdateFile {
                chunks: all_pieces, ..
            },
        ) = (section, cut_section)
        else {
            continue;
        };
        let path = section.resolve_path(cwd).map_err(|_| String::new())?;
        let contents = fs
            .read_file_text(&path, Default::default(), sandbox)
            .await
            .map_err(|_| String::new())?;
        let lines = SourceFile::parse(&contents).line_texts();
        wanted.extend(cuts_for_file(&lines, chunks, all_pieces)?);
    }
    cut_where(patch, |index| wanted.get(index).is_some_and(|cut| *cut)).ok_or_else(String::new)
}

/// For each place where the hunks of one file could be cut: whether to cut there. A hunk is
/// cut in all of its places or in none.
fn cuts_for_file(
    lines: &[String],
    chunks: &[UpdateFileChunk],
    all_pieces: &[UpdateFileChunk],
) -> Result<Vec<bool>, String> {
    let mut cuts = Vec::new();
    let mut rest = all_pieces;
    let mut start = 0;
    for chunk in chunks {
        let (pieces, others) = rest.split_at(piece_count(chunk, rest));
        rest = others;
        let as_written =
            compute_replacements(lines, /*path*/ "", std::slice::from_ref(chunk), start);
        let cut = as_written.is_err();
        start = match as_written {
            Ok((_, next)) => next,
            // Whole somewhere in the file: the error about the patch as written says where.
            Err(_) if fits_from_the_top(lines, chunk) => return Err(String::new()),
            Err(_) => place_pieces(lines, pieces, start)?,
        };
        cuts.extend(std::iter::repeat_n(cut, pieces.len().saturating_sub(1)));
    }
    Ok(cuts)
}

/// Whether `chunk` as written has a place when the whole file is searched.
fn fits_from_the_top(lines: &[String], chunk: &UpdateFileChunk) -> bool {
    compute_replacements(lines, /*path*/ "", std::slice::from_ref(chunk), 0).is_ok()
}

/// How many of `pieces`, from the first on, `chunk` was cut into.
fn piece_count(chunk: &UpdateFileChunk, pieces: &[UpdateFileChunk]) -> usize {
    let (mut old, mut new) = (0, 0);
    pieces
        .iter()
        .take_while(|piece| {
            let unfinished = old < chunk.old_lines.len() || new < chunk.new_lines.len();
            old += piece.old_lines.len();
            new += piece.new_lines.len();
            unfinished
        })
        .count()
}

/// The line after the last of `pieces`, when each of them has one place in the file.
fn place_pieces(
    lines: &[String],
    pieces: &[UpdateFileChunk],
    start: usize,
) -> Result<usize, String> {
    let [first, .., last] = pieces else {
        return Err(String::new());
    };
    let adds_first = matches!(change_groups(first).first(), Some((0, _)));
    let removes_last = matches!(change_groups(last).last(), Some((_, 0)));
    if first.old_lines.is_empty() || (adds_first && removes_last) {
        return Err(
            "\nhint: this hunk starts with a `+` line. Write the `-` lines of a change before the `+` lines that replace them, and give new lines a line of the file next to them as context (a line that starts with a space).".to_string(),
        );
    }
    let mut start = start;
    for piece in pieces {
        let (_, next) =
            compute_replacements(lines, /*path*/ "", std::slice::from_ref(piece), start)
                .map_err(|_| String::new())?;
        let found = places_of_piece(lines, piece, start);
        if found.len() > 1 {
            return Err(explain_many_places(&piece.old_lines, &found));
        }
        start = next;
    }
    Ok(start)
}

/// The places `compute_replacements` could have taken for `piece` below its header.
fn places_of_piece(lines: &[String], piece: &UpdateFileChunk, start: usize) -> Vec<usize> {
    if piece.is_end_of_file {
        // `*** End of File` names the place.
        return Vec::new();
    }
    let header = piece.change_context.as_ref().and_then(|header| {
        seek_sequence(
            lines,
            std::slice::from_ref(header),
            start,
            /*eof*/ false,
        )
        .or_else(|| context_by_part(lines, header, start))
    });
    let from = header.map_or(start, |line| line + 1);
    let found = places(lines, &piece.old_lines, from);
    match piece.old_lines.split_last() {
        // The same second try as in `compute_replacements`, without the empty last line.
        Some((last, others)) if found.is_empty() && last.is_empty() => places(lines, others, from),
        _ => found,
    }
}

/// How many lines each run of changes removes and adds; context lines keep the runs apart.
fn change_groups(chunk: &UpdateFileChunk) -> Vec<(usize, usize)> {
    let end = (chunk.old_lines.len(), chunk.new_lines.len());
    let (mut old, mut new) = (0, 0);
    let mut groups = Vec::new();
    for &(next_old, next_new) in chunk.context_line_indices.iter().chain([&end]) {
        if next_old > old || next_new > new {
            groups.push((next_old - old, next_new - new));
        }
        old = next_old + 1;
        new = next_new + 1;
    }
    groups
}

/// The patch with every hunk cut where a removal follows an addition, or `None` when there is
/// no such place.
pub(crate) fn split_change_groups(patch: &str) -> Option<String> {
    cut_where(patch, |_| true)
}

/// The patch with its hunks cut where a removal follows an addition, at those of these places
/// that `wanted` picks by their number; `None` when it picks none.
fn cut_where(patch: &str, wanted: impl Fn(usize) -> bool) -> Option<String> {
    let mut out = String::with_capacity(patch.len() + 32);
    let mut in_update = false;
    let mut after_addition = false;
    let mut seen = 0;
    let mut changed = false;
    for raw in patch.split_inclusive('\n') {
        let line = raw.trim_end_matches(['\n', '\r']);
        if line.starts_with("*** ") {
            // `*** Move to:` and `*** End of File` belong to the update they sit in; the
            // other markers start a section.
            if !line.starts_with("*** Move to: ") && line != "*** End of File" {
                in_update = line.starts_with(UPDATE_FILE);
            }
            after_addition = false;
        } else if in_update {
            if line.starts_with('-') && after_addition {
                if wanted(seen) {
                    out.push_str("@@\n");
                    changed = true;
                }
                seen += 1;
            }
            after_addition = line.starts_with('+');
        }
        out.push_str(raw);
    }
    changed.then_some(out)
}

#[cfg(test)]
#[path = "hcodex_relax_hcodex_tests.rs"]
mod hcodex_tests;
