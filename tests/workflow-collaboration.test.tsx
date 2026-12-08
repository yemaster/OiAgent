import { useState } from "react";
import { expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CollaborationSettings } from "@/components/workflows/CollaborationSettings";
import { CollaborationBoard } from "@/components/workflows/CollaborationBoard";
import { TooltipProvider } from "@/components/ui/tooltip";
import { demoSnapshot } from "@/lib/demo";
import { call } from "@/lib/api";
import {
  newWorkflow,
  validateWorkflow,
  type WorkflowCollaboration,
  type WorkflowRun,
} from "@/lib/workflows";
vi.mock("@/lib/api", () => ({ call: vi.fn(), desktop: false }));
const agents = ["codex", "claude", "qodercn"].map((kind) => ({
  ...demoSnapshot.agents[0],
  id: kind,
  kind,
  name: kind,
  available: true,
  custom: false,
}));

it("enables collaboration with explicit agent preferences and preserves them when toggled off", async () => {
  const user = userEvent.setup();
  let last: WorkflowCollaboration | undefined;
  function Settings() {
    const [value, setValue] = useState<WorkflowCollaboration>();
    return (
      <TooltipProvider>
        <CollaborationSettings
          value={value}
          agents={agents}
          initialAgentIds={["codex"]}
          onChange={(next) => {
            last = next;
            setValue(next);
          }}
        />
      </TooltipProvider>
    );
  }
  render(<Settings />);
  await user.click(screen.getByRole("switch", { name: "动态协作" }));
  await user.type(
    screen.getByRole("textbox", { name: "codex 分工偏好" }),
    "代码实现",
  );
  await user.click(screen.getByRole("button", { name: "添加 Agent" }));
  await user.type(
    screen.getByRole("textbox", { name: "claude 分工偏好" }),
    "独立审查",
  );
  expect(last?.preferences).toEqual([
    { agentId: "codex", responsibility: "代码实现" },
    { agentId: "claude", responsibility: "独立审查" },
  ]);
  await user.click(screen.getByRole("switch", { name: "动态协作" }));
  expect(last?.enabled).toBe(false);
  await user.click(screen.getByRole("switch", { name: "动态协作" }));
  expect(screen.getByRole("textbox", { name: "claude 分工偏好" })).toHaveValue(
    "独立审查",
  );
});
it("requires agent preferences and rejects overrides outside the selected team", () => {
  const definition = newWorkflow(agents);
  definition.name = "workflow";
  definition.goal = "goal";
  definition.steps[0].prompt = "task";
  definition.collaboration = { enabled: true, preferences: [] };
  expect(validateWorkflow(definition)).toContain("协作 Agent");
  definition.collaboration.preferences = [
    { agentId: "codex", responsibility: "" },
  ];
  definition.defaultAgentId = "";
  expect(validateWorkflow(definition)).toBe("");
  definition.steps[0].agentId = "claude";
  expect(validateWorkflow(definition)).toContain("加入协作 Agent 列表");
});
function run(): WorkflowRun {
  const definition = newWorkflow(agents);
  definition.collaboration = {
    enabled: true,
    preferences: [{ agentId: "codex", responsibility: "实现" }],
  };
  return {
    id: "run",
    definition,
    project: "/tmp",
    status: "running",
    cursor: 0,
    steps: [],
    pauseRequested: false,
    error: "",
    feedback: "",
    revision: 1,
    createdAt: "",
    updatedAt: "",
    llmUsage: { input: 0, output: 0, cached: 0, known: false },
    collaboration: {
      notes: [],
      requests: [],
      history: [],
      planning: false,
      error: "",
    },
  };
}
it("publishes attributed notes without replacing the draft on a failed save, and opens author tasks", async () => {
  const user = userEvent.setup();
  const value = run();
  const onChange = vi.fn();
  const onOpen = vi.fn();
  const child = { ...demoSnapshot.tasks[0], id: "child" };
  value.collaboration!.notes = [
    {
      id: "note",
      title: "发现",
      content: "已定位问题",
      author: "分析",
      taskId: child.id,
      createdAt: new Date().toISOString(),
    },
  ];
  vi.mocked(call)
    .mockRejectedValueOnce(new Error("保存失败"))
    .mockResolvedValueOnce({ ...value, revision: 2 });
  render(
    <TooltipProvider>
      <CollaborationBoard
        run={value}
        mode="whiteboard"
        tasks={[child]}
        onOpen={onOpen}
        onChange={onChange}
      />
    </TooltipProvider>,
  );
  await user.click(screen.getByRole("button", { name: "分析" }));
  expect(onOpen).toHaveBeenCalledWith(child);
  await user.type(
    screen.getByRole("textbox", { name: "白板标题" }),
    "测试结果",
  );
  await user.type(
    screen.getByRole("textbox", { name: "共享信息" }),
    "检查通过",
  );
  await user.click(screen.getByRole("button", { name: "发布到白板" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("保存失败");
  expect(screen.getByRole("textbox", { name: "共享信息" })).toHaveValue(
    "检查通过",
  );
  const firstKey = vi.mocked(call).mock.calls.at(-1)![1]!.key;
  await user.click(screen.getByRole("button", { name: "发布到白板" }));
  await waitFor(() => expect(onChange).toHaveBeenCalled());
  expect(vi.mocked(call).mock.calls.at(-1)![1]).toMatchObject({
    key: firstKey,
    adjustment: false,
    id: "run",
    title: "测试结果",
    content: "检查通过",
  });
  expect(screen.getByRole("textbox", { name: "共享信息" })).toHaveValue("");
});
it("displays pending adjustments and dispatch changes, and prevents edits after completion", () => {
  const value = run();
  value.status = "completed";
  value.collaboration!.history = [
    {
      id: "history",
      summary: "补充验证",
      changes: ["新增：检查边界"],
      createdAt: new Date().toISOString(),
    },
  ];
  render(
    <CollaborationBoard
      run={value}
      mode="dispatch"
      tasks={[]}
      onOpen={vi.fn()}
      onChange={vi.fn()}
    />,
  );
  expect(screen.getByText("补充验证")).toBeVisible();
  expect(screen.getByText("新增：检查边界")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "请求调整" }),
  ).not.toBeInTheDocument();
});

it("selects a Claude API profile and retains it when dynamic collaboration is toggled", async () => {
  const user = userEvent.setup();
  let latest: WorkflowCollaboration | undefined;
  const profile = {
    id: "api",
    name: "团队 API",
    baseUrl: "https://fixture.invalid",
    authType: "auth_token" as const,
    defaultModel: "",
    haikuModel: "",
    sonnetModel: "",
    opusModel: "",
    fableModel: "",
    hasKey: false,
  };
  function Settings() {
    const [value, setValue] = useState<WorkflowCollaboration>({
      enabled: true,
      preferences: [{ agentId: "claude", responsibility: "验收" }],
    });
    return (
      <TooltipProvider>
        <CollaborationSettings
          agents={agents}
          profiles={[profile]}
          value={value}
          onChange={(next) => {
            latest = next;
            setValue(next);
          }}
        />
      </TooltipProvider>
    );
  }
  render(<Settings />);
  await user.click(screen.getByRole("button", { name: "配置 claude" }));
  await user.click(screen.getByRole("combobox", { name: "claude API 配置" }));
  await user.click(screen.getByRole("option", { name: "团队 API" }));
  expect(latest?.preferences[0].providerId).toBe("api");
  await user.click(screen.getByRole("switch", { name: "动态协作" }));
  await user.click(screen.getByRole("switch", { name: "动态协作" }));
  expect(
    screen.getByRole("combobox", { name: "claude API 配置" }),
  ).toHaveTextContent("团队 API");
  await user.click(screen.getByRole("combobox", { name: "协作 Agent 1" }));
  await user.click(screen.getByRole("option", { name: "codex", exact: true }));
  expect(latest?.preferences[0].providerId).toBeNull();
});
