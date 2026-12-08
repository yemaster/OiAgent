import { expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RawLogs } from "@/components/workspace/RawLogs";
import { parseRawLogs, prettyLog } from "@/lib/rawLogs";

const lines = [
  { type: "system", subtype: "init", model: "fixture-model", cwd: "/fixture" },
  {
    type: "user",
    message: {
      role: "user",
      content: [{ type: "text", text: "读取导航文件" }],
    },
  },
  {
    type: "turn_context",
    payload: { cwd: "/fixture", model: "fixture-model" },
  },
  {
    type: "stream_event",
    event: {
      type: "content_block_delta",
      delta: { type: "thinking_delta", thinking: "先检查文件" },
    },
  },
  {
    type: "assistant",
    message: {
      content: [
        {
          type: "tool_use",
          id: "tool1",
          name: "Read",
          input: { file_path: "nav-a.md" },
        },
      ],
    },
  },
  {
    type: "user",
    message: {
      content: [
        { type: "tool_result", tool_use_id: "tool1", content: "文件内容" },
      ],
    },
  },
  {
    type: "response_item",
    payload: {
      type: "message",
      role: "assistant",
      content: [{ type: "output_text", text: "已完成检查" }],
    },
  },
  {
    type: "item.completed",
    item: {
      type: "command_execution",
      command: "node --check app.js",
      aggregated_output: "passed",
      exit_code: 0,
    },
  },
];
const log = lines
  .map((v) => JSON.stringify(v))
  .concat("ERROR process stopped", "plain diagnostic", "{broken")
  .join("\n");
it("classifies Claude, Codex and plain diagnostics without treating tool output as a new user turn", () => {
  const { entries } = parseRawLogs(log);
  expect(entries.map((e) => e.kind)).toEqual([
    "system",
    "input",
    "context",
    "thinking",
    "tool",
    "tool",
    "model",
    "tool",
    "error",
    "system",
    "system",
  ]);
  expect(entries[4].summary).toBe("Read · nav-a.md");
  expect(entries[7].summary).toContain("node --check app.js");
  expect(entries.at(-1)?.raw).toBe("{broken");
  expect(entries.slice(1).every((e) => e.round === 1)).toBe(true);
  expect(entries[4].raw).toBe(JSON.stringify(lines[4]));
});
it("shows readable compact rows and exposes the original payload only on demand", async () => {
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <RawLogs log={log} />
    </TooltipProvider>,
  );
  expect(screen.getByText("第 1 轮")).toBeVisible();
  expect(screen.queryByText(/"tool_use_id"/)).not.toBeInTheDocument();
  const row = screen.getByRole("button", { name: /工具：Read · nav-a.md/ });
  await user.click(row);
  expect(row).toHaveAttribute("aria-expanded", "true");
  await user.click(screen.getByRole("button", { name: "原始数据" }));
  expect(screen.getByText(/"file_path": "nav-a.md"/)).toBeVisible();
  await user.type(screen.getByRole("textbox", { name: "筛选日志" }), "Read");
  expect(screen.getByText("1 条")).toBeVisible();
  await user.clear(screen.getByRole("textbox", { name: "筛选日志" }));
  await user.type(
    screen.getByRole("textbox", { name: "筛选日志" }),
    "node --check",
  );
  expect(screen.getByText("1 条")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: /工具：Read/ }),
  ).not.toBeInTheDocument();
});
it("paginates long logs and lets the overview jump to a later record", async () => {
  const user = userEvent.setup();
  const big = Array.from({ length: 245 }, (_, i) =>
    JSON.stringify({ type: "assistant", message: { content: `event-${i}` } }),
  ).join("\n");
  render(
    <TooltipProvider>
      <RawLogs log={big} />
    </TooltipProvider>,
  );
  expect(
    within(screen.getByRole("list", { name: "日志条目" })).getAllByRole(
      "button",
    ),
  ).toHaveLength(80);
  await user.click(screen.getByRole("button", { name: "下一页日志" }));
  expect(screen.getByText("2 / 4")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "模型日志 48" }));
  expect(screen.getByText("4 / 4")).toBeVisible();
  expect(screen.getByText("event-244")).toBeVisible();
});
it("bounds imported history and retains unknown records instead of dropping them", () => {
  const result = parseRawLogs(
    Array.from({ length: 5100 }, (_, i) => `diagnostic ${i}`).join("\n"),
  );
  expect(result.truncated).toBe(true);
  expect(result.entries).toHaveLength(5000);
  expect(result.entries.at(-1)?.text).toBe("diagnostic 5099");
});

