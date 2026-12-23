# ChatBox 源码分析：跨平台多模型客户端对 Mingle AI 的借鉴

> 分析对象：`E:\参考项目\ChatBox`（shallow clone，tag `v1.25.1`，commit `4d524f2`）。
> 方法：只读检索源码、配置、测试与 `docs/technical/`；未安装依赖、未构建、未运行、未改动源码。
> 范围说明：未审阅 Mingle AI 源码，第 5 节的 Mingle 侧判断仅基于任务描述（Windows Electron + React、本地优先、角色扮演/生图工作台），相关结论标注为“按题述”。

## 1. 项目概览

- **定位**：ChatBox Community Edition（CE），桌面/Web/移动端的多模型 AI 聊天客户端；同时包含 Agent 工作模式、MCP、Skills、知识库、图片生成、语音输入等扩展。
- **License**：GPLv3（`LICENSE`，README 明确说明 CE 以 GPLv3 开源）。对闭源 Mingle 而言，只能借鉴设计思路，不能直接复制 CE 代码；若复用需评估 GPL 传染范围。
- **技术栈**：Electron `^35.7.5` + React `^18.2` + TypeScript `^5.8` + electron-vite `^4` + Vite `^7`；UI 同时使用 Mantine 7、Tailwind 3；状态混合使用 Zustand、Jotai、TanStack Query、Immer；模型调用基于 Vercel AI SDK 7；移动端依赖 Capacitor 7 + `@capacitor-community/sqlite`。
- **仓库规模**：Git 跟踪文件约 2,952 个，其中 TS/TSX 2,581 个、测试文件 946 个；非测试源码约 30.7 万行（估算）。目录分为 `src/{main,preload,renderer,shared}` 与 `packages/{chatbox-core,chatbox-react,chatbox-i18n}`。
- **版本**：根 `package.json` 是工具链占位版本；实际应用版本在 `release/app/package.json`，为 `1.25.1`，当前 tag 为 `v1.25.1`。
- **支持平台**：README 声明 Windows、macOS、Linux、Web、iOS、Android；本 CE checkout 可确认桌面与 Web 构建，移动端只看到 Capacitor 适配与共享 renderer，未跟踪 `ios/`、`android/` 或 React Native 工程（未确认完整移动端工程是否在 Pro/其他仓库）。
- **发布方式**：桌面用 electron-builder 产出 dmg/nsis/AppImage/deb；通过 Cloudflare R2（S3 兼容）发布更新；README 指向官网下载、App Store、Google Play 与 Android APK。`docs/technical/build-and-deployment.md` 声称 tag 触发 5 目标 CI，但本 checkout 没有 `.github/workflows/`，该部分无法从源码验证（未确认）。

## 2. 核心架构

### 2.1 桌面壳与共享前端

- Electron 三层入口：主进程 `src/main/`、preload 脚本 `src/preload/`、渲染器 `src/renderer/`；构建入口由 `electron.vite.config.ts` 统一编排，产物为 `out/main/main.js`、`out/preload/index.js`、`out/renderer/`。
- Renderer 是一套 React SPA，TanStack Router 文件路由；`vite.config.web.ts` 可直接脱离 Electron 运行/构建 Web 版本；Capacitor 移动端也复用同一套 renderer。
- 平台差异由 `src/renderer/platform/index.ts` 选择 `DesktopPlatform`、`WebPlatform`、`MobilePlatform`，统一封装存储、文件导出、主题、更新、语音、内置浏览器、系统提示等能力；`Platform` 接口在 `src/renderer/platform/interfaces.ts`。
- 代码并没有把 Electron 类型直接铺进业务层，而是通过 `src/shared/` 与 `@chatbox/core` 的端口/适配器隔离宿主；`docs/technical/build-and-deployment.md` 说明移动端可通过 `CHATBOX_BUILD_TARGET=mobile_app` 与平台环境变量区分构建。

### 2.2 可移植应用内核与状态

