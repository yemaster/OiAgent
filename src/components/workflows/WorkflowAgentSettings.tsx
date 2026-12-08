import { useId } from "react";
import { LoaderCircle, RefreshCw } from "lucide-react";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Choice } from "@/components/workspace/shared";
import { ProviderModelInput } from "@/components/workspace/ProviderModelInput";
import { useAgentModels } from "@/hooks/useAgentModels";
import { desktop } from "@/lib/api";
import { emptyModelOptions, orderedEfforts } from "@/lib/modelOptions";
import { effortNames, isReadOnlyMode } from "@/lib/workflowConfig";
import { normalizePermission, permissionOptions } from "@/lib/permissions";
import type { Agent, ProviderProfile } from "@/lib/types";
import type { WorkflowAgentConfig } from "@/lib/workflows";

/** The same fields are used by workflow defaults, dispatch preferences and nodes. */
export function WorkflowAgentSettings({
  agent,
  project = "",
  profiles,
  value,
  inherited,
  inheritLabel = "沿用程序配置",
  scope,
  readOnly = false,
  disabled = false,
  onChange,
}: {
  agent: Agent;
  project?: string;
  profiles: ProviderProfile[];
  value: WorkflowAgentConfig;
  inherited?: WorkflowAgentConfig;
  inheritLabel?: string;
  scope?: string;
  readOnly?: boolean;
  disabled?: boolean;
  onChange: (
    patch: Partial<WorkflowAgentConfig> & { permission?: string },
  ) => void;
}) {
  const id = useId();
  const claude = agent.kind === "claude";
  const { catalog, loading, error, refresh } = useAgentModels(
    agent,
    project,
    desktop && !claude && !disabled,
  );
  const modelBase =
    !value.providerId || value.providerId === (inherited?.providerId || "local")
      ? inherited
      : undefined;
  const model = value.model || modelBase?.model || catalog.defaultModel;
  const selected = catalog.models.find(
    (m) => m.value === model || m.aliases?.includes(model),
  );
  const options =
    value.modelOptions ??
    (value.model && value.model !== modelBase?.model
      ? undefined
      : modelBase?.modelOptions) ??
    emptyModelOptions;
  const efforts = claude
    ? ["low", "medium", "high", "xhigh", "max"]
    : selected?.efforts || [];
  const optionsValue = value.modelOptions ?? emptyModelOptions;
  const mode =
    value.permissionMode ||
    (scope === "read-only"
      ? normalizePermission(agent.kind, scope)
      : "inherit");
  const baseMode =
    inherited?.permissionMode ||
    normalizePermission(
      agent.kind,
      scope === "read-only" ? "workspace-write" : scope || "workspace-write",
    );
  const baseModeLabel = permissionOptions(agent.kind).find(
    (p) => p.value === baseMode,
  )?.label;
  const provider = value.providerId || "inherit";
  const effectiveProvider = inherited?.providerId;
  const profileLabel = profiles.find((p) => p.id === effectiveProvider)?.name;
  const changeOptions = (patch: Partial<typeof optionsValue>) =>
    onChange({ modelOptions: { ...options, ...patch } });
  return (
    <div className="space-y-4" aria-label={`${agent.name} 执行配置`}>
      {claude && (
        <div className="space-y-2">
          <Label>API 配置</Label>
          <Choice
            label={`${agent.name} API 配置`}
            className="w-full"
            disabled={disabled}
            value={provider}
            onChange={(providerId) =>
              onChange({
                providerId: providerId === "inherit" ? null : providerId,
                model: "",
                modelOptions: null,
              })
            }
            options={[
              {
                value: "inherit",
                label: `${inheritLabel}${profileLabel ? ` · ${profileLabel}` : ""}`,
              },
              { value: "local", label: "本机配置" },
              ...profiles.map((p) => ({ value: p.id, label: p.name })),
              ...(provider !== "inherit" &&
              provider !== "local" &&
              !profiles.some((p) => p.id === provider)
                ? [{ value: provider, label: "配置已删除，请重新选择" }]
                : []),
            ]}
          />
        </div>
      )}
      <div>
        <ProviderModelInput
          id={`${id}-model`}
          label="模型"
          value={value.model || ""}
          placeholder={`${inheritLabel}${model ? ` · ${model}` : ""}`}
          onChange={(model) =>
            onChange({
              model,
              modelOptions: model ? { ...emptyModelOptions } : null,
            })
          }
          models={
            claude
              ? [
                  "sonnet",
                  "opus",
                  "haiku",
                  "fable",
                  "sonnet[1m]",
                  "opus[1m]",
                ].map((id) => ({ id, name: id }))
              : catalog.models.map((m) => ({ id: m.value, name: m.label }))
          }
        />
        {!claude && desktop && (
          <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
            {error && (
              <span role="status" className="min-w-0 flex-1">
                模型列表读取失败，可手动填写
              </span>
            )}
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="ml-auto"
              disabled={loading || disabled}
              onClick={refresh}
            >
              {loading ? (
                <LoaderCircle className="animate-spin" />
              ) : (
                <RefreshCw />
              )}
              模型列表
            </Button>
          </div>
        )}
      </div>
      {["codex", "qodercn", "claude", "omp"].includes(agent.kind) && (
        <div className="space-y-2">
          <Label>思考深度</Label>
          <Choice
            label="思考深度"
            className="w-full"
            disabled={disabled || (!efforts.length && !options.effort)}
            value={value.modelOptions?.effort || "inherit"}
            onChange={(effort) =>
              changeOptions({ effort: effort === "inherit" ? "" : effort })
            }
            options={[
              {
                value: "inherit",
                label: value.modelOptions
                  ? "沿用程序配置"
                  : `${inheritLabel}${options.effort ? ` · ${effortNames[options.effort] || options.effort}` : ""}`,
              },
              ...orderedEfforts([
                ...efforts,
                ...(options.effort ? [options.effort] : []),
              ]).map((v) => ({ value: v, label: effortNames[v] || v })),
            ]}
          />
          {!claude && !loading && !efforts.length && (
            <p className="text-xs text-muted-foreground">
              选择模型后显示可用档位
            </p>
          )}
        </div>
      )}
      <div className="space-y-2">
        <Label>{scope ? "权限模式" : "可写节点权限"}</Label>
        <Choice
          label={scope ? "步骤执行权限" : "默认权限模式"}
          className="w-full"
          disabled={disabled || readOnly}
          value={readOnly ? normalizePermission(agent.kind, "read-only") : mode}
          onChange={(permissionMode) =>
            onChange({
              permissionMode:
                permissionMode === "inherit" ? null : permissionMode,
              ...(scope
                ? {
                    permission:
                      permissionMode !== "inherit" &&
                      isReadOnlyMode(agent.kind, permissionMode)
                        ? "read-only"
                        : "workspace-write",
                  }
                : {}),
            })
          }
          options={[
            {
              value: "inherit",
              label: `${scope && inherited ? inheritLabel : "默认"}${baseModeLabel ? ` · ${baseModeLabel}` : ""}`,
            },
            ...permissionOptions(agent.kind),
          ]}
        />
        {readOnly && (
          <p className="text-xs text-muted-foreground">验收节点保持只读</p>
        )}
        {!scope && (
          <p className="text-xs text-muted-foreground">只读节点仍保持只读</p>
        )}
      </div>
      {!!inherited &&
        (value.model ||
          value.providerId ||
          value.modelOptions ||
          value.permissionMode) && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={disabled}
            onClick={() =>
              onChange({
                model: "",
                modelOptions: null,
                providerId: null,
                permissionMode: null,
              })
            }
          >
            恢复继承配置
          </Button>
        )}
      {(!!selected?.serviceTiers?.length ||
        (selected?.contextWindows?.length || 0) > 1) && (
        <details className="space-y-3 text-sm">
          <summary className="cursor-pointer text-muted-foreground">
            更多模型参数
          </summary>
          {!!selected?.serviceTiers?.length && (
            <div className="space-y-2">
              <Label>速度</Label>
              <Choice
                label="模型速度"
                className="w-full"
                value={optionsValue.serviceTier || "inherit"}
                disabled={disabled}
                onChange={(v) =>
                  changeOptions({ serviceTier: v === "inherit" ? "" : v })
                }
                options={[
                  { value: "inherit", label: "沿用程序配置" },
                  { value: "default", label: "标准" },
                  ...selected.serviceTiers.filter((t) => t.value !== "default"),
                ]}
              />
            </div>
          )}
          {(selected?.contextWindows?.length || 0) > 1 && (
            <div className="space-y-2">
              <Label>上下文窗口</Label>
              <Choice
                label="上下文窗口"
                className="w-full"
                value={String(optionsValue.contextWindow || "inherit")}
                disabled={disabled}
                onChange={(v) =>
                  changeOptions({
                    contextWindow: v === "inherit" ? undefined : Number(v),
                  })
                }
                options={[
                  { value: "inherit", label: "沿用程序配置" },
                  ...selected!.contextWindows!.map((n) => ({
                    value: String(n),
                    label: n >= 1e6 ? `${n / 1e6}M` : `${n / 1e3}K`,
                  })),
                ]}
              />
            </div>
          )}
        </details>
      )}
    </div>
  );
}
