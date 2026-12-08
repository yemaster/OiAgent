import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import App from "@/App";
import { demoSnapshot } from "@/lib/demo";
import {
  navigationTasks,
  visibleNavigationTasks,
  taskGroup,
} from "@/lib/taskNavigation";
import { workspaceSearch } from "@/lib/workspaceSearch";
import { WorkspaceSearch } from "@/components/workspace/WorkspaceSearch";
import { WorkspaceNavigation } from "@/components/workspace/Navigation";
import * as searchModel from "@/lib/workspaceSearch";
import { TasksPage } from "@/pages/Tasks";
import { SidebarTaskGroups } from "@/components/workspace/SidebarTasks";
import { OrganizationContext, taskMarkKey } from "@/lib/organization";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { Task } from "@/lib/types";

const task = (id: string, extra: Partial<Task> = {}): Task => ({
  ...demoSnapshot.tasks[0],
  id,
  title: id,
  parentId: undefined,
  archived: false,
  status: "running",
  createdAt: "2026-11-10T01:00:00Z",
  updatedAt: "2026-11-10T01:00:00Z",
  ...extra,
});
afterEach(() => localStorage.removeItem("oiagent-task-grouping"));

it("keeps stream updates from reordering tasks, honors pins, and keeps the selected row in a bounded preview", () => {
  const rows = [
    task("first"),
    task("second", { createdAt: "2026-11-10T02:00:00Z" }),
    task("wait", { status: "waiting" }),
    task("pinned", { status: "completed" }),
  ];
  const marks = { [taskMarkKey(rows[3])]: { pinned: true } };
  const order = navigationTasks(rows, marks).map((row) => row.id);
  expect(order).toEqual(["pinned", "wait", "second", "first"]);
  expect(
    navigationTasks(
      rows.map((row) => ({
        ...row,
        preview: "new token",
        updatedAt: "2026-11-10T03:00:00Z",
      })),
      marks,
    ).map((row) => row.id),
  ).toEqual(order);
  expect(
    visibleNavigationTasks(rows, 2, "pinned").map((row) => row.id),
  ).toEqual(["first", "pinned"]);
  expect(taskGroup(task("stopping", { status: "stopping" }))).toBe("working");
});

it("limits status groups, exposes more tasks and lists pinned tasks exactly once", async () => {
  const user = userEvent.setup();
  const rows = Array.from({ length: 30 }, (_, i) => task(`task-${i}`));
  const onOpen = vi.fn();
  render(
    <TooltipProvider>
      <OrganizationContext.Provider
        value={{
          marks: { [taskMarkKey(rows[0])]: { pinned: true } },
          busy: false,
          ready: true,
          mark: vi.fn(),
          archive: vi.fn(),
        }}
      >
        <SidebarTaskGroups tasks={rows} onOpen={onOpen} currentId="task-29" />
      </OrganizationContext.Provider>
    </TooltipProvider>,
  );
  expect(screen.getAllByRole("button", { name: /^打开任务：/ })).toHaveLength(
    7,
  );
  expect(
    screen.getAllByRole("button", { name: "打开任务：task-0" }),
  ).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "打开任务：task-29" }));
  expect(onOpen).toHaveBeenCalledWith(rows[29]);
  await user.click(screen.getByRole("button", { name: /显示更多/ }));
  expect(screen.getAllByRole("button", { name: /^打开任务：/ })).toHaveLength(
    27,
  );
});

it("switches sidebar grouping without navigating and persists the choice", async () => {
  localStorage.setItem("oiagent-onboarded", "true");
  const user = userEvent.setup();
  const view = render(<App />);
  await screen.findByRole("heading", { name: "当前任务" });
  await user.click(screen.getByRole("button", { name: "任务分组方式" }));
  await user.click(screen.getByRole("menuitemradio", { name: "按状态" }));
  const sidebar = within(
    screen.getByRole("complementary", { name: "侧边导航" }),
  );
  expect(sidebar.getByRole("region", { name: "进行中任务" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "当前任务" })).toBeVisible();
  expect(localStorage.getItem("oiagent-task-grouping")).toBe("status");
  view.unmount();
  render(<App />);
  await screen.findByRole("heading", { name: "当前任务" });
  expect(screen.getByRole("region", { name: "进行中任务" })).toBeVisible();
});

