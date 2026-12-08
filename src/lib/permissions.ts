const permissions: Record<string, { value: string; label: string }[]> = {
  codex: [
    { value: "read-only", label: "只读沙箱" },
    { value: "workspace-write", label: "项目目录可写" },
    { value: "danger-full-access", label: "完全访问（无文件沙箱）" },
    { value: "yolo", label: "YOLO · 跳过审批与沙箱" },
  ],
  claude: [
    { value: "plan", label: "Plan · 只做计划" },
    { value: "default", label: "Default · 按需审批" },
    { value: "auto", label: "Auto · 自动审查操作" },
    { value: "acceptEdits", label: "Accept edits · 自动批准编辑" },
    { value: "dontAsk", label: "Don't ask · 拒绝未授权操作" },
    { value: "bypassPermissions", label: "YOLO · 跳过权限确认" },
  ],
  qwen: [
    { value: "plan", label: "Plan · 只做计划" },
    { value: "default", label: "Default · 按需审批" },
    { value: "auto-edit", label: "Auto edit · 自动批准编辑" },
    { value: "yolo", label: "YOLO · 自动批准全部工具" },
  ],
  qodercn: [
    { value: "plan", label: "Plan · 只做计划" },
    { value: "default", label: "Default · 按需审批" },
    { value: "accept_edits", label: "Accept edits · 自动批准编辑" },
    { value: "auto", label: "Auto · 自动审查操作" },
    { value: "dont_ask", label: "Don’t ask · 拒绝未授权操作" },
    { value: "bypass_permissions", label: "YOLO · 跳过权限确认" },
  ],
  gemini: [
    { value: "plan", label: "Plan · 只做计划" },
    { value: "default", label: "Default · 按需审批" },
    { value: "auto_edit", label: "Auto edit · 自动批准编辑" },
    { value: "yolo", label: "YOLO · 自动批准全部工具" },
  ],
  opencode: [
    { value: "plan", label: "Plan · 分析与计划" },
    { value: "build", label: "Build · 按程序配置执行" },
  ],
  aider: [
    { value: "ask", label: "Ask · 问答，不编辑" },
    { value: "code", label: "Code · 修改代码" },
    { value: "architect", label: "Architect · 设计后交给编辑模型" },
  ],
  omp: [
    { value: "read-only", label: "只读 · 读取与搜索" },
    { value: "default", label: "Default · 沿用 OMP 配置" },
    { value: "yolo", label: "YOLO · 自动执行工具" },
    { value: "write", label: "Write · 自动批准读取和写入" },
    { value: "always-ask", label: "Ask · 工具执行前审批" },
    { value: "always-ask-cached", label: "Ask cached · 记住已批准的目标" },
  ],
  goose: [
    { value: "chat", label: "Chat · 对话，不执行工具" },
    { value: "approve", label: "Approve · 工具执行前审批" },
    { value: "auto", label: "Auto · 自动执行工具" },
  ],
};
export function permissionOptions(kind: string) {
  return (
    permissions[kind] || [
      { value: "read-only", label: "只读分析 / 计划" },
      { value: "workspace-write", label: "允许修改项目" },
    ]
  );
}
export function normalizePermission(kind: string, value?: string) {
  if (value?.toLowerCase() === "yolo") {
    if (kind === "qodercn") return "bypass_permissions";
    if (kind === "claude") return "bypassPermissions";
    value = "yolo";
  }
  const options = permissionOptions(kind);
  if (options.some((o) => o.value === value)) return value!;
  const writable: Record<string, string> = {
    claude: "acceptEdits",
    qwen: "auto-edit",
    qodercn: "accept_edits",
    gemini: "auto_edit",
    opencode: "build",
    omp: "yolo",
    aider: "code",
    goose: "approve",
  };
  return value === "workspace-write"
    ? writable[kind] || value
    : options[0].value;
}
export function parseLaunchOptions(argsText: string, envText: string) {
  const extraArgs = argsText
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const env: Record<string, string> = {};
  for (const line of envText.split("\n")) {
    if (!line.trim()) continue;
    const index = line.indexOf("=");
    const key = line.slice(0, index).trim();
    if (index < 1 || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
      throw new Error("环境变量请按每行 NAME=value 填写");
    env[key] = line.slice(index + 1);
  }
  return { extraArgs, env };
}
export interface TaskDraft {
  supervision?: import("./supervision").SupervisionConfig;
  attachments?: import("./types").Attachment[];
  ephemeral?: boolean;
  temporary?: boolean;
  temporaryPath?: string;
  deviceId?: string;
  providerId: string;
  mode: string;
  agent: string;
  dir: string;
  prompt: string;
  title: string;
  model: string;
  permission: string;
  command: string;
  maxTasks: string;
  resume: boolean;
  argsText: string;
  envText: string;
}
