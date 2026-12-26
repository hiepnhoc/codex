//! hcodex: what a page of the resume picker says about a session: the last thing the user
//! typed in it, and whether it was cut off.

use super::*;
use codex_app_server_client::AppServerClient;
use codex_app_server_client::CloudClient;
use codex_app_server_protocol::ThreadListResponse;
use codex_utils_absolute_path::test_support::PathBufExt;
use codex_utils_absolute_path::test_support::test_path_buf;
use pretty_assertions::assert_eq;

fn thread(id: ThreadId, preview: &str, path: Option<PathBuf>, name: Option<&str>) -> Thread {
    Thread {
        originator: None,
        environments: None,
        id: id.to_string(),
        extra: None,
        session_id: id.to_string(),
        forked_from_id: None,
        attached_to_thread_id: None,
        parent_thread_id: None,
        preview: preview.to_string(),
        ephemeral: false,
        section: None,
        section_entered_at: None,
        project_id: None,
        daybreak_enabled: None,
        daybreak_program_propagation_enrolled: None,
        history_mode: Default::default(),
        model_provider: "openai".to_string(),
        model: None,
        reasoning_effort: None,
        created_at: 1,
        updated_at: 2,
        recency_at: Some(2),
        status: codex_app_server_protocol::ThreadStatus::Idle,
        path,
        cwd: test_path_buf("/tmp").abs().into(),
        cli_version: "0.0.0".to_string(),
        source: codex_app_server_protocol::SessionSource::Cli,
        can_accept_direct_input: None,
        thread_source: None,
        agent_nickname: None,
        agent_role: None,
        git_info: None,
        name: name.map(str::to_string),
        turns: Vec::new(),
    }
}

/// Loads one page from a server that lists these threads.
async fn load_page(threads: Vec<Thread>) -> Vec<Row> {
    let (client, mut commands, _events) = CloudClient::channel(/*capacity*/ 1);
    let mut session = AppServerSession::new(
        BackendId::new(),
        AppServerClient::Cloud(client),
        crate::ThreadParamsMode::Cloud,
    );
    let params = thread_list_params(
        /*cursor*/ None,
        /*cwd_filter*/ None,
        SessionStatus::Active,
        ProviderFilter::All,
        ThreadSortKey::UpdatedAt,
        /*include_non_interactive*/ false,
        /*use_state_db_only*/ false,
    );
    let serve = async {
        let command = commands.recv().await.expect("a thread/list request");
        let response = serde_json::to_value(ThreadListResponse {
            data: threads,
            read_states: None,
            next_cursor: None,
            backwards_cursor: None,
        })
        .expect("serialize the page");
        command.response.send(Ok(Ok(response))).expect("send page");
    };
    let (page, ()) = tokio::join!(load_app_server_page(&mut session, params), serve);
    page.expect("page").rows
}

#[tokio::test]
async fn a_row_shows_the_last_message_and_is_still_found_by_the_first() {
    let home = tempfile::tempdir().expect("tempdir");
    let rollout = home.path().join("rollout.jsonl");
    let lines: Vec<String> = [
        "fix the login bug in the parser",
        "now add a test for the redirect",
    ]
    .into_iter()
    .map(|text| {
        serde_json::json!({
            "type": "response_item",
            "payload": {
                "type": "message",
                "role": "user",
                "content": [{"type": "input_text", "text": text}],
            },
        })
        .to_string()
    })
    .collect();
    std::fs::write(&rollout, lines.join("\n")).expect("write rollout");

    // The picker opens inside a running hcodex; two other sessions were cut off.
    crate::hcodex_open_sessions::showing(home.path(), ThreadId::new());
    let (stored, named, remote) = (ThreadId::new(), ThreadId::new(), ThreadId::new());
    for (pid, thread_id) in (std::process::id() + 1..).zip([stored, named]) {
        std::fs::write(
            home.path().join(format!("open-sessions/{pid}.json")),
            serde_json::json!({"thread_id": thread_id.to_string()}).to_string(),
        )
        .expect("write record");
    }

    let rows = load_page(vec![
        thread(
            stored,
            "fix the login bug in the parser",
            Some(rollout),
            None,
        ),
        thread(named, "rename the key", None, Some("Key rename")),
        thread(remote, "a session of another machine", None, None),
    ])
    .await;

    let shown: Vec<&str> = rows.iter().map(Row::display_preview).collect();
    assert_eq!(
        shown,
        [
            "[bị ngắt] now add a test for the redirect",
            "[bị ngắt] Key rename",
            "a session of another machine",
        ]
    );
    // The search takes the query in lower case.
    assert!(rows[0].matches_query("redirect"));
    assert!(rows[0].matches_query("login bug"));
    assert!(rows[0].matches_query("bị ngắt"));
    assert!(!rows[0].matches_query("rename"));
    assert!(!rows[2].matches_query("login bug"));
}
