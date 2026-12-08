import { projectGroup } from "@/lib/temporaryProjects";
import { compareTaskRecency } from "@/lib/taskState";
import { taskGroup } from "@/lib/taskNavigation";
import { preloadTaskDetail } from "@/lib/preloadTaskDetail";
import {
  ProjectMenu,
  type ProjectConfiguration,
} from "@/components/workspace/ProjectMenu";
import {
  useOrganization,
  taskMarkKey,
  projectMarkKey,
} from "@/lib/organization";
import {
  TaskActions,
  WorkspaceItemActions,
  MarkIndicator,
} from "@/components/workspace/WorkspaceItemActions";
import {
  ArchiveSelection,
  ArchiveCheckbox,
  ArchiveToolbar,
} from "@/components/workspace/ArchiveSelection";
import { TaskContextMenu } from "@/components/workspace/TaskContextMenu";
import { useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Search,
  Plus,
  SlidersHorizontal,
  List,
  ChartNoAxesCombined,
  Folder,
  X,
} from "lucide-react";
import { motion } from "motion/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import {
  Choice,
  StatusBadge,
  AgentIcon,
  Empty,
  PageHeading,
  SectionHeading,
} from "@/components/workspace/shared";
import {
  groupBy,
  agentNames,
  compact,
  filterTasks,
  topLevelTasks,
  isActive,
  projectName,
  relativeTime,
  tokens,
  type Task,
  type Snapshot,
} from "@/lib/types";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
export function TaskCard({
  task,
  onOpen,
}: {
  task: Task;
  onOpen: (t: Task) => void;
}) {
  const { marks } = useOrganization();
  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18 }}
    >
      <TaskContextMenu task={task} onOpen={onOpen}>
        <Card className="group/item h-full gap-0 rounded-lg py-0 shadow-none transition-colors hover:bg-muted/50">
          <button
            aria-label={`打开会话：${task.title}`}
            onPointerEnter={preloadTaskDetail}
            onFocus={preloadTaskDetail}
            onClick={() => onOpen(task)}
            className="w-full rounded-lg p-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                <AgentIcon kind={task.agentKind} className="size-4" />
                {agentNames[task.agentKind] || task.agentKind}
              </span>
              <StatusBadge
                status={task.status}
                terminal={task.source === "terminal" || !!task.terminalId}
              />
            </div>
            <div className="mb-2 flex items-center gap-2">
              <MarkIndicator mark={marks[taskMarkKey(task)]} />
              <h3 className="line-clamp-1 text-sm font-medium">{task.title}</h3>
            </div>
            <p className="mb-4 line-clamp-2 min-h-10 text-xs leading-5 text-muted-foreground">
              {task.preview || "暂无消息"}
            </p>
            <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <Folder className="size-3.5 shrink-0" />
              <span className="truncate" title={task.project}>
                {projectName(task.project)}
              </span>
              <span className="ml-auto shrink-0 tabular-nums">
                {task.usage.known ? `${compact(tokens(task))} tokens` : ""}
              </span>
            </div>
            <div className="mt-2 text-[11px] text-muted-foreground">
              {task.deviceId && <>{task.deviceName || "远程设备"} · </>}
              {task.deviceOnline === false ? "未连接 · " : ""}
              {relativeTime(task.updatedAt)}
            </div>
          </button>
          <div className="flex justify-end px-3 pb-2">
            <TaskActions task={task} />
          </div>
        </Card>
      </TaskContextMenu>
    </motion.div>
  );
}
export function TaskRows({
  tasks,
  onOpen,
  showProject = false,
}: {
  showProject?: boolean;
  tasks: Task[];
  onOpen: (t: Task) => void;
}) {
  const { marks } = useOrganization();
  return (
    <div className="space-y-1">
      {tasks.map((t) => (
        <TaskContextMenu key={t.id} task={t} onOpen={onOpen}>
          <div className="group/item flex items-center gap-1 rounded-lg pr-2 transition-colors hover:bg-muted/60 focus-within:bg-muted/60">
            <ArchiveCheckbox task={t} />
            <button
              aria-label={`打开会话：${t.title}`}
              onPointerEnter={preloadTaskDetail}
              onFocus={preloadTaskDetail}
              onClick={() => onOpen(t)}
              className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-2.5 text-left focus-visible:outline-2 focus-visible:outline-ring"
            >
              <AgentIcon kind={t.agentKind} className="size-6" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <MarkIndicator mark={marks[taskMarkKey(t)]} />
                  <span className="truncate text-sm font-medium">
                    {t.title}
                  </span>
                </div>
                <div className="mt-1 truncate text-xs text-muted-foreground">
                  {showProject && <>{projectName(t.project)} · </>}
                  {t.deviceId && <>{t.deviceName || "远程设备"} · </>}
                  {t.deviceOnline === false ? "未连接 · " : ""}
                  {t.preview || agentNames[t.agentKind]}
                </div>
              </div>
              <span className="hidden w-20 shrink-0 text-right text-xs text-muted-foreground lg:block">
                {relativeTime(t.updatedAt)}
              </span>
              <div className="ml-2">
                <StatusBadge status={t.status} />
              </div>
            </button>
            <TaskActions task={t} />
          </div>
        </TaskContextMenu>
      ))}
    </div>
  );
}
function Group({
  name,
  path,
  tasks,
  onOpen,
}: {
  name: string;
  path: string;
  tasks: Task[];
  onOpen: (t: Task) => void;
}) {
  const [open, setOpen] = useState(true);
  const { marks } = useOrganization();
  const projectKey = projectMarkKey(path, tasks[0]?.deviceId);
  return (
    <section>
      <div className="group/item mb-3 flex items-center gap-2">
        <button
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm"
        >
          <span>
            {open ? (
              <ChevronDown className="size-3.5" />
            ) : (
              <ChevronRight className="size-3.5" />
            )}
          </span>
          {!marks[projectKey]?.pinned && (
            <Folder className="size-4 text-muted-foreground" />
          )}
          <MarkIndicator
            mark={marks[projectKey]}
            pinClassName="size-4 text-current"
          />
          <span className="truncate font-medium">{name}</span>
          <span className="text-xs text-muted-foreground">{tasks.length}</span>
          <span className="ml-2 hidden truncate text-xs text-muted-foreground xl:block">
            {path}
          </span>
        </button>
        <WorkspaceItemActions itemKey={projectKey} name={projectName(path)} />
      </div>
      {open && <TaskRows tasks={tasks} onOpen={onOpen} />}
    </section>
  );
}
export function TasksPage({
  snapshot,
  project,
  onOpen,
  onNew,
  onHistory,
  onStats,
  onConfigureProject,
  mode = "tasks",
  onProject,
  onDeleted,
  onRefresh,
  openProjects,
}: {
  onConfigureProject?: (project: string, page: ProjectConfiguration) => void;
  snapshot: Snapshot;
  project: string;
  onOpen: (t: Task) => void;
  onNew: () => void;
  mode?: "tasks" | "history" | "archived";
  onProject: (p: string) => void;
  onHistory: () => void;
  onStats: () => void;
  onDeleted?: (ids: string[], projects: string[]) => Promise<void>;
  onRefresh?: () => Promise<void>;
  openProjects?: string[];
}) {
  const history = mode !== "tasks";
  const archived = mode === "archived";
  const { marks } = useOrganization();
  const pinned = (task: Task) => !!marks[taskMarkKey(task)]?.pinned;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [device, setDevice] = useState("all");
  const [agent, setAgent] = useState("all");
  const [status, setStatus] = useState("all");
  const [view, setView] = useState("list");
  const [limit, setLimit] = useState(30);
  const taskScope = JSON.stringify([query, project, agent, status, device]);
  const [groupLimits, setGroupLimits] = useState<{
    scope: string;
    values: Record<string, number>;
  }>({ scope: taskScope, values: {} });
  if (groupLimits.scope !== taskScope) {
    setGroupLimits({ scope: taskScope, values: {} });
  }
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (history) return;
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [history]);
  const hasFilters =
    !!query.trim() ||
    project !== "all" ||
    agent !== "all" ||
    status !== "all" ||
    device !== "all";
  const filtered = useMemo(
    () =>
      filterTasks(
        topLevelTasks(snapshot.tasks)
          .filter(
            (t) =>
              project === "all" ||
              (t.deviceId
                ? t.project === project
                : projectGroup(t.project, snapshot.temporaryProjects) ===
                  projectGroup(project, snapshot.temporaryProjects)),
          )
          .filter((t) => device === "all" || (t.deviceId || "local") === device)
          .filter((t) =>
            history
              ? !isActive(t) && (archived ? t.archived : !t.archived)
              : !t.archived &&
                (hasFilters ||
                  isActive(t) ||
                  (taskGroup(t) === "attention" &&
                    Date.parse(t.updatedAt) >= now - 24 * 60 * 60 * 1000)),
          ),
        query,
        "all",
        agent,
        status === "attention" || status === "running" ? "all" : status,
      ).filter((task) =>
        status === "attention"
          ? taskGroup(task) === "attention"
          : status === "running"
            ? taskGroup(task) === "working"
            : true,
      ),
    [
      snapshot.tasks,
      snapshot.temporaryProjects,
      history,
      archived,
      hasFilters,
      query,
      project,
      agent,
      status,
      device,
      now,
    ],
  );
  const active = filtered
    .filter((task) => isActive(task) || taskGroup(task) === "attention")
    .sort(
      (a, b) =>
        Number(pinned(b)) - Number(pinned(a)) ||
        Number(b.status === "waiting") - Number(a.status === "waiting") ||
        compareTaskRecency(a, b),
    );
  const recent = filtered
    .filter((t) => !isActive(t) && (history || taskGroup(t) !== "attention"))
    .sort(
      (a, b) =>
        Number(pinned(b)) - Number(pinned(a)) ||
        new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    );
  const shown = recent.slice(0, limit);
  const justCompleted = useMemo(() => {
    if (history || hasFilters) return [];
    return topLevelTasks(snapshot.tasks)
      .filter((task) => {
        const completedAt = Date.parse(task.updatedAt);
        return (
          task.status === "completed" &&
          !task.archived &&
          completedAt >= now - 24 * 60 * 60 * 1000
        );
      })
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, 3);
  }, [snapshot.tasks, history, hasFilters, now]);
  const pinnedShown = shown.filter(pinned);
  const groups = groupBy(
    shown.filter((t) => !pinned(t)),
    (t) =>
      `${t.deviceId || "local"}:${t.deviceId ? t.project : projectGroup(t.project, snapshot.temporaryProjects)}`,
  );
  return (
    <ArchiveSelection
      enabled={archived}
      scope={JSON.stringify([mode, query, project, agent, status, device])}
      tasks={recent}
      onDeleted={onDeleted}
      onRefresh={onRefresh}
      openProjects={openProjects}
    >
      <div className="mx-auto w-full max-w-7xl p-5 lg:p-8">
        <PageHeading
          title={
            archived
              ? "已归档"
              : history
                ? "历史记录"
                : project === "all"
                  ? "当前任务"
                  : projectName(project)
          }
        >
          {project !== "all" && (
            <ProjectMenu project={project} onConfigure={onConfigureProject} />
          )}
          <Button onClick={onNew}>
            <Plus />
            新建任务
          </Button>
        </PageHeading>
        <div className="mb-6 flex flex-wrap items-center gap-3">
          <div className="relative min-w-44 flex-1 sm:max-w-sm">
            <Search className="absolute left-3 top-2.5 size-4 text-muted-foreground" />
            <Input
              aria-label="搜索任务"
              placeholder={history ? "搜索历史记录…" : "搜索任务…"}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setLimit(30);
              }}
              className="h-9 bg-card pl-9"
            />
          </div>
          <div className="md:hidden">
            <Choice
              label="筛选项目"
              value={project}
              onChange={onProject}
              options={[
                { value: "all", label: "全部项目" },
                ...snapshot.projects.map((p) => ({
                  value: p,
                  label: projectName(p),
                })),
              ]}
            />
          </div>
          {project !== "all" && (
            <Button
              variant="ghost"
              size="sm"
              aria-label={`取消项目筛选：${projectName(project)}`}
              onClick={() => onProject("all")}
            >
              <X className="size-3.5" />
              退出项目
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => setFiltersOpen(true)}
            className="shadow-none"
          >
            <SlidersHorizontal className="size-3.5" />
            筛选
            {agent !== "all" || status !== "all" || device !== "all"
              ? " · 已启用"
              : ""}
          </Button>
          {(agent !== "all" || status !== "all" || device !== "all") && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setAgent("all");
                setStatus("all");
                setDevice("all");
              }}
            >
              清除筛选
            </Button>
          )}
          <Dialog open={filtersOpen} onOpenChange={setFiltersOpen}>
            <DialogContent className="sm:max-w-sm">
              <DialogHeader>
                <DialogTitle>筛选{history ? "历史记录" : "任务"}</DialogTitle>
                <DialogDescription className="sr-only">
                  按 Agent、状态和设备筛选。
                </DialogDescription>
              </DialogHeader>
              <div className="flex flex-col gap-3">
                {!!snapshot.remoteDevices?.length && (
                  <Choice
                    label="筛选设备"
                    value={device}
                    onChange={setDevice}
                    options={[
                      { value: "all", label: "全部设备" },
                      { value: "local", label: "本机" },
                      ...snapshot.remoteDevices.map((d) => ({
                        value: d.id,
                        label: d.snapshot?.name || d.name,
                      })),
                    ]}
                  />
                )}

                <Choice
                  label="筛选 Agent"
                  value={agent}
                  onChange={setAgent}
                  options={[
                    { value: "all", label: "全部 Agent" },
                    ...snapshot.agents.map((a) => ({
                      value: a.id,
                      label: a.name,
                    })),
                    { value: "terminal", label: "终端" },
                    { value: "supervisor", label: "工作流" },
                  ]}
                />
                <Choice
                  label="筛选状态"
                  value={status}
                  onChange={setStatus}
                  options={[
                    { value: "all", label: "全部状态" },
                    ...(!history
                      ? [
                          { value: "attention", label: "待处理" },
                          { value: "waiting", label: "等待操作" },
                          { value: "running", label: "进行中" },
                          { value: "queued", label: "待启动" },
                        ]
                      : [
                          { value: "completed", label: "已完成" },
                          { value: "failed", label: "失败" },
                          { value: "cancelled", label: "已停止" },
                          { value: "interrupted", label: "已中断" },
                          { value: "imported", label: "历史会话" },
                        ]),
                  ]}
                />
              </div>
              <Button onClick={() => setFiltersOpen(false)}>完成</Button>
            </DialogContent>
          </Dialog>
          {!history && (
            <Choice
              label="显示方式"
              value={view}
              onChange={setView}
              className="ml-auto border-0 shadow-none"
              options={[
                { value: "list", label: "列表" },
                { value: "grid", label: "卡片" },
              ]}
            />
          )}
        </div>
        {!history && (
          <div
            role="group"
            aria-label="任务状态快捷筛选"
            className="mb-5 flex flex-wrap gap-1"
          >
            {[
              ["all", "全部"],
              ["attention", "待处理"],
              ["running", "进行中"],
              ["queued", "待启动"],
            ].map(([value, label]) => (
              <Button
                key={value}
                variant="ghost"
                size="sm"
                aria-pressed={status === value}
                className="h-8 rounded-lg px-3 text-xs text-muted-foreground aria-pressed:bg-secondary aria-pressed:text-foreground"
                onClick={() => {
                  setStatus(value);
                  setLimit(30);
                }}
              >
                {label}
              </Button>
            ))}
          </div>
        )}
        {!history && (
          <section className="mb-8">
            {active.length ? (
              <div className="space-y-6">
                {(
                  [
                    ["attention", "待处理"],
                    ["working", "进行中"],
                    ["queued", "待启动"],
                  ] as const
                ).map(([value, label]) => {
                  const tasks = active.filter(
                    (task) => taskGroup(task) === value,
                  );
                  if (!tasks.length) return null;
                  const groupLimit =
                    groupLimits.scope === taskScope
                      ? groupLimits.values[value] || 30
                      : 30;
                  const visible = tasks.slice(0, groupLimit);
                  return (
                    <section key={value} aria-label={label}>
                      <h2 className="mb-3 flex items-center gap-2 text-sm font-medium">
                        {label}
                        <span className="text-xs font-normal tabular-nums text-muted-foreground">
                          {tasks.length}
                        </span>
                      </h2>
                      {view === "grid" ? (
                        <div className="grid grid-cols-1 gap-3 min-[1050px]:grid-cols-2 min-[1550px]:grid-cols-3">
                          {visible.map((task) => (
                            <TaskCard
                              key={task.id}
                              task={task}
                              onOpen={onOpen}
                            />
                          ))}
                        </div>
                      ) : (
                        <TaskRows tasks={visible} onOpen={onOpen} showProject />
                      )}
                      {tasks.length > groupLimit && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="mt-2 w-full text-muted-foreground"
                          onClick={() =>
                            setGroupLimits((old) => ({
                              scope: taskScope,
                              values: {
                                ...(old.scope === taskScope ? old.values : {}),
                                [value]: groupLimit + 30,
                              },
                            }))
                          }
                        >
                          显示更多（还剩 {tasks.length - groupLimit} 条）
                        </Button>
                      )}
                    </section>
                  );
                })}
              </div>
            ) : (
              <Empty
                title={
                  query ||
                  status !== "all" ||
                  agent !== "all" ||
                  device !== "all"
                    ? "没有符合条件的任务"
                    : "当前没有进行中的任务"
                }
                action={
                  <Button variant="outline" onClick={onNew}>
                    <Plus />
                    新建任务
                  </Button>
                }
              />
            )}
          </section>
        )}
        {justCompleted.length > 0 && (
          <section aria-label="最近完成" className="mb-8">
            <div className="mb-3 flex items-center justify-between gap-3">
              <h2 className="text-sm font-medium">最近完成</h2>
              <Button variant="ghost" size="sm" onClick={onHistory}>
                查看全部
                <ChevronRight className="size-3.5" />
              </Button>
            </div>
            {view === "grid" ? (
              <div className="grid grid-cols-1 gap-3 min-[1050px]:grid-cols-2 min-[1550px]:grid-cols-3">
                {justCompleted.map((task) => (
                  <TaskCard key={task.id} task={task} onOpen={onOpen} />
                ))}
              </div>
            ) : (
              <TaskRows tasks={justCompleted} onOpen={onOpen} showProject />
            )}
          </section>
        )}
        {!history && !hasFilters && (
          <nav
            aria-label="任务快捷入口"
            className="flex flex-wrap items-center gap-2 border-t pt-4"
          >
            <Button
              variant="ghost"
              size="sm"
              onClick={onHistory}
              className="text-muted-foreground"
            >
              <List className="size-3.5" />
              历史任务
              <ChevronRight className="size-3" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={onStats}
              className="text-muted-foreground"
            >
              <ChartNoAxesCombined className="size-3.5" />
              用量统计
              <ChevronRight className="size-3" />
            </Button>
          </nav>
        )}
        {(history ||
          (hasFilters && (status === "all" || recent.length > 0))) && (
          <section aria-label={history ? "项目会话" : "历史任务"}>
            <SectionHeading count={recent.length}>
              {history ? "项目会话" : "历史任务"}
            </SectionHeading>
            <ArchiveToolbar />
            {pinnedShown.length > 0 && (
              <section className="mb-6">
                <h2 className="mb-3 text-sm font-medium">置顶会话</h2>
                <TaskRows tasks={pinnedShown} onOpen={onOpen} />
              </section>
            )}
            {project !== "all" ? (
              shown.some((t) => !pinned(t)) && (
                <TaskRows
                  tasks={shown.filter((t) => !pinned(t))}
                  onOpen={onOpen}
                />
              )
            ) : (
              <div className="space-y-6">
                {[...groups]
                  .sort(
                    ([, a], [, b]) =>
                      Number(
                        !!marks[projectMarkKey(b[0].project, b[0].deviceId)]
                          ?.pinned,
                      ) -
                      Number(
                        !!marks[projectMarkKey(a[0].project, a[0].deviceId)]
                          ?.pinned,
                      ),
                  )
                  .map(([path, tasks]) => (
                    <Group
                      key={path}
                      name={`${projectName(tasks[0].project)} · ${tasks[0].deviceName || "本机"}`}
                      path={tasks[0].project}
                      tasks={tasks}
                      onOpen={onOpen}
                    />
                  ))}
              </div>
            )}
            {!recent.length && (
              <Empty
                title={
                  archived &&
                  !query &&
                  project === "all" &&
                  agent === "all" &&
                  status === "all" &&
                  device === "all"
                    ? "暂无归档会话"
                    : history
                      ? "没有找到记录"
                      : "暂无符合条件的历史任务"
                }
                description={
                  archived
                    ? "已归档的会话显示在这里，可恢复或批量删除。"
                    : history
                      ? "导入本机历史，或尝试其他搜索条件。"
                      : undefined
                }
              />
            )}{" "}
            {recent.length > limit && (
              <Button
                variant="ghost"
                className="mt-4 w-full"
                onClick={() => setLimit(limit + 30)}
              >
                加载更多（还剩 {recent.length - limit} 条）
              </Button>
            )}
          </section>
        )}
      </div>
    </ArchiveSelection>
  );
}
