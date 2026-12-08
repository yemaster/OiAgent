//! A bounded DAG scheduler. The coordinator owns all checkpoints; CLI processes run concurrently.
use super::*;
use std::{
    collections::{HashMap, HashSet},
    time::{Duration, Instant},
};

pub(super) fn agent_id<'a>(definition: &'a Definition, step: &'a Step) -> &'a str {
    if step.agent_id.is_empty() {
        &definition.default_agent_id
    } else {
        &step.agent_id
    }
}
fn incoming(def: &Definition, i: usize) -> Vec<&Edge> {
    def.edges
        .as_deref()
        .unwrap_or_default()
        .iter()
        .filter(|e| e.target == def.steps[i].id)
        .collect()
}
fn index(def: &Definition, id: &str) -> usize {
    def.steps
        .iter()
        .position(|s| s.id == id)
        .expect("validated graph endpoint")
}
pub(super) fn repair_source(def: &Definition, i: usize) -> Option<usize> {
    if let Some(target) = &def.steps[i].repair_target_id {
        let source = def
            .steps
            .iter()
            .position(|s| &s.id == target && s.kind == "agent")?;
        let mut reachable = HashSet::from([target.as_str()]);
        loop {
            let before = reachable.len();
            for edge in def.edges.as_deref().unwrap_or_default() {
                if reachable.contains(edge.source.as_str()) {
                    reachable.insert(edge.target.as_str());
                }
            }
            if before == reachable.len() {
                break;
            }
        }
        return (source != i && reachable.contains(def.steps[i].id.as_str())).then_some(source);
    }
    let edges = incoming(def, i);
    if edges.len() != 1 {
        return None;
    }
    let source = index(def, &edges[0].source);
    (def.steps[source].kind == "agent"
        && def
            .edges
            .as_ref()?
            .iter()
            .filter(|e| e.source == def.steps[source].id)
            .count()
            == 1)
        .then_some(source)
}
pub(super) fn validate(def: &Definition) -> Result<(), String> {
    let edges = def.edges.as_deref().unwrap_or_default();
    if !(1..=4).contains(&def.max_parallel) || edges.len() > 576 {
        return Err("并行数需为 1–4，连线最多 576 条".into());
    }
    let ids: HashSet<_> = def.steps.iter().map(|s| s.id.as_str()).collect();
    let mut unique = HashSet::new();
    let mut edge_ids = HashSet::new();
    for e in edges {
        if e.id.is_empty()
            || e.id.len() > 80
            || !edge_ids.insert(&e.id)
            || !ids.contains(e.source.as_str())
            || !ids.contains(e.target.as_str())
            || e.source == e.target
            || !unique.insert((&e.source, &e.target, &e.branch))
        {
            return Err("连线无效或重复".into());
        }
        let source = &def.steps[index(def, &e.source)];
        if source.kind == "condition" {
            if !matches!(e.branch.as_deref(), Some("true" | "false")) {
                return Err("条件分支必须使用“是”或“否”出口".into());
            }
        } else if e.branch.is_some() {
            return Err("只有条件节点能选择分支出口".into());
        }
    }
    let mut remaining = ids.clone();
    while !remaining.is_empty() {
        let ready: Vec<_> = remaining
            .iter()
            .copied()
            .filter(|id| {
                !edges
                    .iter()
                    .any(|e| e.target == *id && remaining.contains(e.source.as_str()))
            })
            .collect();
        if ready.is_empty() {
            return Err("工作流不能包含循环连线".into());
        }
        for id in ready {
            remaining.remove(id);
        }
    }
    for (i, step) in def.steps.iter().enumerate() {
        if step
            .position
            .as_ref()
            .is_some_and(|p| !p.x.is_finite() || !p.y.is_finite())
        {
            return Err("节点位置无效".into());
        }
        if step.kind == "condition"
            && !["true", "false"].iter().all(|branch| {
                edges
                    .iter()
                    .any(|e| e.source == step.id && e.branch.as_deref() == Some(branch))
            })
        {
            return Err(format!("“{}”需要连接“是”和“否”两个分支", step.title));
        }
        if step.kind == "review"
            && (incoming(def, i).is_empty()
                || ((step.auto_repair() || step.repair_target_id.is_some())
                    && repair_source(def, i).is_none()))
        {
            return Err("验收需要前序结果，请选择有效的前序 Agent 作为返工目标".into());
        }
    }
    Ok(())
}
#[derive(Debug, PartialEq)]
pub(super) enum Readiness {
    Blocked,
    Ready,
    Skip,
}
pub(super) fn readiness(run: &Run, i: usize) -> Readiness {
    let parents = incoming(&run.definition, i);
    if parents.is_empty() {
        return Readiness::Ready;
    }
    // Wait for every predecessor, including an as-yet unresolved branch. This prevents early joins.
    if parents.iter().any(|e| {
        !matches!(
            run.steps[index(&run.definition, &e.source)].status.as_str(),
            "completed" | "skipped"
        )
    }) {
        return Readiness::Blocked;
    }
    if parents.iter().any(|e| {
        let state = &run.steps[index(&run.definition, &e.source)];
        state.status == "completed"
            && e.branch
                .as_ref()
                .is_none_or(|b| state.branch == Some(b == "true"))
    }) {
        Readiness::Ready
    } else {
        Readiness::Skip
    }
}
pub(super) fn ancestors(run: &Run, i: usize) -> Vec<usize> {
    let mut ancestors = HashSet::new();
    let mut pending = vec![run.definition.steps[i].id.clone()];
    while let Some(id) = pending.pop() {
        for edge in run
            .definition
            .edges
            .as_deref()
            .unwrap_or_default()
            .iter()
            .filter(|e| e.target == id)
        {
            let source = &run.steps[index(&run.definition, &edge.source)];
            if source.status != "completed"
                || edge
                    .branch
                    .as_ref()
                    .is_some_and(|b| source.branch != Some(b == "true"))
            {
                continue;
            }
            if ancestors.insert(edge.source.clone()) {
                pending.push(edge.source.clone());
            }
        }
    }
    run.definition
        .steps
        .iter()
        .enumerate()
        .filter_map(|(i, step)| ancestors.contains(&step.id).then_some(i))
        .collect()
}
fn context(run: &Run, i: usize) -> serde_json::Value {
    super::sharing::context(run, i, &ancestors(run, i))
}
pub(super) fn focus(run: &mut Run) {
    run.cursor = ["failed", "approval", "running", "pending"]
        .iter()
        .find_map(|status| run.steps.iter().position(|s| &s.status == status))
        .unwrap_or(run.steps.len());
}
fn failure(run: &mut Run, i: usize, error: String) {
    run.steps[i].status = "failed".into();
    run.steps[i].review_passed = None;
    run.steps[i].output = error;
    run.steps[i].finished_at = Some(now());
}
fn finish(run: &mut Run, i: usize, result: String, passed: bool) {
    run.steps[i].output = result;
    run.steps[i].finished_at = Some(now());
    if run.definition.steps[i].kind == "condition" {
        run.steps[i].branch = Some(passed);
        run.steps[i].status = "completed".into();
    } else if passed {
        run.steps[i].status = "completed".into();
    } else {
        run.steps[i].status = "failed".into();
    }
    if run.definition.steps[i].kind == "review" {
        run.steps[i].review_passed = Some(passed);
    }
}

