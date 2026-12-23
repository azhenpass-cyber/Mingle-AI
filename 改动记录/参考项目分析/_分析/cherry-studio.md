# Cherry Studio 源码分析：面向 Mingle AI 的架构与 UX 借鉴

> 分析对象：`E:\参考项目\cherry-studio`（shallow clone，单提交 `c4d69bd`，`package.json` 版本 **2.2.10**）。本次只读分析，未安装依赖、未构建/启动、未修改源码，也未读取 `E:\codex\chat-app`。Mingle AI 的判断仅依据任务描述（Windows Electron + React、本地优先、角色扮演/生图工作台），未确认其内部实现；相关建议均按“若尚未具备”表述。

## 1. 项目概览

| 维度 | 结论 |
|---|---|
| 定位 | 通用桌面 AI 工作台：多模型对话、Assistant、Agent、知识库、MCP/工具、图片生成、翻译、笔记、定时任务、IM Channels 等 |
| License | **AGPL-3.0**；README 说明社区版商用须遵守 AGPL，另提供付费商业豁免（`LICENSE`、`README.md:188-194`） |
| 版本/栈 | Electron **45.8.2**、React **19.3**、TypeScript **5.9**、electron-vite **6**、Vite **8**、TanStack Router、Tailwind **4**、TipTap、Vercel AI SDK + 多 `@ai-sdk/*`、Packages 内 `@cherrystudio/ui` |
| Redux | **当前无 Redux 依赖**。`src/main/data/db/schemas/mcpServer.ts` 注释写明 “Migrated from Redux state.mcp.servers”；现为自定义 DataApi hooks + Preference/Cache + React 局部状态/Context |
| 数据层 | 主进程 `better-sqlite3` + Drizzle ORM + WAL + FTS5；知识库另有 per-base `sqlite-vec` 索引；不是以 IndexedDB 为主库 |
| 仓库规模 | pnpm monorepo；`src/{main,preload,renderer,shared}` + **50** 个 `packages/*`（其中 **34** 个 `agent-runtime-*`）；provider 注册表含 **70** 家/provider、**1047** 条模型、**2064** 条 provider-model override；约 1.66 万跟踪文件，`src` 8344、`packages` 3932、测试类文件 3787（含生成物/夹具，未清洗） |
| 平台/产物 | Windows x64/arm64 的 NSIS + portable；macOS x64/arm64 的 dmg/zip；Linux x64/arm64 的 AppImage/deb/rpm（`electron-builder.yml`） |
| 发布/更新 | `electron-builder`，generic feed `https://releases.cherry-ai.com`；GitHub Actions `release.yml` 校验 tag 与 `package.json` 版本并确认 CI 通过；客户端 `AppUpdaterService` + `electron-updater`，latest/RC/beta 通道，约每 4 小时检查并加 15% jitter，失败退避，**不**在退出时自动安装 |
| 移动端 | iOS/Android 为独立仓库 `CherryHQ/cherry-studio-app`（README:41,155）；本仓库桌面端提供 Phone Remote/配对，不把桌面 UI 当作移动端布局 |

## 2. 核心架构

### 2.1 进程边界与 IPC

- 主进程 `src/main` 按封闭目录分层：`core`（生命周期/IoC、WindowManager、Job/Scheduler、日志、preboot）、`data`（SQLite、Cache、Preference、DataApi）、`ai`（Provider、Stream、MCP、Agent）、`features`（knowledge/browser/fileProcessing 等大域）、`services`、`ipc`、`i18n`。服务通过 `application.get('XxxService')` 解析，阶段分 Background/BeforeReady/WhenReady。
- `src/preload/preload.ts` 以 `contextBridge` 暴露 `window.api`；`src/preload/ipc.ts` 提供极薄的 `window.api.ipcApi` 通用传输。主进程 `IpcApiService` 用单一 `IpcApi_Request` 通道 + `IpcRouter` 做精确路由和 Zod 校验，并统一包装 `{ok,data|error}`；发送前 `validateSender` 校验来源 frame，拒绝非本应用 renderer。
- 两条业务边界应区分：**DataApi** 是 SQLite 业务数据的 RESTful CRUD 层（`/topics`、`/providers/:id`；`src/main/data/api` → handler → service → Drizzle），带重试、超时、分页、数据变更通知；**IpcApi** 是命令/副作用层（`ai.stream.open`、文件选择、备份、MCP 等），不得把外部副作用塞进 DataApi handler（`docs/dev/references/data/data-api-overview.md`）。
- 不直接暴露 WebContents；IpcContext 只带受管 WindowId。窗口/导航由 `setWindowOpenHandler(deny)`、`will-navigate`、`will-frame-navigate` 守卫（`src/main/core/window/nativeWindow.ts`）。但主窗口 `webPreferences` 为 `sandbox:false`、`webSecurity:false`、`webviewTag:true`、`allowRunningInsecureContent:true`（`windowRegistry.ts`），这是明确的安全取舍，见第 4 节。

### 2.2 状态、缓存与数据