it("summarizes encoded tool arguments and exposes command output without JSON", () => {
  const events = [
    {
      type: "response_item",
      payload: {
        type: "function_call",
        name: "exec_command",
        arguments: JSON.stringify({ cmd: "ls src" }),
      },
    },
    {
      type: "item.completed",
      item: {
        type: "file_change",
        changes: [{ path: "src/main.ts" }, { path: "src/app.ts" }],
      },
    },
    {
      type: "item.completed",
      item: {
        type: "command_execution",
        command: "node --check app.js",
        aggregated_output: "syntax ok",
        exit_code: 0,
      },
    },
  ];
  const { entries } = parseRawLogs(
    events.map((e) => JSON.stringify(e)).join("\n"),
  );
  expect(entries[0].summary).toBe("exec_command · ls src");
  expect(entries[1].summary).toContain("src/main.ts, src/app.ts");
  expect(entries[2].text).toContain("syntax ok");
  expect(entries[2].text).toContain("退出码：0");
});

const jsonl = (events: unknown[]) =>
  events.map((event) => JSON.stringify(event)).join("\n");
const stream = (event: object, parent = "") => ({
  type: "stream_event",
  parent_tool_use_id: parent,
  event,
});
const begin = (id: string, parent = "") =>
  stream({ type: "message_start", message: { id } }, parent);
const thinking = (text: string, index = 0, parent = "") =>
  stream(
    {
      type: "content_block_delta",
      index,
      delta: { type: "thinking_delta", thinking: text },
    },
    parent,
  );
const snapshot = (
  id: string | undefined,
  text: string,
  parent = "",
  extra: object[] = [],
) => ({
  type: "assistant",
  parent_tool_use_id: parent,
  message: { id, content: [{ type: "thinking", thinking: text }, ...extra] },
});

it("joins one thinking lifecycle, preserves whitespace and raw records, and replaces the final snapshot", () => {
  const events = [
    begin("m1"),
    stream({
      type: "content_block_start",
      index: 0,
      content_block: { type: "thinking", thinking: "" },
    }),
    thinking("先检查"),
    thinking("\n  文件"),
    stream({
      type: "content_block_delta",
      index: 0,
      delta: { type: "signature_delta", signature: "opaque-signature" },
    }),
    stream({ type: "content_block_stop", index: 0 }),
  ];
  expect(
    parseRawLogs(jsonl(events)).entries.filter((e) => e.kind === "thinking")[0]
      .text,
  ).toBe("先检查\n  文件");
  events.push(snapshot("m1", "先检查\n  文件，完成"));
  const rows = parseRawLogs(jsonl(events)).entries.filter(
    (e) => e.kind === "thinking",
  );
  expect(rows).toHaveLength(1);
  expect(rows[0].text).toBe("先检查\n  文件，完成");
  expect(rows[0].raw).toBe(jsonl(events.slice(1)));
  expect(rows[0].records).toBe(6);
  expect(prettyLog(rows[0].raw)).toContain('"signature": "opaque-signature"');
  expect(rows[0].summary).not.toContain("opaque-signature");
  events.push(snapshot("m1", ""));
  expect(
    parseRawLogs(jsonl(events)).entries.find((e) => e.kind === "thinking")
      ?.text,
  ).toBe("先检查\n  文件，完成");
});

