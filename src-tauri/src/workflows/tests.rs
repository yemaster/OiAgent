use super::*;
use std::{
    io::{BufRead, BufReader, Read, Write},
    time::{Duration, Instant},
};
use tauri::test::{mock_builder, mock_context, noop_assets, MockRuntime};
pub(super) fn fixture(script: &str) -> (tauri::App<MockRuntime>, tempfile::TempDir) {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().canonicalize().unwrap();
    let app = mock_builder().build(mock_context(noop_assets())).unwrap();
    let state = AppState::load(path.clone()).unwrap();
    let executable = path.join("fixture-agent");
    std::fs::write(&executable, format!("#!/bin/sh\n{script}\n")).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    state.db.lock().unwrap().agents.push(Agent {
        id: "fixture".into(),
        name: "Fixture".into(),
        kind: "codex".into(),
        executable: executable.to_string_lossy().into(),
        args: vec![],
        available: true,
        version: "".into(),
        version_error: None,
        custom: false,
    });
    app.manage(state);
    (app, tmp)
}
fn success() -> &'static str {
    "printf '%s\\n' '{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"Fixture evidence collected\"}}'"
}

#[test]
fn workflow_launch_config_is_applied_to_children_and_preserved_on_resume() {
    let (app, _tmp, mut run) = collaboration_run();
    let state = app.state::<AppState>();
    run.definition.steps[0].agent_id = "fixture".into();
    run.definition.steps[0].permission = "workspace-write".into();
    run.definition.collaboration.preferences[0].config = execution::Config {
        model: "contest-model".into(),
        model_options: Some(crate::model_options::ModelOptions {
            effort: "high".into(),
            service_tier: "priority".into(),
            ..Default::default()
        }),
        permission_mode: Some("workspace-write".into()),
        ..Default::default()
    };
    let child = continuation::create_child(&state, &run, 0, "solve".into()).unwrap();
    assert_eq!(child.model, "contest-model");
    assert_eq!(child.permission, "workspace-write");
    assert_eq!(
        child.extra_args,
        [
            "-c",
            "model_reasoning_effort=\"high\"",
            "-c",
            "service_tier=\"priority\""
        ]
    );
    state
        .update(&child.id, |t| {
            t.status = "completed".into();
            t.session_id = Some("original-session".into());
        })
        .unwrap();
    run.project = child.project.clone();
    run.steps[0].resume_task_id = Some(child.id.clone());
    let resumed = continuation::create_child(&state, &run, 0, "repair".into()).unwrap();
    assert_eq!(resumed.id, child.id);
    assert_eq!(
        resumed.session_id,
        child.session_id.or(Some("original-session".into()))
    );
    assert_eq!(resumed.extra_args, child.extra_args);
    assert_eq!(resumed.model, child.model);
    run.definition.steps[0].model = "different-model".into();
    let override_config = execution::resolve(
        &run.definition,
        &run.definition.steps[0],
        "fixture",
        "codex",
    )
    .unwrap();
    assert!(
        override_config.options.effort.is_empty(),
        "new models cannot inherit old tuning"
    );
}

#[test]
fn claude_auto_and_effort_reach_native_arguments_without_changing_readonly_nodes() {
    let (app, _tmp, mut run) = collaboration_run();
    let state = app.state::<AppState>();
    state.db.lock().unwrap().agents[0].kind = "claude".into();
    run.definition.steps[0].agent_id = "fixture".into();
    run.definition.collaboration.preferences[0].config = execution::Config {
        model: "sonnet".into(),
        model_options: Some(crate::model_options::ModelOptions {
            effort: "high".into(),
            ..Default::default()
        }),
        permission_mode: Some("auto".into()),
        ..Default::default()
    };
    assert!(validate(&run.definition, &state.db.lock().unwrap(), true).is_ok());
    let read = continuation::create_child(&state, &run, 0, "inspect".into()).unwrap();
    assert_eq!(read.permission, "plan");
    let write = continuation::create_child(&state, &run, 2, "implement".into()).unwrap();
    assert_eq!(write.permission, "auto");
    assert_eq!(write.extra_args, ["--effort", "high"]);
    let args = runtime::arguments(&state.db.lock().unwrap().agents[0], &write);
    assert!(args.windows(2).any(|p| p == ["--permission-mode", "auto"]));
    assert!(args.windows(2).any(|p| p == ["--effort", "high"]));
    assert!(args.windows(2).any(|p| p == ["--model", "sonnet"]));
    run.definition.steps[0].permission_mode = Some("auto".into());
    assert!(validate(&run.definition, &state.db.lock().unwrap(), true)
        .unwrap_err()
        .contains("只读"));
    run.definition.steps[0].permission_mode = None;
    run.definition.collaboration.preferences[0]
        .config
        .permission_mode = Some("bogus".into());
    assert!(validate(&run.definition, &state.db.lock().unwrap(), true).is_err());
}

#[test]
fn static_defaults_do_not_leak_across_agents_or_api_overrides() {
    let (app, _tmp) = fixture(success());
    let mut def = definition(vec![step("agent")]);
    def.default_agent_id = "fixture".into();
    def.default_config = execution::Config {
        model: "custom-model".into(),
        model_options: Some(crate::model_options::ModelOptions {
            effort: "high".into(),
            ..Default::default()
        }),
        provider_id: Some("api".into()),
        permission_mode: Some("auto".into()),
    };
    let same = execution::resolve(&def, &def.steps[0], "fixture", "claude").unwrap();
    assert_eq!(same.model, "custom-model");
    assert_eq!(same.permission, "plan");
    assert_eq!(same.provider_id.as_deref(), Some("api"));
    def.steps[0].provider_id = Some("local".into());
    let local = execution::resolve(&def, &def.steps[0], "fixture", "claude").unwrap();
    assert!(local.model.is_empty());
    assert!(local.options.effort.is_empty());
    assert_eq!(local.provider_id, None);
    def.steps[0].provider_id = None;
    let other = execution::resolve(&def, &def.steps[0], "another", "codex").unwrap();
    assert!(other.model.is_empty());
    assert!(other.options.effort.is_empty());
    assert_eq!(other.permission, "read-only");
    assert_eq!(other.provider_id, None);
    drop(app);
}
fn step(kind: &str) -> Step {
    Step {
        id: uuid::Uuid::new_v4().to_string(),
        title: kind.into(),
        kind: kind.into(),
        prompt: "Check the fixture".into(),
        agent_id: "fixture".into(),
        permission: "read-only".into(),
        model: "".into(),
        model_options: None,
        permission_mode: None,
        provider_id: None,
        execution_timeout_minutes: None,
        max_repairs: 0,
        unlimited_repairs: false,
        review_mode: None,
        repair_target_id: None,
        position: None,
    }
}
fn definition(steps: Vec<Step>) -> Definition {
    Definition {
        default_config: Default::default(),
        collaboration: Default::default(),
        supervision: Default::default(),
        id: "".into(),
        revision: 0,
        name: "Fixture workflow".into(),
        goal: "Verify fixture".into(),
        steps,
        default_agent_id: String::new(),
        edges: None,
        max_parallel: 2,
    }
}
fn launch(app: &tauri::App<MockRuntime>, definition: Definition) -> String {
    start(
        app.handle().clone(),
        definition,
        app.state::<AppState>().dir.to_string_lossy().into(),
    )
    .unwrap()
    .id
}
fn settled(app: &tauri::App<MockRuntime>, id: &str) -> Run {
    let start = Instant::now();
    loop {
        let state = app.state::<AppState>();
        let run = get(&state, id).unwrap();
        if run.status != "running" && !state.workflow_workers.lock().unwrap().contains(id) {
            return run;
        }
        assert!(
            start.elapsed() < Duration::from_secs(12),
            "workflow timed out: {}",
            run.error
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}
#[test]
fn approval_resumes_without_repeating_completed_steps_and_preserves_context() {
    let (app, _tmp) = fixture(success());
    let id = launch(
        &app,
        definition(vec![step("agent"), step("approval"), step("agent")]),
    );
    let waiting = settled(&app, &id);
    assert_eq!(waiting.cursor, 1);
    assert_eq!(waiting.steps[1].status, "approval");
    let state = app.state::<AppState>();
    assert_eq!(state.db.lock().unwrap().tasks.len(), 2);
    assert!(control(app.handle(), &id, "resume", waiting.revision, "").is_err());
    control(
        app.handle(),
        &id,
        "approve",
        waiting.revision,
        "Keep changes minimal",
    )
    .unwrap();
    assert!(control(app.handle(), &id, "approve", waiting.revision, "").is_err());
    let done = settled(&app, &id);
    assert_eq!(done.status, "completed");
    assert_eq!(done.steps[0].attempts, 1);
    let db = state.db.lock().unwrap();
    assert_eq!(db.tasks.len(), 3);
    assert!(db.tasks[2].prompt.contains("Fixture evidence collected"));
    assert!(db.tasks[2].prompt.contains("Keep changes minimal"));
}
#[test]
fn cancellation_does_not_start_later_steps_or_resurrect_the_run() {
    let (app, _tmp) = fixture(&format!("sleep 1\n{}", success()));
    let id = launch(&app, definition(vec![step("agent"), step("agent")]));
    let state = app.state::<AppState>();
    let start = Instant::now();
    loop {
        if state
            .db
            .lock()
            .unwrap()
            .tasks
            .iter()
            .any(|t| t.parent_id.as_deref() == Some(&id) && t.status == "running")
        {
            break;
        }
        assert!(start.elapsed() < Duration::from_secs(5));
        std::thread::sleep(Duration::from_millis(20));
    }
    let current = get(&state, &id).unwrap();
    control(app.handle(), &id, "cancel", current.revision, "").unwrap();
    let stopped = settled(&app, &id);
    assert_eq!(stopped.status, "cancelled");
    assert_eq!(stopped.steps[1].attempts, 0);
    assert_eq!(state.db.lock().unwrap().tasks.len(), 2);
}
#[test]
fn restart_recovers_completed_outputs_and_requires_manual_retry_for_unknown_effects() {
    let (app, _tmp) = fixture(success());
    let id = launch(&app, definition(vec![step("agent"), step("approval")]));
    settled(&app, &id);
    let state = app.state::<AppState>();
    {
        let mut db = state.db.lock().unwrap();
        let run = &mut db.workflow_runs[0];
        run.status = "running".into();
        run.cursor = 0;
        run.steps[0].status = "running".into();
        run.steps[0].output.clear();
        state.save(&db).unwrap();
    }
    let restored = AppState::load(state.dir.clone()).unwrap();
    let run = get(&restored, &id).unwrap();
    assert_eq!(run.status, "waiting");
    assert_eq!(run.cursor, 1);
    assert!(run.steps[0].output.contains("Fixture evidence"));
    {
        let mut db = state.db.lock().unwrap();
        db.tasks[1].status = "running".into();
        state.save(&db).unwrap();
    }
    let restored = AppState::load(state.dir.clone()).unwrap();
    let run = get(&restored, &id).unwrap();
    assert_eq!(run.cursor, 0);
    assert_eq!(run.steps[0].status, "failed");
}
#[test]
fn validates_limits_permissions_and_review_repair_targets() {
    let (app, _tmp) = fixture(success());
    let state = app.state::<AppState>();
    let db = state.db.lock().unwrap();
    assert!(validate(&definition(vec![]), &db, true).is_err());
    let mut agent = step("agent");
    agent.permission = "danger-full-access".into();
    assert!(validate(&definition(vec![agent]), &db, true).is_err());
    let mut review = step("review");
    review.max_repairs = 1;
    assert!(validate(
        &definition(vec![step("approval"), review.clone()]),
        &db,
        true
    )
    .is_err());
    assert!(validate(&definition(vec![step("agent"), review]), &db, true).is_ok());
}
#[test]
fn review_repairs_are_bounded_and_keep_attempt_history() {
    let (app, _tmp) = fixture(success());
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    listener.set_nonblocking(true).unwrap();
    let server = std::thread::spawn(move || {
        for _ in 0..2 {
            let started = Instant::now();
            let mut socket = loop {
                if let Ok((socket, _)) = listener.accept() {
                    break socket;
                }
                assert!(started.elapsed() < Duration::from_secs(10));
                std::thread::sleep(Duration::from_millis(10));
            };
            socket.set_nonblocking(false).unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(socket.try_clone().unwrap());
            let mut len = 0;
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" {
                    break;
                }
                if line.to_lowercase().starts_with("content-length:") {
                    len = line
                        .split(':')
                        .nth(1)
                        .unwrap()
                        .trim()
                        .parse::<usize>()
                        .unwrap();
                }
            }
            let mut request = vec![0; len];
            reader.read_exact(&mut request).unwrap();
            assert!(String::from_utf8_lossy(&request).contains("Fixture evidence"));
            let body = serde_json::json!({"choices":[{"message":{"content":"{\"passed\":false,\"summary\":\"Need more evidence\"}"}}],"usage":{"prompt_tokens":20,"completion_tokens":5}}).to_string();
            write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body).unwrap();
        }
    });
    let state = app.state::<AppState>();
    *state.llm.lock().unwrap() = crate::llm_settings::LlmSettings::session(supervisor::LlmConfig {
        agent_runner: None,
        api_format: Default::default(),
        base_url: format!("http://{address}/v1"),
        model: "fixture".into(),
        api_key: "".into(),
    });
    let mut review = step("review");
    review.max_repairs = 1;
    let id = launch(&app, definition(vec![step("agent"), review]));
    let waiting = settled(&app, &id);
    assert_eq!(waiting.status, "waiting");
    assert_eq!(waiting.steps[0].attempts, 2);
    assert_eq!(waiting.steps[0].task_ids.len(), 1);
    assert_eq!(waiting.steps[1].repairs, 1);
    assert_eq!(waiting.steps[1].status, "failed");
    assert_eq!(waiting.llm_usage.input, 40);
    assert!(state
        .db
        .lock()
        .unwrap()
        .tasks
        .last()
        .unwrap()
        .active_prompt
        .as_deref()
        .unwrap()
        .contains("Need more evidence"));
    server.join().unwrap();
}

