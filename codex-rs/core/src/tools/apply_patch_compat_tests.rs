use super::normalize_apply_patch_input;
use super::unchanged_update_message;
use super::unplaced_insertion_message;
use super::unprefixed_new_line_message;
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

#[test]
fn a_rename_in_a_unified_diff_becomes_a_move() {
    let diff = "--- a/old.py\n+++ b/new.py\n@@ -1 +1 @@\n-x\n+y\n";
    let fixed = normalize_apply_patch_input(diff);
    assert_eq!(
        fixed,
        "*** Begin Patch\n*** Update File: old.py\n*** Move to: new.py\n@@\n-x\n+y\n*** End Patch\n"
    );
    let parsed = codex_apply_patch::parse_patch(&fixed).expect("parses");
    assert!(matches!(
        &parsed.hunks[..],
        [codex_apply_patch::Hunk::UpdateFile { move_path: Some(to), .. }] if to.ends_with("new.py")
    ));
}

#[test]
fn windows_line_endings_in_a_unified_diff_do_not_survive_into_the_patch() {
    let diff = "--- a/a.py\r\n+++ b/a.py\r\n@@ -1,2 +1,2 @@\r\n keep\r\n-x\r\n+y\r\n";
    let fixed = normalize_apply_patch_input(diff);
    assert!(!fixed.contains('\r'), "{fixed:?}");
    assert_eq!(
        fixed,
        "*** Begin Patch\n*** Update File: a.py\n@@\n keep\n-x\n+y\n*** End Patch\n"
    );
    codex_apply_patch::parse_patch(&fixed).expect("parses");
}

#[test]
fn several_files_in_one_unified_diff_become_several_hunks() {
    let diff = "diff --git a/a.py b/a.py\nindex 1..2 100644\n--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n-a\n+A\ndiff --git a/b.py b/b.py\n--- a/b.py\n+++ b/b.py\n@@ -3,2 +3,2 @@ def f():\n ctx\n-b\n+B\n";
    let fixed = normalize_apply_patch_input(diff);
    let parsed = codex_apply_patch::parse_patch(&fixed).expect("parses");
    assert_eq!(parsed.hunks.len(), 2);
    assert!(!fixed.contains("diff --git"));
    assert!(!fixed.contains("index "));
    assert!(!fixed.contains("@@ -"));
}

#[test]
fn a_sentence_between_the_hunks_of_a_unified_diff_is_dropped() {
    let diff = "--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n-a\n+A\nAnd now the second file:\n--- a/b.py\n+++ b/b.py\n@@ -1 +1 @@\n-b\n+B\n";
    let fixed = normalize_apply_patch_input(diff);
    assert!(!fixed.contains("And now"), "{fixed}");
    assert_eq!(
        codex_apply_patch::parse_patch(&fixed)
            .expect("parses")
            .hunks
            .len(),
        2
    );
}

#[test]
fn a_blank_line_inside_a_unified_hunk_is_an_empty_context_line() {
    let diff = "--- a/a.py\n+++ b/a.py\n@@ -1,3 +1,3 @@\n first\n\n-x\n+y\n";
    let fixed = normalize_apply_patch_input(diff);
    assert_eq!(
        fixed,
        "*** Begin Patch\n*** Update File: a.py\n@@\n first\n \n-x\n+y\n*** End Patch\n"
    );
}

#[test]
fn a_no_newline_marker_and_tab_separated_timestamps_are_ignored() {
    let diff = "--- a/a.py\t2026-12-06 10:00:00\n+++ b/a.py\t2026-12-06 10:00:01\n@@ -1 +1 @@\n-x\n+y\n\\ No newline at end of file\n";
    let fixed = normalize_apply_patch_input(diff);
    assert_eq!(
        fixed,
        "*** Begin Patch\n*** Update File: a.py\n@@\n-x\n+y\n*** End Patch\n"
    );
}

#[test]
fn a_fence_that_is_never_closed_is_still_unwrapped() {
    let patch = "```diff\n*** Begin Patch\n*** Add File: x.txt\n+one\n*** End Patch\n";
    let fixed = normalize_apply_patch_input(patch);
    assert_eq!(
        fixed,
        "*** Begin Patch\n*** Add File: x.txt\n+one\n*** End Patch\n"
    );
}

