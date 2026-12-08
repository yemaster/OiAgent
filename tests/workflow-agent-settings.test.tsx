import { useState } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WorkflowNodeSettings } from "@/components/workflows/WorkflowNodeSettings";
import { WorkflowAgentSettings } from "@/components/workflows/WorkflowAgentSettings";
import { CollaborationSettings } from "@/components/workflows/CollaborationSettings";
import { useAgentModels } from "@/hooks/useAgentModels";
import { demoSnapshot } from "@/lib/demo";
import {
  newWorkflow,
  validateWorkflow,
  type WorkflowAgentConfig,
  type WorkflowCollaboration,
  type WorkflowDefinition,
} from "@/lib/workflows";
import { applyModelOptions, readModelOptions } from "@/lib/modelOptions";

vi.mock("@/hooks/useAgentModels", () => ({ useAgentModels: vi.fn() }));
const agents = ["codex", "claude", "qodercn"].map((kind) => ({
  ...demoSnapshot.agents[0],
  id: kind,
  kind,
  name: kind,
  available: true,
  custom: false,
}));
beforeEach(() => {
  vi.mocked(useAgentModels)
    .mockReset()
    .mockReturnValue({
      catalog: {
        models: [
          {
            value: "native-model",
            label: "Native model",
            efforts: ["high", "low"],
            serviceTiers: [{ value: "priority", label: "Fast" }],
            contextWindows: [200000, 1000000],
          },
        ],
        defaultModel: "native-model",
        defaultEffort: "low",
        defaultServiceTier: "",
      },
      error: undefined,
      loading: false,
      refresh: vi.fn(),
    });
});

it("saves Claude model, reasoning and Auto on a node, and resets incompatible settings when changing agents", async () => {
  const initial = newWorkflow(agents);
  initial.steps[0].agentId = "claude";
  let latest: WorkflowDefinition = initial;
  function Settings() {
    const [definition, setDefinition] = useState(initial);
    return (
      <TooltipProvider>
        <WorkflowNodeSettings
          definition={definition}
          selected={definition.steps[0]}
          agents={agents}
          profiles={[]}
          disabled={false}
          section="execution"
          onSectionChange={vi.fn()}
          onSelect={vi.fn()}
          onError={vi.fn()}
          onChange={(patch) => {
            latest = { ...definition, ...patch };
            setDefinition(latest);
          }}
        />
      </TooltipProvider>
    );
  }
  const user = userEvent.setup();
  render(<Settings />);
  await user.type(
    screen.getByRole("textbox", { name: "模型", exact: true }),
    "sonnet",
  );
  await user.click(screen.getByRole("combobox", { name: "思考深度" }));
  await user.click(screen.getByRole("option", { name: "高", exact: true }));
  await user.click(screen.getByRole("combobox", { name: "步骤执行权限" }));
  await user.click(screen.getByRole("option", { name: "Auto · 自动审查操作" }));
  expect(latest.steps[0]).toMatchObject({
    agentId: "claude",
    model: "sonnet",
    modelOptions: { effort: "high" },
    permission: "workspace-write",
    permissionMode: "auto",
  });
  await user.click(screen.getByRole("combobox", { name: "步骤 Agent" }));
  await user.click(screen.getByRole("option", { name: "codex", exact: true }));
  expect(latest.steps[0]).toMatchObject({
    agentId: "codex",
    model: "",
    providerId: null,
    modelOptions: null,
    permissionMode: null,
  });
});

it("keeps dispatch settings per Agent and only mounts the expanded configuration", async () => {
  let latest: WorkflowCollaboration;
  function Settings() {
    const [value, setValue] = useState<WorkflowCollaboration>({
      enabled: true,
      preferences: [
        { agentId: "codex", responsibility: "实现" },
        { agentId: "qodercn", responsibility: "测试" },
      ],
    });
    return (
      <TooltipProvider>
        <CollaborationSettings
          agents={agents}
          value={value}
          onChange={(next) => {
            latest = next;
            setValue(next);
          }}
        />
      </TooltipProvider>
    );
  }
  const user = userEvent.setup();
  render(<Settings />);
  expect(useAgentModels).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "配置 codex" }));
  await user.click(screen.getByRole("combobox", { name: "思考深度" }));
  await user.click(screen.getByRole("option", { name: "高", exact: true }));
  expect(latest!.preferences[0].modelOptions?.effort).toBe("high");
  await user.click(screen.getByRole("button", { name: "配置 qodercn" }));
  expect(screen.queryByLabelText("codex 执行配置")).not.toBeInTheDocument();
  await user.click(screen.getByRole("combobox", { name: "默认权限模式" }));
  await user.click(screen.getByRole("option", { name: "Auto · 自动审查操作" }));
  expect(latest!.preferences[1].permissionMode).toBe("auto");
  expect(latest!.preferences[0].modelOptions?.effort).toBe("high");
  await user.click(screen.getByRole("switch", { name: "动态协作" }));
  expect(latest!.enabled).toBe(false);
  expect(latest!.preferences[1].permissionMode).toBe("auto");
});

it("supports native speed and context choices and leaves acceptance permission read-only", async () => {
  let latest: WorkflowAgentConfig = {};
  function Settings() {
    const [value, setValue] = useState<WorkflowAgentConfig>({});
    return (
      <WorkflowAgentSettings
        agent={agents[0]}
        profiles={[]}
        scope="read-only"
        readOnly
        value={value}
        onChange={(patch) => {
          latest = { ...value, ...patch };
          setValue(latest);
        }}
      />
    );
  }
  const user = userEvent.setup();
  render(<Settings />);
  expect(screen.getByRole("combobox", { name: "步骤执行权限" })).toBeDisabled();
  await user.click(screen.getByText("更多模型参数", { selector: "summary" }));
  await user.click(screen.getByRole("combobox", { name: "模型速度" }));
  await user.click(screen.getByRole("option", { name: "Fast" }));
  expect(latest.modelOptions?.serviceTier).toBe("priority");
  expect(
    screen.getByRole("combobox", { name: "步骤执行权限" }),
  ).toHaveTextContent("只读沙箱");
});

it("round trips Claude effort without touching unrelated arguments and rejects ambiguous dynamic node overrides", () => {
  const options = { effort: "high", serviceTier: "" };
  expect(
    applyModelOptions("claude", ["--effort=low", "--debug"], options),
  ).toEqual(["--debug", "--effort", "high"]);
  expect(readModelOptions("claude", ["--effort", "high"])).toEqual(options);
  const def = newWorkflow(agents);
  def.name = "test";
  def.goal = "test";
  def.steps[0].prompt = "test";
  def.collaboration = {
    enabled: true,
    preferences: [{ agentId: "codex", responsibility: "" }],
  };
  def.steps[0].modelOptions = options;
  expect(validateWorkflow(def)).toContain("先指定 Agent");
});