#[test]
fn pause_finishes_current_step_then_resume_skips_completed_work() {
    let (app, _tmp) = fixture(&format!("sleep 0.3\n{}", success()));
    let id = launch(&app, definition(vec![step("agent"), step("agent")]));
    let state = app.state::<AppState>();
    let started = Instant::now();
    loop {
        if get(&state, &id).unwrap().steps[0].status == "running" {
            break;
        }
        assert!(started.elapsed() < Duration::from_secs(5));
        std::thread::sleep(Duration::from_millis(10));
    }
    // Pause accepts a slightly stale revision: it never authorizes more work.
    control(app.handle(), &id, "pause", 1, "").unwrap();
    let paused = settled(&app, &id);
    assert_eq!(paused.cursor, 1);
    assert_eq!(paused.steps[0].status, "completed");
    assert_eq!(paused.steps[1].attempts, 0);
    control(app.handle(), &id, "resume", paused.revision, "").unwrap();
    let done = settled(&app, &id);
    assert_eq!(done.status, "completed");
    assert_eq!(done.steps[0].attempts, 1);
}

#[test]
fn failed_process_can_be_retried_without_losing_attempts() {
    let (app, _tmp) = fixture(&format!(
        "if [ ! -f retry-marker ]; then touch retry-marker; exit 1; fi\n{}",
        success()
    ));
    let id = launch(&app, definition(vec![step("agent")]));
    let failed = settled(&app, &id);
    assert_eq!(failed.status, "waiting");
    assert_eq!(failed.steps[0].status, "failed");
    {
        let state = app.state::<AppState>();
        state.db.lock().unwrap().tasks[1].status = "running".into();
        assert!(control(app.handle(), &id, "retry", failed.revision, "")
            .unwrap_err()
            .contains("仍在运行"));
        state.db.lock().unwrap().tasks[1].status = "failed".into();
    }
    control(app.handle(), &id, "retry", failed.revision, "Retry fixture").unwrap();
    let done = settled(&app, &id);
    assert_eq!(done.status, "completed");
    assert_eq!(done.steps[0].task_ids.len(), 1);
    assert_eq!(done.steps[0].attempts, 2);
}

#[test]
fn generated_plan_keeps_user_goal_and_rejects_unavailable_or_unsafe_steps() {
    let (app, _tmp) = fixture(success());
    let state = app.state::<AppState>();
    let db = state.db.lock().unwrap();
    let mut plan = serde_json::json!({
        "name":"模型名称", "goal":"model must not replace the user's goal",
        "id":"existing-id", "revision":999,
        "steps":[
            {"id":"inspect", "title":"检查", "kind":"agent", "prompt":"检查已有实现并报告结果", "agentId":"fixture", "permission":"read-only", "model":"invented-model", "providerId":"secret-provider", "modelOptions":{"effort":"max"}, "permissionMode":"yolo", "executionTimeoutMinutes":30, "maxRepairs":2},
            {"id":"review", "title":"核对", "kind":"review", "prompt":"按目标核对报告中的证据", "maxRepairs":2}
        ]
    });
    let decoded = prompts::decode(
        &format!("```json\n{plan}\n```"),
        "仅检查，不修改",
        "我的名称",
        &db,
    )
    .unwrap();
    assert_eq!(decoded.goal, "仅检查，不修改");
    assert_eq!(decoded.name, "我的名称");
    assert!(decoded
        .steps
        .iter()
        .all(|step| step.execution_timeout_minutes.is_none()));
    assert!(decoded.id.is_empty());
    assert_eq!(decoded.revision, 0);
    assert!(decoded.steps.iter().all(|s| s.max_repairs == 0
        && s.provider_id.is_none()
        && s.model.is_empty()
        && s.model_options.is_none()
        && s.permission_mode.is_none()));
    assert!(db.tasks.is_empty());
    plan["steps"][0]["agentId"] = serde_json::json!("uninstalled");
    assert!(prompts::decode(&plan.to_string(), "goal", "", &db)
        .unwrap_err()
        .contains("不可用"));
    plan["steps"][0]["agentId"] = serde_json::json!("fixture");
    plan["steps"][0]["permission"] = serde_json::json!("full-access");
    assert!(prompts::decode(&plan.to_string(), "goal", "", &db)
        .unwrap_err()
        .contains("权限"));
    plan["steps"][0]["permission"] = serde_json::json!("read-only");
    plan["steps"][1]["kind"] = serde_json::json!("parallel");
    assert!(prompts::decode(&plan.to_string(), "goal", "", &db)
        .unwrap_err()
        .contains("类型"));
    plan["steps"] = serde_json::json!([]);
    assert!(prompts::decode(&plan.to_string(), "goal", "", &db)
        .unwrap_err()
        .contains("2–12"));
}

#[test]
fn legacy_step_timeouts_are_ignored_and_removed_on_save() {
    let (app, _tmp) = fixture(success());
    let mut value = serde_json::to_value(definition(vec![step("agent")])).unwrap();
    // Even a previously invalid zero-minute limit no longer controls dispatch.
    value["steps"][0]["timeoutMinutes"] = serde_json::json!(0);
    let loaded: Definition = serde_json::from_value(value).unwrap();
    assert!(serde_json::to_value(&loaded).unwrap()["steps"][0]
        .get("timeoutMinutes")
        .is_none());
    let id = launch(&app, loaded);
    assert_eq!(settled(&app, &id).status, "completed");
}

#[test]
fn execution_limits_are_opt_in_and_use_the_user_selected_duration() {
    assert!(!engine::execution_limit_reached(
        None,
        Duration::from_secs(86400)
    ));
    assert!(!engine::execution_limit_reached(
        Some(60),
        Duration::from_secs(1801)
    ));
    assert!(!engine::execution_limit_reached(
        Some(30),
        Duration::from_secs(1799)
    ));
    assert!(engine::execution_limit_reached(
        Some(30),
        Duration::from_secs(1800)
    ));
    let (app, _tmp) = fixture(success());
    let state = app.state::<AppState>();
    let mut custom = definition(vec![step("agent")]);
    custom.steps[0].execution_timeout_minutes = Some(90);
    let decoded: Definition =
        serde_json::from_value(serde_json::to_value(&custom).unwrap()).unwrap();
    assert_eq!(decoded.steps[0].execution_timeout_minutes, Some(90));
    assert!(validate(&decoded, &state.db.lock().unwrap(), true).is_ok());
    custom.steps[0].execution_timeout_minutes = Some(0);
    assert!(validate(&custom, &state.db.lock().unwrap(), true).is_err());
}