#[test]
fn an_at_at_line_that_carries_code_context_is_kept() {
    // `@@ -x @@` with something that is not a line range is apply_patch's own context form.
    let patch = "*** Begin Patch\n*** Update File: a.py\n@@ def f():\n-x\n+y\n*** End Patch\n";
    assert_eq!(normalize_apply_patch_input(patch), patch);
    let odd = "*** Begin Patch\n*** Update File: a.py\n@@ -not a range @@\n-x\n+y\n*** End Patch\n";
    assert_eq!(normalize_apply_patch_input(odd), odd);
}

#[test]
fn hunks_without_any_envelope_get_one_and_headerless_text_does_not() {
    assert_eq!(
        normalize_apply_patch_input("*** Delete File: gone.txt"),
        "*** Begin Patch\n*** Delete File: gone.txt\n*** End Patch\n"
    );
    // Diff-looking lines with no file header anywhere: the parser's own error is more useful.
    let headless = "@@ -1 +1 @@\n-x\n+y\n";
    assert_eq!(normalize_apply_patch_input(headless), headless);
}

#[test]
fn two_unchanged_update_hunks_are_both_named_and_the_example_uses_the_first() {
    let patch = "*** Begin Patch\n*** Update File: a.py\n@@\n def f():\n     return 1\n*** Update File: b.py\n@@\n x = 1\n*** End Patch\n";
    let message = unchanged_update_message(patch).expect("both hunks change nothing");
    assert!(message.contains("`a.py`, `b.py`"), "{message}");
    assert!(
        message.contains("*** Update File: a.py\n@@\n-old line\n+new line"),
        "{message}"
    );
    assert!(!message.contains("*** Update File: b.py"), "{message}");
}

#[test]
fn one_unchanged_hunk_among_real_changes_is_still_reported_alone() {
    let patch = "*** Begin Patch\n*** Update File: a.py\n@@\n-x\n+y\n*** Update File: b.py\n@@\n same\n*** Add File: c.txt\n+new\n*** End Patch\n";
    let message = unchanged_update_message(patch).expect("b.py changes nothing");
    assert!(message.contains("`b.py`"), "{message}");
    assert!(!message.contains("`a.py`"), "{message}");
}

#[test]
fn a_rename_without_edits_an_add_and_a_delete_are_real_changes() {
    for patch in [
        "*** Begin Patch\n*** Update File: a.py\n*** Move to: b.py\n@@\n same\n*** End Patch\n",
        "*** Begin Patch\n*** Add File: c.txt\n+new\n*** End Patch\n",
        "*** Begin Patch\n*** Delete File: c.txt\n*** End Patch\n",
    ] {
        assert_eq!(unchanged_update_message(patch), None, "{patch}");
    }
    // Text the parser rejects is not this check's business.
    assert_eq!(unchanged_update_message("not a patch"), None);
}

// Seen with deepseek-3.2 on 12/12/2026 (bench task rename-config-key), verbatim.
#[test]
fn a_context_line_at_column_zero_gets_its_space() {
    let patch = "*** Begin Patch\n*** Update File: config.json\n@@ {\n  \"base_url\": \"https://api.example.test\",\n  \"timeout_seconds\": 10,\n-  \"max_retries\": 3\n+  \"retry_limit\": 3\n}\n*** End Patch";
    assert!(codex_apply_patch::parse_patch(patch).is_err());
    let fixed = normalize_apply_patch_input(patch);
    assert_eq!(
        fixed,
        "*** Begin Patch\n*** Update File: config.json\n@@ {\n  \"base_url\": \"https://api.example.test\",\n  \"timeout_seconds\": 10,\n-  \"max_retries\": 3\n+  \"retry_limit\": 3\n }\n*** End Patch"
    );
    let parsed = codex_apply_patch::parse_patch(&fixed).expect("parses");
    assert_eq!(parsed.hunks.len(), 1);
    assert_eq!(unchanged_update_message(&fixed), None);
}

#[test]
fn the_same_patch_without_an_end_line_is_repaired_too() {
    let patch = "*** Begin Patch\n*** Update File: config.json\n@@ {\n-  \"max_retries\": 3\n+  \"retry_limit\": 3\n}";
    let fixed = normalize_apply_patch_input(patch);
    assert_eq!(
        fixed,
        "*** Begin Patch\n*** Update File: config.json\n@@ {\n-  \"max_retries\": 3\n+  \"retry_limit\": 3\n }\n*** End Patch\n"
    );
    codex_apply_patch::parse_patch(&fixed).expect("parses");
}