it("keeps concurrent parents, message identities and multiple reasoning blocks separate", () => {
  const events = [
    begin("same"),
    begin("same", "child"),
    thinking("主任务"),
    thinking("子任务", 0, "child"),
    thinking("第二段", 2),
    snapshot("same", "子任务完成", "child"),
    snapshot("same", "主任务完成", "", [
      { type: "text", text: "正文" },
      { type: "thinking", thinking: "第二段完成" },
    ]),
    snapshot("next", "下一条消息"),
  ];
  const { entries } = parseRawLogs(jsonl(events));
  expect(
    entries.filter((e) => e.kind === "thinking").map((e) => e.text),
  ).toEqual(["主任务完成", "子任务完成", "第二段完成", "下一条消息"]);
  expect(entries.find((e) => e.kind === "model")?.text).toBe("正文");
  expect(entries.map((e) => e.id)).toEqual(entries.map((_, i) => i));
});

it("does not merge standalone thinking snapshots or separate user turns by text equality", () => {
  const { entries } = parseRawLogs(
    jsonl([
      snapshot(undefined, "重复内容"),
      snapshot(undefined, "重复内容"),
      thinking("第一轮"),
      { type: "user", message: { content: "继续" } },
      thinking("第二轮"),
    ]),
  );
  expect(
    entries.filter((e) => e.kind === "thinking").map((e) => [e.text, e.round]),
  ).toEqual([
    ["重复内容", 0],
    ["重复内容", 0],
    ["第一轮", 0],
    ["第二轮", 1],
  ]);
});

it("uses Codex cumulative snapshots and scopes reused item IDs to each turn", () => {
  const item = (type: string, text: string) => ({
    type,
    item: { id: "r0", type: "reasoning", text },
  });
  const { entries } = parseRawLogs(
    jsonl([
      item("item.started", "先"),
      item("item.updated", "先检查"),
      item("item.completed", "先检查文件"),
      { type: "turn.started" },
      item("item.updated", "新"),
      item("item.completed", "新一轮"),
      item("item.completed", "另一次调用"),
    ]),
  );
  expect(
    entries.filter((e) => e.kind === "thinking").map((e) => e.text),
  ).toEqual(["先检查文件", "新一轮", "另一次调用"]);
  expect(entries[0].records).toBe(3);
});

it("keeps one expanded row during streaming and can search beyond its abbreviated summary", async () => {
  const user = userEvent.setup();
  const events = Array.from({ length: 1000 }, () => thinking("片段 "));
  const view = render(
    <TooltipProvider>
      <RawLogs log={jsonl(events)} />
    </TooltipProvider>,
  );
  expect(screen.getByText("1 条")).toBeVisible();
  const row = screen.getByRole("button", { name: /^思考：/ });
  await user.click(row);
  events.push(thinking("尾部更新"));
  view.rerender(
    <TooltipProvider>
      <RawLogs log={jsonl(events)} />
    </TooltipProvider>,
  );
  expect(screen.getByRole("button", { name: /^思考：/ })).toBe(row);
  expect(row).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByText("1001 条原始记录")).toBeVisible();
  expect(screen.getByText(/尾部更新/)).toBeVisible();
  await user.type(
    screen.getByRole("textbox", { name: "筛选日志" }),
    "尾部更新",
  );
  expect(screen.getByText("1 条")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "原始数据" }));
  expect(screen.getByText(/"thinking_delta"/)).toBeVisible();
});

// Observed CLI shape: a separate counter precedes every thinking delta.
// uuid identifies each event; user_message_uuid scopes the token counter.
const tokens = (total: number, user = "u1", parent = "", session = "s1") => ({
  type: "system",
  subtype: "thinking_tokens",
  estimated_tokens: total,
  estimated_tokens_delta: 1,
  session_id: session,
  parent_tool_use_id: parent,
  user_message_uuid: user,
  uuid: `event-${user}-${total}`,
});
const withSession = (event: object) => ({ ...event, session_id: "s1" });

