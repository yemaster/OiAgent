import { useRef, useState } from "react";
import { ArrowUpRight, LoaderCircle, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { call } from "@/lib/api";
import type { WorkflowRun } from "@/lib/workflows";
import type { Task } from "@/lib/types";

export function CollaborationBoard({
  run,
  mode,
  tasks,
  onOpen,
  onChange,
}: {
  run: WorkflowRun;
  mode: "whiteboard" | "dispatch";
  tasks: Task[];
  onOpen: (task: Task) => void;
  onChange: (run: WorkflowRun) => void;
}) {
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const key = useRef<string | null>(null);
  const data = run.collaboration;
  const finished = ["completed", "cancelled"].includes(run.status);
  async function publish() {
    if (
      lock.current ||
      !content.trim() ||
      (mode === "whiteboard" && !title.trim())
    )
      return;
    lock.current = true;
    setBusy(true);
    setError("");
    key.current ??= crypto.randomUUID();
    try {
      const next = await call<WorkflowRun>("workflow_collaborate", {
        id: run.id,
        key: key.current,
        title,
        content,
        adjustment: mode === "dispatch",
      });
      onChange(next);
      setTitle("");
      setContent("");
      key.current = null;
    } catch (e) {
      setError(String(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function author(name: string, id: string | null) {
    const task = tasks.find((t) => t.id === id);
    return task ? (
      <button
        className="inline-flex min-w-0 items-center gap-1 truncate hover:text-foreground"
        onClick={() => onOpen(task)}
      >
        {name}
        <ArrowUpRight className="size-3 shrink-0" />
      </button>
    ) : (
      <span>{name}</span>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        className="min-h-0 flex-1 overflow-y-auto px-4"
        aria-label={mode === "whiteboard" ? "共享白板" : "调度记录"}
      >
        {mode === "whiteboard" ? (
          <>
            {!data?.notes.length && (
              <p className="py-8 text-center text-sm text-muted-foreground">
                暂无共享记录
              </p>
            )}
            {data?.notes.toReversed().map((note) => (
              <article key={note.id} className="border-b py-4 last:border-0">
                <div className="mb-2 flex items-center justify-between gap-3 text-xs text-muted-foreground">
                  {author(note.author, note.taskId)}
                  <time
                    dateTime={note.createdAt}
                    className="shrink-0 tabular-nums"
                  >
                    {new Date(note.createdAt).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </time>
                </div>
                <details
                  className="group"
                  open={data.notes.length <= 3 || undefined}
                >
                  <summary className="cursor-pointer text-sm font-medium">
                    {note.title}
                  </summary>
                  <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-muted-foreground">
                    {note.content}
                  </p>
                </details>
              </article>
            ))}
          </>
        ) : (
          <>
            {data?.planning && (
              <p
                role="status"
                className="flex items-center gap-2 py-4 text-sm text-muted-foreground"
              >
                <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" />
                正在调整分工…
              </p>
            )}
            {data?.error && (
              <p role="alert" className="py-3 text-sm text-destructive">
                {data.error}
              </p>
            )}
            {data?.requests
              .filter((r) => !r.resolvedAt)
              .map((request) => (
                <article className="border-b py-3" key={request.id}>
                  <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    {author(request.author, request.taskId)}
                    <span>待调度</span>
                  </div>
                  <p className="mt-2 whitespace-pre-wrap text-sm leading-6">
                    {request.content}
                  </p>
                </article>
              ))}
            {!data?.planning &&
              !data?.history.length &&
              !data?.requests.length && (
                <p className="py-8 text-center text-sm text-muted-foreground">
                  暂无调度记录
                </p>
              )}
            {data?.history.toReversed().map((entry) => (
              <article key={entry.id} className="border-b py-4 last:border-0">
                <time
                  dateTime={entry.createdAt}
                  className="text-xs tabular-nums text-muted-foreground"
                >
                  {new Date(entry.createdAt).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </time>
                <p className="mt-1 text-sm leading-6">{entry.summary}</p>
                {!!entry.changes.length && (
                  <ul className="mt-2 space-y-1 text-xs leading-5 text-muted-foreground">
                    {entry.changes.map((change, i) => (
                      <li key={i}>{change}</li>
                    ))}
                  </ul>
                )}
              </article>
            ))}
          </>
        )}
      </div>
      {!finished && (
        <form
          className="shrink-0 space-y-2 border-t p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void publish();
          }}
        >
          {mode === "whiteboard" && (
            <Input
              aria-label="白板标题"
              placeholder="标题"
              maxLength={60}
              value={title}
              disabled={busy}
              onChange={(e) => {
                setTitle(e.target.value);
                key.current = null;
              }}
            />
          )}
          <Textarea
            aria-label={mode === "whiteboard" ? "共享信息" : "调整要求"}
            placeholder={
              mode === "whiteboard"
                ? "共享进展或发现…"
                : "需要怎样调整分工或流程？"
            }
            className="min-h-20 max-h-40 resize-y text-sm"
            maxLength={2000}
            value={content}
            disabled={busy}
            onChange={(e) => {
              setContent(e.target.value);
              key.current = null;
            }}
          />
          <div className="flex items-center gap-2">
            {error && (
              <p
                role="alert"
                className="min-w-0 flex-1 text-xs text-destructive"
              >
                {error}
              </p>
            )}
            <Button
              className="ml-auto"
              size="sm"
              type="submit"
              disabled={
                busy ||
                !content.trim() ||
                (mode === "whiteboard" && !title.trim())
              }
            >
              {busy ? (
                <LoaderCircle className="animate-spin motion-reduce:animate-none" />
              ) : (
                <Send />
              )}
              {mode === "whiteboard" ? "发布到白板" : "请求调整"}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