- `packages/chatbox-react/src/createChatApplication.ts` 创建“宿主自有的应用图”：`SettingsService`、`SessionService`、`SessionWriteCoordinator`、`SessionEventBus`、`GenerationRuntimeStore`、`SessionQueryBridge`、Zustand settings store、React Query hooks；不导入具体平台或 UI store。
- `src/renderer/app/createRendererApplication.ts` 用同一应用图组装 Desktop/Web/Capacitor；代码注释明确其目标之一是让 React Native 复用同一核心。
- 状态分层清晰：`@chatbox/core` 保存设置/会话/生成/迁移等领域逻辑；Zustand 投影设置和局部 UI；Jotai 管 UI/会话派生 atom；TanStack Query 负责会话列表、分页与消息投影。Zustand 的 `settingsStore` 不是独立真相源，写回仍走 `SettingsService`。
- 生成态与持久化分离：`GenerationRuntimeStore` 管活动消息、取消、流式 phase；提交后由 `SessionQueryBridge` 增量更新查询缓存；写入顺序和冲突由 `SessionWriteCoordinator`/行存储 revision 处理。这是比“边流边改组件 state”更稳的架构。

### 2.3 数据存储与迁移

- 存储介质按平台分流（`docs/technical/storage-map.md`）：Desktop 的 `settings/configs/configVersion` 存 `config.json`，会话目录 `chatbox-session-meta`、消息 `chatbox-messages`、生图记录 `chatbox-image-generation` 和其他 KV 存 IndexedDB；附件/图片解析内容写 `userData/chatbox-blobs/`；知识库/附件 RAG 用本地 SQLite + 向量索引。
- Capacitor 的主要业务 KV/会话/生图记录落到 SQLite（`SQLiteSessionMetaStorage`、`SQLiteSessionRowStorage`、`SQLiteImageGenerationStorage`，连接参数为 `no-encryption`）；Web 仍与 Desktop 一样主要用 IndexedDB（`settings` 在 Web 进 `chatboxstore`），附件通过 localforage。RN 路径在文档中也被描述，但本仓库没有 RN 宿主。
- 配置安全与备份：`src/main/store-node.ts` 启动时校验 `config.json`，损坏则回退最新配置备份；每 10 分钟自动备份，保留今天/昨天每小时一份、近 30 天每天一份。**注意：API Key 直接存在 `config.json` 的 `settings.providers.*.apiKey`，`src/renderer/stores/safeStorage.ts` 只是 localStorage JSON 封装，并非系统钥匙串加密。**
- 会话从旧版整文件 `session:<id>` 迁移到“会话头/线程/消息行”，使用 revision + CAS 原子发布；旧 `session:<id>` 保留以支持降级读取（见 `docs/technical/session-management.md` 与 `storage-map.md`）。这使分支、线程、分页和并发写更可靠，但迁移与行存储复杂度也显著上升。

### 2.4 Provider 适配、流式与网络

- 供应商采用注册表：`src/shared/providers/registry.ts` 的 `defineProvider()` + `src/shared/providers/types.ts` 的 `ProviderDefinition`；`src/shared/providers/index.ts` 通过副作用导入按顺序注册。当前定义约 31 个内置 provider，覆盖 OpenAI/Responses、Azure、Bedrock、Claude、Gemini、DeepSeek、Groq、xAI、Mistral、Perplexity、OpenRouter、GitHub Copilot、OpenCode、Vercel AI Gateway、ChatboxAI、Ollama、LM Studio 等。
- 统一入口 `getModel()` 优先查内置定义，否则走 `createCustomProviderModel()`；自建 provider 可选择 OpenAI、OpenAI Responses、Claude、Gemini 四类协议，禁止与内置 ID 冲突，支持自定义 `apiHost/apiPath`、多协议 `endpoints`。
- 模型元数据分四源合并：本地策展 → 后端远程清单 → provider `/models` → models.dev fallback；`models.dev` 可覆写 capabilities/contextWindow/maxOutput 并发现新模型。`src/renderer/packages/model-registry/fetch.ts` 使用内存 → Blob（7 天）→ 构建快照的多级缓存。
- 模型实现基于 `AbstractAISDKModel` 与 `OpenAICompatible`（`src/shared/models/abstract-ai-sdk.ts`），调用 AI SDK `streamText`，统一处理 reasoning、工具调用、图片、多步、用量统计；`retryable-chat-model.ts` 对开始阶段 429/5xx 与网络错误最多重试 4 次（2/4/8/16 秒退避，尊重 `Retry-After`），已输出后不自动重试。
- Provider 网络兼容性字段仍叫 `useProxy`，但语义是“启用宿主兼容路径”：Desktop 非本地地址走主进程默认 session 的 `net.fetch`；Web 走 Chatbox relay；Mobile 走 Capacitor 原生网络；本地地址不变。调用链在 `src/renderer/utils/request.ts`、`src/main/desktop-direct-request.ts`、`src/main/main-fetch.ts`，详见 `docs/technical/provider-networking.md`。

