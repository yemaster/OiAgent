---
title: Agent 支持范围
description: 各 Agent 的历史导入、工具事件和会话恢复能力。
---

OiAgent 会检测程序路径和版本，不自动安装或登录。所有下列程序均可启动任务并保存本次执行记录。

| Agent | 执行记录 | 已有历史导入 | 会话接续 |
| --- | --- | --- | --- |
| Codex | 结构化事件 | 支持，含子 Agent | 原生主会话 |
| Claude Code | 结构化事件 | 支持，含子 Agent | 原生主会话 |
| Qwen Code | 结构化事件 | 支持，含子 Agent | 原生主会话 |
| Qoder CLI CN | 结构化事件 | 支持，含子 Agent | 原生主会话 |
| Gemini CLI | 结构化事件 | 暂不支持 | OiAgent 启动的会话 |
| OpenCode | 结构化事件 | 暂不支持 | OiAgent 启动的会话 |
| Oh my pi（OMP） | 原生 JSON 流式事件 | 暂不支持 | OiAgent 启动的会话 |
| Aider、Goose | 文本输出 | 暂不支持 | 文本上下文 |
| 自定义程序 | 文本或兼容事件 | 不自动识别 | 取决于启动参数 |

## 权限

新建任务和追加消息时，权限菜单按 Agent 区分。Claude Code 包含 Auto Mode；是否可用取决于 CLI 版本、模型和组织设置。不可用时不会自动切换成跳过审批。

权限选项对应原生 CLI：Codex 沙箱级别和 YOLO；Claude 的 plan/default/acceptEdits/auto/dontAsk/bypassPermissions；Qwen 的 plan/default/auto-edit/yolo；Gemini 的 plan/default/auto_edit/yolo；OpenCode 的 plan/build；Aider 的 ask/code/architect；Goose 的 chat/approve/auto。Goose chat 不执行工具，不能等同于可以读取项目的计划模式。额外参数不得覆盖表单管理的输出协议、模型、权限及会话标识。

选择 **YOLO** 时，各程序使用自己的跳过审批模式：

| Agent | 对应模式 |
| --- | --- |
| Codex | `--dangerously-bypass-approvals-and-sandbox`，同时关闭审批和沙箱 |
| Claude Code | `bypassPermissions` |
| Qoder CN | `bypass_permissions`（原生 YOLO 别名） |
| Qwen Code / Gemini CLI | `yolo` |
| Oh my pi | `--approval-mode yolo`，仍遵循 OMP 的显式工具策略 |

YOLO 不会自动启用，也不用于局域网任务。CLI 版本或组织策略仍可能限制该模式。

自定义程序和交互终端使用程序自身权限。OiAgent 的只读菜单不约束任意 Shell 命令。

## Claude Code API 配置

从 Agent 页面进入 **Claude Code API 配置**，添加或编辑服务连接。可以手动填写，也可以点击 **导入 JSON**，粘贴 Claude Code 的 `settings.json` 内容或选择 JSON 文件；应用到表单后再保存。

模型配置按默认模型、Sonnet、Opus、Fable、Haiku 和子代理分别填写，支持显示名称和独立的 **1M** 开关。1M 写入模型 ID 的 `[1M]` 标记，需要上游模型实际支持；连接测试自动去掉该标记后发送简短请求。

**更多配置**提供启动模型、思考强度、请求超时、思考/输出 Token 上限、自动压缩窗口、工具搜索和插件开关。也可以通过 **编辑 JSON** 修改完整配置；未提供表单的字段仍会保留。`model` 与 `env.ANTHROPIC_MODEL` 分别保存。

导入的 `ANTHROPIC_AUTH_TOKEN` 或 `ANTHROPIC_API_KEY` 转入加密密钥存储，不随普通配置保存。配置用于选择此 API 的新会话，同时适用于对话模式和交互终端；不会改写全局或项目的 Claude Code 配置文件。

## Qoder CLI CN

