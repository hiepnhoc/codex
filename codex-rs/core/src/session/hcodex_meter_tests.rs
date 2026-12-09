use std::time::Duration;

use pretty_assertions::assert_eq;

use super::group_thousands;
use super::meter_line;

#[test]
fn hcodex_meter_line_shows_step_context_and_time() {
    assert_eq!(
        meter_line(7, 41_200, Some(86_800), Duration::from_secs(384)),
        "[hcodex meter] step 7 | context 41,200 tokens used, 86,800 left | 6.4 min elapsed"
    );
}

#[test]
fn hcodex_meter_line_without_a_known_limit_gives_only_the_used_tokens() {
    assert_eq!(
        meter_line(1, 950, None, Duration::from_secs(18)),
        "[hcodex meter] step 1 | context 950 tokens used | 18 s elapsed"
    );
}

#[test]
fn hcodex_meter_line_never_shows_a_negative_number() {
    assert_eq!(
        meter_line(2, -5, Some(-1), Duration::from_secs(60)),
        "[hcodex meter] step 2 | context 0 tokens used, 0 left | 1.0 min elapsed"
    );
}

#[test]
fn hcodex_meter_groups_digits_in_threes() {
    for (value, expected) in [
        (0, "0"),
        (999, "999"),
        (1_000, "1,000"),
        (12_345, "12,345"),
        (123_456, "123,456"),
        (1_234_567, "1,234,567"),
    ] {
        assert_eq!(group_thousands(value), expected);
    }
}
