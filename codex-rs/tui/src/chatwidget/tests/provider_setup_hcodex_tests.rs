//! hcodex: `/provider` as the chat shows it. What it writes is tested in
//! `app/provider_setup_hcodex_tests.rs`, the form itself next to `ProviderSetupView`.

use super::*;
use crate::app_event::ProviderSetupDraft;
use pretty_assertions::assert_eq;
use tokio::sync::mpsc::UnboundedReceiver;

const SECRET: &str = "sk-secret-1";

fn draft() -> ProviderSetupDraft {
    ProviderSetupDraft {
        id: "router".to_string(),
        base_url: "https://router.test/v1".to_string(),
        api_key: Some(SECRET.to_string()),
    }
}

/// The text said in the chat and the drafts sent on for a model listing.
fn drain(rx: &mut UnboundedReceiver<AppEvent>) -> (String, Vec<ProviderSetupDraft>) {
    let mut said = String::new();
    let mut submitted = Vec::new();
    while let Ok(event) = rx.try_recv() {
        match event {
            AppEvent::InsertHistoryCell(cell) => {
                said.push_str(&lines_to_single_string(&cell.display_lines(/*width*/ 600)));
            }
            AppEvent::ProviderSetupSubmitted { draft } => submitted.push(draft),
            _ => {}
        }
    }
    (said, submitted)
}

#[tokio::test]
async fn an_inline_provider_is_checked_and_a_built_in_id_is_refused() {
    let (mut chat, mut rx, _op_rx) = make_chatwidget_manual(Some("gpt-5.5")).await;
    chat.open_provider_setup(Some("router https://router.test/v1/"));
    let (_, submitted) = drain(&mut rx);
    assert_eq!(submitted.len(), 1);
    assert_eq!(submitted[0].id, "router");
    assert_eq!(submitted[0].base_url, "https://router.test/v1");
    assert_eq!(submitted[0].api_key, None);

    for (args, way_out) in [
        ("ollama http://127.0.0.1:1/v1", "`/provider use ollama`"),
        ("OpenAI https://router.test/v1", "`/provider use openai`"),
        ("local-proxy http://127.0.0.1:1/v1", "HCODEX_PROXY_URL"),
    ] {
        chat.open_provider_setup(Some(args));
        let (said, submitted) = drain(&mut rx);
        assert!(submitted.is_empty(), "{args}");
        assert!(said.contains(way_out), "{args}: {said}");
    }
}

#[tokio::test]
async fn the_last_question_offers_three_ways_to_save_and_never_shows_the_key() {
    // (row, make it the default, use it now)
    for (row, expected) in [(0, (false, true)), (1, (true, true)), (2, (false, false))] {
        let (mut chat, mut rx, _op_rx) = make_chatwidget_manual(Some("gpt-5.5")).await;
        chat.open_provider_default_prompt(draft(), "router-model".to_string());
        let popup = render_bottom_popup(&chat, /*width*/ 120);
        assert!(popup.contains("Save provider `router`"), "{popup}");
        assert!(!popup.contains(SECRET), "{popup}");
        for _ in 0..row {
            chat.handle_key_event(KeyEvent::from(KeyCode::Down));
        }
        chat.handle_key_event(KeyEvent::from(KeyCode::Enter));
        let saved: Vec<_> = std::iter::from_fn(|| rx.try_recv().ok())
            .filter_map(|event| match event {
                AppEvent::ProviderSave {
                    draft,
                    model,
                    make_default,
                    use_now,
                } => Some((draft.id, model, (make_default, use_now))),
                _ => None,
            })
            .collect();
        assert_eq!(
            saved,
            vec![("router".to_string(), "router-model".to_string(), expected)]
        );
    }
}

#[tokio::test]
async fn a_failed_listing_asks_for_the_model_name_and_says_why() {
    let (mut chat, _rx, _op_rx) = make_chatwidget_manual(Some("gpt-5.5")).await;
    chat.open_provider_model_prompt(draft(), "Could not list the models: 401".to_string());
    let popup = render_bottom_popup(&chat, /*width*/ 120);
    assert!(popup.contains("Model name"), "{popup}");
    assert!(popup.contains("Could not list the models: 401"), "{popup}");
    assert!(popup.contains("key=<set>"), "{popup}");
    assert!(!popup.contains(SECRET), "{popup}");
}