fn graph_definition(mut steps: Vec<Step>, links: &[(usize, usize, Option<&str>)]) -> Definition {
    for step in &mut steps {
        step.agent_id.clear();
    }
    let edges = links
        .iter()
        .enumerate()
        .map(|(i, (source, target, branch))| Edge {
            id: format!("edge-{i}"),
            source: steps[*source].id.clone(),
            target: steps[*target].id.clone(),
            branch: branch.map(str::to_owned),
        })
        .collect();
    Definition {
        default_config: Default::default(),
        supervision: Default::default(),
        default_agent_id: "fixture".into(),
        edges: Some(edges),
        ..definition(steps)
    }
}
fn await_run(app: &tauri::App<MockRuntime>, id: &str, predicate: impl Fn(&Run) -> bool) -> Run {
    let start = Instant::now();
    loop {
        let run = get(&app.state::<AppState>(), id).unwrap();
        if predicate(&run) {
            return run;
        }
        assert!(
            start.elapsed() < Duration::from_secs(8),
            "condition timeout: {run:?}"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}
#[test]
fn graph_parallel_roots_join_once_and_inherit_default_agent() {
    let (app, _tmp) = fixture(&format!("sleep 0.5\n{}", success()));
    // The join comes FIRST in the array: dependencies, not display order, govern execution.
    let def = graph_definition(
        vec![step("agent"), step("agent"), step("agent")],
        &[(1, 0, None), (2, 0, None)],
    );
    let id = launch(&app, def);
    let parallel = await_run(&app, &id, |r| {
        r.steps[1].status == "running" && r.steps[2].status == "running"
    });
    assert_eq!(parallel.steps[0].attempts, 0);
    let done = settled(&app, &id);
    assert_eq!(done.status, "completed");
    assert!(done.steps.iter().all(|s| s.attempts == 1));
    let state = app.state::<AppState>();
    let db = state.db.lock().unwrap();
    let join = db
        .tasks
        .iter()
        .find(|t| done.steps[0].task_ids.contains(&t.id))
        .unwrap();
    assert_eq!(join.agent_id, "fixture");
    assert_eq!(join.prompt.matches("Fixture evidence collected").count(), 2);
}
#[test]
fn graph_serializes_writers_and_pause_drains_parallel_work() {
    let (app, _tmp) = fixture(&format!("sleep 0.5\n{}", success()));
    let mut writer = step("agent");
    writer.permission = "workspace-write".into();
    let id = launch(&app, graph_definition(vec![step("agent"), writer], &[]));
    let first = await_run(&app, &id, |r| r.steps[0].status == "running");
    assert_eq!(first.steps[1].attempts, 0);
    control(app.handle(), &id, "pause", first.revision, "").unwrap();
    let paused = settled(&app, &id);
    assert_eq!(paused.steps[0].status, "completed");
    assert_eq!(paused.steps[1].attempts, 0);
    control(app.handle(), &id, "resume", paused.revision, "").unwrap();
    let done = settled(&app, &id);
    assert_eq!(done.status, "completed");
    assert_eq!(done.steps[0].attempts, 1);
}
#[test]
fn graph_approvals_are_addressable_and_do_not_block_independent_paths() {
    let (app, _tmp) = fixture(success());
    let def = graph_definition(
        vec![
            step("approval"),
            step("approval"),
            step("agent"),
            step("agent"),
        ],
        &[(0, 3, None), (1, 3, None), (2, 3, None)],
    );
    let id = launch(&app, def.clone());
    let waiting = settled(&app, &id);
    assert_eq!(waiting.steps[2].status, "completed");
    assert_eq!(waiting.steps[3].attempts, 0);
    graph::control(
        app.handle(),
        &id,
        "approve",
        waiting.revision,
        "Second approved",
        Some(&def.steps[1].id),
    )
    .unwrap();
    let next = settled(&app, &id);
    assert_eq!(next.steps[0].status, "approval");
    assert_eq!(next.steps[1].status, "completed");
    assert_eq!(next.steps[3].attempts, 0);
    graph::control(
        app.handle(),
        &id,
        "approve",
        next.revision,
        "First approved",
        Some(&def.steps[0].id),
    )
    .unwrap();
    let done = settled(&app, &id);
    assert_eq!(done.status, "completed");
    let state = app.state::<AppState>();
    let db = state.db.lock().unwrap();
    let join = db
        .tasks
        .iter()
        .find(|t| done.steps[3].task_ids.contains(&t.id))
        .unwrap();
    assert!(join.prompt.contains("First approved") && join.prompt.contains("Second approved"));
}
#[test]
fn graph_cancel_stops_all_parallel_nodes_and_never_dispatches_join() {
    let (app, _tmp) = fixture(&format!("sleep 1\n{}", success()));
    let id = launch(
        &app,
        graph_definition(
            vec![step("agent"), step("agent"), step("agent")],
            &[(0, 2, None), (1, 2, None)],
        ),
    );
    let current = await_run(&app, &id, |r| {
        r.steps[0].status == "running" && r.steps[1].status == "running"
    });
    // This is also the entry used by cancellation from the ordinary task list.
    control(app.handle(), &id, "cancel", current.revision, "").unwrap();
    let done = settled(&app, &id);
    assert_eq!(done.status, "cancelled");
    assert_eq!(done.steps[2].attempts, 0);
    assert!(done.steps.iter().all(|s| s.status == "cancelled"));
}
#[test]
fn graph_recovery_handles_every_active_node_without_replaying_unknown_effects() {
    let (app, _tmp) = fixture(success());
    let id = launch(
        &app,
        graph_definition(
            vec![step("agent"), step("agent"), step("approval")],
            &[(0, 2, None), (1, 2, None)],
        ),
    );
    let waiting = settled(&app, &id);
    let state = app.state::<AppState>();
    {
        let mut db = state.db.lock().unwrap();
        let unknown = waiting.steps[1].task_ids[0].clone();
        db.tasks
            .iter_mut()
            .find(|t| t.id == unknown)
            .unwrap()
            .status = "running".into();
        let run = &mut db.workflow_runs[0];
        run.status = "running".into();
        run.steps[0].status = "running".into();
        run.steps[1].status = "running".into();
        state.save(&db).unwrap();
    }
    let recovered = AppState::load(state.dir.clone()).unwrap();
    let run = get(&recovered, &id).unwrap();
    assert_eq!(run.status, "waiting");
    assert_eq!(run.steps[0].status, "completed");
    assert_eq!(run.steps[1].status, "failed");
    assert_eq!(run.cursor, 1);
}
#[test]
fn graph_validation_rejects_cycles_invalid_branches_and_shared_repair_targets() {
    let (app, _tmp) = fixture(success());
    let state = app.state::<AppState>();
    let db = state.db.lock().unwrap();
    let mut def = graph_definition(
        vec![step("agent"), step("agent")],
        &[(0, 1, None), (1, 0, None)],
    );
    assert!(validate(&def, &db, true).unwrap_err().contains("循环"));
    def = graph_definition(
        vec![step("condition"), step("agent"), step("agent")],
        &[(0, 1, Some("true"))],
    );
    assert!(validate(&def, &db, true).unwrap_err().contains("两个分支"));
    def = graph_definition(
        vec![step("agent"), step("review"), step("agent")],
        &[(0, 1, None), (0, 2, None)],
    );
    def.steps[1].max_repairs = 1;
    assert!(validate(&def, &db, true).unwrap_err().contains("返工目标"));
    def.steps[1].max_repairs = 0;
    assert!(validate(&def, &db, true).is_ok());
    def.default_agent_id = "missing".into();
    assert!(validate(&def, &db, true).unwrap_err().contains("不可用"));
    def.steps[0].agent_id = "fixture".into();
    def.steps[2].agent_id = "fixture".into();
    assert!(validate(&def, &db, true).is_ok());
}
fn decision_server(
    app: &tauri::App<MockRuntime>,
    replies: Vec<&str>,
) -> std::thread::JoinHandle<()> {
    decision_server_delayed(app, replies, Duration::ZERO)
}
fn decision_server_delayed(
    app: &tauri::App<MockRuntime>,
    replies: Vec<&str>,
    delay: Duration,
) -> std::thread::JoinHandle<()> {
    decision_http_server(
        app,
        replies.into_iter().map(|reply| (200, reply)).collect(),
        delay,
    )
}
fn decision_http_server(
    app: &tauri::App<MockRuntime>,
    replies: Vec<(u16, &str)>,
    delay: Duration,
) -> std::thread::JoinHandle<()> {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    *app.state::<AppState>().llm.lock().unwrap() =
        crate::llm_settings::LlmSettings::session(supervisor::LlmConfig {
            agent_runner: None,
            api_format: Default::default(),
            base_url: format!("http://{address}/v1"),
            model: "fixture".into(),
            api_key: "".into(),
        });
    let replies: Vec<_> = replies
        .into_iter()
        .map(|(status, reply)| (status, reply.to_owned()))
        .collect();
    listener.set_nonblocking(true).unwrap();
    let record_dir = app.state::<AppState>().dir.clone();
    std::thread::spawn(move || {
        for (index, (status, reply)) in replies.into_iter().enumerate() {
            let start = Instant::now();
            let mut socket = loop {
                if let Ok((socket, _)) = listener.accept() {
                    break socket;
                }
                assert!(start.elapsed() < Duration::from_secs(10));
                std::thread::sleep(Duration::from_millis(10));
            };
            socket.set_nonblocking(false).unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(socket.try_clone().unwrap());
            let mut length = 0;
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" {
                    break;
                }
                if line.to_lowercase().starts_with("content-length:") {
                    length = line
                        .split(':')
                        .nth(1)
                        .unwrap()
                        .trim()
                        .parse::<usize>()
                        .unwrap();
                }
            }
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            std::fs::write(
                record_dir.join(format!("review-request-{index}.json")),
                &body,
            )
            .unwrap();
            std::thread::sleep(delay);
            let response = serde_json::json!({"choices":[{"message":{"content":reply}}],"usage":{"prompt_tokens":20,"completion_tokens":5}}).to_string();
            write!(socket,"HTTP/1.1 {status} Response\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",response.len(),response).unwrap();
        }
    })
}
#[test]
fn graph_routes_conditions_skips_unselected_path_and_waits_for_join() {
    for passed in [true, false] {
        let (app, _tmp) = fixture(success());
        let reply = format!("{{\"passed\":{passed},\"summary\":\"Fixture condition evaluated\"}}");
        let server = decision_server(&app, vec![&reply]);
        let id = launch(
            &app,
            graph_definition(
                vec![
                    step("agent"),
                    step("condition"),
                    step("agent"),
                    step("agent"),
                    step("agent"),
                ],
                &[
                    (0, 1, None),
                    (1, 2, Some("true")),
                    (1, 3, Some("false")),
                    (2, 4, None),
                    (3, 4, None),
                ],
            ),
        );
        let done = settled(&app, &id);
        assert_eq!(done.status, "completed");
        assert_eq!(done.steps[1].branch, Some(passed));
        assert_eq!(done.steps[if passed { 3 } else { 2 }].status, "skipped");
        assert_eq!(done.steps[4].attempts, 1);
        assert_eq!(done.llm_usage.input, 20);
        server.join().unwrap();
    }
}
#[test]
fn graph_missing_condition_evidence_pauses_instead_of_guessing() {
    let (app, _tmp) = fixture(success());
    let server = decision_server(&app, vec!["{\"error\":\"Missing evidence\"}"]);
    let id = launch(
        &app,
        graph_definition(
            vec![step("condition"), step("agent"), step("agent")],
            &[(0, 1, Some("true")), (0, 2, Some("false"))],
        ),
    );
    let run = settled(&app, &id);
    assert_eq!(run.status, "waiting");
    assert_eq!(run.steps[0].status, "failed");
    assert_eq!(run.steps[1].attempts, 0);
    assert_eq!(run.steps[2].attempts, 0);
    assert_eq!(run.llm_usage.input, 20);
    server.join().unwrap();
}
#[test]
fn graph_review_repair_reexecutes_only_its_exclusive_parent() {
    let (app, _tmp) = fixture(success());
    let server = decision_server(
        &app,
        vec![
            "{\"passed\":false,\"summary\":\"Need additional evidence\"}",
            "{\"passed\":true,\"summary\":\"Evidence complete\"}",
        ],
    );
    let mut def = graph_definition(
        vec![step("agent"), step("review"), step("agent"), step("agent")],
        &[(0, 1, None), (1, 3, None), (2, 3, None)],
    );
    def.steps[1].max_repairs = 1;
    let id = launch(&app, def);
    let run = settled(&app, &id);
    assert_eq!(run.status, "completed");
    assert_eq!(run.steps[0].attempts, 2);
    assert_eq!(run.steps[1].attempts, 2);
    assert_eq!(run.steps[2].attempts, 1);
    assert_eq!(run.steps[3].attempts, 1);
    let state = app.state::<AppState>();
    let db = state.db.lock().unwrap();
    assert!(db
        .tasks
        .iter()
        .find(|t| t.id == run.steps[0].task_ids[0])
        .unwrap()
        .active_prompt
        .as_deref()
        .unwrap()
        .contains("Need additional evidence"));
    server.join().unwrap();
}

#[test]
fn graph_approval_can_be_given_while_an_independent_agent_is_running() {
    let (app, _tmp) = fixture(&format!("sleep 1\n{}", success()));
    let def = graph_definition(
        vec![step("approval"), step("agent"), step("agent")],
        &[(0, 2, None)],
    );
    let id = launch(&app, def.clone());
    let current = await_run(&app, &id, |r| {
        r.steps[0].status == "approval" && r.steps[1].status == "running"
    });
    graph::control(
        app.handle(),
        &id,
        "approve",
        current.revision,
        "Continue",
        Some(&def.steps[0].id),
    )
    .unwrap();
    let parallel = await_run(&app, &id, |r| {
        r.steps[1].status == "running" && r.steps[2].status == "running"
    });
    assert_eq!(parallel.steps[0].status, "completed");
    assert_eq!(settled(&app, &id).status, "completed");
}

