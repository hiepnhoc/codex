use super::*;
use pretty_assertions::assert_eq;

/// Spends nudges until the budget has no room and returns how many it gave.
fn nudges_until_refused(budget: &mut HcodexNudgeBudget) -> u32 {
    let mut given = 0;
    while budget.has_room() {
        budget.spend();
        given += 1;
        assert!(given <= 1000, "the budget never runs out");
    }
    given
}

#[test]
fn reminders_that_get_no_tool_call_stop_after_five() {
    let mut budget = HcodexNudgeBudget::default();
    assert_eq!(nudges_until_refused(&mut budget), 5);
    // Nothing happened since, so there is still no room.
    assert!(!budget.has_room());
}

#[test]
fn a_tool_call_starts_the_count_in_a_row_over() {
    // The shape of the bench attempts that failed: a stall every step or two, each one
    // answered within three reminders. Twelve stalls is more than the old five for the turn.
    let mut budget = HcodexNudgeBudget::default();
    for stall in 0..12 {
        for reminder in 0..(stall % 3) + 1 {
            assert!(budget.has_room(), "stall {stall}, reminder {reminder}");
            budget.spend();
        }
        budget.went_on();
    }
    assert!(budget.has_room());
}

#[test]
fn a_tool_call_does_not_give_back_what_the_turn_has_spent() {
    let mut budget = HcodexNudgeBudget::default();
    let mut given = 0;
    while budget.has_room() {
        budget.spend();
        given += 1;
        // One tool call after every reminder: the count in a row never passes one.
        budget.went_on();
        assert!(given <= 1000, "the budget never runs out");
    }
    assert_eq!(given, 30);
    budget.went_on();
    assert!(!budget.has_room());
}

#[test]
fn four_reminders_in_a_row_leave_room_for_one_more() {
    let mut budget = HcodexNudgeBudget::default();
    for _ in 0..4 {
        budget.spend();
    }
    assert!(budget.has_room());
    budget.spend();
    assert!(!budget.has_room());
    budget.went_on();
    assert!(budget.has_room());
}
