import { expect, it, vi } from "vitest";
import { install } from "../src-tauri/scripts/omp-extension.mjs";
import { agentCatalog } from "@/lib/agents";
import { normalizePermission } from "@/lib/permissions";
import {
  applyModelOptions,
  readModelOptions,
  supportsModelPicker,
} from "@/lib/modelOptions";
import { parseRawLogs } from "@/lib/rawLogs";
import { remotePermissions } from "@/lib/lan";
import { integrationKinds, mcpTemplate } from "@/lib/integrations";

function extension(readOnly = true, mcpPrefixes: string[] = []) {
  const handlers = new Map<string, (...args: any[]) => any>();
  const emit = vi.fn();
  install(
    {
      on: (name: string, handler: (...args: any[]) => any) =>
        handlers.set(name, handler),
    },
    { readOnly, mcpPrefixes },
    emit,
  );
  return { handlers, emit };
}

it("reports native context capacity once and again when the model changes", () => {
  const { handlers, emit } = extension();
  const ctx = {
    model: { id: "model", provider: "native", contextWindow: 128000 },
  };
  handlers.get("session_start")!({}, ctx);
  handlers.get("turn_start")!({}, ctx);
  expect(emit).toHaveBeenCalledTimes(1);
  expect(JSON.parse(emit.mock.calls[0][0])).toEqual({
    type: "oiagent_omp_state",
    model: "model",
    provider: "native",
    contextWindow: 128000,
  });
  handlers.get("turn_start")!(
    {},
    { model: { ...ctx.model, contextWindow: 256000 } },
  );
  expect(emit).toHaveBeenCalledTimes(2);
  handlers.get("turn_start")!({}, {});
  expect(emit).toHaveBeenCalledTimes(2);
});

it("blocks writes, execution and unrelated MCP tools in read-only steps", () => {
  const { handlers } = extension(true, ["mcp__oiagent_workflow_"]);
  const call = handlers.get("tool_call")!;
  for (const toolName of [
    "read",
    "grep",
    "glob",
    "mcp__oiagent_workflow_whiteboard_publish",
  ])
    expect(call({ toolName })).toBeUndefined();
  for (const toolName of [
    "bash",
    "edit",
    "write",
    "eval",
    "task",
    "unknown_custom_tool",
    "mcp__filesystem_delete",
    "mcp__oiagent_workflowevil_delete",
  ])
    expect(call({ toolName })).toMatchObject({ block: true });
  expect(
    extension().handlers.get("tool_call")!({
      toolName: "mcp__oiagent_workflow_whiteboard_publish",
    }),
  ).toMatchObject({ block: true });
  expect(extension(false).handlers.has("tool_call")).toBe(false);
});

it("uses native model/effort and permission values without losing unrelated flags", () => {
  expect(agentCatalog.omp).toMatchObject({
    structured: true,
    resume: true,
    history: false,
  });
  expect(supportsModelPicker("omp")).toBe(true);
  expect(normalizePermission("omp", "workspace-write")).toBe("yolo");
  expect(normalizePermission("omp", "read-only")).toBe("read-only");
  expect(remotePermissions("omp").map((p) => p.value)).not.toContain("default");
  expect(remotePermissions("omp").map((p) => p.value)).not.toContain("yolo");
  expect(integrationKinds).toContain("omp");
  expect(mcpTemplate("omp", true)).toEqual({ type: "http", url: "" });
  const args = ["--thinking=low", "--config", "custom.yml"];
  expect(readModelOptions("omp", args).effort).toBe("low");
  expect(
    applyModelOptions("omp", args, { effort: "high", serviceTier: "" }),
  ).toEqual(["--config", "custom.yml", "--thinking", "high"]);
});

it("groups OMP thinking deltas and the final snapshot into one readable log row", () => {
  const frames = [
    { type: "message_start", message: { role: "assistant" } },
    {
      type: "message_update",
      assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
    },
    ...["first ", "second"].map((delta) => ({
      type: "message_update",
      assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta },
    })),
    {
      type: "message_update",
      assistantMessageEvent: { type: "thinking_end", contentIndex: 0 },
    },
    {
      type: "message_end",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "first second" },
          { type: "text", text: "done" },
        ],
      },
    },
    {
      type: "tool_execution_start",
      toolCallId: "call",
      toolName: "bash",
      args: { command: "npm test" },
    },
  ];
  const rows = parseRawLogs(
    frames.map((v) => JSON.stringify(v)).join("\n"),
  ).entries;
  const thinking = rows.filter((v) => v.kind === "thinking");
  expect(thinking).toHaveLength(1);
  expect(thinking[0].text).toBe("first second");
  expect(thinking[0].raw).toContain("thinking_delta");
  expect(rows.filter((v) => v.kind === "model").map((v) => v.text)).toContain(
    "done",
  );
  expect(rows.find((v) => v.kind === "tool")?.summary).toContain(
    "bash · npm test",
  );
});
