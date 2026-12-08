//! Oh my pi's native `--mode json` stream. Keep provider replay payloads out
//! of the conversation and reuse the existing text/thinking/tool lifecycles.
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub fn config_root(home: &Path) -> PathBuf {
    let root = std::env::var_os("PI_CONFIG_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".omp"));
    if let Some(profile) =
        std::env::var_os("OMP_PROFILE").or_else(|| std::env::var_os("PI_PROFILE"))
    {
        if !profile.is_empty() {
            return root.join("profiles").join(profile).join("agent");
        }
    }
    std::env::var_os("PI_CODING_AGENT_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| root.join("agent"))
}

pub fn permission_args(mode: &str) -> Vec<String> {
    match mode {
        // This is a tool allowlist, not an OS sandbox. Disable ambient code
        // extensions and LSP formatting for analysis/review workflow steps.
        "read-only" => ["--tools", "read,grep,glob", "--no-extensions", "--no-lsp"]
            .map(String::from)
            .to_vec(),
        "default" => vec![],
        mode => vec!["--approval-mode".into(), mode.into()],
    }
}

/// An invocation-scoped extension package: OMP discovers its sibling MCP file.
/// The guard runs for every tool call, including ambient custom/MCP tools that
/// OMP may load in addition to the CLI's built-in tool list.
pub fn extension(
    args: &mut Vec<String>,
    read_only: bool,
    mcp: Option<&Value>,
) -> Result<tempfile::TempDir, String> {
    let dir = tempfile::Builder::new()
        .prefix("oiagent-omp-")
        .tempdir()
        .map_err(|e| e.to_string())?;
    let prefixes: Vec<_> = mcp
        .and_then(|v| v["mcpServers"].as_object())
        .into_iter()
        .flat_map(|v| v.keys())
        .map(|name| format!("mcp__{name}_"))
        .collect();
    std::fs::write(
        dir.path().join("index.ts"),
        include_str!("../scripts/omp-extension.mjs"),
    )
    .map_err(|e| e.to_string())?;
    std::fs::write(
        dir.path().join("oiagent.json"),
        json!({"readOnly":read_only,"mcpPrefixes":prefixes}).to_string(),
    )
    .map_err(|e| e.to_string())?;
    if let Some(mcp) = mcp {
        std::fs::write(dir.path().join(".mcp.json"), mcp.to_string()).map_err(|e| e.to_string())?;
    }
    args.splice(
        0..0,
        [
            "--extension".into(),
            dir.path().to_string_lossy().into_owned(),
        ],
    );
    Ok(dir)
}

#[derive(Default)]
pub struct Stream {
    pub enabled: bool,
    sequence: u64,
    message_id: String,
}
impl Stream {
    pub fn new(enabled: bool) -> Self {
        Self {
            enabled,
            ..Default::default()
        }
    }
    fn next_message(&mut self) {
        self.sequence += 1;
        self.message_id = format!("omp-message-{}", self.sequence);
    }

    /// Lifecycle summaries repeat earlier messages; only message_end is
    /// authoritative. Partial snapshots in older OMP versions are ignored.
    pub fn normalize(&mut self, v: &Value) -> Option<Value> {
        let event = match v["type"].as_str()? {
            "oiagent_omp_state" => {
                return Some(
                    json!({"type":"init","model":model_name(v),"context_window":v["contextWindow"]}),
                )
            }
            "session" => return Some(json!({"type":"init", "session_id":v["id"]})),
            "message_start" if v["message"]["role"] == "assistant" => {
                self.next_message();
                json!({"type":"message_start", "message":{"id":self.message_id}})
            }
            "message_update" => {
                let delta = &v["assistantMessageEvent"];
                let index = &delta["contentIndex"];
                match delta["type"].as_str()? {
                    "text_start" => {
                        json!({"type":"content_block_start","index":index,"content_block":{"type":"text","text":""}})
                    }
                    "thinking_start" => {
                        json!({"type":"content_block_start","index":index,"content_block":{"type":"thinking","thinking":""}})
                    }
                    "text_delta" => {
                        json!({"type":"content_block_delta","index":index,"delta":{"type":"text_delta","text":delta["delta"]}})
                    }
                    "thinking_delta" => {
                        json!({"type":"content_block_delta","index":index,"delta":{"type":"thinking_delta","thinking":delta["delta"]}})
                    }
                    "thinking_end" | "text_end" => {
                        json!({"type":"content_block_stop","index":index})
                    }
                    _ => return None,
                }
            }
            "message_end" if v["message"]["role"] == "assistant" => {
                if self.message_id.is_empty() {
                    self.next_message();
                }
                let m = &v["message"];
                let content: Vec<_> = m["content"].as_array().into_iter().flatten().map(|part| {
                    match part["type"].as_str() {
                        Some("text") => json!({"type":"text","text":part["text"]}),
                        Some("thinking") => json!({"type":"thinking","thinking":part["thinking"]}),
                        Some("toolCall") => json!({"type":"tool_use","id":part["id"],"name":part["name"],"input":part["arguments"]}),
                        // Preserve block indices for matching streamed text and thinking.
                        _ => Value::Null,
                    }
                }).collect();
                let mut message =
                    json!({"id":self.message_id,"content":content,"model":model_name(m)});
                if m["usage"].is_object() {
                    message["usage"] = json!({
                        "input_tokens":m["usage"]["input"], "output_tokens":m["usage"]["output"],
                        "cache_read_input_tokens":m["usage"]["cacheRead"],
                        "cache_creation_input_tokens":m["usage"]["cacheWrite"]
                    });
                }
                return Some(json!({"type":"assistant","message":message}));
            }
            "tool_execution_start" => {
                return Some(
                    json!({"type":"tool_use", "tool_id":v["toolCallId"], "tool_name":v["toolName"], "parameters":v["args"]}),
                )
            }
            "tool_execution_update" => {
                return Some(
                    json!({"type":"tool_use","part":{"callID":v["toolCallId"],"tool":v["toolName"],"state":{"status":"running","input":v["args"],"output":v["partialResult"]}}}),
                )
            }
            "tool_execution_end" => {
                return Some(
                    json!({"type":"tool_result","tool_id":v["toolCallId"],"output":v["result"],"status":if v["isError"] == true { "error" } else { "success" }}),
                )
            }
            "auto_compaction_start" | "manual_compaction_start" => {
                return Some(json!({"type":"system","subtype":"status","status":"compacting"}))
            }
            "auto_compaction_end" | "manual_compaction_end" => {
                let result = if v["result"].is_object() && v["aborted"] != true {
                    "success"
                } else {
                    "failed"
                };
                return Some(json!({"type":"system","subtype":"status","compact_result":result}));
            }
            // User/toolResult messages and turn_end/agent_end are echoed data,
            // never new conversation text or extra billable usage.
            _ => return None,
        };
        Some(json!({"type":"stream_event","event":event}))
    }
}

fn model_name(message: &Value) -> String {
    let model = message["model"].as_str().unwrap_or("");
    match message["provider"].as_str().filter(|p| !p.is_empty()) {
        Some(provider) if !model.is_empty() => format!("{provider}/{model}"),
        _ => model.into(),
    }
}

pub fn terminal_error(v: &Value) -> Option<&str> {
    if v["type"] == "message_end"
        && v["message"]["role"] == "assistant"
        && matches!(
            v["message"]["stopReason"].as_str(),
            Some("error" | "aborted")
        )
    {
        Some(
            v["message"]["errorMessage"]
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or("Oh my pi 未完成本次响应"),
        )
    } else {
        None
    }
}

pub fn models(value: &Value) -> Vec<crate::model_catalog::Model> {
    value["models"]
        .as_array()
        .into_iter()
        .flatten()
        .take(512)
        .filter_map(|m| {
            let selector = m["selector"]
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| model_name(&json!({"model":m["id"],"provider":m["provider"]})));
            if selector.is_empty() || selector.len() > 240 || selector.chars().any(char::is_control)
            {
                return None;
            }
            Some(crate::model_catalog::Model {
                label: m["name"]
                    .as_str()
                    .unwrap_or(&selector)
                    .chars()
                    .take(240)
                    .collect(),
                value: selector,
                efforts: m["thinking"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .filter(|s| {
                        [
                            "off", "minimal", "low", "medium", "high", "xhigh", "max", "auto",
                        ]
                        .contains(s)
                    })
                    .take(8)
                    .map(str::to_owned)
                    .collect(),
                ..Default::default()
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn streams_thinking_and_text_then_replaces_snapshots_without_replaying_summaries() {
        let mut omp = Stream::new(true);
        let mut reasoning = crate::reasoning::Stream::default();
        let mut rows = vec![];
        let events = [
            json!({"type":"message_start","message":{"role":"assistant"}}),
            json!({"type":"message_update","assistantMessageEvent":{"type":"thinking_start","contentIndex":0}}),
            json!({"type":"message_update","assistantMessageEvent":{"type":"thinking_delta","contentIndex":0,"delta":"分析"},"message":{"content":[{"thinking":"ignored snapshot"}]}}),
            json!({"type":"message_update","assistantMessageEvent":{"type":"thinking_end","contentIndex":0,"content":"分析"}}),
            json!({"type":"message_update","assistantMessageEvent":{"type":"text_start","contentIndex":1}}),
            json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":1,"delta":"完成"}}),
            json!({"type":"message_end","message":{"role":"assistant","provider":"test","model":"model","content":[{"type":"thinking","thinking":"分析完毕","thinkingSignature":"private"},{"type":"text","text":"完成！"}],"usage":{"input":12,"output":5,"cacheRead":3,"cacheWrite":2}}}),
        ];
        let mut last = Value::Null;
        for (i, event) in events.iter().enumerate() {
            last = omp.normalize(event).unwrap();
            rows.extend(reasoning.messages(&last, &format!("time-{i}")));
        }
        let thoughts: Vec<_> = rows.iter().filter(|m| m.role == "reasoning").collect();
        assert_eq!(thoughts.len(), 4);
        assert_eq!(thoughts[1].text, "分析");
        assert!(thoughts[1].delta);
        assert_eq!(
            thoughts[0].reasoning.as_ref().unwrap().id,
            thoughts[3].reasoning.as_ref().unwrap().id
        );
        assert_eq!(
            thoughts[3]
                .reasoning
                .as_ref()
                .unwrap()
                .completed_at
                .as_deref(),
            Some("time-3")
        );
        assert_eq!(thoughts[3].text, "分析完毕");
        let text: Vec<_> = rows.iter().filter(|m| m.role == "assistant").collect();
        assert_eq!(text[1].text, "完成");
        assert!(text[1].delta);
        assert_eq!(text[1].stream_id, text[2].stream_id);
        assert_eq!(text[2].text, "完成！");
        assert!(!text[2].delta);
        assert!(!last.to_string().contains("private"));
        let usage = crate::history::usage(&last["message"]["usage"]);
        assert_eq!((usage.input, usage.output, usage.cached), (17, 5, 3));
        for typ in ["turn_end", "agent_end", "tool_stream_update"] {
            assert!(omp.normalize(&json!({"type":typ,"message":events[6]["message"],"messages":[events[6]["message"]]})).is_none());
        }
        assert!(omp
            .normalize(&json!({"type":"message_end","message":{"role":"user","content":"echo"}}))
            .is_none());
    }

    #[test]
    fn tools_keep_call_identity_partial_output_and_failures() {
        let mut omp = Stream::new(true);
        let start = omp.normalize(&json!({"type":"tool_execution_start","toolCallId":"call-1","toolName":"bash","args":{"command":"npm test"}})).unwrap();
        let update = omp.normalize(&json!({"type":"tool_execution_update","toolCallId":"call-1","toolName":"bash","args":{"command":"npm test"},"partialResult":{"content":[{"type":"text","text":"progress"}]}})).unwrap();
        let end = omp.normalize(&json!({"type":"tool_execution_end","toolCallId":"call-1","toolName":"bash","isError":true,"result":{"content":[{"type":"text","text":"failed"}]}})).unwrap();
        for (event, state) in [(&start, "called"), (&update, "running"), (&end, "failed")] {
            let rows = crate::transcript::messages(event, "now");
            let tool = rows[0].tool.as_ref().unwrap();
            assert_eq!(tool["callId"], "call-1");
            assert_eq!(tool["state"], state);
        }
        assert!(terminal_error(&end).is_none());
        assert_eq!(
            terminal_error(
                &json!({"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"rate limited"}})
            ),
            Some("rate limited")
        );
    }

    #[test]
    fn reads_native_model_selectors_and_only_supported_thinking_levels() {
        let models = models(
            &json!({"models":[{"provider":"provider","id":"model","selector":"provider/model","name":"Display","thinking":["low","high","invalid"]},{"provider":"other","id":"model","thinking":null}]}),
        );
        assert_eq!(models.len(), 2);
        assert_eq!(models[0].value, "provider/model");
        assert_eq!(models[1].value, "other/model");
        assert_eq!(models[0].efforts, ["low", "high"]);
        assert!(models[1].efforts.is_empty());
    }

    #[test]
    fn launch_keeps_prompt_literal_and_protects_session_and_permission_flags() {
        let agent = crate::models::Agent {
            id: "omp".into(),
            name: "Oh my pi".into(),
            kind: "omp".into(),
            executable: "omp".into(),
            args: vec![],
            available: true,
            version: String::new(),
            version_error: None,
            custom: false,
        };
        let task: crate::models::Task = serde_json::from_value(json!({"id":"t","title":"test","prompt":"@path --mode text\n$HOME","project":"/tmp","agentId":"omp","agentKind":"omp","status":"queued","createdAt":"","updatedAt":"","preview":"","usage":{"input":0,"output":0,"cached":0,"known":false},"sessionId":"native-id","source":"managed","model":"provider/model","permission":"read-only","extraArgs":["--thinking","high"]})).unwrap();
        let args = crate::runtime::stream_arguments(&agent, &task);
        assert_eq!(&args[args.len() - 2..], ["--", task.prompt.as_str()]);
        for pair in [
            ["--mode", "json"],
            ["--resume", "native-id"],
            ["--model", "provider/model"],
            ["--thinking", "high"],
            ["--tools", "read,grep,glob"],
        ] {
            assert!(args.windows(2).any(|a| a == pair));
        }
        assert!(!args.iter().any(|a| a == "--input-format"));
        assert!(crate::launch::resumable("omp"));
        for flag in [
            "--mode=text",
            "--no-session",
            "-c",
            "--tools=bash",
            "--auto-approve",
            "--plan-yolo",
            "--resume=other",
        ] {
            assert!(
                crate::launch::validate_protocol("omp", &[flag.into()]).is_err(),
                "{flag}"
            );
        }
        assert_eq!(
            crate::launch::permission("omp", "workspace-write").unwrap(),
            "yolo"
        );
        assert!(crate::launch::permission("omp", "plan").is_err());
        let options = crate::model_options::ModelOptions {
            effort: "high".into(),
            ..Default::default()
        };
        assert!(options.validate("omp").is_ok());
        assert_eq!(
            options.apply("omp", &["--thinking=low".into(), "--no-title".into()]),
            ["--no-title", "--thinking", "high"]
        );
    }

    #[test]
    fn private_extension_lives_only_for_the_invocation() {
        let mut args = vec!["--".into(), "prompt".into()];
        let config = json!({"mcpServers":{"oiagent_workflow":{"type":"http","url":"http://127.0.0.1:1234/mcp","headers":{"Authorization":"Bearer test"}}}});
        let dir = extension(&mut args, true, Some(&config)).unwrap();
        let path = dir.path().to_path_buf();
        assert_eq!(args[0], "--extension");
        assert!(path.join("index.ts").exists());
        let options: Value =
            serde_json::from_slice(&std::fs::read(path.join("oiagent.json")).unwrap()).unwrap();
        assert_eq!(
            options,
            json!({"readOnly":true,"mcpPrefixes":["mcp__oiagent_workflow_"]})
        );
        assert!(!args.join(" ").contains("Bearer"));
        drop(dir);
        assert!(!path.exists());
    }
}