it("includes terminating tasks in the working filter and offers recent failures for attention", async () => {
  const user = userEvent.setup();
  const rows = [
    task("running"),
    task("stopping", { status: "stopping" }),
    task("failed", { status: "failed", updatedAt: new Date().toISOString() }),
    task("archived", { status: "failed", archived: true }),
  ];
  render(
    <TasksPage
      snapshot={{ ...demoSnapshot, tasks: rows }}
      project="all"
      onOpen={vi.fn()}
      onNew={vi.fn()}
      onProject={vi.fn()}
      onHistory={vi.fn()}
      onStats={vi.fn()}
    />,
  );
  expect(
    screen.getByRole("button", { name: "打开会话：stopping" }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: "打开会话：failed" }),
  ).toBeVisible();
  const filter = within(
    screen.getByRole("group", { name: "任务状态快捷筛选" }),
  );
  await user.click(filter.getByRole("button", { name: "进行中" }));
  expect(
    screen.getByRole("button", { name: "打开会话：stopping" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "打开会话：failed" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("region", { name: "历史任务" }),
  ).not.toBeInTheDocument();
  await user.click(filter.getByRole("button", { name: "待处理" }));
  expect(
    screen.getByRole("button", { name: "打开会话：failed" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "打开会话：archived" }),
  ).not.toBeInTheDocument();
});

it("searches archived tasks only on demand, bounds matches and deduplicates projects", () => {
  const rows = Array.from({ length: 100 }, (_, i) => task(`result-${i}`));
  const archived = task("archive-match", { archived: true });
  const search = (query: string) =>
    workspaceSearch({
      tasks: [...rows, archived],
      projects: ["/one", "/one", "/two"],
      extensions: [],
      marks: {},
      query,
    });
  expect(search("").tasks).toHaveLength(40);
  expect(search("").projects).toEqual(["/one", "/two"]);
  expect(search("archive-match").tasks).toEqual([archived]);
});

it("opens projects and actions with keyboard navigation, handles empty results and ignores IME confirmation", async () => {
  const user = userEvent.setup();
  const onProject = vi.fn();
  const onNavigate = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <WorkspaceSearch
      tasks={[]}
      projects={["/work/atlas", "/work/beta"]}
      extensions={[]}
      onOpenChange={onOpenChange}
      onOpenTask={vi.fn()}
      onProject={onProject}
      onNavigate={onNavigate}
      onAddProject={vi.fn()}
      onExtension={vi.fn()}
    />,
  );
  const search = screen.getByRole("textbox", { name: "全局搜索" });
  await user.type(search, "atlas");
  fireEvent.keyDown(search, { key: "Enter", isComposing: true });
  expect(onProject).not.toHaveBeenCalled();
  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("button", { name: /atlas/ })).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(onProject).toHaveBeenCalledWith("/work/atlas");
  expect(onOpenChange).toHaveBeenCalledWith(false);
  await user.clear(search);
  await user.type(search, "存储");
  await user.keyboard("{Enter}");
  expect(onNavigate).toHaveBeenCalledWith("settings-storage");
  await user.clear(search);
  await user.type(search, "no-match-123");
  expect(screen.getByRole("status")).toHaveTextContent("没有匹配的结果");
  await user.keyboard("{ArrowDown}{Enter}");
  expect(onNavigate).toHaveBeenCalledTimes(1);
});

it("bounds attention lists and resets their page when the scope changes", async () => {
  const user = userEvent.setup();
  const rows = Array.from({ length: 80 }, (_, i) =>
    task(`failure-${i}`, {
      status: "failed",
      updatedAt: new Date().toISOString(),
    }),
  );
  render(
    <TasksPage
      snapshot={{ ...demoSnapshot, tasks: rows }}
      project="all"
      onOpen={vi.fn()}
      onNew={vi.fn()}
      onProject={vi.fn()}
      onHistory={vi.fn()}
      onStats={vi.fn()}
    />,
  );
  const attention = within(screen.getByRole("region", { name: "待处理" }));
  expect(
    attention.getAllByRole("button", { name: /^打开会话：/ }),
  ).toHaveLength(30);
  await user.click(attention.getByRole("button", { name: /显示更多/ }));
  expect(
    attention.getAllByRole("button", { name: /^打开会话：/ }),
  ).toHaveLength(60);
  await user.type(
    screen.getByRole("textbox", { name: "搜索任务" }),
    "failure-7",
  );
  expect(
    attention.getAllByRole("button", { name: /^打开会话：/ }),
  ).toHaveLength(11);
  await user.clear(screen.getByRole("textbox", { name: "搜索任务" }));
  expect(
    attention.getAllByRole("button", { name: /^打开会话：/ }),
  ).toHaveLength(30);
});

it("keeps remote paths out of local project groups and exposes disconnected tasks in status view", async () => {
  const user = userEvent.setup();
  const project = demoSnapshot.projects[0];
  const remote = task("remote", {
    project,
    deviceId: "remote",
    deviceName: "Dev server",
    deviceOnline: false,
  });
  render(
    <TooltipProvider>
      <WorkspaceNavigation
        page="tasks"
        project="all"
        snapshot={{
          ...demoSnapshot,
          projects: [project],
          tasks: [task("local", { project }), remote],
        }}
        onNavigate={vi.fn()}
        onProject={vi.fn()}
        onAddProject={vi.fn()}
        onSearch={vi.fn()}
        onOpenTask={vi.fn()}
      />
    </TooltipProvider>,
  );
  expect(screen.getByRole("button", { name: "打开任务：local" })).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "打开任务：remote" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "任务分组方式" }));
  await user.click(screen.getByRole("menuitemradio", { name: "按状态" }));
  const row = screen.getByRole("button", { name: "打开任务：remote" });
  expect(row).toHaveTextContent("Dev server");
  expect(within(row).getByRole("img", { name: "设备未连接" })).not.toHaveClass(
    "motion-safe:animate-spin",
  );
});

it("does not compute search results while closed and clears an old search on reopen", async () => {
  const user = userEvent.setup();
  const spy = vi.spyOn(searchModel, "workspaceSearch");
  const props = {
    tasks: [task("first")],
    projects: [],
    extensions: [],
    onOpenChange: vi.fn(),
    onOpenTask: vi.fn(),
    onProject: vi.fn(),
    onNavigate: vi.fn(),
    onAddProject: vi.fn(),
    onExtension: vi.fn(),
  };
  const view = render(<WorkspaceSearch {...props} open={false} />);
  expect(spy).not.toHaveBeenCalled();
  view.rerender(<WorkspaceSearch {...props} open />);
  await user.type(
    screen.getByRole("textbox", { name: "全局搜索" }),
    "old-query",
  );
  view.rerender(<WorkspaceSearch {...props} open={false} />);
  spy.mockClear();
  view.rerender(
    <WorkspaceSearch {...props} tasks={[task("updated")]} open={false} />,
  );
  expect(spy).not.toHaveBeenCalled();
  view.rerender(<WorkspaceSearch {...props} open />);
  expect(screen.getByRole("textbox", { name: "全局搜索" })).toHaveValue("");
  spy.mockRestore();
});
