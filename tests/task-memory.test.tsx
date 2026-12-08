import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { DetailPage } from "@/pages/Detail";
import { demoSnapshot } from "@/lib/demo";
import { call } from "@/lib/api";
import { RESOURCE_IDLE_MS } from "@/hooks/useIdleResource";
import { newWorkflow, type WorkflowRun } from "@/lib/workflows";

vi.mock("@/lib/api", () => ({
  call: vi.fn(),
  desktop: true,
  exportText: vi.fn(),
}));
vi.mock("@/components/workspace/TerminalView", () => ({
  TerminalView: () => <div aria-label="交互终端" />,
}));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const task = {
  ...demoSnapshot.tasks[0],
  id: "memory",
  status: "completed",
  source: "managed",
  agentKind: "claude",
  agentId: "claude",
};
const agents = [
  { ...demoSnapshot.agents[0], kind: "claude", id: "claude", available: true },
];
function setup() {
  vi.useFakeTimers();
  vi.mocked(call).mockReset();
  vi.mocked(call).mockImplementation(async (command) => {
    if (command === "task_artifacts") return { files: [], truncated: false };
    if (command === "task_approvals") return [];
    return {
      task,
      revision: "r1",
      contentVersion: "v1",
      log: "log",
      messages: [{ role: "user", text: "持久化的历史消息", timestamp: "t" }],
    };
  });
}
function Page({ active = true }: { active?: boolean }) {
  return (
    <TooltipProvider>
      <DetailPage
        task={task}
        tasks={[task]}
        agents={agents}
        profiles={[]}
        active={active}
        onBack={vi.fn()}
        onOpen={vi.fn()}
        onChanged={async () => {}}
        onRetry={vi.fn()}
      />
    </TooltipProvider>
  );
}
it("opens native step conversations in place and retains each unsent draft when switching steps", async () => {
  setup();
  const parent = { ...task, id: "workflow-parent", source: "workflow" };
  const definition = newWorkflow(agents, "parallel");
  const children = definition.steps.map((step, i) => ({
    ...task,
    id: `workflow-child-${i}`,
    title: step.title,
    parentId: parent.id,
  }));
  const run: WorkflowRun = {
    id: parent.id,
    definition,
    project: "/fixture",
    status: "completed",
    cursor: definition.steps.length,
    steps: definition.steps.map((_, i) => ({
      status: "completed",
      taskIds: [children[i].id],
      output: `output-${i}`,
      attempts: 1,
      repairs: 0,
      startedAt: null,
      finishedAt: null,
    })),
    pauseRequested: false,
    error: "",
    feedback: "",
    revision: 1,
    createdAt: "",
    updatedAt: "",
    llmUsage: { input: 0, output: 0, cached: 0, known: false },
  };
  vi.mocked(call).mockImplementation(async (cmd, args) => {
    if (cmd === "workflow_run") return run;
    if (cmd === "task_artifacts" || cmd === "workflow_artifacts")
      return { files: [], truncated: false };
    if (cmd === "task_approvals") return [];
    const current = children.find((t) => t.id === args?.id) || parent;
    return {
      task: current,
      revision: "r1",
      contentVersion: "v1",
      log: "",
      messages: [
        { role: "user", text: `message-${current.id}`, timestamp: "t" },
      ],
    };
  });
  render(
    <TooltipProvider>
      <DetailPage
        task={parent}
        tasks={[parent, ...children]}
        agents={agents}
        profiles={[]}
        onBack={vi.fn()}
        onOpen={vi.fn()}
        onChanged={async () => {}}
        onRetry={vi.fn()}
      />
    </TooltipProvider>,
  );
  await act(async () => {});
  fireEvent.click(
    screen.getByRole("button", {
      name: `查看步骤：${definition.steps[0].title}`,
    }),
  );
  await act(async () => {});
  expect(screen.getByText("message-workflow-child-0")).toBeInTheDocument();
  fireEvent.change(screen.getByRole("textbox", { name: "继续对话" }), {
    target: { value: "第一题草稿" },
  });
  fireEvent.click(
    screen.getByRole("button", {
      name: `查看步骤：${definition.steps[1].title}`,
    }),
  );
  await act(async () => {});
  expect(screen.getByRole("textbox", { name: "继续对话" })).toHaveValue("");
  fireEvent.change(screen.getByRole("textbox", { name: "继续对话" }), {
    target: { value: "第二题草稿" },
  });
  fireEvent.click(
    screen.getByRole("button", {
      name: `查看步骤：${definition.steps[0].title}`,
    }),
  );
  await act(async () => {});
  expect(screen.getByRole("textbox", { name: "继续对话" })).toHaveValue(
    "第一题草稿",
  );
  expect(
    screen.queryByText("message-workflow-child-1"),
  ).not.toBeInTheDocument();
  expect(screen.getAllByLabelText("对话消息")).toHaveLength(1);
});
it("releases inactive transcript views, preserves the draft and reloads recent detail on return", async () => {
  setup();
  const page = render(<Page />);
  await act(async () => {});
  expect(screen.getByText("持久化的历史消息")).toBeInTheDocument();
  fireEvent.change(screen.getByRole("textbox", { name: "继续对话" }), {
    target: { value: "还没发送\n第二行" },
  });
  page.rerender(<Page active={false} />);
  const reads = vi
    .mocked(call)
    .mock.calls.filter(([cmd]) => cmd === "get_detail").length;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(RESOURCE_IDLE_MS - 1);
  });
  expect(screen.getByText("持久化的历史消息")).toBeInTheDocument();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(screen.queryByLabelText("对话消息")).not.toBeInTheDocument();
  expect(
    vi.mocked(call).mock.calls.filter(([cmd]) => cmd === "get_detail"),
  ).toHaveLength(reads);
  page.rerender(<Page />);
  await act(async () => {});
  expect(screen.getByText("持久化的历史消息")).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "继续对话" })).toHaveValue(
    "还没发送\n第二行",
  );
  expect(
    vi
      .mocked(call)
      .mock.calls.filter(([cmd]) => cmd === "get_detail")
      .at(-1),
  ).toEqual(["get_detail", { id: task.id, recent: true }]);
});
it("keeps visible panes resident and cancels eviction on a quick tab switch", async () => {
  setup();
  const page = render(<Page />);
  await act(async () => {});
  page.rerender(<Page active={false} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(RESOURCE_IDLE_MS - 1);
  });
  page.rerender(<Page />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(RESOURCE_IDLE_MS + 1);
  });
  expect(screen.getByText("持久化的历史消息")).toBeInTheDocument();
});

