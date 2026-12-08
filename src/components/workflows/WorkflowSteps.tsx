import {
  ArrowUpRight,
  Check,
  Circle,
  GitBranch,
  Hand,
  LoaderCircle,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import { AgentIcon } from "@/components/workspace/shared";
import { Button } from "@/components/ui/button";
import { stepStatuses, type WorkflowRun } from "@/lib/workflows";
import type { Agent, Task } from "@/lib/types";
import { cn } from "@/lib/utils";

export function WorkflowSteps({
  run,
  tasks,
  agents = [],
  selected,
  onSelect,
  onOpen,
}: {
  run: WorkflowRun;
  tasks: Task[];
  agents?: Agent[];
  selected: number;
  onSelect: (index: number) => void;
  onOpen: (task: Task) => void;
}) {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  return (
    <nav
      aria-label="工作流步骤"
      className="w-44 shrink-0 overflow-y-auto border-r bg-muted/10 p-2 xl:w-56"
    >
      <p className="px-2 pb-2 pt-1 text-xs font-medium text-muted-foreground">
        步骤
      </p>
      <ol className="space-y-1">
        {run.definition.steps.map((step, index) => {
          const state = run.steps[index];
          const child = byId.get(state.taskIds.at(-1) || "");
          const agent = agents.find(
            (a) => a.id === (step.agentId || run.definition.defaultAgentId),
          );
          const waiting =
            state.status === "approval" || child?.status === "waiting";
          const Icon = waiting
            ? Hand
            : state.status === "running"
              ? LoaderCircle
              : state.status === "completed"
                ? Check
                : state.status === "failed"
                  ? TriangleAlert
                  : Circle;
          return (
            <li
              key={step.id}
              className={cn(
                "group/step flex min-w-0 items-center rounded-lg transition-colors",
                index === selected
                  ? "bg-accent text-accent-foreground"
                  : "hover:bg-muted/60",
              )}
            >
              <button
                type="button"
                aria-label={`查看步骤：${step.title}`}
                aria-current={index === selected ? "step" : undefined}
                onClick={() => onSelect(index)}
                className="min-w-0 flex-1 cursor-pointer space-y-1.5 rounded-lg px-2.5 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex min-w-0 items-center gap-2 text-sm">
                  {child || agent ? (
                    <AgentIcon
                      className="size-3.5 shrink-0"
                      kind={child?.agentKind || agent!.kind}
                    />
                  ) : step.kind === "review" ? (
                    <ShieldCheck className="size-3.5 shrink-0" />
                  ) : step.kind === "condition" ? (
                    <GitBranch className="size-3.5 shrink-0" />
                  ) : (
                    <Hand className="size-3.5 shrink-0" />
                  )}
                  <span className="truncate font-medium">{step.title}</span>
                </span>
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Icon
                    className={cn(
                      "size-3 shrink-0",
                      state.status === "running" &&
                        !waiting &&
                        "animate-spin motion-reduce:animate-none",
                      state.status === "completed" &&
                        "text-emerald-600 dark:text-emerald-400",
                      (waiting || state.status === "failed") &&
                        "text-amber-600 dark:text-amber-400",
                    )}
                  />
                  {waiting ? "等待操作" : stepStatuses[state.status]}
                </span>
              </button>
              {child && (
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  className="mr-1 shrink-0 text-muted-foreground opacity-0 group-hover/step:opacity-100 group-focus-within/step:opacity-100 [@media(hover:none)]:opacity-100"
                  aria-label={`在标签页打开：${step.title}`}
                  title="在标签页打开对话"
                  onClick={() => onOpen(child)}
                >
                  <ArrowUpRight className="size-3.5" />
                </Button>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
