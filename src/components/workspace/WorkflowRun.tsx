import { useEffect, useRef, useState, type ReactNode } from "react";
import { useIdleResource } from "@/hooks/useIdleResource";
import { useDocumentVisible } from "@/hooks/useDocumentVisible";
import {
  ArrowUpRight,
  Check,
  Pause,
  Play,
  RotateCcw,
  Square,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { WorkflowSteps } from "@/components/workflows/WorkflowSteps";
import { WorkflowStatus } from "@/components/workflows/WorkflowStatus";
import { WorkflowGraph } from "@/components/workflows/LazyWorkflowGraph";
import { WorkflowInput } from "./WorkflowInput";
import { CollaborationBoard } from "@/components/workflows/CollaborationBoard";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { WorkflowReviewActions } from "./WorkflowReviewActions";
import { MarkdownCodeBlock } from "./CodeBlock";
import { SubagentCard } from "./Transcript";
import { call } from "@/lib/api";
import { stepStatuses, type WorkflowRun } from "@/lib/workflows";
import type { Agent, Task } from "@/lib/types";

export function WorkflowRunPanel({
  task,
  tasks,
  agents,
  active,
  onOpen,
  onChanged,
  renderConversation,
}: {
  task: Task;
  tasks: Task[];
  agents?: Agent[];
  active: boolean;
  onOpen: (task: Task) => void;
  onChanged: () => Promise<void>;
  renderConversation?: (task: Task) => ReactNode;
}) {
  const foreground = useDocumentVisible();
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [feedbackDrafts] = useState(() => new Map<string, string>());
  const [busy, setBusy] = useState(false);
  const [run, setRun] = useIdleResource<WorkflowRun>(
    active,
    busy || !!feedback,
  );
  const lock = useRef(false);
  const [selected, setSelected] = useState<number>();
  const [view, setView] = useState("step");
  const [showResult, setShowResult] = useState(false);
  useEffect(() => {
    if (!active || !foreground) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const value = await call<WorkflowRun>("workflow_run", { id: task.id });
        if (!disposed)
          setRun((old) =>
            !old || value.id !== old.id || value.revision > old.revision
              ? value
              : old,
          );
      } catch (error) {
        if (!disposed) setError(String(error));
      } finally {
        if (!disposed) timer = setTimeout(load, 1200);
      }
    }
    void load();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [task.id, active, foreground, setRun]);
  const shown = run
    ? Math.max(0, Math.min(selected ?? run.cursor, run.steps.length - 1))
    : 0;
  function select(index: number) {
    setView("step");
    if (run) feedbackDrafts.set(run.definition.steps[shown].id, feedback);
    setSelected(index);
    setShowResult(false);
    setFeedback(
      run ? feedbackDrafts.get(run.definition.steps[index].id) || "" : "",
    );
  }
  async function control(action: string, sourceId?: string) {
    if (!run || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const value = await call<WorkflowRun>(
        sourceId ? "rework_workflow" : "control_workflow",
        {
          id: task.id,
          revision: run.revision,
          ...(sourceId
            ? { sourceId, reviewId: run.definition.steps[shown]?.id }
            : { action }),
          feedback,
          stepId:
            run.definition.edges != null
              ? run.definition.steps[shown]?.id
              : undefined,
        },
      );
      setRun((old) => (!old || value.revision > old.revision ? value : old));
      feedbackDrafts.delete(run.definition.steps[shown].id);
      setFeedback("");
      setSelected(undefined);
      await onChanged();
    } catch (error) {
      setError(String(error));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  if (!run && !active) return null;
  if (!run)
    return (
      <div className="p-6 text-sm text-muted-foreground">
        {error || "正在读取工作流…"}
      </div>
    );
  const current = run.steps[shown];
  const step = run.definition.steps[shown];
  const finished = ["completed", "cancelled"].includes(run.status);
  const actionable = run.steps.flatMap((step, i) =>
    ["approval", "failed"].includes(step.status) ? [i] : [],
  );
  const needsInput =
    !finished &&
    actionable.includes(shown) &&
    (run.definition.edges != null || shown === run.cursor);
  const child = tasks.find((task) => task.id === current.taskIds.at(-1));
  const waitingChildren = finished
    ? []
    : run.steps.flatMap((step, index) => {
        const child =
          step.status === "running" &&
          tasks.find(
            (task) =>
              task.id === step.taskIds.at(-1) && task.status === "waiting",
          );
        return child ? [{ child, index }] : [];
      });
  const childTasks = tasks.filter((t) => t.parentId === task.id);
  const tokens =
    run.llmUsage.input +
    run.llmUsage.output +
    childTasks.reduce((sum, t) => sum + t.usage.input + t.usage.output, 0);
  const usageKnown =
    run.llmUsage.known || childTasks.some((t) => t.usage.known);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2">
        <p className="mr-auto text-sm tabular-nums">
          {run.steps.filter((step) => step.status === "completed").length} /{" "}
          {run.steps.length} 已完成
        </p>
        {run.definition.collaboration?.enabled && (
          <Button
            size="sm"
            variant="ghost"
            className={
              run.collaboration?.error
                ? "text-destructive"
                : "text-muted-foreground"
            }
            onClick={() => setView("dispatch")}
          >
            {run.collaboration?.error
              ? "调度暂停"
              : run.collaboration?.planning
                ? "正在调度…"
                : "动态协作"}
          </Button>
        )}
        {!finished && actionable.length > 0 && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => select(actionable[0])}
          >
            待处理 {actionable.length}
          </Button>
        )}
        {run.status === "running" && (
          <Button
            variant="outline"
            size="sm"
            disabled={busy || run.pauseRequested}
            onClick={() => void control("pause")}
          >
            <Pause />
            {run.pauseRequested ? "正在暂停" : "暂停派发"}
          </Button>
        )}
        {run.status === "waiting" && !actionable.length && (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void control("resume")}
          >
            <Play />
            继续执行
          </Button>
        )}
        {run.status === "cancelled" && (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void control("resume")}
          >
            <Play />
            从断点继续
          </Button>
        )}
        {!finished && (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void control("cancel")}
          >
            <Square />
            停止
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="shrink-0 px-4 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <WorkflowSteps
          run={run}
          tasks={tasks}
          agents={agents}
          selected={shown}
          onSelect={select}
          onOpen={onOpen}
        />
        <section
          aria-label="步骤详情"
          className="flex min-h-0 min-w-0 flex-1 flex-col bg-card"
        >
          <Tabs
            value={view}
            onValueChange={setView}
            className="shrink-0 border-b px-4"
          >
            <TabsList variant="line">
              <TabsTrigger value="step">步骤对话</TabsTrigger>
              <TabsTrigger value="graph">流程图</TabsTrigger>
              {run.definition.collaboration?.enabled && (
                <>
                  <TabsTrigger value="whiteboard">
                    白板
                    {run.collaboration?.notes.length
                      ? ` ${run.collaboration.notes.length}`
                      : ""}
                  </TabsTrigger>
                  <TabsTrigger value="dispatch">
                    调度
                    {run.collaboration?.requests.some((r) => !r.resolvedAt)
                      ? " ·"
                      : ""}
                  </TabsTrigger>
                </>
              )}
            </TabsList>
          </Tabs>
          {view === "graph" ? (
            <WorkflowGraph
              className="min-h-0 flex-1"
              definition={run.definition}
              agents={agents}
              states={run.steps}
              tasks={tasks}
              selectedId={step.id}
              onSelect={(id) =>
                select(run.definition.steps.findIndex((s) => s.id === id))
              }
            />
          ) : view !== "step" && run.definition.collaboration?.enabled ? (
            <CollaborationBoard
              key={`${run.id}:${view}`}
              run={run}
              mode={view === "whiteboard" ? "whiteboard" : "dispatch"}
              tasks={tasks}
              onOpen={onOpen}
              onChange={(next) =>
                setRun((old) =>
                  !old || next.revision > old.revision ? next : old,
                )
              }
            />
          ) : (
            <>
              <div className="flex shrink-0 items-center gap-3 border-b px-4 py-2.5">
                <h2 className="min-w-0 flex-1 truncate text-sm font-medium">
                  {step.title}
                </h2>
                <WorkflowStatus status={current.status} />
                {child && renderConversation && (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => setShowResult(!showResult)}
                  >
                    {showResult ? "返回对话" : "执行结果"}
                  </Button>
                )}
                {child && (
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label="在标签页打开当前对话"
                    onClick={() => onOpen(child)}
                  >
                    <ArrowUpRight />
                  </Button>
                )}
              </div>
              {child && renderConversation && !showResult ? (
                <div
                  className="flex min-h-0 flex-1 flex-col"
                  aria-label="步骤对话内容"
                >
                  {renderConversation(child)}
                </div>
              ) : (
                <div
                  className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4"
                  aria-label="步骤结果"
                >
                  {waitingChildren.length > 0 && (
                    <section aria-label="Agent 等待操作" className="space-y-2">
                      {waitingChildren.map(({ child, index }) => (
                        <div
                          key={child.id}
                          className="flex items-center gap-3 rounded-lg bg-muted/50 p-3"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium">
                              {run.definition.steps[index].title}
                            </p>
                            <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                              {child.preview || "等待操作"}
                            </p>
                          </div>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => onOpen(child)}
                          >
                            处理请求
                            <ArrowUpRight />
                          </Button>
                        </div>
                      ))}
                    </section>
                  )}
                  {current.attempts > 0 && (
                    <WorkflowInput
                      key={`${run.id}:${shown}:${current.attempts}`}
                      id={run.id}
                      index={shown}
                      attempt={current.attempts}
                      tasks={tasks}
                      onOpen={onOpen}
                    />
                  )}
                  <details className="text-sm">
                    <summary className="cursor-pointer text-muted-foreground">
                      任务说明
                    </summary>
                    <p className="mt-2 whitespace-pre-wrap leading-6">
                      {step.prompt}
                    </p>
                  </details>
                  {!!current.taskIds.length && (
                    <div aria-label="节点执行记录" className="space-y-3">
                      {child && <SubagentCard task={child} onOpen={onOpen} />}
                      {current.taskIds.length > 1 && (
                        <details>
                          <summary className="cursor-pointer text-xs text-muted-foreground">
                            之前的执行（{current.taskIds.length - 1}）
                          </summary>
                          <div className="mt-2 space-y-2">
                            {current.taskIds
                              .slice(0, -1)
                              .toReversed()
                              .map((id) => {
                                const previous = tasks.find(
                                  (task) => task.id === id,
                                );
                                return previous ? (
                                  <SubagentCard
                                    key={id}
                                    task={previous}
                                    onOpen={onOpen}
                                  />
                                ) : null;
                              })}
                          </div>
                        </details>
                      )}
                    </div>
                  )}
                  {current.output ? (
                    <div className="markdown break-words text-sm leading-7">
                      <ReactMarkdown
                        remarkPlugins={[remarkGfm]}
                        components={{
                          pre: MarkdownCodeBlock,
                          img: ({ alt }) => (
                            <span>[图片：{alt || "附件"}]</span>
                          ),
                          a: ({ children }) => (
                            <span className="underline">{children}</span>
                          ),
                        }}
                      >
                        {current.output}
                      </ReactMarkdown>
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {current.status === "pending"
                        ? "等待前序步骤"
                        : current.status === "running"
                          ? "正在执行…"
                          : current.status === "approval"
                            ? step.prompt
                            : stepStatuses[current.status]}
                    </p>
                  )}
                  {run.error &&
                    !current.output &&
                    current.status === "failed" && (
                      <p className="text-sm text-destructive">{run.error}</p>
                    )}
                </div>
              )}
              {needsInput && (
                <section
                  aria-label="工作流待办"
                  className="max-h-[50%] shrink-0 space-y-3 overflow-y-auto border-t bg-card p-4"
                >
                  <Textarea
                    aria-label="补充说明（可选）"
                    placeholder={
                      step.kind === "review" ? "补充修改要求…" : "补充说明…"
                    }
                    className="min-h-16 resize-y text-sm"
                    value={feedback}
                    onChange={(e) => setFeedback(e.target.value)}
                  />
                  <div className="flex flex-wrap gap-2">
                    {current.status === "approval" ? (
                      <>
                        <Button
                          disabled={busy}
                          onClick={() => void control("approve")}
                        >
                          <Check />
                          确认并继续
                        </Button>
                        <Button
                          variant="ghost"
                          disabled={busy}
                          onClick={() => void control("cancel")}
                        >
                          拒绝并停止
                        </Button>
                      </>
                    ) : step.kind === "review" ? (
                      <WorkflowReviewActions
                        key={step.id}
                        run={run}
                        index={shown}
                        tasks={tasks}
                        busy={busy}
                        onOpen={onOpen}
                        onRework={(sourceId) =>
                          void control("repair", sourceId)
                        }
                        onRetry={() => void control("retry")}
                      />
                    ) : (
                      <>
                        {step.kind === "agent" && (
                          <Button
                            disabled={busy}
                            onClick={() => void control("continue")}
                          >
                            <Play />
                            继续当前步骤
                          </Button>
                        )}
                        <Button
                          variant={
                            step.kind === "agent" ? "outline" : "default"
                          }
                          disabled={busy}
                          onClick={() => void control("retry")}
                        >
                          <RotateCcw />
                          重新执行
                        </Button>
                      </>
                    )}
                  </div>
                </section>
              )}
              {usageKnown && (
                <p className="shrink-0 border-t px-4 py-2 text-xs tabular-nums text-muted-foreground">
                  累计 {tokens.toLocaleString()} Token
                </p>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