it("pauses detail polling while the window is hidden and refreshes on return without losing the draft", async () => {
  setup();
  const visibility = vi.spyOn(document, "visibilityState", "get");
  visibility.mockReturnValue("visible");
  render(<Page />);
  await act(async () => {});
  fireEvent.change(screen.getByRole("textbox", { name: "继续对话" }), {
    target: { value: "窗口返回后继续写" },
  });
  act(() => {
    visibility.mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const detailReads = () =>
    vi.mocked(call).mock.calls.filter(([cmd]) => cmd === "get_detail").length;
  const reads = detailReads();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(detailReads()).toBe(reads);
  await act(async () => {
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(detailReads()).toBe(reads + 1);
  expect(screen.getByRole("textbox", { name: "继续对话" })).toHaveValue(
    "窗口返回后继续写",
  );
});

it("protects an in-progress historical message edit from background eviction", async () => {
  setup();
  const page = render(<Page />);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "编辑消息" }));
  await act(async () => {});
  fireEvent.change(screen.getByRole("textbox", { name: "消息内容" }), {
    target: { value: "编辑中的历史消息" },
  });
  page.rerender(<Page active={false} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(RESOURCE_IDLE_MS * 2);
  });
  page.rerender(<Page />);
  await act(async () => {});
  expect(screen.getByRole("textbox", { name: "消息内容" })).toHaveValue(
    "编辑中的历史消息",
  );
});