- 四类数据系统各司其职：**BootConfig**（preboot 同步 JSON，用于路径/Chromium 参数）、**Cache**（内存 / 跨窗口 shared / persist；renderer persist 写 localStorage，main persist 写 `cache.json`）、**Preference**（SQLite `preference` 表 + 变更广播）、**DataApi**（SQLite 业务数据）。
- `usePreference` 基于 `useSyncExternalStore`，支持 optimistic 写入和失败回滚；`useCache/useSharedCache/usePersistCache` 提供分层缓存；业务读取用 `useQuery/useMutation/useInfiniteQuery`。这解释了“无 Redux”下的跨窗口同步方式。
- 主库 `DbService` 在启动时 `journal_mode=WAL`、`foreign_keys=ON`、`busy_timeout=5000`，执行追加式 migration、seeding、启动修复；单连接同步 better-sqlite3 有慢查询诊断探针，但大结果集仍可能阻塞主线程（`DbService.ts` 注释）。
- 业务 schema 以领域表为中心：`assistant`、`topic`、`message`、`prompt`、`user_provider`、`user_model`、`knowledge_*`、`mcp_server`、`agent*`、`painting`、`job` 等；`message` 用 `parentId` 邻接表 + `siblingsGroupId` 表示分支，`topic.activeNodeId` 指向当前节点，并配 FTS5 全文索引（`schemas/message.ts`、`topic.ts`）。

### 2.3 模型适配与流式输出

- Provider 目录在 `packages/provider-registry` 中维护为三份 JSON：`providers.json`（连接/routing）、`models.json`（模型元数据）、`provider-models.json`（每家 provider 的模型 override/价格/能力）。`ProviderRegistryUpdaterService` 每 6 小时只远程更新**模型元数据**，并明确“routing 保持内置，未签名数据不能控制凭据目的地”。
- `src/main/ai/provider/config.ts` 负责把 provider/model/endpoint/auth 解析为 AI SDK 配置；`endpointConfigs` 按 endpoint 存 baseUrl/dialect，`adapterFamily` 决定 SDK 适配器。`AiService` 统一暴露 text/embedding/rerank/image/model list/check 等操作。
- 流式聊天以 `topicId` 为键：renderer 发 `ai.stream.open` → `AiStreamManager.dispatch/ send` → 每个模型一个 `StreamExecution` → `AiService.streamText` → AI SDK；主进程 `AiStreamManager` 持有活动流、订阅者、重连投影、中止、排队 steering 和最终持久化。关闭/崩溃 renderer 不会中止主进程的流，回复由 `PersistenceListener` 落库（`docs/dev/references/ai/stream-manager.md`）。
- 聊天支持同话题多模型并行回答（`mentionedModelIds`，每模型一个 execution）；话题内一个活跃流，订阅者平等，适合“多窗口同时看同一回答”。

### 2.4 工具、MCP 与 Agent

- 普通 Assistant 通过 `assistant.settings` 绑定模型/提示词/知识库/MCP：`mcpMode` 为 `disabled|auto|manual`（默认 manual），`mcpServerIds`、`knowledgeBaseIds` 通过关系表关联（`shared/data/types/assistant.ts`）。
- MCP 是一等公民：`McpServer` 支持 `stdio`、`sse`、`streamableHttp`、`inMemory`；`ExternalMcpConnection` 含 OAuth、回调服务器、transport 回退（如 SSE↔StreamableHTTP）；`McpRuntimeService` 管理连接/重试/健康检查，`McpCatalogService` 维护工具目录与 `mcp.tools.<serverId>` 共享缓存。UI 支持 JSON 配置粘贴、DXT/MCPB 包导入、本地工具的发现、协议链接安装、信任确认（展示命令/参数/env）、工具/提示词/资源/日志标签页。
- 内置工具通过统一 `ToolRegistry` 暴露：`web_search`/`web_fetch`、`kb_search`/`kb_read`/`kb_list`/`kb_manage`、文件读写、图片生成、计划/协作等；工具审批由主进程权威判定，renderer 只能提交决定再回读。MCP 交互（elicitation/sampling/roots、长任务）也有请求作用域 host。
- Agent 是比 Assistant 更重的执行体：`agent` 表保存 instructions、model/planModel/smallModel、disabledTools、configuration；`agent_workspace` 保存工作目录；`AgentSessionRuntimeService`/`AgentService` 管理会话、任务、workspace、fork。运行时既有 `aiSdk`，也有 Claude Code、Pi Durable、Codex、Cursor 及大量 ACP harness（34 个 runtime 包），并支持定时任务、Channels、Skills、后台/子 Agent。其复杂度显著高于 Mingle 所需。

### 2.5 知识库与文件处理

