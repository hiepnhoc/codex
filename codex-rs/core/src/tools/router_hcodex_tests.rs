//! hcodex: unit tests for the router's side of "freeform tools offered as functions" and of
//! flattened namespace names. No session and no provider: the router is built from parts.

use std::collections::BTreeMap;
use std::collections::BTreeSet;

use codex_protocol::models::ResponseItem;
use codex_protocol::openai_models::ToolMode;
use codex_tools::ToolName;
use pretty_assertions::assert_eq;

use super::ToolCall;
use super::ToolRouter;
use crate::tools::context::ToolPayload;
use crate::tools::registry::ToolRegistry;

const PATCH: &str = "*** Begin Patch\n*** Add File: a.txt\n+x\n*** End Patch\n";

fn router(flat: &[(&str, ToolName)], freeform: &[&str]) -> ToolRouter {
    ToolRouter::from_parts(
        ToolRegistry::empty_for_test(),
        Vec::new(),
        ToolMode::Direct,
        BTreeMap::new(),
        /*exec_definitions*/ None,
        /*tool_namespaces_info*/ None,
        &[],
    )
    .with_flat_tool_names(
        flat.iter()
            .map(|(flat_name, tool)| ((*flat_name).to_string(), tool.clone()))
            .collect::<BTreeMap<_, _>>(),
        freeform
            .iter()
            .map(|name| (*name).to_string())
            .collect::<BTreeSet<_>>(),
        &[],
    )
}

fn function_call(name: &str, namespace: Option<&str>, arguments: &str) -> ResponseItem {
    ResponseItem::FunctionCall {
        encrypted_content: None,
        status: None,
        id: None,
        name: name.to_string(),
        namespace: namespace.map(str::to_string),
        arguments: arguments.to_string(),
        encrypted_function_args: None,
        call_id: "call-1".to_string(),
        internal_chat_message_metadata_passthrough: None,
    }
}

fn build(router: &ToolRouter, item: ResponseItem) -> ToolCall {
    router
        .build_tool_call(&item)
        .expect("a function call builds")
        .expect("a function call is a tool call")
}

#[test]
fn a_freeform_tool_called_as_a_function_gets_the_custom_payload_its_handler_expects() {
    let router = router(&[], &["apply_patch"]);
    let arguments = serde_json::json!({ "input": PATCH }).to_string();

    let call = build(&router, function_call("apply_patch", None, &arguments));

    assert_eq!(
        call.tool_name,
        ToolName::plain("apply_patch").with_default_namespace()
    );
    assert_eq!(
        call.payload,
        ToolPayload::Custom {
            input: PATCH.to_string()
        }
    );
    assert_eq!(call.call_id.as_str(), "call-1");
}

#[test]
fn apply_patch_input_in_another_diff_dialect_is_repaired_on_the_way_in() {
    let router = router(&[], &["apply_patch"]);
    let unified = "--- a/pricing.py\n+++ b/pricing.py\n@@ -1,2 +1,2 @@\n def bill(units):\n-    return units - 1\n+    return units\n";
    let arguments = serde_json::json!({ "input": unified }).to_string();

    let call = build(&router, function_call("apply_patch", None, &arguments));

    let ToolPayload::Custom { input } = call.payload else {
        panic!("expected a custom payload, got {:?}", call.payload);
    };
    assert!(
        input.starts_with("*** Begin Patch\n*** Update File: pricing.py\n"),
        "{input}"
    );
    assert!(input.ends_with("*** End Patch\n"), "{input}");
    codex_apply_patch::parse_patch(&input).expect("the repaired patch parses");
}

#[test]
fn arguments_that_skip_the_json_wrapper_still_reach_the_handler_as_text() {
    let router = router(&[], &["apply_patch"]);

    let call = build(&router, function_call("apply_patch", None, PATCH));

    assert_eq!(
        call.payload,
        ToolPayload::Custom {
            input: PATCH.to_string()
        }
    );
}

#[test]
fn only_apply_patch_input_is_repaired_other_freeform_tools_get_their_text_as_sent() {
    let router = router(&[], &["exec"]);
    let unified = "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n";
    let arguments = serde_json::json!({ "input": unified }).to_string();

    let call = build(&router, function_call("exec", None, &arguments));

    assert_eq!(
        call.payload,
        ToolPayload::Custom {
            input: unified.to_string()
        }
    );
}

#[test]
fn an_ordinary_function_keeps_its_json_arguments() {
    let router = router(&[], &["apply_patch"]);
    let arguments = r#"{"cmd":"ls"}"#;

    let call = build(&router, function_call("exec_command", None, arguments));

    assert_eq!(
        call.payload,
        ToolPayload::Function {
            arguments: arguments.to_string()
        }
    );
}

#[test]
fn a_namespaced_tool_with_the_same_name_is_not_taken_for_the_freeform_tool() {
    let router = router(&[], &["apply_patch"]);
    let arguments = serde_json::json!({ "input": PATCH }).to_string();

    let call = build(
        &router,
        function_call("apply_patch", Some("mcp__files"), &arguments),
    );

    assert_eq!(
        call.payload,
        ToolPayload::Function {
            arguments: arguments.clone()
        }
    );
    assert!(!router.responds_as_function(&ToolName::namespaced("mcp__files", "apply_patch")));
}

#[test]
fn responds_as_function_is_true_only_for_freeform_tools_offered_as_functions() {
    let router = router(&[], &["apply_patch"]);

    assert!(router.responds_as_function(&ToolName::plain("apply_patch")));
    assert!(!router.responds_as_function(&ToolName::plain("exec_command")));

    let without_flattening = router_without_flat_names();
    assert!(!without_flattening.responds_as_function(&ToolName::plain("apply_patch")));
}

fn router_without_flat_names() -> ToolRouter {
    ToolRouter::from_parts(
        ToolRegistry::empty_for_test(),
        Vec::new(),
        ToolMode::Direct,
        BTreeMap::new(),
        /*exec_definitions*/ None,
        /*tool_namespaces_info*/ None,
        &[],
    )
}

#[test]
fn a_call_under_a_flattened_name_is_routed_to_the_namespaced_tool() {
    let spawn = ToolName::namespaced("collaboration", "spawn_agent");
    let router = router(&[("collaboration__spawn_agent", spawn.clone())], &[]);

    let call = build(
        &router,
        function_call("collaboration__spawn_agent", None, r#"{"task":"x"}"#),
    );
    assert_eq!(
        call.tool_name,
        ToolName::plain("collaboration__spawn_agent").with_default_namespace()
    );

    let canonical = router.canonicalize_flat_call(call);
    assert_eq!(canonical.tool_name, spawn);
    assert_eq!(
        canonical.payload,
        ToolPayload::Function {
            arguments: r#"{"task":"x"}"#.to_string()
        }
    );
}

#[test]
fn a_call_under_a_name_that_was_never_flattened_is_left_alone() {
    let router = router(
        &[(
            "collaboration__spawn_agent",
            ToolName::namespaced("collaboration", "spawn_agent"),
        )],
        &[],
    );

    let call = build(&router, function_call("exec_command", None, "{}"));
    let canonical = router.canonicalize_flat_call(call.clone());

    assert_eq!(canonical.tool_name, call.tool_name);

    // A call that already carries its namespace is not looked up by its bare name.
    let namespaced = build(
        &router,
        function_call("spawn_agent", Some("collaboration"), "{}"),
    );
    let canonical = router.canonicalize_flat_call(namespaced.clone());
    assert_eq!(canonical.tool_name, namespaced.tool_name);
}