#[test]
fn slow_llm_does_not_block_independent_agent_dispatch() {
    let (app, _tmp) = fixture(success());
    let server = decision_server_delayed(
        &app,
        vec!["{\"passed\":true,\"summary\":\"Condition passed\"}"],
        Duration::from_secs(2),
    );
    let id = launch(
        &app,
        graph_definition(
            vec![
                step("condition"),
                step("agent"),
                step("approval"),
                step("approval"),
                step("agent"),
            ],
            &[(0, 2, Some("true")), (0, 3, Some("false")), (1, 4, None)],
        ),
    );
    let progressed = await_run(&app, &id, |r| {
        r.steps[4].status == "completed" && r.steps[0].status == "running"
    });
    assert_eq!(progressed.steps[1].attempts, 1);
    let waiting = settled(&app, &id);
    assert_eq!(waiting.steps[2].status, "approval");
    assert_eq!(waiting.steps[3].status, "skipped");
    server.join().unwrap();
}

#[test]
fn live_waiting_children_finish_before_the_workflow_advances() {
    for graph in [false, true] {
        let (app, _tmp) = fixture(&format!("sleep 1\n{}", success()));
        let steps = vec![step("agent"), step("agent")];
        let def = if graph {
            graph_definition(steps, &[(0, 1, None)])
        } else {
            definition(steps)
        };
        let id = launch(&app, def);
        let state = app.state::<AppState>();
        // The workflow records the child ID before runtime::start registers it.
        // Simulate an approval only after launch, not while it is still queued.
        let running = await_run(&app, &id, |r| {
            r.steps[0]
                .task_ids
                .first()
                .is_some_and(|id| state.children.lock().unwrap().contains_key(id))
        });
        let child_id = running.steps[0].task_ids[0].clone();
        state
            .update(&child_id, |t| t.status = "waiting".into())
            .unwrap();
        std::thread::sleep(Duration::from_millis(400));
        let during = get(&state, &id).unwrap();
        assert_eq!(during.steps[0].status, "running");
        assert_eq!(during.steps[1].attempts, 0);
        let done = settled(&app, &id);
        assert_eq!(done.status, "completed");
        assert!(done.steps.iter().all(|s| s.attempts == 1));
    }
}

#[test]
fn exited_waiting_children_can_be_retried_and_completed_children_are_not_replayed() {
    for graph in [false, true] {
        for resolved in [false, true] {
            let (app, _tmp) = fixture("exit 1");
            let steps = vec![step("agent"), step("agent")];
            let def = if graph {
                graph_definition(steps, &[(0, 1, None)])
            } else {
                definition(steps)
            };
            let id = launch(&app, def);
            let failed = settled(&app, &id);
            let state = app.state::<AppState>();
            let child_id = &failed.steps[0].task_ids[0];
            state
                .update(child_id, |t| {
                    t.status = if resolved { "completed" } else { "waiting" }.into()
                })
                .unwrap();
            std::fs::write(
                state.dir.join("fixture-agent"),
                format!("#!/bin/sh\n{}\n", success()),
            )
            .unwrap();
            control(app.handle(), &id, "retry", failed.revision, "").unwrap();
            let done = settled(&app, &id);
            assert_eq!(done.status, "completed");
            assert_eq!(done.steps[0].attempts, if resolved { 1 } else { 2 });
            assert_eq!(done.steps[1].attempts, 1);
            assert_eq!(done.steps[0].task_ids.len(), 1);
        }
    }
}

#[test]
fn restart_preserves_waiting_parent_and_recognizes_finished_graph() {
    let (app, _tmp) = fixture(success());
    let id = launch(
        &app,
        graph_definition(vec![step("agent"), step("approval")], &[(0, 1, None)]),
    );
    let waiting = settled(&app, &id);
    let state = app.state::<AppState>();
    let restored = AppState::load(state.dir.clone()).unwrap();
    assert_eq!(get(&restored, &id).unwrap().status, "waiting");
    assert_eq!(
        restored
            .db
            .lock()
            .unwrap()
            .tasks
            .iter()
            .find(|t| t.id == id)
            .unwrap()
            .status,
        "waiting"
    );
    control(app.handle(), &id, "approve", waiting.revision, "").unwrap();
    assert_eq!(settled(&app, &id).status, "completed");
    {
        let mut db = state.db.lock().unwrap();
        db.workflow_runs[0].status = "running".into();
        db.tasks.iter_mut().find(|t| t.id == id).unwrap().status = "running".into();
        state.save(&db).unwrap();
    }
    let restored = AppState::load(state.dir.clone()).unwrap();
    assert_eq!(get(&restored, &id).unwrap().status, "completed");
    assert_eq!(
        restored
            .db
            .lock()
            .unwrap()
            .tasks
            .iter()
            .find(|t| t.id == id)
            .unwrap()
            .status,
        "completed"
    );
}