#[test]
fn a_function_written_again_without_prefixes_is_reported_as_changing_nothing() {
    // Before, this was "invalid hunk at line 5"; now the model is told what a context line is.
    let patch = "*** Begin Patch\n*** Update File: durations.py\n@@ import re\n\ndef parse_duration(text):\n    return 1\n*** End Patch\n";
    assert!(codex_apply_patch::parse_patch(patch).is_err());
    let fixed = normalize_apply_patch_input(patch);
    codex_apply_patch::parse_patch(&fixed).expect("parses");
    let message = unchanged_update_message(&fixed).expect("nothing changes");
    assert!(message.contains("durations.py"), "{message}");
}

#[test]
fn bare_lines_are_only_touched_inside_an_update_hunk() {
    // Added files keep the parser's own error for a line without `+`; markers stay markers.
    let add = "*** Begin Patch\n*** Add File: a.txt\n+one\ntwo\n*** End Patch\n";
    assert_eq!(normalize_apply_patch_input(add), add);

    let patch = "*** Begin Patch\n*** Update File: a.py\n*** Move to: b.py\n@@\n-x = 1\n+x = 2\nprint(x)\n*** End of File\n*** Add File: c.txt\n+c\n*** End Patch\n";
    assert_eq!(
        normalize_apply_patch_input(patch),
        "*** Begin Patch\n*** Update File: a.py\n*** Move to: b.py\n@@\n-x = 1\n+x = 2\n print(x)\n*** End of File\n*** Add File: c.txt\n+c\n*** End Patch\n"
    );
}

#[test]
fn windows_line_endings_and_a_no_newline_note_in_an_update_hunk() {
    let patch = "*** Begin Patch\r\n*** Update File: a.py\r\n@@\r\n-x = 1\r\n+x = 2\r\nprint(x)\r\n\\ No newline at end of file\r\n*** End Patch\r\n";
    let fixed = normalize_apply_patch_input(patch);
    assert_eq!(
        fixed,
        "*** Begin Patch\r\n*** Update File: a.py\r\n@@\r\n-x = 1\r\n+x = 2\r\n print(x)\r\n*** End Patch\n"
    );
}

const REFUSED: &str = "apply_patch applied nothing: the hunk `";

#[test]
fn a_context_line_without_its_space_stays_in_a_hunk_with_line_counts() {
    // Without `def b():` the hunk would match the first `return 1` of the file, in another function.
    let diff = "--- a/m.py\n+++ b/m.py\n@@ -5,2 +5,2 @@\ndef b():\n-    return 1\n+    return 2\n\nAnd that is the fix.\n";
    let fixed = normalize_apply_patch_input(diff);
    assert_eq!(
        fixed,
        "*** Begin Patch\n*** Update File: m.py\n@@\n def b():\n-    return 1\n+    return 2\n*** End Patch\n"
    );
    codex_apply_patch::parse_patch(&fixed).expect("parses");
}

#[test]
fn a_context_line_without_its_space_stays_when_the_hunk_goes_on_after_it() {
    // A bare `@@`, and one whose counts are too small, promise nothing; the lines below do.
    for header in ["@@", "@@ -1 +1 @@", "@@ def a():"] {
        let diff = format!(
            "--- a/m.py\n+++ b/m.py\n{header}\n-x = 1\n+x = 2\ndef b():\n-    return 1\n+    return 2\nThat was the first change, now the second:\n@@ -9 +9 @@\n-y\n+z\n"
        );
        let fixed = normalize_apply_patch_input(&diff);
        assert!(
            fixed.contains("+x = 2\n def b():\n-    return 1\n"),
            "{fixed}"
        );
        assert!(!fixed.contains("That was"), "{fixed}");
        codex_apply_patch::parse_patch(&fixed).expect("parses");
    }
}

#[test]
fn a_context_line_that_starts_with_index_is_not_taken_for_git_metadata() {
    let diff = "diff --git a/m.py b/m.py\nindex 1..2 100644\n--- a/m.py\n+++ b/m.py\n@@ -1,2 +1,2 @@\nindex = 0\n-x = 1\n+x = 2\n";
    assert_eq!(
        normalize_apply_patch_input(diff),
        "*** Begin Patch\n*** Update File: m.py\n@@\n index = 0\n-x = 1\n+x = 2\n*** End Patch\n"
    );
}

