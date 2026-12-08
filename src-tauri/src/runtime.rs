use crate::{
    discovery,
    history::{short, string, text_content, usage},
    models::*,
    store::AppState,
};
#[cfg(test)]
use serde_json::json;
use serde_json::Value;
use std::{
    fs::OpenOptions,
    io::{BufRead, BufReader, Write},
    process::Stdio,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{Emitter, Manager};

/// Consecutive `try_wait` failures before a monitor stops waiting and treats the child as gone.
pub(crate) const WAIT_ERROR_LIMIT: u32 = 20;

pub fn arguments(agent: &Agent, task: &Task) -> Vec<String> {
    let mode = crate::launch::permission(&agent.kind, &task.permission)
        .unwrap_or_else(|_| task.permission.clone());
    let mut a = Vec::<String>::new();
    match agent.kind.as_str() {
        "codex" => {
            a.extend(
                [
                    "exec",
                    "--json",
                    "--color",
                    "never",
                    "--skip-git-repo-check",
                ]
                .map(String::from),
            );
            if mode == "yolo" {
                a.push("--dangerously-bypass-approvals-and-sandbox".into());
            } else {
                a.extend(["--sandbox".into(), mode.clone()]);
            }
            if !task.model.is_empty() && task.model != "默认模型" {
                a.extend(["--model".into(), task.model.clone()]);
            }
            if let Some(s) = &task.session_id {
                a.extend(["resume".into(), s.clone()]);
            }
            a.extend(["--".into(), task.prompt.clone()]);
        }
        "claude" | "qodercn" => {
            a.extend(
                [
                    "-p",
                    "--output-format",
                    "stream-json",
                    "--permission-mode",
                    &mode,
                ]
                .map(String::from),
            );
            if agent.kind == "claude" {
                a.extend(["--verbose".into(), "--include-partial-messages".into()]);
            }
            if !task.model.is_empty() && task.model != "默认模型" {
                a.extend(["--model".into(), task.model.clone()]);
            }
            if let Some(s) = &task.session_id {
                a.extend(["--resume".into(), s.clone()]);
            }
            a.extend(["--".into(), task.prompt.clone()]);
        }
        "qwen" => {
            a.extend(
                ["--output-format", "stream-json", "--approval-mode", &mode].map(String::from),
            );
            if !task.model.is_empty() && task.model != "默认模型" {
                a.extend(["--model".into(), task.model.clone()]);
            }
            if let Some(s) = &task.session_id {
                a.extend(["--resume".into(), s.clone()]);
            }
            a.extend(["-p".into(), task.prompt.clone()]);
        }
        "gemini" => {
            a.extend(
                ["--output-format", "stream-json", "--approval-mode", &mode].map(String::from),
            );
            if !task.model.is_empty() && task.model != "默认模型" {
                a.extend(["--model".into(), task.model.clone()]);
            }
            if let Some(s) = &task.session_id {
                a.extend(["--resume".into(), s.clone()]);
            }
            a.extend(["--prompt".into(), task.prompt.clone()]);
        }
        "opencode" => {
            a.extend(["run", "--format", "json", "--agent", &mode].map(String::from));
            if !task.model.is_empty() && task.model != "默认模型" {
                a.extend(["--model".into(), task.model.clone()]);
            }
            if let Some(s) = &task.session_id {
                a.extend(["--session".into(), s.clone()]);
            }
            a.extend(["--".into(), task.prompt.clone()]);
        }
        "omp" => {
            a.extend(["--mode", "json", "--no-pty", "--no-title"].map(String::from));
            a.extend(crate::omp::permission_args(&mode));
            if !task.model.is_empty() && task.model != "默认模型" {
                a.extend(["--model".into(), task.model.clone()]);
            }
            if let Some(session) = &task.session_id {
                a.extend(["--resume".into(), session.clone()]);
            }
            a.extend(["--".into(), task.prompt.clone()]);
        }
        "aider" => {
            a.extend(
                [
                    "--no-pretty",
                    "--no-stream",
                    "--no-auto-commits",
                    "--no-dirty-commits",
                ]
                .map(String::from),
            );
            a.extend(["--chat-mode".into(), mode.clone()]);
            if !task.model.is_empty() && task.model != "默认模型" {
                a.extend(["--model".into(), task.model.clone()]);
            }
            a.extend(["--message".into(), task.prompt.clone()]);
        }
        "goose" => {
            a.extend(["run", "--output-format", "text"].map(String::from));
            if !task.model.is_empty() && task.model != "默认模型" {
                a.extend(["--model".into(), task.model.clone()]);
            }
            a.extend(["--text".into(), task.prompt.clone()]);
        }
        _ => {
            let mut replaced = false;
            for arg in &agent.args {
                if arg.contains("{prompt}") {
                    replaced = true;
                }
                a.push(crate::launch::expand_argument(
                    arg,
                    &task.prompt,
                    &task.project,
                ));
            }
            if !replaced {
                a.push(task.prompt.clone());
            }
        }
    }
    let index = match agent.kind.as_str() {
        "codex" | "claude" | "qwen" | "gemini" | "opencode" | "omp" | "aider" | "goose"
        | "qodercn" => a.len().saturating_sub(2),
        _ => 0,
    };
    a.splice(index..index, task.extra_args.clone());
    if !agent.custom {
        a.splice(
            index..index,
            crate::attachments::arguments(&agent.kind, &task.attachments),
        );
    }
    // argparse/yargs/clap may interpret a leading '-' as another option even
    // when it is a separate argv value. Bind it explicitly to its prompt flag.
    if matches!(agent.kind.as_str(), "gemini" | "aider" | "goose") && task.prompt.starts_with('-') {
        let prompt = a.pop().unwrap();
        let flag = a.pop().unwrap();
        a.push(format!("{flag}={prompt}"));
    }
    a
}
/// Build the actual pipe protocol invocation; interactive agents receive prompts
/// over stdin, so neither a prompt flag nor user text belongs in argv.
pub fn stream_arguments(agent: &Agent, task: &Task) -> Vec<String> {
    let mut args = arguments(agent, task);
    if crate::approvals::supports(agent) {
        args.truncate(args.len().saturating_sub(2)); // Prompt goes through stdin, not argv.
        args.extend(["--input-format".into(), "stream-json".into()]);
        if matches!(agent.kind.as_str(), "claude" | "qodercn") {
            args.push("--replay-user-messages".into());
        }
        if matches!(agent.kind.as_str(), "claude" | "qodercn") {
            args.extend(["--permission-prompt-tool".into(), "stdio".into()]);
        } else {
            args.push("--channel=SDK".into());
        }
    }
    args
}

pub fn create(state: &AppState, input: TaskInput, parent: Option<String>) -> Result<Task, String> {
    create_scoped(state, input, parent, false, None)
}
pub fn create_internal(state: &AppState, input: TaskInput) -> Result<Task, String> {
    create_scoped(state, input, None, true, None)
}
pub(crate) fn create_scheduled(
    state: &AppState,
    input: TaskInput,
    id: String,
) -> Result<Task, String> {
    create_scoped(state, input, None, false, Some(id))
}
fn create_scoped(
    state: &AppState,
    input: TaskInput,
    parent: Option<String>,
    internal: bool,
    scheduled_id: Option<String>,
) -> Result<Task, String> {
    let _project_guard = state.project_lock.lock().map_err(|e| e.to_string())?;
    if state
        .shutting_down
        .load(std::sync::atomic::Ordering::Acquire)
    {
        return Err("应用正在退出".into());
    }
    crate::attachments::validate(&state.dir, &input.attachments)?;
    if input.prompt.trim().is_empty() && input.attachments.is_empty() {
        return Err("请输入任务内容".into());
    }
    if !input.attachments.is_empty() && crate::commands::slash(&input.prompt).is_some() {
        return Err("斜杠命令不能附带文件，请单独发送附件".into());
    }
    crate::launch::validate(&input.extra_args, &input.env)?;
    let project = dunce::canonicalize(&input.project).map_err(|_| "项目目录不存在")?;
    if !project.is_dir() {
        return Err("请选择文件夹".into());
    }
    let mut db = state.db.lock().map_err(|e| e.to_string())?;
    if scheduled_id
        .as_ref()
        .is_some_and(|id| db.tasks.iter().any(|task| &task.id == id))
    {
        return Err("本次定时任务已创建".into());
    }
    crate::temporary_projects::check_available(&db, &project.to_string_lossy())?;
    let agent = db
        .agents
        .iter()
        .find(|a| a.id == input.agent_id && a.available)
        .ok_or("Agent 不可用，请先扫描或添加程序")?
        .clone();
    if let Some(id) = &input.provider_id {
        if agent.kind != "claude" || !db.providers.iter().any(|p| &p.id == id) {
            return Err("请选择有效的 Claude Code API 配置".into());
        }
    }
    crate::launch::validate_protocol(&agent.kind, &input.extra_args)?;
    let permission = crate::launch::permission(&agent.kind, &input.permission)?;
    let time = now();
    let explicit_title = !input.title.trim().is_empty();
    let fallback_title = input
        .attachments
        .first()
        .map(|a| a.name.clone())
        .unwrap_or_default();
    let task = Task {
        supervision: None,
        attachments: input.attachments,
        terminal_cursor: None,
        context_handoff: false,
        provider_id: input.provider_id,
        sessions: vec![],
        usage_by_agent: Default::default(),
        extra_args: input.extra_args,
        env_keys: input.env.keys().cloned().collect(),
        queued_messages: vec![],
        active_prompt: None,
        terminal_id: None,
        id: scheduled_id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        title: if input.title.trim().is_empty() {
            if input.prompt.trim().is_empty() {
                fallback_title
            } else {
                short(&input.prompt, 70)
            }
        } else {
            input.title
        },
        prompt: input.prompt,
        project: project.to_string_lossy().into(),
        agent_id: agent.id,
        agent_kind: agent.kind,
        status: "queued".into(),
        created_at: time.clone(),
        updated_at: time,
        preview: "等待启动".into(),
        usage: Usage::default(),
        session_usage: None,
        context_usage: None,
        session_id: input.resume_session,
        source: if internal { "internal" } else { "managed" }.into(),
        model: input.model,
        permission,
        exit_code: None,
        history_path: None,
        parent_id: parent,
        subagent_id: None,
        subagent_name: None,
        archived: false,
    };
    if !internal && !db.projects.contains(&task.project) {
        db.projects.push(task.project.clone());
    }
    if explicit_title && !internal {
        db.titles.insert(task.id.clone(), task.title.clone());
    }
    db.tasks.push(task.clone());
    crate::temporary_projects::update_expiry(&mut db, chrono::Utc::now());
    state.save(&db)?;
    drop(db);
    state
        .launch_envs
        .lock()
        .unwrap()
        .insert(task.id.clone(), input.env);
    if let Some(id) = task.session_id.as_deref() {
        let native = state
            .history
            .lock()
            .unwrap()
            .find_session(&task.agent_kind, id);
        if let Some(native) = native {
            if let Some(path) = native.history_path {
                if let Ok((_, messages)) =
                    crate::history::parse_file(std::path::Path::new(&path), &task.agent_kind, true)
                {
                    for m in messages {
                        append_record(state, &task.id, &m);
                    }
                }
            }
        }
    }
    Ok(task)
}
pub fn emit<R: tauri::Runtime>(app: &tauri::AppHandle<R>, task: &Task) {
    if task.source == "internal" {
        return;
    }
    let event = if task.agent_kind == "project-shell" {
        "project-terminal-changed"
    } else {
        "task-changed"
    };
    let _ = app.emit(event, task);
}
pub fn append_message(state: &AppState, id: &str, role: &str, text: &str) {
    append_record(
        state,
        id,
        &Message {
            attachments: vec![],
            native_id: None,
            stream_id: None,
            synthetic: (role == "user").then_some(false),
            agent_kind: None,
            role: role.into(),
            text: text.into(),
            timestamp: now(),
            tool: None,
            parent_call_id: None,
            delta: false,
            reasoning: None,
        },
    );
}
pub(crate) fn append_record(state: &AppState, id: &str, message: &Message) {
    let mut message = message.clone();
    if message.agent_kind.is_none() {
        message.agent_kind = state
            .db
            .lock()
            .unwrap()
            .tasks
            .iter()
            .find(|t| t.id == id)
            .map(|t| t.agent_kind.clone());
    }
    let mut output = state.output_stream.lock().unwrap();
    if let Ok(mut f) = OpenOptions::new()
        .append(true)
        .create(true)
        .open(state.dir.join("logs").join(format!("{id}.messages.jsonl")))
    {
        if let Ok(line) = serde_json::to_string(&message) {
            let offset = f.metadata().map(|m| m.len()).unwrap_or(0);
            if writeln!(f, "{line}").is_ok() {
                output.publish(id, &message, offset);
            }
        }
    }
}

#[derive(Default)]
struct StreamState {
    omp: crate::omp::Stream,
    reasoning: crate::reasoning::Stream,
    retired: bool,
    prior_usage: Usage,
    prior_agent_usage: Usage,
    usage: Usage,
    by_message: std::collections::HashMap<String, Usage>,
    failed: bool,
    blocked: bool,
    notifications: OutputNotifications,
}

#[derive(Default)]
struct OutputNotifications {
    last: Option<std::time::Instant>,
    pending: bool,
}
impl OutputNotifications {
    fn due(&mut self, now: std::time::Instant) -> bool {
        if !self.pending
            || self
                .last
                .is_some_and(|last| now.duration_since(last) < Duration::from_millis(100))
        {
            return false;
        }
        self.last = Some(now);
        self.pending = false;
        true
    }
}

fn flush_output<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    id: &str,
    stream: &Mutex<StreamState>,
) {
    let mut s = stream.lock().unwrap();
    if !s.retired && s.notifications.due(std::time::Instant::now()) {
        if let Some(task) = app
            .state::<AppState>()
            .db
            .lock()
            .unwrap()
            .tasks
            .iter()
            .find(|t| t.id == id)
        {
            emit(app, task);
        }
    }
}