#[test]
fn transient_llm_failure_retries_and_continues_without_repeating_agents() {
    let (app, _tmp) = fixture(success());
    let server = decision_http_server(
        &app,
        vec![
            (503, "unavailable"),
            (200, r#"{"passed":true,"summary":"Evidence verified"}"#),
        ],
        Duration::ZERO,
    );
    let id = launch(
        &app,
        graph_definition(
            vec![step("agent"), step("review"), step("agent")],
            &[(0, 1, None), (1, 2, None)],
        ),
    );
    let done = settled(&app, &id);
    server.join().unwrap();
    assert_eq!(done.status, "completed");
    assert!(done.steps.iter().all(|s| s.attempts == 1));
    assert_eq!(done.llm_usage.input, 20);
}

#[test]
fn invalid_credentials_do_not_retry_and_cancel_during_backoff_stops_dispatch() {
    for status in [401, 503] {
        let (app, _tmp) = fixture(success());
        let server = decision_http_server(&app, vec![(status, "unavailable")], Duration::ZERO);
        let id = launch(
            &app,
            graph_definition(
                vec![step("agent"), step("review"), step("agent")],
                &[(0, 1, None), (1, 2, None)],
            ),
        );
        if status == 503 {
            let retrying = await_run(&app, &id, |r| r.steps[1].output.contains("秒后重试"));
            control(app.handle(), &id, "cancel", retrying.revision, "").unwrap();
        }
        let done = settled(&app, &id);
        server.join().unwrap();
        assert_eq!(
            done.status,
            if status == 401 {
                "waiting"
            } else {
                "cancelled"
            }
        );
        assert_eq!(done.steps[2].attempts, 0);
        if status == 401 {
            assert!(done.steps[1].output.contains("401"));
        }
    }
}

#[test]
fn llm_retries_are_bounded_and_report_the_final_error() {
    let (app, _tmp) = fixture(success());
    let server = decision_http_server(
        &app,
        vec![
            (503, "unavailable"),
            (503, "unavailable"),
            (503, "unavailable"),
        ],
        Duration::ZERO,
    );
    let config = crate::llm_settings::config(&app.state::<AppState>()).unwrap();
    let mut delays = vec![];
    let error = supervisor::request_with_retry(&config, "fixture", "fixture", |retry, delay| {
        delays.push((retry, delay.as_secs()));
        Ok(())
    })
    .unwrap_err();
    server.join().unwrap();
    assert_eq!(delays, vec![(1, 2), (2, 4)]);
    assert!(error.contains("503"));
}

#[test]
fn application_exit_keeps_incomplete_workflows_resumable() {
    let (app, _tmp) = fixture(&format!("sleep 2\n{}", success()));
    let id = launch(
        &app,
        graph_definition(
            vec![step("agent"), step("approval"), step("agent")],
            &[(0, 1, None), (1, 2, None)],
        ),
    );
    await_run(&app, &id, |run| !run.steps[0].task_ids.is_empty());
    crate::lifecycle::shutdown(app.handle()).unwrap();
    let stopped = settled(&app, &id);
    assert_eq!(stopped.status, "waiting");
    assert_eq!(stopped.steps[0].status, "failed");
    assert_eq!(stopped.steps[1].status, "pending");
    let restored = AppState::load(app.state::<AppState>().dir.clone()).unwrap();
    assert_eq!(get(&restored, &id).unwrap().status, "waiting");
    assert_eq!(
        restored
            .db
            .lock()
            .unwrap()
            .tasks
            .iter()
            .find(|t| t.id == id)
            .unwrap()
            .status,
        "waiting"
    );
}

#[test]
fn stopped_runs_continue_native_sessions_without_repeating_completed_steps() {
    for graph_mode in [false, true] {
        let script = r#"
n=0
[ ! -f calls ] || n=$(cat calls)
n=$((n+1))
printf '%s' "$n" > calls
printf '%s\n' "$@" > "invocation-$n"
if [ "$n" = 2 ]; then
  printf '%s\n' '{"type":"thread.started","thread_id":"fixture-session"}'
  printf '%s\n' '{"type":"item.completed","item":{"type":"agent_message","text":"Partial work saved"}}'
  sleep 8
fi
printf '%s\n' '{"type":"item.completed","item":{"type":"agent_message","text":"Node finished"}}'
"#;
        let (app, _tmp) = fixture(script);
        let steps = vec![step("agent"), step("agent"), step("agent")];
        let def = if graph_mode {
            graph_definition(steps, &[(0, 1, None), (1, 2, None)])
        } else {
            definition(steps)
        };
        let id = launch(&app, def);
        let state = app.state::<AppState>();
        await_run(&app, &id, |run| {
            run.steps[0].status == "completed"
                && run.steps[1].task_ids.last().is_some_and(|id| {
                    state
                        .db
                        .lock()
                        .unwrap()
                        .tasks
                        .iter()
                        .any(|t| &t.id == id && t.session_id.as_deref() == Some("fixture-session"))
                })
        });
        let current = get(&state, &id).unwrap();
        control(app.handle(), &id, "cancel", current.revision, "").unwrap();
        let stopped = settled(&app, &id);
        let start = Instant::now();
        while !state.children.lock().unwrap().is_empty() {
            assert!(start.elapsed() < Duration::from_secs(3));
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(stopped.steps[0].status, "completed");
        control(
            app.handle(),
            &id,
            "resume",
            stopped.revision,
            "继续剩余内容",
        )
        .unwrap();
        assert!(control(app.handle(), &id, "resume", stopped.revision, "").is_err());
        let done = settled(&app, &id);
        assert_eq!(done.status, "completed");
        assert_eq!(done.steps[0].attempts, 1);
        assert_eq!(done.steps[1].attempts, 2);
        assert_eq!(done.steps[2].attempts, 1);
        assert_eq!(
            std::fs::read_to_string(state.dir.join("calls")).unwrap(),
            "4"
        );
        let resumed = std::fs::read_to_string(state.dir.join("invocation-3")).unwrap();
        assert!(resumed.contains("resume\n") && resumed.contains("fixture-session"));
        assert!(resumed.contains("继续这个中断的工作流节点") && resumed.contains("继续剩余内容"));
        assert_eq!(done.steps[1].task_ids.len(), 1);
    }
}

#[test]
fn continue_after_failure_carries_tool_context_without_a_native_session() {
    for graph_mode in [false, true] {
        let (app, _tmp) = fixture(
            r#"
if [ ! -f partial ]; then
  touch partial
  printf '%s\n' '{"type":"item.completed","item":{"type":"command_execution","id":"check","command":"git diff","aggregated_output":"saved-tool-evidence","exit_code":0}}'
  exit 1
fi
printf '%s\n' "$@" > continued-arguments
printf '%s\n' '{"type":"item.completed","item":{"type":"agent_message","text":"continued"}}'
"#,
        );
        let steps = vec![step("agent")];
        let id = launch(
            &app,
            if graph_mode {
                graph_definition(steps, &[])
            } else {
                definition(steps)
            },
        );
        let failed = settled(&app, &id);
        control(
            app.handle(),
            &id,
            "continue",
            failed.revision,
            "保留已有修改",
        )
        .unwrap();
        let done = settled(&app, &id);
        assert_eq!(done.status, "completed");
        let state = app.state::<AppState>();
        let prompt = std::fs::read_to_string(state.dir.join("continued-arguments")).unwrap();
        assert!(prompt.contains("saved-tool-evidence"));
        assert!(prompt.contains("保留已有修改"));
        assert!(prompt.contains("继续这个中断的工作流节点"));
        assert!(!prompt.contains("resume\n"));
        assert_eq!(done.steps[0].task_ids.len(), 1);
    }
}

#[test]
fn resuming_stopped_workflow_reopens_approval_instead_of_skipping_it() {
    for graph_mode in [false, true] {
        let (app, _tmp) = fixture(success());
        let steps = vec![step("agent"), step("approval"), step("agent")];
        let id = launch(
            &app,
            if graph_mode {
                graph_definition(steps, &[(0, 1, None), (1, 2, None)])
            } else {
                definition(steps)
            },
        );
        let waiting = settled(&app, &id);
        control(app.handle(), &id, "cancel", waiting.revision, "").unwrap();
        let stopped = settled(&app, &id);
        control(app.handle(), &id, "resume", stopped.revision, "").unwrap();
        let waiting = settled(&app, &id);
        assert_eq!(waiting.steps[0].attempts, 1);
        assert_eq!(waiting.steps[1].status, "approval");
        assert_eq!(waiting.steps[2].attempts, 0);
        control(app.handle(), &id, "approve", waiting.revision, "").unwrap();
        assert_eq!(settled(&app, &id).status, "completed");
    }
}

#[test]
fn continuation_checkpoint_survives_restart_and_does_not_cross_providers() {
    let (app, _tmp) = fixture("exit 1");
    let id = launch(&app, definition(vec![step("agent")]));
    let mut run = settled(&app, &id);
    let state = app.state::<AppState>();
    let previous_id = run.steps[0].task_ids[0].clone();
    {
        let mut db = state.db.lock().unwrap();
        let task = db.tasks.iter_mut().find(|t| t.id == previous_id).unwrap();
        task.session_id = Some("private-session".into());
        task.provider_id = Some("different-provider".into());
    }
    continuation::prepare(&state, &mut run, 0).unwrap();
    engine::save_run(app.handle(), run).unwrap();
    let restored = AppState::load(state.dir.clone()).unwrap();
    let run = get(&restored, &id).unwrap();
    assert_eq!(
        run.steps[0].resume_task_id.as_deref(),
        Some(previous_id.as_str())
    );
    let child =
        continuation::create_child(&restored, &run, 0, "Finish remaining work".into()).unwrap();
    assert!(child.session_id.is_none());
    assert!(child.prompt.contains("继续这个中断的工作流节点"));
    assert_eq!(child.status, "queued");
}

#[test]
fn stopped_llm_attempt_cannot_restart_after_a_new_attempt_begins() {
    let (app, _tmp) = fixture("exit 1");
    let id = launch(&app, definition(vec![step("agent")]));
    let mut old = settled(&app, &id);
    old.status = "running".into();
    old.steps[0].status = "running".into();
    let mut current = old.clone();
    current.steps[0].attempts += 1;
    engine::save_run(app.handle(), current).unwrap();
    let error = engine::request(
        app.handle(),
        &old,
        0,
        &supervisor::LlmConfig {
            agent_runner: None,
            api_format: Default::default(),
            base_url: "invalid://must-not-send".into(),
            model: "fixture".into(),
            api_key: "".into(),
        },
        "Review",
        "Evidence",
    )
    .unwrap_err();
    assert_eq!(error, "工作流已停止");
}

#[test]
fn artifacts_are_shared_with_downstream_agents_and_reviewers() {
    for graph_mode in [false, true] {
        let (app, _tmp) = fixture(
            r#"
mkdir -p plans
if [ ! -f plans/analysis.md ]; then
  printf '%s' 'SOURCE-EVIDENCE: conclusion A is backed by observation B.' > plans/analysis.md
  printf '%s\n' '{"type":"item.completed","item":{"type":"agent_message","text":"分析已写入 `plans/analysis.md`"}}'
else
  printf '%s\n' "$@" > handoff-arguments
  printf '%s' 'FINAL-DELIVERABLE: A maps to B.' > summary.md
  printf '%s\n' '{"type":"item.completed","item":{"type":"agent_message","text":"完成。\n## 最终产物\n- [报告](summary.md)"}}'
fi
"#,
        );
        let server = decision_server(
            &app,
            vec![
                r#"{"passed":true,"summary":"通过，证据和汇总匹配。可改进项：可选基准测试未执行，不影响交付。"}"#,
            ],
        );
        let steps = vec![step("agent"), step("agent"), step("review")];
        let id = launch(
            &app,
            if graph_mode {
                graph_definition(steps, &[(0, 1, None), (1, 2, None)])
            } else {
                definition(steps)
            },
        );
        let run = settled(&app, &id);
        assert_eq!(run.status, "completed", "{}", run.error);
        server.join().unwrap();
        let state = app.state::<AppState>();
        let handoff = std::fs::read_to_string(state.dir.join("handoff-arguments")).unwrap();
        assert!(handoff.contains("SOURCE-EVIDENCE"));
        let review = std::fs::read_to_string(state.dir.join("review-request-0.json")).unwrap();
        assert!(review.contains("SOURCE-EVIDENCE"));
        assert!(review.contains("FINAL-DELIVERABLE"));
        let files = artifacts::collect(&state, &run, &[0, 1]);
        assert_eq!(
            files
                .files
                .iter()
                .filter(|file| file.error.is_none())
                .count(),
            1
        );
        assert_eq!(files.files[0].relative_path, "summary.md");
        // Rechecking must read the edited file, rather than reuse the old excerpt.
        std::fs::write(state.dir.join("summary.md"), "UPDATED-DELIVERABLE").unwrap();
        let evidence = artifacts::evidence(&state, &run, &[0, 1]).to_string();
        assert!(evidence.contains("UPDATED-DELIVERABLE"));
        assert!(!evidence.contains("FINAL-DELIVERABLE"));
    }
}

#[test]
fn published_artifacts_take_priority_over_internal_evidence() {
    let (app, _tmp) = fixture(success());
    let steps = vec![step("agent"), step("agent"), step("agent")];
    let id = launch(&app, graph_definition(steps, &[(0, 2, None)]));
    let mut run = settled(&app, &id);
    let state = app.state::<AppState>();
    for step in &mut run.steps {
        step.task_ids.clear();
    }
    for path in ["draft.md", "parallel.md", "final report.md"] {
        std::fs::write(state.dir.join(path), format!("BODY-{path}")).unwrap();
    }
    for (index, path) in ["draft.md", "parallel.md", "final report.md"]
        .iter()
        .enumerate()
    {
        let id = format!("artifact-{index}");
        run.steps[index].task_ids.push(id.clone());
        let message = serde_json::json!({"role":"tool","text":"file_change","timestamp":"","tool":{
            "name":"file_change","state":"completed","input":{"changes":[{"path":path,"kind":"add"}]}
        }});
        std::fs::write(
            state.dir.join("logs").join(format!("{id}.messages.jsonl")),
            format!("{message}\n"),
        )
        .unwrap();
    }
    // Successful mutations remain visible even if a later step omits them.
    run.steps[0].output = "Draft `draft.md`".into();
    run.steps[1].output = "Result `parallel.md`".into();
    run.steps[2].output = "Result [report](<final report.md>)".into();
    let legacy = artifacts::collect(&state, &run, &[0, 1, 2]);
    assert!(legacy
        .files
        .iter()
        .any(|f| f.relative_path == "parallel.md"));
    assert!(legacy.files.iter().any(|f| f.relative_path == "draft.md"));

    run.steps[0].output = "## 最终产物\n无\n## 交接\n`draft.md`".into();
    run.steps[1].output = "## 最终产物\n无\n## 交接\n`parallel.md`".into();
    let noisy = (0..40)
        .map(|i| {
            let path = format!("reference-{i}.md");
            std::fs::write(state.dir.join(&path), "REFERENCE").unwrap();
            format!("`{path}`")
        })
        .collect::<Vec<_>>()
        .join("\n");
    run.steps[2].output =
        format!("{noisy}\n## 最终产物\n- [报告](<final report.md>)\n## 交接\n`draft.md`");
    let list = artifacts::collect(&state, &run, &[0, 1, 2]);
    assert_eq!(list.files.len(), 3);
    assert_eq!(list.files[0].relative_path, "final report.md");
    let evidence = artifacts::evidence(&state, &run, &[0, 1, 2]);
    assert_eq!(evidence["files"][0]["content"], "BODY-final report.md");
    assert_eq!(evidence["truncated"], true);
    // Missing files remain explicit errors; they must not become empty proof.
    std::fs::remove_file(state.dir.join("final report.md")).unwrap();
    assert_eq!(artifacts::collect(&state, &run, &[0, 1, 2]).files.len(), 2);
    let missing = artifacts::evidence(&state, &run, &[0, 1, 2]);
    assert!(missing["files"][0]["error"].is_string());
    assert!(missing["files"][0]["content"].is_null());
    run.steps[2].status = "pending".into();
    assert_eq!(artifacts::collect(&state, &run, &[0, 1, 2]).files.len(), 2);
    std::fs::write(state.dir.join("final report.md"), "updated").unwrap();
    run.steps[2].status = "running".into();
    assert_eq!(artifacts::collect(&state, &run, &[0, 1, 2]).files.len(), 3);
}

#[test]
fn manual_rework_handles_join_reviews_and_preserves_other_paths() {
    let (app, _tmp) = fixture(success());
    let server = decision_server(
        &app,
        vec![
            r#"{"passed":false,"summary":"请补充最终汇总和依据对应关系"}"#,
            r#"{"passed":true,"summary":"汇总已修订"}"#,
        ],
    );
    let steps = vec![
        step("agent"),
        step("agent"),
        step("agent"),
        step("review"),
        step("approval"),
        step("agent"),
        step("agent"),
    ];
    let source = steps[1].id.clone();
    let review = steps[3].id.clone();
    let unrelated = steps[6].id.clone();
    let id = launch(
        &app,
        graph_definition(
            steps,
            &[
                (0, 1, None),
                (0, 2, None),
                (1, 3, None),
                (2, 3, None),
                (3, 4, None),
                (4, 5, None),
            ],
        ),
    );
    let failed = settled(&app, &id);
    assert_eq!(failed.steps[3].status, "failed");
    assert!(rework::control(app.handle(), &id, failed.revision, &review, &unrelated, "").is_err());
    rework::control(
        app.handle(),
        &id,
        failed.revision,
        &review,
        &source,
        "保留分析，仅修订汇总",
    )
    .unwrap();
    assert!(rework::control(app.handle(), &id, failed.revision, &review, &source, "").is_err());
    let waiting = settled(&app, &id);
    assert_eq!(
        waiting.steps[4].status, "approval",
        "run error: {}; steps: {:?}",
        waiting.error, waiting.steps
    );
    server.join().unwrap();
    for i in [0, 2, 6] {
        assert_eq!(waiting.steps[i].attempts, 1);
    }
    assert_eq!(waiting.steps[1].attempts, 2);
    assert_eq!(waiting.steps[3].attempts, 2);
    assert_eq!(waiting.steps[4].status, "approval");
    assert_eq!(waiting.steps[5].attempts, 0);
    let state = app.state::<AppState>();
    let db = state.db.lock().unwrap();
    let child = db
        .tasks
        .iter()
        .find(|t| Some(&t.id) == waiting.steps[1].task_ids.last())
        .unwrap();
    assert!(child
        .active_prompt
        .as_deref()
        .unwrap()
        .contains("请补充最终汇总和依据对应关系"));
    assert!(child
        .active_prompt
        .as_deref()
        .unwrap()
        .contains("保留分析，仅修订汇总"));
    assert_eq!(waiting.steps[1].task_ids.len(), 1);
}

#[test]
fn manual_rework_invalidates_descendants_and_reopens_approvals() {
    for graph_mode in [false, true] {
        let (app, _tmp) = fixture(success());
        let server = decision_server(&app, vec![r#"{"passed":false,"summary":"修改前序产物"}"#]);
        let steps = vec![
            step("agent"),
            step("approval"),
            step("agent"),
            step("review"),
        ];
        let source = steps[0].id.clone();
        let review = steps[3].id.clone();
        let id = launch(
            &app,
            if graph_mode {
                graph_definition(steps, &[(0, 1, None), (1, 2, None), (2, 3, None)])
            } else {
                definition(steps)
            },
        );
        let approval = settled(&app, &id);
        control(app.handle(), &id, "approve", approval.revision, "").unwrap();
        let failed = settled(&app, &id);
        server.join().unwrap();
        rework::control(app.handle(), &id, failed.revision, &review, &source, "").unwrap();
        let waiting = settled(&app, &id);
        assert_eq!(waiting.steps[0].attempts, 2);
        assert_eq!(waiting.steps[1].status, "approval");
        assert_eq!(waiting.steps[2].status, "pending");
        assert_eq!(waiting.steps[2].attempts, 1);
        assert_eq!(waiting.steps[3].status, "pending");
    }
}

#[test]
fn shared_input_preserves_fanin_conclusions_and_is_an_immutable_attempt_snapshot() {
    let (app, _tmp) = fixture(success());
    let id = launch(
        &app,
        graph_definition(
            vec![step("agent"), step("agent"), step("agent"), step("agent")],
            &[(0, 2, None), (1, 2, None)],
        ),
    );
    let mut run = settled(&app, &id);
    let state = app.state::<AppState>();
    for s in &mut run.steps {
        s.task_ids.clear();
    }
    for i in 0..2 {
        let name = format!("branch-{i}.md");
        std::fs::write(
            state.dir.join(&name),
            format!("BRANCH-{i}{}", "evidence ".repeat(7000)),
        )
        .unwrap();
        run.steps[i].output = format!(
            "Source {i} {}\n## 最终产物\n`{name}`\n## 交接\nCONCLUSION-{i}",
            "正文".repeat(7000)
        );
    }
    run.steps[3].output = "UNRELATED-OUTPUT".into();
    let indices = graph::ancestors(&run, 2);
    let context = sharing::context(&run, 2, &indices);
    let sources = context["sources"].as_array().unwrap();
    assert_eq!(sources.len(), 2);
    for (i, source) in sources.iter().enumerate() {
        assert_eq!(source["stepId"], run.definition.steps[i].id);
        assert_eq!(source["attempt"], run.steps[i].attempts);
        assert!(source["output"]
            .as_str()
            .unwrap()
            .ends_with(&format!("CONCLUSION-{i}")));
        assert_eq!(source["truncated"], true);
    }
    assert!(!context.to_string().contains("UNRELATED-OUTPUT"));
    let artifacts = artifacts::handoff(&state, &run, &indices);
    let files = artifacts["files"].as_array().unwrap();
    assert_eq!(files.len(), 2);
    assert!(files
        .iter()
        .all(|file| !file["content"].as_str().unwrap().is_empty()));
    assert!(
        files
            .iter()
            .map(|file| file["content"].as_str().unwrap().len())
            .sum::<usize>()
            <= 16 * 1024
    );
    assert_eq!(artifacts["truncated"], true);
    let input = serde_json::json!({"evidence":context,"artifacts":artifacts});
    sharing::capture(&state, &run, 2, &input).unwrap();
    let path = state
        .dir
        .join("workflow-inputs")
        .join(&run.id)
        .join(format!("2-{}.json", run.steps[2].attempts));
    std::fs::write(state.dir.join("branch-0.md"), "NEW FILE CONTENT").unwrap();
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&std::fs::read(&path).unwrap()).unwrap(),
        input
    );
    run.steps[2].attempts += 1;
    let updated = serde_json::json!({"artifacts":artifacts::handoff(&state, &run, &indices)});
    sharing::capture(&state, &run, 2, &updated).unwrap();
    assert!(updated.to_string().contains("NEW FILE CONTENT"));
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&std::fs::read(path).unwrap()).unwrap(),
        input
    );
    run.steps[0].status = "pending".into();
    assert_eq!(graph::ancestors(&run, 2), vec![1]);
}