#[test]
fn a_blank_line_between_two_hunks_is_not_a_line_of_the_file() {
    let diff = "Here is the fix:\n\n--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n-a\n+A\n\n@@ -5 +5 @@\n-b\n+B\n\n--- a/b.py\n+++ b/b.py\n@@ -1 +1 @@\n-c\n+C\n";
    assert_eq!(
        normalize_apply_patch_input(diff),
        "*** Begin Patch\n*** Update File: a.py\n@@\n-a\n+A\n@@\n-b\n+B\n*** Update File: b.py\n@@\n-c\n+C\n*** End Patch\n"
    );
}

#[test]
fn new_lines_with_nothing_but_a_line_number_are_refused_with_a_hint() {
    for patch in [
        "--- a/a.py\n+++ b/a.py\n@@ -10,0 +11,2 @@\n+x = 1\n+y = 2\n",
        "--- a/a.py\n+++ b/a.py\n@@ -10,0 +11,2 @@ def f():\n+x = 1\n+y = 2\n",
        "*** Begin Patch\n*** Update File: a.py\n@@ -10,0 +11,2 @@\n+x = 1\n+y = 2\n*** End Patch\n",
        // A blank line is in the file many times, so it names no place either.
        "--- a/a.py\n+++ b/a.py\n@@ -10,1 +10,3 @@\n \n+x = 1\n+y = 2\n",
        // One hunk with a place does not vouch for the next one.
        "--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n-a\n+A\n@@ -10,0 +11 @@\n+x = 1\n",
    ] {
        let fixed = normalize_apply_patch_input(patch);
        let message = unplaced_insertion_message(&fixed).unwrap_or_default();
        assert!(message.starts_with(REFUSED), "{patch}\n{message}");
        assert!(message.contains("for `a.py` only adds lines"), "{message}");
        assert!(
            message.contains("*** Update File: a.py\n@@\n line that is already in the file\n"),
            "{message}"
        );
        // Normalizing twice must not turn the refused hunk into one that is accepted.
        assert_eq!(normalize_apply_patch_input(&fixed), fixed);
    }
}

#[test]
fn new_lines_that_name_their_place_are_not_refused() {
    for (patch, hunk) in [
        (
            "--- a/a.py\n+++ b/a.py\n@@ -10,1 +10,2 @@\n x = 1\n+y = 2\n",
            "@@\n x = 1\n+y = 2\n",
        ),
        (
            "*** Begin Patch\n*** Update File: a.py\n@@ -10,0 +11 @@\n+y = 2\n*** End of File\n*** End Patch\n",
            "@@\n+y = 2\n*** End of File\n",
        ),
        // apply_patch's own form: the model named a line of the file.
        (
            "*** Begin Patch\n*** Update File: a.py\n@@ def f():\n+y = 2\n*** End Patch\n",
            "@@ def f():\n+y = 2\n",
        ),
        (
            "--- /dev/null\n+++ b/a.py\n@@ -0,0 +1 @@\n+y = 2\n",
            "*** Add File: a.py\n+y = 2\n",
        ),
    ] {
        let fixed = normalize_apply_patch_input(patch);
        assert!(fixed.contains(hunk), "{fixed}");
        assert_eq!(unplaced_insertion_message(&fixed), None, "{patch}");
    }
    assert_eq!(unplaced_insertion_message("not a patch"), None);
}

#[test]
fn a_file_header_written_in_both_dialects_counts_once() {
    let one_hunk = "*** Begin Patch\n*** Update File: src/a.py\n@@\n keep\n-x\n+y\n*** End Patch\n";
    for headers in [
        "*** Update File: src/a.py\n--- a/src/a.py\n+++ b/src/a.py\n@@ -1,2 +1,2 @@\n",
        "*** Update File: src/a.py\n--- a/src/a.py\n+++ b/src/a.py\n@@\n",
        "*** Update File: src/a.py\n\n--- src/a.py\n+++ src/a.py\n@@ -1,2 +1,2 @@\n",
        "*** Update File: src/a.py\n--- a/work/src/a.py\n+++ b/work/src/a.py\n@@\n",
    ] {
        let patch = format!("*** Begin Patch\n{headers} keep\n-x\n+y\n*** End Patch\n");
        assert_eq!(normalize_apply_patch_input(&patch), one_hunk, "{patch}");
    }
    codex_apply_patch::parse_patch(one_hunk).expect("parses");

    let add = "*** Begin Patch\n*** Add File: b.py\n--- /dev/null\n+++ b/b.py\n@@ -0,0 +1 @@\n+x\n*** End Patch\n";
    assert_eq!(
        normalize_apply_patch_input(add),
        "*** Begin Patch\n*** Add File: b.py\n+x\n*** End Patch\n"
    );
}

