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
    let expected = TWO_REPLACEMENTS.replace("\n-    return ", "\n@@\n-    return ");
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
    assert!(
        message.contains("format_price(cents)") && message.contains("format_price(sum)"),
        "{message}"
    );
    assert!(
        message.contains("hint: this line is not in the file"),
        "{message}"
    );
}

/// Verifies `patch` and applies what was verified; the error is what the model would be shown.
async fn verify_and_apply(dir: &Path, patch: &str) -> Result<(), String> {
    let action = match verify(dir, patch).await {
        MaybeApplyPatchVerified::Body(action) => action,
        MaybeApplyPatchVerified::CorrectnessError(error) => return Err(error.to_string()),
        other => panic!("a patch was given: {other:?}"),
    };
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
    .expect("what was verified applies");
    Ok(())
}

#[tokio::test]
async fn a_file_that_applies_as_written_is_not_cut_for_another_file() {
    let dir = tempdir().unwrap();
    let (a, b) = (dir.path().join("a.txt"), dir.path().join("b.txt"));
    fs::write(&a, "one\ntwo\none\nthree\n").unwrap();
    fs::write(&b, "x\ny\nz\n").unwrap();
    // Only the hunk of b.txt lists lines that are apart.
    let patch = "*** Begin Patch\n*** Update File: a.txt\n-one\n+1\n-three\n+3\n*** Update File: b.txt\n-x\n+X\n-z\n+Z\n*** End Patch";

    assert_eq!(verify_and_apply(dir.path(), patch).await, Ok(()));
    // Cut in two, `-one` would have taken the first line of a.txt.
    assert_eq!(fs::read_to_string(&a).unwrap(), "one\ntwo\n1\n3\n");
    assert_eq!(fs::read_to_string(&b).unwrap(), "X\ny\nZ\n");
}

#[tokio::test]
async fn a_hunk_that_applies_as_written_is_not_cut_for_its_neighbour() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("a.txt");
    fs::write(&path, "one\ntwo\none\nthree\nx\ny\nz\n").unwrap();
    let patch = "*** Begin Patch\n*** Update File: a.txt\n@@\n-one\n+1\n-three\n+3\n@@\n-x\n+X\n-z\n+Z\n*** End Patch";

    assert_eq!(verify_and_apply(dir.path(), patch).await, Ok(()));
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "one\ntwo\n1\n3\nX\ny\nZ\n"
    );
}

#[tokio::test]
async fn a_hunk_written_above_the_one_before_it_is_not_cut_to_fit_further_down() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("m.py");
    // `x = 1` and `y = 1` follow each other in `a`; in `b` a line lies between them.
    let original = "def a():\n    x = 1\n    y = 1\n\ndef mid():\n    pass\n\ndef b():\n    x = 1\n    log()\n    y = 1\n";
    fs::write(&path, original).unwrap();
    let for_mid = "@@\n-    pass\n+    return 0\n";
    let for_a = "@@\n-    x = 1\n+    x = 2\n-    y = 1\n+    y = 2\n";

    // The hunk for `a` comes after the one for `mid`. Cut in two, it fits `b` and nothing
    // else: that is what was applied, with the answer "Success".
    let patch = format!("*** Begin Patch\n*** Update File: m.py\n{for_mid}{for_a}*** End Patch");
    let error = verify_and_apply(dir.path(), &patch).await.unwrap_err();
    assert!(
        error.starts_with("Failed to find expected lines in ")
            && error.contains("hint: these lines are at line 2, above line ")
            && error.contains("put the hunks in file order"),
        "{error}"
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), original);

    // In the order of the file both apply as written.
    let patch = format!("*** Begin Patch\n*** Update File: m.py\n{for_a}{for_mid}*** End Patch");
    assert_eq!(verify_and_apply(dir.path(), &patch).await, Ok(()));
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "def a():\n    x = 2\n    y = 2\n\ndef mid():\n    return 0\n\ndef b():\n    x = 1\n    log()\n    y = 1\n"
    );
}

/// The same lines in two functions; only the second one has the blank line.
const TWO_FUNCTIONS: &str = "def a():\n    timeout = 5\n    run(timeout)\n    return None\n\ndef b():\n    timeout = 5\n\n    return None\n";

