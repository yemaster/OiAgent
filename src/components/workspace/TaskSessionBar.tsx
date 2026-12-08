import { memo, useMemo } from "react";
import { FileDiff, ListTodo, Users, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { TranscriptItem } from "@/lib/transcript";
import type { StepChange } from "@/lib/stepChanges";
import type { Task } from "@/lib/types";
import { latestTaskPlan } from "@/lib/taskPlan";
import { orderSubagents, subagentName, subagentCounts } from "@/lib/subagents";
import { AgentIcon, StatusIcon } from "./shared";

export const TaskSessionBar = memo(function TaskSessionBar({
  timeline,
  changes,
  childTasks,
  summary,
  onPlan,
  onChanges,
  onChildren,
  onChild,
  onCollaborate,
}: {
  timeline: TranscriptItem[];
  changes: StepChange[];
  childTasks: Task[];
  summary: boolean;
  onPlan: (key: string) => void;
  onChanges: () => void;
  onChildren: () => void;
  onChild: (task: Task) => void;
  onCollaborate?: () => void;
}) {
  const plan = useMemo(() => latestTaskPlan(timeline), [timeline]);
  const files = useMemo(
    () => new Set(changes.map((change) => change.path)).size,
    [changes],
  );
  const preview = useMemo(
    () => orderSubagents(childTasks).slice(0, 3),
    [childTasks],
  );
  const counts = useMemo(() => subagentCounts(childTasks), [childTasks]);
  if (
    !onCollaborate &&
    !childTasks.length &&
    !(summary && (plan.rows.length || files))
  )
    return null;
  return (
    <nav
      aria-label="会话快捷入口"
      className="mx-auto mb-2 flex max-w-3xl items-center gap-1.5 overflow-x-auto [scrollbar-width:none]"
    >
      {summary && !!plan.rows.length && (
        <Button
          variant="ghost"
          size="sm"
          className="h-7 shrink-0 gap-1.5 px-2 text-xs text-muted-foreground"
          onClick={() => onPlan(plan.key)}
        >
          <ListTodo className="size-3.5" />
          计划 {plan.rows.filter((row) => row.done).length}/{plan.rows.length}
        </Button>
      )}
      {summary && files > 0 && (
        <Button
          variant="ghost"
          size="sm"
          className="h-7 shrink-0 gap-1.5 px-2 text-xs text-muted-foreground"
          onClick={onChanges}
        >
          <FileDiff className="size-3.5" />
          审阅改动 · {files}
        </Button>
      )}
      {preview.length > 0 && (
        <div className="flex shrink-0 items-center gap-1 rounded-full border px-2 py-1">
          {preview.map((child) => (
            <button
              key={child.id}
              type="button"
              title={child.title}
              aria-label={`查看协作 Agent：${subagentName(child)}`}
              onClick={() => onChild(child)}
              className="relative rounded-full p-0.5 hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
            >
              <AgentIcon kind={child.agentKind} className="size-4" />
              <StatusIcon
                status={child.status}
                offline={child.deviceOnline === false}
                className="absolute -right-0.5 -bottom-0.5 size-2 rounded-full bg-card ring-1 ring-card"
              />
            </button>
          ))}
          <Button
            variant="ghost"
            size="sm"
            aria-label={`查看协作详情，共 ${childTasks.length} 个 Agent`}
            onClick={onChildren}
            className="h-5 gap-1 px-1 text-[11px] text-muted-foreground"
          >
            {counts.map((count) => `${count.count} ${count.label}`).join(" · ")}
            <ChevronRight className="size-3" />
          </Button>
        </div>
      )}
      {onCollaborate && (
        <Button
          variant="ghost"
          size="sm"
          onClick={onCollaborate}
          className="ml-auto h-7 shrink-0 gap-1.5 px-2 text-xs text-muted-foreground"
        >
          <Users className="size-3.5" />
          Agent 协作
        </Button>
      )}
    </nav>
  );
});
