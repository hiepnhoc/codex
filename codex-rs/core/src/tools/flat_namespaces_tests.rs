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

#[test]
fn freeform_call_input_accepts_the_one_string_argument_under_another_name() {
    // Cheap models rename the argument; a lone string field is still the text.
    assert_eq!(
        freeform_call_input(r#"{"patch":"*** Begin Patch\n*** End Patch"}"#),
        "*** Begin Patch\n*** End Patch"
    );
    assert_eq!(freeform_call_input(r#"{"content":"x"}"#), "x");
    // `input` wins when it is there, whatever else was sent.
    assert_eq!(freeform_call_input(r#"{"path":"a.py","input":"x"}"#), "x");
    // Two fields without `input`, or a lone non-string: no guessing.
    assert_eq!(
        freeform_call_input(r#"{"path":"a.py","patch":"x"}"#),
        r#"{"path":"a.py","patch":"x"}"#
    );
    assert_eq!(freeform_call_input(r#"{"patch":5}"#), r#"{"patch":5}"#);
    assert_eq!(freeform_call_input("{}"), "{}");
}

#[test]
fn freeform_call_input_stringifies_a_non_string_input_and_keeps_broken_json_as_text() {
    assert_eq!(freeform_call_input(r#"{"input":5}"#), "5");
    assert_eq!(freeform_call_input(r#"{"input":["a"]}"#), r#"["a"]"#);
    assert_eq!(
        freeform_call_input(r#"{"input": "unterminated"#),
        r#"{"input": "unterminated"#
    );
    assert_eq!(freeform_call_input(""), "");
}

#[test]
fn only_apply_patch_gets_the_patch_format_spelled_out() {
    let flattened = flatten_namespace_specs(vec![
        ToolSpec::Freeform(freeform("apply_patch")),
        ToolSpec::Freeform(freeform("exec")),
    ]);
    let [ToolSpec::Function(patch), ToolSpec::Function(exec)] = flattened.specs.as_slice() else {
        panic!("expected two function specs, got {:?}", flattened.specs);
    };
    for needle in [
        "Patch format",
        "*** Begin Patch",
        "*** Update File: ",
        "*** Add File: ",
        "*** Delete File: ",
        "*** End Patch",
        "never line numbers",
    ] {
        assert!(patch.description.contains(needle), "missing {needle:?}");
    }
    assert!(!exec.description.contains("Patch format"));
    assert!(exec.description.contains("`input`"));
    assert_eq!(
        flattened.freeform_as_function.iter().collect::<Vec<_>>(),
        ["apply_patch", "exec"]
    );
    // Top-level freeform tools keep their name, so there is nothing to map back.
    assert!(flattened.flat_tool_names.is_empty());
}

#[test]
fn the_function_form_of_a_freeform_tool_takes_exactly_one_input_string() {
    let flattened = flatten_namespace_specs(vec![ToolSpec::Freeform(freeform("apply_patch"))]);
    let [ToolSpec::Function(tool)] = flattened.specs.as_slice() else {
        panic!("expected one function spec");
    };
    let schema = serde_json::to_value(&tool.parameters).expect("schema serializes");
    assert_eq!(schema["type"], "object");
    assert_eq!(schema["required"], serde_json::json!(["input"]));
    assert_eq!(schema["additionalProperties"], serde_json::json!(false));
    assert_eq!(schema["properties"]["input"]["type"], "string");
    assert!(
        schema["properties"]["input"]["description"]
            .as_str()
            .is_some_and(|d| d.contains("lark")),
        "{schema}"
    );
    assert!(!tool.strict);
}

#[test]
fn a_freeform_tool_inside_a_namespace_becomes_a_flat_function_that_maps_back() {
    let flattened = flatten_namespace_specs(vec![ToolSpec::Namespace(ResponsesApiNamespace {
        name: "editor".to_string(),
        description: "editor tools".to_string(),
        tools: vec![
            ResponsesApiNamespaceTool::Custom(freeform("edit")),
            ResponsesApiNamespaceTool::Function(function("open")),
        ],
    })]);

    let names: Vec<&str> = flattened.specs.iter().map(ToolSpec::name).collect();
    assert_eq!(names, ["editor__edit", "editor__open"]);
    assert!(
        flattened
            .specs
            .iter()
            .all(|spec| matches!(spec, ToolSpec::Function(_)))
    );
    assert_eq!(
        flattened.flat_tool_names.get("editor__edit"),
        Some(&ToolName::namespaced("editor", "edit"))
    );
    assert_eq!(
        flattened.flat_tool_names.get("editor__open"),
        Some(&ToolName::namespaced("editor", "open"))
    );
    assert_eq!(
        flattened.freeform_as_function.iter().collect::<Vec<_>>(),
        ["editor__edit"]
    );
    assert_eq!(
        canonical_tool_name(&flattened.flat_tool_names, &ToolName::plain("editor__edit")),
        Some(ToolName::namespaced("editor", "edit"))
    );
}

#[test]
fn plain_functions_and_an_empty_list_pass_through_unchanged() {
    let flattened = flatten_namespace_specs(Vec::new());
    assert!(flattened.specs.is_empty());
    assert!(flattened.flat_tool_names.is_empty());
    assert!(flattened.freeform_as_function.is_empty());

    let plain = ToolSpec::Function(function("exec_command"));
    let flattened = flatten_namespace_specs(vec![plain.clone()]);
    assert_eq!(flattened.specs, vec![plain]);
    assert!(flattened.flat_tool_names.is_empty());
}