#[tokio::test]
async fn a_change_that_fits_two_places_is_not_guessed() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("f.py");
    fs::write(&path, TWO_FUNCTIONS).unwrap();
    // Meant for `b`, with its blank line left out.
    let changes =
        "-    timeout = 5\n+    timeout = 10\n-    return None\n+    return timeout\n*** End Patch";

    let patch = format!("*** Begin Patch\n*** Update File: f.py\n@@\n{changes}");
    let error = verify_and_apply(dir.path(), &patch).await.unwrap_err();
    assert!(
        error.starts_with("Failed to find expected lines in ")
            && error.contains("hint: these lines are at line 7, but the blank lines between them are not the same there.")
            && error.contains("hint: `timeout = 5` fits more than one place (lines 2, 7)."),
        "{error}"
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), TWO_FUNCTIONS);

    // Under the header of the function each change has one place.
    let patch = format!("*** Begin Patch\n*** Update File: f.py\n@@ def b():\n{changes}");
    assert_eq!(verify_and_apply(dir.path(), &patch).await, Ok(()));
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "def a():\n    timeout = 5\n    run(timeout)\n    return None\n\ndef b():\n    timeout = 10\n\n    return timeout\n"
    );
}

#[tokio::test]
async fn a_line_equal_to_the_one_written_comes_before_one_that_resembles_it() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("f.py");
    // `x = 1` is there twice when indentation is not looked at.
    fs::write(&path, "if a:\n    x = 1\nb = 2\nx = 1\nc = 3\ny = 1\n").unwrap();
    let patch =
        "*** Begin Patch\n*** Update File: f.py\n-x = 1\n+x = 2\n-y = 1\n+y = 2\n*** End Patch";

    assert_eq!(verify_and_apply(dir.path(), patch).await, Ok(()));
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "if a:\n    x = 1\nb = 2\nx = 2\nc = 3\ny = 2\n"
    );
}

#[tokio::test]
async fn a_hunk_that_starts_with_an_addition_is_not_cut_when_that_would_misplace_it() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("f.txt");
    let original = "top\nold1\nmid\nold2\nend\n";
    fs::write(&path, original).unwrap();
    for hunk in [
        // Cut off, `+import os` would go to the end of the file.
        "+import os\n-old1\n+new1\n-old2\n+new2\n",
        // Each new line before the old one: `old1` would become `new2`, `old2` would go.
        "+new1\n-old1\n+new2\n-old2\n",
        " top\n+new1\n-old1\n+new2\n-old2\n",
    ] {
        let patch = format!("*** Begin Patch\n*** Update File: f.txt\n@@\n{hunk}*** End Patch");
        let error = verify_and_apply(dir.path(), &patch).await.unwrap_err();
        assert!(
            error.contains("hint: this hunk starts with a `+` line."),
            "{hunk}: {error}"
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), original, "{hunk}");
    }
}

#[tokio::test]
async fn an_insertion_after_a_context_line_and_a_change_further_down_apply() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("f.py");
    fs::write(&path, "import a\n\n\ndef f():\n    return 1\n").unwrap();
    let patch = "*** Begin Patch\n*** Update File: f.py\n import a\n+import b\n-    return 1\n+    return b.two()\n*** End Patch";

    assert_eq!(verify_and_apply(dir.path(), patch).await, Ok(()));
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "import a\nimport b\n\n\ndef f():\n    return b.two()\n"
    );
}

#[tokio::test]
async fn changes_that_are_apart_keep_the_line_endings_of_the_file() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("confirm.py");
    fs::write(&path, CONFIRM_PY.replace('\n', "\r\n")).unwrap();
    assert_eq!(verify_and_apply(dir.path(), TWO_REPLACEMENTS).await, Ok(()));
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        confirm_py_changed().replace('\n', "\r\n")
    );

    // A last line without a newline gets one, as every update does.
    fs::write(&path, CONFIRM_PY.trim_end()).unwrap();
    assert_eq!(verify_and_apply(dir.path(), TWO_REPLACEMENTS).await, Ok(()));
    assert_eq!(fs::read_to_string(&path).unwrap(), confirm_py_changed());
}

#[test]
fn a_piece_belongs_to_the_hunk_it_was_cut_from() {
    let chunks = |patch: &str| match parse_patch(patch).unwrap().hunks.as_slice() {
        [Hunk::UpdateFile { chunks, .. }] => chunks.clone(),
        other => panic!("one updated file: {other:?}"),
    };
    let patch = "*** Begin Patch\n*** Update File: a.txt\n-a\n+A\n-b\n+B\n-c\n@@\n d\n-e\n@@\n-f\n+F\n-g\n*** End Patch";
    let pieces = chunks(&split_change_groups(patch).unwrap());
    let mut rest = pieces.as_slice();
    let counts: Vec<usize> = chunks(patch)
        .iter()
        .map(|chunk| {
            let count = piece_count(chunk, rest);
            rest = &rest[count..];
            count
        })
        .collect();
    assert_eq!(counts, [3, 1, 2]);
    assert!(rest.is_empty());
}
