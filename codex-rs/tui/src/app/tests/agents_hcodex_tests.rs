//! hcodex: the live sub-agents block under the status row, and the `/subagents` picker.

use super::*;
use crate::app::agent_picker::AGENT_PICKER_VIEW_ID;
use codex_app_server_protocol::CommandExecutionSource;
use codex_app_server_protocol::CommandExecutionStatus;
use codex_app_server_protocol::ItemCompletedNotification;
use pretty_assertions::assert_eq;

const HEADER: &str = "sub-agents · ⌥→ open · /subagents details";

/// An app showing `main` while its turn runs, so the status row is on screen.
async fn app_with_running_main() -> Result<(Box<App>, ThreadId)> {
    let mut app = Box::pin(make_test_app()).await;
    let main = ThreadId::new();
    app.enqueue_primary_thread_session(
        test_thread_session(main, test_path_buf("/tmp/project")),
        Vec::new(),
    )
    .await?;
    app.chat_widget.handle_server_notification(
        turn_started_notification(main, "main-turn"),
        /*replay_kind*/ None,
    );
    Ok((app, main))
}

/// A sub-agent with a turn running in the background.
async fn start_agent(app: &mut App, path: &str) -> Result<ThreadId> {
    let agent = ThreadId::new();
    app.ensure_thread_channel(agent)
        .store
        .lock()
        .await
        .set_session(
            test_thread_session(agent, test_path_buf("/tmp/project")),
            Vec::new(),
        );
    app.record_sub_agent_activity(SubAgentActivityDisplay {
        thread_id: agent,
        agent_path: path.to_string(),
        is_running_hint: true,
    });
    app.enqueue_thread_notification(agent, turn_started_notification(agent, "turn"))
        .await?;
    Ok(agent)
}

async fn says(app: &mut App, agent: ThreadId, text: &str) -> Result<()> {
    let message = ThreadItemPayload::AgentMessage {
        moderation: None,
        id: format!("message-{text}"),
        text: text.to_string(),
        phase: None,
        memory_citation: None,
        delivery: None,
        questions: None,
        file_environment: None,
        intelligent_ui: None,
    };
    app.enqueue_thread_notification(
        agent,
        ServerNotification::ItemCompleted(ItemCompletedNotification::new(
            agent.to_string(),
            "turn".to_string(),
            message,
            /*started_at_ms*/ None,
            /*completed_at_ms*/ 2,
        )),
    )
    .await
}

async fn runs_command(app: &mut App, agent: ThreadId, command: &str) -> Result<()> {
    let item = ThreadItemPayload::CommandExecution {
        id: format!("command-{command}"),
        command: command.to_string(),
        cwd: test_path_buf("/tmp/project").abs().into(),
        status: CommandExecutionStatus::InProgress,
        source: CommandExecutionSource::Agent,
        command_actions: Vec::new(),
        model_context: None,
        sandbox_type: None,
        executor_environment_id: None,
        process_id: None,
        plugin_id: None,
        script_path: None,
        aggregated_output: None,
        exit_code: None,
        duration_ms: None,
    };
    app.enqueue_thread_notification(
        agent,
        ServerNotification::ItemStarted(ItemStartedNotification::new(
            agent.to_string(),
            "turn".to_string(),
            item,
            /*started_at_ms*/ 0,
        )),
    )
    .await
}

async fn finishes(app: &mut App, agent: ThreadId) -> Result<()> {
    app.enqueue_thread_notification(
        agent,
        turn_completed_notification(agent, "turn", TurnStatus::Completed),
    )
    .await
}

fn screen(app: &App) -> String {
    render_bottom_popup(&app.chat_widget, /*width*/ 120)
}

/// The names in the picker from top to bottom.
fn picker_names(app: &mut App) -> Vec<String> {
    app.agent_picker_selection_view_params(/*selected*/ None)
        .items
        .into_iter()
        .map(|item| item.name)
        .collect()
}

fn type_text(app: &mut App, text: &str) {
    for c in text.chars() {
        app.chat_widget
            .handle_key_event(KeyEvent::new(KeyCode::Char(c), KeyModifiers::NONE));
    }
}

fn selected_row(screen: &str) -> &str {
    screen
        .lines()
        .find(|line| line.starts_with('›'))
        .unwrap_or_else(|| panic!("no selected row in:\n{screen}"))
}

// ------------------------------------------------------------------------ live block

#[tokio::test]
async fn running_agents_get_two_lines_and_at_most_three_finished_ones_stay() -> Result<()> {
    let (mut app, _main) = app_with_running_main().await?;
    assert!(!screen(&app).contains(HEADER));

    let runner = start_agent(&mut app, "/root/runner").await?;
    says(&mut app, runner, "Reading the parser first").await?;
    runs_command(&mut app, runner, "cargo test parser").await?;
    let mut finished = Vec::new();
    for name in ["one", "two", "three", "four"] {
        finished.push(start_agent(&mut app, &format!("/root/{name}")).await?);
    }
    for agent in finished {
        finishes(&mut app, agent).await?;
    }

    let shown = screen(&app);
    let lines: Vec<&str> = shown.lines().map(str::trim).collect();
    let header = lines
        .iter()
        .position(|line| *line == HEADER)
        .unwrap_or_else(|| panic!("no header in:\n{shown}"));
    let head = lines[header + 1];
    assert!(head.starts_with("● runner"), "{shown}");
    assert!(head.contains("gpt-test"), "{shown}");
    assert!(head.ends_with("$ cargo test parser"), "{shown}");
    assert_eq!(lines[header + 2], "Reading the parser first", "{shown}");
    let done = lines.iter().filter(|line| line.starts_with('✓')).count();
    assert_eq!(done, 3, "{shown}");

    // A finished batch does not linger once nothing runs any more.
    finishes(&mut app, runner).await?;
    let shown = screen(&app);
    assert!(!shown.contains(HEADER), "{shown}");
    assert!(!shown.contains('✓'), "{shown}");
    Ok(())
}

