use super::*;
use crate::apply_patch;
use codex_exec_server::LOCAL_FS;
use codex_utils_path_uri::PathUri;
use pretty_assertions::assert_eq;
use std::fs;
use std::path::Path;
use tempfile::tempdir;

/// The files and patches below are the ones of the bench attempt named in the module docs.
const MONEY_PY: &str = r#""""Money: amounts are whole cents everywhere; this turns them into text for people."""

DEFAULT_CURRENCY = "USD"


def format_price(cents: int) -> str:
    """Render an amount of cents, e.g. 1234 -> "$12.34"."""
    sign = "-" if cents < 0 else ""
    cents = abs(cents)
    return f"{sign}${cents // 100}.{cents % 100:02d}"
"#;

const SHIPPING_PY: &str = r#"from shop import money
from shop.money import format_price


def quote(grams: int) -> str:
    """Shipping is always quoted in the shop's own currency."""
    cents = 0 if grams <= 0 else 300 + 120 * ((grams + 999) // 1000)
    return "Shipping: " + format_price(cents)
"#;

/// Applies `patch` in `dir`; the error is what the model would be shown.
async fn apply(dir: &Path, patch: &str) -> Result<(), String> {
    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    let result = apply_patch(
        patch,
        &PathUri::from_host_native_path(dir).expect("absolute test path"),
        &mut stdout,
        &mut stderr,
        LOCAL_FS.as_ref(),
        /*sandbox*/ None,
    )
    .await;
    match result {
        Ok(_) => Ok(()),
        Err(_) => Err(String::from_utf8_lossy(&stderr).into_owned()),
    }
}

fn lines(text: &str) -> Vec<String> {
    text.lines().map(str::to_string).collect()
}

#[tokio::test]
async fn a_header_that_repeats_the_line_it_changes_is_a_label() {
    let dir = tempdir().unwrap();
    fs::write(dir.path().join("money.py"), MONEY_PY).unwrap();
    let patch = r#"*** Begin Patch
*** Update File: money.py
@@ def format_price(cents: int) -> str:
-def format_price(cents: int) -> str:
-    """Render an amount of cents, e.g. 1234 -> "$12.34"."""
+def format_price(cents: int, *, currency: str) -> str:
+    """Render an amount of cents, e.g. 1234 -> "12.34 EUR"."""
     sign = "-" if cents < 0 else ""
     cents = abs(cents)
-    return f"{sign}${cents // 100}.{cents % 100:02d}"
+    return f"{sign}{cents // 100}.{cents % 100:02d} {currency}"
*** End Patch"#;

    assert_eq!(apply(dir.path(), patch).await, Ok(()));
    let expected = MONEY_PY
        .replace(
            "def format_price(cents: int) -> str:",
            "def format_price(cents: int, *, currency: str) -> str:",
        )
        .replace(r#"1234 -> "$12.34"."#, r#"1234 -> "12.34 EUR"."#)
        .replace(
            r#"f"{sign}${cents // 100}.{cents % 100:02d}""#,
            r#"f"{sign}{cents // 100}.{cents % 100:02d} {currency}""#,
        );
    assert_eq!(
        fs::read_to_string(dir.path().join("money.py")).unwrap(),
        expected
    );
}

#[tokio::test]
async fn a_header_below_the_change_is_a_label() {
    let dir = tempdir().unwrap();
    fs::write(dir.path().join("shipping.py"), SHIPPING_PY).unwrap();
    // Both hunks are headed by the function; the first changes the import above it.
    let patch = r#"*** Begin Patch
*** Update File: shipping.py
@@ def quote(grams: int) -> str:
-from shop.money import format_price
+from shop.money import DEFAULT_CURRENCY, format_price
@@ def quote(grams: int) -> str:
-    return "Shipping: " + format_price(cents)
+    return "Shipping: " + format_price(cents, currency=DEFAULT_CURRENCY)
*** End Patch"#;

    assert_eq!(apply(dir.path(), patch).await, Ok(()));
    let expected = SHIPPING_PY
        .replace(
            "from shop.money import format_price",
            "from shop.money import DEFAULT_CURRENCY, format_price",
        )
        .replace(
            "format_price(cents)",
            "format_price(cents, currency=DEFAULT_CURRENCY)",
        );
    assert_eq!(
        fs::read_to_string(dir.path().join("shipping.py")).unwrap(),
        expected
    );
}

#[tokio::test]
async fn lines_found_below_the_header_are_still_the_ones_changed() {
    // The grammar's own reading comes first: `x` below the header, not the header's `x`.
    let dir = tempdir().unwrap();
    fs::write(dir.path().join("f.txt"), "x\na\nx\nb\n").unwrap();
    let patch = "*** Begin Patch\n*** Update File: f.txt\n@@ x\n-x\n+y\n*** End Patch";

    assert_eq!(apply(dir.path(), patch).await, Ok(()));
    assert_eq!(
        fs::read_to_string(dir.path().join("f.txt")).unwrap(),
        "x\na\ny\nb\n"
    );
}

#[tokio::test]
async fn two_candidates_above_the_header_are_not_guessed_between() {
    let dir = tempdir().unwrap();
    let original = "total = 1\nprint(total)\ntotal = 1\ndef report():\n    pass\n";
    fs::write(dir.path().join("f.py"), original).unwrap();
    let patch =
        "*** Begin Patch\n*** Update File: f.py\n@@ def report():\n-total = 1\n+total = 2\n*** End Patch";

    let error = apply(dir.path(), patch).await.unwrap_err();
    assert!(
        error.contains("Failed to find expected lines in") && error.contains("hint: these lines are at line 1, above line 5"),
        "{error}"
    );
    assert_eq!(fs::read_to_string(dir.path().join("f.py")).unwrap(), original);
}

#[test]
fn the_place_must_be_at_or_above_the_header_and_the_only_one() {
    let file = lines("a\nb\nheader\nc\n");
    let b = lines("b");
    assert_eq!(at_or_above_context(&file, &b, 0, 3), Some(1));
    assert_eq!(at_or_above_context(&file, &lines("header"), 0, 3), Some(2));
    // Below the header is the grammar's own search, which has already failed.
    assert_eq!(at_or_above_context(&file, &lines("c"), 0, 3), None);
    // Above the hunk before this one: hunks never go back.
    assert_eq!(at_or_above_context(&file, &lines("a"), 1, 3), None);
    assert_eq!(at_or_above_context(&lines("b\nb\nheader\n"), &b, 0, 3), None);
    assert_eq!(at_or_above_context(&file, &[], 0, 3), None);
}

#[tokio::test]
async fn a_line_that_is_not_in_the_file_is_named_with_the_closest_one() {
    let dir = tempdir().unwrap();
    fs::write(dir.path().join("money.py"), MONEY_PY).unwrap();
    // The model remembers the signature without its return type.
    let patch = r#"*** Begin Patch
*** Update File: money.py
@@
-def format_price(cents: int):
+def format_price(cents: int, *, currency: str):
     sign = "-" if cents < 0 else ""
*** End Patch"#;

    let error = apply(dir.path(), patch).await.unwrap_err();
    assert!(
        error.ends_with(
            "hint: this line is not in the file: `def format_price(cents: int):`; the closest is line 6: `def format_price(cents: int) -> str:`\n"
        ),
        "{error}"
    );
    assert_eq!(
        fs::read_to_string(dir.path().join("money.py")).unwrap(),
        MONEY_PY
    );
}

#[test]
fn the_hint_names_one_cause() {
    let file = lines("alpha = 1\nbeta = 2\ngamma = 3\n");
    // Each line is there, with one between them.
    assert_eq!(
        explain_miss(&file, &lines("alpha = 1\ngamma = 3"), 0),
        "\nhint: each of these lines is in the file, but not one after another in this order. Lines that are apart need a hunk each (start it with `@@`), or the lines between them as context."
    );
    // Nothing in the file starts like it: no closest line is offered.
    assert_eq!(
        explain_miss(&file, &lines("missing"), 0),
        "\nhint: this line is not in the file: `missing`"
    );
    // The block is there, above the start of the search.
    assert!(explain_miss(&file, &lines("alpha = 1\nbeta = 2"), 2).starts_with(
        "\nhint: these lines are at line 1, above line 3 where this hunk starts looking."
    ));
    assert_eq!(explain_miss(&file, &lines("\n\n"), 0), "");
}

#[test]
fn a_long_line_is_cut_in_the_hint() {
    let long = "x".repeat(400);
    let hint = explain_miss(&lines("short\n"), &[long], 0);
    assert_eq!(hint.chars().filter(|c| *c == 'x').count(), QUOTE_LIMIT);
    assert!(hint.ends_with("…`"), "{hint}");
}

/// `tests/suite/tool.rs` pins the whole text of two errors and is not compiled on Windows;
/// these are the same two patches, so the text is checked on every platform.
#[tokio::test]
async fn the_two_errors_whose_text_upstream_pins() {
    let dir = tempdir().unwrap();
    fs::write(dir.path().join("overlapping.txt"), "one\n").unwrap();
    let overlapping = "*** Begin Patch\n*** Update File: overlapping.txt\n@@\n-one\n+first\n@@\n-one\n+second\n*** End of File\n*** End Patch";
    let error = apply(dir.path(), overlapping).await.unwrap_err();
    assert!(
        error.starts_with("Failed to find expected lines in ")
            && error.ends_with(
                ":\none\nhint: these lines are at line 1, above line 2 where this hunk starts looking. Hunks apply from the top of the file down, and a `@@ <line>` header moves the start to just below that line; drop the header or put the hunks in file order.\n"
            ),
        "{error}"
    );

    fs::write(dir.path().join("modify.txt"), "line1\nline2\n").unwrap();
    let missing =
        "*** Begin Patch\n*** Update File: modify.txt\n@@\n-missing\n+changed\n*** End Patch";
    let error = apply(dir.path(), missing).await.unwrap_err();
    assert!(
        error.starts_with("Failed to find expected lines in ")
            && error.ends_with(":\nmissing\nhint: this line is not in the file: `missing`\n"),
        "{error}"
    );
}
