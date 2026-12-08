import {
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  ArrowUpRight,
  Folder,
  Search,
  Plus,
  History,
  Settings,
  FolderOpen,
  HardDrive,
  Bot,
  ArrowDown,
  ArrowUp,
  CornerDownLeft,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ExtensionIcon } from "@/components/extensions/ExtensionIcon";
import { useOrganization } from "@/lib/organization";
import { workspaceSearch } from "@/lib/workspaceSearch";
import { projectName, type Task, type Page } from "@/lib/types";
import type { Extension } from "@/lib/extensions/types";
import { AgentIcon, StatusBadge } from "./shared";

interface Props {
  open?: boolean;
  tasks: Task[];
  projects: string[];
  extensions: Extension[];
  onOpenChange: (open: boolean) => void;
  onOpenTask: (task: Task) => void;
  onProject: (project: string) => void;
  onNavigate: (page: Page) => void;
  onAddProject: () => void;
  onExtension: (plugin: string, view: string) => void;
}
interface Entry {
  id: string;
  title: string;
  detail?: string;
  icon: ReactNode;
  trailing?: ReactNode;
  run: () => void;
}

export function WorkspaceSearch(props: Props) {
  return (
    <Dialog open={props.open ?? true} onOpenChange={props.onOpenChange}>
      <DialogContent className="flex max-h-[min(640px,85dvh)] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl">
        <SearchContent {...props} />
      </DialogContent>
    </Dialog>
  );
}

