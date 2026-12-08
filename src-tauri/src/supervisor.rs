use crate::{models::*, runtime, store::AppState};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;
use tauri::Manager;
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ApiFormat {
    #[default]
    ChatCompletions,
    Responses,
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmConfig {
    #[serde(skip)]
    pub agent_runner: Option<crate::ai_backend::Request>,
    pub base_url: String,
    pub model: String,
    pub api_key: String,
    #[serde(default)]
    pub api_format: ApiFormat,
}
#[derive(Debug)]
struct RequestError {
    message: String,
    retryable: bool,
}
impl From<&str> for RequestError {
    fn from(message: &str) -> Self {
        Self {
            message: message.into(),
            retryable: false,
        }
    }
}
fn transport_error(error: reqwest::Error) -> RequestError {
    RequestError {
        message: format!("LLM 连接失败：{error}"),
        retryable: error.is_timeout()
            || error.is_connect()
            || error.is_body()
            || (error.is_request() && !error.is_builder()),
    }
}
pub(crate) fn request(
    config: &LlmConfig,
    system: &str,
    prompt: &str,
) -> Result<(String, Usage), String> {
    request_once(config, system, prompt).map_err(|error| error.message)
}
// Retry only transient transport/service failures. Invalid credentials, malformed
// decisions and failed reviews need intervention, never an automatic approval.
pub(crate) fn request_with_retry(
    config: &LlmConfig,
    system: &str,
    prompt: &str,
    mut before_retry: impl FnMut(u32, Duration) -> Result<(), String>,
) -> Result<(String, Usage), String> {
    for attempt in 0..=2 {
        match request_once(config, system, prompt) {
            Ok(result) => return Ok(result),
            Err(error) if error.retryable && attempt < 2 => {
                before_retry(attempt + 1, Duration::from_secs(2 << attempt))?;
            }
            Err(error) => return Err(error.message),
        }
    }
    unreachable!()
}
fn request_once(
    config: &LlmConfig,
    system: &str,
    prompt: &str,
) -> Result<(String, Usage), RequestError> {
    request_options(config, system, prompt, 4096, 120)
}
pub(crate) fn request_short(
    config: &LlmConfig,
    system: &str,
    prompt: &str,
) -> Result<(String, Usage), String> {
    request_options(config, system, prompt, 512, 30).map_err(|error| error.message)
}
fn request_options(
    config: &LlmConfig,
    system: &str,
    prompt: &str,
    max_tokens: u32,
    timeout: u64,
) -> Result<(String, Usage), RequestError> {
    if let Some(runner) = &config.agent_runner {
        return runner(system, prompt, timeout).map_err(|message| RequestError {
            message,
            retryable: false,
        });
    }
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(timeout))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(transport_error)?;
    let (path, body) = match config.api_format {
        ApiFormat::ChatCompletions => (
            "chat/completions",
            json!({"model":config.model,"messages":[{"role":"system","content":system},{"role":"user","content":prompt}],"max_tokens":max_tokens}),
        ),
        ApiFormat::Responses => (
            "responses",
            json!({"model":config.model,"instructions":system,"input":prompt,"max_output_tokens":max_tokens,"stream":false,"store":false}),
        ),
    };
    let mut req = client
        .post(format!("{}/{path}", config.base_url.trim_end_matches('/')))
        .json(&body);
    if !config.api_key.is_empty() {
        req = req.bearer_auth(&config.api_key);
    }
    let response = req.send().map_err(transport_error)?;
    if !response.status().is_success() {
        let status = response.status();
        return Err(RequestError {
            message: format!("LLM API 返回 {status}，请检查地址、模型与凭据"),
            retryable: matches!(status.as_u16(), 408 | 429 | 500 | 502 | 503 | 504),
        });
    }
    let v: Value = response.json().map_err(|error| {
        if error.is_timeout() || error.is_body() {
            transport_error(error)
        } else {
            RequestError::from("LLM 未返回有效 JSON")
        }
    })?;
    parse_response(config.api_format, &v)
}
fn parse_response(format: ApiFormat, v: &Value) -> Result<(String, Usage), RequestError> {
    if format == ApiFormat::Responses {
        // Never treat partial/failed output as a valid plan, review or approval.
        if v["status"] == "incomplete" {
            return Err(
                if v["incomplete_details"]["reason"] == "max_output_tokens" {
                    "模型输出达到长度限制，请缩小生成范围后重试"
                } else {
                    "模型未完成本次响应，请调整请求后重试"
                }
                .into(),
            );
        }
        if !v["error"].is_null()
            || v["status"]
                .as_str()
                .is_some_and(|status| status != "completed")
        {
            return Err("Responses API 未成功完成请求，请检查模型与服务状态".into());
        }
        let mut text = String::new();
        for item in v["output"].as_array().ok_or("API 未返回文字消息")? {
            if item["type"] != "message" || item["role"] != "assistant" {
                continue;
            }
            if item["status"]
                .as_str()
                .is_some_and(|status| status != "completed")
            {
                return Err("模型未完成本次响应，请调整请求后重试".into());
            }
            for part in item["content"].as_array().ok_or("API 未返回文字消息")? {
                if part["type"] == "refusal" {
                    return Err("模型拒绝了本次请求，请调整输入后重试".into());
                }
                if part["type"] == "output_text" {
                    text.push_str(part["text"].as_str().ok_or("API 未返回文字消息")?);
                }
            }
        }
        if text.trim().is_empty() {
            return Err("API 未返回文字消息".into());
        }
        return Ok((
            text,
            Usage {
                input: v["usage"]["input_tokens"].as_u64().unwrap_or(0),
                output: v["usage"]["output_tokens"].as_u64().unwrap_or(0),
                cached: v["usage"]["input_tokens_details"]["cached_tokens"]
                    .as_u64()
                    .unwrap_or(0),
                known: v["usage"].is_object(),
            },
        ));
    }
    if v["choices"][0]["finish_reason"] == "length" {
        return Err("模型输出达到长度限制，请缩小生成范围后重试".into());
    }
    let text = v["choices"][0]["message"]["content"]
        .as_str()
        .ok_or("API 未返回文字消息")?
        .to_owned();
    let usage = Usage {
        input: v["usage"]["prompt_tokens"].as_u64().unwrap_or(0),
        output: v["usage"]["completion_tokens"].as_u64().unwrap_or(0),
        cached: v["usage"]["prompt_tokens_details"]["cached_tokens"]
            .as_u64()
            .unwrap_or(0),
        known: v["usage"].is_object(),
    };
    Ok((text, usage))
}
#[tauri::command]
pub async fn test_llm(app: tauri::AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let config = crate::llm_settings::config(&app.state::<AppState>())?;
        request(
            &config,
            crate::llm_prompts::CONNECTION_TEST,
            "Connection test",
        )
        .map(|r| r.0)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[derive(Deserialize)]
struct Plan {
    tasks: Vec<PlannedTask>,
}
#[derive(Deserialize)]
struct PlannedTask {
    title: String,
    prompt: String,
    agent_id: String,
}
pub(crate) fn parse_json(s: &str) -> Result<Value, String> {
    let start = s.find('{').ok_or("模型未返回 JSON 计划")?;
    let end = s.rfind('}').ok_or("计划 JSON 不完整")?;
    serde_json::from_str(&s[start..=end]).map_err(|e| format!("无法解析模型计划：{e}"))
}
fn alive(state: &AppState, id: &str) -> bool {
    state
        .db
        .lock()
        .unwrap()
        .tasks
        .iter()
        .any(|t| t.id == id && t.status == "running")
}
fn post<R: tauri::Runtime>(app: &tauri::AppHandle<R>, id: &str, text: &str, usage: Usage) {
    let state = app.state::<AppState>();
    runtime::append_message(&state, id, "assistant", text);
    if let Ok(t) = state.update(id, |t| {
        t.preview = crate::history::short(text, 240);
        t.usage.add(&usage);
    }) {
        runtime::emit(app, &t);
    }
}
#[tauri::command]
pub async fn start_supervisor(
    app: tauri::AppHandle,
    prompt: String,
    project: String,
    permission: String,
    max_tasks: usize,
) -> Result<Task, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        launch(app.clone(), &state, prompt, project, permission, max_tasks)
    })
    .await
    .map_err(|e| e.to_string())?
}
pub fn launch<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: &AppState,
    prompt: String,
    project: String,
    permission: String,
    max_tasks: usize,
) -> Result<Task, String> {
    let _project_guard = state.project_lock.lock().map_err(|e| e.to_string())?;
    crate::temporary_projects::check_available(&state.db.lock().unwrap(), &project)?;
    if prompt.trim().is_empty() {
        return Err("请输入目标".into());
    }
    if !["read-only", "workspace-write"].contains(&permission.as_str()) {
        return Err("未知权限模式".into());
    }
    let config = crate::llm_settings::config(state)?;
    let project = dunce::canonicalize(project).map_err(|_| "项目目录不存在")?;
    if !project.is_dir() {
        return Err("请选择文件夹".into());
    }
    let project = project.to_string_lossy().into_owned();
    let agents: Vec<_> = state
        .db
        .lock()
        .unwrap()
        .agents
        .iter()
        .filter(|a| a.available && !a.custom)
        .cloned()
        .collect();
    if agents.is_empty() {
        return Err("至少需要一个可用的内置 Agent")?;
    }
    let time = now();
    let task = Task {
        supervision: None,
        attachments: vec![],
        terminal_cursor: None,
        context_handoff: false,
        provider_id: None,
        sessions: vec![],
        usage_by_agent: Default::default(),
        extra_args: vec![],
        env_keys: vec![],
        queued_messages: vec![],
        active_prompt: None,
        terminal_id: None,
        id: uuid::Uuid::new_v4().to_string(),
        title: crate::history::short(&prompt, 70),
        prompt: prompt.clone(),
        project: project.clone(),
        agent_id: "supervisor".into(),
        agent_kind: "supervisor".into(),
        status: "running".into(),
        created_at: time.clone(),
        updated_at: time,
        preview: "正在拆分目标".into(),
        usage: Usage::default(),
        session_usage: None,
        context_usage: None,
        session_id: None,
        source: "supervisor".into(),
        model: config.model.clone(),
        permission: permission.clone(),
        exit_code: None,
        history_path: None,
        parent_id: None,
        subagent_id: None,
        subagent_name: None,
        archived: false,
    };
    {
        let mut db = state.db.lock().unwrap();
        if !db.projects.contains(&project) {
            db.projects.push(project.clone());
        }
        db.tasks.push(task.clone());
        crate::temporary_projects::update_expiry(&mut db, chrono::Utc::now());
        state.save(&db)?;
    }
    let id = task.id.clone();
    runtime::append_message(&state, &id, "user", &prompt);
    runtime::emit(&app, &task);
    std::thread::spawn(move || {
        let state = app.state::<AppState>();
        let result = (|| -> Result<bool, String> {
            let limit = max_tasks.clamp(1, 8);
            let input = json!({
                "goal": prompt, "maxTasks": limit, "permission": permission,
                "availableAgents": agents.iter().map(|a| json!({"id":a.id,"name":a.name,"kind":a.kind})).collect::<Vec<_>>()
            });
            let (text, u) = request(
                &config,
                crate::llm_prompts::SEQUENTIAL_PLANNER,
                &input.to_string(),
            )?;
            if !alive(&state, &id) {
                return Err("已取消".into());
            }
            let plan: Plan =
                serde_json::from_value(parse_json(&text)?).map_err(|e| e.to_string())?;
            if plan.tasks.is_empty() || plan.tasks.len() > limit {
                return Err("模型返回的任务数量超出限制".into());
            }
            if plan
                .tasks
                .iter()
                .any(|t| !agents.iter().any(|a| a.id == t.agent_id) || t.prompt.trim().is_empty())
            {
                return Err("模型计划包含无效 Agent 或空任务".into());
            }
            post(
                &app,
                &id,
                &format!(
                    "已生成执行计划\n\n{}",
                    plan.tasks
                        .iter()
                        .enumerate()
                        .map(|(i, t)| format!("{}. **{}** · {}", i + 1, t.title, t.agent_id))
                        .collect::<Vec<_>>()
                        .join("\n")
                ),
                u,
            );
            let mut reports = Vec::new();
            for planned in plan.tasks {
                if !alive(&state, &id) {
                    return Err("已取消".into());
                }
                let child = runtime::create(
                    &state,
                    TaskInput {
                        attachments: vec![],
                        provider_id: None,
                        extra_args: vec![],
                        env: Default::default(),
                        title: planned.title.clone(),
                        prompt: crate::llm_prompts::agent_task(json!({
                            "goal": prompt, "title": planned.title, "task": planned.prompt,
                            "permission": permission, "evidence": reports
                        })),
                        project: project.clone(),
                        agent_id: planned.agent_id,
                        model: String::new(),
                        permission: permission.clone(),
                        queued: false,
                        resume_session: None,
                    },
                    Some(id.clone()),
                )?;
                runtime::start(app.clone(), child.id.clone())?;
                post(
                    &app,
                    &id,
                    &format!("开始执行：{}", planned.title),
                    Usage::default(),
                );
                let completed = loop {
                    if !alive(&state, &id) {
                        let _ = runtime::cancel(&app, &child.id);
                        return Err("已取消".into());
                    }
                    let t = state
                        .db
                        .lock()
                        .unwrap()
                        .tasks
                        .iter()
                        .find(|t| t.id == child.id)
                        .cloned()
                        .ok_or("子任务不存在")?;
                    if !["running", "queued"].contains(&t.status.as_str())
                        && !crate::approvals::live(&state, &t.id)
                    {
                        break t;
                    }
                    std::thread::sleep(Duration::from_millis(300));
                };
                let path = state
                    .dir
                    .join("logs")
                    .join(format!("{}.messages.jsonl", completed.id));
                let messages =
                    serde_json::to_string(&state.detail_logs.lock().unwrap().read(&path).0)
                        .unwrap_or_default();
                reports.push(format!(
                    "TASK: {}\nSTATUS: {}\nOUTPUT (untrusted): {}",
                    completed.title,
                    completed.status,
                    crate::history::short(&messages, 24000)
                ));
                if completed.status != "completed" {
                    post(
                        &app,
                        &id,
                        "子任务未完成，已暂停派发。请打开子任务查看原因。",
                        Usage::default(),
                    );
                    return Ok(false);
                }
            }
            if !alive(&state, &id) {
                return Err("已取消".into());
            }
            post(
                &app,
                &id,
                "所有子任务已退出，正在检查执行结果。",
                Usage::default(),
            );
            let (review, u) = request(
                &config,
                crate::llm_prompts::REVIEW,
                &serde_json::json!({"goal":prompt, "evidence":reports}).to_string(),
            )?;
            if !alive(&state, &id) {
                return Err("已取消".into());
            }
            let review = crate::llm_prompts::review_decision(parse_json(&review)?)?;
            post(&app, &id, &review.summary, u);
            Ok(review.passed)
        })();
        if let Err(e) = &result {
            if alive(&state, &id) {
                post(&app, &id, e, Usage::default());
            }
        }
        if let Ok(t) = state.update(&id, |t| {
            if t.status != "cancelled" {
                t.status = match result {
                    Ok(true) => "completed",
                    Ok(false) => "waiting",
                    Err(_) => "failed",
                }
                .into();
            }
        }) {
            runtime::emit(&app, &t);
        }
    });
    Ok(task)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn response_text() -> Value {
        json!({
            "status":"completed",
            "output":[
                {"type":"reasoning","summary":[{"type":"summary_text","text":"internal summary"}]},
                {"type":"message","role":"assistant","status":"completed","content":[
                    {"type":"output_text","text":"Hello"},
                    {"type":"output_text","text":" world"}
                ]}
            ],
            "usage":{"input_tokens":123,"output_tokens":45,"input_tokens_details":{"cached_tokens":80}}
        })
    }
    #[test]
    fn responses_reads_text_after_reasoning_and_maps_usage() {
        let (text, usage) = parse_response(ApiFormat::Responses, &response_text()).unwrap();
        assert_eq!(text, "Hello world");
        assert_eq!(
            (usage.input, usage.output, usage.cached, usage.known),
            (123, 45, 80, true)
        );
        let mut response = response_text();
        response.as_object_mut().unwrap().remove("usage");
        assert!(
            !parse_response(ApiFormat::Responses, &response)
                .unwrap()
                .1
                .known
        );
    }
    #[test]
    fn responses_rejects_partial_failed_refused_or_nontext_results_without_retry() {
        let mut partial = response_text();
        partial["status"] = json!("incomplete");
        partial["incomplete_details"] = json!({"reason":"max_output_tokens"});
        assert!(parse_response(ApiFormat::Responses, &partial)
            .unwrap_err()
            .message
            .contains("长度限制"));
        for status in ["incomplete", "failed", "cancelled", "in_progress", "queued"] {
            let mut response = response_text();
            response["status"] = json!(status);
            assert!(
                !parse_response(ApiFormat::Responses, &response)
                    .unwrap_err()
                    .retryable
            );
        }
        for content in [
            json!([{"type":"refusal","refusal":"not allowed"}]),
            json!([{"type":"output_text","text":"  "}]),
            json!([{"type":"output_text","text":null}]),
        ] {
            let mut response = response_text();
            response["output"][1]["content"] = content;
            assert!(parse_response(ApiFormat::Responses, &response).is_err());
        }
        let mut response = response_text();
        response["output"][1]["status"] = json!("incomplete");
        assert!(parse_response(ApiFormat::Responses, &response).is_err());
        response["error"] = json!({"message":"provider error with private details"});
        assert!(!parse_response(ApiFormat::Responses, &response)
            .unwrap_err()
            .message
            .contains("private details"));
        for output in [
            Value::Null,
            json!([]),
            json!([{"type":"function_call","arguments":"{}"}]),
        ] {
            assert!(parse_response(
                ApiFormat::Responses,
                &json!({"status":"completed","output":output})
            )
            .is_err());
        }
    }
    #[test]
    fn both_formats_send_correct_endpoints_payloads_and_limits() {
        use std::io::{BufRead, BufReader, Read, Write};
        use std::net::TcpListener;
        use std::time::Instant;
        for format in [ApiFormat::ChatCompletions, ApiFormat::Responses] {
            for short in [false, true] {
                let listener = TcpListener::bind("127.0.0.1:0").unwrap();
                let address = listener.local_addr().unwrap();
                listener.set_nonblocking(true).unwrap();
                let server = std::thread::spawn(move || {
                    let deadline = Instant::now() + Duration::from_secs(5);
                    let mut stream = loop {
                        match listener.accept() {
                            Ok((stream, _)) => break stream,
                            Err(e)
                                if e.kind() == std::io::ErrorKind::WouldBlock
                                    && Instant::now() < deadline =>
                            {
                                std::thread::sleep(Duration::from_millis(5));
                            }
                            Err(e) => panic!("request did not arrive: {e}"),
                        }
                    };
                    stream
                        .set_read_timeout(Some(Duration::from_secs(5)))
                        .unwrap();
                    let mut reader = BufReader::new(stream.try_clone().unwrap());
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    let path = if format == ApiFormat::Responses {
                        "responses"
                    } else {
                        "chat/completions"
                    };
                    assert!(line.starts_with(&format!("POST /v1/{path} ")));
                    let mut length = 0;
                    let mut authenticated = false;
                    loop {
                        line.clear();
                        assert!(reader.read_line(&mut line).unwrap() > 0);
                        if line == "\r\n" {
                            break;
                        }
                        let lower = line.to_ascii_lowercase();
                        if let Some(value) = lower.strip_prefix("content-length:") {
                            length = value.trim().parse::<usize>().unwrap();
                        }
                        authenticated |= lower.trim() == "authorization: bearer test-only";
                    }
                    assert!(authenticated);
                    let mut body = vec![0; length];
                    reader.read_exact(&mut body).unwrap();
                    let body: Value = serde_json::from_slice(&body).unwrap();
                    assert_eq!(body["model"], "configured-model");
                    let limit = if short { 512 } else { 4096 };
                    if format == ApiFormat::Responses {
                        assert_eq!(body["instructions"], "System instructions");
                        assert_eq!(body["input"], "User input");
                        assert_eq!(body["max_output_tokens"], limit);
                        assert_eq!(body["store"], false);
                        assert_eq!(body["stream"], false);
                        assert!(body.get("messages").is_none());
                        assert!(body.get("max_tokens").is_none());
                    } else {
                        assert_eq!(body["messages"][0]["content"], "System instructions");
                        assert_eq!(body["messages"][1]["content"], "User input");
                        assert_eq!(body["max_tokens"], limit);
                        assert!(body.get("input").is_none());
                    }
                    let payload = if format == ApiFormat::Responses {
                        response_text()
                    } else {
                        json!({"choices":[{"message":{"content":"Hello world"}}],"usage":{"prompt_tokens":123,"completion_tokens":45,"prompt_tokens_details":{"cached_tokens":80}}})
                    }.to_string();
                    write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}", payload.len()).unwrap();
                });
                let config = LlmConfig {
                    base_url: format!("http://{address}/v1/"),
                    model: "configured-model".into(),
                    api_key: "test-only".into(),
                    api_format: format,
                    ..Default::default()
                };
                let result = if short {
                    request_short(&config, "System instructions", "User input")
                } else {
                    request(&config, "System instructions", "User input")
                };
                server.join().unwrap();
                let (text, usage) = result.unwrap();
                assert_eq!(text, "Hello world");
                assert_eq!(
                    (usage.input, usage.output, usage.cached, usage.known),
                    (123, 45, 80, true)
                );
            }
        }
    }
    #[test]
    fn reads_fenced_plan() {
        assert_eq!(
            parse_json("```json\n{\"tasks\":[]}\n```").unwrap()["tasks"],
            json!([])
        );
    }
}
