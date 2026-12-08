mod about;
mod ai_backend;
mod app_menu;
mod approvals;
mod attachments;
mod codex_resume;
mod commands;
mod context_usage;
mod conversation_edit;
mod deletion_files;
mod detail_cache;
mod detail_poll;
mod detail_window;
mod discovery;
mod extensions;
mod file_changes;
mod file_rewind;
mod file_run;
mod files;
mod followup;
mod history;
mod history_page;
mod image_files;
mod instructions;
mod integrations;
mod lan;
mod launch;
mod launch_settings;
mod lifecycle;
mod live_status;
mod llm_prompts;
mod llm_settings;
mod local_secret_store;
mod message_text;
mod model_catalog;
mod model_options;
mod models;
mod omp;
mod organization;
mod output_stream;
mod owned_processes;
mod process;
mod project_paths;
mod prompt_optimizer;
mod provider_http;
mod providers;
mod qoder_sdk;
mod qodercn;
mod quotas;
mod reasoning;
mod runtime;
mod schedules;
mod service_ports;
mod skill_writer;
mod snapshot_sessions;
mod storage;
mod store;
mod supervision;
mod supervisor;
mod task_context;
mod task_notifications;
mod task_titles;
mod templates;
mod temporary_projects;
mod terminal;
mod terminal_history;
mod todos;
mod transcript;
mod tray;
mod updates;
#[cfg(target_os = "macos")]
mod window_chrome;
mod workflows;
use models::*;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use store::AppState;
use tauri::{Manager, State};

