# OiAgent 网站

独立的项目首页与使用文档，使用 Astro + Starlight 构建。与桌面应用分开安装、开发和打包，不调用 Tauri，也不读取本机 Agent 数据。

## 文档维护

所有使用说明、Agent 接入协议、插件开发和发布文档统一维护在 `src/content/docs/docs/`。新增页面后，在 `astro.config.mjs` 中配置侧栏入口。仓库根目录不再维护另一套 `docs/`。

文档页面之间使用相对链接，README 面向用户的入口指向 `https://oiagent.yemaster.cn/docs/`。修改后执行构建和链接检查；无需同步第二份 Markdown。

## 本地运行

需要 Node.js 22.12+。

```sh
cd website
npm ci
npm run dev
```

默认地址为 `http://localhost:4321/`，文档入口为 `/docs/`。

| 内容 | 位置 |
| --- | --- |
| 首页入口 | `src/content/docs/index.mdx` |
| 首页展示与工作区示例 | `src/components/HomeHero.astro`、`HomeSections.astro`、`WorkspacePreview.astro` |
| 文档内容 | `src/content/docs/docs/` |
| 文档首页与位置导航 | `src/components/DocsIndex.astro`、`DocPageTitle.astro` |
| 顶部导航与页脚 | `src/components/SiteHeader.astro`、`SiteFooter.astro` |
| 侧栏与站点配置 | `astro.config.mjs` |
| 主题变量与组件样式 | `src/styles/theme.css` |

首页以工作区示例为主体，接着提供任务、协作与配置入口。工作区示意使用固定示例内容，默认展示任务对话，可切换任务列表和文件视图；协作分工是可配置工作流的示例，不连接本机程序。标签以浅背景和文字对比区分选中状态，与桌面端保持一致。

文档首页按任务与项目、配置与连接、开发与扩展组织入口；文章保留左侧导航、位置导航、右侧章节目录和上下篇链接。搜索、主题选择、移动端目录及示例标签继续复用 Starlight 的键盘交互，不新增客户端框架。浅深色主题、窄屏和减少动态效果使用同一套样式变量。

```sh
npm run build
npm run check:links
npm run preview
```

`dist/` 是可直接部署的静态产物，包含页面、代码高亮、Pagefind 搜索索引和本地资源。搜索请在构建后的预览环境中使用。

## GitHub Pages

1. 将仓库推送到 GitHub。
2. 在仓库 **Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**。
3. 推送 `website/` 的修改到 `main`，或手动运行 **Documentation website** 工作流。
4. 部署成功后，访问工作流显示的网站地址。本仓库默认地址为 `https://oiagent.yemaster.cn/`。

工作流先构建并检查站内链接，然后上传 `website/dist/` 并部署。Pull Request 只构建检查，不发布。它不触发桌面安装包发布。

`PAGES_SITE` 控制站点域名，`PAGES_BASE` 控制部署路径。本地和 CI 默认使用 `https://oiagent.yemaster.cn` 与 `/`，PR 也按同一路径构建。绑定自定义域名后，不再使用 `/OiAgent` 仓库前缀。

仓库 **Settings → Pages → Custom domain** 应设置为 `oiagent.yemaster.cn`，域名的 DNS 指向 GitHub Pages。`public/CNAME` 随构建产物保留域名记录；Actions 部署仍以仓库 Pages 设置为准。更改域名或路径后需要重新构建部署，直接移动旧产物不会修正资源地址。

如需部署到其他仓库的子目录，在构建和链接检查时都设置 `PAGES_SITE`、`PAGES_BASE`。检查脚本会验证 canonical URL、页面链接、锚点和资源，防止错误前缀进入发布产物。

品牌资源复制自根目录的 `public/brand/` 与 `public/favicon.png`，更新品牌时同步。Agent 图标来自项目已有的 Lobe Icons 资源，来源及许可保存在 `public/agents/`。