// Radix mounts this body only while visible, including its exit transition.
function SearchContent(props: Props) {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState("all");
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const { marks } = useOrganization();
  const found = useMemo(
    () =>
      workspaceSearch({
        tasks: props.tasks,
        projects: props.projects,
        extensions: props.extensions,
        query,
        marks,
      }),
    [props.tasks, props.projects, props.extensions, query, marks],
  );
  const actions = [
    { title: "新建任务", icon: Plus, run: () => props.onNavigate("new") },
    { title: "打开项目", icon: FolderOpen, run: props.onAddProject },
    {
      title: "历史记录",
      icon: History,
      run: () => props.onNavigate("history"),
    },
    { title: "Agent 程序", icon: Bot, run: () => props.onNavigate("agents") },
    { title: "设置", icon: Settings, run: () => props.onNavigate("settings") },
    {
      title: "存储空间",
      icon: HardDrive,
      run: () => props.onNavigate("settings-storage"),
    },
  ].filter((action) =>
    action.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  const groups: { id: string; label: string; items: Entry[] }[] = [
    {
      id: "tasks",
      label: "任务",
      items: found.tasks.map((task) => ({
        id: `task:${task.id}`,
        title: task.title,
        detail: `${projectName(task.project)}${task.deviceId ? ` · ${task.deviceName || "远程设备"}` : ""}${task.archived ? " · 已归档" : ""}`,
        icon: <AgentIcon kind={task.agentKind} className="size-5" />,
        trailing: <StatusBadge status={task.status} />,
        run: () => props.onOpenTask(task),
      })),
    },
    {
      id: "projects",
      label: "项目",
      items: found.projects.map((project) => ({
        id: `project:${project}`,
        title: projectName(project),
        detail: project,
        icon: <Folder className="size-4" />,
        run: () => props.onProject(project),
      })),
    },
    {
      id: "actions",
      label: "常用操作",
      items: actions.map(({ title, icon: Icon, run }) => ({
        id: `action:${title}`,
        title,
        icon: <Icon className="size-4" />,
        run,
      })),
    },
    {
      id: "actions",
      label: "插件命令",
      items: found.commands.map((command) => ({
        id: `plugin:${command.id}`,
        title: command.title,
        detail: command.name,
        icon: <ExtensionIcon name={command.icon} />,
        run: () => props.onExtension(command.plugin, command.view),
      })),
    },
  ].filter(
    (group) => (scope === "all" || group.id === scope) && group.items.length,
  );
  function run(entry: Entry) {
    props.onOpenChange(false);
    entry.run();
  }
  function navigateResults(event: KeyboardEvent) {
    if (
      event.nativeEvent.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return;
    const buttons = [
      ...(results.current?.querySelectorAll<HTMLButtonElement>(
        "button[data-search-result]",
      ) || []),
    ];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const inInput = event.target === input.current;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = inInput
        ? event.key === "ArrowDown"
          ? 0
          : buttons.length - 1
        : index + (event.key === "ArrowDown" ? 1 : -1);
      if (next < 0 || next >= buttons.length) input.current?.focus();
      else {
        buttons[next].focus();
        buttons[next].scrollIntoView?.({ block: "nearest" });
      }
    } else if (inInput && event.key === "Enter" && groups[0]?.items[0]) {
      event.preventDefault();
      run(groups[0].items[0]);
    } else if (!inInput && (event.key === "Home" || event.key === "End")) {
      event.preventDefault();
      const target = event.key === "Home" ? buttons[0] : buttons.at(-1);
      target?.focus();
      target?.scrollIntoView?.({ block: "nearest" });
    }
  }
  return (
    <>
      <DialogHeader className="sr-only">
        <DialogTitle>搜索工作区</DialogTitle>
        <DialogDescription>
          搜索任务、项目与操作。使用上下方向键选择，回车打开。
        </DialogDescription>
      </DialogHeader>
      <div className="flex items-center gap-2 border-b px-4 py-3 pr-12">
        <Search className="size-4 shrink-0 text-muted-foreground" />
        <Input
          ref={input}
          autoFocus
          aria-label="全局搜索"
          placeholder="搜索任务、项目或操作…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={navigateResults}
          className="h-9 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
        />
      </div>
      <div
        role="group"
        aria-label="搜索范围"
        className="flex shrink-0 gap-1 border-b px-3 py-2"
      >
        {[
          ["all", "全部"],
          ["tasks", "任务"],
          ["projects", "项目"],
          ["actions", "操作"],
        ].map(([value, label]) => (
          <Button
            key={value}
            variant="ghost"
            size="sm"
            aria-pressed={scope === value}
            className="h-7 px-2.5 text-xs aria-pressed:bg-accent"
            onClick={() => {
              setScope(value);
              input.current?.focus();
            }}
          >
            {label}
          </Button>
        ))}
      </div>
      <div
        ref={results}
        onKeyDown={navigateResults}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2"
      >
        {groups.map((group) => (
          <section
            key={group.label}
            aria-label={`搜索结果：${group.label}`}
            className="mb-2 last:mb-0"
          >
            <h2 className="px-2 py-2 text-xs font-medium text-muted-foreground">
              {group.label}
            </h2>
            {group.items.map((entry) => (
              <button
                key={entry.id}
                data-search-result
                type="button"
                onClick={() => run(entry)}
                className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-accent focus:bg-accent focus:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
                  {entry.icon}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{entry.title}</span>
                  {entry.detail && (
                    <span
                      className="mt-0.5 block truncate text-xs text-muted-foreground"
                      title={entry.detail}
                    >
                      {entry.detail}
                    </span>
                  )}
                </span>
                {entry.trailing}
                <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground" />
              </button>
            ))}
          </section>
        ))}
        {!groups.length && (
          <p
            role="status"
            className="py-12 text-center text-sm text-muted-foreground"
          >
            没有匹配的
            {scope === "projects"
              ? "项目"
              : scope === "actions"
                ? "操作"
                : scope === "tasks"
                  ? "任务"
                  : "结果"}
          </p>
        )}
      </div>
      <div
        aria-hidden="true"
        className="flex shrink-0 items-center gap-4 border-t px-4 py-2 text-[11px] text-muted-foreground"
      >
        <span className="flex items-center gap-1">
          <ArrowUp className="size-3" />
          <ArrowDown className="size-3" />
          选择
        </span>
        <span className="flex items-center gap-1">
          <CornerDownLeft className="size-3" />
          打开
        </span>
        <span className="ml-auto">Esc 关闭</span>
      </div>
    </>
  );
}