pub(super) fn agent_verdict(output: &str) -> Result<(String, bool), String> {
    let payload = output
        .trim()
        .lines()
        .last()
        .and_then(|line| line.trim().strip_prefix("OIAGENT_REVIEW_RESULT="))
        .ok_or("验收 Agent 未返回有效结论，请重试验收；不会自动判定通过。")?;
    let value = serde_json::from_str(payload).map_err(|_| "验收结论 JSON 无效，请重试验收")?;
    let decision = crate::llm_prompts::review_decision(value)?;
    Ok((
        crate::history::short(&decision.summary, 12000),
        decision.passed,
    ))
}

// Wait for affected in-flight branches before invalidating their checkpoints.
pub(super) fn automatic_repairs(run: &mut Run) -> HashSet<usize> {
    let mut blocked = HashSet::new();
    for i in 0..run.steps.len() {
        let step = &run.definition.steps[i];
        if run.steps[i].status != "failed"
            || run.steps[i].review_passed != Some(false)
            || !(step.unlimited_repairs || run.steps[i].repairs < step.max_repairs)
        {
            continue;
        }
        let Some(source) = repair_source(&run.definition, i) else {
            continue;
        };
        if run.steps[source].task_ids.is_empty() || !ancestors(run, i).contains(&source) {
            continue;
        }
        let affected = rework::affected(run, source);
        if affected.iter().any(|&j| run.steps[j].status == "running") {
            blocked.extend(affected);
        } else {
            rework::reset(run, i, source);
        }
    }
    blocked
}

