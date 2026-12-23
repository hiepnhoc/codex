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

const UPDATE_FILE: &str = "*** Update File: ";

/// The patch with every hunk cut where a removal follows an addition, or `None` when there is
/// no such place.
pub(crate) fn split_change_groups(patch: &str) -> Option<String> {
    let mut out = String::with_capacity(patch.len() + 32);
    let mut in_update = false;
    let mut after_addition = false;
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
                out.push_str("@@\n");
                changed = true;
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
