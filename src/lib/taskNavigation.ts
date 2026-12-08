import { taskMarkKey, type WorkspaceMarks } from "./organization";
import { compareTaskRecency } from "./taskState";
import { type Task } from "./types";

export const taskGroups = [
  { id: "attention", label: "待处理" },
  { id: "working", label: "进行中" },
  { id: "queued", label: "待启动" },
  { id: "completed", label: "已完成" },
  { id: "history", label: "其他会话" },
] as const;
export type TaskGroup = (typeof taskGroups)[number]["id"];
export function taskGroup(task: Task): TaskGroup {
  switch (task.status) {
    case "waiting":
    case "failed":
    case "interrupted":
      return "attention";
    case "running":
    case "stopping":
      return "working";
    case "queued":
      return "queued";
    case "completed":
      return "completed";
    default:
      return "history";
  }
}

export function navigationTasks(tasks: Task[], marks: WorkspaceMarks): Task[] {
  const rank = (task: Task) =>
    taskGroups.findIndex((group) => group.id === taskGroup(task));
  return [...tasks].sort(
    (a, b) =>
      Number(!!marks[taskMarkKey(b)]?.pinned) -
        Number(!!marks[taskMarkKey(a)]?.pinned) ||
      rank(a) - rank(b) ||
      compareTaskRecency(a, b),
  );
}

/** Keep the current conversation reachable even outside the initial page. */
export function visibleNavigationTasks(
  tasks: Task[],
  limit: number,
  currentId?: string,
) {
  const rows = tasks.slice(0, limit);
  const current = tasks.find((task) => task.id === currentId);
  if (current && !rows.includes(current)) rows[rows.length - 1] = current;
  return rows;
}
