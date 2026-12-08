import { Fragment, memo, useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Search,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Choice, IconButton } from "./shared";
import {
  parseRawLogs,
  prettyLog,
  type LogEntry,
  type LogKind,
} from "@/lib/rawLogs";
import { cn } from "@/lib/utils";
import { copyText } from "@/lib/clipboard";

const colors: Record<LogKind, string> = {
  input: "bg-blue-500/12 text-blue-700 dark:text-blue-300",
  model: "bg-violet-500/12 text-violet-700 dark:text-violet-300",
  thinking: "bg-violet-500/8 text-violet-600 dark:text-violet-400",
  tool: "bg-amber-500/12 text-amber-700 dark:text-amber-300",
  context: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
  system: "bg-muted text-muted-foreground",
  error: "bg-destructive/12 text-destructive",
};
const dots: Record<LogKind, string> = {
  input: "bg-blue-400",
  model: "bg-violet-400",
  thinking: "bg-violet-400/60",
  tool: "bg-amber-500/80",
  context: "bg-emerald-500/80",
  system: "bg-muted-foreground/35",
  error: "bg-destructive",
};
const PAGE_SIZE = 80;
const LogRow = memo(function LogRow({
  entry,
  focused,
}: {
  entry: LogEntry;
  focused: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [raw, setRaw] = useState(false);
  return (
    <li
      id={`raw-log-${entry.id}`}
      className={cn(
        "border-b border-border/40 last:border-0",
        focused && "bg-accent/60",
      )}
    >
      <button
        className="group flex min-h-9 w-full items-center gap-2 px-2 py-1.5 text-left hover:bg-muted/60"
        aria-label={`${entry.label}：${entry.summary}`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <ChevronRight
          className={cn(
            "size-3 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
        <span
          className={cn(
            "shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium leading-4",
            colors[entry.kind],
          )}
        >
          {entry.label}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-xs leading-5">
          {entry.summary}
        </span>
        {entry.time && (
          <time
            className="hidden shrink-0 text-[10px] tabular-nums text-muted-foreground xl:inline"
            dateTime={entry.time}
          >
            {entry.time.slice(11, 19)}
          </time>
        )}
      </button>
      {open && (
        <div className="space-y-2 border-t border-border/40 bg-muted/20 px-3 py-3 pl-7">
          <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
            <span className="min-w-0 flex-1 truncate" title={entry.event}>
              {entry.event}
            </span>
            {!!entry.records && entry.records > 1 && (
              <span className="shrink-0">{entry.records} 条原始记录</span>
            )}
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-xs"
              aria-pressed={raw}
              onClick={() => setRaw(!raw)}
            >
              {raw ? "可读内容" : "原始数据"}
              <ChevronDown className="size-3" />
            </Button>
            <IconButton
              label="复制此条日志"
              className="size-6"
              onClick={() => void copyText(entry.raw)}
            >
              <Copy className="size-3" />
            </IconButton>
          </div>
          <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-6">
            {raw ? prettyLog(entry.raw) : entry.text}
          </pre>
        </div>
      )}
    </li>
  );
});

export function RawLogs({ log }: { log: string }) {
  const parsed = useMemo(() => parseRawLogs(log), [log]);
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [focused, setFocused] = useState<number>();
  const entries = useMemo(
    () =>
      parsed.entries.filter(
        (entry) =>
          (filter === "all" ||
            entry.kind === filter ||
            (filter === "model" && entry.kind === "thinking")) &&
          (!query.trim() ||
            `${entry.summary}\n${entry.text}`
              .toLocaleLowerCase()
              .includes(query.trim().toLocaleLowerCase())),
      ),
    [parsed, filter, query],
  );
  const pages = Math.max(1, Math.ceil(entries.length / PAGE_SIZE));
  const shown = Math.min(page, pages - 1);
  const visible = entries.slice(shown * PAGE_SIZE, (shown + 1) * PAGE_SIZE);
  const buckets = useMemo(() => {
    const count = Math.min(48, parsed.entries.length);
    return Array.from({ length: count }, (_, i) =>
      parsed.entries.slice(
        Math.floor((i * parsed.entries.length) / count),
        Math.floor(((i + 1) * parsed.entries.length) / count),
      ),
    );
  }, [parsed]);
  useEffect(() => {
    if (focused !== undefined)
      document
        .getElementById(`raw-log-${focused}`)
        ?.scrollIntoView?.({ block: "nearest" });
  }, [focused, shown]);
  if (!parsed.entries.length)
    return (
      <p className="py-8 text-center text-sm text-muted-foreground">
        暂无原始日志
      </p>
    );
  return (
    <section aria-label="原始日志列表" className="min-w-0 space-y-3">
      <div
        className="space-y-1 rounded-lg bg-muted/30 px-3 py-2"
        aria-label="日志分布"
      >
        {(
          [
            ["输入", ["input", "context", "system"]],
            ["模型", ["model", "thinking"]],
            ["工具", ["tool", "error"]],
          ] as [string, LogKind[]][]
        ).map(([label, kinds]) => (
          <div key={label} className="flex items-center gap-2">
            <span className="w-6 shrink-0 text-[10px] text-muted-foreground">
              {label}
            </span>
            <div className="flex h-2.5 min-w-0 flex-1 gap-0.5">
              {buckets.map((bucket, i) => {
                const item = bucket.findLast((entry) =>
                  kinds.includes(entry.kind),
                );
                return (
                  <button
                    key={i}
                    disabled={!item}
                    aria-label={`${label}日志 ${i + 1}`}
                    title={item?.summary}
                    className={cn(
                      "min-w-0 flex-1 rounded-[1px] opacity-80 enabled:hover:opacity-100",
                      item && dots[item.kind],
                    )}
                    onClick={() => {
                      if (item) {
                        setFilter("all");
                        setQuery("");
                        setPage(Math.floor(item.id / PAGE_SIZE));
                        setFocused(item.id);
                      }
                    }}
                  />
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Choice
          label="日志类型"
          value={filter}
          onChange={(value) => {
            setFilter(value);
            setPage(0);
          }}
          className="h-8 text-xs"
          options={[
            { value: "all", label: "全部" },
            { value: "input", label: "用户输入" },
            { value: "model", label: "模型输出" },
            { value: "tool", label: "工具" },
            { value: "context", label: "上下文" },
            { value: "system", label: "系统" },
            { value: "error", label: "错误" },
          ]}
        />
        <div className="relative min-w-28 flex-1">
          <Search className="pointer-events-none absolute top-2.5 left-2.5 size-3 text-muted-foreground" />
          <Input
            aria-label="筛选日志"
            placeholder="筛选日志"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(0);
            }}
            className="h-8 pl-8 text-xs"
          />
        </div>
        <span className="text-xs tabular-nums text-muted-foreground">
          {entries.length} 条
        </span>
      </div>
      {parsed.truncated && (
        <p className="text-xs text-muted-foreground">
          显示最近的日志；完整记录仍保存在原文件中。
        </p>
      )}
      <ol className="overflow-hidden rounded-md border" aria-label="日志条目">
        {visible.map((entry, index) => (
          <Fragment key={`${entry.id}:${entry.raw.slice(0, 40)}`}>
            {(index === 0 || entry.round !== visible[index - 1].round) && (
              <li className="bg-muted/40 px-3 py-1 text-[10px] text-muted-foreground">
                {entry.round ? `第 ${entry.round} 轮` : "会话初始化"}
              </li>
            )}
            <LogRow entry={entry} focused={focused === entry.id} />
          </Fragment>
        ))}
      </ol>
      {!entries.length && (
        <p className="py-4 text-center text-sm text-muted-foreground">
          没有匹配的日志
        </p>
      )}
      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 text-xs tabular-nums text-muted-foreground">
          <IconButton
            label="上一页日志"
            disabled={shown === 0}
            onClick={() => setPage(shown - 1)}
          >
            <ChevronLeft />
          </IconButton>
          <span>
            {shown + 1} / {pages}
          </span>
          <IconButton
            label="下一页日志"
            disabled={shown === pages - 1}
            onClick={() => setPage(shown + 1)}
          >
            <ChevronRight />
          </IconButton>
        </div>
      )}
    </section>
  );
}
