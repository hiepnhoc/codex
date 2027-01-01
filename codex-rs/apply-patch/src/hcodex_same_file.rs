//! hcodex: a `*** Move to:` that names the file it moves.
//!
//! A move is carried out as "write the destination, then remove the source". When both are one
//! file the second step removes what the first wrote, and the tool answers "Success": the file
//! is gone. Two ways to get there were seen on 01/01/2027, both with that answer:
//!
//! - `*** Move to: ./a.py` under `*** Update File: a.py`, which is also what a unified diff
//!   with `--- a.py` / `+++ ./a.py` used to be turned into;
//! - `Readme.md` moved to `README.md` on a file system that does not tell upper from lower
//!   case (Windows, macOS as it comes).
//!
//! The first is no move at all and is applied as an edit in place. The second cannot be done
//! with the two steps above in either order without a moment in which the file does not
//! exist, so it is refused before anything is written and the model is told how to do it.

use std::path::Path;

use codex_exec_server::ExecutorFileSystem;
use codex_exec_server::FileSystemSandboxContext;
use codex_utils_path_uri::PathUri;

use crate::ApplyPatchError;
use crate::parser::ParseError;

/// Where the hunk moves `source`, when that is another file. `None` when the hunk has no
/// `*** Move to:` line or that line spells `source` itself. An error when it names `source`
/// by another name: the same letters in another case, a link to it.
pub(crate) async fn real_move<'a>(
    source: &PathUri,
    move_path: Option<&'a Path>,
    cwd: &PathUri,
    fs: &dyn ExecutorFileSystem,
    sandbox: Option<&FileSystemSandboxContext>,
) -> Result<Option<&'a Path>, ApplyPatchError> {
    let Some(destination) = move_path else {
        return Ok(None);
    };
    // `join` drops `.` and resolves `..`, so one text is every spelling of one path. The texts
    // are compared and not the URIs: two URIs of a Windows path are equal in any case, and
    // `README.md` for `Readme.md` is a rename somebody asked for, not an edit in place.
    let destination_uri = cwd.join(&destination.to_string_lossy())?;
    if destination_uri.to_string() == source.to_string() {
        return Ok(None);
    }
    // A destination that is not there yet cannot be resolved: an ordinary move.
    let (Ok(there), Ok(here)) = (
        fs.canonicalize(&destination_uri, sandbox).await,
        fs.canonicalize(source, sandbox).await,
    ) else {
        return Ok(Some(destination));
    };
    if there != here {
        return Ok(Some(destination));
    }
    Err(ParseError::InvalidPatchError(format!(
        "`{}` is another name of `{}` here (the same letters in another case, or a link to it), so moving the file there would remove it. This file was not changed. Send the change again with one name for the file: no `*** Move to:` line, and in a diff the same path after `---` and `+++`. To rename the file, use a shell command.",
        destination.display(),
        source.inferred_native_path_string(),
    ))
    .into())
}

#[cfg(test)]
#[path = "hcodex_same_file_hcodex_tests.rs"]
mod hcodex_tests;