fn decision<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    snapshot: &Run,
    i: usize,
) -> Result<(String, bool), String> {
    let state = app.state::<AppState>();
    let mut usage = Usage::default();
    let result = (|| -> Result<(String, bool), String> {
        let config = crate::llm_settings::config(&state)?;
        let step = &snapshot.definition.steps[i];
        let system = if step.kind == "condition" {
            crate::llm_prompts::CONDITION
        } else {
            crate::llm_prompts::REVIEW
        };
        let input = serde_json::json!({"goal":snapshot.definition.goal,"criteria":step.prompt,"feedback":snapshot.feedback,"evidence":context(&snapshot,i),"artifacts":artifacts::evidence(&state, snapshot, &ancestors(snapshot, i))});
        super::sharing::capture(&state, snapshot, i, &input)?;
        let (text, tokens) =
            engine::request(app, snapshot, i, &config, system, &input.to_string())?;
        usage = tokens;
        let value = supervisor::parse_json(&text)?;
        if let Some(error) = value.get("error").and_then(|v| v.as_str()) {
            if value.as_object().is_some_and(|v| v.len() == 1) && !error.trim().is_empty() {
                return Err(crate::history::short(error, 12000));
            }
            return Err("LLM 返回了冲突的判断结果，请重试此节点".into());
        }
        let decision = crate::llm_prompts::review_decision(value)?;
        Ok((
            crate::history::short(&decision.summary, 12000),
            decision.passed,
        ))
    })();
    // Accounting also finishes after cancellation, without restoring cancelled node state.
    let _gate = state.workflow_lock.lock().unwrap();
    let mut latest = get(&state, &snapshot.id)?;
    latest.llm_usage.add(&usage);
    engine::save_run(app, latest)?;
    result
}