it("folds per-token counter notifications into the corresponding thinking block", () => {
  const events: unknown[] = [
    withSession(begin("m1")),
    withSession(
      stream({
        type: "content_block_start",
        index: 0,
        content_block: { type: "thinking", thinking: "" },
      }),
    ),
    ...Array.from({ length: 600 }, (_, i) => [
      tokens(i + 1),
      withSession(thinking("字")),
    ]).flat(),
    withSession(snapshot("m1", "字".repeat(600))),
    withSession(stream({ type: "content_block_stop", index: 0 })),
  ];
  const { entries } = parseRawLogs(jsonl(events));
  expect(entries).toHaveLength(2); // message_start + one complete thought
  const thought = entries[1];
  expect(thought.kind).toBe("thinking");
  expect(thought.text).toBe("字".repeat(600));
  expect(thought.thinkingTokens).toBe(600); // cumulative, never summed
  expect(thought.records).toBe(1203);
  expect(thought.raw).toBe(jsonl(events.slice(1)));
  expect(entries.some((e) => e.summary.includes("thinking_tokens"))).toBe(
    false,
  );
});

it("adopts counters from a truncated stream into the next available thinking row", async () => {
  const user = userEvent.setup();
  const events = Array.from({ length: 120 }, (_, i) => [
    tokens(i + 1),
    withSession(thinking(`第${i}段 `)),
  ]).flat();
  const { entries } = parseRawLogs(jsonl(events));
  expect(entries).toHaveLength(1);
  expect(entries[0].raw).toBe(jsonl(events));
  expect(entries[0].text).toContain("第119段");
  render(
    <TooltipProvider>
      <RawLogs log={jsonl(events)} />
    </TooltipProvider>,
  );
  expect(screen.getByText("1 条")).toBeVisible();
  expect(screen.queryByText(/thinking_tokens/)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /^思考：/ }));
  expect(screen.getByText("240 条原始记录")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "原始数据" }));
  expect(screen.getByText(/"subtype": "thinking_tokens"/)).toBeVisible();
});

it("coalesces counter-only output by user, session and parent without hiding errors", () => {
  const events = [
    tokens(1),
    tokens(2),
    tokens(3),
    tokens(1, "u2"),
    tokens(2, "u2"),
    tokens(8, "u1", "child"),
    tokens(10, "u1", "child"),
    tokens(20, "u1", "", "s2"),
    { type: "error", message: "真实错误" },
    withSession({ type: "user", message: { content: "继续" } }),
    tokens(1),
  ];
  const { entries } = parseRawLogs(jsonl(events));
  expect(
    entries.filter((e) => e.kind === "context").map((e) => e.thinkingTokens),
  ).toEqual([3, 2, 10, 20, 1]);
  expect(entries.find((e) => e.kind === "error")?.text).toBe("真实错误");
  expect(entries.at(-1)?.round).toBe(1);
  expect(entries[0].summary).toBe("思考用量：约 3 tokens");
  expect(entries[0].raw).toBe(jsonl(events.slice(0, 3)));
});

it("keeps token accounting and text separate for interleaved subagents and consecutive blocks", () => {
  const events = [
    withSession(begin("m1")),
    withSession(begin("m2", "child")),
    tokens(1),
    withSession(thinking("主任务")),
    tokens(1, "u1", "child"),
    withSession(thinking("子任务", 0, "child")),
    tokens(2),
    tokens(2, "u1", "child"),
    withSession(stream({ type: "content_block_stop", index: 0 })),
    withSession(
      stream({
        type: "content_block_start",
        index: 2,
        content_block: { type: "thinking", thinking: "第二段" },
      }),
    ),
    tokens(3),
  ];
  const thoughts = parseRawLogs(jsonl(events)).entries.filter(
    (e) => e.kind === "thinking",
  );
  expect(thoughts.map((e) => e.text)).toEqual(["主任务", "子任务", "第二段"]);
  expect(thoughts.map((e) => e.thinkingTokens)).toEqual([2, 2, 3]);
  expect(thoughts[0].raw).not.toContain('"parent_tool_use_id":"child"');
  expect(thoughts[1].raw).not.toContain('"thinking":"主任务"');
});