先按[官方安装说明](https://docs.qoder.cn/cli/installation)安装并登录，再在 Agent 程序页刷新。OiAgent 识别 `qodercn` 和兼容命令 `qoderclicn`，也会检查原生安装目录。

- 对话模式通过官方 `@qodercn-ai/qodercn-agent-sdk` 的 daemon 会话运行，兼容移除 SDK worker 的 CLI 1.1.81。显示工具执行、审批和上报的 Token；权限菜单使用 Qoder CN 的原生模式，包含 Auto。运行中切换权限需等待 CLI 确认。
- 需要 Node.js 18+ 和 npm。检测到 Qoder 后，Agent 页面显示 SDK 版本、自动更新开关和手动安装/检查更新按钮。默认进入该页时每天检查一次；更新失败会保留已安装版本，可手动重试。SDK 安装在 OiAgent 私有目录，更新仅用于新会话。
- 任务支持追加消息、恢复原生会话和连接 TUI。终端输入由 Qoder CN 处理。
- 历史记录默认读取 `~/.qoder-cn/projects`；应用启动环境中的 `QODERCN_CONFIG_DIR` 可覆盖该位置。
- MCP 与 Skills 的用户配置位于 `~/.qoder-cn`，项目配置位于 `.qoder`。指令文件使用 `AGENTS.md`，项目还可编辑 `AGENTS.local.md`。
- 默认沿用 Qoder CN 登录。也可在任务环境变量中设置 `QODERCN_PERSONAL_ACCESS_TOKEN`。SDK 认证声明写入权限受限的临时文件，进程结束后删除。

接入依据：[CLI 参数](https://docs.qoder.cn/cli/cli-reference)、[SDK 权限](https://docs.qoder.cn/cli/sdk/permissions)、[会话存储](https://docs.qoder.cn/cli/sessions)。本机核对 CLI 1.1.81、SDK 1.0.56；验证使用无模型请求的握手和本地协议测试。

## Oh my pi（OMP）

安装并登录 `omp` 后，在 **Agent → 扫描** 中检测程序。新建任务、工作流节点和动态协作均可选择 **Oh my pi**。

- 使用原生 `--mode json`，实时显示正文、思考和工具记录；追加消息通过 `--resume` 接续同一会话。
- 模型菜单读取 `omp models --json`，包含提供方和模型支持的思考档位；沿用 OMP 的认证与模型配置。
- 统计每条响应的输入、输出和缓存 Token，并读取当前模型的上下文容量。重复的轮次汇总不会重复计费。
- **只读** 启用读取和搜索，并拦截其他工具调用；动态工作流自己的 MCP 调度与白板工具仍可用。它不是文件系统沙箱。
- **Default** 沿用本机策略；其他选项对应 OMP 的原生审批模式。对话模式下，需要交互确认的操作由 OMP 拒绝；需要逐项确认时连接原生终端，不会自动改用 YOLO。
- MCP 与 Skills 使用用户目录 `~/.omp/agent` 和项目目录 `.omp`，指令文件使用 `AGENTS.md`。动态协作通过运行期间的临时扩展注入 MCP，不修改全局或项目配置。
- 当前保存 OiAgent 启动的对话；不导入既有 OMP 历史，也不回填原生终端中的新增消息。斜杠命令在原生终端执行。

接入依据：[CLI 参数](https://github.com/can1357/oh-my-pi/blob/main/docs/cli-reference.md)、[MCP 配置](https://github.com/can1357/oh-my-pi/blob/main/docs/mcp-config.md)、[审批模式](https://github.com/can1357/oh-my-pi/blob/main/docs/approval-mode.md)。本机验证版本为 OMP 18.18.8，使用本地模拟模型接口验证流式输出、工具执行、MCP 与会话接续，不消耗模型额度。

## 启动参数

高级设置的启动参数按行填写，每行是一个完整参数，不加 Shell 外层引号。含空格的路径、JSON 和模型配置值保持在同一行。环境变量使用独立的环境变量输入框。

Claude Code、Qoder CN 的 `--settings` 支持 JSON 对象和文件路径。OiAgent 合并重复配置，并通过临时 JSON 文件传给程序；原配置文件不变，任务退出后删除临时文件。

Windows 优先使用 `.exe`，标准 npm Node 启动器直接调用对应脚本，避免 `.cmd` 重复处理引号。无法识别的批处理启动器会提示选择原生可执行文件或 Node 入口；需要自行执行 Shell 脚本时使用终端模式。手填启动命令在 Windows 使用系统参数规则，在 macOS / Linux 使用 POSIX 引号规则。

## 多个 Agent 接续

每轮消息可以选用不同 Agent。OiAgent 保留同一个任务的记录，将近期对话和工具结果传给接手程序，各程序保留各自的原生会话 ID。

交接最多包含近期 40 条、约 48,000 字符的记录，不会迁移模型内部状态。额外启动参数和环境变量不会直接移交给另一个 Agent。

自定义 CLI 的参数与事件格式见[自定义 Agent 接入](../agent-integration/)。

## 用量与子会话

Codex、Claude Code、Qwen Code、Qoder CLI CN、Gemini CLI、OpenCode 和 Oh my pi 可记录已上报的 Token；Aider、Goose 当前使用文本输出，用量显示「未上报」。自定义程序只有输出兼容用量事件时才有统计。

子 Agent 记录独立计量，通过父会话继续操作；不提供子会话的继续按钮，避免误续父会话。

## 官方接口依据

- [Codex 事件协议源码](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/protocol.rs)：调用 ID、子 Agent 父线程关系。
- [Claude Headless](https://code.claude.com/docs/en/headless)、[Subagents](https://code.claude.com/docs/en/sub-agents)：stream-json、工具内容块及子会话。
- [Qwen Headless](https://qwenlm.github.io/qwen-code-docs/zh/users/features/headless/)：stream-json 与无头模式。
- [Gemini Headless](https://geminicli.com/docs/cli/headless/)、[配置](https://geminicli.com/docs/reference/configuration/)、[输出类型源码](https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/output/types.ts)：message、tool_use、tool_result、result 及统计字段。
- [OpenCode CLI](https://opencode.ai/docs/cli/)、[run 源码](https://github.com/anomalyco/opencode/blob/dev/packages/opencode/src/cli/cmd/run.ts)：run --format json、part 事件、每步 Token 及会话 ID。
- [Aider 选项](https://aider.chat/docs/config/options.html)、[聊天模式](https://aider.chat/docs/usage/modes.html)：单次 message、ask 模式、关闭自动提交。
- [Goose CLI](https://github.com/aaif-goose/goose/blob/main/documentation/docs/guides/goose-cli-commands.md)：run、text 输出及模型选项。

核对日期：2026-10-08。本机已安装 Codex、Claude Code、Qwen Code，历史扫描通过；新增四个程序未安装，已验证启动参数和合成协议事件，没有进行真实模型调用。CLI 未来变更需要更新适配器。

## MCP 与 Skills

点击页面右上角的 Agent／范围切换入口，选择配置对象。MCP 服务器与 Skills 分栏管理。两类配置分别搜索；点击列表项进入编辑，右侧「…」提供移除操作。MCP 的新增、编辑在表单页完成，高级 JSON 默认折叠。Skills 的「…」菜单可导入文件夹、复制配置路径；已有 Skill 直接在文件标签中编辑。

### AI 帮写 Skill

在 Skill 编辑器点击「AI 帮写」，打开编写弹窗。编写要求默认填入当前文件的 `description`，可直接修改。使用「设置偏好 → LLM API」中的模型，当前 Skill 内容与所选参考会发送给该服务。

「参考 Skill」可选公开示例，也可粘贴 GitHub 的 `SKILL.md` 文件链接；支持 `github.com/.../blob/.../SKILL.md` 和 `raw.githubusercontent.com/.../SKILL.md`。旁边的来源入口可浏览 Anthropic 和 OpenAI 的公开 Skills。只读取指定文件，不会安装参考 Skill，也不会下载或执行附带脚本。私有仓库和其他网站暂不支持。

生成后在弹窗内比较当前内容与 AI 建议。关闭弹窗保留编写要求和生成结果，可再次打开继续。选择「应用到编辑器」后仍需保存；「放弃」保留原文。生成期间修改了原文，需要重新生成后才能应用，避免覆盖新内容。参考链接读取失败或模型返回格式不正确时会报错，不会用缺少参考的内容替代本次生成。

## 账户配额

底部右侧的“额度”可集中查看本机账户限额，按 Agent 显示周期、已用比例、剩余额度和重置时间，并提供刷新及 Agent 管理入口。暂未上报的额度会显示对应状态，不视为零。Agent 页面仍在取得限额时显示相同进度条。任务 Token 用量不等于账户配额。

- Codex：通过官方 [App Server](https://developers.openai.com/codex/app-server) 的 `account/rateLimits/read` 查询；通常需要 ChatGPT 账户登录。
- Qoder CN：通过官方 [SDK 用量接口](https://docs.qoder.cn/cli/sdk/references-python) 查询套餐、加量包和组织额度；旧版 CLI 可能不支持。
- Claude Code：读取任务运行时返回的 [RateLimitEvent](https://code.claude.com/docs/en/agent-sdk/python#ratelimitinfo)，仅在包含使用比例时显示。自定义 API 配置的事件不计入程序默认账户配额。

配额查询不发送任务消息。Codex、Qoder CN 结果缓存一分钟；Claude 使用最近十分钟内收到的事件，已重置的窗口自动隐藏。数值以服务实际返回的数据为准。