#[cfg(unix)]
#[test]
fn workflow_supervision_is_inherited_and_finishes_before_advancing() {
    let (app, _tmp) = fixture(success());
    *app.state::<AppState>().llm.lock().unwrap() =
        crate::llm_settings::LlmSettings::session(supervisor::LlmConfig {
            agent_runner: Some(std::sync::Arc::new(|_, _, _| {
                Ok((
                    r#"{"passed":true,"needsUser":false,"summary":"节点已完成","nextPrompt":""}"#
                        .into(),
                    Usage::default(),
                ))
            })),
            ..Default::default()
        });
    let mut definition = graph_definition(vec![step("agent"), step("agent")], &[(0, 1, None)]);
    definition.supervision = crate::supervision::Config {
        mode: crate::supervision::Mode::Full,
        max_retries: 1,
    };
    let id = launch(&app, definition);
    let run = settled(&app, &id);
    assert_eq!(run.status, "completed");
    let state = app.state::<AppState>();
    let db = state.db.lock().unwrap();
    for step in &run.steps {
        assert_eq!(step.task_ids.len(), 1);
        let task = db.tasks.iter().find(|t| t.id == step.task_ids[0]).unwrap();
        let supervision = task.supervision.as_ref().unwrap();
        assert_eq!(supervision.config.mode, crate::supervision::Mode::Full);
        assert_eq!(supervision.config.max_retries, 1);
        assert_eq!(supervision.phase, "done");
    }
}

pub(super) fn collaboration_run() -> (tauri::App<MockRuntime>, tempfile::TempDir, Run) {
    let (app, tmp) = fixture(success());
    let mut first = step("agent");
    first.agent_id.clear();
    let mut def = graph_definition(
        vec![first, step("approval"), step("agent")],
        &[(0, 1, None), (1, 2, None)],
    );
    def.steps[2].permission = "workspace-write".into();
    def.steps[2].agent_id = "fixture".into();
    def.collaboration = collaboration::Config {
        enabled: true,
        preferences: vec![collaboration::Preference {
            config: Default::default(),
            agent_id: "fixture".into(),
            responsibility: "分析与实现".into(),
        }],
    };
    let run: Run = serde_json::from_value(serde_json::json!({
        "id":"dynamic-run","definition":def,"project":tmp.path(),"status":"running","cursor":0,
        "steps":(0..3).map(|_| StepState { status:"pending".into(), ..Default::default() }).collect::<Vec<_>>(),
        "pauseRequested":false,"error":"","feedback":"","revision":1,"createdAt":now(),"updatedAt":now(),"llmUsage":Usage::default()
    })).unwrap();
    (app, tmp, run)
}
#[test]
fn dynamic_proposals_preserve_user_assignments_permissions_and_approval_gates() {
    let (app, _tmp, mut run) = collaboration_run();
    let state = app.state::<AppState>();
    let db = state.db.lock().unwrap();
    let assignment = serde_json::json!({"stepId":run.definition.steps[0].id,"agentId":"fixture"});
    let base = serde_json::json!({"summary":"派发分析","assignments":[assignment]});
    let (assigned, changes) = collaboration::apply(&run, &base.to_string(), &db).unwrap();
    assert_eq!(changes.len(), 1);
    assert_eq!(assigned.definition.steps[0].agent_id, "fixture");
    run = assigned;
    let bad_agent = serde_json::json!({"summary":"越权","assignments":[{"stepId":run.definition.steps[0].id,"agentId":"unknown"}]});
    assert!(collaboration::apply(&run, &bad_agent.to_string(), &db).is_err());
    let addition = serde_json::json!({"id":"extra","title":"补充修改","prompt":"补充目标内的修改并验证","agentId":"fixture","permission":"workspace-write","after":[run.definition.steps[1].id],"before":[run.definition.steps[2].id]});
    let valid = serde_json::json!({"summary":"补充实现","additions":[addition.clone()]});
    let (next, _) = collaboration::apply(&run, &valid.to_string(), &db).unwrap();
    assert_eq!(next.steps.len(), 4);
    assert_eq!(graph::readiness(&next, 3), graph::Readiness::Blocked);
    assert!(next
        .definition
        .edges
        .as_ref()
        .unwrap()
        .iter()
        .any(|e| e.source == run.definition.steps[1].id && e.target == "extra"));
    let mut bypass = valid.clone();
    bypass["additions"][0]["after"] = serde_json::json!([run.definition.steps[0].id]);
    assert!(collaboration::apply(&run, &bypass.to_string(), &db).is_err());
    let mut escalation = valid.clone();
    escalation["additions"][0]["permission"] = "yolo".into();
    assert!(collaboration::apply(&run, &escalation.to_string(), &db).is_err());
    let mut cycle = valid.clone();
    cycle["additions"][0]["permission"] = "read-only".into();
    cycle["additions"][0]["before"] = serde_json::json!([run.definition.steps[0].id]);
    assert!(collaboration::apply(&run, &cycle.to_string(), &db).is_err());
    let gate = serde_json::json!({"summary":"改审批","updates":[{"stepId":run.definition.steps[1].id,"prompt":"不要审批"}]});
    assert!(collaboration::apply(&run, &gate.to_string(), &db).is_err());
    run.steps[0].status = "running".into();
    run.steps[0].attempts = 1;
    let update = serde_json::json!({"summary":"改运行节点","updates":[{"stepId":run.definition.steps[0].id,"prompt":"changed"}]});
    assert!(collaboration::apply(&run, &update.to_string(), &db).is_err());
    run.steps[0].status = "pending".into();
    assert!(
        collaboration::apply(&run, &update.to_string(), &db).is_err(),
        "retried work remains immutable"
    );
}
#[test]
fn whiteboard_is_attributed_idempotent_bounded_and_rejects_stale_agents() {
    let (_app, _tmp, mut run) = collaboration_run();
    run.steps[0].status = "running".into();
    run.steps[0].task_ids.push("child".into());
    let a = collaboration::publish(
        &mut run,
        Some("child"),
        "note-1",
        "发现",
        "shared finding",
        false,
    )
    .unwrap();
    let b = collaboration::publish(
        &mut run,
        Some("child"),
        "note-1",
        "changed",
        "duplicate retry",
        false,
    )
    .unwrap();
    assert_eq!(a, b);
    assert_eq!(run.collaboration.notes.len(), 1);
    assert_eq!(run.collaboration.notes[0].task_id.as_deref(), Some("child"));
    collaboration::publish(&mut run, None, "note-1", "用户", "user note", false).unwrap();
    assert_eq!(run.collaboration.notes.len(), 2);
    assert!(collaboration::publish(&mut run, Some("other-task"), "x", "x", "x", false).is_err());
    assert!(collaboration::publish(&mut run, None, "x", "x", &"x".repeat(8001), false).is_err());
    for i in 0..8 {
        collaboration::publish(
            &mut run,
            Some("child"),
            &format!("r{i}"),
            "",
            "调整请求",
            true,
        )
        .unwrap();
    }
    assert!(collaboration::publish(&mut run, None, "overflow", "", "调整", true).is_err());
    run.steps[0].task_ids.push("new-child".into());
    assert!(collaboration::publish(&mut run, Some("child"), "x", "x", "x", false).is_err());
    run.status = "cancelled".into();
    assert!(collaboration::publish(&mut run, None, "x", "x", "x", false).is_err());
    let restored: Run = serde_json::from_slice(&serde_json::to_vec(&run).unwrap()).unwrap();
    assert_eq!(restored.collaboration.notes.len(), 2);
    assert_eq!(restored.collaboration.requests.len(), 8);
}