- `src/main/features/knowledge` 是独立域：`KnowledgeService` 只是生命周期 facade，ingestion、pipeline（sources → readers → indexing → vectorstore）、query、tasks 分层。每个 base 的路径为 `{baseId}/raw/` + `.cherry/index.sqlite`；业务状态在主导 `knowledge_base`/`knowledge_item`，向量索引是可重建投影。
- 检索 `KnowledgeQueryService.search`：无 embedding 模型时 BM25-only，有则 hybrid；先 over-fetch（topK×5，上限 200），按可见性过滤、rerank（可选的 rerank 模型），再截断 topK 并应用 relevance threshold。索引是七表 SQLite（含 `search_text_fts`、`embedding`），不是通用向量数据库。
- 导入支持 file/directory/url/note；目录展开、URL 抓取、Note 快照；PDF/Office/EPUB 等经 `fileProcessing` 的 MinerU、Doc2X、PaddleOCR/Tesseract、本地文档等处理器转 Markdown，重任务 out-of-process 执行。断点策略：索引/重索引 job `recovery:'abandon'`，重启不自动续跑，避免自动花 embedding 钱，停在 failed 由用户恢复。
- 面向 Agent 的工具是 `kb_search/kb_read/kb_list/kb_manage`，不是把整库内容无脑塞 prompt（`mcp/servers/cherryKnowledgeTools.ts`）。

### 2.6 图片生成

- UI 入口 `renderer/pages/paintings/PaintingPage.tsx`：Artboard + Prompt/PaintingComposer + Gallery/History + 模板/prompt presets，支持 mask 编辑、步进/尺寸等模型专属字段；生成后自动折叠 prompt dock、切页可恢复生成状态（`painting.generation.<id>` cache），生成中可取消。
- 表单不是硬编码：`useImageGenerationSupport` 读取 provider registry 的 `image-generation-support`，`form/fieldRegistry.ts`、`PaintingFieldRenderer.tsx` 按模型能力渲染字段；`ProviderCustomHeaderDrawer`/`providerImageEndpoints.ts` 把 image-generation 与 image-edit baseUrl 分开配置。
- 主进程 `AiService.generateImage` 按 registry 的 transport/mode 分流；异步 submit/poll 的自定义 transport 交给 `imageGenerationJobHandler`，结果写入 FileEntry 并由 `painting_file_ref` 关联“已完成回执”，输入/输出都不直接塞 painting 行。`PaintingService.create/update` 以文件引用持久化。
- 重要限制：该异步 job 明确 `recovery:'abandon'`，崩溃/重启不续跑，避免重复提交计费；生成中关闭应用可能丢失本次输出（设计权衡，非 bug）。

## 3. 关键机制（路径与符号）

### 3.1 Provider/模型配置、连通性与密钥

- **配置界面**：`pages/settings/ProviderSettings` 采用“左列表 + 右详情”。`ProviderSettingsPage` 支持 `?id=` 深链定位、上次选择持久化、自定义 provider 创建后进入 `ProviderApiSetupDialog` 三步向导（API Key → 拉取并勾选模型 → 验证并启用）。`ConnectionSettings/AuthenticationSection` 按登录型/API Key 型/本地型 provider 切换表单；`ApiKey.tsx` 显示掩码、hover 复制/编辑、多 key 列表；`ApiHost.tsx`/`ApiHostFields.tsx` 支持主 endpoint host、Anthropic host、Azure apiVersion、自定义 headers/更多 endpoint、恢复默认；`ProviderCustomHeaderDrawer` 支持列表/JSON 两种 header 编辑。
- **连通性检测**：`ModelList/useHealthCheck.ts` 批量检查、`useProviderConnectionCheck.ts` 单模型检查；`checkModelsHealth` 对每个模型并行跑所有 credential，默认 15s 超时（5-60s 可调），逐行流式回传结果。`AiService.checkModel` 按模型类型选择探针：Ollama 专属探测、rerank、embedding、图片生成/编辑（编辑-only 用 64×64 白色 PNG），其余文本用流式/非流式 `test/hi`；`maxRetries:0`，避免探测产生重试费用。结果为 Key 级通过/失败 + latency；`ApiKeyCheckResults` 可启用/停用单 key。模型类型若会真实生图/视频/音频，UI 通过 `getModelHealthCheckSkipReason` 跳过或提示费用。
- **模型列表**：`ModelListSyncDrawer` + `useProviderModelPullReconcile` 拉取远端模型并与本地模型 diff，支持批量添加/移除、清理 stale、默认模型、按类型筛选；`modelsApiUrls` 可为模型列表单独设 URL。`AiService.listModels` 对 login/registry 型 provider 直接返回随包目录，其余调用远端，并可与 registry 模型合并。
- **URL 规范化**：`shared/utils/api/format.ts:formatApiHost` 去尾斜杠、检测已有 `/v1` 等版本、无版本则补 `/v1`；`formatOllamaApiHost` 去掉 `/v1`、`/api`、`/chat` 再补 `/api`；`formatApiKeys/splitApiKeyString` 处理逗号、换行、转义。`providerImageEndpoints.ts` 单独维护图片生成/编辑 endpoint，`useProviderDeepLinkImport` 导入时也先经这些函数推导真实 host，并在确认弹窗披露目标 host、处理重复 provider/key。
- **密钥存储/安全**：`user_provider.apiKeys` 是 JSON 列，`ProviderService.resolveApiKey` 直接读写并做 round-robin；key 在 UI 用 `maskApiKey` 掩码，在日志/快照中以掩码标识。**此路径未见 safeStorage 或加密**。相对地，MCP OAuth、Local Agent env、设备身份、Copilot token 使用 Electron `safeStorage`。这是很值得区分的不对称设计。
- **模型目录维护**：provider preset 在代码审查中随包发布；模型元数据远程热更新（6 小时）但路由/inline provider 不远程改；ingest 有 schema 版本、app 版本区间与 Zod 校验、失败回退内置目录（`ProviderRegistryUpdaterService`、`packages/provider-registry/src/registry-loader.ts`）。

