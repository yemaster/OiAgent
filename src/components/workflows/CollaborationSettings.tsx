import { useState } from "react";
import { Plus, X, ChevronDown } from "lucide-react";
import { WorkflowAgentSettings } from "./WorkflowAgentSettings";
import { workflowConfigSummary } from "@/lib/workflowConfig";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { AgentIcon, Choice, IconButton } from "@/components/workspace/shared";
import {
  supportsCollaboration,
  type WorkflowCollaboration,
} from "@/lib/workflows";
import type { Agent, ProviderProfile } from "@/lib/types";

export function CollaborationSettings({
  value,
  agents,
  profiles = [],
  project = "",
  initialAgentIds = [],
  onChange,
}: {
  value?: WorkflowCollaboration;
  agents: Agent[];
  profiles?: ProviderProfile[];
  project?: string;
  initialAgentIds?: string[];
  onChange: (value: WorkflowCollaboration) => void;
}) {
  const [expanded, setExpanded] = useState("");
  const available = agents.filter(supportsCollaboration);
  const preferences = value?.preferences ?? [];
  function update(next: WorkflowCollaboration["preferences"]) {
    onChange({ enabled: true, preferences: next });
  }
  return (
    <section aria-label="动态协作设置" className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-medium" id="workflow-dynamic-label">
          动态协作
        </span>
        <Switch
          aria-labelledby="workflow-dynamic-label"
          checked={value?.enabled ?? false}
          onCheckedChange={(enabled) => {
            const selected = [...new Set(initialAgentIds)].filter((id) =>
              available.some((a) => a.id === id),
            );
            onChange({
              enabled,
              preferences: preferences.length
                ? preferences
                : (selected.length
                    ? selected
                    : available.slice(0, 1).map((a) => a.id)
                  ).map((agentId) => ({ agentId, responsibility: "" })),
            });
          }}
        />
      </div>
      {value?.enabled && (
        <div className="space-y-3">
          <p className="text-xs leading-5 text-muted-foreground">
            按任务进展派发给以下 Agent，固定节点保持原分工。
          </p>
          <div className="space-y-3" aria-label="协作 Agent 偏好">
            {preferences.map((pref, index) => {
              const agent = agents.find((a) => a.id === pref.agentId);
              return (
                <div
                  key={pref.agentId}
                  className="space-y-3 rounded-lg border bg-background p-3"
                >
                  <div className="flex items-center gap-2">
                    {agent && (
                      <AgentIcon
                        kind={agent.kind}
                        className="size-4 shrink-0"
                      />
                    )}
                    <Choice
                      label={`协作 Agent ${index + 1}`}
                      className="h-8 min-w-0 flex-1"
                      value={pref.agentId}
                      options={[
                        ...available
                          .filter(
                            (a) =>
                              a.id === pref.agentId ||
                              !preferences.some((p) => p.agentId === a.id),
                          )
                          .map((a) => ({ value: a.id, label: a.name })),
                        ...(!available.some((a) => a.id === pref.agentId)
                          ? [
                              {
                                value: pref.agentId,
                                label: `${agent?.name ?? pref.agentId}（不可用）`,
                              },
                            ]
                          : []),
                      ]}
                      onChange={(agentId) =>
                        update(
                          preferences.map((p, i) =>
                            i === index
                              ? {
                                  agentId,
                                  responsibility: p.responsibility,
                                  providerId: null,
                                }
                              : p,
                          ),
                        )
                      }
                    />
                    <IconButton
                      label={`移除 ${agent?.name ?? pref.agentId}`}
                      onClick={() =>
                        update(preferences.filter((_, i) => i !== index))
                      }
                    >
                      <X />
                    </IconButton>
                  </div>
                  <Input
                    aria-label={`${agent?.name ?? pref.agentId} 分工偏好`}
                    className="h-8 text-xs"
                    maxLength={1000}
                    placeholder="负责什么，例如：算法实现、独立验收"
                    value={pref.responsibility}
                    onChange={(e) =>
                      update(
                        preferences.map((p, i) =>
                          i === index
                            ? { ...p, responsibility: e.target.value }
                            : p,
                        ),
                      )
                    }
                  />
                  {agent && (
                    <>
                      <button
                        type="button"
                        className="flex w-full cursor-pointer items-center gap-2 text-left text-xs text-muted-foreground hover:text-foreground"
                        aria-label={`配置 ${agent.name}`}
                        aria-expanded={expanded === pref.agentId}
                        onClick={() =>
                          setExpanded(
                            expanded === pref.agentId ? "" : pref.agentId,
                          )
                        }
                      >
                        <span className="shrink-0 font-medium">执行配置</span>
                        <span className="min-w-0 flex-1 truncate">
                          {workflowConfigSummary(pref, agent, profiles)}
                        </span>
                        <ChevronDown
                          className={`size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none ${expanded === pref.agentId ? "rotate-180" : ""}`}
                        />
                      </button>
                      {expanded === pref.agentId && (
                        <div className="border-t pt-3">
                          <WorkflowAgentSettings
                            agent={agent}
                            profiles={profiles}
                            project={project}
                            value={pref}
                            onChange={(patch) =>
                              update(
                                preferences.map((p, i) =>
                                  i === index ? { ...p, ...patch } : p,
                                ),
                              )
                            }
                          />
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
          <Button
            size="sm"
            variant="ghost"
            className="h-8"
            disabled={
              preferences.length >= 12 ||
              available.every((a) =>
                preferences.some((p) => p.agentId === a.id),
              )
            }
            onClick={() => {
              const agent = available.find(
                (a) => !preferences.some((p) => p.agentId === a.id),
              );
              if (agent)
                update([
                  ...preferences,
                  { agentId: agent.id, responsibility: "" },
                ]);
            }}
          >
            <Plus />
            添加 Agent
          </Button>
          {!available.length && (
            <p role="alert" className="text-xs text-destructive">
              需要可用的 Codex、Claude Code、Qoder CN 或 Oh my pi。
            </p>
          )}
        </div>
      )}
    </section>
  );
}
