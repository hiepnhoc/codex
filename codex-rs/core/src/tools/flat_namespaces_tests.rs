use super::canonical_tool_name;
use super::flatten_namespace_specs;
use super::freeform_call_input;
use codex_tools::FreeformTool;
use codex_tools::FreeformToolFormat;
use codex_tools::JsonSchema;
use codex_tools::ResponsesApiNamespace;
use codex_tools::ResponsesApiNamespaceTool;
use codex_tools::ResponsesApiTool;
use codex_tools::ToolName;
use codex_tools::ToolSpec;
use pretty_assertions::assert_eq;
use std::collections::BTreeMap;

fn function(name: &str) -> ResponsesApiTool {
    ResponsesApiTool {
        name: name.to_string(),
        description: format!("{name} tool"),
        strict: false,
        defer_loading: None,
        parameters: JsonSchema::object(
            BTreeMap::from([(
                "message".to_string(),
                JsonSchema::string(None).with_encrypted(),
            )]),
            Some(vec!["message".to_string()]),
            None,
        ),
        output_schema: None,
    }
}

#[test]
fn namespaces_become_flat_functions_and_calls_map_back() {
    let specs = vec![
        ToolSpec::Function(function("exec_command")),
        ToolSpec::Namespace(ResponsesApiNamespace {
            name: "collaboration".to_string(),
            description: "Tools for spawning and managing sub-agents.".to_string(),
            tools: vec![
                ResponsesApiNamespaceTool::Function(function("spawn_agent")),
                ResponsesApiNamespaceTool::Function(function("send_message")),
            ],
        }),
        ToolSpec::Namespace(ResponsesApiNamespace {
            name: "mcp__openviking_memory".to_string(),
            description: String::new(),
            tools: vec![ResponsesApiNamespaceTool::Function(function("search"))],
        }),
    ];

    let flattened = flatten_namespace_specs(specs);

    let names = flattened
        .specs
        .iter()
        .map(|spec| spec.name().to_string())
        .collect::<Vec<_>>();
    assert_eq!(
        names,
        vec![
            "exec_command",
            "collaboration__spawn_agent",
            "collaboration__send_message",
            "mcp__openviking_memory__search",
        ]
    );
    assert!(
        flattened
            .specs
            .iter()
            .all(|spec| !matches!(spec, ToolSpec::Namespace(_)))
    );

    let ToolSpec::Function(spawn) = &flattened.specs[1] else {
        panic!("spawn_agent should be a flat function");
    };
    let encrypted = spawn
        .parameters
        .properties
        .as_ref()
        .and_then(|properties| properties.get("message"))
        .and_then(|schema| schema.encrypted);
    assert_eq!(encrypted, None, "encrypted markers are OpenAI-only");

    assert_eq!(
        canonical_tool_name(
            &flattened.flat_tool_names,
            &ToolName::plain("collaboration__spawn_agent")
        ),
        Some(ToolName::namespaced("collaboration", "spawn_agent"))
    );
    assert_eq!(
        canonical_tool_name(
            &flattened.flat_tool_names,
            &ToolName::plain("collaboration__spawn_agent").with_default_namespace()
        ),
        Some(ToolName::namespaced("collaboration", "spawn_agent"))
    );
    assert_eq!(
        canonical_tool_name(&flattened.flat_tool_names, &ToolName::plain("exec_command")),
        None
    );
    assert_eq!(
        canonical_tool_name(
            &flattened.flat_tool_names,
            &ToolName::namespaced("collaboration", "spawn_agent")
        ),
        None,
        "already-namespaced calls are left alone"
    );
}

fn freeform(name: &str) -> FreeformTool {
    FreeformTool {
        name: name.to_string(),
        description: format!("{name} takes a patch"),
        defer_loading: None,
        format: FreeformToolFormat {
            r#type: "grammar".to_string(),
            syntax: "lark".to_string(),
            definition: "start: patch".to_string(),
        },
    }
}

#[test]
fn freeform_tools_become_functions_with_an_input_string() {
    let flattened = flatten_namespace_specs(vec![ToolSpec::Freeform(freeform("apply_patch"))]);
    let [ToolSpec::Function(tool)] = flattened.specs.as_slice() else {
        panic!("expected one function spec, got {:?}", flattened.specs);
    };
    assert_eq!(tool.name, "apply_patch");
    assert!(tool.description.starts_with("apply_patch takes a patch"));
    assert!(tool.description.contains("`input`"));
    let properties = tool.parameters.properties.as_ref().expect("object schema");
    assert!(properties.contains_key("input"));
    assert_eq!(
        tool.parameters.required.as_deref(),
        Some(&["input".to_string()][..])
    );
    assert!(flattened.freeform_as_function.contains("apply_patch"));
}

#[test]
fn freeform_call_input_unwraps_the_input_argument() {
    assert_eq!(
        freeform_call_input(r#"{"input":"*** Begin Patch\n*** End Patch"}"#),
        "*** Begin Patch\n*** End Patch"
    );
    assert_eq!(
        freeform_call_input(r#""raw json string""#),
        "raw json string"
    );
    assert_eq!(freeform_call_input("*** Begin Patch"), "*** Begin Patch");
    assert_eq!(freeform_call_input(r#"{"other":1}"#), r#"{"other":1}"#);
}