fn snapshot_inner(state: &AppState, scan: bool, cached: bool) -> Result<Snapshot, String> {
    if scan && !cached {
        let mut agents = discovery::discover(&[]);
        let mut db = state.db.lock().unwrap();
        // Keep custom agents added/removed while the background probe was running.
        agents.extend(
            db.agents
                .iter()
                .filter(|a| a.custom)
                .cloned()
                .map(|mut agent| {
                    agent.available = discovery::resolve(&agent.executable).is_some();
                    agent
                }),
        );
        db.agents = agents;
        state.save(&db)?;
    }
    let (history, warnings) = if cached {
        (state.history.lock().unwrap().cached(), vec![])
    } else {
        state.history.lock().unwrap().scan()
    };
    let db = state.db.lock().unwrap();
    let mut tasks: Vec<_> = db
        .tasks
        .iter()
        .filter(|t| t.agent_kind != "project-shell" && t.source != "internal")
        .cloned()
        .collect();
    let hidden = organization::deletion_ids(
        &history,
        &db.deleted_tasks.iter().cloned().collect::<Vec<_>>(),
    );
    let mut session_index = snapshot_sessions::SessionIndex::new(&tasks);
    for mut t in history {
        if std::path::Path::new(&t.project).starts_with(state.dir.join("ai-work"))
            || hidden.contains(&t.id)
            || db.temporary_projects.iter().any(|p| {
                p.ephemeral
                    && p.status != "active"
                    && temporary_projects::contains(&p.path, &t.project)
            })
        {
            continue;
        }
        if session_index.merge(&mut tasks, &t) {
            continue;
        }
        t.archived =
            db.archived.contains(&t.id) || temporary_projects::unavailable(&db, &t.project);
        session_index.insert(tasks.len(), &t);
        tasks.push(t);
    }
    let managed_parents: std::collections::HashMap<_, _> = db
        .tasks
        .iter()
        .filter(|t| t.subagent_id.is_none() && t.source != "terminal")
        .flat_map(|t| {
            t.session_id
                .iter()
                .map(|sid| (format!("history-{}-{sid}", t.agent_kind), t.id.clone()))
                .chain(t.sessions.iter().map(|s| {
                    (
                        format!("history-{}-{}", s.agent_kind, s.session_id),
                        t.id.clone(),
                    )
                }))
        })
        .collect();
    for t in &mut tasks {
        if let Some(parent) = t.parent_id.as_ref().and_then(|id| managed_parents.get(id)) {
            t.parent_id = Some(parent.clone());
        }
    }
    for t in &mut tasks {
        t.archived =
            db.archived.contains(&t.id) || temporary_projects::unavailable(&db, &t.project);
        if let Some(title) = db.titles.get(&t.id) {
            t.title = title.clone();
        }
    }
    tasks.retain(|t| !db.deleted_tasks.contains(&t.id));
    tasks.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    let mut projects = db.projects.clone();
    projects.extend(tasks.iter().map(|t| t.project.clone()));
    projects.sort();
    projects.dedup();
    projects.retain(|p| !temporary_projects::unavailable(&db, p));
    Ok(Snapshot {
        temporary_projects: db.temporary_projects.clone(),
        providers: db.providers.clone(),
        agents: db.agents.clone(),
        tasks,
        projects,
        warnings,
        data_dir: state.dir.to_string_lossy().into(),
    })
}
#[tauri::command]
async fn get_snapshot(
    app: tauri::AppHandle,
    scan: bool,
    cached: Option<bool>,
) -> Result<Snapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        snapshot_inner(&app.state::<AppState>(), scan, cached.unwrap_or(false))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn get_detail(
    app: tauri::AppHandle,
    id: String,
    known_version: Option<String>,
    recent: Option<bool>,
) -> Result<Option<detail_poll::Update>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        detail_poll::poll_window(&app, &id, known_version.as_deref(), recent.unwrap_or(false))
    })
    .await
    .map_err(|e| e.to_string())?
}
pub(crate) fn detail_inner<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    id: &str,
) -> Result<TaskDetail, String> {
    detail_inner_window(app, id, false)
}
pub(crate) fn detail_inner_window<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    id: &str,
    recent: bool,
) -> Result<TaskDetail, String> {
    let mut truncated = false;
    let mut history = None;
    let state = app.state::<AppState>();
    if state.db.lock().unwrap().deleted_tasks.contains(id) {
        return Err("记录已删除".into());
    }
    if let Some(updated) = terminal_history::sync_owner(&state, id)? {
        runtime::emit(app, &updated);
    }
    let task = state
        .db
        .lock()
        .unwrap()
        .tasks
        .iter()
        .find(|t| t.id == id)
        .cloned();
    if let Some(mut task) = task {
        if matches!(task.agent_kind.as_str(), "codex" | "qodercn" | "claude") {
            if let Some(native) = task.session_id.as_deref().and_then(|sid| {
                state
                    .history
                    .lock()
                    .unwrap()
                    .find_session(&task.agent_kind, sid)
            }) {
                context_usage::merge_native(&mut task, &native);
                // Keep native-only reports in the live task too. Otherwise the
                // next task event overwrites the detail with an empty context.
                let mut db = state.db.lock().unwrap();
                if let Some(current) = db.tasks.iter_mut().find(|t| {
                    t.id == task.id
                        && t.updated_at == task.updated_at
                        && t.session_id == task.session_id
                        && t.model == task.model
                }) {
                    context_usage::merge_native(current, &native);
                }
            }
        }
        let path = state.dir.join("logs").join(format!("{id}.messages.jsonl"));
        let mut messages: Vec<Message> = if recent {
            let window = state.detail_logs.lock().unwrap().read_snapshot(&path);
            history = history_page::position(&path, None, window.2);
            truncated = window.1;
            window.0
        } else {
            std::fs::File::open(&path)
                .map(|f| {
                    BufReader::new(f)
                        .lines()
                        .map_while(Result::ok)
                        .filter_map(|s| serde_json::from_str::<Message>(&s).ok())
                        .collect()
                })
                .unwrap_or_default()
        };
        if !state
            .db
            .lock()
            .unwrap()
            .conversation_edits
            .values()
            .any(|edit| edit.task_id == id)
            && task.terminal_id.is_none()
            && !["running", "waiting", "queued", "stopping"].contains(&task.status.as_str())
            && task.sessions.len() <= 1
            && task.usage_by_agent.len() <= 1
        {
            let native = task.session_id.as_ref().and_then(|id| {
                state
                    .history
                    .lock()
                    .unwrap()
                    .find_session(&task.agent_kind, id)
            });
            if let Some(native) = native {
                if let Some(path) = &native.history_path {
                    if let Ok((_, mut full, native_truncated, offsets)) = history::parse_detail(
                        std::path::Path::new(path),
                        &task.agent_kind,
                        recent,
                        &native,
                    ) {
                        if !full.is_empty()
                            && (full.len() >= messages.len()
                                || (full.iter().any(|m| m.tool.is_some())
                                    && !messages.iter().any(|m| m.tool.is_some())))
                            && attachments::restore_messages(&messages, &mut full)
                        {
                            reasoning::restore_timing(&messages, &mut full);
                            messages = full;
                            truncated = native_truncated;
                            history = history_page::position(
                                std::path::Path::new(path),
                                Some(&task.agent_kind),
                                offsets,
                            );
                        }
                    }
                }
            }
        }
        let log = if let Ok(mut f) = std::fs::File::open(state.log_path(&id)) {
            let len = f.metadata().map(|m| m.len()).unwrap_or(0);
            let _ = f.seek(SeekFrom::Start(len.saturating_sub(200000)));
            let mut bytes = vec![];
            let _ = f.take(200000).read_to_end(&mut bytes);
            String::from_utf8_lossy(&bytes).into_owned()
        } else {
            String::new()
        };
        Ok(TaskDetail {
            history,
            truncated,
            revision: conversation_edit::revision(&task, &messages),
            task,
            messages,
            log,
        })
    } else {
        let (tasks, _) = state.history.lock().unwrap().scan();
        let task = tasks
            .into_iter()
            .find(|t| t.id == id)
            .ok_or("会话不存在，请刷新历史记录")?;
        let (mut task, messages, truncated, offsets) = history::parse_detail(
            std::path::Path::new(task.history_path.as_deref().ok_or("缺少文件路径")?),
            &task.agent_kind,
            recent,
            &task,
        )?;
        if let Some(title) = state.db.lock().unwrap().titles.get(id) {
            task.title = title.clone();
        }
        Ok(TaskDetail {
            history: history_page::position(
                std::path::Path::new(task.history_path.as_deref().unwrap_or("")),
                Some(&task.agent_kind),
                offsets,
            ),
            truncated,
            revision: conversation_edit::revision(&task, &messages),
            task,
            messages,
            log: "历史会话按需读取，原始记录保持不变。".into(),
        })
    }
}

