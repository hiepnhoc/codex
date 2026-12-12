//! hcodex: flatten Responses API `namespace` tool specs into plain function
//! tools for providers that do not understand them.
//!
//! The `namespace` tool type is OpenAI-only. Local proxies and gateways that
//! translate to Anthropic/Gemini APIs (Kiro-Go, cliproxy, LiteLLM, ...) drop
//! unknown tool types, which silently removes multi-agent v2 and MCP tools
//! from the model. For such providers every nested tool is advertised as a
//! top-level function named like code mode does (`<namespace>__<tool>`), and
//! calls that come back under the flat name are mapped to the namespaced tool
//! before dispatch.

use codex_tools::AdditionalProperties;
use codex_tools::FreeformTool;
use codex_tools::JsonSchema;
use codex_tools::ResponsesApiNamespaceTool;
use codex_tools::ResponsesApiTool;
use codex_tools::ToolName;
use codex_tools::ToolSpec;
use codex_tools::code_mode_name_for_tool_name;
use std::collections::BTreeMap;
use std::collections::BTreeSet;

/// Specs ready for the model plus the flat-name -> namespaced-name map used to
/// route calls back.
pub(crate) struct FlattenedToolSpecs {
    pub(crate) specs: Vec<ToolSpec>,
    pub(crate) flat_tool_names: BTreeMap<String, ToolName>,
    /// Tools that are `custom` (freeform) for OpenAI but were advertised here as
    /// functions taking one `input` string; their calls come back as functions
    /// and are turned into custom payloads again before dispatch.
    pub(crate) freeform_as_function: BTreeSet<String>,
}

/// The apply_patch grammar travels as the `format` of an OpenAI `custom` tool, which a
/// function tool has no place for; models that never saw it answer with a unified diff.
/// Spell the format out in the description instead (the input is also repaired on arrival,
/// see `apply_patch_compat`).
const APPLY_PATCH_FUNCTION_HELP: &str = "\n\nPatch format (one call may touch several files):\n*** Begin Patch\n*** Update File: path/to/file.py\n@@ def existing_function():\n unchanged context line\n-line to remove\n+line to add\n*** Add File: path/to/new_file.txt\n+every line of the new file, each starting with +\n*** Delete File: path/to/old_file.txt\n*** End Patch\nRules: paths are relative to the workspace; an `@@` line carries a few words of nearby code (a def/class line), never line numbers; put 1-3 unchanged lines around each change so it can be located; do not use `---`, `+++`, `diff --git` or `@@ -1,3 +1,4 @@` headers.";

/// The `custom` tool type (free text in, used by `apply_patch`) is as OpenAI-only as
/// `namespace`: gateways drop it. Advertise it as a function whose single argument
/// carries the text, which every tool-calling model can produce.
fn freeform_as_function_spec(tool: FreeformTool) -> ResponsesApiTool {
    let FreeformTool {
        name,
        description,
        defer_loading,
        format,
    } = tool;
    let input = JsonSchema::string(Some(format!(
        "The complete input for this tool as plain text, in its {} syntax.",
        format.syntax
    )));
    let help = if name == "apply_patch" {
        APPLY_PATCH_FUNCTION_HELP
    } else {
        ""
    };
    ResponsesApiTool {
        name,
        description: format!(
            "{description}\n\nCall this as a function: put the entire text the tool expects into the `input` string argument, nothing else.{help}"
        ),
        strict: false,
        defer_loading,
        parameters: JsonSchema::object(
            BTreeMap::from([("input".to_string(), input)]),
            Some(vec!["input".to_string()]),
            Some(AdditionalProperties::Boolean(false)),
        ),
        output_schema: None,
    }
}

