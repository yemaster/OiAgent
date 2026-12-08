export type LogKind =
  "input" | "model" | "thinking" | "tool" | "context" | "system" | "error";
export type LogEntry = {
  id: number;
  kind: LogKind;
  label: string;
  summary: string;
  text: string;
  raw: string;
  round: number;
  event: string;
  time: string;
  records?: number;
  thinkingTokens?: number;
};
type Obj = Record<string, unknown>;
const object = (value: unknown): Obj =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Obj)
    : {};
const string = (value: unknown) => (typeof value === "string" ? value : "");
function content(value: unknown, depth = 0): string {
  if (depth > 5) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value))
    return value
      .slice(0, 64)
      .map((v) => content(v, depth + 1))
      .filter(Boolean)
      .join("\n");
  const v = object(value);
  for (const key of [
    "text",
    "thinking",
    "command",
    "cmd",
    "file_path",
    "filePath",
    "path",
    "query",
    "content",
    "output",
    "aggregated_output",
    "result",
    "message",
    "summary",
    "input",
    "arguments",
    "delta",
    "error",
  ]) {
    if (v[key] != null) {
      if (
        (key === "arguments" || key === "input") &&
        typeof v[key] === "string"
      ) {
        try {
          const found = content(JSON.parse(v[key]), depth + 1);
          if (found) return found;
        } catch {
          /* Free-form tool input is also valid. */
        }
      }
      const found = content(v[key], depth + 1);
      if (found) return found;
    }
  }
  return "";
}
const labels: Record<LogKind, string> = {
  input: "用户",
  model: "助手",
  thinking: "思考",
  tool: "工具",
  context: "上下文",
  system: "系统",
  error: "错误",
};
function entry(
  raw: string,
  id: number,
  parsed: unknown,
): Omit<LogEntry, "round"> {
  const root = object(parsed);
  const payload = object(root.payload);
  const event = object(root.event);
  const item = object(root.item);
  const message = object(root.message);
  const delta = object(event.delta ?? root.delta);
  const body = Object.keys(payload).length
    ? payload
    : Object.keys(item).length
      ? item
      : Object.keys(message).length
        ? message
        : Object.keys(event).length
          ? event
          : root;
  const blocks = Array.isArray(body.content) ? body.content.map(object) : [];
  const block = object(event.content_block ?? root.content_block);
  const tool = blocks.find((v) =>
    ["tool_use", "tool_result"].includes(string(v.type)),
  );
  const type = [
    root.type,
    root.subtype,
    payload.type,
    item.type,
    event.type,
    delta.type,
    block.type,
    body.type,
  ]
    .map(string)
    .filter(Boolean)
    .join(" · ");
  const role =
    string(body.role || root.role) ||
    (root.type === "assistant" || root.type === "user"
      ? string(root.type)
      : "");
  const isTool =
    !!tool ||
    /tool_|function_call|command_execution|file_change|mcp_tool|web_search|exec_command/.test(
      type,
    ) ||
    body.type === "tool";
  let kind: LogKind = isTool
    ? "tool"
    : /error|failed/i.test(type) || root.is_error === true
      ? "error"
      : /turn_context|compact|context|token_count/.test(type)
        ? "context"
        : /thinking|reasoning/.test(type) ||
            blocks.some((v) => v.type === "thinking")
          ? "thinking"
          : role === "user" || /user_message|input_text/.test(type)
            ? "input"
            : role === "assistant" ||
                /agent_message|text_delta|output_text|text.delta/.test(type)
              ? "model"
              : "system";
  if (!Object.keys(root).length && /\b(error|fatal|panic)\b/i.test(raw))
    kind = "error";
  const source = tool || (Object.keys(block).length ? block : body);
  let text = content(source) || content(delta) || content(root);
  if (!text && Array.isArray(source.changes))
    text = source.changes
      .map((change) => string(object(change).path))
      .filter(Boolean)
      .join(", ");
  const name = string(
    source.name ||
      source.tool_name ||
      source.command ||
      object(root.request).tool_name,
  );
  if (!text && type.includes("turn_context"))
    text = [
      body.cwd && `目录 ${body.cwd}`,
      body.model && `模型 ${body.model}`,
      body.approval_policy && `审批 ${body.approval_policy}`,
    ]
      .filter(Boolean)
      .join(" · ");
  if (!text && root.type === "system" && root.subtype === "init")
    text = [root.model && `模型 ${root.model}`, root.cwd && `目录 ${root.cwd}`]
      .filter(Boolean)
      .join(" · ");
  if (!text)
    text =
      typeof parsed === "string"
        ? parsed
        : Object.keys(root).length
          ? type || "日志记录"
          : raw;
  const status = string(source.status || root.status);
  const summary = [
    kind === "tool" ? name : "",
    text,
    status && !text.includes(status) ? status : "",
  ]
    .filter(Boolean)
    .filter((v, i, all) => i === 0 || v !== all[i - 1])
    .join(" · ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 320);
  if (kind === "tool") {
    const output = content(source.aggregated_output ?? source.output);
    if (output && output !== text) text += `\n\n${output}`;
    if (typeof source.exit_code === "number")
      text += `\n退出码：${source.exit_code}`;
  }
  return {
    id,
    kind,
    label: labels[kind],
    summary,
    text,
    raw,
    event: type,
    time: string(root.timestamp || root.created_at || root.time),
  };
}

/** Shape OMP events for the existing log rows; raw JSON remains untouched. */
function ompEvent(value: unknown): unknown {
  const root = object(value);
  if (root.type === "message_update" && root.assistantMessageEvent) {
    const update = object(root.assistantMessageEvent);
    const type = string(update.type);
    const thinking = type.startsWith("thinking_");
    const text = type.startsWith("text_");
    if (thinking || text) {
      const kind = thinking ? "thinking" : "text";
      const event = {
        index: update.contentIndex,
        type: "content_block_stop",
      } as Obj;
      if (type.endsWith("_start")) {
        event.type = "content_block_start";
        event.content_block = { type: kind, [kind]: "" };
      } else if (type.endsWith("_delta")) {
        event.type = "content_block_delta";
        event.delta = { type: `${kind}_delta`, [kind]: update.delta };
      }
      return { type: "stream_event", event };
    }
    return { type, content: update.delta };
  }
  if (root.type === "message_end" && object(root.message).role === "assistant")
    return { ...root, type: "assistant" };
  if (string(root.type).startsWith("tool_execution_"))
    return {
      ...root,
      tool_name: root.toolName,
      input: root.args,
      output: root.result ?? root.partialResult,
    };
  // These summaries echo the transcript already shown above.
  if (root.type === "agent_end" || root.type === "turn_end")
    return { type: root.type };
  return value;
}

export function parseRawLogs(log: string): {
  entries: LogEntry[];
  truncated: boolean;
} {
  // Bound both parsing and DOM work for imported CLI histories. Preserve raw
  // records verbatim; pretty printing happens only when a row is expanded.
  const limit = 2 * 1024 * 1024;
  let source = log;
  let truncated = source.length > limit;
  if (truncated) {
    source = source.slice(-limit);
    const newline = source.indexOf("\n");
    source = newline < 0 ? source : source.slice(newline + 1);
  }
  let lines = source.split(/\r?\n/).filter((line) => line.trim());
  if (lines.length > 5000) {
    truncated = true;
    lines = lines.slice(-5000);
  }
  let round = 0;
  const entries: LogEntry[] = [];
  type Thinking = {
    row: LogEntry;
    parts: string[];
    raws: string[];
    lastSource: number;
    completed: boolean;
    tokenScope?: string;
    pendingKey?: string;
  };
  type Request = {
    id: string;
    blocks: Map<number, Thinking>;
    snapshot: boolean;
    ended?: boolean;
  };
  const requests = new Map<string, Request>();
  const items = new Map<string, Map<string, Thinking>>();
  const tokenGroups = new Map<string, Thinking>();
  const pendingTokens = new Map<string, Thinking>();
  const tokenEpochs = new Map<string, number>();
  const thoughts: Thinking[] = [];
  const add = (raw: string, parsed: unknown) => {
    const value = entry(raw, entries.length, parsed);
    if (value.kind === "input") round++;
    const row = { ...value, round };
    entries.push(row);
    return row;
  };
  const create = (
    raw: string,
    parsed: unknown,
    tokenOnly = false,
  ): Thinking => {
    const root = object(parsed);
    const scope = JSON.stringify([
      root.session_id ?? "",
      root.parent_tool_use_id ?? "",
    ]);
    const pending = !tokenOnly && pendingTokens.get(scope);
    if (pending) {
      pendingTokens.delete(scope);
      if (pending.pendingKey) tokenGroups.delete(pending.pendingKey);
      pending.pendingKey = undefined;
      pending.row.event = entry(raw, pending.row.id, parsed).event;
      return pending;
    }
    const row = add(raw, parsed);
    row.kind = "thinking";
    row.label = labels.thinking;
    const thought = {
      row,
      parts: [],
      raws: [],
      lastSource: -1,
      completed: false,
    };
    thoughts.push(thought);
    return thought;
  };
  const record = (thought: Thinking, raw: string, index: number) => {
    if (thought.lastSource === index) return;
    thought.raws.push(raw);
    thought.lastSource = index;
  };
  lines.forEach((raw, sourceIndex) => {
    let parsed: unknown;
    try {
      parsed = ompEvent(JSON.parse(raw));
    } catch {
      /* Keep CLI diagnostics verbatim. */
    }
    const root = object(parsed);
    const parent = string(root.parent_tool_use_id);
    const tokenParent = JSON.stringify([root.session_id ?? "", parent]);
    const event = root.type === "stream_event" ? object(root.event) : root;
    const type = string(event.type);
    if (type === "thread.started" || type === "turn.started") {
      requests.delete(parent);
      items.delete(parent);
      pendingTokens.delete(tokenParent);
      tokenEpochs.set(tokenParent, (tokenEpochs.get(tokenParent) ?? 0) + 1);
    }
    if (type === "message_start") {
      requests.set(parent, {
        id: string(object(event.message).id),
        blocks: new Map(),
        snapshot: false,
      });
    }
    const block = object(event.content_block);
    const delta = object(event.delta);
    const blockIndex = typeof event.index === "number" ? event.index : 0;
    const start = type === "content_block_start" && block.type === "thinking";
    const chunk =
      type === "content_block_delta" && delta.type === "thinking_delta";
    let request = requests.get(parent);
    // Claude emits a separate estimated-token update before each thinking
    // delta. These are counters, not additional thoughts or text fragments.
    if (root.type === "system" && root.subtype === "thinking_tokens") {
      const scope = JSON.stringify([
        tokenParent,
        tokenEpochs.get(tokenParent) ?? 0,
        root.user_message_uuid ?? "",
      ]);
      const active =
        !request?.ended &&
        [...(request?.blocks.values() ?? [])].findLast(
          (thought) => !thought.tokenScope || thought.tokenScope === scope,
        );
      let thought = active || tokenGroups.get(scope);
      if (!thought) {
        thought = create(raw, parsed, true);
        thought.pendingKey = scope;
        tokenGroups.set(scope, thought);
        pendingTokens.set(tokenParent, thought);
      }
      thought.tokenScope = scope;
      const total = root.estimated_tokens;
      const delta = root.estimated_tokens_delta;
      if (typeof total === "number" && Number.isFinite(total) && total >= 0) {
        thought.row.thinkingTokens = total;
      } else if (
        typeof delta === "number" &&
        Number.isFinite(delta) &&
        delta >= 0
      ) {
        thought.row.thinkingTokens = (thought.row.thinkingTokens ?? 0) + delta;
      }
      record(thought, raw, sourceIndex);
      return;
    }
    if (start || chunk) {
      if (!request) {
        request = { id: "", blocks: new Map(), snapshot: false };
        requests.set(parent, request);
      }
      let thought = request.blocks.get(blockIndex);
      if (start || !thought || thought.completed) {
        thought = create(raw, parsed);
        request.blocks.set(blockIndex, thought);
      }
      thought.parts.push(string(start ? block.thinking : delta.thinking));
      record(thought, raw, sourceIndex);
      return;
    }
    const active = request?.blocks.get(blockIndex);
    if (
      active &&
      (type === "content_block_stop" ||
        (type === "content_block_delta" && delta.type === "signature_delta"))
    ) {
      record(active, raw, sourceIndex);
      if (type === "content_block_stop") active.completed = true;
      return;
    }
    if (type === "message_stop") {
      if (request) request.ended = true;
      for (const thought of request?.blocks.values() ?? [])
        thought.completed = true;
    }

    // Claude / Qoder send an authoritative assistant snapshot after the deltas.
    // Match message + parent + block index, never text equality or adjacency.
    const message = object(root.message);
    const blocks = Array.isArray(message.content)
      ? message.content.map(object)
      : [];
    if (
      root.type === "assistant" &&
      blocks.some((part) => part.type === "thinking")
    ) {
      const id = string(message.id);
      if (
        !request ||
        (id && request.id && request.id !== id) ||
        (!id && request.snapshot)
      ) {
        request = { id, blocks: new Map(), snapshot: false };
        requests.set(parent, request);
      } else if (id) request.id = id;
      request.snapshot = true;
      blocks.forEach((part, index) => {
        if (part.type !== "thinking") return;
        let thought = request!.blocks.get(index);
        if (!thought) {
          thought = create(raw, parsed);
          request!.blocks.set(index, thought);
        }
        const text = string(part.thinking);
        if (text) thought.parts = [text];
        thought.completed = true;
        record(thought, raw, sourceIndex);
      });
      const remaining = blocks.filter((part) => part.type !== "thinking");
      if (remaining.length)
        add(raw, { ...root, message: { ...message, content: remaining } });
      return;
    }

    // Codex item updates are cumulative snapshots, not token deltas. Item IDs
    // can be reused by the next CLI turn, so scope them to the current turn.
    const item = object(root.item);
    const itemId = string(item.id);
    if (
      /^item\.(started|updated|completed)$/.test(type) &&
      item.type === "reasoning" &&
      itemId
    ) {
      let scope = items.get(parent);
      if (!scope) {
        scope = new Map();
        items.set(parent, scope);
      }
      let thought = scope.get(itemId);
      if (!thought || type === "item.started" || thought.completed) {
        thought = create(raw, parsed);
        scope.set(itemId, thought);
      }
      const text = content(item);
      if (text) thought.parts = [text];
      thought.completed = type === "item.completed";
      record(thought, raw, sourceIndex);
      return;
    }
    const row = add(raw, parsed);
    if (row.kind === "input") {
      requests.delete(parent);
      items.delete(parent);
      pendingTokens.delete(tokenParent);
      tokenEpochs.set(tokenParent, (tokenEpochs.get(tokenParent) ?? 0) + 1);
    }
  });
  // Join once per block, not once per token, to keep long reasoning linear.
  for (const thought of thoughts) {
    thought.row.text = thought.parts.join("");
    if (!thought.row.text && thought.row.thinkingTokens !== undefined) {
      thought.row.kind = "context";
      thought.row.label = labels.context;
      thought.row.text = `思考用量：约 ${thought.row.thinkingTokens} tokens`;
    }
    thought.row.summary =
      thought.row.text.replace(/\s+/g, " ").trim().slice(0, 320) ||
      (thought.completed ? "思考结束" : "思考中…");
    thought.row.raw = thought.raws.join("\n");
    thought.row.records = thought.raws.length;
  }
  return { entries, truncated };
}
export function prettyLog(raw: string) {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    // A merged thinking row retains its original JSONL records.
    return raw
      .split("\n")
      .map((line) => {
        try {
          return JSON.stringify(JSON.parse(line), null, 2);
        } catch {
          return line;
        }
      })
      .join("\n");
  }
}
