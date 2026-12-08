import { beforeEach, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NewTaskPage } from "@/pages/NewTask";
import { TooltipProvider } from "@/components/ui/tooltip";
import { demoSnapshot } from "@/lib/demo";
import { newTaskDraft } from "@/lib/newTask";
import { call } from "@/lib/api";
import type { TaskDraft } from "@/lib/permissions";
vi.mock("@/lib/api", () => ({
  desktop: true,
  call: vi.fn(),
  pickDirectory: vi.fn(),
}));

beforeEach(() => {
  localStorage.clear();
  vi.mocked(call).mockReset().mockResolvedValue({ configured: true });
});
function setup(patch: Partial<TaskDraft> = {}) {
  const onWorkflowCreate = vi.fn();
  const onCreated = vi.fn();
  const draft = {
    ...newTaskDraft(demoSnapshot, "/original/project"),
    ...patch,
  };
  const page = render(
    <TooltipProvider>
      <NewTaskPage
        snapshot={demoSnapshot}
        project="/original/project"
        draft={draft}
        onWorkflowCreate={onWorkflowCreate}
        onCreated={onCreated}
        onSettings={vi.fn()}
        onAgents={vi.fn()}
      />
    </TooltipProvider>,
  );
  return { user: userEvent.setup(), onWorkflowCreate, onCreated, ...page };
}

it("opens the existing editor directly with the latest prompt, agent and project", async () => {
  const agent = demoSnapshot.agents.filter((a) => a.available && !a.custom)[1];
  const { user, onWorkflowCreate, onCreated } = setup({ agent: agent.id });
  await user.type(
    screen.getByRole("textbox", { name: "任务内容" }),
    "修复文件预览",
  );
  await user.click(screen.getByRole("button", { name: "选择项目" }));
  await user.type(
    screen.getByRole("textbox", { name: "查找项目" }),
    "/selected/project{Enter}",
  );
  await user.click(screen.getByRole("button", { name: "Agent 协作" }));
  expect(
    screen.queryByRole("dialog", { name: "Agent 协作" }),
  ).not.toBeInTheDocument();
  expect(onWorkflowCreate).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      goal: "修复文件预览",
      defaultAgentId: agent.id,
    }),
    "/selected/project",
  );
  expect(onCreated).not.toHaveBeenCalled();
  expect(
    vi
      .mocked(call)
      .mock.calls.some(([name]) =>
        ["create_task", "start_workflow", "create_temporary_project"].includes(
          name,
        ),
      ),
  ).toBe(false);
});

it.each(["", "/app/temporary-projects/existing"])(
  "passes temporary project %s without allocating or starting anything",
  async (path) => {
    const { user, onWorkflowCreate } = setup({
      temporary: true,
      temporaryPath: path,
      dir: "",
      prompt: "共同分析",
    });
    await user.click(screen.getByRole("button", { name: "Agent 协作" }));
    expect(onWorkflowCreate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        goal: "共同分析",
      }),
      path,
    );
    expect(
      vi
        .mocked(call)
        .mock.calls.some(([name]) =>
          [
            "create_task",
            "start_workflow",
            "create_temporary_project",
          ].includes(name),
        ),
    ).toBe(false);
  },
);

it.each([{ mode: "terminal" }, { mode: "command" }, { deviceId: "peer" }])(
  "does not offer local collaboration for unsupported launch context %o",
  (patch) => {
    setup(patch);
    expect(
      screen.queryByRole("button", { name: "Agent 协作" }),
    ).not.toBeInTheDocument();
  },
);

it.each([
  { ephemeral: true },
  {
    attachments: [
      {
        id: "file",
        name: "brief.txt",
        path: "/staged/brief.txt",
        mime: "text/plain",
        size: 1,
        digest: "fixture",
      },
    ],
  },
])("prevents silently discarding unsupported draft inputs %o", (patch) => {
  setup(patch);
  const button = screen.getByRole("button", { name: "Agent 协作" });
  expect(button).toBeDisabled();
  expect(button).toHaveAttribute(
    "aria-description",
    expect.stringContaining("暂不支持"),
  );
});
