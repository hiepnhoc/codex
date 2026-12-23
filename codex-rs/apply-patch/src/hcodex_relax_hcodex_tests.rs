use super::*;
use crate::ApplyPatchError;
use crate::ApplyPatchFileChange;
use crate::MaybeApplyPatchVerified;
use crate::apply_patch;
use crate::maybe_parse_apply_patch_verified;
use codex_exec_server::LOCAL_FS;
use codex_utils_path_uri::PathUri;
use pretty_assertions::assert_eq;
use std::fs;
use std::path::Path;
use tempfile::tempdir;

/// The file and the patch of the bench attempt named in the module docs.
const CONFIRM_PY: &str = r#"from shop.money import format_price


def body(order: dict) -> str:
    """The text of the order confirmation e-mail."""
    rows = [f"- {name}: {format_price(cents)}" for name, cents in order["items"]]
    total = sum(cents for _, cents in order["items"])
    return "\n".join(["Thank you for your order.", *rows, "Total: " + format_price(total)])
"#;

const TWO_REPLACEMENTS: &str = r#"*** Begin Patch
*** Update File: confirm.py
-    rows = [f"- {name}: {format_price(cents)}" for name, cents in order["items"]]
+    rows = [f"- {name}: {format_price(cents, currency=order['currency'])}" for name, cents in order["items"]]
-    return "\n".join(["Thank you for your order.", *rows, "Total: " + format_price(total)])
+    return "\n".join(["Thank you for your order.", *rows, "Total: " + format_price(total, currency=order["currency"])])
*** End Patch"#;

fn confirm_py_changed() -> String {
    CONFIRM_PY
        .replace(
            "format_price(cents)",
            "format_price(cents, currency=order['currency'])",
        )
        .replace(
            "format_price(total)",
            r#"format_price(total, currency=order["currency"])"#,
        )
}

async fn verify(dir: &Path, patch: &str) -> MaybeApplyPatchVerified {
    maybe_parse_apply_patch_verified(
        &["apply_patch".to_string(), patch.to_string()],
        &PathUri::from_host_native_path(dir).expect("absolute test path"),
        LOCAL_FS.as_ref(),
        /*sandbox*/ None,
    )
    .await
}

#[test]
fn a_removal_after_an_addition_starts_a_hunk() {
    let split = split_change_groups(TWO_REPLACEMENTS).expect("the second replacement is cut off");
    let expected = TWO_REPLACEMENTS.replace(
        "\n-    return ",
        "\n@@\n-    return ",
    );
    assert_eq!(split, expected);
}

#[test]
fn an_ordinary_patch_has_nothing_to_cut() {
    for patch in [
        "*** Begin Patch\n*** Update File: a.txt\n@@\n context\n-old\n+new\n more\n*** End Patch",
        // Added files hold `+-` lines that are text, not removals after additions.
        "*** Begin Patch\n*** Add File: list.md\n+- one\n+- two\n*** End Patch",
        "*** Begin Patch\n*** Delete File: a.txt\n*** End Patch",
    ] {
        assert_eq!(split_change_groups(patch), None, "{patch}");
    }
}

#[test]
fn a_moved_file_is_still_an_update() {
    let patch = "*** Begin Patch\n*** Update File: a.txt\n*** Move to: b.txt\n-one\n+1\n-three\n+3\n*** End Patch";
    assert_eq!(
        split_change_groups(patch).as_deref(),
        Some(
            "*** Begin Patch\n*** Update File: a.txt\n*** Move to: b.txt\n-one\n+1\n@@\n-three\n+3\n*** End Patch"
        )
    );
}

#[tokio::test]
async fn replacements_that_are_apart_in_the_file_apply() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("confirm.py");
    fs::write(&path, CONFIRM_PY).unwrap();

    let MaybeApplyPatchVerified::Body(action) = verify(dir.path(), TWO_REPLACEMENTS).await else {
        panic!("the patch is read a second time, one hunk per replacement");
    };
    let changes: Vec<&ApplyPatchFileChange> = action.changes().values().collect();
    let [ApplyPatchFileChange::Update { new_content, .. }] = changes.as_slice() else {
        panic!("one updated file: {changes:?}");
    };
    assert_eq!(new_content, &confirm_py_changed());

    // What is applied afterwards is the patch as it was read, and it applies as it stands.
    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    apply_patch(
        &action.patch,
        &action.cwd,
        &mut stdout,
        &mut stderr,
        LOCAL_FS.as_ref(),
        /*sandbox*/ None,
    )
    .await
    .unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), confirm_py_changed());
}

#[tokio::test]
async fn a_patch_that_applies_as_written_is_kept_as_written() {
    let dir = tempdir().unwrap();
    // The two replaced lines follow each other here: one block, as the grammar reads it.
    fs::write(dir.path().join("a.txt"), "one\ntwo\none\nthree\n").unwrap();
    let patch = "*** Begin Patch\n*** Update File: a.txt\n-one\n+1\n-three\n+3\n*** End Patch";

    let MaybeApplyPatchVerified::Body(action) = verify(dir.path(), patch).await else {
        panic!("the patch applies");
    };
    assert_eq!(action.patch, patch);
    let changes: Vec<&ApplyPatchFileChange> = action.changes().values().collect();
    let [ApplyPatchFileChange::Update { new_content, .. }] = changes.as_slice() else {
        panic!("one updated file: {changes:?}");
    };
    // Cut in two, `-one` would have taken the first line.
    assert_eq!(new_content, "one\ntwo\n1\n3\n");
}

#[tokio::test]
async fn a_patch_that_fails_either_way_reports_what_was_written() {
    let dir = tempdir().unwrap();
    fs::write(dir.path().join("confirm.py"), CONFIRM_PY).unwrap();
    let patch = TWO_REPLACEMENTS.replace("format_price(total)])", "format_price(sum)])");

    let MaybeApplyPatchVerified::CorrectnessError(ApplyPatchError::ComputeReplacements(message)) =
        verify(dir.path(), &patch).await
    else {
        panic!("a line of the patch is not in the file");
    };
    // Both of the model's lines, not just the half that the second reading could not place.
    assert!(message.contains("format_price(cents)") && message.contains("format_price(sum)"), "{message}");
    assert!(message.contains("hint: this line is not in the file"), "{message}");
}