### 2.5 本地模型、工具与 Agent 扩展

- 本地模型：`Ollama`、`LM Studio` 为内置 provider；`src/renderer/packages/local-models/` 检测本地服务与模型并给出 `ollama pull`/`lms get` 命令；设置页 `routes/settings/local-models.tsx` 还管理本地 embedding 与系统语音。本地模型设置仅在 Desktop 导航显示。
- 工具：MCP（stdio 经主进程代理、HTTP/SSE 在 Renderer）、内置 toolsets（文件、网页搜索、知识库、附件 RAG、记忆等）、Web Search 多供应商和 Skills（`packages/.../skills`）；最终合并成 AI SDK `ToolSet`。MCP 管理见 `src/renderer/packages/mcp/controller.ts`、`routes/settings/mcp.tsx`。
- Agent/工作模式含代码执行与沙箱、QuickJS 移动端工作区、长期记忆/Soul；桌面和移动端的“本地能力”通过平台适配器隔离。对 Mingle 来说，这些是高复杂度可选项，不建议首期整体移植。

## 3. 关键机制

### 3.1 API/Provider 配置界面

- 入口：`src/renderer/routes/settings/provider/$providerId.tsx`；Provider 列表/搜索与新增见 `components/settings/provider/ProviderSpotlight.tsx`、`AddProviderModal.tsx`。Provider Directory 浏览入口受 `PROVIDER_DIRECTORY_BROWSE_ENABLED` 控制，当前值为 `false`（未启用）；设置项通过 `useProviderSettings()` 直接写回 `settings.providers`，没有显式 Save 按钮，基本是即时保存。
- 配置项：API Key（`PasswordInput` + 探活按钮）、API Host/Path、按协议归一化预览、OAuth/API Key 认证模式切换、模型列表、余额（`ProviderBalanceSection.tsx`）、自定义 provider 的多协议端点、`useProxy` 网络兼容开关；测试模型可选。
- 连通性测试：`src/renderer/utils/model-tester.ts` 的 `testModelCapabilities()` 依次发基础对话、视觉图片、工具调用三个真实请求；成功后把 vision/tool_use 能力回写模型配置。优点是一次验证协议/能力；缺点是会用真实 token，且弱模型可能“连通但工具实测失败”。
- 模型拉取：`handleFetchModels()` 调 `getModelSettingUtil(...).getMergeOptionGroups(...)`；`RegistrySettingUtil.listProviderModels()` 通过 provider 模型实例的 `listModels()` 拉 `/models`（或 Ollama/LM Studio 专用接口），再合并 models.dev。模型选择器 `components/ModelSelectorV2/index.tsx` 支持搜索、收藏、分组、能力图标/详情卡，桌面悬浮卡与移动端 drawer 两套交互。
- 保存：配置最终进入 `settings` → Desktop `config.json` / 移动 SQLite；**未使用 OS safeStorage/keychain 加密**，且自动备份会把配置含 Key 一并复制。Mingle 应改为系统凭据库，并默认不把 Key 写入普通备份。

### 3.2 会话、消息、助手与提示词

- 会话：`SessionService`、`ThreadService`、`ForkService` 支持文件夹、星标、归档、线程、消息分支/父子路径、复制会话、生成中切换/恢复；界面按需加载，桌面每页约 100 条、移动 20 条。
- 搜索：`SessionSearchService` 支持“当前会话/全部会话”全文搜索，UI 在 `src/renderer/pages/SearchDialog.tsx`，同时承担命令面板；结果按会话分组、可定位到消息。
- 导出：单会话支持 Markdown/TXT/HTML/可交互 HTML/JSON（`src/renderer/stores/session/export.ts`）；整包备份支持 V3 ZIP（JSONL 会话 + 配置 JSON + 附件/资源索引）、V2 ZIP、V1 JSON，可选择部分会话、设置、助手、凭据（`packages/chatbox-core/src/backup-*`、`components/settings/BackupControls.tsx`）。DeepSeek 导出 ZIP/链接也可导入为会话（`docs/technical/deepseek-import.md`）。
- 助手/提示词：当前主要用 Copilots（`myCopilots`，`routes/copilots/`，`packages/chatbox-core/src/application/copilots/`），字段有 prompt、avatar、backgroundImage、tags、screenshots、usedCount、starred，还支持搜索、精选、Copilot 记忆。独立“Prompt Library”在当前源码/i18n 中未检出，README 仍宣传该功能，属于文档滞后；常用提示词实际由 Copilot 保存。
- 人格/记忆：`agentPersonaStore` + `agent-soul`/`agent-memories` 提供全局 Soul 与记忆，并在会话首轮冻结 `SessionPromptContextSnapshot` 以稳定 provider 前缀缓存；符合 `docs/technical/agent-soul-memories.md` 的分层设计。该机制对角色扮演产品的“角色卡一致性、记忆边界、缓存成本”很有参考价值。

