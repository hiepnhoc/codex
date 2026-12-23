//! hcodex: unit tests for the live sub-agents block: its time labels and what it reads
//! out of a sub-agent's buffered events.

use super::*;
use codex_app_server_protocol::AgentMessageDeltaNotification;
use codex_app_server_protocol::CommandExecutionSource;
use codex_app_server_protocol::CommandExecutionStatus;
use codex_app_server_protocol::ItemCompletedNotification;
use codex_app_server_protocol::ItemStartedNotification;
use codex_utils_absolute_path::AbsolutePathBuf;
use pretty_assertions::assert_eq;

fn command(id: &str, command: &str, status: CommandExecutionStatus) -> ThreadItemPayload {
    ThreadItemPayload::CommandExecution {
        model_context: None,
        sandbox_type: None,
        executor_environment_id: None,
        id: id.to_string(),
        command: command.to_string(),
        cwd: AbsolutePathBuf::try_from("/workspace")
            .expect("absolute path")
            .into(),
        process_id: None,
        plugin_id: None,
        script_path: None,
        source: CommandExecutionSource::Agent,
        status,
        command_actions: Vec::new(),
        aggregated_output: None,
        exit_code: None,
        duration_ms: None,
    }
}

fn message(id: &str, text: &str) -> ThreadItemPayload {
    ThreadItemPayload::AgentMessage {
        moderation: None,
        id: id.to_string(),
        text: text.to_string(),
        phase: None,
        memory_citation: None,
        delivery: None,
        questions: None,
        file_environment: None,
        intelligent_ui: None,
    }
}

fn started(payload: ThreadItemPayload) -> ServerNotification {
    ServerNotification::ItemStarted(ItemStartedNotification::new(
        "thread-child".to_string(),
        "turn-1".to_string(),
        payload,
        /*started_at_ms*/ 1,
    ))
}

fn completed(payload: ThreadItemPayload) -> ServerNotification {
    ServerNotification::ItemCompleted(ItemCompletedNotification::new(
        "thread-child".to_string(),
        "turn-1".to_string(),
        payload,
        /*started_at_ms*/ None,
        /*completed_at_ms*/ 2,
    ))
}

fn store_with(notifications: Vec<ServerNotification>) -> ThreadEventStore {
    let mut store = ThreadEventStore::new(/*capacity*/ 16);
    for notification in notifications {
        store.push_notification(notification);
    }
    store
}

#[test]
fn elapsed_shows_minutes_and_seconds_then_hours_and_minutes() {
    assert_eq!(format_elapsed(0), "0m 00s");
    assert_eq!(format_elapsed(5), "0m 05s");
    assert_eq!(format_elapsed(59), "0m 59s");
    assert_eq!(format_elapsed(60), "1m 00s");
    assert_eq!(format_elapsed(125), "2m 05s");
    assert_eq!(format_elapsed(3599), "59m 59s");
    assert_eq!(format_elapsed(3600), "1h 00m");
    assert_eq!(format_elapsed(3725), "1h 02m");
    assert_eq!(format_elapsed(36_000 + 59 * 60 + 59), "10h 59m");
}

#[test]
fn ago_is_coarse_just_now_minutes_then_hours() {
    assert_eq!(format_ago(0), "just now");
    assert_eq!(format_ago(59), "just now");
    assert_eq!(format_ago(60), "1m ago");
    assert_eq!(format_ago(125), "2m ago");
    assert_eq!(format_ago(3599), "59m ago");
    assert_eq!(format_ago(3600), "1h 00m ago");
    assert_eq!(format_ago(3725), "1h 02m ago");
}

#[test]
fn a_label_for_an_instant_that_is_now_starts_at_zero() {
    let now = Instant::now();
    assert_eq!(elapsed_label(now), "0m 00s");
    assert_eq!(ago_label(now), "just now");
}

#[test]
fn an_empty_buffer_gives_an_empty_glance() {
    let glance = glance(&store_with(Vec::new()));
    assert_eq!(glance.model, None);
    assert_eq!(glance.running_tool, None);
    assert_eq!(glance.last_activity, None);
}

#[test]
fn a_command_that_started_and_has_not_completed_is_the_running_tool() {
    let glance = glance(&store_with(vec![started(command(
        "c-1",
        "cargo build",
        CommandExecutionStatus::InProgress,
    ))]));
    assert_eq!(glance.running_tool.as_deref(), Some("cargo build"));
    // A started item is not yet an activity to report.
    assert_eq!(glance.last_activity, None);
}

#[test]
fn a_completed_command_is_the_last_activity_and_no_longer_running() {
    let glance = glance(&store_with(vec![
        started(command(
            "c-1",
            "cargo build",
            CommandExecutionStatus::InProgress,
        )),
        completed(command(
            "c-1",
            "cargo build",
            CommandExecutionStatus::Completed,
        )),
    ]));
    assert_eq!(glance.running_tool, None);
    assert_eq!(glance.last_activity.as_deref(), Some("$ cargo build"));
}

#[test]
fn the_newest_completed_item_is_the_activity_while_an_older_command_still_runs() {
    let glance = glance(&store_with(vec![
        completed(message("m-0", "first note")),
        started(command(
            "c-1",
            "cargo test",
            CommandExecutionStatus::InProgress,
        )),
        completed(message("m-1", "half way there")),
    ]));
    assert_eq!(glance.running_tool.as_deref(), Some("cargo test"));
    assert_eq!(glance.last_activity.as_deref(), Some("half way there"));
}

#[test]
fn of_two_unfinished_commands_the_latest_one_is_shown() {
    let glance = glance(&store_with(vec![
        started(command(
            "c-1",
            "sleep 60",
            CommandExecutionStatus::InProgress,
        )),
        started(command(
            "c-2",
            "cargo test",
            CommandExecutionStatus::InProgress,
        )),
    ]));
    assert_eq!(glance.running_tool.as_deref(), Some("cargo test"));
}

#[test]
fn a_very_long_command_is_truncated_for_the_row() {
    let long = "x".repeat(1000);
    let glance = glance(&store_with(vec![started(command(
        "c-1",
        &long,
        CommandExecutionStatus::InProgress,
    ))]));
    let shown = glance.running_tool.expect("the command is running");
    assert!(shown.chars().count() <= 160, "{}", shown.chars().count());
    assert!(shown.starts_with("xxx"));
}

#[test]
fn only_item_turn_and_thread_lifecycle_notifications_refresh_the_block() {
    assert!(App::notification_affects_agents_live_block(&started(
        command("c-1", "ls", CommandExecutionStatus::InProgress)
    )));
    assert!(App::notification_affects_agents_live_block(&completed(
        message("m-1", "done")
    )));
    // A streaming delta arrives many times a second and changes nothing the block shows.
    let delta = ServerNotification::AgentMessageDelta(AgentMessageDeltaNotification {
        thread_id: "thread-child".to_string(),
        turn_id: "turn-1".to_string(),
        item_id: "m-1".to_string(),
        delta: "d".to_string(),
        delta_encoded: None,
    });
    assert!(!App::notification_affects_agents_live_block(&delta));
}
