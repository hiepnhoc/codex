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
    let patch = "*** Begin Patch\n*** Update File: f.py\n@@ def report():\n-total = 1\n+total = 2\n*** End Patch";

    let error = apply(dir.path(), patch).await.unwrap_err();
    assert!(
        error.contains("Failed to find expected lines in")
            && error.contains("hint: these lines are at line 1, above line 5"),
        "{error}"
    );
    assert_eq!(
        fs::read_to_string(dir.path().join("f.py")).unwrap(),
        original
    );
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
    assert_eq!(
        at_or_above_context(&lines("b\nb\nheader\n"), &b, 0, 3),
        None
    );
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
    assert!(
        explain_miss(&file, &lines("alpha = 1\nbeta = 2"), 2).starts_with(
            "\nhint: these lines are at line 1, above line 3 where this hunk starts looking."
        )
    );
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

const CART_PY: &str = r#"from shop.money import format_price


class Cart:
    def __init__(self, currency: str):
        self.currency = currency
        self.lines: list[tuple[str, int, int]] = []

    def total(self) -> int:
        return sum(unit * quantity for _, unit, quantity in self.lines)

    def summary(self) -> str:
        return f"{len(self.lines)} item(s), {format_price(self.total())}"
"#;

/// The first two files of the patch that was still refused on 24/12/2026 (see the module
/// docs): each header is the start of its line.
#[tokio::test]
async fn a_header_that_is_the_start_of_its_line_is_that_line() {
    let dir = tempdir().unwrap();
    fs::write(dir.path().join("money.py"), MONEY_PY).unwrap();
    fs::write(dir.path().join("cart.py"), CART_PY).unwrap();
    let patch = r#"*** Begin Patch
*** Update File: money.py
@@ def format_price(
-def format_price(cents: int) -> str:
-    """Render an amount of cents, e.g. 1234 -> "$12.34"."""
+def format_price(cents: int, *, currency: str) -> str:
+    """Render an amount of cents in a currency, e.g. 1234 EUR -> "12.34 EUR"."""
     sign = "-" if cents < 0 else ""
     cents = abs(cents)
-    return f"{sign}${cents // 100}.{cents % 100:02d}"
+    return f"{sign}{cents // 100}.{cents % 100:02d} {currency}"
*** Update File: cart.py
@@ def summary(self)
-        return f"{len(self.lines)} item(s), {format_price(self.total())}"
+        return f"{len(self.lines)} item(s), {format_price(self.total(), currency=self.currency)}"
*** End Patch"#;

    assert_eq!(apply(dir.path(), patch).await, Ok(()));
    let expected_money = MONEY_PY
        .replace(
            "def format_price(cents: int) -> str:",
            "def format_price(cents: int, *, currency: str) -> str:",
        )
        .replace(
            r#"Render an amount of cents, e.g. 1234 -> "$12.34"."#,
            r#"Render an amount of cents in a currency, e.g. 1234 EUR -> "12.34 EUR"."#,
        )
        .replace(
            r#"f"{sign}${cents // 100}.{cents % 100:02d}""#,
            r#"f"{sign}{cents // 100}.{cents % 100:02d} {currency}""#,
        );
    assert_eq!(
        fs::read_to_string(dir.path().join("money.py")).unwrap(),
        expected_money
    );
    assert_eq!(
        fs::read_to_string(dir.path().join("cart.py")).unwrap(),
        CART_PY.replace(
            "format_price(self.total())",
            "format_price(self.total(), currency=self.currency)"
        )
    );
}

#[tokio::test]
async fn a_header_that_is_the_start_of_two_lines_is_not_guessed_between() {
    let dir = tempdir().unwrap();
    let original = "def total(a):\n    return a\ndef total(a, b):\n    return a\n";
    fs::write(dir.path().join("f.py"), original).unwrap();
    let patch = "*** Begin Patch\n*** Update File: f.py\n@@ def total(\n-    return a\n+    return a + b\n*** End Patch";

    let error = apply(dir.path(), patch).await.unwrap_err();
    assert!(
        error.starts_with("Failed to find context 'def total(' in ")
            && error.contains("\nhint: 2 lines have this text (lines 1, 3)"),
        "{error}"
    );
    assert_eq!(
        fs::read_to_string(dir.path().join("f.py")).unwrap(),
        original
    );
}

#[tokio::test]
async fn a_line_equal_to_the_header_comes_before_a_line_that_starts_with_it() {
    // The grammar's own reading comes first: the header is the whole of line 3.
    let dir = tempdir().unwrap();
    fs::write(dir.path().join("f.txt"), "item one\nx\nitem\nx\n").unwrap();
    let patch = "*** Begin Patch\n*** Update File: f.txt\n@@ item\n-x\n+y\n*** End Patch";

    assert_eq!(apply(dir.path(), patch).await, Ok(()));
    assert_eq!(
        fs::read_to_string(dir.path().join("f.txt")).unwrap(),
        "item one\nx\nitem\ny\n"
    );
}

#[test]
fn the_line_a_partial_header_means() {
    let file = lines(
        "class Cart:\n    def total(self) -> int:\n    def summary(self) -> str:\nprint(cart.summary())  # class Cart\n",
    );
    // The start of one line, whatever its indentation.
    assert_eq!(context_by_part(&file, "def summary(self)", 0), Some(2));
    // Not the start of any line, and in one line only.
    assert_eq!(context_by_part(&file, "total(self)", 0), Some(1));
    // The start of one line wins over being somewhere in another.
    assert_eq!(context_by_part(&file, "class", 0), Some(0));
    // The start of two lines.
    assert_eq!(context_by_part(&file, "def ", 0), None);
    // In two lines, the start of none.
    assert_eq!(context_by_part(&file, "summary(", 0), None);
    // Only lines from where the hunk may start count.
    assert_eq!(context_by_part(&file, "def ", 2), Some(2));
    assert_eq!(context_by_part(&file, "class Cart:", 1), None);
    assert_eq!(context_by_part(&file, "   ", 0), None);
    assert_eq!(context_by_part(&file, "def refund(", 0), None);
}

#[test]
fn the_hint_for_a_header_names_one_cause() {
    let file = lines(
        "def total(a):\n    return a\ndef total(a, b):\n    return a\ndef summary(self) -> str:\n",
    );
    assert_eq!(
        explain_context_miss(&file, "def total(", 0),
        "\nhint: 2 lines have this text (lines 1, 3), and a `@@` header has to single out one. Write that line in full, or drop the header and give the lines around the change as context."
    );
    assert_eq!(
        explain_context_miss(&file, "def summary(", 5),
        "\nhint: line 5 has this text, above line 6 where this hunk starts looking. Hunks apply from the top of the file down; put the hunks in file order."
    );
    assert_eq!(
        explain_context_miss(&file, "def summary(self) -> int:", 0),
        "\nhint: no line of the file has this text; the closest is line 5: `def summary(self) -> str:`. A `@@` header is optional: copy a line of the file into it, or drop it."
    );
    assert_eq!(
        explain_context_miss(&file, "class Cart:", 0),
        "\nhint: no line of the file has this text. A `@@` header is optional: copy a line of the file into it, or drop it."
    );
    assert_eq!(explain_context_miss(&file, "  ", 0), "");

    let many = lines("x = 1\nx = 2\nx = 3\nx = 4\nx = 5\nx = 6\nx = 7\n");
    assert!(
        explain_context_miss(&many, "x = ", 0)
            .starts_with("\nhint: 7 lines have this text (lines 1, 2, 3, 4, 5, …), and"),
        "{}",
        explain_context_miss(&many, "x = ", 0)
    );
}

/// The bench of 27/12/2026 (minimax-m2.5, task `rename-config-key`): the line to replace is in
/// the header, the hunk has only the new one. It was put under `raise`, with "Success".
const CLIENT_PY: &str =
    "def call(settings):\n    if attempts > settings.max_retries:\n        raise\n";

#[tokio::test]
async fn new_lines_alone_under_a_header_are_refused_with_the_ways_to_write_it() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("client.py");
    // The whole line, the start of it, and a line with nothing below it.
    for (header, number) in [
        ("    if attempts > settings.max_retries:", 2),
        ("if attempts > settings.max_retries:", 2),
        ("if attempts >", 2),
        ("raise", 3),
    ] {
        fs::write(&path, CLIENT_PY).unwrap();
        let patch = format!(
            "*** Begin Patch\n*** Update File: client.py\n@@ {header}\n+    if attempts > settings.retry_limit:\n*** End Patch"
        );
        let error = apply(dir.path(), &patch).await.unwrap_err();
        assert!(
            error.starts_with(&format!("Failed to place the new lines under '@@ {header}' in "))
                && error.contains(&format!(
                    "\nhint: a `@@` header only names line {number}, it does not change it, and this hunk has only `+` lines. To replace line {number}, write it as a `-` line above them. To keep it and add them below it, write it as a line that starts with a space. To add them at the end of the file, write `*** End of File` after them."
                )),
            "{header}: {error}"
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), CLIENT_PY, "{header}");
    }
}