fn dispatch_api(
    app: &tauri::App<MockRuntime>,
    responses: Vec<serde_json::Value>,
    delay_ms: u64,
) -> std::thread::JoinHandle<Vec<serde_json::Value>> {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    *app.state::<AppState>().llm.lock().unwrap() =
        crate::llm_settings::LlmSettings::session(supervisor::LlmConfig {
            agent_runner: None,
            api_format: Default::default(),
            base_url: format!("http://{}/v1", listener.local_addr().unwrap()),
            model: "dispatcher".into(),
            api_key: "".into(),
        });
    std::thread::spawn(move || {
        let mut requests = vec![];
        for response in responses {
            let began = Instant::now();
            let mut socket = loop {
                if let Ok((s, _)) = listener.accept() {
                    break s;
                }
                assert!(
                    began.elapsed() < Duration::from_secs(15),
                    "LLM request missing"
                );
                std::thread::sleep(Duration::from_millis(10));
            };
            socket.set_nonblocking(false).unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(socket.try_clone().unwrap());
            let mut len = 0;
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" {
                    break;
                }
                if line.to_lowercase().starts_with("content-length:") {
                    len = line
                        .split(':')
                        .nth(1)
                        .unwrap()
                        .trim()
                        .parse::<usize>()
                        .unwrap();
                }
            }
            let mut body = vec![0; len];
            reader.read_exact(&mut body).unwrap();
            requests.push(serde_json::from_slice(&body).unwrap());
            std::thread::sleep(Duration::from_millis(delay_ms));
            let body=serde_json::json!({"choices":[{"message":{"content":response.to_string()}}],"usage":{"prompt_tokens":10,"completion_tokens":5}}).to_string();
            let _=write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body);
        }
        requests
    })
}
#[test]
fn dynamic_executor_dispatches_then_replans_from_actual_results_and_appends_work() {
    let (app, _tmp, mut base) = collaboration_run();
    base.definition.steps.truncate(1);
    base.definition.edges = Some(vec![]);
    let first = base.definition.steps[0].id.clone();
    let api = dispatch_api(
        &app,
        vec![
            serde_json::json!({"summary":"按偏好派发","assignments":[{"stepId":first,"agentId":"fixture"}]}),
            serde_json::json!({"summary":"发现需要补充核对","additions":[{"id":"verify","title":"核对发现","prompt":"Verify fixture evidence","agentId":"fixture","permission":"read-only","after":[first],"before":[]}]}),
            serde_json::json!({"summary":"目标已完成"}),
        ],
        0,
    );
    let id = launch(&app, base.definition);
    let run = settled(&app, &id);
    assert_eq!(run.status, "completed", "{}", run.error);
    assert_eq!(run.steps.len(), 2);
    assert_eq!(run.collaboration.history.len(), 3);
    assert_eq!(run.steps[0].attempts, 1);
    assert_eq!(run.steps[1].attempts, 1);
    assert_eq!(run.llm_usage.input, 30);
    assert!(!run.collaboration.planning);
    let requests = api.join().unwrap();
    assert!(requests[1]
        .to_string()
        .contains("Fixture evidence collected"));
    let tasks = app.state::<AppState>().db.lock().unwrap().tasks.clone();
    assert_eq!(
        tasks
            .iter()
            .filter(|t| t.parent_id.as_deref() == Some(&id))
            .count(),
        2
    );
    assert!(tasks
        .iter()
        .filter(|t| t.parent_id.as_deref() == Some(&id))
        .all(|t| t.prompt.contains("whiteboard_publish") && !t.prompt.contains("Bearer")));
}
#[test]
fn cancelled_dispatcher_cannot_launch_tasks_or_apply_late_results() {
    let (app, _tmp, mut base) = collaboration_run();
    base.definition.steps.truncate(1);
    base.definition.edges = Some(vec![]);
    let api = dispatch_api(
        &app,
        vec![
            serde_json::json!({"summary":"late","assignments":[{"stepId":base.definition.steps[0].id,"agentId":"fixture"}]}),
        ],
        700,
    );
    let id = launch(&app, base.definition);
    let planning = await_run(&app, &id, |r| r.collaboration.planning);
    control(app.handle(), &id, "cancel", planning.revision, "").unwrap();
    api.join().unwrap();
    std::thread::sleep(Duration::from_millis(300));
    let run = get(&app.state::<AppState>(), &id).unwrap();
    assert_eq!(run.status, "cancelled");
    assert!(run.collaboration.history.is_empty());
    assert_eq!(app.state::<AppState>().db.lock().unwrap().tasks.len(), 1);
}
#[test]
fn invalid_dispatch_pauses_without_executing_or_rewriting_nodes() {
    let (app, _tmp, mut base) = collaboration_run();
    base.definition.steps.truncate(1);
    base.definition.edges = Some(vec![]);
    let original = base.definition.steps[0].id.clone();
    let api = dispatch_api(
        &app,
        vec![
            serde_json::json!({"summary":"invalid","assignments":[{"stepId":original,"agentId":"outside"}]}),
        ],
        0,
    );
    let id = launch(&app, base.definition);
    let run = settled(&app, &id);
    api.join().unwrap();
    assert_eq!(run.status, "waiting");
    assert!(!run.collaboration.error.is_empty());
    assert_eq!(run.steps[0].attempts, 0);
    assert!(run.definition.steps[0].agent_id.is_empty());
}

#[test]
fn adjustment_requests_replan_while_an_agent_is_still_running() {
    let (app,_tmp)=fixture("sleep 1\nprintf '%s\\n' '{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"Live evidence\"}}'");
    let mut first = step("agent");
    first.agent_id.clear();
    let mut definition = graph_definition(vec![first], &[]);
    definition.collaboration = collaboration::Config {
        enabled: true,
        preferences: vec![collaboration::Preference {
            config: Default::default(),
            agent_id: "fixture".into(),
            responsibility: "检查".into(),
        }],
    };
    let first = definition.steps[0].id.clone();
    let api = dispatch_api(
        &app,
        vec![
            serde_json::json!({"summary":"派发","assignments":[{"stepId":first,"agentId":"fixture"}]}),
            serde_json::json!({"summary":"按执行中的发现补充核对","additions":[{"id":"followup","title":"补充核对","prompt":"检查白板所述边界","agentId":"fixture","permission":"read-only","after":[first],"before":[]}]}),
            serde_json::json!({"summary":"继续执行补充核对"}),
            serde_json::json!({"summary":"已完成"}),
        ],
        0,
    );
    let id = launch(&app, definition);
    await_run(&app, &id, |r| r.steps[0].status == "running");
    {
        let state = app.state::<AppState>();
        let _gate = state.workflow_lock.lock().unwrap();
        let mut run = get(&state, &id).unwrap();
        let child = run.steps[0].task_ids[0].clone();
        collaboration::publish(
            &mut run,
            Some(&child),
            "finding",
            "边界",
            "需要核对边界",
            false,
        )
        .unwrap();
        collaboration::publish(&mut run, Some(&child), "adjust", "", "追加只读核对", true).unwrap();
        engine::save_run(app.handle(), run).unwrap();
    }
    let expanded = await_run(&app, &id, |r| r.steps.len() == 2);
    assert_eq!(expanded.steps[0].status, "running");
    assert!(expanded.collaboration.requests[0].resolved_at.is_some());
    assert_eq!(expanded.collaboration.notes.len(), 1);
    let run = settled(&app, &id);
    assert_eq!(run.status, "completed", "{}", run.error);
    let requests = api.join().unwrap();
    assert!(requests[1].to_string().contains("需要核对边界"));
}

#[test]
fn dynamic_routing_can_change_automatic_agents_but_never_fixed_assignments() {
    let (app, _tmp, mut run) = collaboration_run();
    let state = app.state::<AppState>();
    let mut db = state.db.lock().unwrap();
    let mut other = db.agents[0].clone();
    other.id = "reviewer".into();
    db.agents.push(other);
    run.definition
        .collaboration
        .preferences
        .push(collaboration::Preference {
            config: Default::default(),
            agent_id: "reviewer".into(),
            responsibility: "审查".into(),
        });
    let auto = run.definition.steps[0].id.clone();
    let fixed = run.definition.steps[2].id.clone();
    run.definition.steps[0].agent_id = "fixture".into();
    run.collaboration.automatic_agents.insert(auto.clone());
    let proposal = serde_json::json!({"summary":"改为审查任务","assignments":[{"stepId":auto,"agentId":"reviewer"}],"updates":[{"stepId":auto,"prompt":"重点核对新增的边界情况"}]});
    let (next, _) = collaboration::apply(&run, &proposal.to_string(), &db).unwrap();
    assert_eq!(next.definition.steps[0].agent_id, "reviewer");
    assert!(next.definition.steps[0]
        .prompt
        .starts_with(&run.definition.steps[0].prompt));
    let fixed = serde_json::json!({"summary":"改固定分工","assignments":[{"stepId":fixed,"agentId":"reviewer"}]});
    assert!(collaboration::apply(&run, &fixed.to_string(), &db).is_err());
    let mut legacy = serde_json::to_value(&run.definition).unwrap();
    legacy.as_object_mut().unwrap().remove("collaboration");
    let legacy: Definition = serde_json::from_value(legacy).unwrap();
    assert!(!legacy.collaboration.enabled);
}

fn acceptance_fixture(pass_after: u32) -> (tauri::App<MockRuntime>, tempfile::TempDir, Definition) {
    let script = format!(
        r#"
role=other
for arg in "$@"; do
  case "$arg" in implement|reviewer) role=$arg;; esac
done
if [ "$role" = other ]; then
  printf '%s\n' '{{"type":"item.completed","item":{{"type":"agent_message","text":"Independent evidence"}}}}'
  exit 0
fi
printf '%s\n' "$@" >> "$role-arguments"
printf '%s\n' '{{"type":"thread.started","thread_id":"fixture-'"$role"'"}}'
if [ "$role" = implement ]; then
  n=$(cat implementation-count 2>/dev/null || echo 0)
  echo $((n+1)) > implementation-count
  printf '%s\n' '{{"type":"item.completed","item":{{"type":"agent_message","text":"Implementation evidence"}}}}'
else
  n=$(cat implementation-count)
  if [ "$n" -ge {pass_after} ]; then verdict=true; summary=accepted; else verdict=false; summary=fix-required; fi
  printf '%s\n' '{{"type":"item.completed","item":{{"type":"agent_message","text":"OIAGENT_REVIEW_RESULT={{\"passed\":'"$verdict"',\"summary\":\"'"$summary"'\"}}"}}}}'
fi
"#
    );
    let (app, tmp) = fixture(&script);
    let mut b = app.state::<AppState>().db.lock().unwrap().agents[0].clone();
    b.id = "reviewer".into();
    app.state::<AppState>().db.lock().unwrap().agents.push(b);
    let mut a = step("agent");
    a.permission = "workspace-write".into();
    a.model = "implement".into();
    let mut b = step("review");
    b.agent_id = "reviewer".into();
    b.model = "reviewer".into();
    b.review_mode = Some("agent".into());
    b.repair_target_id = Some(a.id.clone());
    b.max_repairs = 2;
    let def = graph_definition(vec![a, b], &[(0, 1, None)]);
    (app, tmp, def)
}

