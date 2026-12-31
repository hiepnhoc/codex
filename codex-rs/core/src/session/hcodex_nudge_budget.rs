//! hcodex: how many times one turn may be asked to continue.
//!
//! A nudge (`hcodex_unfinished_turn_nudge` in `hcodex_nudge.rs`) costs one request, so a turn gets a
//! budget of them. The budget used to be five for the whole turn. The cross-harness bench
//! (25/12/2026, deepseek-3.2, 14 attempts) showed what that cuts off: the provider drops the
//! tool call behind a message about once every few steps ("Let me check `email/confirm.py`:"
//! arrives with 8 output tokens and nothing else), and it often takes two or three reminders
//! in a row before a call comes through (in all recorded runs: 7 stalls needed one, 9 needed
//! two, 4 needed three). All four attempts that reached five nudges had made 6 to 11 tool
//! calls in between, and three of them ended there, in the middle of the work, on a sentence
//! announcing the next step.
//!
//! So the count that says "reminding does not work" is the reminders in a row, and a tool
//! call starts it over. The count for the turn stays as a ceiling on the cost: without one, a
//! model that alternates one tool call with one dropped step would be kept going for as long
//! as it likes, where upstream would have ended the turn at the first stall.

/// Reminders in a row, with no tool call between them, before the turn is left to end.
const MAX_IN_A_ROW: u8 = 5;

/// Reminders in one turn, whatever happens between them. The bench attempts that stalled
/// most spent five reminders on 6 to 11 tool calls, so thirty covers a turn of some fifty.
const MAX_IN_A_TURN: u8 = 30;

#[derive(Debug, Default)]
pub(super) struct HcodexNudgeBudget {
    in_a_row: u8,
    in_turn: u8,
}

impl HcodexNudgeBudget {
    /// The response carried the turn on by itself: a tool call, as a rule (mail or a steer
    /// arriving mid-response counts too). The reminders before it did their work.
    pub(super) fn went_on(&mut self) {
        self.in_a_row = 0;
    }

    pub(super) fn has_room(&self) -> bool {
        self.in_a_row < MAX_IN_A_ROW && self.in_turn < MAX_IN_A_TURN
    }

    /// No reminder has been sent in this turn yet.
    pub(super) fn untouched(&self) -> bool {
        self.in_turn == 0
    }

    pub(super) fn spend(&mut self) {
        self.in_a_row = self.in_a_row.saturating_add(1);
        self.in_turn = self.in_turn.saturating_add(1);
    }
}

#[cfg(test)]
#[path = "hcodex_nudge_budget_tests.rs"]
mod hcodex_tests;