### 3.3 图片、文件、语音与生图

- 输入：`InputBox` 支持图片、文件、语音；附件解析在本地做 PDF/Office/EPUB/HTML 文本提取（`src/main/file-parser.ts`），大文件/失败时可按 License 条件走 Chatbox AI 云端解析；附件有本地 RAG/检索（`src/main/session-attachment-rag/`、`knowledge-base/`）。
- 语音：`useVoiceInput.ts` 在系统离线识别与 provider 的 transcription 模型间选择；Desktop 支持系统语音/Qwen3-ASR 本地模型（设置页提示约 940MB），Web/Mobile 走系统能力或选定模型。
- 生图是独立工作台：`routes/image-creator/index.tsx` 提供模型/比例/参考图、历史、桌面 History 面板与移动 drawers；`ImageGenerationService` 持久化记录（prompt、model、status、taskId、图片引用），ChatboxAI 异步提交后 2 秒轮询，第三方 OpenAI/Gemini/OpenRouter/自定义 provider 直接生成；失败且保留 taskId 的记录可恢复，图片按引用存 Blob，删除记录时做引用保护。生图模型支持 OpenAI Images、Gemini、OpenRouter 及自定义兼容模型。
- 图片生成可玩小游戏、支持参考图编辑与历史分批加载，表明其把生图当“任务型工作流”而非一次性弹窗；Mingle 生图工作台尤其值得参考“任务持久化 + 轮询/恢复 + 资源引用”。

### 3.4 多端、同步与迁移

- 多端：Desktop/Web/Capacitor 共用 renderer 与 React 应用图；移动端平台实现切换到 SQLite 与 Capacitor 原生能力。Desktop/Web 走 IndexedDB，移动走 SQLite，因此“同一套前端”不等于“同一套存储”，UI 层要处理分页、存储能力与原生桥差异。
- 同步：**本仓库未发现账号级云同步/多端实时同步实现**。Chatbox 账号主要用于 Chatbox AI 登录、许可/额度与模型服务；`team-sharing/` 是共享 OpenAI Key 的反向代理方案，不是会话同步。跨端迁移依赖手动 V3/V2/V1 备份恢复，Pro 是否有闭源同步未确认。
- 备份设计亮点：导出默认不带凭据（勾选后才包含）；导入按会话逐项暂存、校验 ZIP/UTF-8/容量，按会话事务发布，保留其他本地会话，返回实际导入/跳过统计；支持部分会话与跨版本兼容。限制是经典 ZIP（<4GiB、非 ZIP64）、Web/Capacitor 单 Blob 有 64MiB 上限，且导出不是双向增量同步。

### 3.5 主题、i18n、设置与更新

- 外观/布局：深浅/跟随系统、主题色、字体大小、聊天背景、用户/助手头像、消息布局、三种应用图标（`routes/settings/appearance.tsx`、`app-icon.tsx`、`InterfaceColorPresets`）；侧栏可调宽、移动端抽屉式布局、桌面/移动自适应弹窗。Mantine + Tailwind 混合、大量 CSS Modules。
- i18n：`packages/chatbox-i18n`，15 种语言（含繁体、阿拉伯语 RTL 等）；设置页有 `SETTINGS_SEARCH_ENTRIES` 索引，可搜索到具体设置项（`components/settings/settingsNav.tsx`）。
- 设置信息架构：Account / Models / Capabilities / Chat / App 五组，覆盖服务商、默认模型、Token 用量、Agent、Skills、MCP、Web Search、文档解析、知识库、数据备份、高级、关于与更新。功能强但页面多，搜索与分组承担了降噪。
- 更新：`AppUpdater`（`src/main/app-updater.ts`）+ `updateStore`（Zustand 状态机）；启动延迟 5 秒检查、每小时一次，默认自动下载、退出安装；Feed 按 `chatboxai.app → api.chatboxai.app → api.ai-chatbox.com → api.chatboxapp.xyz → api.chatboxai.com` 回退，失败不闪烁。打包配置支持 stable/alpha 通道（`UPDATE_CHANNEL`）。