pub(super) fn run<R: tauri::Runtime>(app: &tauri::AppHandle<R>, id: &str) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut started: HashMap<usize, Instant> = HashMap::new();
    let mut coordinator = super::collaboration::Coordinator::default();
    let (sender, results) = std::sync::mpsc::channel::<(usize, Result<(String, bool), String>)>();
    loop {
        {
            let _gate = state.workflow_lock.lock().unwrap();
            let mut current = get(&state, id)?;
            if current.status != "running" {
                return Ok(());
            }
            let previous_statuses: Vec<_> =
                current.steps.iter().map(|s| s.status.clone()).collect();
            let mut changed = false;
            for (i, result) in results.try_iter() {
                if current.steps[i].status != "running" {
                    continue;
                }
                match result {
                    Ok((text, passed)) => finish(&mut current, i, text, passed),
                    Err(error) => failure(&mut current, i, error),
                }
                changed = true;
            }
            // Collect all finished CLI attempts before deciding which nodes can run next.
            for i in 0..current.steps.len() {
                if current.steps[i].status != "running" || !current.definition.steps[i].uses_agent()
                {
                    continue;
                }
                let child_id = current.steps[i]
                    .task_ids
                    .last()
                    .ok_or("运行节点缺少子任务")?
                    .clone();
                let child = state
                    .db
                    .lock()
                    .unwrap()
                    .tasks
                    .iter()
                    .find(|t| t.id == child_id)
                    .cloned()
                    .ok_or("子任务不存在")?;
                if engine::execution_limit_reached(
                    current.definition.steps[i].execution_timeout_minutes,
                    started.entry(i).or_insert_with(Instant::now).elapsed(),
                ) && ["running", "queued", "waiting"].contains(&child.status.as_str())
                {
                    runtime::cancel(app, &child_id)?;
                    failure(&mut current, i, "已达到此节点设置的执行时限。".into());
                    changed = true;
                } else if !["running", "queued"].contains(&child.status.as_str())
                    && !engine::child_live(&state, &child_id)
                {
                    let output = engine::output(&state.dir, &child_id);
                    if child.status == "completed" {
                        if current.definition.steps[i].agent_review() {
                            match agent_verdict(&output) {
                                Ok((text, passed)) => finish(&mut current, i, text, passed),
                                Err(error) => failure(&mut current, i, error),
                            }
                        } else {
                            finish(
                                &mut current,
                                i,
                                if output.is_empty() {
                                    "Agent 已完成，请打开执行记录查看输出。".into()
                                } else {
                                    output
                                },
                                true,
                            );
                        }
                    } else {
                        failure(&mut current, i, format!("{}\n{}", child.preview, output));
                    }
                    changed = true;
                }
            }
            let repairs_before: Vec<_> = current.steps.iter().map(|s| s.repairs).collect();
            let repair_blocked = automatic_repairs(&mut current);
            changed |= current
                .steps
                .iter()
                .zip(&repairs_before)
                .any(|(s, before)| s.repairs != *before);
            // Cascading skipped paths reach a fixed point before joins are considered.
            loop {
                let skipped: Vec<_> = (0..current.steps.len())
                    .filter(|&i| {
                        current.steps[i].status == "pending"
                            && !repair_blocked.contains(&i)
                            && readiness(&current, i) == Readiness::Skip
                    })
                    .collect();
                if skipped.is_empty() {
                    break;
                }
                for i in skipped {
                    current.steps[i].status = "skipped".into();
                    current.steps[i].finished_at = Some(now());
                    changed = true;
                }
            }
            if changed {
                for (i, previous) in previous_statuses.iter().enumerate() {
                    if previous == "running" && current.steps[i].status != "running" {
                        runtime::append_message(
                            &state,
                            id,
                            "assistant",
                            &format!(
                                "### {}\n\n{}",
                                current.definition.steps[i].title, current.steps[i].output
                            ),
                        );
                    }
                }
                focus(&mut current);
                engine::save_run(app, current)?;
                current = get(&state, id)?;
            }
            let planning = coordinator.tick(app, &mut current)?;
            let active = current
                .steps
                .iter()
                .filter(|s| s.status == "running")
                .count();
            if current.pause_requested && active == 0 {
                current.status = "waiting".into();
                current.pause_requested = false;
                current.error = if current.collaboration.error.is_empty() {
                    "已暂停派发，可继续执行。".into()
                } else {
                    current.collaboration.error.clone()
                };
                focus(&mut current);
                engine::save_run(app, current)?;
                return Ok(());
            }
            if !planning
                && current.collaboration.error.is_empty()
                && current
                    .steps
                    .iter()
                    .all(|s| matches!(s.status.as_str(), "completed" | "skipped"))
            {
                current.status = "completed".into();
                current.error.clear();
                focus(&mut current);
                engine::save_run(app, current)?;
                return Ok(());
            }
            let ready: Vec<_> = (0..current.steps.len())
                .filter(|&i| {
                    !planning
                        && !current.pause_requested
                        && current.steps[i].status == "pending"
                        && !repair_blocked.contains(&i)
                        && readiness(&current, i) == Readiness::Ready
                })
                .collect();
            for i in ready {
                let step = current.definition.steps[i].clone();
                let active: Vec<_> = (0..current.steps.len())
                    .filter(|&j| current.steps[j].status == "running")
                    .collect();
                if step.kind == "approval" {
                    current.steps[i].status = "approval".into();
                    focus(&mut current);
                    engine::save_run(app, current)?;
                    current = get(&state, id)?;
                    continue;
                }
                if active.len() >= current.definition.max_parallel {
                    continue;
                }
                // All nodes share a checkout. Never overlap a writer with another CLI.
                if step.uses_agent()
                    && (active.iter().any(|&j| {
                        current.definition.steps[j].uses_agent()
                            && current.definition.steps[j].permission == "workspace-write"
                    }) || (step.permission == "workspace-write"
                        && active
                            .iter()
                            .any(|&j| current.definition.steps[j].uses_agent())))
                {
                    continue;
                }
                current.steps[i].attempts = current.steps[i].attempts.saturating_add(1);
                current.steps[i].review_passed = None;
                current.steps[i].status = "running".into();
                current.steps[i].branch = None;
                current.steps[i].started_at = Some(now());
                current.steps[i].finished_at = None;
                focus(&mut current);
                engine::save_run(app, current)?;
                current = get(&state, id)?;
                if !step.uses_agent() {
                    let app = app.clone();
                    let snapshot = current.clone();
                    let sender = sender.clone();
                    std::thread::spawn(move || {
                        let result = decision(&app, &snapshot, i);
                        let _ = sender.send((i, result));
                    });
                    continue;
                }
                let repair_feedback = current
                    .definition
                    .edges
                    .as_deref()
                    .unwrap_or_default()
                    .iter()
                    .filter(|e| e.source == step.id)
                    .map(|e| index(&current.definition, &e.target))
                    .filter(|&j| {
                        current.definition.steps[j].kind == "review" && current.steps[j].repairs > 0
                    })
                    .map(|j| current.steps[j].output.clone())
                    .collect::<Vec<_>>()
                    .join("\n");
                let input = serde_json::json!({
                    "goal": current.definition.goal, "title": step.title, "task": step.prompt,
                    "previousAttempt": current.steps[i].output,
                    "permission": step.permission, "userFeedback": current.feedback,
                    "repairFeedback": format!("{}\n{}", current.steps[i].repair_feedback, repair_feedback), "evidence": context(&current, i),
                    "artifacts": artifacts::handoff(&state, &current, &ancestors(&current, i))
                });
                let created = super::sharing::capture(&state, &current, i, &input).and_then(|()| {
                    continuation::create_child(
                        &state,
                        &current,
                        i,
                        crate::llm_prompts::agent_task(input),
                    )
                });
                /* child is launched only after its input checkpoint is saved. */
                match created {
                    Ok(child) => {
                        current.steps[i].resume_task_id = None;
                        if current.steps[i].task_ids.last() != Some(&child.id) {
                            current.steps[i].task_ids.push(child.id.clone());
                        }
                        engine::save_run(app, current)?;
                        current = get(&state, id)?;
                        if let Err(error) = runtime::start(app.clone(), child.id.clone()) {
                            let _ = runtime::cancel(app, &child.id);
                            failure(&mut current, i, error);
                            engine::save_run(app, current)?;
                            current = get(&state, id)?;
                        } else {
                            started.insert(i, Instant::now());
                            runtime::append_message(
                                &state,
                                id,
                                "assistant",
                                &format!("开始节点：{}", step.title),
                            );
                        }
                    }
                    Err(error) => {
                        failure(&mut current, i, error);
                        engine::save_run(app, current)?;
                        current = get(&state, id)?;
                    }
                }
            }
            if !planning && !current.steps.iter().any(|s| s.status == "running") {
                current.status = "waiting".into();
                focus(&mut current);
                current.error = if current.steps.iter().any(|s| s.status == "failed") {
                    "有节点需要处理。请选择节点查看结果并重试。"
                } else {
                    "等待人工确认。请选择待确认节点继续。"
                }
                .into();
                engine::save_run(app, current)?;
                return Ok(());
            }
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

pub(super) fn control<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    id: &str,
    action: &str,
    revision: u64,
    feedback: &str,
    step_id: Option<&str>,
) -> Result<Run, String> {
    let state = app.state::<AppState>();
    let _gate = state.workflow_lock.lock().unwrap();
    let mut current = get(&state, id)?;
    if feedback.len() > 8000 {
        return Err("补充说明最多 8 KB".into());
    }
    let restarting = current.status == "cancelled" && action == "resume";
    if current.status == "completed" || (current.status == "cancelled" && !restarting) {
        return Err("此运行已经结束".into());
    }
    if !["pause", "cancel"].contains(&action) && revision != current.revision {
        return Err("运行状态已更新，请稍后重试".into());
    }
    let worker = state.workflow_workers.lock().unwrap().contains(id);
    let i = match step_id {
        Some(id) => current
            .definition
            .steps
            .iter()
            .position(|s| s.id == id)
            .ok_or("节点不存在")?,
        None => current.cursor,
    };
    let resume = ["resume", "continue", "approve", "retry", "repair"].contains(&action);
    if resume {
        if action != "resume" && i >= current.steps.len() {
            return Err("请选择需要处理的节点".into());
        }
        if worker && (current.status == "waiting" || restarting) {
            return Err("执行器正在收尾，请稍后重试".into());
        }
        if current.status != "waiting"
            && !restarting
            && !(worker && current.status == "running" && action != "resume")
        {
            return Err("当前状态不支持此操作".into());
        }
        crate::temporary_projects::check_available(&state.db.lock().unwrap(), &current.project)?;
        let targets: HashSet<_> = if worker {
            let mut indices = vec![i];
            if action == "repair" {
                if let Some(source) = repair_source(&current.definition, i) {
                    indices.push(source);
                }
            }
            indices
                .into_iter()
                .filter_map(|j| current.steps.get(j))
                .flat_map(|s| s.task_ids.iter().cloned())
                .collect()
        } else {
            current
                .steps
                .iter()
                .flat_map(|s| s.task_ids.iter().cloned())
                .collect()
        };
        let children: Vec<_> = state
            .db
            .lock()
            .unwrap()
            .tasks
            .iter()
            .filter(|t| t.parent_id.as_deref() == Some(id) && targets.contains(&t.id))
            .cloned()
            .collect();
        if children
            .iter()
            .any(|t| t.status == "running" || engine::child_live(&state, &t.id))
        {
            return Err("子任务仍在运行或等待审批，请先处理子任务".into());
        }
        for child in children
            .iter()
            .filter(|t| ["queued", "waiting"].contains(&t.status.as_str()))
        {
            runtime::cancel(app, &child.id)?;
        }
    }
    if restarting {
        for index in 0..current.steps.len() {
            if !matches!(
                current.steps[index].status.as_str(),
                "completed" | "skipped"
            ) {
                continuation::prepare(&state, &mut current, index)?;
            }
        }
    }
    match action {
        "pause" if current.status == "running" => {
            current.pause_requested = true;
        }
        "cancel" => {
            current.status = "cancelled".into();
            current.error = "工作流已停止".into();
            for step in &mut current.steps {
                if !["completed", "skipped"].contains(&step.status.as_str()) {
                    step.status = "cancelled".into();
                    step.finished_at = Some(now());
                }
            }
        }
        "approve" if current.steps.get(i).is_some_and(|s| s.status == "approval") => {
            current.steps[i].status = "completed".into();
            current.steps[i].output = format!("用户已确认。{feedback}");
            current.steps[i].finished_at = Some(now());
        }
        "continue"
            if current.steps.get(i).is_some_and(|s| s.status == "failed")
                && current.definition.steps[i].uses_agent() =>
        {
            continuation::prepare(&state, &mut current, i)?;
        }
        "retry" if current.steps.get(i).is_some_and(|s| s.status == "failed") => {
            let completed = if current.definition.steps[i].kind == "agent" {
                let db = state.db.lock().unwrap();
                current.steps[i]
                    .task_ids
                    .last()
                    .and_then(|id| {
                        db.tasks
                            .iter()
                            .find(|t| &t.id == id && t.status == "completed")
                    })
                    .cloned()
            } else {
                None
            };
            if let Some(child) = completed {
                finish(&mut current, i, engine::output(&state.dir, &child.id), true);
            } else {
                current.steps[i].status = "pending".into();
                current.steps[i].resume_task_id = current.steps[i].task_ids.last().cloned();
                current.steps[i].review_passed = None;
            }
        }
        "repair"
            if current.steps.get(i).is_some_and(|s| s.status == "failed")
                && current.definition.steps[i].kind == "review" =>
        {
            let source =
                repair_source(&current.definition, i).ok_or("此检查节点没有可独立返工的 Agent")?;
            let affected = rework::affected(&current, source);
            if affected
                .iter()
                .any(|&j| current.steps[j].status == "running")
            {
                return Err("请等待受返工影响的节点结束".into());
            }
            rework::reset(&mut current, i, source);
        }
        "resume"
            if current.steps.iter().enumerate().any(|(i, s)| {
                s.status == "pending" && readiness(&current, i) != Readiness::Blocked
            }) || current
                .steps
                .iter()
                .all(|s| ["completed", "skipped"].contains(&s.status.as_str())) => {}
        _ => return Err("当前状态不支持此操作".into()),
    }
    if resume {
        current.status = "running".into();
        current.collaboration.error.clear();
        if !worker {
            current.pause_requested = false;
        }
        current.error.clear();
        if !feedback.trim().is_empty() {
            current.feedback = feedback.into();
        }
    }
    if resume || matches!(action, "cancel" | "pause") {
        current.collaboration.generation += 1;
        current.collaboration.planning = false;
    }
    focus(&mut current);
    engine::save_run(app, current)?;
    if action == "cancel" {
        let children: Vec<_> = state
            .db
            .lock()
            .unwrap()
            .tasks
            .iter()
            .filter(|t| {
                t.parent_id.as_deref() == Some(id)
                    && ["queued", "running", "waiting", "stopping"].contains(&t.status.as_str())
            })
            .map(|t| t.id.clone())
            .collect();
        for child in children {
            let _ = runtime::cancel(app, &child);
        }
    } else if resume && !worker {
        engine::spawn(app.clone(), id)?;
    }
    get(&state, id)
}
pub(super) fn recover(run: &mut Run, tasks: &[Task], dir: &std::path::Path) {
    for i in 0..run.steps.len() {
        if run.steps[i].status != "running" {
            continue;
        }
        if run.steps[i].resume_task_id.is_some() {
            run.steps[i].status = "failed".into();
            continue;
        }
        if let Some(child) = run.steps[i]
            .task_ids
            .last()
            .and_then(|id| tasks.iter().find(|t| &t.id == id))
            .filter(|t| t.status == "completed")
        {
            let output = engine::output(dir, &child.id);
            if run.definition.steps[i].agent_review() {
                match agent_verdict(&output) {
                    Ok((text, passed)) => finish(run, i, text, passed),
                    Err(error) => failure(run, i, error),
                }
            } else {
                finish(run, i, output, true);
            }
        } else {
            run.steps[i].status = "failed".into();
        }
    }
    automatic_repairs(run);
    focus(run);
}