#[test]
fn a_doubled_header_that_also_renames_keeps_the_new_name_once() {
    for header in [
        "*** Update File: old.py\n",
        "*** Update File: old.py\n*** Move to: new.py\n",
    ] {
        let patch = format!(
            "*** Begin Patch\n{header}--- a/old.py\n+++ b/new.py\n@@ -1 +1 @@\n-x\n+y\n*** End Patch\n"
        );
        assert_eq!(
            normalize_apply_patch_input(&patch),
            "*** Begin Patch\n*** Update File: old.py\n*** Move to: new.py\n@@\n-x\n+y\n*** End Patch\n"
        );
    }
}

#[test]
fn two_headers_for_two_files_are_both_kept() {
    let diff = "--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n-a\n+A\n--- a/lib/a.py\n+++ b/lib/a.py\n@@ -1 +1 @@\n-b\n+B\n";
    let fixed = normalize_apply_patch_input(diff);
    let parsed = codex_apply_patch::parse_patch(&fixed).expect("parses");
    assert_eq!(parsed.hunks.len(), 2);
}

#[test]
fn an_apply_patch_section_after_a_unified_new_file_is_not_lost() {
    let mixed = "--- /dev/null\n+++ b/new.py\n@@ -0,0 +1,3 @@\n+a\n\n+b\n*** Update File: old.py\n@@ -1 +1 @@\n-x\n+y\n";
    assert_eq!(
        normalize_apply_patch_input(mixed),
        "*** Begin Patch\n*** Add File: new.py\n+a\n+\n+b\n*** Update File: old.py\n@@\n-x\n+y\n*** End Patch\n"
    );
}

#[test]
fn a_new_file_with_an_unprefixed_line_is_left_to_the_parsers_error() {
    let diff = "--- /dev/null\n+++ b/new.py\n@@ -0,0 +1,2 @@\ndef f():\n+    return 1\n";
    let fixed = normalize_apply_patch_input(diff);
    assert!(fixed.contains("\ndef f():\n"), "{fixed}");
    assert!(codex_apply_patch::parse_patch(&fixed).is_err());
}

#[test]
fn a_fence_inside_an_added_file_is_not_the_fence_around_the_patch() {
    let patch = "*** Begin Patch\n*** Add File: README.md\n+# Title\n+```sh\n+run me\n+```\n+after the block\n+last line\n*** End Patch\n";
    let without_end = patch.trim_end_matches("*** End Patch\n");
    for wrapped in [
        // The outer fence is never closed: this once cut the file after `run me`.
        format!("```\n{without_end}"),
        format!("```\n{patch}"),
        format!("```\n{patch}```\n"),
        format!("```diff\n{without_end}```"),
        format!("```\n{patch}```\nThat adds the README."),
    ] {
        assert_eq!(normalize_apply_patch_input(&wrapped), patch, "{wrapped}");
    }
    // The file ends with its code block.
    let patch = "*** Begin Patch\n*** Add File: run.md\n+```sh\n+run me\n+```\n*** End Patch\n";
    for wrapped in [
        format!("```\n{patch}```"),
        format!("```\n{patch}"),
        format!("```\n{}", patch.trim_end_matches("*** End Patch\n")),
    ] {
        assert_eq!(normalize_apply_patch_input(&wrapped), patch, "{wrapped}");
    }
}