## 4. UX/交互亮点与问题

### 亮点

- **命令面板式搜索**：全局/当前会话搜索 + 命令入口合二为一，结果带会话分组与高亮跳转，适合重度聊天产品。
- **渐进披露**：默认只看到输入框、模型 pill、附件与模式切换；服务商、MCP、Skills、知识库等复杂能力沉到独立设置页，不干扰普通聊天。
- **配置即所见**：API Host 修改即时显示归一化后的 Preview；模型详情卡展示能力/上下文；余额与最近检查时间直观；OAuth 登录、API Key、测试模型集中一处。
- **自适应交互**：桌面用浮层详情卡，移动用 drawer/全屏弹窗；设置页和备份弹窗在小屏适配安全区，输入框/发送/滚动有专门移动分支。
- **内容工作流完整**：粘贴长文本自动转文件、附件本地解析、消息队列、自动压缩、分支/线程、单会话多格式导出、整包 V3 备份，形成从输入到归档的闭环。
- **角色与生图体验**：Copilot 头像/背景/提示词/记忆、三种应用图标、聊天背景与头像、生图历史/参考图/纯前端小游戏，兼顾“工具效率”与“陪伴/创作氛围”。

### 问题与风险

- **凭据保护不足**：Provider Key 明文存 `config.json`（Web/移动也存本地 KV/SQLite），`safeStorage` 命名容易让维护者误以为已加密；自动备份与整包备份又会复制配置，存在泄露面。
- **测试成本与语义**：连通性测试会发 3 次真实请求；没有“只测 `/models`/仅基础 ping”的轻量选项；对第三方兼容端点可能把“模型不支持工具”误判成配置失败。
- **设置密度高**：20 余个设置页，ChatboxAI 商业能力、Pro 功能、各协议细节交织；对只想选角色/模型/生图的用户，学习成本偏高，需要强搜索/新手引导来兜底。
- **平台工程割裂**：同一前端背后是 Desktop IndexedDB、Web IndexedDB、Capacitor SQLite、文档中的 RN SQLite/文件多套存储与 Blob 实现；构建/签名/native 依赖踩坑多（`build-and-deployment.md` 记录了 libsql、pdfjs、hard link 等长期问题）。
- **本地优先不完全**：Web/Mobile 的网络兼容、云解析、ChatboxAI 生图、部分内置 MCP 依赖 Chatbox 服务；Desktop 也保留 relay 语义，只是默认不走。对强调离线的 Mingle 要明确“哪些功能离线可用”。
- **文档漂移**：README 仍称 Prompt Library；`storage-map.md` 说整包备份入口不可用，而新 `data-backup.md` 与代码已实现 V3；`build-and-deployment.md` 提到 CI/RN，但本仓库无对应工程/工作流。维护者需以源码与测试为准。
- **更新验签需复核**：`electron-builder.yml` 中 `win.verifyUpdateCodeSignature: false`，与已有的 Windows 签名流程并存；是否有其他验签未确认，Mingle 不应照搬该弱化项。
- **许可风险**：GPLv3 对闭源分发有约束，不能把 ChatBox 代码直接合入 Mingle；应提炼机制后独立实现，并保留第三方/模型服务条款审查。

## 5. 与 Mingle AI 对比 + 可借鉴清单