fn consume<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    id: &str,
    line: &str,
    stderr: bool,
    stream: &Mutex<StreamState>,
) {
    let state = app.state::<AppState>();
    // Readers can outlive a killed CLI when a detached subprocess inherited a
    // pipe. A retired reader must never mutate a later run of the same task.
    let mut s = stream.lock().unwrap();
    if s.retired {
        return;
    }
    let mut parsed = serde_json::from_str::<Value>(line).ok();
    if let Some(text) = crate::live_status::reconnect(line, parsed.as_ref(), stderr) {
        crate::live_status::set(app, id, Some(text));
        return;
    }
    let sanitized = parsed
        .as_mut()
        .and_then(|v| crate::attachments::redact_binary(v).then(|| v.to_string()));
    let line = sanitized.as_deref().unwrap_or(line);
    if let Ok(mut f) = OpenOptions::new()
        .append(true)
        .create(true)
        .open(state.log_path(id))
    {
        let _ = writeln!(f, "{line}");
    }
    if s.omp.enabled && !stderr {
        if let Some(value) = parsed.as_ref() {
            if let Some(error) = crate::omp::terminal_error(value) {
                s.failed = true;
                append_message(&state, id, "system", error);
            }
            parsed = s.omp.normalize(value);
            if parsed.is_none() {
                return;
            }
        }
    }
    if !stderr {
        if let Some(value) = parsed
            .as_ref()
            .filter(|v| v["type"] == "system" && v["subtype"] == "init")
        {
            crate::commands::observe(&state, id, value);
        }
        if let Some(result) = parsed
            .as_ref()
            .and_then(|v| crate::approvals::consume(app, id, v))
        {
            if let Err(error) = result {
                s.failed = true;
                append_message(&state, id, "system", &error);
                if let Ok(task) = state.update(id, |t| t.preview = error) {
                    emit(app, &task);
                }
            }
            return;
        }
    }
    let plain_output = parsed.is_none();
    let records = parsed
        .as_ref()
        // Gemini echoes the prompt already persisted when the task starts.
        .filter(|v| !(v["type"] == "message" && v["role"] == "user"))
        .map(|v| s.reasoning.messages(v, &now()))
        .unwrap_or_default();
    if !records.is_empty() || (!stderr && plain_output && !line.trim().is_empty()) {
        crate::live_status::set(app, id, None);
    }
    let mut text = String::new();
    let mut role = "assistant";
    let mut sid = None;
    let mut reported_model = None;
    if let Some(v) = parsed.as_ref() {
        let typ = string(&v, "type");
        if (typ == "system" && v["subtype"] == "init") || typ == "init" {
            reported_model = v["model"]
                .as_str()
                .filter(|m| !m.is_empty())
                .map(String::from);
        }
        if typ == "thread.started" {
            sid = v["thread_id"].as_str().map(String::from);
        }
        if v["session_id"].is_string() {
            sid = v["session_id"].as_str().map(String::from);
        }
        if v["sessionID"].is_string() {
            sid = v["sessionID"].as_str().map(String::from);
        }
        if typ == "step_finish" && v["part"]["tokens"].is_object() {
            let u = &v["part"]["tokens"];
            let next = Usage {
                input: u["input"].as_u64().unwrap_or(0)
                    + u["cache"]["read"].as_u64().unwrap_or(0)
                    + u["cache"]["write"].as_u64().unwrap_or(0),
                output: u["output"].as_u64().unwrap_or(0) + u["reasoning"].as_u64().unwrap_or(0),
                cached: u["cache"]["read"].as_u64().unwrap_or(0),
                known: true,
            };
            s.by_message.insert(string(&v["part"], "id"), next);
            s.usage = Usage::default();
            for u in s.by_message.values().cloned().collect::<Vec<_>>() {
                s.usage.add(&u);
            }
        }
        if typ == "item.completed" {
            let item = &v["item"];
            if item["type"] == "agent_message" {
                text = string(item, "text");
            }
        }

        if typ == "assistant" {
            text = text_content(&v["message"]["content"]);
            if text.is_empty() {
                text = text_content(&v["message"]["parts"]);
            }
            if v["message"]["usage"].is_object() {
                let key = string(&v["message"], "id");
                let u = usage(&v["message"]["usage"]);
                s.by_message.insert(key, u);
                s.usage = Usage::default();
                let us: Vec<_> = s.by_message.values().cloned().collect();
                for u in us {
                    s.usage.add(&u);
                }
            }
        }
        if typ == "turn.completed" {
            s.usage.add(&usage(&v["usage"]));
        }
        if typ == "result" {
            if v["stats"].is_object() {
                s.usage = usage(&v["stats"]);
                s.usage.cached = v["stats"]["cached"].as_u64().unwrap_or(0);
            }
            if v["status"] == "error" {
                s.failed = true;
                text = string(&v["error"], "message");
            }

            if v["usage"].is_object() {
                s.usage = usage(&v["usage"]);
            }
            // Denials describe decisions already made, not pending requests.
            // Each result belongs to a new turn (including native notifications).
            s.blocked = crate::approvals::unhandled_denials(&state, id, &v);
            if s.blocked {
                let names = v["permission_denials"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|denial| denial["tool_name"].as_str())
                    .collect::<std::collections::BTreeSet<_>>()
                    .into_iter()
                    .collect::<Vec<_>>()
                    .join("、");
                append_message(&state, id, "system", &format!("权限已拒绝：{names}"));
            }
            if v["is_error"] == true {
                s.failed = true;
                text = string(&v, "result");
                if text.is_empty() {
                    text = v["errors"].to_string();
                }
            }
        }
        if typ == "error" || typ == "turn.failed" {
            s.failed |= v["severity"] != "warning";
            role = "system";
            text = v
                .get("error")
                .map(|e| {
                    e.as_str().map(String::from).unwrap_or_else(|| {
                        let msg = string(e, "message");
                        if msg.is_empty() {
                            string(&e["data"], "message")
                        } else {
                            msg
                        }
                    })
                })
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| string(&v, "message"));
        }
        if typ == "control_request" {
            s.blocked = true;
            text = "当前接入方式不支持此交互，请使用原生终端。".into();
        }
    } else if !line.trim().is_empty() {
        text = line.to_string();
        if stderr {
            role = "system";
        }
    }
    for record in &records {
        append_record(&state, id, record);
    }
    if !text.is_empty()
        && !records
            .iter()
            .any(|m| m.role == role && m.tool.is_none() && !m.text.is_empty())
    {
        append_record(
            &state,
            id,
            &Message {
                attachments: vec![],
                native_id: None,
                stream_id: None,
                synthetic: None,
                agent_kind: None,
                role: role.into(),
                text: if plain_output && !stderr {
                    format!("{text}\n")
                } else {
                    text.clone()
                },
                timestamp: now(),
                tool: None,
                parent_call_id: None,
                delta: plain_output && !stderr,
                reasoning: None,
            },
        );
    }
    if text.is_empty() {
        if let Some(message) = records.iter().rev().find(|m| m.role == "assistant") {
            text = message.text.clone();
        }
    }
    if stderr && line.contains("permission requested:") && line.contains("auto-rejecting") {
        s.blocked = true;
    }
    let mut next_usage = s.prior_usage.clone();
    next_usage.add(&s.usage);
    // Streaming snapshots stay in memory; durable state is flushed on state transitions.
    if let Ok(mut db) = state.db.lock() {
        if let Some(t) = db.tasks.iter_mut().find(|t| t.id == id) {
            if matches!(t.status.as_str(), "cancelled" | "stopping") {
                return;
            }
            if let Some(model) = reported_model {
                t.model = model;
            }
            if let Some(sid) = sid {
                t.session_id = Some(sid.clone());
                t.sessions
                    .retain(|s| !(s.agent_id == t.agent_id && s.provider_id == t.provider_id));
                t.sessions.push(AgentSession {
                    agent_id: t.agent_id.clone(),
                    agent_kind: t.agent_kind.clone(),
                    provider_id: t.provider_id.clone(),
                    session_id: sid,
                });
            }
            if let Some(event) = parsed.as_ref() {
                crate::context_usage::observe(t, event);
            }
            let mut agent_usage = s.prior_agent_usage.clone();
            agent_usage.add(&s.usage);
            t.usage_by_agent.insert(t.agent_kind.clone(), agent_usage);
            t.usage = next_usage;
            if !text.is_empty() {
                t.preview = short(&text, 240);
            }
            t.updated_at = now();
            s.notifications.pending = true;
            if s.notifications.due(std::time::Instant::now()) {
                emit(app, t);
            }
        }
    };
}
pub fn start<R: tauri::Runtime>(app: tauri::AppHandle<R>, id: String) -> Result<Task, String> {
    let state = app.state::<AppState>();
    let _project_guard = state.project_lock.lock().map_err(|e| e.to_string())?;
    if state
        .shutting_down
        .load(std::sync::atomic::Ordering::Acquire)
    {
        return Err("应用正在退出".into());
    }
    let mut registry = state.children.lock().map_err(|e| e.to_string())?;
    if registry.contains_key(&id) {
        return Err("任务已在运行".into());
    }
    let (task, agent) = {
        let db = state.db.lock().unwrap();
        let task = db
            .tasks
            .iter()
            .find(|t| t.id == id)
            .ok_or("任务不存在")?
            .clone();
        crate::temporary_projects::check_available(&db, &task.project)?;
        if task.status != "queued" {
            return Err("只能启动排队中的任务".into());
        }
        let agent = db
            .agents
            .iter()
            .find(|a| a.id == task.agent_id)
            .ok_or("Agent 不存在")?
            .clone();
        (task, agent)
    };
    // Preparation errors must finalize the queued task just like spawn errors.
    // Keep both launch locks held so a retry cannot race this failure update.
    let prepared = (|| {
        if crate::commands::slash(task.active_prompt.as_deref().unwrap_or(&task.prompt)).is_some()
            && (!crate::approvals::supports(&agent) || task.context_handoff)
        {
            return Err("此命令需要在对应 Agent 的原生终端执行".into());
        }
        let env = crate::launch::environment(&state, &task)?;
        let mut invocation = task.clone();
        if task.active_prompt.is_none() && task.session_id.is_none() {
            if let Some(edit) = state
                .db
                .lock()
                .unwrap()
                .conversation_edits
                .values()
                .find(|edit| edit.task_id == task.id)
            {
                invocation.prompt = edit.context.clone();
            }
        }

        if let Some(prompt) = &task.active_prompt {
            invocation.prompt = prompt.clone();
            if crate::commands::slash(prompt).is_none()
                && (task.context_handoff
                    || !crate::launch::resumable(&task.agent_kind)
                    || task.session_id.is_none())
            {
                invocation.prompt = crate::followup::context(&state, &task, prompt);
                if !crate::launch::resumable(&task.agent_kind) {
                    invocation.session_id = None;
                }
            }
        }

        let recovery = if agent.kind == "codex" && !agent.custom {
            crate::codex_resume::prepare(&state, &task, &env, &mut invocation)?
        } else {
            None
        };
        crate::attachments::validate(&state.dir, &invocation.attachments)?;
        invocation.prompt = crate::attachments::prompt(&invocation.prompt, &invocation.attachments);
        let content =
            crate::attachments::content(&agent, &invocation.prompt, &invocation.attachments)?;
        let executable = discovery::resolve(&agent.executable).ok_or("找不到可执行文件")?;
        let mut command = if agent.kind == "qodercn" && !agent.custom {
            crate::qoder_sdk::command(&executable)?
        } else {
            crate::process::agent_command(executable)?
        };
        let interactive = crate::approvals::supports(&agent);
        let mut args = stream_arguments(&agent, &invocation);
        let provider_env = crate::providers::environment(&state, &task)?;
        let override_settings = if agent.kind == "qodercn" {
            Some(crate::launch_settings::checkpoint_settings())
        } else {
            crate::providers::settings(&state, &task, &provider_env)?
        };
        let settings = crate::launch_settings::prepare(
            &agent.kind,
            &task.project,
            &mut args,
            override_settings,
        )?;
        let workflow_mcp = crate::workflows::mcp::prepare(&app, &task, &mut args, &mut command)?;
        let omp_extension = if agent.kind == "omp" && !agent.custom && workflow_mcp.is_none() {
            Some(crate::omp::extension(
                &mut args,
                task.permission == "read-only",
                None,
            )?)
        } else {
            None
        };
        command
            .args(args)
            .current_dir(&task.project)
            .env("PATH", discovery::path_env())
            .env("NO_COLOR", "1")
            .stdin(if interactive {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if agent.kind == "goose" {
            command.env(
                "GOOSE_MODE",
                crate::launch::permission("goose", &task.permission)?,
            );
        }
        if agent.kind == "claude" {
            command.env("CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING", "true");
        }
        command.envs(&env);
        let qoder_auth = if agent.kind == "qodercn" {
            Some(crate::qodercn::prepare_sdk(&mut command, &env)?)
        } else {
            None
        };
        command.envs(&provider_env);
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        command.env(crate::owned_processes::OWNER_ENV, &state.process_owner);
        let child = command.spawn().map_err(|e| e.to_string())?;
        Ok::<_, String>((
            child,
            invocation,
            settings,
            qoder_auth,
            content,
            recovery,
            workflow_mcp,
            omp_extension,
        ))
    })();
    let (
        mut child,
        invocation,
        settings,
        qoder_auth,
        content,
        recovery,
        workflow_mcp,
        omp_extension,
    ) = match prepared {
        Ok(prepared) => prepared,
        Err(error) => {
            let failed = state.update(&id, |t| {
                t.status = "failed".into();
                t.preview = error.clone();
                t.exit_code = None;
            })?;
            emit(&app, &failed);
            return Err(error);
        }
    };
    let out = child.stdout.take().unwrap();
    let err = child.stderr.take().unwrap();
    let input = child.stdin.take();
    let child = Arc::new(Mutex::new(child));
    registry.insert(id.clone(), child.clone());
    drop(registry);
    if let Some(notice) = recovery {
        append_message(&state, &id, "system", &notice);
    }
    if task.context_handoff {
        append_message(
            &state,
            &id,
            "handoff",
            &format!("{} 已接手续聊，携带最近对话与执行记录。", agent.name),
        );
    }
    let mut session = input.map(|input| {
        crate::approvals::Session::with_content(
            input,
            &agent.kind,
            content,
            invocation.session_id.as_deref(),
        )
    });
    append_record(
        &state,
        &id,
        &Message {
            attachments: task.attachments.clone(),
            stream_id: None,
            native_id: session
                .as_ref()
                .map(|session| session.input_id().to_string()),
            synthetic: Some(false),
            agent_kind: Some(agent.kind.clone()),
            role: "user".into(),
            text: task.active_prompt.as_deref().unwrap_or(&task.prompt).into(),
            timestamp: now(),
            tool: None,
            parent_call_id: None,
            delta: false,
            reasoning: None,
        },
    );
    let running = state.update(&id, |t| {
        t.status = "running".into();
        if let Some(s) = &mut t.supervision {
            s.phase = "running".into();
            s.generation = s.generation.saturating_add(1);
        }
        t.preview = "Agent 已启动".into();
    })?;
    emit(&app, &running);
    // Follow-up titles are scheduled when the user submits, not when an older queued turn starts.
    if task.source != "internal" && task.active_prompt.is_none() {
        crate::task_titles::schedule(&app, &task);
    }
    drop(_project_guard);
    crate::supervision::spawn(&app, &id);
    if let Some(mut session) = session.take() {
        if let Err(error) = session.initialize() {
            crate::process::terminate_background(&mut child.lock().unwrap());
            crate::approvals::close(&state, &id);
            state.children.lock().unwrap().remove(&id);
            let failed = state.update(&id, |t| {
                t.status = "failed".into();
                t.preview = error.clone();
            })?;
            emit(&app, &failed);
            return Err(error);
        }
        state.approvals.lock().unwrap().insert(id.clone(), session);
    }
    std::thread::spawn(move || {
        let _workflow_mcp = workflow_mcp;
        let _omp_extension = omp_extension;
        let _qoder_auth = qoder_auth;
        let _settings = settings;
        let stream = Arc::new(Mutex::new(StreamState {
            omp: crate::omp::Stream::new(agent.kind == "omp" && !agent.custom),
            prior_agent_usage: task
                .usage_by_agent
                .get(&task.agent_kind)
                .cloned()
                .unwrap_or_else(|| {
                    if task.usage_by_agent.is_empty() {
                        task.usage.clone()
                    } else {
                        Usage::default()
                    }
                }),
            prior_usage: task.usage.clone(),
            ..Default::default()
        }));
        let app_out = app.clone();
        let id_out = id.clone();
        let st = stream.clone();
        let reader = std::thread::spawn(move || {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                consume(&app_out, &id_out, &line, false, &st);
            }
        });
        let app_err = app.clone();
        let id_err = id.clone();
        let st = stream.clone();
        let reader_err = std::thread::spawn(move || {
            for line in BufReader::new(err).lines().map_while(Result::ok) {
                consume(&app_err, &id_err, &line, true, &st);
            }
        });
        let connected_at = std::time::Instant::now();
        let mut wait_errors = 0u32;
        let exit = loop {
            // Reuse the process monitor to deliver the trailing output batch;
            // no per-token timer/thread and no lost last update when output pauses.
            flush_output(&app, &id, &stream);
            // Only the SDK handshake has a deadline; task execution and approvals do not.
            if connected_at.elapsed() > Duration::from_secs(60)
                && crate::approvals::initializing(&app.state::<AppState>(), &id)
            {
                let state = app.state::<AppState>();
                crate::approvals::close(&state, &id);
                stream.lock().unwrap().failed = true;
                let reason = "Agent 交互通道连接超时，请更新 CLI 或使用原生终端";
                append_message(&state, &id, "system", reason);
                if let Ok(task) = state.update(&id, |t| t.preview = reason.into()) {
                    emit(&app, &task);
                }
                crate::process::terminate_background(&mut child.lock().unwrap());
            }
            let status = { child.lock().unwrap().try_wait() };
            match status {
                Ok(Some(e)) => {
                    crate::owned_processes::remember_descendants(
                        &app.state::<AppState>(),
                        child.lock().unwrap().id(),
                        false,
                    );
                    break Some(e);
                }
                // Transient waitpid failures are retried, but a persistent failure must not
                // keep the run registered forever (Stop and quit would never finish).
                Err(error) => {
                    wait_errors += 1;
                    if wait_errors >= WAIT_ERROR_LIMIT {
                        break None;
                    }
                    crate::live_status::set(
                        &app,
                        &id,
                        Some(format!("暂时无法确认进程状态，正在重试：{error}")),
                    );
                    std::thread::sleep(Duration::from_millis(250));
                }
                _ => {
                    wait_errors = 0;
                    std::thread::sleep(Duration::from_millis(100));
                }
            }
        };
        // Drain final output, but do not keep the run registered forever when
        // an unrelated/detached child holds stdout or stderr open.
        let drain_started = std::time::Instant::now();
        while !(reader.is_finished() && reader_err.is_finished())
            && drain_started.elapsed() < Duration::from_secs(2)
        {
            std::thread::sleep(Duration::from_millis(10));
        }
        stream.lock().unwrap().retired = true;
        crate::live_status::set(&app, &id, None);
        if reader.is_finished() {
            let _ = reader.join();
        }
        if reader_err.is_finished() {
            let _ = reader_err.join();
        }
        let state = app.state::<AppState>();
        let s = stream.lock().unwrap();
        crate::approvals::close(&state, &id);
        let mut registry = state.children.lock().unwrap();
        if let Ok(t) = state.update(&id, |t| {
            if t.status == "stopping" {
                if !crate::supervision::live(&state, &id) {
                    t.status = "cancelled".into();
                    t.preview = "任务已停止".into();
                }
            } else if t.status != "cancelled" {
                t.status = if s.failed || !exit.is_some_and(|e| e.success()) {
                    "failed"
                } else if s.blocked {
                    "interrupted"
                } else if exit.is_some_and(|e| e.success()) {
                    "completed"
                } else {
                    "failed"
                }
                .into();
            }
            t.exit_code = exit.and_then(|e| e.code());
            if crate::supervision::enabled(t)
                && t.supervision
                    .as_ref()
                    .is_some_and(|s| s.phase != "needs_user")
                && matches!(t.status.as_str(), "completed" | "failed" | "interrupted")
            {
                if let Some(s) = &mut t.supervision {
                    s.last_status = t.status.clone();
                    s.phase = "checking".into();
                }
                t.status = "waiting".into();
            }
        }) {
            emit(&app, &t);
        }
        registry.remove(&id);
        drop(registry);
        drop(s);
        let _ = crate::followup::dispatch(app.clone(), &id, false);
    });
    Ok(running)
}
pub fn cancel<R: tauri::Runtime>(app: &tauri::AppHandle<R>, id: &str) -> Result<Task, String> {
    let state = app.state::<AppState>();
    let gate = crate::followup::task_gate(&state, id);
    let _gate = gate.lock().map_err(|e| e.to_string())?;
    cancel_locked(app, id)
}
// The queue owns the task gate while interrupting and resuming a turn.
pub(crate) fn cancel_locked<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    id: &str,
) -> Result<Task, String> {
    let state = app.state::<AppState>();
    let _project_guard = state.project_lock.lock().map_err(|e| e.to_string())?;
    cancel_in_project(app, id)
}
/// Caller owns both the follow-up gate and project lock (also used by TUI handoff).
pub(crate) fn cancel_in_project<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    id: &str,
) -> Result<Task, String> {
    let state = app.state::<AppState>();
    // Serialize the transition with the process finalizer. Never publish
    // cancelled until its reader/child cleanup has actually finished.
    let registry = state.children.lock().unwrap();
    let child = registry.get(id).cloned();
    let has_terminal = {
        let ptys = state.ptys.lock().unwrap();
        ptys.contains_key(id)
            || state
                .db
                .lock()
                .unwrap()
                .tasks
                .iter()
                .find(|t| t.id == id)
                .and_then(|t| t.terminal_id.as_ref())
                .is_some_and(|terminal_id| ptys.contains_key(terminal_id))
    };
    {
        let db = state.db.lock().unwrap();
        let task = db.tasks.iter().find(|t| t.id == id).ok_or("任务不存在")?;
        if task.status == "stopping" {
            return Ok(task.clone());
        }
        if child.is_none()
            && !has_terminal
            && !crate::supervision::live(&state, id)
            && !["queued", "running", "waiting"].contains(&task.status.as_str())
        {
            return Err("任务已结束，无需停止".into());
        }
    }
    let t = state.update(id, |t| {
        t.status = if child.is_some() || has_terminal || crate::supervision::live(&state, id) {
            "stopping"
        } else {
            "cancelled"
        }
        .into();
        t.preview = if t.status == "stopping" {
            "正在终止…"
        } else {
            "任务已停止"
        }
        .into();
    })?;
    emit(app, &t);
    drop(registry);
    if t.source == "terminal" {
        crate::terminal::sync_owner_status(app, id);
    }
    crate::approvals::close(&state, id);
    if let Some(child) = child {
        crate::process::terminate_background(&mut child.lock().unwrap());
    }
    // This may still be stopping; the process finalizer emits cancelled later.
    let latest = state
        .db
        .lock()
        .unwrap()
        .tasks
        .iter()
        .find(|t| t.id == id)
        .cloned()
        .unwrap_or(t);
    Ok(latest)
}
#[cfg(test)]
mod tests {
    #[test]
    fn output_bursts_are_bounded_and_trailing_notification_is_delivered() {
        let mut notifications = OutputNotifications::default();
        let start = std::time::Instant::now();
        for i in 0..500 {
            notifications.pending = true;
            assert_eq!(notifications.due(start), i == 0);
        }
        assert!(!notifications.due(start + Duration::from_millis(99)));
        assert!(notifications.due(start + Duration::from_millis(100)));
        assert!(!notifications.due(start + Duration::from_millis(200)));
    }
    #[test]
    fn repeated_init_updates_model_without_chat_messages() {
        use tauri::{
            test::{mock_builder, mock_context, noop_assets},
            Manager,
        };
        let app = mock_builder().build(mock_context(noop_assets())).unwrap();
        let dir = tempfile::tempdir().unwrap();
        app.manage(crate::store::AppState::load(dir.path().into()).unwrap());
        let state = app.state::<crate::store::AppState>();
        state.db.lock().unwrap().tasks.push(serde_json::from_value(serde_json::json!({"id":"task","title":"t","prompt":"hello","project":"/tmp","agentId":"qodercn","agentKind":"qodercn","status":"running","preview":"","createdAt":"","updatedAt":"","usage":{"input":0,"output":0,"cached":0,"known":false},"source":"managed","model":"old","permission":"default","exitCode":null,"sessionId":null})).unwrap());
        let stream = std::sync::Mutex::new(super::StreamState::default());
        for _ in 0..2 {
            super::consume(
                app.handle(),
                "task",
                r#"{"type":"system","subtype":"init","model":"actual-model","session_id":"native"}"#,
                false,
                &stream,
            );
        }
        assert_eq!(state.db.lock().unwrap().tasks[0].model, "actual-model");
        assert_eq!(
            state.db.lock().unwrap().tasks[0].session_id.as_deref(),
            Some("native")
        );
        assert!(!dir.path().join("logs/task.messages.jsonl").exists());
    }
    #[test]
    fn retry_progress_is_memory_only_and_does_not_fail_the_turn() {
        use tauri::{
            test::{mock_builder, mock_context, noop_assets},
            Manager,
        };
        let app = mock_builder().build(mock_context(noop_assets())).unwrap();
        let dir = tempfile::tempdir().unwrap();
        app.manage(crate::store::AppState::load(dir.path().into()).unwrap());
        let state = app.state::<crate::store::AppState>();
        let stream = std::sync::Mutex::new(super::StreamState::default());
        super::consume(
            app.handle(),
            "task",
            "Reconnecting... 1/5 (workspace routing discovery timed out)",
            true,
            &stream,
        );
        assert!(state.live_status.lock().unwrap().contains_key("task"));
        assert!(!state.log_path("task").exists());
        assert!(!dir.path().join("logs/task.messages.jsonl").exists());
        assert!(!stream.lock().unwrap().failed);
        super::consume(
            app.handle(),
            "task",
            r#"{"type":"item.completed","item":{"type":"agent_message","text":"recovered"}}"#,
            false,
            &stream,
        );
        assert!(!state.live_status.lock().unwrap().contains_key("task"));
        assert!(
            std::fs::read_to_string(dir.path().join("logs/task.messages.jsonl"))
                .unwrap()
                .contains("recovered")
        );
    }
    use super::*;
    #[test]
    fn custom_prompt_is_one_argument_not_shell_code() {
        let a = Agent {
            id: "a".into(),
            name: "a".into(),
            kind: "custom".into(),
            executable: "echo".into(),
            args: vec!["--prompt".into(), "{prompt}".into()],
            available: true,
            version: String::new(),
            version_error: None,
            custom: true,
        };
        let t:Task=serde_json::from_value(json!({"id":"t","title":"t","prompt":"$(touch /tmp/bad) ; hello","project":"/tmp","agentId":"a","agentKind":"custom","status":"queued","createdAt":"","updatedAt":"","preview":"","usage":{"input":0,"output":0,"cached":0,"known":false},"source":"managed","model":"","permission":"read-only","exitCode":null,"sessionId":null})).unwrap();
        assert_eq!(
            arguments(&a, &t),
            vec!["--prompt", "$(touch /tmp/bad) ; hello"]
        );
    }
    #[test]
    fn builtins_have_explicit_prompt_and_permission_contracts() {
        let mut task: Task = serde_json::from_value(json!({"id":"t","title":"t","prompt":"quoted ' prompt $(echo x)","project":"/tmp","agentId":"x","agentKind":"x","status":"queued","createdAt":"","updatedAt":"","preview":"","usage":{"input":0,"output":0,"cached":0,"known":false},"source":"managed","model":"test-model","permission":"read-only","exitCode":null,"sessionId":null})).unwrap();
        for (kind, marker) in [
            ("gemini", "plan"),
            ("opencode", "plan"),
            ("aider", "ask"),
            ("goose", "--text"),
        ] {
            let agent = Agent {
                id: kind.into(),
                name: kind.into(),
                kind: kind.into(),
                executable: kind.into(),
                args: vec![],
                available: true,
                version: String::new(),
                version_error: None,
                custom: false,
            };
            let args = arguments(&agent, &task);
            assert_eq!(args.last(), Some(&task.prompt));
            assert!(args.contains(&marker.into()));
            assert!(args.contains(&"test-model".into()));
            assert!(!args.iter().any(|s| [
                "--yolo",
                "--yes-always",
                "--dangerously-skip-permissions"
            ]
            .contains(&s.as_str())));
            task.session_id = Some("resume-id".into());
            if kind == "gemini" || kind == "opencode" {
                assert!(arguments(&agent, &task).contains(&"resume-id".into()));
            }
            task.session_id = None;
        }
    }
}