#[tokio::test]
async fn each_way_named_in_the_hint_applies() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("client.py");
    let old = "    if attempts > settings.max_retries:\n";
    let new = "    if attempts > settings.retry_limit:\n";
    for (hunk, expected) in [
        // To replace the line.
        (
            format!("@@ if attempts > settings.max_retries:\n-{old}+{new}"),
            CLIENT_PY.replace(old, new),
        ),
        // To add below it.
        (
            format!("@@ if attempts > settings.max_retries:\n {old}+{new}"),
            CLIENT_PY.replace(old, &format!("{old}{new}")),
        ),
        // To add at the end of the file, under a header that is a line or a part of one.
        (
            format!("@@ def call(settings):\n+{new}*** End of File\n"),
            format!("{CLIENT_PY}{new}"),
        ),
        (
            format!("@@ def call(\n+{new}*** End of File\n"),
            format!("{CLIENT_PY}{new}"),
        ),
        // No header names a line here: the grammar's own way to append.
        (format!("@@\n+{new}"), format!("{CLIENT_PY}{new}")),
    ] {
        fs::write(&path, CLIENT_PY).unwrap();
        let patch = format!("*** Begin Patch\n*** Update File: client.py\n{hunk}*** End Patch");
        assert_eq!(apply(dir.path(), &patch).await, Ok(()), "{hunk}");
        assert_eq!(fs::read_to_string(&path).unwrap(), expected, "{hunk}");
    }
}