| 维度 | ChatBox（源码） | Mingle AI（按题述，未读源码） | 判断 |
|---|---|---|---|
| 桌面壳 | Electron + React + electron-vite | Windows Electron + React | 同构，可借鉴分层、打包与更新 |
| 跨端 | 桌面 + Web + Capacitor；文档预留 RN | 未确认 | 优先抽离 core/platform，再评估移动端 |
| Provider | 注册表、自定义协议、模型元数据、实测能力 | 多模型聊天/生图 | 保留注册表，但首期只做少而深 |
| 存储 | Desktop IndexedDB + 文件；移动 SQLite | 本地优先 | 业务数据、资源、凭据三者分离 |
| 同步 | 手动 V3 备份，无云同步 | 未确认 | 可选 E2EE 同步可作为差异化 |
| 角色扮演 | Copilots + Soul/Memories + 冻结快照 | 核心场景 | 强相关，优先借鉴 |
| 生图 | 任务持久化/轮询/恢复/参考图/历史 | 核心场景 | 强相关，优先借鉴 |
| 发布 | electron-builder + R2 + updater fallback | Windows 客户端 | 借鉴更新回退与签名纪律 |

### 可借鉴清单（按优先级）

- **P0 跨平台底座**：先把 Mingle 的“会话/角色/生图任务/设置/备份”从 React store 抽成不依赖 Electron/DOM 的核心服务，通过 ports 注入存储、网络、文件、通知、更新；Desktop/Web 用同一 renderer，移动端优先做“伴侣端”（同步/聊天/角色卡/浏览），把重推理与本地大模型留在桌面。不要一开始复制 ChatBox 的四套存储实现，按最小平台集落地。
- **P0 凭据与 API 配置**：采用“Provider 注册表 + 明确的协议适配器 + 每 provider 独立 baseUrl/key/headers/网络模式”；保存前校验 URL 并预览最终 endpoint；测试拆成“轻量 ping（可选不耗 token）/完整能力测试”；密钥用 Electron `safeStorage`/DPAPI 或系统钥匙串加密，导出备份默认脱敏。保留 ChatBox 的即时保存、收藏/搜索模型、能力标签与自定义 OpenAI 兼容入口。
- **P0 本地数据安全**：为 Mingle 增加版本化 schema、自动本地备份、单事务导入、稳定 ID、资源引用；导入前检查生成中的任务并支持取消；导出按会话/角色/图片选择，凭据默认排除。ChatBox 的 V3 目录（规范化 JSONL + 资源索引）和“保留其他本地会话”的语义值得借鉴。
- **P1 角色扮演与陪伴**：把角色卡建模为 Copilot 的 prompt/avatar/background/tags 扩展，并参考 Soul/Memories 的“全局人格 + 角色覆盖 + 记忆条目”，在会话开始时冻结角色与记忆快照，避免每轮重读导致缓存失效；记忆写入明确提示“只影响后续轮次”，避免模型误以为当轮已生效。为 Mingle 增加“记忆开关/查看/删除/来源”，避免不可控注入。
- **P1 生图工作台**：借鉴 `ImageGenerationService` 的持久化任务模型（recordId/status/taskId/引用保护），网络失败可恢复、重启可继续轮询；参考图统一规范化，按 provider 映射比例/尺寸，历史分页加载，失败保留可重试上下文。不要让生图只是 Promise + 临时 URL。
- **P1 轻量交互**：保持默认界面只有输入/模型/角色/附件；将高级项收进可搜索的设置；借鉴全局/当前会话搜索命令面板、草稿/队列、把长文本自动转附件、消息分支与重试、模型 selector 的收藏/最近/能力图标；角色扮演可加入聊天背景、头像与轻量生图等待反馈，但不要照搬 ChatBox 全部 Agent/MCP 入口。
- **P2 跨端同步**：ChatBox 的空白正是 Mingle 的机会。可先做“用户自有云盘/WebDAV 的加密备份”或端到端加密同步，明确冲突策略（按会话 revision、角色/设置分域），并保留离线本地优先；不要默认上传图片/聊天到自建服务器，除非提供明确开关与可导出/删除路径。
- **P2 发布与更新**：Windows 采用 NSIS + electron-builder 仅作为基线；更新源至少双源回退、分通道、可回滚/暂停；尽早接入代码签名与更新包验签，避免 SmartScreen 与供应链风险。若未来做 macOS/Linux，先抽离平台端口，再补签名/公证，避免把 Windows 假设写进核心。

### 不建议照搬

