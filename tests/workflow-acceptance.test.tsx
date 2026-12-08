import { useState } from "react";
import { expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkflowNodeSettings } from "@/components/workflows/WorkflowNodeSettings";
import { TooltipProvider } from "@/components/ui/tooltip";
import { demoSnapshot } from "@/lib/demo";
import {
  newWorkflow,
  newStep,
  validateWorkflow,
  repairSource,
  type WorkflowDefinition,
} from "@/lib/workflows";

it("configures independent Agent prompts, an ancestor repair target and unlimited rework", async () => {
  const agents = demoSnapshot.agents.filter((a) => a.available && !a.custom);
  const initial = { ...newWorkflow(agents, "acceptance"), goal: "更新代码" };
  const between = { ...newStep(), prompt: "检查文件", title: "检查文件" };
  initial.steps.splice(1, 0, between);
  initial.edges = [
    { id: "a", source: initial.steps[0].id, target: between.id },
    { id: "b", source: between.id, target: initial.steps[2].id },
  ];
  let latest: WorkflowDefinition = initial;
  function Settings() {
    const [value, setValue] = useState(initial);
    const [section, setSection] = useState("execution");
    return (
      <TooltipProvider>
        <WorkflowNodeSettings
          definition={value}
          selected={value.steps[2]}
          agents={agents}
          profiles={[]}
          disabled={false}
          section={section}
          onSectionChange={setSection}
          onChange={(patch) => {
            latest = { ...value, ...patch };
            setValue(latest);
          }}
          onSelect={vi.fn()}
          onError={vi.fn()}
        />
      </TooltipProvider>
    );
  }
  const user = userEvent.setup();
  render(<Settings />);
  expect(screen.getByRole("combobox", { name: "验收方式" })).toHaveTextContent(
    "Agent 验收",
  );
  expect(screen.getByRole("combobox", { name: "返工目标" })).toHaveTextContent(
    "Agent A · 实现",
  );
  await user.click(screen.getByRole("combobox", { name: "步骤 Agent" }));
  await user.click(
    screen.getByRole("option", { name: agents[1].name, exact: true }),
  );
  await user.click(screen.getByRole("combobox", { name: "检查失败处理" }));
  await user.click(screen.getByRole("option", { name: "自动返工，无限次" }));
  expect(latest.steps[2]).toMatchObject({
    agentId: agents[1].id,
    unlimitedRepairs: true,
    maxRepairs: 0,
    permission: "read-only",
  });
  expect(validateWorkflow(latest)).toBe("");
  expect(repairSource(latest, latest.steps[2].id)?.id).toBe(latest.steps[0].id);
  await user.click(screen.getByRole("tab", { name: "内容" }));
  await user.clear(screen.getByRole("textbox", { name: "验收 Prompt" }));
  await user.type(
    screen.getByRole("textbox", { name: "验收 Prompt" }),
    "验证边界情况",
  );
  expect(latest.steps[0].prompt).toBe(initial.steps[0].prompt);
  expect(latest.steps[2].prompt).toBe("验证边界情况");
  expect(
    validateWorkflow({
      ...latest,
      steps: latest.steps.map((s, i) =>
        i === 2 ? { ...s, repairTargetId: "missing" } : s,
      ),
    }),
  ).toContain("返工目标");
});