#[tokio::test]
async fn a_hunk_that_could_not_be_placed_keeps_the_others_from_applying() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("client.py");
    fs::write(&path, CLIENT_PY).unwrap();
    let patch = "*** Begin Patch\n*** Update File: client.py\n@@\n-def call(settings):\n+def call(settings, attempts):\n@@ raise\n+        raise TransientError\n*** End Patch";

    let error = apply(dir.path(), patch).await.unwrap_err();
    assert!(error.contains("only names line 3"), "{error}");
    assert_eq!(fs::read_to_string(&path).unwrap(), CLIENT_PY);
}

#[tokio::test]
async fn a_blank_line_removed_above_the_header_goes_too() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("f.py");
    fs::write(&path, "import a\n\ndef f():\n    pass\n").unwrap();
    let patch = "*** Begin Patch\n*** Update File: f.py\n@@ def f():\n-import a\n-\n+import b\n*** End Patch";

    assert_eq!(apply(dir.path(), patch).await, Ok(()));
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "import b\ndef f():\n    pass\n"
    );
}

#[tokio::test]
async fn a_change_above_the_header_keeps_the_line_endings_of_the_file() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("f.py");
    let patch =
        "*** Begin Patch\n*** Update File: f.py\n@@ def f(\n-import a\n+import b\n*** End Patch";

    fs::write(&path, "import a\r\n\r\ndef f():\r\n    pass\r\n").unwrap();
    assert_eq!(apply(dir.path(), patch).await, Ok(()));
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "import b\r\n\r\ndef f():\r\n    pass\r\n"
    );

    // A last line without a newline gets one, as every update does.
    fs::write(&path, "import a\n\ndef f():\n    pass").unwrap();
    assert_eq!(apply(dir.path(), patch).await, Ok(()));
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "import b\n\ndef f():\n    pass\n"
    );
}

#[test]
fn lines_that_are_together_are_not_said_to_be_apart() {
    let file = lines("a\nb\n\nc\nd\n");
    // `*** End of File` after lines that are not the last ones.
    assert_eq!(
        explain_miss(&file, &lines("a\nb"), 0),
        "\nhint: these lines are at line 1, but not at the end of the file, where `*** End of File` puts this hunk; drop that line."
    );
    // A blank line around them that the file does not have.
    assert_eq!(
        explain_miss(&file, &lines("\na\nb"), 0),
        "\nhint: these lines are at line 1, but not with the blank line this hunk has before or after them; copy the blank lines as they are in the file."
    );
    // A blank line left out between them.
    assert_eq!(
        explain_miss(&file, &lines("b\nc"), 0),
        "\nhint: these lines are at line 2, but the blank lines between them are not the same there. Copy the blank lines as they are in the file."
    );
}

#[test]
fn places_counts_equal_lines_alone_when_there_are_any() {
    let file = lines("x\n  x\ny\nx\n");
    assert_eq!(places(&file, &lines("x"), 0), [0, 3]);
    assert_eq!(places(&file, &lines("x"), 1), [3]);
    // No line is equal to it, so all that differ by their indentation count.
    assert_eq!(places(&file, &lines("    x"), 0), [0, 1, 3]);
    assert_eq!(places(&file, &lines("z"), 0), [0usize; 0]);
    let many = lines(&"x\n".repeat(9));
    let found = places(&many, &lines("x"), 0);
    assert_eq!(found.len(), NUMBER_LIMIT + 1);
    assert!(explain_many_places(&lines("x"), &found).contains("(lines 1, 2, 3, 4, 5, …)"));
}