it("unmounts only the hidden terminal renderer without stopping its native task", async () => {
  setup();
  const terminal = { ...task, source: "terminal", status: "running" };
  const page = (active: boolean) => (
    <TooltipProvider>
      <DetailPage
        task={terminal}
        tasks={[terminal]}
        agents={agents}
        profiles={[]}
        active={active}
        onBack={vi.fn()}
        onOpen={vi.fn()}
        onChanged={async () => {}}
        onRetry={vi.fn()}
      />
    </TooltipProvider>
  );
  const view = render(page(true));
  // Settle the lazy import without advancing live polling timers.
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  expect(screen.getByLabelText("交互终端")).toBeInTheDocument();
  view.rerender(page(false));
  expect(screen.queryByLabelText("交互终端")).not.toBeInTheDocument();
  expect(vi.mocked(call).mock.calls.some(([cmd]) => cmd === "stop_task")).toBe(
    false,
  );
  view.rerender(page(true));
  await act(async () => {});
  expect(screen.getByLabelText("交互终端")).toBeInTheDocument();
});

it("stops background workflow polling and releases its graph until the tab returns", async () => {
  const { WorkflowRunPanel } =
    await import("@/components/workspace/WorkflowRun");
  const { newWorkflow } = await import("@/lib/workflows");
  setup();
  const definition = newWorkflow(agents);
  vi.mocked(call).mockResolvedValue({
    id: "workflow-memory",
    definition,
    project: "/repo",
    status: "completed",
    cursor: 0,
    steps: definition.steps.map(() => ({
      status: "completed",
      taskIds: [],
      output: "工作流结果",
      attempts: 0,
      repairs: 0,
    })),
    revision: 1,
    llmUsage: { input: 0, output: 0, cached: 0, known: false },
    pauseRequested: false,
    feedback: "",
    error: "",
  });
  const page = (active: boolean) => (
    <WorkflowRunPanel
      task={{ ...task, id: "workflow-memory", source: "workflow" }}
      tasks={[]}
      agents={agents}
      active={active}
      onOpen={vi.fn()}
      onChanged={async () => {}}
    />
  );
  const view = render(page(true));
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  expect(screen.getByLabelText("步骤详情")).toBeInTheDocument();
  view.rerender(page(false));
  const reads = vi.mocked(call).mock.calls.length;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(RESOURCE_IDLE_MS * 2);
  });
  expect(screen.queryByLabelText("步骤详情")).not.toBeInTheDocument();
  expect(call).toHaveBeenCalledTimes(reads);
  view.rerender(page(true));
  await act(async () => {});
  expect(screen.getByLabelText("步骤详情")).toBeInTheDocument();
});

it("loads an older page automatically at the top without requesting the full transcript", async () => {
  setup();
  vi.mocked(call).mockImplementation(async (command) => {
    if (command === "task_artifacts") return { files: [], truncated: false };
    if (command === "task_approvals") return [];
    if (command === "get_history_page")
      return {
        messages: [{ role: "user", text: "更早消息", timestamp: "old" }],
        history: { source: "log", offsets: [0] },
        before: 0,
      };
    return {
      task,
      revision: "tail",
      truncated: true,
      log: "",
      history: { source: "log", offsets: [100] },
      messages: [{ role: "user", text: "最近消息", timestamp: "new" }],
    };
  });
  render(<Page />);
  await act(async () => {});
  expect(screen.getByText("最近消息")).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "加载完整历史" }),
  ).not.toBeInTheDocument();
  const scroller = screen.getByLabelText("对话消息");
  Object.defineProperties(scroller, {
    scrollHeight: { configurable: true, value: 1000 },
    clientHeight: { configurable: true, value: 300 },
  });
  scroller.scrollTop = 0;
  fireEvent.scroll(scroller);
  await act(async () => {});
  expect(call).toHaveBeenCalledWith("get_history_page", {
    id: task.id,
    source: "log",
    before: 100,
  });
  expect(screen.getByText("更早消息")).toBeInTheDocument();
  expect(screen.getByText("最近消息")).toBeInTheDocument();
  expect(
    vi
      .mocked(call)
      .mock.calls.filter(([cmd]) => cmd === "get_detail")
      .every(([, args]) => args?.recent === true),
  ).toBe(true);
  fireEvent.scroll(scroller);
  await act(async () => {});
  expect(
    vi.mocked(call).mock.calls.filter(([cmd]) => cmd === "get_history_page"),
  ).toHaveLength(1);
});