#[test]
fn a_bare_fence_with_more_of_the_patch_below_it_is_left_for_the_parser() {
    // The fence of the README's code block lost its `+`. Taken for the end of the text, the
    // file would be written without `after`.
    let inner = "*** Begin Patch\n*** Add File: README.md\n+# Title\n```\n+after\n*** End Patch\n";
    for wrapped in [format!("```\n{inner}"), format!("```\n{inner}```\n")] {
        let fixed = normalize_apply_patch_input(&wrapped);
        assert_eq!(fixed, inner, "{wrapped}");
        assert!(codex_apply_patch::parse_patch(&fixed).is_err());
    }
    // The same in a diff, where nothing marks the end.
    let diff = "```diff\n--- /dev/null\n+++ b/README.md\n@@\n+# Title\n```\n+after\n";
    let fixed = normalize_apply_patch_input(diff);
    assert!(fixed.contains("\n```\n+after\n"), "{fixed}");
    assert!(codex_apply_patch::parse_patch(&fixed).is_err());
}

#[test]
fn two_spellings_of_one_path_are_an_edit_and_not_a_rename() {
    // As a rename this was "write `./a.py`, then remove `a.py`": the file was gone.
    for (old, new) in [
        ("a.py", "./a.py"),
        ("./a.py", "a.py"),
        ("a/src/a.py", "b/./src/a.py"),
        ("a/src\\a.py", "b/src/a.py"),
    ] {
        let diff = format!("--- {old}\n+++ {new}\n@@ -1 +1 @@\n-x = 1\n+x = 2\n");
        let fixed = normalize_apply_patch_input(&diff);
        assert!(!fixed.contains("*** Move to: "), "{fixed}");
        let parsed = codex_apply_patch::parse_patch(&fixed).expect("parses");
        assert_eq!(parsed.hunks.len(), 1, "{fixed}");
    }
    assert_eq!(
        normalize_apply_patch_input("--- a.py\n+++ ./a.py\n@@ -1 +1 @@\n-x = 1\n+x = 2\n"),
        "*** Begin Patch\n*** Update File: ./a.py\n@@\n-x = 1\n+x = 2\n*** End Patch\n"
    );
    // A move to another spelling of the name, with nothing changed, changes nothing.
    let patch =
        "*** Begin Patch\n*** Update File: a.py\n*** Move to: ./a.py\n@@\n x = 1\n*** End Patch\n";
    assert!(unchanged_update_message(patch).is_some());
}

#[test]
fn a_new_file_with_an_unprefixed_line_between_its_lines_is_left_to_the_parsers_error() {
    // No counts on the `@@` line: `B = 2` was dropped and the file written without it.
    for diff in [
        "--- /dev/null\n+++ b/conf.py\n@@\n+A = 1\nB = 2\n+C = 3\n",
        "--- /dev/null\n+++ b/conf.py\n+A = 1\nB = 2\n+C = 3\n",
        "*** Add File: conf.py\n+A = 1\nB = 2\n+C = 3\n--- a/x.py\n+++ b/x.py\n@@\n-x\n+y\n",
    ] {
        let fixed = normalize_apply_patch_input(diff);
        assert!(fixed.contains("\n+A = 1\nB = 2\n+C = 3\n"), "{fixed}");
        assert!(codex_apply_patch::parse_patch(&fixed).is_err(), "{fixed}");
    }
    // A sentence after the last line of the file is still not part of it.
    for diff in [
        "--- /dev/null\n+++ b/conf.py\n@@\n+A = 1\nThat is the whole file.\n",
        "--- /dev/null\n+++ b/conf.py\n@@\n+A = 1\nNow the other file:\n--- a/x.py\n+++ b/x.py\n@@\n-x\n+y\n",
    ] {
        let fixed = normalize_apply_patch_input(diff);
        assert!(
            fixed.starts_with("*** Begin Patch\n*** Add File: conf.py\n+A = 1\n*** "),
            "{fixed}"
        );
        codex_apply_patch::parse_patch(&fixed).expect("parses");
    }
}