### 3.2 聊天、助手、话题、窗口与提示词

- 助手/话题/消息三层：`assistant`（persona/prompt/model/context 配置）+ `topic`（对话线程、assistantId、groupId、activeNodeId）+ `message`（树节点、UIMessage parts、模型快照、usage、compaction 摘要）。Prompt 是独立表，带 visibility 与 `prompt_binding`（可限定给 Assistant/Agent）；聊天输入支持 `/` 调取 prompt 片段。
- **分支与比较**：消息树 + `TopicBranchPanel` + `TopicMessageFlowCanvas`（DAG 流图）支持分支、重新生成、编辑后重发、多模型回答对比；`TopicRightPane` 放资源/分支/引用，形成“左侧话题—中间消息—右侧资源/分支”的三栏阅读结构。
- **多窗口**：`WindowManager` 支持 default/singleton/pooled 生命周期与暖池、预创建、隐藏保活；`WindowType` 包括 Main、SubWindow、QuickAssistant、Selection 系列、Screenshot、DatabaseUpgrade、McpBrowser。主窗口有浏览器式 tabs（route/webview，支持 pin/休眠/LRU/恢复滚动位置，见 `shared/data/cache/cacheValueTypes.ts`、`hooks/tab/useTabs.ts`），可把话题/功能拆到子窗口；另支持 Quick Assistant、划词/截图工具、全局快捷键与命令注册表。
- `AiStreamManager` 在 main 持有流与最终持久化；`ai.stream.open/attach/detach/abort` 与 `ai.projection.*` 支撑重连和快照/增量。每条消息最终由主进程写入 SQLite，再经 DataApi 查询刷新 renderer。

### 3.3 导入导出、备份与迁移

- 设置 `DataSettings` 提供：ChatGPT/Claude 会话 JSON 导入、DeepSeek Agent 导入、Claude Code/Codex/OpenCode/DSH/WorkBuddy 本地历史导入；导出为 Markdown（含图片/推理）、纯文本、图片、DOCX，以及 Notion、Obsidian、Joplin、Siyuan、语雀等目标。导出入口和菜单项可在设置中开关；有单导出互斥锁。
- 备份 `BackupService` + `LegacyBackupManager`：手动/自动备份为 zip，包含主库、`cache.json`，非 slim 模式还含 `IndexedDB`、`Local Storage`、Data 文件；`slim` 只留 `cherrystudio.sqlite` + `cache.json`。自动备份支持 local dir、WebDAV、S3、坚果云，按 interval + start minute 调度，有重试与保留策略。
- 恢复不是直接覆盖：staging 到 `work.sqlite`，写 `restore-journal.json`，在 preboot 无 DB 连接时原子 rename，并处理崩溃恢复/回滚；活跃会话/写者未 quiesce 时会拒绝（`data/db/restore/README.md`、`core/preboot/backupRestoreGate.ts`）。恢复会替换当前 profile，不合并。
- 迁移：v1（Redux/Dexie/ElectronStore）转换器已退役；旧 profile 需先经固定版本 2.2.2（更旧需 1.9.13），新版本只检测并引导，不再带 converter；v2 schema 用追加式 Drizzle migration（`docs/dev/references/data/v2-migration-guide.md`）。用户数据目录 relocation 通过“保存请求—重启—停机窗口整树复制/切换—提交”完成，并有回滚/所有权 marker（`services/userDataRelocation/README.md`）。工程投入很大，也留下历史兼容负担。

### 3.4 主题、i18n、布局、设置、可访问性与移动端

