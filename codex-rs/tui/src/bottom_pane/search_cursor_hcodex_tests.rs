//! hcodex: a picker with a filter line puts the terminal cursor on that line.
//!
//! An input method (Vietnamese VNI/Telex, for one) holds the word being typed and has the
//! terminal draw it at the cursor. Without a cursor on the filter line that text showed up after
//! the last row of the list.

use super::*;
use crate::app_event::AppEvent;
use pretty_assertions::assert_eq;
use tokio::sync::mpsc::unbounded_channel;

const PLACEHOLDER: &str = "Type to filter models…";

fn picker(is_searchable: bool) -> ListSelectionView {
    let (tx, _rx) = unbounded_channel::<AppEvent>();
    ListSelectionView::new(
        SelectionViewParams {
            title: Some("Select Model and Effort".to_owned()),
            is_searchable,
            search_placeholder: Some(PLACEHOLDER.to_owned()),
            items: ["claude-opus-5-5", "deepseek-3.2", "gemini-3-flash"]
                .into_iter()
                .map(|name| SelectionItem {
                    name: name.to_owned(),
                    search_value: Some(name.to_owned()),
                    ..Default::default()
                })
                .collect(),
            ..SelectionViewParams::picker()
        },
        AppEventSender::new(tx),
        crate::keymap::RuntimeKeymap::defaults().list.clone(),
    )
}

/// Renders the view and returns its cursor and the row and column where `needle` was drawn.
fn render(view: &ListSelectionView, needle: &str) -> (Option<(u16, u16)>, Option<(u16, u16)>) {
    let area = Rect::new(
        /*x*/ 0,
        /*y*/ 0,
        /*width*/ 80,
        view.desired_height(/*width*/ 80),
    );
    let mut buf = Buffer::empty(area);
    view.render(area, &mut buf);
    let found = (0..area.height).find_map(|y| {
        let row: Vec<&str> = (0..area.width).map(|x| buf[(x, y)].symbol()).collect();
        let text = row.concat();
        let byte = text.find(needle)?;
        let column = text[..byte].chars().count() as u16;
        Some((column, y))
    });
    (view.cursor_pos(area), found)
}

#[test]
fn hcodex_an_empty_filter_puts_the_cursor_at_the_start_of_the_filter_line() {
    let view = picker(/*is_searchable*/ true);
    let (cursor, placeholder) = render(&view, PLACEHOLDER);
    assert!(placeholder.is_some(), "the placeholder is drawn");
    assert_eq!(cursor, placeholder);
}

#[test]
fn hcodex_the_cursor_follows_the_typed_filter_text() {
    let mut view = picker(/*is_searchable*/ true);
    view.set_search_query("deep".to_owned());
    let (cursor, typed) = render(&view, "deep");
    let (column, row) = typed.expect("the typed filter text is drawn");
    assert_eq!(cursor, Some((column + 4, row)));
}

#[test]
fn hcodex_a_picker_without_a_filter_line_has_no_cursor() {
    let view = picker(/*is_searchable*/ false);
    let (cursor, _) = render(&view, PLACEHOLDER);
    assert_eq!(cursor, None);
}