#[tokio::test]
async fn a_delta_of_a_background_agent_does_not_rebuild_the_block() -> Result<()> {
    let (mut app, _main) = app_with_running_main().await?;
    let agent = start_agent(&mut app, "/root/worker").await?;
    assert!(screen(&app).contains(HEADER));

    // Rebuilding would replace this line.
    app.chat_widget
        .set_agents_live_block(vec![Line::from("untouched")]);
    for _ in 0..3 {
        app.enqueue_thread_notification(
            agent,
            agent_message_delta_notification(agent, "turn", "message", "more text"),
        )
        .await?;
    }
    let shown = screen(&app);
    assert!(shown.contains("untouched"), "{shown}");

    runs_command(&mut app, agent, "ls").await?;
    let shown = screen(&app);
    assert!(!shown.contains("untouched"), "{shown}");
    assert!(shown.contains("$ ls"), "{shown}");
    Ok(())
}

#[tokio::test]
async fn an_idle_chat_does_not_make_another_chat_forget_its_agents() -> Result<()> {
    let (mut app, _main) = app_with_running_main().await?;
    let first = start_agent(&mut app, "/root/first").await?;
    start_agent(&mut app, "/root/second").await?;

    // The start times are shared by every open chat of this process.
    let (mut other, _main) = app_with_running_main().await?;
    let idle = start_agent(&mut other, "/root/idle").await?;
    finishes(&mut other, idle).await?;
    assert!(!screen(&other).contains(HEADER));

    finishes(&mut app, first).await?;
    let shown = screen(&app);
    assert!(shown.contains("✓ first"), "{shown}");
    assert!(shown.contains("● second"), "{shown}");
    Ok(())
}

// ------------------------------------------------------------------------- /subagents

#[tokio::test]
async fn the_picker_lists_waiting_main_running_done_and_closed_in_that_order() -> Result<()> {
    let (mut app, _main) = app_with_running_main().await?;
    // Started in the opposite order, so that the order below cannot come from it.
    let closed = start_agent(&mut app, "/root/closed").await?;
    let done = start_agent(&mut app, "/root/done").await?;
    start_agent(&mut app, "/root/running").await?;
    let waiting = start_agent(&mut app, "/root/waiting").await?;
    app.enqueue_thread_notification(closed, thread_closed_notification(closed))
        .await?;
    finishes(&mut app, done).await?;
    app.enqueue_thread_request(
        waiting,
        exec_approval_request(waiting, "turn", "call", /*approval_id*/ None),
    )
    .await?;

    assert_eq!(
        picker_names(&mut app),
        [
            "/root/waiting (needs approval)",
            "Main [default]",
            "/root/running",
            "/root/done",
            "/root/closed",
        ]
    );
    Ok(())
}

#[tokio::test]
async fn typing_in_the_picker_finds_an_agent_and_survives_a_refresh() -> Result<()> {
    let (mut app, _main) = app_with_running_main().await?;
    let parser = start_agent(&mut app, "/root/parser").await?;
    let tests = start_agent(&mut app, "/root/tests").await?;
    let docs = start_agent(&mut app, "/root/docs").await?;
    says(&mut app, docs, "Wrote the page").await?;
    finishes(&mut app, docs).await?;

    let params = app.agent_picker_selection_view_params(/*selected*/ None);
    app.chat_widget.show_selection_view(params);
    let shown = screen(&app);
    assert!(shown.contains("Type to filter agents…"), "{shown}");
    for name in [
        "Main [default]",
        "/root/parser",
        "/root/tests",
        "/root/docs",
    ] {
        assert!(shown.contains(name), "{name} is missing in:\n{shown}");
    }

    // By name. A refresh while the filter is typed keeps both the filter and the row.
    type_text(&mut app, "tests");
    for _ in 0..2 {
        let shown = screen(&app);
        assert!(selected_row(&shown).contains("/root/tests"), "{shown}");
        assert!(!shown.contains("/root/parser"), "{shown}");
        assert!(!shown.contains("/root/docs"), "{shown}");
        finishes(&mut app, parser).await?;
        assert!(app.refresh_agent_picker());
    }
    assert_eq!(
        app.chat_widget
            .selected_index_for_present_view(AGENT_PICKER_VIEW_ID)
            .and_then(|index| app.agents().picker_row_ids.get(index).copied()),
        Some(tests)
    );

    // By status.
    for _ in 0.."tests".len() {
        app.chat_widget
            .handle_key_event(KeyEvent::new(KeyCode::Backspace, KeyModifiers::NONE));
    }
    type_text(&mut app, "running");
    let shown = screen(&app);
    assert!(shown.contains("/root/tests"), "{shown}");
    assert!(!shown.contains("/root/docs"), "{shown}");
    assert!(!shown.contains("/root/parser"), "{shown}");
    Ok(())
}