- 外观：亮/暗/跟随系统、主色、窗口透明样式、菜单呈现方式（Cherry/Native）、系统标题栏、缩放、UI/代码字体、聊天/Agent 列表左右位置、自定义 CSS；自定义 CSS 走版本化选择器（DESIGN.md 有 token/语义文案/交互规范）。`useTheme` 为 Context；`@cherrystudio/ui` 提供统一 Button/Dialog/Combobox 等和 token。
- i18n：`renderer/i18n/locales` 有 **18** 种语言（含 zh-CN/zh-TW、en-US、ja、ko、de 等）；i18next flat key（key 不拆路径），另有 `i18n:check`、硬编码字符串检查、未使用 key 检查、同步脚本。主进程也有独立 locale。
- 设置信息架构：`components/settingsMenu.ts` 是唯一菜单源，分组（头部/内置工具/个人/自动化/其他）约 25 项；`SettingsPage` 带 Settings Search（独立搜索索引、定位并滚动/高亮）、窄容器变成抽屉、不把搜索框塞进每个页面。主题、快捷键、数据和关于页的搜索入口都统一。
- 可访问性：共用 primitives 承担焦点/禁用/选中/加载态；大量 `aria-label/aria-live/aria-expanded`、`inert` 背景、焦点作用域与键盘层、`prefers-reduced-motion` 样式；DESIGN.md 要求不只靠颜色表达状态。未确认是否做过完整 WCAG/屏幕阅读器验收，代码里有持续测试但非正式无障碍证书。
- 响应式/移动端：桌面端主要是容器查询（如 settings、file preview、pane）适配窄窗口，并未把完整手机布局作为本仓库目标；手机能力在独立 App + Phone Remote/局域网配对/远程访问模块中实现。

### 3.5 图片生成入口与任务处理（补充）

- 入口是侧栏 Launchpad/绘画页；模型选择器按 `image-generation-support` 过滤；模板/prompt presets 可复用；生成请求经 `usePaintingGenerationSubmit` 调 `ai.image.generate`，主进程记录 usage，失败返回结构化 `paintingGenerateError`；cancel 通过 requestId abort。生成结果以 `painting` 回执 + `painting_file_ref`（input/output）保存，Artboard 用内部 file 协议加载；未引用输入按 cleanup policy 回收。Mingle 若已有生图页，最值得移植的是“模型能力驱动动态表单 + 任务状态持久化 + 文件引用 + 生成后可取消/恢复”的组合，而非照搬其绘画 UI 细节。

### 3.6 更新、发布、日志与错误诊断

- 自动更新 `AppUpdaterService`：自动检查在主进程（窗口关闭仍工作），启动后 5s 首查，4h 周期 + jitter，失败 5/10/20/40/60min 退避；按用户区域选择 feed / 请求头，支持 latest/beta/rc 与测试计划，可中止下载；portable 不检查。`autoInstallOnAppQuit=false`，必须用户点“立即安装”；更新失败/feed 不匹配有分类与日志，不把 manage feed 的旧版本当 latest。更新说明在 About 页展示，并写 DB 通知。
- 发布：electron-builder 配置三平台产物与 `publish: generic`；`.github/workflows` 包含 release/prepare-release/nightly/auto-release-build/changeset 等。签名/公证由 `scripts/packaging` 调用，仓库里的实际证书/凭据未检查（**未确认**当前发布签名状态）。
- 日志：main/renderer 各有 `LoggerService`；winston + daily-rotate-file，按天分 app/app-error，单文件 10MB，默认保留 30 天（可选 7/14/30/90），开发/`CS_DIAGNOSTICS` 可提级；renderer 通过 `<meta name="logger-window-source">` 标志窗口/模块来源。
- 错误上报：Sentry 走**同意开关**（默认 `app.privacy.data_collection.enabled=true`，可关）与预算/去重/采样；`sendDefaultPii:false`、allowlist integrations、路径规范化与 `sanitizeSentryEvent`；未同意不发。设置页有 Doctor：分 quick/live/deep 检查，覆盖 config/network/provider/storage/MCP/logs/runtime/permission；部分检查可修复（如重启 MCP），需确认的操作会再验证目标；诊断 bundle 按 dataClass 区分 display/copy/export/upload，上传需显式同意。

## 4. UX/交互亮点与问题

### 亮点（值得借鉴）

1. **Provider 三步向导**把“填 Key、拉模型、测通再启用”连成一次 task-oriented flow；不是把用户丢进一页 JSON。对 Mingle 的 BYOK（尤其生图服务）极有价值。
2. **Key 级健康检查**：一个 provider 多 Key、同模型逐 Key 并行、结果带 latency、可单独禁用坏 Key；比“整家 provider 红/绿”更可操作，也天然支撑 round-robin。
3. **模型同步抽屉**：远端列表/本地已添加/可移除/过期项一屏 diff；批量添加、清理、按用途筛选，避免模型很多时的复选框地狱。
4. **图片工作台的状态连续性**：生成后折叠 prompt dock 给画布让位；换页/换话题后从缓存恢复 spinner 与结果；生成可取消；结果以回执 + 文件 ref 保存，适合“灵感不断、反复迭代”的创作流。
5. **对话是树不是列表**：分支、重生成、多模型比较、流图与右侧资源面板共存；这对角色扮演的“多版本剧情/不同模型对戏”也可直接映射为分支/对比，而不是线性聊天。
6. **设置可搜索、命令可搜索、快捷键可注册**：`settingsMenu` 单一数据源 + Settings Search；`CommandProvider` 有 scopes/context 与可配置 keybinding；launchpad/sidebar shortcuts 可重排。用户不必记住 25+ 个设置页。
7. **失败可解释**：错误分类、结构化错误码、Doctor 的 evidence/dataClass、备份/更新/索引的失败分类，体现了“告诉用户哪类问题、能否修、要不要花钱”的 UX，而不是只弹 toast。