- 不要照搬 ChatBox 的 30+ provider、OAuth 多流程、MCP/Skills/代码执行沙箱与多宿主行存储；这些是长期演进结果，会把 Mingle 的“请角色聊天/生图”主线淹没。
- 不要把 ChatBox 的 `safeStorage` 命名当作安全实现；也不要把“有备份”当作“有同步”。对本地优先产品，两者是不同能力。
- 不要在未读许可证/依赖条款前复制 `packages/`、`src/shared/` 代码；GPLv3 与第三方 SDK/模型条款需要单独审查。

## 6. 关键文件/路径索引

| 主题 | 路径/符号 |
|---|---|
| 版本、构建、发布 | `package.json`、`release/app/package.json`、`electron-builder.yml`、`electron.vite.config.ts`、`vite.config.web.ts`、`README.md`、`LICENSE` |
| 应用组装 | `src/renderer/app/createRendererApplication.ts`、`packages/chatbox-react/src/createChatApplication.ts` |
| 设置/状态 | `packages/chatbox-core/src/application/settings/SettingsService.ts`、`packages/chatbox-react/src/stores/createSettingsStore.ts`、`src/renderer/stores/settingsStore.ts` |
| 平台适配 | `src/renderer/platform/index.ts`、`desktop_platform.ts`、`web_platform.ts`、`mobile_platform.ts`、`storages.ts` |
| Provider 注册 | `src/shared/providers/registry.ts`、`types.ts`、`index.ts`、`definitions/*.ts`、`packages/chatbox-core/src/application/model/` |
| API 配置 UI | `src/renderer/routes/settings/provider/$providerId.tsx`、`src/renderer/components/settings/provider/`、`AddProviderModal.tsx`、`ProviderBalanceSection.tsx` |
| 模型测试/选择 | `src/renderer/utils/model-tester.ts`、`src/renderer/components/ModelSelectorV2/index.tsx`、`packages/model-setting-utils/registry-setting-util.ts` |
| 网络/流式 | `src/renderer/utils/request.ts`、`src/main/desktop-direct-request.ts`、`src/main/main-fetch.ts`、`src/shared/models/abstract-ai-sdk.ts`、`retryable-chat-model.ts` |
| 会话/搜索/导出 | `packages/chatbox-core/src/application/session/SessionService.ts`、`SessionSearchService.ts`、`src/renderer/pages/SearchDialog.tsx`、`src/renderer/stores/session/export.ts` |
| 存储/备份 | `src/main/store-node.ts`、`src/renderer/storage/SessionRowStorage.ts`、`packages/chatbox-core/src/backup-{export,import,v3}/`、`src/renderer/components/settings/BackupControls.tsx` |
| 角色/记忆 | `packages/chatbox-core/src/application/copilots/`、`src/renderer/routes/copilots/`、`src/renderer/stores/agentPersonaStore.ts`、`src/shared/types/agent-persona.ts`、`docs/technical/agent-soul-memories.md` |
| 生图/附件/语音 | `src/renderer/routes/image-creator/index.tsx`、`packages/chatbox-core/src/application/image-generation/ImageGenerationService.ts`、`src/main/file-parser.ts`、`src/renderer/components/InputBox/useVoiceInput.ts` |
| MCP/工具 | `src/renderer/packages/mcp/controller.ts`、`src/main/mcp/ipc-stdio-transport.ts`、`src/renderer/routes/settings/mcp.tsx`、`docs/technical/tools-and-integrations.md` |
| 本地模型 | `src/renderer/packages/local-models/`、`src/shared/models/ollama-models.ts`、`lmstudio-models.ts`、`src/renderer/routes/settings/local-models.tsx` |
| 设置/主题/i18n | `src/renderer/components/settings/settingsNav.tsx`、`src/renderer/routes/settings/appearance.tsx`、`packages/chatbox-i18n/src/languages.ts` |
| 更新 | `src/main/app-updater.ts`、`src/renderer/stores/updateStore.ts`、`docs/technical/auto-updater.md` |
| 技术背景 | `docs/technical/index.md`、`ai-providers.md`、`provider-networking.md`、`storage-map.md`、`data-backup.md`、`session-management.md`、`mobile-work-mode.md` |

**一句话结论**：ChatBox 最值得 Mingle 学的不是“功能数量”，而是四件事：**可移植核心/宿主端口、可验证的 Provider 层、把角色/记忆与生图任务做成持久化领域对象、以及面向跨端的版本化备份与更新回退**；同时应主动修正它在凭据加密、云同步和轻量交互上的明显短板。
