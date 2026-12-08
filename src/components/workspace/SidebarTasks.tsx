import { useMemo, useState } from "react";
import { ChevronRight, Pin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useOrganization, taskMarkKey } from "@/lib/organization";
import {
  taskGroup,
  taskGroups,
  visibleNavigationTasks,
} from "@/lib/taskNavigation";
import { isActive, projectName, relativeTime, type Task } from "@/lib/types";
import { preloadTaskDetail } from "@/lib/preloadTaskDetail";
import { cn } from "@/lib/utils";
import { TaskContextMenu } from "./TaskContextMenu";
import { AgentIcon, StatusIcon } from "./shared";
import { MarkIndicator } from "./WorkspaceItemActions";

export function SidebarTaskRow({
  task,
  currentId,
  onOpen,
  showProject = false,
}: {
  task: Task;
  currentId?: string;
  onOpen: (task: Task) => void;
  showProject?: boolean;
}) {
  const { marks } = useOrganization();
  return (
    <TaskContextMenu task={task} onOpen={onOpen}>
      <Button
        variant="ghost"
        aria-label={`打开任务：${task.title}`}
        aria-current={currentId === task.id ? "page" : undefined}
        onPointerEnter={preloadTaskDetail}
        onFocus={preloadTaskDetail}
        onClick={() => onOpen(task)}
        title={task.title}
        className={cn(
          "h-auto min-h-9 w-full justify-start gap-2 rounded-lg px-2 py-1.5 text-xs font-normal",
          currentId === task.id && "bg-sidebar-accent hover:bg-sidebar-accent",
        )}
      >
        <span className="relative shrink-0">
          <AgentIcon kind={task.agentKind} className="size-5" />
          <StatusIcon
            status={task.status}
            offline={task.deviceOnline === false}
            className="absolute -bottom-0.5 -right-1 size-2.5 rounded-full bg-sidebar ring-2 ring-sidebar"
          />
        </span>
        <span className="min-w-0 flex-1 text-left">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate">{task.title}</span>
            <MarkIndicator mark={marks[taskMarkKey(task)]} />
          </span>
          {showProject && (
            <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
              {projectName(task.project)}
              {task.deviceId ? ` · ${task.deviceName || "远程设备"}` : ""}
            </span>
          )}
        </span>
        <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
          {relativeTime(isActive(task) ? task.createdAt : task.updatedAt)
            .replace(" 分钟前", "m")
            .replace(" 小时前", "h")
            .replace(" 天前", "d")}
        </span>
      </Button>
    </TaskContextMenu>
  );
}

export function SidebarTaskGroups({
  tasks,
  currentId,
  onOpen,
}: {
  tasks: Task[];
  currentId?: string;
  onOpen: (task: Task) => void;
}) {
  const { marks } = useOrganization();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [limits, setLimits] = useState<Record<string, number>>({});
  const groups = useMemo(() => {
    const pinned = tasks.filter((task) => marks[taskMarkKey(task)]?.pinned);
    const others = tasks.filter((task) => !marks[taskMarkKey(task)]?.pinned);
    return [
      { id: "pinned", label: "置顶", tasks: pinned },
      ...taskGroups.map((group) => ({
        ...group,
        tasks: others.filter((task) => taskGroup(task) === group.id),
      })),
    ].filter((group) => group.tasks.length);
  }, [tasks, marks]);
  return (
    <div className="space-y-3 pb-3">
      {groups.map((group) => {
        const limit = limits[group.id] || 6;
        const open = !collapsed.has(group.id);
        return (
          <section key={group.id} aria-label={`${group.label}任务`}>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 w-full justify-start gap-1.5 px-1 text-xs text-muted-foreground"
              aria-expanded={open}
              onClick={() =>
                setCollapsed((old) => {
                  const next = new Set(old);
                  if (next.has(group.id)) next.delete(group.id);
                  else next.add(group.id);
                  return next;
                })
              }
            >
              <ChevronRight
                className={cn(
                  "size-3 transition-transform motion-reduce:transition-none",
                  open && "rotate-90",
                )}
              />
              {group.id === "pinned" && <Pin className="size-3" />}
              {group.label}
              <span className="ml-auto text-[10px] tabular-nums">
                {group.tasks.length}
              </span>
            </Button>
            {open && (
              <div className="space-y-0.5 animate-in fade-in duration-150 motion-reduce:animate-none">
                {visibleNavigationTasks(group.tasks, limit, currentId).map(
                  (task) => (
                    <SidebarTaskRow
                      key={task.id}
                      task={task}
                      currentId={currentId}
                      onOpen={onOpen}
                      showProject
                    />
                  ),
                )}
                {group.tasks.length > limit && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 w-full justify-start pl-9 text-xs text-muted-foreground"
                    onClick={() =>
                      setLimits((old) => ({ ...old, [group.id]: limit + 20 }))
                    }
                  >
                    显示更多（{group.tasks.length - limit}）
                  </Button>
                )}
              </div>
            )}
          </section>
        );
      })}
      {!groups.length && (
        <p className="px-2 py-4 text-xs text-muted-foreground">暂无任务</p>
      )}
    </div>
  );
}