### 问题/代价（不要忽略）

1. **信息架构膨胀**：普通聊天之外还有 Agent/Work/Projects/Local Agents/Extensions/MCP/Skills/Plugins/Channels/API Gateway/Phone Remote 等概念；设置 25 项、侧栏可自定义 shortcuts/launchpad、tabs/右 panel/子窗口并存。新用户认知负担高，老用户也容易出现“功能在哪”问题。
2. **安全默认值偏开发工具**：主窗口 `sandbox:false`、`webSecurity:false`、`webviewTag:true`、`allowRunningInsecureContent:true`；虽有 contextIsolation、来源校验和导航守卫，但不能照搬到以角色卡/图片/用户内容为主的消费型工作台。Provider key 明文入库、备份 zip 未见加密；MCP OAuth/Agent env 却用 safeStorage，保护级别不一致。
3. **探测可能烧钱/耗时**：批量检查是 models × keys；text 探针会真实请求，图片探针会提交生成（即使随后取消），虽有 skip 规则与 maxRetries 0，仍可能产生账单或触发限流；需要清晰的费用/影响提示与并发上限。
4. **备份/恢复复杂且有历史债**：v1 backup 代码被注释为 deprecated/messy，v2 迁移/恢复要处理 journal、指纹、WAL、staging、preboot；旧 v1 用户还要经过固定 2.2.2/1.9.13 桥接。对后来者应吸收“manifest + 版本 + staging + 回滚”的思想，但不要复制整条历史链。
5. **同步 SQLite 主线程**：`better-sqlite3` 同步执行，慢查询/大结果会卡主进程；生产环境诊断依赖 `CS_DIAGNOSTICS`/慢查询探针，说明这是持续风险。Mingle 若把生图历史/大消息塞进主库，需要分页/后台任务/归档策略。
6. **异步图片 job 非崩溃可恢复**：job 框架本身可持久化，但 image-generation 明确 `abandon`；用户可能以为“后台任务”会像 Agent 任务一样重启恢复，实际不会。UI 应与能力边界一致，或在未来以 painting 持久目标换成 `retry`。
7. **模型能力配置复杂**：多 endpoint、dialect、adapterFamily、authType、registry override、remote metadata 很强大，但排障要跨四层；对 Mingle 这样的双模态（chat + image）工作台，过早泛化会拖慢迭代。
8. **可访问性不是“做了就有”**：有 reduced-motion、aria、focus scope 和测试，但没有看到统一 WCAG 审计/强制门槛；大量自定义布局与弹层（settings search、paints、MCP trust）仍需要专门键盘/读屏回归。

## 5. 与 Mingle AI 对比与可借鉴清单

> 前提：Mingle = Windows Electron + React、本地优先、角色扮演 + 生图。以下不假设 Mingle 已具备或未具备某功能；请按现状取用。

| 维度 | Cherry Studio | Mingle 应关注的点 |
|---|---|---|
| 产品形态 | 横向通用平台，功能广度优先 | 垂直创作工作台，**场景闭环优先**；不要让平台功能盖过角色/剧情/生图主路径 |
| 模型接入 | 70 家 preset、多 endpoint、多 key 轮换、能力探针、远程模型目录 | 吸收 **配置体验/验证/URL 规范化/多 key**，不要吸收 70 家维护成本 |
| 存储 | 主进程 SQLite 为权威，DataApi 统一读写，Cache/Preference 分离 | 若 Mingle 仍在 IndexedDB/localStorage，至少把**角色卡/会话/生图历史**迁到可备份、可迁移的权威存储；可先模块化，不必一次复制全套 DataApi |
| 工具/MCP | MCP 一等公民、信任确认、OAuth、工具审批、Agent 运行时 | 可先做“JSON 导入 + 连接测试 + 信任预览 + 每工具 allowlist”；后续再考虑 Agent/自动任务 |
| 知识库 | per-base hybrid RAG + rerank + 文件处理 job + agent tools | 若角色设定/世界观资料规模大，可做轻量“设定库检索”；先结构化 lorebook + FTS，再视需要增添 embedding |
| 发布/更新 | electron-updater + 多通道 + 退避 + 托管 feed + 备份恢复 preboot | 直接借 **electron-updater 的节奏/通道/退避/不自动退出安装/版本化 DB migration gate**；不要抄 v1 桥接链 |
| UI 信息架构 | Sidebar shortcuts + launchpad + tabs + 多窗口 + 设置搜索 | 保留 tab/右侧资源面板/命令式搜索，但把导航收敛到“聊天/创作/角色与素材/设置”四条主线 |

### 立刻可做（高 ROI，与生图/角色扮演直接相关）

