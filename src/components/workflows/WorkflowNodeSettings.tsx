import { Trash2, ChevronRight } from "lucide-react";
import { Choice, IconButton } from "@/components/workspace/shared";
import { Button } from "@/components/ui/button";
import { WorkflowAgentSettings } from "./WorkflowAgentSettings";
import { workflowConfigSummary } from "@/lib/workflowConfig";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  repairSource,
  downstreamSteps,
  stepNames,
  validateGraph,
  type WorkflowDefinition,
  type WorkflowStep,
} from "@/lib/workflows";
import type { Agent, ProviderProfile } from "@/lib/types";
export function WorkflowNodeSettings({
  definition,
  selected,
  agents,
  profiles,
  project = "",
  disabled,
  section,
  onSectionChange,
  onChange: update,
  onSelect: setSelectedId,
  onError: setError,
}: {
  definition: WorkflowDefinition;
  selected: WorkflowStep;
  agents: Agent[];
  profiles: ProviderProfile[];
  project?: string;
  disabled: boolean;
  section: string;
  onSectionChange: (section: string) => void;
  onChange: (patch: Partial<WorkflowDefinition>) => void;
  onSelect: (id: string) => void;
  onError: (message: string) => void;
}) {
  const index = definition.steps.findIndex((s) => s.id === selected.id);
  const agent = agents.find(
    (a) => a.id === (selected.agentId || definition.defaultAgentId),
  );
  const automatic =
    !!definition.collaboration?.enabled &&
    selected.kind === "agent" &&
    !selected.agentId;
  const inherited = definition.collaboration?.enabled
    ? definition.collaboration.preferences.find((p) => p.agentId === agent?.id)
    : agent?.id === definition.defaultAgentId
      ? definition.defaultConfig
      : undefined;
  const inheritLabel = definition.collaboration?.enabled
    ? "跟随协作配置"
    : agent?.id === definition.defaultAgentId
      ? "跟随工作流配置"
      : "沿用程序配置";
  function updateStep(patch: Partial<WorkflowStep>) {
    update({
      steps: definition.steps.map((s) =>
        s.id === selected.id ? { ...s, ...patch } : s,
      ),
    });
  }
  return (
    <fieldset
      disabled={disabled}
      className="flex min-h-0 min-w-0 flex-1 flex-col disabled:opacity-70"
      aria-label="步骤设置"
    >
      <div className="shrink-0 px-4 pt-4">
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <Choice
              className="w-full min-w-0"
              label="选中节点"
              value={selected.id}
              onChange={setSelectedId}
              options={definition.steps.map((s) => ({
                value: s.id,
                label: s.title || "未命名节点",
              }))}
            />
          </div>
          <IconButton
            label="删除步骤"
            disabled={definition.steps.length <= 1}
            onClick={() => {
              const steps = definition.steps.filter(
                (s) => s.id !== selected.id,
              );
              update({
                steps,
                edges: definition.edges!.filter(
                  (e) => e.source !== selected.id && e.target !== selected.id,
                ),
              });
              setSelectedId(steps[Math.min(index, steps.length - 1)]?.id);
            }}
          >
            <Trash2 />
          </IconButton>
        </div>
      </div>
      <Tabs
        value={section}
        onValueChange={onSectionChange}
        className="min-h-0 flex-1 gap-0"
      >
        <TabsList variant="line" className="mx-4 my-2 shrink-0">
          <TabsTrigger value="content">内容</TabsTrigger>
          {(selected.kind === "agent" || selected.kind === "review") && (
            <TabsTrigger value="execution">执行</TabsTrigger>
          )}
          <TabsTrigger value="connections">连接</TabsTrigger>
        </TabsList>
        <TabsContent
          value="content"
          className="min-h-0 space-y-4 overflow-y-auto overscroll-contain p-4"
        >
          <div className="grid gap-4">
            <div className="space-y-2">
              <Label htmlFor="workflow-step-name">步骤名称</Label>
              <Input
                id="workflow-step-name"
                value={selected.title}
                onChange={(e) => updateStep({ title: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label>类型</Label>
              <Choice
                className="w-full min-w-0"
                label="步骤类型"
                value={selected.kind}
                onChange={(kind) =>
                  update({
                    steps: definition.steps.map((s) =>
                      s.id === selected.id
                        ? {
                            ...s,
                            kind: kind as WorkflowStep["kind"],
                            permissionMode: null,
                            maxRepairs: 0,
                            unlimitedRepairs: false,
                            repairTargetId: null,
                            reviewMode: kind === "review" ? "agent" : undefined,
                            permission:
                              kind === "review" ? "read-only" : s.permission,
                          }
                        : s,
                    ),
                    edges: definition.edges!.filter(
                      (e) =>
                        e.source !== selected.id ||
                        (selected.kind !== "condition" && kind !== "condition"),
                    ),
                  })
                }
                options={Object.entries(stepNames).map(([value, label]) => ({
                  value,
                  label,
                }))}
              />
            </div>
          </div>
          {(selected.kind === "agent" || selected.reviewMode === "agent") && (
            <Button
              variant="outline"
              className="h-auto w-full justify-between gap-3 py-3 text-left font-normal"
              onClick={() => onSectionChange("execution")}
            >
              <span className="min-w-0">
                <span className="block truncate text-sm">
                  {automatic ? "按协作分工派发" : agent?.name || "选择 Agent"}
                </span>
                <span className="mt-1 block truncate text-xs text-muted-foreground">
                  {automatic
                    ? "使用所派发 Agent 的配置"
                    : workflowConfigSummary(
                        {
                          ...inherited,
                          ...selected,
                          model: selected.model || inherited?.model,
                          providerId:
                            selected.providerId || inherited?.providerId,
                          modelOptions:
                            selected.modelOptions ?? inherited?.modelOptions,
                          permissionMode:
                            selected.permissionMode ||
                            (selected.permission === "read-only"
                              ? "read-only"
                              : inherited?.permissionMode),
                        },
                        agent,
                        profiles,
                      )}
                </span>
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </Button>
          )}
          <div className="space-y-2">
            <Label htmlFor="workflow-step-prompt">
              {selected.kind === "agent"
                ? "任务内容"
                : selected.kind === "approval"
                  ? "需要确认的事项"
                  : selected.kind === "condition"
                    ? "判断条件（是 / 否）"
                    : "验收 Prompt"}
            </Label>
            <Textarea
              id="workflow-step-prompt"
              className="h-48 min-h-32 max-h-80 resize-y field-sizing-fixed"
              value={selected.prompt}
              onChange={(e) => updateStep({ prompt: e.target.value })}
            />
            <p className="text-xs leading-5 text-muted-foreground">
              {selected.kind === "agent"
                ? "执行时会附带任务目标、前序步骤结果和用户补充。"
                : selected.kind === "approval"
                  ? "此路径等待人工确认，其他独立路径继续执行。"
                  : selected.kind === "condition"
                    ? "LLM 根据前置结果判断条件，选择“是”或“否”路径。证据不足时暂停，不猜测。"
                    : selected.reviewMode === "agent"
                      ? "Agent 独立核验，通过后继续；不通过时按返工设置处理。"
                      : "LLM 对照前序输出验收，不读取文件或执行测试。"}
            </p>
          </div>
        </TabsContent>
        <TabsContent
          value="execution"
          className="min-h-0 space-y-4 overflow-y-auto overscroll-contain p-4"
        >
          {selected.kind === "review" && (
            <div className="space-y-2">
              <Label>验收方式</Label>
              <Choice
                className="w-full"
                label="验收方式"
                value={selected.reviewMode || "llm"}
                onChange={(value) =>
                  updateStep({
                    reviewMode: value as "agent" | "llm",
                    permission: "read-only",
                    permissionMode: null,
                  })
                }
                options={[
                  { value: "agent", label: "Agent 验收" },
                  { value: "llm", label: "内置 LLM 检查" },
                ]}
              />
            </div>
          )}
          {(selected.kind === "agent" || selected.reviewMode === "agent") && (
            <>
              <div className="grid gap-4">
                <div className="space-y-2">
                  <Label>Agent 程序</Label>
                  <Choice
                    className="w-full min-w-0"
                    label="步骤 Agent"
                    value={selected.agentId || "inherit"}
                    onChange={(agentId) =>
                      updateStep({
                        agentId: agentId === "inherit" ? "" : agentId,
                        model: "",
                        providerId: null,
                        modelOptions: null,
                        permissionMode: null,
                      })
                    }
                    options={[
                      {
                        value: "inherit",
                        label:
                          definition.collaboration?.enabled &&
                          selected.kind === "agent"
                            ? "按协作偏好派发"
                            : "使用工作流默认 Agent",
                      },
                      ...agents
                        .filter(
                          (a) =>
                            !definition.collaboration?.enabled ||
                            definition.collaboration.preferences.some(
                              (p) => p.agentId === a.id,
                            ),
                        )
                        .map((a) => ({
                          value: a.id,
                          label: a.name,
                        })),
                      ...(!agents.some((a) => a.id === selected.agentId) &&
                      selected.agentId
                        ? [
                            {
                              value: selected.agentId,
                              label: `${selected.agentId}（不可用）`,
                            },
                          ]
                        : []),
                    ]}
                  />
                </div>
              </div>
              {automatic ? (
                <div className="space-y-2">
                  <Label>任务权限</Label>
                  <Choice
                    className="w-full"
                    label="步骤执行权限"
                    value={selected.permission}
                    onChange={(permission) => updateStep({ permission })}
                    options={[
                      { value: "read-only", label: "只读 / 计划" },
                      {
                        value: "workspace-write",
                        label: "允许写入 · 使用协作配置",
                      },
                    ]}
                  />
                  <p className="text-xs leading-5 text-muted-foreground">
                    模型、思考深度和 API 跟随所派发 Agent 的配置。选择固定 Agent
                    可单独设置。
                  </p>
                </div>
              ) : (
                agent && (
                  <WorkflowAgentSettings
                    agent={agent}
                    project={project}
                    profiles={profiles}
                    value={selected}
                    inherited={inherited}
                    inheritLabel={inheritLabel}
                    scope={selected.permission}
                    readOnly={selected.kind === "review"}
                    disabled={disabled}
                    onChange={updateStep}
                  />
                )
              )}
              <details className="space-y-3 border-t pt-4 text-sm">
                <summary className="cursor-pointer text-muted-foreground">
                  执行时限
                </summary>
                <div className="space-y-2">
                  <Label htmlFor="workflow-step-timeout">
                    最长执行时间（分钟）
                  </Label>
                  <Input
                    id="workflow-step-timeout"
                    type="number"
                    min={1}
                    max={4294967295}
                    step={1}
                    placeholder="不限制"
                    value={selected.executionTimeoutMinutes ?? ""}
                    onChange={(e) =>
                      updateStep({
                        executionTimeoutMinutes:
                          e.target.value === "" ? null : Number(e.target.value),
                      })
                    }
                  />
                </div>
              </details>
            </>
          )}
          {selected.kind === "review" && (
            <div className="space-y-4 border-t pt-4">
              <div className="space-y-2">
                <Label>返工目标</Label>
                <Choice
                  className="w-full"
                  label="返工目标"
                  value={selected.repairTargetId || "previous"}
                  onChange={(id) =>
                    updateStep({
                      repairTargetId: id === "previous" ? null : id,
                    })
                  }
                  options={[
                    { value: "previous", label: "紧邻的前序 Agent" },
                    ...definition.steps
                      .filter(
                        (s) =>
                          s.kind === "agent" &&
                          downstreamSteps(definition, s.id).has(selected.id),
                      )
                      .map((s) => ({ value: s.id, label: s.title })),
                  ]}
                />
              </div>
              <div className="space-y-2">
                <Label>检查未通过时</Label>
                <Choice
                  className="w-full"
                  label="检查失败处理"
                  value={
                    selected.unlimitedRepairs
                      ? "unlimited"
                      : String(selected.maxRepairs)
                  }
                  onChange={(value) =>
                    updateStep({
                      unlimitedRepairs: value === "unlimited",
                      maxRepairs: value === "unlimited" ? 0 : Number(value),
                    })
                  }
                  options={[
                    { value: "0", label: "暂停，等待处理" },
                    ...(repairSource(definition, selected.id)
                      ? [
                          ...[...new Set([1, 2, 3, 5, 10, selected.maxRepairs])]
                            .filter((n) => n > 0)
                            .sort((a, b) => a - b)
                            .map((n) => ({
                              value: String(n),
                              label: `自动返工，最多 ${n} 次`,
                            })),
                          { value: "unlimited", label: "自动返工，无限次" },
                        ]
                      : []),
                  ]}
                />
              </div>
              <p className="text-xs leading-5 text-muted-foreground">
                接续原会话，重跑受影响的后续节点；人工确认需重新确认。可随时暂停或停止。
              </p>
            </div>
          )}
        </TabsContent>
        <TabsContent
          value="connections"
          className="min-h-0 overflow-y-auto overscroll-contain p-4"
        >
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">连接到下一节点</p>
            {definition
              .edges!.filter((e) => e.source === selected.id)
              .map((edge) => (
                <div key={edge.id} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-xs">
                    {edge.branch
                      ? `${edge.branch === "true" ? "是" : "否"} → `
                      : "→ "}
                    {definition.steps.find((s) => s.id === edge.target)?.title}
                  </span>
                  <IconButton
                    label={`删除到${definition.steps.find((s) => s.id === edge.target)?.title}的连线`}
                    onClick={() =>
                      update({
                        edges: definition.edges!.filter(
                          (e) => e.id !== edge.id,
                        ),
                      })
                    }
                  >
                    <Trash2 />
                  </IconButton>
                </div>
              ))}
            {(selected.kind === "condition"
              ? (["true", "false"] as const)
              : [undefined]
            ).map((branch) => (
              <Choice
                className="w-full min-w-0"
                key={branch || "next"}
                label={
                  branch
                    ? `连接“${branch === "true" ? "是" : "否"}”分支`
                    : "连接下一节点"
                }
                value="choose"
                options={[
                  {
                    value: "choose",
                    label: branch
                      ? `“${branch === "true" ? "是" : "否"}”分支连接到…`
                      : "选择下一节点…",
                  },
                  ...definition.steps
                    .filter(
                      (s) =>
                        s.id !== selected.id &&
                        !definition.edges!.some(
                          (e) =>
                            e.source === selected.id &&
                            e.target === s.id &&
                            e.branch === branch,
                        ),
                    )
                    .map((s) => ({ value: s.id, label: s.title })),
                ]}
                onChange={(target) => {
                  if (target === "choose") return;
                  const edges = [
                    ...definition.edges!,
                    {
                      id: crypto.randomUUID(),
                      source: selected.id,
                      target,
                      branch,
                    },
                  ];
                  const message = validateGraph({ ...definition, edges });
                  if (message.includes("循环")) {
                    setError(message);
                    return;
                  }
                  setError("");
                  update({ edges });
                }}
              />
            ))}
          </div>
        </TabsContent>
      </Tabs>
    </fieldset>
  );
}
