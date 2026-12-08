import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import App from "@/App";
import { demoSnapshot } from "@/lib/demo";
import {
  newWorkflow,
  workflowDraft,
  applyWorkflowTemplate,
  validateWorkflow,
} from "@/lib/workflows";
import { TaskSessionBar } from "@/components/workspace/TaskSessionBar";
import type { TranscriptItem } from "@/lib/transcript";

const agents = demoSnapshot.agents.filter(
  (agent) => agent.available && !agent.custom,
);
it("uses shared workflow templates and preserves the goal, assignments and collaboration settings", () => {
  const draft = workflowDraft(agents, "完成 UI 更新", agents[0].id, "界面更新");
  draft.collaboration = {
    enabled: true,
    preferences: [{ agentId: agents[0].id, responsibility: "实现" }],
  };
  const relay = applyWorkflowTemplate(draft, agents, "relay");
  expect(validateWorkflow(relay)).toBe("");
  expect(relay.goal).toBe(draft.goal);
  expect(relay.defaultAgentId).toBe(draft.defaultAgentId);
  expect(relay.collaboration).toEqual(draft.collaboration);
  expect(relay.name).toBe("界面更新");
  expect(relay.steps.map((step) => step.permission)).toEqual([
    "read-only",
    "workspace-write",
    "read-only",
  ]);
  const parallel = { ...newWorkflow(agents, "parallel"), goal: "检查" };
  expect(validateWorkflow(parallel)).toBe("");
  expect(parallel.steps).toHaveLength(4);
  expect(parallel.maxParallel).toBe(2);
});

it("routes the compact session controls to existing details and keeps child identities stable", async () => {
  const user = userEvent.setup();
  const timeline: TranscriptItem[] = [
    {
      kind: "tool",
      key: "plan",
      nested: [],
      tool: {
        callId: "p",
        name: "update_plan",
        input: {
          plan: [
            { step: "分析", status: "completed" },
            { step: "实现", status: "in_progress" },
          ],
        },
        output: null,
        state: "completed",
      },
    },
  ];
  const children = [0, 1, 2, 3].map((i) => ({
    ...demoSnapshot.tasks[0],
    id: `child-${i}`,
    title: `worker-${i}`,
    createdAt: new Date(i * 1000).toISOString(),
  }));
  const props = {
    timeline,
    changes: [],
    childTasks: children,
    summary: true,
    onPlan: vi.fn(),
    onChanges: vi.fn(),
    onChildren: vi.fn(),
    onChild: vi.fn(),
    onCollaborate: vi.fn(),
  };
  const view = render(<TaskSessionBar {...props} />);
  await user.click(screen.getByRole("button", { name: "计划 1/2" }));
  expect(props.onPlan).toHaveBeenCalledWith("plan");
  expect(
    screen.getAllByRole("button", { name: /^查看协作 Agent/ }),
  ).toHaveLength(3);
  view.rerender(
    <TaskSessionBar
      {...props}
      childTasks={[...children]
        .reverse()
        .map((child) => ({ ...child, updatedAt: new Date().toISOString() }))}
    />,
  );
  expect(
    screen
      .getAllByRole("button", { name: /^查看协作 Agent/ })
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual([
    "查看协作 Agent：worker-0",
    "查看协作 Agent：worker-1",
    "查看协作 Agent：worker-2",
  ]);
  await user.click(
    screen.getByRole("button", { name: "查看协作详情，共 4 个 Agent" }),
  );
  expect(props.onChildren).toHaveBeenCalledOnce();
});

it("opens a collaboration draft from a conversation in the same project without launching it", async () => {
  localStorage.setItem("oiagent-onboarded", "true");
  const user = userEvent.setup();
  render(<App />);
  await screen.findByRole("heading", { name: "当前任务" });
  await user.click(
    screen.getByRole("button", {
      name: "打开会话：检查 API 错误处理与重试逻辑",
    }),
  );
  await user.click(await screen.findByRole("button", { name: "Agent 协作" }));
  await screen.findByRole("heading", { name: "新建工作流" });
  expect(screen.getByRole("textbox", { name: "名称" })).toHaveValue(
    "检查 API 错误处理与重试逻辑",
  );
  expect(
    screen.getByRole("button", { name: "启动", exact: true }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("dialog", { name: "Agent 协作" }),
  ).not.toBeInTheDocument();
});

it("opens the existing workflow editor from a new task and restores the composer when navigating back", async () => {
  localStorage.clear();
  localStorage.setItem("oiagent-onboarded", "true");
  const user = userEvent.setup();
  render(<App />);
  await screen.findByRole("heading", { name: "当前任务" });
  await user.click(
    within(screen.getByRole("complementary", { name: "侧边导航" })).getByRole(
      "button",
      { name: /^新建任务/ },
    ),
  );
  await user.type(
    await screen.findByRole("textbox", { name: "任务内容" }),
    "实现协作入口",
  );
  await user.click(screen.getByRole("button", { name: "选择项目" }));
  await user.type(
    screen.getByRole("textbox", { name: "查找项目" }),
    "/workspace/collaboration{Enter}",
  );
  await user.click(screen.getByRole("button", { name: "Agent 协作" }));
  await screen.findByRole("heading", { name: "新建工作流" });
  expect(screen.getByRole("textbox", { name: "任务目标" })).toHaveValue(
    "实现协作入口",
  );
  expect(screen.getByRole("textbox", { name: "项目目录（可选）" })).toHaveValue(
    "/workspace/collaboration",
  );
  await user.click(screen.getByRole("button", { name: "返回上一页" }));
  expect(await screen.findByRole("textbox", { name: "任务内容" })).toHaveValue(
    "实现协作入口",
  );
  expect(screen.getByRole("button", { name: "选择项目" })).toHaveTextContent(
    "collaboration",
  );
});
