import { useAgentQuota } from "@/hooks/useAgentQuota";
import type { Agent } from "@/lib/types";
import { QuotaWindows } from "./QuotaWindows";

export function AgentQuota({ agent }: { agent: Agent }) {
  const { data, error, observedAt } = useAgentQuota(agent);
  if (!data?.windows.length) return null;
  return (
    <section
      aria-label="账户配额"
      className="mt-4 space-y-3 border-t pt-3"
      title={`更新于 ${new Date(data.updatedAt * 1000).toLocaleTimeString()}`}
    >
      <QuotaWindows data={data} now={observedAt} />
      {error && (
        <p className="text-xs text-muted-foreground">刷新失败，显示上次额度</p>
      )}
    </section>
  );
}