1. **API 配置改成向导**：`选择预设 → 粘贴 Key（可多 Key）→ 拉取/勾选模型 → 单模型探针通过后启用`；失败时展示 provider 原始错误体（而非 HTTP statusText）并给重试/跳过。
2. **把接口地址规范化做成共享纯函数**：统一 trim、去尾斜杠、版本段检测、Ollama 特例；**聊天/图片生成/图片编辑/模型列表**分别存 endpoint，可恢复默认；保存前校验；导入分享配置时展示最终 host。
3. **模型同步与健康状态**：模型列表做 diff 抽屉（远端/本地/待移除），按 chat/image 用途过滤；在模型行显示上次检查延迟/错误，提供“仅检查聊天”“包含生图（可能计费）”的明确选项；限制并发与超时。
4. **多 Key 管理**：支持 label、启用/禁用、掩码/显示/复制、失败 Key 结果、轮换；若 Mingle 仅单 Key，先做“多 Key + 单 Key 健康检查 + 一键切换”，不要先做复杂余额计费。
5. **生图请求可靠性**：为生成建立可恢复的本地任务记录（requestId、状态、模型、参数、输入图/输出文件 refs、错误），生成中可取消、切页恢复、异常后可“重试”而不是让画面永久卡 skeleton；若不想引入 job 框架，先把状态机落 SQLite/local 文件并加启动 reconcile。
6. **备份/恢复安全**：备份 manifest 写明 app 版本、schema 版本、包含/不包含的媒体；生成图片/角色卡/会话分开计大小，提供“仅数据库 + 必要素材”的 slim 选项；恢复先写临时库，校验通过后再切换，保留上一份。备份默认加密或至少显著提示“包含 API Key/图片/私密对话”。
7. **更新与迁移解耦**：更新包下载与 DB schema migration 分离；启动时确认版本兼容，失败可回退上一版/上一库；不要把“更新成功”建立在“迁移已成功”上。借 Cherry 的更新退避/通道/不自动安装思路，但保持实现更薄。
8. **MCP/工具最小闭环**（若路线图已包含）：支持粘贴 JSON 配置、导入前预览 command/args/env、连接测试、工具列表、逐工具启用；先支持 stdio + streamable HTTP，再 OAuth。对 Mingle 最有价值的不是“通用 Agent”，而是让角色可调用生图/素材/外部工具。

### 中期（等核心闭环稳定后再做）

- **会话树 + 分支对比**：角色扮演天然需要“从某句重写/换模型/继续另一条线”；借 `message.parentId`、`activeNodeId`、分支面板，不必先做流图。
- **轻量知识/设定检索**：角色卡、世界观、聊天记忆摘要先做 FTS/结构化字段；确有规模后再用 embedding + rerank，并把“索引任务失败/费用”做成可见状态与重试。
- **Agent 任务/定时/频道**：只有当用户明确需要“自动推进剧情/定时生成/外部消息触发”时，再引入有限后台任务；优先做可审计的单一任务类型，不先造多运行时平台。
- **诊断与错误上报**：先把错误分层（用户配置/网络/上游/本地存储/数据库）、做脱敏日志包与“一键诊断”（连通性、Key、模型列表、磁盘、DB），再考虑 Sentry/远程上报，且默认关闭/显式同意。
- **远程模型目录更新**：只更新模型元数据/价格/能力，不下发路由与凭据目的地；需要签名/版本区间/fallback。此项可等 provider 数量增长后再做。
- **多模型并排回答**：聊天/生图都可用；但先保证单模型流式稳定与费用可见，再上并行。

### 不建议照搬

- **50 个包 + 34 个 Agent runtime + 70 家 provider + API Gateway/Channels/MiniApps/Browser/Computer Use**：维护面和测试面过大，会稀释 Mingle 的角色/生图体验。
- **完整本地编码 Agent（worktree/terminal/文件变更审阅/插件市场）**：除非 Mingle 明确转型为创作者 Agent 平台，否则不应把编码工作台作为主架构。
- **主窗口“关沙箱/关 webSecurity”换取 webview 便利**：Mingle 的用户内容/角色卡/外部链接同样可能成为攻击面；先做严格 preload 白名单与受控 webview，不复制宽松 webPreferences。
- **API Key 明文入库、未加密备份**：应直接用系统安全存储（Windows DPAPI/safeStorage）或至少加密密钥字段；备份如包含密钥要明示并加密。
- **跨多个固定旧版本的手工迁移桥接**：从第一天就做 schema 版本、向前迁移测试与可导出的降级逃生口；不要复制 Cherry 的 v1→2.2.2 历史链。
- **默认开启遥测/错误上报**：可借其脱敏/预算/同意机制，但默认值应更适合隐私敏感的角色扮演与私人生图；优先本地诊断包。
- **照搬 25 项设置导航/launchpad/快捷键系统**：借“可搜索设置 + 命令面板 + 可固定入口”的理念即可；Mingle 的 IA 应围绕角色、对话、生图、模型四个对象来设计。
- **为追求通用而先造重型 DataApi/三层 Cache/IpcApi**：如果团队规模小，先用少量强约束（typed IPC、schema 版本、SQLite 事务、备份 manifest）实现同样边界；等痛点出现再抽象。