/// The text of a call to a freeform tool that arrived as a function call: the `input`
/// argument when the arguments are a JSON object, a JSON string as is, else the raw
/// arguments (a model that skipped the JSON wrapper still gets its patch applied).
pub(crate) fn freeform_call_input(arguments: &str) -> String {
    match serde_json::from_str::<serde_json::Value>(arguments) {
        Ok(serde_json::Value::Object(mut fields)) => match fields.remove("input") {
            Some(serde_json::Value::String(input)) => input,
            Some(other) => other.to_string(),
            // A model that names the one argument its own way (`patch`, `content`, `diff`)
            // still means "this is the text": a lone string field is taken as the input.
            None => match single_string_field(&fields) {
                Some(text) => text.to_string(),
                None => arguments.to_string(),
            },
        },
        Ok(serde_json::Value::String(input)) => input,
        _ => arguments.to_string(),
    }
}

fn single_string_field(fields: &serde_json::Map<String, serde_json::Value>) -> Option<&str> {
    let mut values = fields.values();
    match (values.next(), values.next()) {
        (Some(serde_json::Value::String(text)), None) => Some(text),
        _ => None,
    }
}

pub(crate) fn flatten_namespace_specs(specs: Vec<ToolSpec>) -> FlattenedToolSpecs {
    let mut flat_specs = Vec::with_capacity(specs.len());
    let mut flat_tool_names = BTreeMap::new();
    let mut freeform_as_function = BTreeSet::new();
    for spec in specs {
        let ToolSpec::Namespace(namespace) = spec else {
            if let ToolSpec::Freeform(tool) = spec {
                freeform_as_function.insert(tool.name.clone());
                flat_specs.push(ToolSpec::Function(freeform_as_function_spec(tool)));
            } else {
                flat_specs.push(spec);
            }
            continue;
        };
        for tool in namespace.tools {
            let (tool_name, spec) = match tool {
                ResponsesApiNamespaceTool::Function(mut tool) => {
                    let tool_name = ToolName::namespaced(namespace.name.clone(), tool.name.clone());
                    tool.name = code_mode_name_for_tool_name(&tool_name);
                    strip_encrypted_markers(&mut tool.parameters);
                    (tool_name, ToolSpec::Function(tool))
                }
                ResponsesApiNamespaceTool::Custom(mut tool) => {
                    let tool_name = ToolName::namespaced(namespace.name.clone(), tool.name.clone());
                    tool.name = code_mode_name_for_tool_name(&tool_name);
                    freeform_as_function.insert(tool.name.clone());
                    (
                        tool_name,
                        ToolSpec::Function(freeform_as_function_spec(tool)),
                    )
                }
            };
            flat_tool_names.insert(spec.name().to_string(), tool_name);
            flat_specs.push(spec);
        }
    }
    FlattenedToolSpecs {
        specs: flat_specs,
        flat_tool_names,
        freeform_as_function,
    }
}

/// Maps a call that arrived under a flat name back to its namespaced tool.
/// Calls that already carry a namespace, or that match no flattened tool, are
/// returned unchanged.
pub(crate) fn canonical_tool_name(
    flat_tool_names: &BTreeMap<String, ToolName>,
    tool_name: &ToolName,
) -> Option<ToolName> {
    if !tool_name.is_default_namespace() {
        return None;
    }
    flat_tool_names.get(&tool_name.name).cloned()
}

/// `encrypted` is a Responses-only schema marker; third-party APIs may reject
/// unknown keywords and a proxy never encrypts arguments anyway.
fn strip_encrypted_markers(schema: &mut JsonSchema) {
    schema.encrypted = None;
    if let Some(items) = schema.items.as_mut() {
        strip_encrypted_markers(items);
    }
    for nested in [
        schema.properties.as_mut(),
        schema.defs.as_mut(),
        schema.definitions.as_mut(),
    ]
    .into_iter()
    .flatten()
    {
        for schema in nested.values_mut() {
            strip_encrypted_markers(schema);
        }
    }
    for variants in [
        schema.any_of.as_mut(),
        schema.one_of.as_mut(),
        schema.all_of.as_mut(),
    ]
    .into_iter()
    .flatten()
    {
        for schema in variants {
            strip_encrypted_markers(schema);
        }
    }
}

#[cfg(test)]
#[path = "flat_namespaces_tests.rs"]
mod tests;