#[tauri::command]
fn create_task(
    app: tauri::AppHandle,
    state: State<AppState>,
    input: TaskInput,
    supervision: Option<supervision::Config>,
) -> Result<Task, String> {
    if let Some(config) = &supervision {
        supervision::validate(&state, config)?;
    }
    let queued = input.queued;
    let mut task = runtime::create(&state, input, None)?;
    if let Some(config) = supervision {
        task = state.update(&task.id, |t| {
            t.supervision = Some(supervision::Control {
                config,
                ..Default::default()
            })
        })?;
    }
    if !queued {
        runtime::start(app, task.id)
    } else {
        runtime::emit(&app, &task);
        Ok(task)
    }
}
#[tauri::command]
fn start_task<R: tauri::Runtime>(app: tauri::AppHandle<R>, id: String) -> Result<Task, String> {
    runtime::start(app, id)
}
#[tauri::command]
async fn stop_task(app: tauri::AppHandle, id: String) -> Result<Task, String> {
    tauri::async_runtime::spawn_blocking(move || stop_task_inner(app.clone(), app.state(), id))
        .await
        .map_err(|e| e.to_string())?
}
fn stop_task_inner<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<AppState>,
    id: String,
) -> Result<Task, String> {
    let children: Vec<_> = state
        .db
        .lock()
        .unwrap()
        .tasks
        .iter()
        .filter(|t| {
            t.parent_id.as_deref() == Some(&id)
                && ["running", "waiting", "queued", "stopping"].contains(&t.status.as_str())
        })
        .map(|t| t.id.clone())
        .collect();
    let parent = state
        .db
        .lock()
        .unwrap()
        .tasks
        .iter()
        .find(|t| t.id == id)
        .cloned()
        .ok_or("任务不存在")?;
    if parent.source == "workflow" {
        let run = workflows::workflow_run(state.clone(), id.clone())?;
        workflows::control(&app, &id, "cancel", run.revision, "")?;
        return state
            .db
            .lock()
            .unwrap()
            .tasks
            .iter()
            .find(|t| t.id == id)
            .cloned()
            .ok_or("工作流任务不存在".into());
    }
    let task = if ["running", "waiting", "queued", "stopping"].contains(&parent.status.as_str())
        || state.children.lock().unwrap().contains_key(&id)
        || state.ptys.lock().unwrap().contains_key(&id)
        || supervision::live(&state, &id)
    {
        runtime::cancel(&app, &id)?
    } else if !children.is_empty() {
        parent
    } else {
        return Err("任务已结束，无需停止".into());
    };
    terminal::stop(&state, &id);
    for child in children {
        let _ = runtime::cancel(&app, &child);
        terminal::stop(&state, &child);
    }
    Ok(task)
}
#[tauri::command]
fn save_agent(state: State<AppState>, mut agent: Agent) -> Result<Agent, String> {
    if agent.name.trim().is_empty() || agent.executable.trim().is_empty() {
        return Err("名称和程序路径不能为空".into());
    }
    if !agent.custom
        || (discovery::builtin(&agent.id)
            || ["terminal", "supervisor"].contains(&agent.id.as_str()))
    {
        return Err("不能覆盖内置 Agent".into());
    }
    if agent.id.is_empty() {
        agent.id = format!("custom-{}", uuid::Uuid::new_v4());
    }
    agent.kind = "custom".into();
    agent.available = discovery::resolve(&agent.executable).is_some();
    agent.version = "自定义程序".into();
    agent.version_error = None;
    let mut db = state.db.lock().unwrap();
    if let Some(a) = db.agents.iter_mut().find(|a| a.id == agent.id) {
        *a = agent.clone();
    } else {
        db.agents.push(agent.clone());
    }
    state.save(&db)?;
    Ok(agent)
}
#[tauri::command]
fn remove_agent(state: State<AppState>, id: String) -> Result<(), String> {
    let mut db = state.db.lock().unwrap();
    if db.tasks.iter().any(|t| {
        t.agent_id == id
            && ["running", "waiting", "queued", "stopping"].contains(&t.status.as_str())
    }) {
        return Err("此 Agent 仍有未结束任务".into());
    }
    db.agents.retain(|a| a.id != id || !a.custom);
    state.save(&db)
}
#[tauri::command]
fn archive_task(state: State<AppState>, id: String, archived: bool) -> Result<(), String> {
    let mut db = state.db.lock().unwrap();
    if db.tasks.iter().any(|t| {
        t.id == id && ["running", "waiting", "queued", "stopping"].contains(&t.status.as_str())
    }) {
        return Err("请先停止或完成任务".into());
    }
    if !archived {
        if let Some(task) = db.tasks.iter().find(|t| t.id == id) {
            temporary_projects::check_available(&db, &task.project)?;
        }
    }
    db.archived.retain(|s| s != &id);
    if archived {
        db.archived.push(id);
    }
    temporary_projects::update_expiry(&mut db, chrono::Utc::now());
    state.save(&db)
}
#[tauri::command]
fn rename_task(state: State<AppState>, id: String, title: String) -> Result<(), String> {
    let title = title.trim();
    if title.is_empty() || title.chars().count() > 160 {
        return Err("名称须为 1–160 个字符".into());
    }
    let mut db = state.db.lock().unwrap();
    if let Some(task) = db.tasks.iter_mut().find(|t| t.id == id) {
        task.title = title.into();
    }
    db.titles.insert(id, title.into());
    state.save(&db)
}
#[tauri::command]
fn add_project(state: State<AppState>, project: String) -> Result<String, String> {
    let p = dunce::canonicalize(project).map_err(|_| "目录不存在")?;
    if !p.is_dir() {
        return Err("请选择文件夹".into());
    }
    let p = p.to_string_lossy().into_owned();
    let mut db = state.db.lock().unwrap();
    if !db.projects.contains(&p) {
        db.projects.push(p.clone());
    }
    state.save(&db)?;
    Ok(p)
}
#[tauri::command]
fn parse_command(command: String) -> Result<(String, Vec<String>), String> {
    crate::launch::parse_command(&command)
}
#[tauri::command]
fn export_file(path: String, content: String) -> Result<(), String> {
    if content.len() > 20_000_000 {
        return Err("导出内容过大".into());
    }
    std::fs::write(path, content).map_err(|e| e.to_string())
}
#[tauri::command]
fn import_plugin(state: State<AppState>, manifest: String) -> Result<Agent, String> {
    let v: serde_json::Value = serde_json::from_str(&manifest).map_err(|e| e.to_string())?;
    if v["schemaVersion"] != 1 || v["type"] != "agent" {
        return Err("仅支持 schemaVersion=1 的 agent 插件")?;
    }
    let name = v["name"].as_str().ok_or("缺少 name")?;
    let executable = v["executable"].as_str().ok_or("缺少 executable")?;
    let args: Vec<String> =
        serde_json::from_value(v["args"].clone()).map_err(|_| "args 应为字符串数组")?;
    save_agent(
        state,
        Agent {
            id: String::new(),
            name: name.into(),
            kind: "custom".into(),
            executable: executable.into(),
            args,
            available: false,
            version: String::new(),
            version_error: None,
            custom: true,
        },
    )
}
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            qoder_sdk::configure(&dir);
            let state = AppState::load(dir).map_err(std::io::Error::other)?;
            temporary_projects::startup(&state).map_err(std::io::Error::other)?;
            app.manage(std::sync::Arc::new(
                lan::LanState::load(state.dir.clone()).map_err(std::io::Error::other)?,
            ));
            app.manage(state);
            ai_backend::install(app.handle());
            app_menu::install(app)?;
            lifecycle::install(app);
            schedules::install(app.handle());
            #[cfg(target_os = "macos")]
            window_chrome::align(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(target_os = "macos")]
            if window.label() == "main"
                && matches!(
                    event,
                    tauri::WindowEvent::Resized(_)
                        | tauri::WindowEvent::ScaleFactorChanged { .. }
                        | tauri::WindowEvent::Focused(true)
                )
            {
                // AppKit can restore its default frames after resize or fullscreen changes.
                window_chrome::align(window.app_handle());
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if !window
                    .state::<lifecycle::Lifecycle>()
                    .approved
                    .load(std::sync::atomic::Ordering::Acquire)
                {
                    api.prevent_close();
                    lifecycle::request(window.app_handle(), lifecycle::CloseIntent::Close);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            output_stream::subscribe_task_output,
            output_stream::unsubscribe_task_output,
            attachments::stage_attachment,
            attachments::classify_attachment_drop,
            attachments::read_attachment,
            attachments::reveal_attachment,
            lifecycle::close_info,
            lifecycle::set_close_behavior,
            lifecycle::apply_close,
            updates::check_app_update,
            app_menu::set_menu_state,
            app_menu::show_application_menu,
            approvals::task_approvals,
            approvals::answer_approval,
            approvals::set_task_permission,
            workflows::workflow_catalog,
            schedules::schedule_catalog,
            schedules::preview_schedule,
            schedules::save_schedule,
            schedules::set_schedule_enabled,
            schedules::remove_schedule,
            schedules::run_schedule,
            workflows::save_workflow,
            workflows::remove_workflow,
            workflows::archive_workflow,
            workflows::generate_workflow,
            workflows::start_workflow,
            workflows::workflow_run,
            workflows::collaboration::workflow_collaborate,
            workflows::control_workflow,
            workflows::rework::rework_workflow,
            quotas::agent_quota,
            qoder_sdk::qoder_sdk_status,
            workflows::artifacts::workflow_artifacts,
            workflows::sharing::workflow_step_input,
            workflows::artifacts::task_artifacts,
            workflows::artifacts::task_artifact,
            workflows::artifacts::workflow_artifact,
            lan::lan_status,
            lan::lan_enable,
            lan::lan_disable,
            lan::lan_invite,
            lan::lan_approve,
            lan::lan_revoke,
            lan::lan_pair_begin,
            lan::lan_pair_finish,
            lan::lan_forget,
            lan::lan_rpc,
            lan::lan_remote_snapshots,
            instructions::instruction_files,
            instructions::read_instruction,
            instructions::save_instruction,
            integrations::integration_view,
            integrations::integration_save_mcp,
            integrations::integration_save_skill,
            integrations::integration_import_skill,
            integrations::integration_remove_skill,
            todos::list_todos,
            todos::save_todo,
            todos::move_todo,
            todos::complete_todo,
            todos::remove_todo,
            templates::list_task_templates,
            templates::save_task_template,
            templates::remove_task_template,
            prompt_optimizer::optimize_prompt,
            skill_writer::write_skill,
            skill_writer::open_skill_library,
            about::app_info,
            about::open_project_link,
            about::open_conversation_link,
            get_snapshot,
            temporary_projects::create_temporary_project,
            temporary_projects::destroy_temporary_conversation,
            temporary_projects::keep_temporary_project,
            temporary_projects::cleanup_temporary_project,
            storage::scan_storage,
            storage::delete_storage_items,
            files::system_file_action,
            files::project_files,
            files::browse_project_directory,
            files::search_project_files,
            files::read_project_file,
            image_files::read_project_image,
            files::save_project_file,
            files::project_changes,
            files::project_file_diff,
            get_detail,
            history_page::get_history_page,
            file_changes::task_changes,
            task_titles::task_title_mode,
            task_titles::set_task_title_mode,
            conversation_edit::prepare_message_edit,
            conversation_edit::edit_message,
            service_ports::probe_service_ports,
            commands::task_commands,
            model_catalog::agent_models,
            commands::set_task_model,
            task_context::compact_task,
            create_task,
            providers::save_provider,
            providers::migrate_provider_key,
            providers::fetch_provider_models,
            providers::test_provider_connection,
            providers::remove_provider,
            followup::queue_message,
            followup::remove_queued_message,
            followup::run_queued_messages,
            terminal::connect_agent_terminal,
            start_task,
            stop_task,
            save_agent,
            remove_agent,
            archive_task,
            organization::workspace_marks,
            organization::mark_workspace_item,
            organization::delete_archived_tasks,
            organization::preview_archived_deletion,
            rename_task,
            add_project,
            parse_command,
            export_file,
            llm_settings::llm_status,
            llm_settings::clear_llm,
            import_plugin,
            extensions::extension_catalog,
            extensions::inspect_extension,
            extensions::install_extension,
            extensions::configure_extension,
            extensions::remove_extension,
            extensions::load_extension,
            extensions::extension_storage,
            terminal::terminal_start,
            terminal::project_terminal_start,
            live_status::task_live_status,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_read,
            llm_settings::configure_llm,
            ai_backend::ai_source_settings,
            ai_backend::set_ai_source,
            supervision::set_task_supervision,
            supervisor::test_llm,
            supervisor::start_supervisor
        ])
        .build(tauri::generate_context!())
        .expect("无法启动 OiAgent")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { ref api, .. } = event {
                if !app
                    .state::<lifecycle::Lifecycle>()
                    .approved
                    .load(std::sync::atomic::Ordering::Acquire)
                {
                    api.prevent_exit();
                    lifecycle::request(app, lifecycle::CloseIntent::Quit);
                }
            }
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                lifecycle::show(app);
            }
            if let tauri::RunEvent::Exit = event {
                if let Err(error) = lifecycle::shutdown(app) {
                    eprintln!("Shutdown cleanup failed: {error}");
                }
            }
        });
}

#[cfg(test)]
mod integration_tests;