## 6. 关键文件/路径索引

| 主题 | 入口文件/符号 |
|---|---|
| 项目/构建/发布 | `package.json`；`electron-builder.yml`；`.github/workflows/release.yml`；`src/main/services/AppUpdaterService.ts`（`checkForUpdates`、`getUpdateRequest`） |
| 进程/IPC | `src/preload/preload.ts`；`src/preload/ipc.ts`；`src/main/ipc/IpcApiService.ts`；`src/main/ipc/IpcRouter.ts`；`src/main/core/security/validateSender.ts` |
| 数据层 | `src/main/data/db/DbService.ts`；`src/main/data/services/ProviderService.ts`；`src/renderer/data/hooks/useDataApi.ts`；`usePreference.ts`；`useCache.ts`；`src/renderer/data/CacheService.ts` |
| Provider 配置 UI | `src/renderer/pages/settings/ProviderSettings/ProviderSettingsPage.tsx`；`ProviderList/*`；`ConnectionSettings/ApiKey.tsx`；`ApiHost.tsx`；`ProviderCustomHeaderDrawer.tsx`；`ProviderApiSetupDialog.tsx` |
| 模型检查/同步 | `ModelList/useHealthCheck.ts`；`useProviderConnectionCheck.ts`；`checkModelsHealth.ts`；`ModelCheckDialog.tsx`；`ModelListSyncDrawer.tsx`；`useProviderModelPullReconcile.ts` |
| Provider 解析/目录 | `src/main/ai/AiService.ts`（`listModels`、`checkModel`、`generateImage`）；`src/main/ai/provider/config.ts`；`src/shared/utils/api/format.ts`；`packages/provider-registry/data/{providers,models,provider-models}.json`；`src/main/services/ProviderRegistryUpdaterService.ts` |
| 聊天/流/分支 | `src/main/ai/streamManager/AiStreamManager.ts`；`src/main/data/db/schemas/{assistant,topic,message,prompt}.ts`；`src/main/data/services/MessageService.ts`；`src/renderer/pages/home/components/TopicBranchPanel.tsx`；`src/renderer/components/chat/flow/topicMessageFlowGraph.ts` |
| 窗口/标签/导航 | `src/main/core/window/windowRegistry.ts`；`WindowManager.ts`；`src/shared/data/cache/cacheValueTypes.ts`；`src/renderer/hooks/tab/useTabs.ts`；`src/renderer/components/Sidebar/Sidebar.tsx` |
| 知识库/RAG | `src/main/features/knowledge/README.md`；`KnowledgeService.ts`；`query/KnowledgeQueryService.ts`；`src/main/data/db/schemas/knowledge.ts`；`src/main/ai/mcp/servers/cherryKnowledgeTools.ts` |
| MCP/工具 | `src/main/ai/mcp/McpRuntimeService.ts`；`McpCatalogService.ts`；`connections/ExternalMcpConnection.ts`；`servers/factory.ts`；`src/renderer/pages/extensions/mcp/McpSettings.tsx`；`AddMcpServerModal.tsx`；`useMcpServerTrust.tsx` |
| Agent | `src/main/data/services/AgentService.ts`；`src/main/ai/agentSession/AgentSessionRuntimeService.ts`；`src/main/data/db/schemas/{agent,agentWorkspace}.ts`；`packages/agent-runtime-acp/README.md`；`packages/agent-runtime-*/` |
| 图片生成 | `src/renderer/pages/paintings/PaintingPage.tsx`；`hooks/usePaintingGenerationSubmit.ts`；`hooks/useImageGenerationSupport.ts`；`src/main/ai/provider/custom/tasks/imageGenerationJobHandler.ts`；`src/main/data/db/schemas/painting.ts` |
| 导入/导出/备份 | `src/renderer/pages/settings/DataSettings/*`；`src/main/services/ExportService.ts`；`src/main/services/LegacyBackupManager.ts`；`AutoBackupService.ts`；`src/main/data/db/restore/README.md`；`src/main/services/userDataRelocation/README.md` |
| 主题/i18n/设置搜索 | `DESIGN.md`；`src/renderer/pages/settings/AppearanceSettings/AppearanceSettings.tsx`；`src/renderer/components/settingsMenu.ts`；`src/renderer/pages/settings/SettingsPage.tsx`；`src/renderer/i18n/languages.ts`；`settingsSearch/*` |
| 日志/诊断 | `src/main/core/logger/LoggerService.ts`；`src/main/services/errorReporting/{ErrorReportingService,sentry}.ts`；`src/main/services/diagnostics/doctor/README.md`；`DiagnosticBundleService.ts` |
| 架构参考文档 | `docs/dev/references/architecture/README.md`；`data/data-api-overview.md`；`ai/README.md`；`ai/stream-manager.md`；`data/v2-migration-guide.md`；`src/main/features/knowledge/README.md` |