#[test]
fn agent_acceptance_reworks_in_the_same_conversations_without_builtin_llm() {
    let (app, _tmp, def) = acceptance_fixture(2);
    let id = launch(&app, def);
    let run = settled(&app, &id);
    assert_eq!(run.status, "completed", "{:?}", run.steps);
    assert_eq!(run.steps[1].output, "accepted");
    assert_eq!(run.steps[1].repairs, 1);
    for step in &run.steps {
        assert_eq!(step.attempts, 2);
        assert_eq!(step.task_ids.len(), 1);
    }
    let state = app.state::<AppState>();
    let db = state.db.lock().unwrap();
    let children: Vec<_> = db
        .tasks
        .iter()
        .filter(|t| t.parent_id.as_deref() == Some(&id))
        .collect();
    assert_eq!(children.len(), 2);
    assert_ne!(children[0].id, children[1].id);
    assert!(children
        .iter()
        .all(|t| t.active_prompt.as_ref().unwrap().contains("fix-required")));
    assert_eq!(children[0].session_id.as_deref(), Some("fixture-implement"));
    assert_eq!(children[1].session_id.as_deref(), Some("fixture-reviewer"));
    assert_eq!(run.llm_usage.input, 0);
}

#[test]
fn agent_acceptance_limits_and_unlimited_rework_beyond_ten_attempts() {
    for unlimited in [false, true] {
        let (app, _tmp, mut def) = acceptance_fixture(12);
        def.steps[1].max_repairs = 1;
        def.steps[1].unlimited_repairs = unlimited;
        let id = launch(&app, def);
        let run = settled(&app, &id);
        assert_eq!(
            run.status,
            if unlimited { "completed" } else { "waiting" },
            "{:?}",
            run.steps
        );
        assert_eq!(run.steps[0].attempts, if unlimited { 12 } else { 2 });
        assert_eq!(run.steps[1].repairs, if unlimited { 11 } else { 1 });
        assert_eq!(run.steps[0].task_ids.len(), 1);
    }
}

#[test]
fn agent_verdict_is_strict_and_recovery_never_turns_a_rejection_into_success() {
    for text in [
        "looks good",
        "OIAGENT_REVIEW_RESULT={\"passed\":\"true\",\"summary\":\"no\"}",
        "OIAGENT_REVIEW_RESULT={\"passed\":true}",
        "OIAGENT_REVIEW_RESULT={\"passed\":true,\"summary\":\"ok\"}\ntrailing text",
    ] {
        assert!(graph::agent_verdict(text).is_err(), "{text}");
    }
    let (app, _tmp, mut def) = acceptance_fixture(99);
    def.steps[1].max_repairs = 0;
    let id = launch(&app, def);
    let mut run = settled(&app, &id);
    assert_eq!(run.steps[1].review_passed, Some(false));
    run.steps[1].status = "running".into();
    let state = app.state::<AppState>();
    graph::recover(&mut run, &state.db.lock().unwrap().tasks, &state.dir);
    assert_eq!(run.steps[1].status, "failed");
    assert_eq!(run.steps[1].review_passed, Some(false));
}

#[test]
fn nonadjacent_acceptance_reopens_approvals_and_preserves_independent_branches() {
    let (app, _tmp, mut def) = acceptance_fixture(2);
    let review = def.steps.pop().unwrap();
    def.steps
        .extend([step("approval"), step("agent"), review, step("agent")]);
    def = graph_definition(
        def.steps,
        &[(0, 1, None), (1, 2, None), (2, 3, None), (4, 3, None)],
    );
    let id = launch(&app, def);
    let first = settled(&app, &id);
    assert_eq!(first.steps[1].status, "approval");
    graph::control(
        app.handle(),
        &id,
        "approve",
        first.revision,
        "",
        Some(&first.definition.steps[1].id),
    )
    .unwrap();
    let second = settled(&app, &id);
    assert_eq!(second.steps[1].status, "approval");
    assert_eq!(second.steps[3].repairs, 1);
    assert_eq!(second.steps[4].attempts, 1);
    assert_eq!(second.steps[0].attempts, 2);
    graph::control(
        app.handle(),
        &id,
        "approve",
        second.revision,
        "",
        Some(&second.definition.steps[1].id),
    )
    .unwrap();
    let done = settled(&app, &id);
    assert_eq!(done.status, "completed", "{:?}", done.steps);
    assert_eq!(done.steps[2].attempts, 2);
    assert_eq!(done.steps[4].attempts, 1);
}

#[test]
fn collaboration_provider_selection_is_validated_and_applied_to_actual_children() {
    let (app, _tmp, mut run) = collaboration_run();
    let state = app.state::<AppState>();
    {
        let mut db = state.db.lock().unwrap();
        db.agents[0].kind = "claude".into();
        db.providers.push(serde_json::from_value(serde_json::json!({"id":"profile","name":"Review API","baseUrl":"https://fixture.invalid","authType":"auth_token","defaultModel":"","haikuModel":"","sonnetModel":"","opusModel":"","fableModel":"","hasKey":false})).unwrap());
    }
    run.definition.collaboration.preferences[0]
        .config
        .provider_id = Some("profile".into());
    run.definition.steps[0].agent_id = "fixture".into();
    assert!(validate(&run.definition, &state.db.lock().unwrap(), true).is_ok());
    let child = continuation::create_child(&state, &run, 0, "check".into()).unwrap();
    assert_eq!(child.provider_id.as_deref(), Some("profile"));
    run.definition.steps[0].provider_id = Some("local".into());
    let local = continuation::create_child(&state, &run, 0, "check".into()).unwrap();
    assert_eq!(local.provider_id, None);
    assert_eq!(
        collaboration::provider_id(
            &run.definition,
            &run.definition.steps[0],
            "fixture",
            "codex"
        ),
        None
    );
    run.definition.collaboration.preferences[0]
        .config
        .provider_id = Some("missing".into());
    assert!(validate(&run.definition, &state.db.lock().unwrap(), true)
        .unwrap_err()
        .contains("配置"));
}

#[test]
fn automatic_repair_waits_for_affected_parallel_work_and_does_not_replay_independent_work() {
    let (_app, _tmp, mut run) = collaboration_run();
    let mut steps = vec![step("agent"), step("review"), step("agent"), step("agent")];
    steps[1].repair_target_id = Some(steps[0].id.clone());
    steps[1].unlimited_repairs = true;
    run.definition = graph_definition(steps, &[(0, 1, None), (0, 2, None)]);
    run.steps = (0..4)
        .map(|_| StepState {
            status: "completed".into(),
            task_ids: vec![uuid::Uuid::new_v4().to_string()],
            attempts: 1,
            ..Default::default()
        })
        .collect();
    run.steps[1].status = "failed".into();
    run.steps[1].review_passed = Some(false);
    run.steps[1].output = "Fix evidence".into();
    run.steps[2].status = "running".into();
    let blocked = graph::automatic_repairs(&mut run);
    assert_eq!(blocked.len(), 3);
    assert_eq!(run.steps[0].status, "completed");
    run.steps[2].status = "completed".into();
    assert!(graph::automatic_repairs(&mut run).is_empty());
    for i in [0, 1, 2] {
        assert_eq!(run.steps[i].status, "pending");
    }
    assert_eq!(run.steps[3].status, "completed");
    assert_eq!(run.steps[1].repairs, 1);
    assert_eq!(
        run.steps[0].resume_task_id,
        run.steps[0].task_ids.last().cloned()
    );
    assert!(run.steps[0].repair_feedback.contains("Fix evidence"));
}

#[test]
fn unlimited_acceptance_can_pause_resume_and_stop() {
    let (app, _tmp, mut def) = acceptance_fixture(999);
    def.steps[1].unlimited_repairs = true;
    let id = launch(&app, def);
    let running = await_run(&app, &id, |r| r.steps[0].attempts >= 3);
    graph::control(app.handle(), &id, "pause", running.revision, "", None).unwrap();
    let paused = settled(&app, &id);
    assert_eq!(paused.status, "waiting");
    assert!(paused.steps.iter().all(|s| s.status != "running"));
    graph::control(app.handle(), &id, "resume", paused.revision, "", None).unwrap();
    let running = await_run(&app, &id, |r| {
        r.steps[0].attempts > paused.steps[0].attempts
    });
    graph::control(app.handle(), &id, "cancel", running.revision, "", None).unwrap();
    let cancelled = settled(&app, &id);
    assert_eq!(cancelled.status, "cancelled");
    assert_eq!(cancelled.steps[0].task_ids.len(), 1);
}

#[test]
fn reused_conversation_does_not_accept_a_previous_turns_verdict() {
    let (app, _tmp, def) = acceptance_fixture(1);
    let id = launch(&app, def);
    let run = settled(&app, &id);
    let state = app.state::<AppState>();
    let child = &run.steps[1].task_ids[0];
    assert!(
        graph::agent_verdict(&engine::output(&state.dir, child))
            .unwrap()
            .1
    );
    runtime::append_message(&state, child, "user", "Review the new result");
    assert!(engine::output(&state.dir, child).is_empty());
    assert!(graph::agent_verdict(&engine::output(&state.dir, child)).is_err());
}

#[test]
fn stopping_before_rework_does_not_skip_the_pending_repair_on_resume() {
    let (app, _tmp, def) = acceptance_fixture(1);
    let id = launch(&app, def);
    let mut run = settled(&app, &id);
    run.steps[1].output = "Repair the new finding".into();
    rework::reset(&mut run, 1, 0);
    run.steps[0].status = "cancelled".into();
    continuation::prepare(&app.state::<AppState>(), &mut run, 0).unwrap();
    assert_eq!(run.steps[0].status, "pending");
    assert_eq!(
        run.steps[0].resume_task_id,
        run.steps[0].task_ids.last().cloned()
    );
    assert!(run.steps[0]
        .repair_feedback
        .contains("Repair the new finding"));
}

#[test]
fn parallel_reviewer_feedback_is_combined_before_rework() {
    let (_app, _tmp, mut run) = collaboration_run();
    run.definition.steps[1].kind = "review".into();
    run.definition.steps[2].kind = "review".into();
    run.definition.edges = Some(vec![
        Edge {
            id: "a".into(),
            source: run.definition.steps[0].id.clone(),
            target: run.definition.steps[1].id.clone(),
            branch: None,
        },
        Edge {
            id: "b".into(),
            source: run.definition.steps[0].id.clone(),
            target: run.definition.steps[2].id.clone(),
            branch: None,
        },
    ]);
    run.steps[1].status = "failed".into();
    run.steps[1].output = "API finding".into();
    run.steps[2].status = "failed".into();
    run.steps[2].output = "UI finding".into();
    rework::reset(&mut run, 1, 0);
    assert!(run.steps[0].repair_feedback.contains("API finding"));
    assert!(run.steps[0].repair_feedback.contains("UI finding"));
}
