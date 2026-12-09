use super::normalize_apply_patch_input;
use super::unchanged_update_message;
use pretty_assertions::assert_eq;

#[test]
fn a_valid_apply_patch_is_left_alone() {
    let patch = "*** Begin Patch\n*** Update File: a.py\n@@ def f():\n-    return 1\n+    return 2\n*** End Patch\n";
    assert_eq!(normalize_apply_patch_input(patch), patch);
    let parsed = codex_apply_patch::parse_patch(patch).expect("parses");
    assert_eq!(parsed.hunks.len(), 1);
}

#[test]
fn a_unified_diff_becomes_an_apply_patch() {
    let diff = "diff --git a/pricing.py b/pricing.py\nindex 1..2 100644\n--- a/pricing.py\n+++ b/pricing.py\n@@ -7,7 +7,7 @@ def bill(units: int) -> float:\n     if units <= 0:\n         return 0.0\n-    billable = units - 1\n+    billable = units\n     return billable * 2.0\n";
    let fixed = normalize_apply_patch_input(diff);
    assert_eq!(
        fixed,
        "*** Begin Patch\n*** Update File: pricing.py\n@@\n     if units <= 0:\n         return 0.0\n-    billable = units - 1\n+    billable = units\n     return billable * 2.0\n*** End Patch\n"
    );
    codex_apply_patch::parse_patch(&fixed).expect("the converted diff parses");
}

#[test]
fn a_unified_diff_can_add_and_delete_files() {
    let diff = "--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1,2 @@\n+hello\n+world\n--- a/old.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-bye\n";
    let fixed = normalize_apply_patch_input(diff);
    assert_eq!(
        fixed,
        "*** Begin Patch\n*** Add File: new.txt\n+hello\n+world\n*** Delete File: old.txt\n*** End Patch\n"
    );
    let parsed = codex_apply_patch::parse_patch(&fixed).expect("parses");
    assert_eq!(parsed.hunks.len(), 2);
}

#[test]
fn line_ranges_inside_an_apply_patch_are_dropped() {
    let patch = "*** Begin Patch\n*** Update File: durations.py\n@@ -5,7 +5,31 @@\n-    raise NotImplementedError\n+    return 1\n*** End Patch\n";
    let fixed = normalize_apply_patch_input(patch);
    assert_eq!(
        fixed,
        "*** Begin Patch\n*** Update File: durations.py\n@@\n-    raise NotImplementedError\n+    return 1\n*** End Patch\n"
    );
    codex_apply_patch::parse_patch(&fixed).expect("parses");
}

#[test]
fn missing_begin_and_end_lines_and_a_code_fence_are_repaired() {
    let patch = "```patch\n*** Update File: a.py\n@@ def f():\n-    return 1\n+    return 2\n```\n";
    assert_eq!(
        normalize_apply_patch_input(patch),
        "*** Begin Patch\n*** Update File: a.py\n@@ def f():\n-    return 1\n+    return 2\n*** End Patch\n"
    );
    let no_end = "*** Begin Patch\n*** Add File: x.txt\n+one\n";
    assert_eq!(
        normalize_apply_patch_input(no_end),
        "*** Begin Patch\n*** Add File: x.txt\n+one\n*** End Patch\n"
    );
}

#[test]
fn text_that_is_not_a_patch_at_all_is_passed_through_for_the_real_error() {
    assert_eq!(
        normalize_apply_patch_input("please edit the file"),
        "please edit the file"
    );
    assert_eq!(normalize_apply_patch_input(""), "");
}

#[test]
fn a_valid_patch_inside_a_fence_or_between_sentences_comes_out_bare() {
    let patch = "*** Begin Patch\n*** Update File: a.py\n@@\n-x = 1\n+x = 2\n*** End Patch\n";
    for wrapped in [
        format!("```\n{patch}```"),
        format!("```diff\n{patch}```\n"),
        format!("Here is the fix:\n{patch}Done, this fixes it."),
    ] {
        let fixed = normalize_apply_patch_input(&wrapped);
        assert_eq!(fixed, patch, "{wrapped}");
        codex_apply_patch::parse_patch(&fixed).expect("parses");
    }
}

#[test]
fn a_removed_or_added_line_that_looks_like_a_file_header_stays_a_line() {
    // `--- old note` removes the SQL comment `-- old note`; `+++i;` adds `++i;`.
    let diff =
        "--- a/q.sql\n+++ b/q.sql\n@@ -1,3 +1,3 @@\n SELECT 1;\n--- old note\n+++i;\n SELECT 2;\n";
    let fixed = normalize_apply_patch_input(diff);
    assert_eq!(
        fixed,
        "*** Begin Patch\n*** Update File: q.sql\n@@\n SELECT 1;\n--- old note\n+++i;\n SELECT 2;\n*** End Patch\n"
    );
    let parsed = codex_apply_patch::parse_patch(&fixed).expect("parses");
    assert_eq!(parsed.hunks.len(), 1);
}

#[test]
fn an_update_with_only_context_lines_is_reported_as_changing_nothing() {
    // deepseek-3.2, bench 08/12/2026: the function written again, no `-`/`+` line.
    let patch = "*** Begin Patch\n*** Update File: pricing.py\n@@ def bill(units):\n    if units < 0:\n        raise ValueError(\"units must be >= 0\")\n\n    billable = units - 1\n*** End Patch\n";
    let message = unchanged_update_message(patch).expect("changes nothing");
    assert!(
        message.starts_with(
            "apply_patch applied nothing: the Update hunk for `pricing.py` changes no line."
        ),
        "{message}"
    );
    assert!(
        message.contains("*** Update File: pricing.py\n@@\n-old line\n+new line\n*** End Patch"),
        "{message}"
    );
}

#[test]
fn removing_and_adding_the_same_line_is_reported_too() {
    let patch = "*** Begin Patch\n*** Update File: a.py\n@@\n-    return 1\n+    return 1\n*** Update File: b.py\n@@\n-x = 1\n+x = 2\n*** End Patch\n";
    let message = unchanged_update_message(patch).expect("a.py is unchanged");
    assert!(message.contains("for `a.py` changes no line"), "{message}");
    assert!(!message.contains("b.py"), "{message}");
}

#[test]
fn a_patch_that_changes_something_is_not_reported() {
    for patch in [
        "*** Begin Patch\n*** Update File: a.py\n@@ def f():\n-    return 1\n+    return 2\n*** End Patch\n",
        "*** Begin Patch\n*** Update File: a.py\n@@\n     x = 1\n+    y = 2\n*** End Patch\n",
        "*** Begin Patch\n*** Update File: a.py\n*** Move to: b.py\n@@\n     x = 1\n*** End Patch\n",
        "*** Begin Patch\n*** Add File: new.txt\n+hello\n*** End Patch\n",
        "*** Begin Patch\n*** Delete File: old.txt\n*** End Patch\n",
        "not a patch at all",
    ] {
        assert_eq!(unchanged_update_message(patch), None, "{patch}");
    }
}
