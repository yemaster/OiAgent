import { readFileSync } from "node:fs";

// Loaded only for this OiAgent invocation; never installed in OMP's user config.
export function install(pi, config, emit) {
  let lastModel = "";
  const reportModel = (_event, ctx) => {
    if (!ctx.model) return;
    const frame = {
      type: "oiagent_omp_state",
      model: ctx.model.id,
      provider: ctx.model.provider,
      contextWindow: ctx.model.contextWindow,
    };
    const text = JSON.stringify(frame);
    if (text !== lastModel) {
      lastModel = text;
      emit(text + "\n");
    }
  };
  pi.on("session_start", reportModel);
  pi.on("turn_start", reportModel);
  if (config.readOnly) {
    pi.on("tool_call", (event) => {
      if (
        !["read", "grep", "glob"].includes(event.toolName) &&
        !config.mcpPrefixes.some((prefix) => event.toolName.startsWith(prefix))
      ) {
        return { block: true, reason: "OiAgent: 当前任务仅允许读取与搜索。" };
      }
    });
  }
}

export default function (pi) {
  const config = JSON.parse(
    readFileSync(new URL("./oiagent.json", import.meta.url), "utf8"),
  );
  install(pi, config, (text) => process.stdout.write(text));
}