#[test]
fn a_file_named_only_by_its_diff_git_line_gets_a_header_of_its_own() {
    // Without one, the hunk for `b.py` was applied to `a.py`.
    let diff = "diff --git a/a.py b/a.py\n--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n-x = 1\n+x = 2\ndiff --git a/b.py b/b.py\nindex 1..2 100644\n@@ -1 +1 @@\n-y = 1\n+y = 2\n";
    assert_eq!(
        normalize_apply_patch_input(diff),
        "*** Begin Patch\n*** Update File: a.py\n@@\n-x = 1\n+x = 2\n*** Update File: b.py\n@@\n-y = 1\n+y = 2\n*** End Patch\n"
    );
    for (names, header) in [
        ("a/b.py b/b.py", "*** Update File: b.py\n@@\n"),
        (
            "a/my file.py b/my file.py",
            "*** Update File: my file.py\n@@\n",
        ),
        // The path itself has ` b/` in it.
        ("a/x b/y.py b/x b/y.py", "*** Update File: x b/y.py\n@@\n"),
        (
            "a/old.py b/new.py",
            "*** Update File: old.py\n*** Move to: new.py\n@@\n",
        ),
    ] {
        let diff = format!("diff --git {names}\n@@ -1 +1 @@\n-y = 1\n+y = 2\n");
        let fixed = normalize_apply_patch_input(&diff);
        assert_eq!(
            fixed,
            format!("*** Begin Patch\n{header}-y = 1\n+y = 2\n*** End Patch\n"),
            "{names}"
        );
    }
    // The usual form says the file twice; it is named once.
    let usual = "diff --git a/b.py b/b.py\n--- a/b.py\n+++ b/b.py\n@@ -1 +1 @@\n-y = 1\n+y = 2\n";
    assert_eq!(
        normalize_apply_patch_input(usual),
        "*** Begin Patch\n*** Update File: b.py\n@@\n-y = 1\n+y = 2\n*** End Patch\n"
    );
    let doubled = "*** Begin Patch\n*** Update File: b.py\ndiff --git a/b.py b/b.py\n@@ -1 +1 @@\n-y = 1\n+y = 2\n*** End Patch\n";
    assert_eq!(
        normalize_apply_patch_input(doubled),
        "*** Begin Patch\n*** Update File: b.py\n@@\n-y = 1\n+y = 2\n*** End Patch\n"
    );
}

#[test]
fn lines_added_to_nothing_are_told_how_a_new_file_is_written() {
    // `--- a/new.py` / `+++ b/new.py` for a file that is not there yet.
    let diff = "--- a/new.py\n+++ b/new.py\n@@ -0,0 +1,2 @@\n+a = 1\n+b = 2\n";
    let fixed = normalize_apply_patch_input(diff);
    let message = unplaced_insertion_message(&fixed).unwrap_or_default();
    assert!(message.starts_with(REFUSED), "{message}");
    assert!(
        message.ends_with(
            "\nIf `new.py` does not exist yet, write it as a new file: `*** Add File: new.py`, then every line of it with a `+` in front."
        ),
        "{message}"
    );
    // Any other line number is a place in a file that is there.
    let diff = "--- a/a.py\n+++ b/a.py\n@@ -10,0 +11,2 @@\n+x = 1\n+y = 2\n";
    let message =
        unplaced_insertion_message(&normalize_apply_patch_input(diff)).unwrap_or_default();
    assert!(message.starts_with(REFUSED), "{message}");
    assert!(!message.contains("does not exist yet"), "{message}");
}

#[test]
fn a_line_of_a_new_file_without_its_plus_is_named_in_the_answer() {
    for patch in [
        "--- /dev/null\n+++ b/conf.py\n@@\n+A = 1\nB = 2\n+C = 3\n",
        "*** Begin Patch\n*** Add File: conf.py\n+A = 1\nB = 2\n+C = 3\n*** End Patch\n",
    ] {
        let fixed = normalize_apply_patch_input(patch);
        let message = unprefixed_new_line_message(&fixed).unwrap_or_default();
        assert!(
            message.starts_with(
                "apply_patch applied nothing: under `*** Add File: conf.py` the line `B = 2` does not start with `+`."
            ),
            "{patch}\n{message}"
        );
    }
    // What the model often puts first in a new file, out of habit.
    let with_marker = "*** Begin Patch\n*** Add File: conf.py\n@@\n+A = 1\n*** End Patch\n";
    let message = unprefixed_new_line_message(with_marker).unwrap_or_default();
    assert!(
        message.contains("the line `@@` does not start with `+`"),
        "{message}"
    );

    for patch in [
        "*** Begin Patch\n*** Add File: conf.py\n+A = 1\n+B = 2\n*** End Patch\n",
        // Wrong, but not in a new file.
        "*** Begin Patch\n*** Update File: a.py\nnot a hunk\n",
        "*** Begin Patch\n*** Add File: conf.py\n+A = 1\n*** End Patch\nB = 2\n",
        "not a patch",
    ] {
        assert_eq!(unprefixed_new_line_message(patch), None, "{patch}");
    }
}
