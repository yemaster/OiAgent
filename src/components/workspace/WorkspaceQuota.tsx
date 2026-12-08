import { useRef, useState } from "react";
import { ArrowUpRight, LoaderCircle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  refreshAgentQuota,
  supportsAgentQuota,
  useAgentQuota,
} from "@/hooks/useAgentQuota";
import type { Agent } from "@/lib/types";
import { AgentIcon } from "./shared";
import { QuotaWindows } from "./QuotaWindows";

function AgentQuotaSection({
  agent,
  active,
}: {
  agent: Agent;
  active: boolean;
}) {
  const { data, loading, checked, error, observedAt } = useAgentQuota(
    agent,
    active,
  );
  return (
    <section
      aria-label={`${agent.name}额度`}
      aria-busy={loading}
      className="space-y-3 px-4 py-4"
    >
      <div className="flex min-w-0 items-center gap-2">
        <AgentIcon kind={agent.kind} className="size-5" />
        <h3
          className="min-w-0 flex-1 truncate text-sm font-medium"
          title={agent.name}
        >
          {agent.name}
        </h3>
        {loading && (
          <LoaderCircle
            aria-label="正在读取额度"
            className="size-3.5 shrink-0 text-muted-foreground motion-safe:animate-spin"
          />
        )}
        {data && (
          <span
            className="shrink-0 text-[11px] text-muted-foreground"
            title={new Date(data.updatedAt * 1000).toLocaleString()}
          >
            {new Date(data.updatedAt * 1000).toLocaleTimeString(undefined, {
              hour: "2-digit",
              minute: "2-digit",
            })}{" "}
            更新
          </span>
        )}
      </div>
      {data ? (
        <QuotaWindows data={data} now={observedAt} />
      ) : (
        <p className="text-xs text-muted-foreground">
          {loading || !checked
            ? "读取中…"
            : error
              ? "额度读取失败"
              : agent.kind === "claude"
                ? "等待 Agent 上报额度"
                : "暂未获取额度"}
        </p>
      )}
      {data && error && (
        <p role="status" className="text-xs text-muted-foreground">
          刷新失败，显示上次额度
        </p>
      )}
    </section>
  );
}

export function WorkspaceQuota({
  agents,
  active,
  onManage,
}: {
  agents: Agent[];
  active: boolean;
  onManage: () => void;
}) {
  const available = agents.filter(supportsAgentQuota);
  const [refreshing, setRefreshing] = useState(false);
  const inFlight = useRef(false);
  async function refresh() {
    if (inFlight.current) return;
    inFlight.current = true;
    setRefreshing(true);
    try {
      await Promise.all(available.map((agent) => refreshAgentQuota(agent)));
    } finally {
      inFlight.current = false;
      setRefreshing(false);
    }
  }
  return (
    <>
      <div className="flex shrink-0 items-center justify-between border-b border-border/60 px-4 py-2.5">
        <h2 className="text-sm font-medium">额度统计</h2>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="刷新额度"
          title="刷新额度"
          disabled={refreshing || !available.length}
          onClick={() => void refresh()}
        >
          <RefreshCw className={refreshing ? "motion-safe:animate-spin" : ""} />
        </Button>
      </div>
      <div className="min-h-0 overflow-y-auto overscroll-contain divide-y divide-border/60">
        {available.length ? (
          available.map((agent) => (
            <AgentQuotaSection key={agent.id} agent={agent} active={active} />
          ))
        ) : (
          <p className="px-4 py-8 text-center text-xs text-muted-foreground">
            暂无可查询额度的 Agent
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center justify-between border-t border-border/60 px-3 py-2">
        <span className="pl-1 text-[11px] text-muted-foreground">本机账户</span>
        <Button
          variant="ghost"
          size="sm"
          className="text-xs text-muted-foreground"
          onClick={onManage}
        >
          管理 Agent
          <ArrowUpRight className="size-3" />
        </Button>
      </div>
    </>
  );
}
