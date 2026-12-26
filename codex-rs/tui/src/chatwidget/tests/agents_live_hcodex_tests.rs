//! hcodex: where the live sub-agents block is drawn. What it says is tested in
//! `app/tests/agents_hcodex_tests.rs`.

use super::*;
use pretty_assertions::assert_eq;
use ratatui::text::Line;

fn block() -> Vec<Line<'static>> {
    vec![
        Line::from("  sub-agents"),
        Line::from(format!("  ● worker  $ {}", "x".repeat(200))),
    ]
}

#[tokio::test]
async fn the_block_brings_the_status_row_back_only_while_a_task_runs() {
    let (mut chat, _rx, _op_rx) = make_chatwidget_manual(/*model_override*/ None).await;

    // An agent that outlives the turn does not make the chat look busy.
    chat.set_agents_live_block(block());
    assert!(!chat.bottom_pane.status_indicator_visible());
    chat.set_agents_live_block(Vec::new());

    // Upstream hides the row once a reply is written; the block needs it while agents run.
    chat.bottom_pane.set_task_running(/*running*/ true);
    chat.bottom_pane.hide_status_indicator();
    chat.set_agents_live_block(block());
    assert!(chat.bottom_pane.status_indicator_visible());

    let shown = render_bottom_popup(&chat, /*width*/ 40);
    let lines: Vec<&str> = shown.lines().map(str::trim).collect();
    let header = lines
        .iter()
        .position(|line| *line == "sub-agents")
        .unwrap_or_else(|| panic!("no block in:\n{shown}"));
    // One row per line of the block, cut to the width instead of wrapped.
    let row = lines[header + 1];
    assert!(row.starts_with("● worker  $ xxx"), "{shown}");
    assert!(row.ends_with('…'), "{shown}");
    assert_eq!(shown.matches("xxx…").count(), 1, "{shown}");
    assert!(!lines[header + 2].contains("xxx"), "{shown}");

    chat.set_agents_live_block(Vec::new());
    let shown = render_bottom_popup(&chat, /*width*/ 40);
    assert!(!shown.contains("sub-agents"), "{shown}");
}
