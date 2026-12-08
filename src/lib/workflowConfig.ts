import { normalizePermission, permissionOptions } from "./permissions";
import type { Agent, ProviderProfile } from "./types";
import type { WorkflowAgentConfig } from "./workflows";

export const effortNames: Record<string, string> = {
  none: "关闭",
  disabled: "关闭",
  off: "关闭",
  auto: "自动",
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  ultra: "超高",
  max: "最大",
};
export const isReadOnlyMode = (kind: string, mode: string) =>
  normalizePermission(kind, mode) === normalizePermission(kind, "read-only");

export function workflowConfigSummary(
  config: WorkflowAgentConfig,
  agent?: Agent,
  profiles: ProviderProfile[] = [],
) {
  const mode =
    agent && config.permissionMode
      ? permissionOptions(agent.kind)
          .find(
            (p) =>
              p.value ===
              normalizePermission(agent.kind, config.permissionMode!),
          )
          ?.label.split(" · ")[0]
      : "";
  return (
    [
      config.providerId
        ? config.providerId === "local"
          ? "本机 API"
          : profiles.find((p) => p.id === config.providerId)?.name || "API 配置"
        : "",
      config.model,
      effortNames[config.modelOptions?.effort || ""] ||
        config.modelOptions?.effort,
      mode,
    ]
      .filter(Boolean)
      .join(" · ") || "沿用程序配置"
  );
}
