//! hcodex: the `/provider` form, driven key by key and read back from what it draws.

use super::*;
use pretty_assertions::assert_eq;
use tokio::sync::mpsc::UnboundedReceiver;
use tokio::sync::mpsc::unbounded_channel;

fn wizard() -> (ProviderSetupView, UnboundedReceiver<AppEvent>) {
    let (tx, rx) = unbounded_channel();
    (ProviderSetupView::new(AppEventSender::new(tx)), rx)
}

fn press(view: &mut ProviderSetupView, code: KeyCode) {
    view.handle_key_event(KeyEvent::new(code, KeyModifiers::NONE));
}

/// Types `text` and presses Enter.
fn enter(view: &mut ProviderSetupView, text: &str) {
    for ch in text.chars() {
        press(view, KeyCode::Char(ch));
    }
    press(view, KeyCode::Enter);
}

fn screen(view: &ProviderSetupView, width: u16) -> String {
    let area = Rect::new(
        /*x*/ 0,
        /*y*/ 0,
        width,
        view.desired_height(width),
    );
    let mut buf = Buffer::empty(area);
    view.render(area, &mut buf);
    (0..area.height)
        .map(|y| {
            (0..area.width)
                .map(|x| buf[(x, y)].symbol())
                .collect::<String>()
                .trim_end()
                .to_string()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// The drawn text without the gutter and the line breaks, to look for a whole sentence.
fn sentence(view: &ProviderSetupView, width: u16) -> String {
    screen(view, width)
        .replace('▌', " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

#[test]
fn the_three_steps_hand_over_one_draft() {
    let (mut view, mut rx) = wizard();
    assert!(screen(&view, 100).contains("step 1/3: Provider id"));
    enter(&mut view, "My Router");
    assert!(screen(&view, 100).contains("step 2/3: Base URL"));
    assert!(screen(&view, 100).contains("id=my-router"));
    enter(&mut view, "https://router.test/v1/");
    assert!(screen(&view, 100).contains("step 3/3: API key"));
    assert!(screen(&view, 100).contains("base_url=https://router.test/v1"));
    assert!(
        rx.try_recv().is_err(),
        "nothing is sent before the last step"
    );
    enter(&mut view, "sk-secret-1");

    let Ok(AppEvent::ProviderSetupSubmitted { draft }) = rx.try_recv() else {
        panic!("the last step must submit the draft");
    };
    assert_eq!(draft.id, "my-router");
    assert_eq!(draft.base_url, "https://router.test/v1");
    assert_eq!(draft.api_key.as_deref(), Some("sk-secret-1"));
    assert!(view.is_complete());
}

#[test]
fn the_api_key_is_drawn_as_dots_and_may_be_left_empty() {
    let (mut view, mut rx) = wizard();
    enter(&mut view, "router");
    enter(&mut view, "https://router.test/v1");
    for ch in "sk-secret-1".chars() {
        press(&mut view, KeyCode::Char(ch));
    }
    let drawn = screen(&view, 100);
    assert!(!drawn.contains("sk-secret-1"), "{drawn}");
    assert!(drawn.contains(&"•".repeat("sk-secret-1".len())), "{drawn}");

    let (mut view, mut rx_without_key) = wizard();
    enter(&mut view, "router");
    enter(&mut view, "https://router.test/v1");
    press(&mut view, KeyCode::Enter);
    let Ok(AppEvent::ProviderSetupSubmitted { draft }) = rx_without_key.try_recv() else {
        panic!("an empty key must still submit");
    };
    assert_eq!(draft.api_key, None);
    assert!(rx.try_recv().is_err());
}

#[test]
fn the_model_prompt_says_a_key_is_set_without_showing_it() {
    let (tx, mut rx) = unbounded_channel();
    let mut view = ProviderSetupView::model_prompt(
        ProviderSetupDraft {
            id: "router".to_string(),
            base_url: "https://router.test/v1".to_string(),
            api_key: Some("sk-secret-1".to_string()),
        },
        AppEventSender::new(tx),
        Some("Could not list https://router.test/v1/models: 401".to_string()),
    );
    let drawn = screen(&view, 100);
    assert!(drawn.contains("key=<set>"), "{drawn}");
    assert!(!drawn.contains("sk-secret-1"), "{drawn}");
    assert!(drawn.contains("Could not list"), "{drawn}");

    press(&mut view, KeyCode::Enter);
    assert!(!view.is_complete(), "an empty model name is refused");
    enter(&mut view, "some/model");
    let Ok(AppEvent::ProviderModelChosen { draft, model }) = rx.try_recv() else {
        panic!("the typed model must be chosen");
    };
    assert_eq!(model, "some/model");
    assert_eq!(draft.api_key.as_deref(), Some("sk-secret-1"));
}

#[test]
fn escape_closes_the_form_at_any_step_and_sends_nothing() {
    let runs: [&[&str]; 3] = [&[], &["router"], &["router", "https://router.test/v1"]];
    for typed in runs {
        let (mut view, mut rx) = wizard();
        for text in typed {
            enter(&mut view, text);
        }
        press(&mut view, KeyCode::Char('x'));
        press(&mut view, KeyCode::Esc);
        assert!(view.is_complete(), "{typed:?}");
        assert!(rx.try_recv().is_err(), "{typed:?}");
    }
}

#[test]
fn a_built_in_id_is_refused_in_the_first_step_with_a_way_out() {
    for id in ["ollama", "lmstudio", "OpenAI", "amazon-bedrock", "gcp"] {
        let (mut view, _rx) = wizard();
        enter(&mut view, id);
        // Narrow on purpose: the way out stands at the end of the sentence.
        let drawn = sentence(&view, 50);
        let id = sanitize_provider_id(id);
        assert!(drawn.contains("step 1/3"), "{drawn}");
        assert!(drawn.contains("is a built-in provider"), "{drawn}");
        assert!(drawn.contains(&format!("`/provider use {id}`")), "{drawn}");
        assert!(drawn.contains(&format!("`my-{id}`")), "{drawn}");
    }

    let (mut view, _rx) = wizard();
    enter(&mut view, "local-proxy");
    let drawn = sentence(&view, 50);
    assert!(drawn.contains("step 1/3"), "{drawn}");
    assert!(drawn.contains("would have no effect"), "{drawn}");
    assert!(drawn.contains("HCODEX_PROXY_URL"), "{drawn}");

    assert_eq!(provider_id_conflict("openrouter"), None);
    assert_eq!(provider_id_conflict("my-ollama"), None);
}

#[test]
fn a_pasted_url_or_key_loses_every_line_break_and_a_name_keeps_single_spaces() {
    let (mut view, mut rx) = wizard();
    assert!(view.handle_paste("  My\n Router \n".to_string()));
    press(&mut view, KeyCode::Enter);
    assert!(view.handle_paste("https://router.test\r\n  /v1\n".to_string()));
    press(&mut view, KeyCode::Enter);
    assert!(view.handle_paste("sk-first-half\n  second-half\n".to_string()));
    assert!(!view.handle_paste(" \n ".to_string()), "nothing to insert");
    press(&mut view, KeyCode::Enter);

    let Ok(AppEvent::ProviderSetupSubmitted { draft }) = rx.try_recv() else {
        panic!("the last step must submit the draft");
    };
    assert_eq!(draft.id, "my-router");
    assert_eq!(draft.base_url, "https://router.test/v1");
    assert_eq!(draft.api_key.as_deref(), Some("sk-first-halfsecond-half"));
}
