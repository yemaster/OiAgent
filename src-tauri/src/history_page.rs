//! On-demand transcript pages. Cursors select only a task's own known log files.
use crate::{models::Message, store::AppState};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};
use tauri::Manager;
const PAGE_ROWS: usize = 100;
const PAGE_BYTES: u64 = crate::detail_window::MAX_BYTES;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Position {
    pub source: String,
    pub offsets: Vec<u64>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub messages: Vec<Message>,
    pub history: Position,
    pub before: u64,
}

pub(crate) fn position(path: &Path, kind: Option<&str>, offsets: Vec<u64>) -> Option<Position> {
    let meta = path.metadata().ok()?;
    #[cfg(unix)]
    let identity = {
        use std::os::unix::fs::MetadataExt;
        (meta.dev(), meta.ino())
    };
    #[cfg(not(unix))]
    let identity = (0u64, 0u64);
    let source = format!(
        "{:x}",
        Sha256::digest(
            format!(
                "{:?}:{:?}:{:?}:{:?}",
                path,
                kind,
                identity,
                meta.created().ok()
            )
            .as_bytes()
        )
    );
    Some(Position { source, offsets })
}
fn candidates(state: &AppState, id: &str) -> Result<Vec<(PathBuf, Option<String>)>, String> {
    let task = {
        let db = state.db.lock().unwrap();
        if db.deleted_tasks.contains(id) {
            return Err("记录已删除".into());
        }
        db.tasks.iter().find(|t| t.id == id).cloned()
    };
    let mut files = vec![];
    let task = if let Some(task) = task {
        files.push((
            state
                .dir
                .join("logs")
                .join(format!("{}.messages.jsonl", task.id)),
            None,
        ));
        if let Some(native) = task.session_id.as_deref().and_then(|sid| {
            state
                .history
                .lock()
                .unwrap()
                .find_session(&task.agent_kind, sid)
        }) {
            if let Some(path) = native.history_path {
                files.push((path.into(), Some(task.agent_kind.clone())));
            }
        }
        task
    } else {
        state
            .history
            .lock()
            .unwrap()
            .scan()
            .0
            .into_iter()
            .find(|t| t.id == id)
            .ok_or("会话不存在")?
    };
    if let Some(path) = task.history_path {
        files.push((path.into(), Some(task.agent_kind)));
    }
    Ok(files)
}
pub(crate) fn read(state: &AppState, id: &str, source: &str, before: u64) -> Result<Page, String> {
    let (path, kind) = candidates(state, id)?
        .into_iter()
        .find(|(p, k)| position(p, k.as_deref(), vec![]).is_some_and(|v| v.source == source))
        .ok_or("历史记录已变更，请返回最新消息后重试")?;
    read_file(&path, kind.as_deref(), source, before)
}
fn read_file(path: &Path, kind: Option<&str>, source: &str, before: u64) -> Result<Page, String> {
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    if before > file.metadata().map_err(|e| e.to_string())?.len() {
        return Err("历史记录已变更，请返回最新消息后重试".into());
    }
    let start = before.saturating_sub(PAGE_BYTES).saturating_sub(1);
    file.seek(SeekFrom::Start(start))
        .map_err(|e| e.to_string())?;
    let mut bytes = vec![];
    file.take(before - start)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    let skip = if start > 0 {
        bytes
            .iter()
            .position(|b| *b == b'\n')
            .map_or(bytes.len(), |i| i + 1)
    } else {
        0
    };
    let subagent = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .starts_with("agent-")
        || path.components().any(|c| c.as_os_str() == "subagents");
    let mut offset = start + skip as u64;
    let mut lines = vec![];
    for line in bytes[skip..].split_inclusive(|b| *b == b'\n') {
        lines.push((offset, line));
        offset += line.len() as u64;
    }
    let mut selected = vec![];
    let mut count = 0;
    let mut cursor = start;
    for (offset, line) in lines.into_iter().rev() {
        cursor = offset;
        let rows: Vec<Message> = if kind.is_some() {
            serde_json::from_slice::<serde_json::Value>(line)
                .ok()
                .filter(|v| subagent || v["isSidechain"] != true)
                .map(|v| crate::transcript::messages(&v, &crate::history::string(&v, "timestamp")))
                .unwrap_or_default()
        } else {
            serde_json::from_slice::<Message>(line)
                .ok()
                .into_iter()
                .collect()
        };
        count += rows.len();
        selected.push((offset, line.len(), rows));
        if count >= PAGE_ROWS {
            break;
        }
    }
    let mut window = crate::detail_window::Window::default();
    for (offset, size, rows) in selected.into_iter().rev() {
        for row in rows {
            window.push_at(row, size, offset);
        }
    }
    Ok(Page {
        messages: window.snapshot().0,
        history: Position {
            source: source.into(),
            offsets: window.offsets(),
        },
        before: cursor,
    })
}
#[tauri::command]
pub async fn get_history_page(
    app: tauri::AppHandle,
    id: String,
    source: String,
    before: u64,
) -> Result<Page, String> {
    tauri::async_runtime::spawn_blocking(move || {
        read(&app.state::<AppState>(), &id, &source, before)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    fn row(text: &str) -> String {
        serde_json::json!({"role":"user","text":text,"timestamp":text}).to_string() + "\n"
    }
    #[test]
    fn pages_backwards_without_overlap_or_full_file_reads_and_keeps_unicode() {
        let mut file = tempfile::NamedTempFile::new().unwrap();
        for i in 0..1500 {
            file.write_all(row(&format!("消息{i}")).as_bytes()).unwrap();
        }
        let original = file.as_file().metadata().unwrap().len();
        let (tail, truncated, offsets) =
            crate::detail_window::read_snapshot(file.path(), None, false);
        assert!(truncated);
        assert_eq!(tail.len(), 500);
        let source = position(file.path(), None, vec![]).unwrap().source;
        let mut before = *offsets.iter().min().unwrap();
        let mut all = tail;
        // Live appends do not move the saved backward boundary.
        file.write_all(row("later").as_bytes()).unwrap();
        let mut pages = 0;
        while before > 0 {
            let page = read_file(file.path(), None, &source, before).unwrap();
            assert_eq!(page.messages.len(), 100);
            assert!(page.before < before);
            before = page.before;
            pages += 1;
            let mut rows = page.messages;
            rows.extend(all);
            all = rows;
        }
        assert_eq!(pages, 10);
        assert_eq!(
            all.iter().map(|m| m.text.clone()).collect::<Vec<_>>(),
            (0..1500).map(|i| format!("消息{i}")).collect::<Vec<_>>()
        );
        assert_eq!(
            file.as_file().metadata().unwrap().len(),
            original + row("later").len() as u64
        );
    }
    #[test]
    fn bounds_bytes_filters_native_sidechains_and_rejects_changed_or_foreign_sources() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::load(dir.path().join("app")).unwrap();
        let task:crate::models::Task=serde_json::from_value(serde_json::json!({"id":"task","title":"t","prompt":"p","project":"/tmp","agentId":"claude","agentKind":"claude","status":"completed","createdAt":"","updatedAt":"","preview":"","usage":{"input":0,"output":0,"cached":0,"known":false},"source":"managed","model":"","permission":"read-only"})).unwrap();
        state.db.lock().unwrap().tasks.push(task);
        let path = state.dir.join("logs/task.messages.jsonl");
        std::fs::write(&path, row("local")).unwrap();
        let source = position(&path, None, vec![]).unwrap().source;
        assert!(read(&state, "task", "/etc/passwd", 40).is_err());
        assert!(read(&state, "../task", &source, 40).is_err());
        assert!(read(&state, "task", &source, 99999).is_err());
        state.db.lock().unwrap().deleted_tasks.insert("task".into());
        assert!(read(&state, "task", &source, 0).is_err());
        let native = dir.path().join("native.jsonl");
        let hidden=serde_json::json!({"type":"assistant","isSidechain":true,"message":{"content":[{"type":"text","text":"hidden"}]}}).to_string();
        let visible=serde_json::json!({"type":"assistant","message":{"content":[{"type":"text","text":"visible"}]}}).to_string();
        std::fs::write(
            &native,
            format!(
                "{}\n{hidden}\n{visible}\n",
                "x".repeat(PAGE_BYTES as usize + 100)
            ),
        )
        .unwrap();
        let len = native.metadata().unwrap().len();
        let page = read_file(&native, Some("claude"), "native", len).unwrap();
        assert!(page.before > 0);
        assert_eq!(page.messages.len(), 1);
        assert_eq!(page.messages[0].text, "visible");
    }
    #[test]
    fn paged_stream_chunks_reassemble_the_same_text_as_the_full_transcript() {
        let mut file = tempfile::NamedTempFile::new().unwrap();
        for i in 0..250 {
            writeln!(file,"{}",serde_json::json!({"role":"assistant","text":format!("{i},"),"timestamp":"t","streamId":"stream","delta":i>0})).unwrap();
        }
        let mut before = file.as_file().metadata().unwrap().len();
        let mut messages = vec![];
        while before > 0 {
            let page = read_file(file.path(), None, "source", before).unwrap();
            before = page.before;
            let mut older = page.messages;
            older.extend(messages);
            messages = older;
        }
        let merged = crate::transcript::coalesce(messages.into_iter());
        assert_eq!(merged.len(), 1);
        assert_eq!(
            merged[0].text,
            (0..250).map(|i| format!("{i},")).collect::<String>()
        );
    }
}
