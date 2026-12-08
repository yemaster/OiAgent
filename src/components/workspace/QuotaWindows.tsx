import { Progress } from "@/components/ui/progress";
import type { Quota } from "@/hooks/useAgentQuota";
import { cn } from "@/lib/utils";

export function QuotaWindows({ data, now }: { data: Quota; now: number }) {
  return (
    <div className="space-y-3.5">
      {data.windows.map((window, index) => {
        const expired =
          window.resetsAt !== null && window.resetsAt * 1000 <= now;
        const percent = Math.round(window.usedPercent);
        return (
          <div key={`${window.label}:${index}`} className="space-y-1.5">
            <div className="flex items-center justify-between gap-3 text-xs">
              <span className="min-w-0 truncate" title={window.label}>
                {window.label}
              </span>
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {expired ? "待更新" : `已用 ${percent}%`}
              </span>
            </div>
            {!expired && (
              <Progress
                value={window.usedPercent}
                aria-label={`${window.label}配额已用`}
                className={cn(
                  "h-1.5 [&_[data-slot=progress-indicator]]:transition-transform [&_[data-slot=progress-indicator]]:duration-200 motion-reduce:[&_[data-slot=progress-indicator]]:transition-none",
                  window.usedPercent > 90
                    ? "[&_[data-slot=progress-indicator]]:bg-destructive"
                    : window.usedPercent >= 70
                      ? "[&_[data-slot=progress-indicator]]:bg-amber-500"
                      : "[&_[data-slot=progress-indicator]]:bg-foreground/65",
                )}
              />
            )}
            {(window.remaining !== null || window.resetsAt !== null) && (
              <div className="flex items-center justify-between gap-3 text-[11px] text-muted-foreground">
                {window.remaining !== null && !expired && (
                  <span className="min-w-0 truncate">
                    剩余 {window.remaining.toLocaleString()} {window.unit}
                  </span>
                )}
                {window.resetsAt !== null && (
                  <span
                    className="min-w-0 truncate"
                    title={new Date(window.resetsAt * 1000).toLocaleString()}
                  >
                    {new Date(window.resetsAt * 1000).toLocaleString(
                      undefined,
                      {
                        month: "numeric",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      },
                    )}{" "}
                    重置
                  </span>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
