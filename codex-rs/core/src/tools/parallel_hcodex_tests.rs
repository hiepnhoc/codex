//! hcodex: a freeform tool that the model called as a function is answered with a function call
//! output, whether the call ran or was stopped before it did. The tool sits in a namespace, so
//! the model calls it by its flat name and only the router knows what it is.

use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::sync::Arc;

use codex_protocol::models::ResponseItem;
use codex_protocol::openai_models::ToolMode;
use codex_tools::ToolName;
use pretty_assertions::assert_eq;
use tokio_util::sync::CancellationToken;

use super::ToolCallRuntime;
use crate::session::step_context::StepContext;
use crate::session::tests::make_session_and_context;
use crate::stream_events_utils::HandleOutputCtx;
use crate::stream_events_utils::handle_output_item_done;
use crate::tools::context::FunctionToolOutput;
use crate::tools::context::ToolInvocation;
use crate::tools::context::ToolOutput;
use crate::tools::context::ToolPayload;
use crate::tools::registry::CoreToolRuntime;
use crate::tools::registry::ToolExecutor;
use crate::tools::registry::ToolRegistry;
use crate::tools::router::ToolRouter;
use crate::turn_diff_tracker::TurnDiffTracker;

/// Takes only the payload of a freeform tool, as the apply_patch handler does.
struct NoteWriter;

impl ToolExecutor<ToolInvocation> for NoteWriter {
    fn tool_name(&self) -> ToolName {
        ToolName::namespaced("notes", "write")
    }

    fn spec(&self) -> codex_tools::ToolSpec {
        codex_tools::ToolSpec::Function(codex_tools::ResponsesApiTool {
            name: "write".to_string(),
            description: "Writes a note.".to_string(),
            strict: false,
            defer_loading: None,
            parameters: codex_tools::JsonSchema::default(),
            output_schema: None,
        })
    }

    fn handle(&self, invocation: ToolInvocation) -> codex_tools::ToolExecutorFuture<'_> {
        let ToolPayload::Custom { input } = invocation.payload else {
            panic!("the note must arrive as freeform text");
        };
        Box::pin(async move {
            let output = FunctionToolOutput::from_text(format!("wrote: {input}"), Some(true));
            Ok(Box::new(output) as Box<dyn ToolOutput>)
        })
    }
}

impl CoreToolRuntime for NoteWriter {
    fn matches_kind(&self, payload: &ToolPayload) -> bool {
        matches!(payload, ToolPayload::Custom { .. })
    }
}

async fn output_context() -> HandleOutputCtx {
    let (session, turn_context) = make_session_and_context().await;
    let session = Arc::new(session);
    let router = ToolRouter::from_parts(
        ToolRegistry::from_tools([Arc::new(NoteWriter) as Arc<dyn CoreToolRuntime>]),
        Vec::new(),
        ToolMode::Direct,
        BTreeMap::new(),
        /*exec_definitions*/ None,
        /*tool_namespaces_info*/ None,
        &[],
    )
    .with_flat_tool_names(
        BTreeMap::from([(
            "notes__write".to_string(),
            ToolName::namespaced("notes", "write"),
        )]),
        BTreeSet::from(["notes__write".to_string()]),
        &[],
    );
    let step_context =
        StepContext::for_test(Arc::new(turn_context)).with_tool_router_for_test(Arc::new(router));
    let tracker = Arc::new(tokio::sync::Mutex::new(TurnDiffTracker::new()));
    HandleOutputCtx {
        tool_runtime: ToolCallRuntime::new(
            Arc::clone(&session),
            Arc::clone(&step_context),
            tracker,
        ),
        sess: session,
        step_context,
        cancellation_token: CancellationToken::new(),
    }
}

/// The output that goes back for one call to the tool.
async fn answer(mut ctx: HandleOutputCtx) -> ResponseItem {
    let call: ResponseItem = serde_json::from_value(serde_json::json!({
        "type": "function_call",
        "call_id": "note-1",
        "name": "notes__write",
        "arguments": "{\"input\": \"buy milk\"}",
    }))
    .expect("a function call");
    let result = handle_output_item_done(
        &mut ctx, call, /*previously_active_item*/ None, /*moderation*/ None,
    )
    .await
    .expect("the call is handled");
    result
        .tool_future
        .expect("the call gets an answer")
        .await
        .expect("the answer is an output, not an error")
        .item
}

fn assert_function_output(item: &ResponseItem, text: &str) {
    let ResponseItem::FunctionCallOutput {
        call_id, output, ..
    } = item
    else {
        panic!("a function call needs a function call output, got {item:?}");
    };
    assert_eq!(call_id.as_deref(), Some("note-1"));
    assert_eq!(output.text_content(), Some(text));
}

#[tokio::test]
async fn a_flattened_freeform_tool_answers_with_a_function_call_output() {
    let answer = answer(output_context().await).await;
    assert_function_output(&answer, "wrote: buy milk");
}

#[tokio::test]
async fn a_call_stopped_before_dispatch_is_answered_in_the_same_shape() {
    let ctx = output_context().await;
    ctx.cancellation_token.cancel();
    let answer = answer(ctx).await;
    assert_function_output(&answer, "aborted before dispatch");
}
