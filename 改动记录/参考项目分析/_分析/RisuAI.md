# RisuAI 源码分析（面向 Mingle AI）

> 分析对象：`E:\参考项目\RisuAI`，`main` 分支，commit `95b12369d10604849a8b9b0fb3c6f401dd146afb`（2026-12-20），`version.json` / `package.json` 版本 `2026.10.295`。只读静态分析，未安装依赖、未构建、未启动服务、未访问外网，未修改任何源码或 `E:\codex\chat-app`。
> 说明：行号以该 commit 为准；标注“未确认”的内容是源码存在线索但未证实完整运行路径或未实际验证。

## 速览：对 Mingle 最重要的五条

1. **提示词工程差距不在“条目多”，而在“可插入位置”**：RisuAI 用类型化 `promptTemplate` 把角色描述、世界观、历史对话、Author's Note、记忆插到不同位置；Mingle 当前只有单一 system 提示词（`src/characters.js:81-106`）。优先补“插入位置 + 每轮请求快照”，而不是先做复杂编辑器。
2. **角色卡 V3 资源与表情立绘是最高性价比参考**：RisuAI 完整处理 V3 `assets` 的 `emotion`、`icon`、`x-risu-asset` 与表情选择/淡入切换；Mingle 的 PNG/JSON 导入只取文本与 `character_book`，丢弃角色内嵌图片与 V2/V3 扩展（`src/cardimport.js:71-79,180-205`）。
3. **世界书与长记忆值得“结构化升级”**：RisuAI 有递归扫描、词条级 `@@depth/role/position`、次关键词、正则/全词匹配、优先级 token 预算裁剪，以及 HypaV3 的“重要/最近/相似/随机”记忆配比；Mingle 目前固定扫描最近 6 条、单一滚动摘要。
4. **插件安全是 Mingle 当前最大结构性问题**：RisuAI API v3 插件运行在 `sandbox` iframe + CSP + postMessage RPC 中，危险 API 按权限逐项确认；Mingle Tavo 插件通过 `new Function` 在渲染进程同权限执行。应保留 Tavo 兼容，但补权限模型与隔离层，而不是直接照搬 RisuAI 插件 API。
5. **备份/导入兼容可立刻增强**：RisuAI 每次保存写主库并保留最近 20 份自动备份，损坏时逐一回退；Mingle 有恢复前快照、原子写和排除密钥的备份，但没有周期性滚动自动备份，角色导出仍是私有格式。另注意 RisuAI 为 GPL-3.0：借鉴数据模型/交互可以，直接复制代码并分发需评估 GPL 义务。

## 1. 项目概览

| 项目 | 结论 |
|---|---|
| 定位 | 跨平台 AI 角色聊天/角色扮演工作台，含多模型 API、世界书、正则、插件、TTS、生图、长记忆 |
| License | GNU GPL v3（`LICENSE:1-6`，版权 Kwaroran）；不是 MIT/Apache，直接拷贝代码需考虑 copyleft |
| 技术栈 | **Svelte 5**（非 React）+ TypeScript 5.9 + Vite 8 + Tailwind CSS 4；桌面壳 **Tauri 2.5（非 Electron）** + Rust；pnpm |
| 版本/运行要求 | `2026.10.295`；Node `>=22.13`（`package.json:5-8`）；主入口 `src/main.ts` → `loadData()` |
| 规模 | 670 个文件（不含 `.git`）、约 109 MB；源码约 11.9 万行：`src/ts` 260 文件约 8.1 万行，`src/lib` 193 个 Svelte/TS 文件约 3.6 万行；68 个 Vitest 测试文件；单文件最大 `database.svelte.ts` 2665 行、`triggers.ts` 2834 行、`process/index.svelte.ts` 2300 行 |
| 平台 | Web/PWA、Windows NSIS、macOS app/dmg、Linux deb/rpm/AppImage（`src-tauri/tauri.conf.json`）；Docker 自托管（端口 6001）；Node/Hono 服务端 |
| 移动端 | 有移动浏览器适配与独立 Beta Mobile UI；仓库有 `capacitor.config.ts`，但 `package.json` 无 Capacitor 依赖、无 `android/` 工程，Android 独立打包**未确认/当前未接线** |
| 关键文件关联 | Tauri 关联 `.risum` / `.risup` / `.charx`；拖拽导入还支持 `.png` / `.json`（`src/App.svelte:104-118`） |

仓库结构：`src/ts` 业务逻辑（storage/process/plugins/parser/translator/characterCards）；`src/lib` Svelte UI（ChatScreens、SideBars、Setting、Mobile、UI、Others）；`src/lang` 7 种语言（en/cn/zh-Hant/ko/vi/de/es）；`src-tauri` Rust 壳；`server/node` 与 `server/hono` 自托管；`plugins.md` 约 1700 行插件开发文档。

## 2. 核心架构

### 2.1 前端状态与 UI 结构

- 状态为 **Svelte 5 runes + 少量 store**：`src/ts/stores.svelte.ts` 导出 `DBState`（全局数据库响应式对象）、`selectedCharID`、`MobileGUI`、`alertStore` 等；`src/ts/storage/database.svelte.ts:834-1335` 定义总 `Database`，包含角色、预设、世界书、API key、生图/TTS 配置、插件、模块。
- 无前端路由：`App.svelte` 用条件渲染切换桌面侧栏/聊天、移动端壳、设置、弹窗；响应式断点由 `stores.svelte.ts:12-26` 的 `window.innerWidth` 控制（≤1024 切 `DynamicGUI`，≤800 且开启 `betaMobileGUI` 才切完整移动界面）。
- 大量业务逻辑放 `.svelte.ts` 模块并由 `$effect` 做脏跟踪；`saveDb()` 常驻循环监听变更（`src/ts/globalApi.svelte.ts:346-604`），为保存代价与并发复杂度埋下根源。

### 2.2 持久化、导入导出

- **单库模型**：`Database` 以 msgpack 编码并写入 `database/database.bin`，带 `RISUSAVE` magic 头、gzip 压缩版本；`RisuSaveEncoder/Decoder` 支持按块增量编码（`src/ts/storage/risuSave.ts:34-37,187-755,1071-1149`）。新版块包括 CHARACTER/CHAT/BOTPRESET/MODULES/PLUGINS/LOADOUTS/PLUGIN_STORAGE/KV；`splitChats` 是可选的“每个聊天独立块”（`risuSave.ts:105-117`）。
- **后端抽象**：`AutoStorage` 按运行环境选择 Tauri FS、浏览器 `localforage`（IndexedDB）、OPFS（需用户开启并迁移）、Node 服务端存储、账号云存储（`src/ts/storage/autoStorage.ts:14-241`；`OpfsStorage`、`NodeStorage`、`AccountStorage` 各自实现）。
- **桌面保存**：Tauri 写 `AppData/database/database.bin`，并同时写 `database/dbbackup-<timestamp>.bin`；`getDbBackups()` 只保留最新 20 份（`globalApi.svelte.ts:561-570,746-792`）。Web 写 `localforage`，同样维护备份；账号同步模式不写本地回滚备份（`getDbBackups` 对 web+useSync 返回空）。
- **保存调度**：变更后 500ms 防抖；角色 patch 最多延迟 2s；`BroadcastChannel('risu-db')` 提示其他标签页重载（`globalApi.svelte.ts:316-367,438-580`）。失败会 `restoreDirty` 后重试，连续失败报警。
- **启动/容错**：`bootstrap.ts:58-181` 先读主库，解码失败时从新到旧尝试备份；桌面端读不到主库则直接走备份。主库损坏有回退，但主库/备份均不是字段级加密。
- **本地备份**：`src/ts/drive/backuplocal.ts:24-193` 生成 `.risudat` 归档，包含数据库、assets、cold storage payload；Web `risuai.xyz` 源会用远端时间密钥额外加密（`backuplocal.ts:166-171`），桌面端主要依赖明文打包；`SavePartialLocalBackup()` 明确排除表情图、附加资源、VITS、CC 资源（`backuplocal.ts:196-205`）。`loadInternalBackup()` 可从内置 20 份备份恢复（`globalApi.svelte.ts:2359-2396`）。
- **导入导出格式**：角色 `risuSave` 外，预设 `.risup`/`.risupreset`/`.json`（加密 msgpack 或 JSON）、角色 `.png`（tEXt `chara`/`ccv3`，扩展资源 chunk）、`.json`、`.charx`/JPEG 包装、模块 `.risum`；正则 JSON；翻译预设 `.risutl`。`SaveLocalBackup`/`LoadLocalBackup` 支持整库备份恢复。
- **安全/隐私注意**：`Database` 中 `openAIKey`、`claudeAPIKey`、`google.accessToken`、`NAIApiKey` 等是普通字段，未见主库字段级加密；Tauri `tauri.conf.json` 的 `security.csp` 为 `null`，asset protocol 访问范围较宽。**Mingle 用 Windows safeStorage 加密 API key，这一点优于 RisuAI，不应退步。**

### 2.3 API 适配器与流式

- 模型元数据集中在 `src/ts/model/`：`LLMProvider` 17 个（OpenAI、Anthropic、Google Cloud、Vertex AI、Mistral、NovelAI、Cohere、WebLLM、Horde、AWS、DeepSeek、DeepInfra、NanoGPT、Ollama 等，`types.ts:36-55`），`LLMFormat` 24 种协议/兼容模式（`types.ts:57-83`），用 flags 表达图片输入/输出、音频、prefill、prompt cache、thinking、developer role、streaming 等能力（`types.ts:3-34`）。
- 统一入口 `requestChatData` → `requestChatDataMain`（`src/ts/process/request/request.ts:215-544`）：按格式分发 OpenAI-compatible / Responses API / Anthropic / Google / Vertex / NAI / Ooba / Kobold / Ollama / Cohere / Horde / WebLLM / 插件；支持 OpenAI 兼容 URL 与 `xcustom:::` 自定义模型。`seperateModelsForAxModels` 可让记忆、情绪、翻译、其他辅助任务各用不同模型（`types.ts` 及 `database.svelte.ts:1703-1739`）。
- 流式集中在 `request/openAI/requests.ts`、`responses.ts`、`anthropic.ts`、`google.ts`：解析 SSE（跨 chunk、多 `data:` 行、CRLF、tool_calls、reasoning_content、`<think>`、Responses API 事件），并在上层 `process/index.svelte.ts:1600-1800` 处理流式渲染优化（`balanced`/`strong` 合并刷新，125ms + rAF，强模式延迟后处理）。
- 网络层 `globalFetch`（`globalApi.svelte.ts:945-1157`）按环境走浏览器 fetch、Tauri `streamed_fetch`（Rust 侧支持取消、空闲超时）、或自托管代理；本地网络有 `localNetworkMode` 与代理任务/WS 支持。工具调用/MCP 通过 `process/mcp`、`request.ts:218` 进入同一请求。
- 模型路由还包含 fallback models、模型能力判断（视觉、音频、thinking 等），适合参考其“模型注册表 + 能力 flags + 任务级路由”设计，而非复制所有 17 家适配器。

### 2.4 角色卡 V2/V3 导入导出

- 入口 `importCharacterProcess`（`src/ts/characterCards.ts:61-403`）：JSON 先按 spec 识别；`.charx`/`.jpg` 用 `CharXImporter`（ZIP 容器读取）；`.png` 逐块读取 `chara`、`ccv3` 以及 `chara-ext-asset_*`（PNG tEXt chunk 里存 `__asset:` 资源）。
- 规范导入 `importCharacterCardSpec`（`characterCards.ts:778-1096`）：V2 读 `extensions.risuai` 的 `emotions/additionalAssets/vits/bias/viewScreen/customScripts/sdData`，支持 base64 或 `__asset:`；V3 遍历 `data.assets`，处理 `emotion`、`x-risu-asset`、`icon`（`name: main`）、`ccdefault:`、`embeded://`、`data:`，同时保留未识别资源为 `ccAssets`（`characterCards.ts:896-962`）。
- V3 `character_book` 由 `convertCharbook` 转为内部 `loreBook[]`，并转存 V2/V3 扩展字段（`characterCards.ts:1097-1199`）；`data.extensions.risuai` 可携带 triggers、regex、backgroundHTML、license、lowLevelAccess、onboarding、defaultVariables、moduleNamespace 等（`characterCards.ts:1051-1076`）。`lowLevelAccess` 导入时会弹确认（973-977）。
- 导出 `exportCharacterCard`（`characterCards.ts:1304-1540`）支持 `png`/`json`/`charx`/`charxJpeg`、`spec: v2|v3`。V2 用 `createBaseV2`（1206-1300），V3 用 `createBaseV3`（1591-1724）：表情图转 `emotion` asset、附加资源转 `x-risu-asset`、补 `icon/ccdefault:`，并按文件类型写 PNG 扩展 chunk 或 CharX 的 `embeded://assets/...`（1396-1534）。未识别资源仍保留，便于再导出。
- 兼容性代价：结构非常“RisuAI 扩展化”，带有大量 `extensions.risuai` 私有字段；跨前端使用时对方可能只读取标准字段，RisuAI 专属 trigger/regex/assets 会丢失。导出安全上，`virtualscript` 明确留空（1280/1702），说明作者也把虚拟脚本视为高风险。

### 2.5 插件、Lua 与脚本分层

- **三层扩展**：① 正则 `customscript` → 显示/输入/输出/流程处理；② 触发器 `triggerscript`（V1/V2 效果 DSL + `triggerlua` Lua）；③ JS 插件（API v3，及历史 V2 运行路径）。另有声明式 `RisuModule`（`.risum`），可打包 lorebook、regex、trigger、assets、custom toggles、MCP（`src/ts/process/modules.ts:19-35`），用于“内容包”而非执行代码。
- **API v3 沙箱**：`executePluginV3` 为每个插件创建隐藏 iframe（`src/ts/plugins/apiV3/v3.svelte.ts:1664-1682`）；`SandboxHost` 设置 `sandbox="allow-scripts allow-modals allow-downloads"`、严格 CSP（`connect-src 'none'; frame-src 'none'; object-src 'none'` 等），插件只能通过 postMessage RPC 调用宿主导出 API（`apiV3/factory.ts:462-466,799-952`）。宿主侧提供 SafeDocument/SafeElement/LocalStorage/IndexedDB 代理，并限制危险 URL/只读路径（`v3.svelte.ts:719-755`）。
- **权限**：`PluginPermission = 'fetchLogs'|'db'|'dbWrite'|'mainDom'|'replacer'|'provider'|'sendChat'|'embedding'|'inlay'`（`apiV3/pluginPermissionCache.ts:1-3`）；关键 API 调用前逐项弹窗/按脚本 hash 缓存同意，部分权限周期复核（`v3.svelte.ts:650-718`）。网络请求必须经宿主代理，敏感 Authorization 头有专门处理。
- **插件能力**：自定义 provider、编辑 input/output/process/display、文本 replacer、UI 菜单/浮动按钮/聊天面板、TTS 前后钩子、inlay 读写、数据库读写与 patch、MCP 注册、sendChat 触发等（`plugins.md` 与 `v3.svelte.ts`）。
- **旧版 V2**：运行时代码仍保留 `loadV2Plugin`，但导入时拒绝 `//@api 2.0/2.1`（`plugins.svelte.ts:343-352`），仅兼容既有已安装插件；`checkCodeSafety` 用 acorn 拦截 `eval`/`new Function`，并把 `window`/`localStorage`/`document` 等改写为安全代理（`pluginSafety.ts`），但代码自述静态检查有限，不能当强安全边界。
- **Lua**：`wasmoon` 提供 Lua 引擎，`runScripted`/`runLuaEditTrigger` 在 `src/ts/process/scriptings.ts` 执行；触发器类型包括 start/input/output/display/request/manual，效果含 cut/modify chat、system prompt、regex、run LLM、image gen、sendAIprompt、impersonate、command、runTrigger 等（`src/ts/process/triggers.ts:20-49`）。Lua 可通过 `generateImage` 产出 `{{inlay::...}}`（`scriptings.ts:401-424`）。没有独立 worker 级隔离，主要靠 `lowLevelAccess` 确认与宿主 API 限制；不适合直接当安全边界宣传。

## 3. 核心功能机制深挖

### 3.1 预设、提示词模板、宏与顺序

- 预设类型 `botPreset`（`database.svelte.ts:1639-1743`）包含采样参数、`promptTemplate?: PromptItem[]`、`promptSettings`、regex、seperateModels、fallbackModels、customAPIFormat、thinking 参数等；`presetTemplate` 默认顺序为 `main → description → personaPrompt → chats → lastChat → jailbreak → lorebook → globalNote → authorNote`（2085-2118），旧路径通过 `formatingOrder` 拼接并在末尾自动追加 `postEverything`（`process/index.svelte.ts:1238-1240,1506-1508`）。
- **PromptItem 类型**（`src/ts/process/prompt.ts:7-65`）：`plain/jailbreak/cot`、`chatML`、`persona`、`description`、`lorebook`、`postEverything`、`memory`、`authornote`、`chat`（可指定 `rangeStart/rangeEnd` 插历史区间）、`cache`（按 depth/role 插缓存断点）。`PromptSettings` 控制 assistant prefilling、postEndInnerFormat、发送名字、工具覆盖、CoT 深度等。
- 组装在 `process/index.svelte.ts:351-1508`：先建 `unformated` 的 main/description/persona/lorebook/chats/lastChat/globalNote/authorNote/postEverything 桶；有 `promptTemplate` 时按模板块展开（691-900、1313-1505），无模板时按旧 `formatingOrder` 展开；`chat` 块支持 role 映射与 group 模板；最后在 `runLuaEditTrigger('editRequest')` 前可改写（1538）。`PromptDataItem.svelte`、`PromptDiffModal.svelte` 提供模板条目编辑/差异预览。
- **条件/开关**：`customPromptTemplateToggle` + module toggles 用 `parseToggleSyntax` 解析，值与 `globalChatVariables['toggle_*']` 绑定，可在宏里用 `{{#if}}`/`{{toggle::}}` 控制条目（`process/index.svelte.ts:265-286`；`parser.svelte.ts:1364-1405`）。`jailbreakToggle` 控制 jailbreak 类块是否进入 prompt。
- **CBS 宏引擎**（`src/ts/cbs.ts`、`parser.svelte.ts`）：`{{char}}`、`{{user}}`、`{{persona}}`、`{{description}}`、`{{lorebook}}`、`{{getvar::x}}`/`{{setvar::x::v}}`、`{{getglobalvar}}`、`{{time}}`、`{{calc}}`、`{{#if}}`/循环/数组/字典、随机等大量回调（`cbs.ts:118-` 注册，`risuChatParser` 在 `parser.svelte.ts:1647`），并有块级 `{{#if ...}}` 语法（`parser.svelte.ts:1230-1534`）。这使 prompt/lore/脚本共享同一宏语言，但学习成本与注入面都很大。
- **SillyTavern 兼容**：`detectPromptJSONType` 识别 ST 的 STCHAT/PARAMETERS/STCONTEXT/STINST（`prompt.ts:103-125`）；`importPreset` 对 ST chat-completion 预设按 `prompt_order` 映射 main/jailbreak/chatHistory/worldInfoBefore/charDescription/personaDescription，并保留顺序与启用状态，忽略 dialogueExamples/charPersonality/scenario/worldInfoAfter（`database.svelte.ts:2501-2604`）。旧版 context/instructions 有独立 `stChatConvert` / `promptConvertion`（`prompt.ts:156-254,291-`），NAI 预设也有单独参数搬运（`database.svelte.ts:2477-2499`）。
- 每条助手消息可记录 `promptInfo`（promptName、promptToggles、实际 prompt）与 token breakdown（`database.svelte.ts:1938-1978`），便于“模型到底看到了什么”的排查；`PromptDiffModal` 可对比预设版本。**建议 Mingle 优先借这一点。**

### 3.2 世界书/Lorebook 触发、递归与扫描

- 入口 `loadLoreBookV3Prompt`（`src/ts/process/lorebook.svelte.ts:75-669`）：合并角色 `globalLore`、当前聊天 `localLore`、已启用模块 lorebook（75-82）；角色可覆盖 `scanDepth`（默认 db `loreBookDepth`，初始化 5）、`tokenBudget`（默认 800）、`fullWordMatching`、`recursiveScanning`（默认 true）。
- `searchMatch`（100-235）只取最近 `searchDepth` 条聊天消息（108），递归开启时把已激活 lore 文本追加进搜索语料（136-143）。支持：关键词拆逗号、次关键词/selective（532-537）、大小写不敏感并去空格子串匹配（179-228）、`fullWordMatching` 按空格分词（192-208）、`useRegex` 时将 `/pattern/flags` 编译为正则（145-177）。**注意全词匹配对中文不友好**：中文无空格时整段被当作一个词，只有关键词等于整条消息才命中；Mingle 若实现应改为按 Unicode 词/字母数字边界或专门 CJK 规则。
- **多轮递归**：`while(matching)` 循环扫描所有未激活条目；新激活条目若非 `@@unrecursive` 且全局递归开，则 push 进 `recursivePrompt`，下轮参与所有条目匹配（257-260,596-608）。`@@unrecursive`/`@@recursive`/`@@no_recursive_search` 可逐条覆盖（504-513）。
- **装饰器语法**：内容经 `CCardLib.decorator.parse` 解析 `@@activate_only_after`、`@@activate_only_every`、`@@keep_activate_after_match`、`@@dont_activate_after_match`、`@@depth/@@reverse_depth`、`@@role user|assistant|system`、`@@position ...`、`@@scan_depth`、`@@match_full_word`、`@@match_partial_word`、`@@probability`、`@@inject` 等（`lorebook.svelte.ts:305-520`）；`convertCharbook` 还会把 CT 的 probability/selectiveLogic/delay 等转成装饰器或扩展字段（`characterCards.ts:1125-1191`）。
- **预算与排序**：激活条目按 `priority/insertorder` 降序装填，累计 token 不超过 `tokenBudget` 即截断（613-625），再按 `insertorder` 升序输出（627-629,666-668）；token 数按 CBS 解析后的文本计算（577-581）。`@@inject` 支持 append/prepend/replace 到其他 lore 文本（632-664）。激活日志 `matchLog` 有收集但源码中未发现 UI 使用（全仓搜索仅定义处），属于“有数据、未暴露”。
- 外部导入/导出：`importLoreBook`/`exportLoreBook` 支持 ST world info 对象映射，`convertExternalLorebook` 映射 keys/content/order/constant/selective 等（`lorebook.svelte.ts:710-752`）；角色卡内置 `character_book` 通过 `convertCharbook` 映射（`characterCards.ts:1097-1199`）。扫描只针对当前聊天消息和递归 lore，不扫描角色描述/系统提示词（100-143），这是设计边界。

### 3.3 内置正则脚本与显示转换

- `src/ts/process/scripts.ts` 的 `ScriptMode = 'editinput'|'editoutput'|'editprocess'|'editdisplay'`（18）；`processScriptFull` 依次执行：Lua edit trigger（103）→ `editdisplay` 的 display trigger（105-123）→ API v2/插件 `pluginV2[mode]`（125-132）→ CBS 解析（134）→ 预设 regex + 角色 regex + 模块 regex（135）→ 缓存命中/逐条执行（136-350）。
- 每条脚本有 `in/out/type/flag/ableFlag`（`database.svelte.ts:1364-1372`）；`out` 支持 `$n` 换行、`{{data}}`、隐式末尾换行；`in` 在 `<cbs>` flag 下先 CBS（177-180）；flag 会清洗为有效 JS 正则 flag，错误脚本被 catch，避免中断。
- 特殊 out/动作：`@@emo <label>` 直接切换表情并记入 `CharEmotion`（185-207）；`@@inject` 可把处理后的数据写回消息（208-212）；`@@move_top/@@move_bottom` 配合 `<move_top/move_bottom>` 移动匹配内容（213-247）；`@@repeat_back` 重复上一条同角色消息匹配片段（257-292）；flag 里还可声明 `<order N>` 决定执行顺序（305-350）。**这让正则不只是“美化”，而是 UI 状态机的一部分。**
- 执行点：输入框发送前 `editinput`（`DefaultChatScreen.svelte:284`）；历史消息进请求前 `editprocess`（`process/index.svelte.ts:917`）；模型输出后 `editoutput`（1709/1768/1794/1867/1871）；Markdown 渲染前 `editdisplay`（`parser.svelte.ts:791`）。`@@inject`/`@@emo` 等写回能力意味着显示正则也可能改数据，Mingle 若扩展 scope 需明确“只读显示”与“可写处理”的边界与权限提示。
- 不依赖用户脚本的内置显示转换：CBS 宏、`{{img/emotion/asset/bg/...}}` 资源标签、`{{inlay::}}`、Markdown/代码高亮、`<think>` 折叠、`<tool_call>` 展示（`parser.svelte.ts:763-815`）；导入的 HTML 用 DOMPurify 清洗（`parser.svelte.ts:817-843`）。
- 风险：正则/替换由角色卡携带，导入三方卡片等于执行其正则；Mingle 当前仅显示层，风险低但表达力有限。建议引入“scope + 是否可写回 + 是否允许副作用（表情/注入）”三元权限，而不是直接放开全部模式。

### 3.4 SupaMemory / HypaMemory / 长记忆压缩

- **触发位置**：`process/index.svelte.ts:1083-1152`。仅当聊天开启 `supaMemory` 且已选某种记忆算法/模型时进入；优先级：Hanurai → HypaV2 → HypaV3 → SupaMemory；否则退回简单丢历史消息（1156-1160）。失败会 `throwError` 并中止发送，模型/嵌入配置不当会阻塞聊天。
- **SupaMemory**（`memory/supaMemory.ts:12-431`）：超上下文时删旧消息直到找到上次 memo id，读取保存的摘要；`asHyper` 时把历史 chunk 交给 `HypaProcesser`（本地/远程 embedding）做相似检索，取前 3 段 `past events`；否则调用摘要模型（旧 OpenAI instruct/completions、`subModel` 或本地 distilbart）生成摘要，再作为 `memo: supaMemory` 的 system 消息插回（172-181）。摘要 prompt 可配置 `supaMemoryPrompt`，但默认是非结构化短摘要。
- **HypaV2**（`memory/hypav2.ts:335-669`）：维护 `mainChunks`（摘要+已覆盖 chat memos）和 `chunks`（摘要分块）；按 `hypaChunkSize`（默认 3000）批量摘要，保留末尾 4 条不总结；超预算时循环总结直到足够；可用 `hypaAllocatedTokens`（默认 3000）为检索预留“虚拟 token”并做相似度回填。数据结构相对简单，适合作为“分块滚动摘要”参考。
- **HypaV3**（`memory/hypav3.ts:29-185`）：独立 `HypaV3Preset/settings`，含摘要/重摘要 prompt、`memoryTokensRatio`（默认 0.2）、`maxChatsPerSummary`（6）、`recentMemoryRatio`（0.4）、`similarMemoryRatio`（0.4）、`extraSummarizationRatio`、`preserveOrphanedMemory`、`processRegexScript`、`doNotSummarizeUserMessage`、速率限制/并发参数。摘要带 `isImportant/categoryId/tags/chatMemos`，选择时固定保留重要摘要，再按配额选最近、相似（embedding + 可选 similarity correction）与随机摘要，最后包在 `<Past Events Summary>` 中（970-1645）；有 `HypaV3Modal.svelte` 显示/编辑/重摘要。实现量大（约 2000 行），不应整段移植，但“重要/最近/相似/随机配比 + 可编辑记忆库”很值得借鉴。
- **Hanurai**（`memory/hanuraiMemory.ts:9-103`）：不走 LLM 摘要，把旧消息做 embedding 后按最近 `maxRecentChatQuery=4` 条查询打分聚合，压到 `hanuraiTokens`（默认 1000）内，作为 `supaMemory` system 消息插回。适合“低成本相似片段检索”，但依赖 embedding 模型，且是纯文本注入、无主摘要。
- **Mingle 对照**：当前长记忆是固定摘要 prompt + 每条消息截断 800 字 + 300~800 字摘要 + 最近 N 条原文（`E:\codex\chat-app\src\App.jsx:1402-1455,1731-1737`）。可先补“可配置摘要提示词、结构化事实、摘要 token 上限/超限重摘要”，中期再做重要/相似检索；不要一上来做 HypaV3 的完整状态机。

### 3.5 表情立绘、对话内嵌媒体、背景与 TTS

- **表情数据模型**：`character.emotionImages: [label, assetId][]`、`viewScreen: 'emotion'|'none'|'imggen'`、`largePortrait`、`inlayViewScreen`、`newGenData`（`database.svelte.ts:1409-1421,1518-1520`）；`groupChat` 有 `viewScreen: single|multiple|none|emp` 与 `emotionImages`（1567-1583）。
- **选择机制**：输出后若未由正则 `@@emo` 改过表情，`emotionProcesser === 'embedding'` 时用向量匹配，否则用辅助模型按 `emotionPrompt2` 从标签表选一个词（`process/index.svelte.ts:2027-2219`）；保存最近约 5 次选择并带时间权重，未命中时回退 `neutral`（2202-2219）。`inlayViewScreen` 模式下模型输出的 `<Emotion="label">` 会被 `runInlayScreen` 转成 `{{emotion::label}}`（`inlayScreen.ts:5-10`）。正则 `@@emo` 可在 `editdisplay/editoutput` 直接设置（`scripts.ts:185-207`）。
- **呈现**：`ChatScreen.svelte:40-74` 在聊天右侧/移动区域渲染 `TransitionImage`，`TransitionImage.svelte` 做 0.5s 交叉淡入；`EmotionBox.svelte` 可多图拼排。角色配置页可增删表情图（`CharConfig.svelte:518-565`）。
- **内嵌资源**：`assetRegex` 支持 `{{raw|path|img|image|video|audio|bgm|bg|emotion|asset|video-img|source::name}}`（`parser.svelte.ts:447`）；`parseAdditionalAssets`（521-646）从 `additionalAssets`/`emotionImages`/模块资源解析，多重同名资源按 chatId 哈希稳定择一，缺失时可按编辑距离模糊匹配（649-676）；`{{source::char/user}}` 取主头像。`{{bg::...}}` 可做背景层（带暗化渐变，617-620），配合角色 `backgroundHTML/backgroundCSS`、全局 `customBackground`。
- **Inlay 资产**：`inlays.ts` 用独立 `localforage('inlay')` 存图片/音频/视频，图片会缩到 ≤1024×1024 像素、可转 webp/jpeg、可保留 NovelAI/ComfyUI/WebUI 元数据（`inlays.ts:49-149`）；`{{inlay::id}}`/`{{inlayed::id}}`/`{{inlayeddata::id}}` 渲染为图片/视频/音频（`parser.svelte.ts:716-750`）；多模态模型可读取 inlay 作为图片输入（`process/index.svelte.ts:935-991`）。`inlayMetadata.ts` 处理 PNG chunk/EXIF/WebP/NovelAI alpha stealth 元数据，是“生成图可追溯”的高级参考。
- **TTS**：`sayTTS`（`process/tts.ts:80-425`）按角色 `ttsMode` 分发：`browser speechSynthesis`、ElevenLabs、VOICEVOX、OpenAI/兼容 TTS、NovelAI、HuggingFace、VITS、GPT-SoVITS、FishSpeech；角色可配 `ttsSpeech`、音色、语速/音高、参考音频等，`ttsAutoSpeech` 自动朗读；插件还有 TTS 前后钩子（`ttsHooks.ts`）。对比 Mingle：Mingle 只有系统 `speechSynthesis`，但已有语音输入/识别；建议中期补“按角色绑定 OpenAI 兼容 TTS + 播放队列”，不必一次做 9 家。
- 风险：表情/资源/背景可随卡片导入任意 HTML/CSS/媒体，`backgroundHTML` 属于可执行展示面；Mingle 若开放需沿用 DOMPurify/白名单并限制外链。

### 3.6 图片生成：ComfyUI / SD WebUI / NovelAI

- `generateAIImage`（`src/ts/process/stableDiff.ts:66-985`）按 `db.sdProvider` 分支：`webui`（`/sdapi/v1/txt2img`，69-124）、`novelai`（V4/V4.5 参数、vibe/character reference、img2img 等，125-392）、`dalle`（393）、`stability`（436）、`comfy`/`comfyui`（488-587）、`kei`（588）、`fal`（625）、`Imagen`（685）、`openai-compat`（734）、`wavespeed`（792）。覆盖范围很广。
- **ComfyUI 实现较朴素**：读取 `comfyConfig.workflow` JSON；legacy 模式按 `posNodeID/posInputName`、`negNodeID/negInputName` 填值，否则全节点遍历，把字符串里的 `{{risu_prompt}}`、`{{risu_neg}}` 替换，并对数值 `seed` 随机化（488-535）；POST `/prompt`，每秒轮询 `/history` 直到超时，再 GET `/view` 取第一张输出图（537-582）。不支持节点自动识别、LoRA 映射、进度事件；**这方面 Mingle 的 `src/workflows.js analyzeWorkflow`、手动映射保留、进度/缓存更强，不应照搬 RisuAI**。
- **触发式生图**：角色 `viewScreen='imggen'` 时用辅助模型产出 `<ImgGen="prompt">` 或纯提示词，再经 `stableDiff` 生成（`process/index.svelte.ts:2232-2250`；`inlayScreen.ts:71-87`）；触发器 `imggen`、Lua `generateImage` 也直接生成并写 inlay（`triggers.ts:1546/1884`、`scriptings.ts:401-424`）；角色 `newGenData` 保存提示词/负面词/指令，支持 `{{slot}}`（`stableDiff.ts:14-64`）。
- 对比 Mingle：Mingle 已自动在正文段落间生成 ` ```img ` 卡片，带缓存、队列、重画、失败补齐、启动恢复（README 与 `src/chatImages.js`），体验更完整；RisuAI 的优势是供应商覆盖、角色级“立绘/生图视图”、Lua/触发器可编程生图。建议只吸收“按角色生图模式 + 可编程触发”和额外供应商，不动 Mingle 的缓存/自动配图主链路。

### 3.7 多角色群聊与翻译

- 群聊模型 `groupChat`（`database.svelte.ts:1567-1637`）：成员 `characters[]`、`characterTalks[]` 发言权重、`characterActive[]`、`orderByOrder`、`autoMode`、`oneAtTime`、`groupTemplate`/`groupOtherBotRole`、`useCharacterLore`、`globalLore`。
- `sendChat` 遇到群聊且无指定 index 时，按 `groupOrder` 逐个成员串行调用 `sendChat(index)`（`process/index.svelte.ts:297-329`）；`groupOrder` 先匹配上一条输入中出现的角色名，再按 `talkness` 概率随机补足，且排除上一条发言者（`src/ts/process/group.ts:52-90`）。`orderByOrder` 为 true 时跳过随机排序。每轮群聊可能触发多次模型请求，成本/延迟高，`oneAtTime`/`autoMode` 是控制开关。
- 群聊 prompt 用 `groupTemplate`（默认 `<{{char}}'s Message>\n{{slot}}\n</{{char}}'s Message>`），其他角色消息可按 `groupOtherBotRole` 设为 assistant/system，并支持 `sendName`（`process/index.svelte.ts:999-1013`）。
- 翻译（`src/ts/translator/translator.ts`）：`translateMain` 分发 LLM/DeepL/DeepLX/Bergamot/Google（121-241）；`translateHTML` 遍历 DOM 文本节点翻译，跳过 `translate="no"`，保护代码/样式，再回跑显示正则并序列化（257-501）；LLM 翻译有 `LLMTranslateCache` 与可导入导出的 `.risutl` 预设（28-30,507-599；`translator/presets.ts`）。输入框有 `autoTranslateInput`/反向翻译按钮（`DefaultChatScreen.svelte:509-529`）；聊天正文在 `ChatBody.svelte:125-144` 按需翻译显示。Mingle 当前无内置翻译，可中期加“消息级/输入级翻译”，不建议直接复制基于 DOM 的全局翻译重写方案。

## 4. UX/交互亮点与问题

**亮点**
- 专业用户可控性强：提示词模板可排序/条件开关/按区间插历史/缓存断点，PromptDiff 可对比；长记忆有 HypaV3 可视化编辑与批量重摘要。
- 资源系统统一：角色图、表情、背景、音视频、额外资源、inlay 元数据都走同一套标签/资产 ID，角色卡可携带资源跨端迁移。
- 调试与可观测性：记录每轮 `promptInfo`、token breakdown、模型/阶段耗时、fetch 日志、prompt diff；插件有 fetch logs、权限提示和错误弹窗。
- 多语言/主题/可访问性：7 种语言，英文兜底；多主题、圆角/字号/动画/缩放设置；移动壳与桌面壳分离但共享业务层。
- 导入雄心大：ST 预设/世界书、NAI 预设、V2/V3 角色卡、CharX、Risu 模块/预设、正则/翻译预设均有专用转换。

**问题**
- 复杂度高、概念多（预设/promptTemplate/FormatingOrder/模块/toggle/Lua/trigger/插件/正则/CBS 叠加），新用户学习曲线陡，UI 与数据模型都偏“Power user”。
- 移动端是 Beta：`betaMobileGUI` 需手动开启且要求刷新，按 UA/宽度二选一渲染，移动/桌面两套界面容易行为漂移；小屏下复杂提示词编辑器、资源管理、调试面板可用性未确认。Capacitor 配置未接入依赖。
- 长记忆强依赖辅助模型/embedding：未配置或接口失败会直接阻断发送；旧 SupaMemory 默认 prompt 过时，HypaV3 参数多、边界错误提示偏技术化。
- 备份/存储：Web 依赖 IndexedDB/OPFS 配额，浏览器清理/隐私模式仍有数据丢失风险；每次保存都写出完整主库与完整备份（虽然仅脏块重编码，但容器与备份仍全量），数据大时写放大明显；`splitChats` 仍标记 experimental；账号同步模式在 Web 下不保留本地备份。桌面主库/API key 未字段级加密。
- 正则/触发器/角色卡扩展具有写回、注入、生成图片、调用 LLM 的能力，导入不可信卡片风险高；`lowLevelAccess` 只是确认，不是强沙箱。Tauri CSP 为 null。
- 预设兼容是“尽力映射”而非无损：ST 的 dialogueExamples/charPersonality/scenario/worldInfoAfter 被忽略；ST 指令/上下文转换与 Chat Completion 预设不通用；不同采样参数、宏、条件语法仍有语义差。
- 移动端/本地化：没有日语（尽管大量 NAI/日系角色场景），翻译预设是扩展点；中文全词匹配 lorebook 有实际缺陷，说明跨语言边界测试不足。

## 5. 与 Mingle AI 的对比与可借鉴清单

> Mingle 参考路径均来自只读检查：`E:\codex\chat-app\src`、`main.cjs`、`README.md`。Mingle 已自称并实现了大量 Tavo 风格能力，以下只列“差距/可组合”，不做全盘替代建议。

| 维度 | RisuAI | Mingle AI 现状 | 对 Mingle 的含义 |
|---|---|---|---|
| 技术栈/平台 | Svelte 5 + Tauri + Web/多端；GPL-3.0 | React 18 + Electron + Windows；无 license 文件 | 架构不照搬；借“模型注册表/能力 flags”思想，保留 Electron IPC 与 React 状态模型 |
| 持久化 | 多后端、msgpack 块、20 份滚动备份、状态容错 | `state.json` + 图片/头像外置、原子写、恢复前快照、密钥 safeStorage | 保留 Mingle 的安全存储与原子写；补滚动自动备份/校验；不要迁到 msgpack |
| 角色卡 | V2/V3、CharX、PNG chunk、资源/扩展/表情、低权限确认 | V2/V3 文本 + `character_book`，丢弃 assets；私有 JSON 导出 | **优先**补 V3 assets + V2 risuai 表情 + 标准 V2/V3 导出 |
| 提示词 | 类型化模板、顺序/区间/条件/缓存、Author's Note/post-history、每轮 prompt 快照 | 单 system 拼接 preset/角色/世界/记忆/全局记忆，固定顺序（`characters.js:81-106`） | **优先**加“可插入槽位 + post-history/Author's Note + prompt 快照”，再考虑完整编辑器 |
| 世界书 | 递归、次关键词、正则/全词、词条 depth/role、概率、token 预算、匹配日志 | 固定最近 6 条、关键词/常驻、priority 排序（`library.js:133-145`） | 先加扫描深度/递归/次关键词/预算/触发预览；全词匹配勿照抄空格分词 |
| 长记忆 | Supa/HypaV2/HypaV3/Hanurai，分层摘要有配比与重要度 | 固定 prompt 滚动摘要 + 全局记忆条目（`App.jsx:1402-1455`） | 先结构化摘要/可配置 prompt/预算；中期做相似检索/important/category |
| 正则 | 4 种 mode、顺序/动作/写回/表情 | 仅显示层（`texttools.js:31-41`） | 保留默认只读显示；可选加“输出清洗/表情副作用”scope，并导入 Risu 脚本形状 |
| 表情立绘 | 标签资产 + 自动分类/正则/TransitionImage | 无表情图库/侧立绘 | **高价值**：V3 assets + 内嵌 `{{emotion::}}` + 侧栏轻量切换，先不做模型自动分类 |
| 对话内嵌图 | 命名资源标签 + inlay（图/音/视频）+ 背景 | ` ```img ` 自动配图卡片、缓存、背景图（`chatImages.js`、`App.jsx:3280`） | Mingle 自动配图更强；补命名资产库/背景视频音频/表情图即可，别替换主链路 |
| 图片生成 | 10+ 供应商，Comfy 朴素，角色 viewScreen/imggen、Lua/trigger | 7 类接口，Comfy 自动映射/LoRA/缓存/队列更强 | 保留 Mingle 工作流中心；可补 DALL-E/Stability/Fal 等接口与角色级生图触发 |
| TTS | 9 类供应商 + 角色级音色 + 插件钩子 | 仅 Windows 系统 TTS；有语音识别 | 中期按角色接 OpenAI 兼容 TTS/队列；无需一次做全 |
| 群聊/翻译 | 加权群聊串行发言、多角色模板；DOM/LLM 翻译 | 单角色会话；无内置翻译 | 群聊属中期功能；翻译可先做消息/输入级，避免 DOM 重写 |
| 插件 | iframe+CSP+RPC+权限；模块内容包；非 Tavo | Tavo `.tpg` 兼容，`new Function` 同权限（`pluginRuntime.js:369-401`） | **保留 Tavo**；补权限声明/用户同意/隔离与危险 API 收敛；可加声明式内容包 |
| 备份/安全 | 自动备份 20 份、损坏回退；但主库密钥未加密、CSP null | safeStorage、原子写、恢复前快照、备份不含密钥 | 以 Mingle 为安全基线，补滚动备份与备份加密选项，切勿照搬 RisuAI 的明文 key/宽 CSP |

### 立刻可做（低风险、复用现有架构）

1. **角色卡 V3 assets 入库 + 标准导出**：参考 `characterCards.ts:896-962,1591-1627`，在 `cardimport.js` 解析 `data.assets`：`type=emotion` → `persona.emotions[label]`，`icon/main` → 头像，`x-risu-asset/background` 存为角色资源；V2 `extensions.risuai.emotions` 兼容；`characters.js:109-125` 的导出增加 `chara_card_v3`（含 base64 assets/character_book）与 v2 选项。先不做 CharX ZIP/PNG 内嵌资源写回，标为后续。
2. **世界书“可解释触发”**：把 `library.js:133-145` 拆成“激活列表 + 组装”，加 `scanDepth`（默认 6 可调）、`recursiveScanning`、`secondaryKeys/selective`、`tokenBudget`、`useRegex`、`caseSensitive` 与 `matchLog`；在现有 `RequestPreviewDialog` 展示“命中条目/关键词/被预算裁剪”列表。优先做扫描深度、递归、预算和预览，不先做 `@@depth/role` 插入。
3. **请求快照持久化 + 提示词分槽**：借 RisuAI `Message.promptInfo`（`database.svelte.ts:1974-1978`），在 Mingle 助手消息保存 promptName/toggles/最终 messages 摘要（可截断），支持“本轮发送了什么”回看；同时在 `characters.js:81-106` 增加 `postHistory`/Author's Note 插槽（至少插在历史前后、可设 depth），为后续完整模板铺路。
4. **表情立绘最小闭环**：角色数据加 `emotions: {label,file}[]`、`activeEmotion`、`portraitMode`；聊天右侧显示立绘并做淡入；支持 `{{emotion::label}}` 与可选 `@@emo` 显示正则；角色编辑器可增删/预览。先做手动切换 + 正则/模型输出标签，不做自动分类模型。
5. **自动滚动备份**：在 `main.cjs` 现有 `backups/` 旁增加每 N 分钟/每次成功保存后的状态快照（含 state.json、images、avatars），保留最近 20 份并加校验/一键恢复；复用 `createRestoreSnapshot` 与原子写逻辑。Mingle 已有恢复前快照，补“周期性”即可。
6. **正则 scope 的兼容导入**：把 RisuAI/ST 正则导入为 Mingle 显示规则；新增 `scope: display|output` 可选字段，`output` 在保存前对 AI 文本清洗（不默认开启写回/表情副作用），并在 UI 标注。参考 `scripts.ts` 的 mode 与 flag 清洗，但不要直接启用 `@@inject`。
7. **导入提示与未支持字段**：角色卡导入时把丢失的 `assets/secondary_keys/position/depth/role/probability/scan_depth/recursive_scanning` 写入“兼容性报告”toast/弹窗；预设导入时列出被忽略的非 system 条目，避免用户误以为无损。

### 中期可做（需要模型/UI 结构调整）

1. **类型化 Prompt 模板**：参考 `prompt.ts:7-65` 但收敛为 Mingle 需要的槽位：预设条目、角色描述、世界书、历史区间、Author's Note、长期记忆、全局记忆、示例对话、生图指令；保留 Tavo `<tuiyan>/<ztl>/<Options>` 自定义标签处理（`presetTags.js`）作为显示层，不被模板重排破坏。先提供“简单/高级”两档。
2. **长记忆分层**：吸收 HypaV3 的“重要/最近/相似/随机”配比与可编辑摘要库，但使用 Mingle 现有 provider 选择；先实现“重要事实 + 最近摘要”双区，再做 embedding 检索（可复用/扩展现有插件 embedding 或本地向量）；加 token 预算和失败降级，避免 RisuAI 那样阻断发送。
3. **插件权限/隔离**：保留 Tavo 运行时与 `.tpg` 兼容，增加 manifest 权限（网络、文件、聊天写、生图、记忆、TTS）、首次调用同意、脚本 hash、按插件隔离文件根；高风险 API 走宿主代理；探索 iframe/worker 沙箱 + DOM 桥接。参考 `apiV3/factory.ts` 的 CSP/RPC/权限结构，不照搬其复杂 SafeDocument。
4. **声明式内容包**：RisuAI `RisuModule` 的 lorebook/regex/trigger/assets/toggles 打包模式可做成 Mingle `.minglepack`/Tavo 扩展包，让“角色+世界书+预设+正则+表情资源”一键安装，无需执行 JS。
5. **群聊/多角色**：若产品需要，参考 `group.ts:52-90` 的“点名优先 + 权重抽签 + 排除上轮发言者”，但必须加轮数/费用上限、`oneAtTime`、可中断；不要默认全自动串行多次请求。
6. **翻译与 TTS 可选增强**：消息级翻译（输入/显示双开关、缓存）和按角色 TTS 适配（OpenAI 兼容优先），沿用 Mingle IPC 封装；不要复制 RisuAI 的全局 DOM 翻译器与 9 家 TTS。
7. **移动端**：Mingle 当前 Windows 优先；若做移动/窄屏，参考 RisuAI 的独立移动壳 + 底部导航 + 返回栈，但用响应式三栏折叠与单套状态，避免“刷新后切换 Beta”的割裂；数据层保持本机/未来同步抽象，不绑定 Tauri FS。

### 不建议照搬

- GPL-3.0 代码直接复制/改名分发；应独立实现数据模型与流程。
- 单函数 2300 行的 `sendChat` 大编排、2665 行 `Database` 单体，以及 V1/V2/模块/Lua/插件多层叠加；Mingle 应按领域拆 service。
- RisuAI 的 iframe + 全套 SafeDocument API、旧版插件兼容、账户/云同步/Realm Hub、Node/Hono 自托管全后端；超出 Mingle 本地优先范围。
- 每次保存都写出完整主库并累积 20 份全量备份的写放大方案（尽管仅脏块重编码）；Mingle 的 `state.json`+外置图片+快照更轻。
- ComfyUI 的朴素模板替换、固定节点 ID 与 `/history` 轮询；Mingle 已有更优实现。
- “导入即全权执行”的卡片 trigger/Lua/regex 与宽 CSP；安全边界必须比 RisuAI 更严。
- 全量 17 家模型适配、9 家 TTS、ST 旧版 context/instructions 转换；按用户需求增量加。

### Mingle 已具备、应保留的优势

- 自动每轮正文配图 + 图片缓存/队列/失败补齐/重画（`chatImages.js`、README 29-31）。
- ComfyUI 工作流自动识别、LoRA 映射、手动映射保留（`workflows.js`）。
- Windows safeStorage 加密 API key、原子写、恢复前完整快照、备份不含密钥（`main.cjs:540-760,781-808`）。
- Tavo 插件兼容与设置表单自动渲染（`pluginRuntime.js`、`plugins.jsx`）；这是 RisuAI 不具备的。
- 中文 UI/预设标签/Tavo 面板/选项抽取等本地化体验（`presetTags.js`、`chatOptions.js`）；不能为了对齐 RisuAI 而退化。

## 6. 关键文件/路径索引

| 路径（相对于 `E:\参考项目\RisuAI`） | 用途 |
|---|---|
| `src/ts/storage/database.svelte.ts` | `Database/character/groupChat/botPreset/Chat` 类型、默认值、preset 导入/导出；核心数据模型 |
| `src/ts/storage/risuSave.ts` | 主库块编码/解码、gzip/msgpack、splitChats |
| `src/ts/storage/autoStorage.ts` | Tauri/IndexedDB/OPFS/Node/Account 存储选择与迁移 |
| `src/ts/globalApi.svelte.ts` | `saveDb` 保存循环、20 份备份、`globalFetch`、资源读写、内置备份恢复 |
| `src/ts/bootstrap.ts` | 启动加载、损坏回退、格式迁移、移动模式/Service Worker |
| `src/ts/characterCards.ts` | V2/V3 角色卡、CharX/PNG、资源/表情、Risu 扩展、Hub 导入导出 |
| `src/ts/process/index.svelte.ts` | `sendChat` 主流程、群聊、prompt 组装、lore/memory、流式、情绪、生图 |
| `src/ts/process/prompt.ts` | PromptItem 类型、ST 预设/指令检测与转换 |
| `src/ts/process/lorebook.svelte.ts` | 世界书激活、递归、装饰器、预算、ST lorebook 导入导出 |
| `src/ts/process/scripts.ts` | 正则脚本四种 mode、动作、缓存、`@@emo`/`@@inject` |
| `src/ts/process/memory/supaMemory.ts` / `hypav2.ts` / `hypav3.ts` / `hanuraiMemory.ts` | 四套长记忆/摘要/检索实现 |
| `src/ts/process/stableDiff.ts` | SD WebUI/NAI/ComfyUI/DALL-E/Stability/Fal/Imagen 等生图 |
| `src/ts/process/tts.ts` | 多供应商 TTS、角色音色/配置/自动朗读 |
| `src/ts/process/files/inlays.ts` | inlay 资产存储、重编码、元数据保留 |
| `src/ts/parser/parser.svelte.ts` | CBS 宏、`{{img/emotion/...}}`、`{{inlay::}}`、Markdown/DOMPurify |
| `src/ts/plugins/apiV3/factory.ts` / `v3.svelte.ts` | iframe 沙箱、MessagePort RPC、权限与宿主 API |
| `src/ts/plugins/plugins.svelte.ts` | 插件导入、legacy V2、插件生命周期 |
| `src/ts/process/triggers.ts` / `scriptings.ts` | 触发器 DSL、Lua/wasmoon、生图/写回/UI 副作用 |
| `src/ts/process/modules.ts` | `.risum` 模块：lore/regex/trigger/assets/toggles 打包 |
| `src/ts/translator/translator.ts` | 翻译分发、DOM 翻译、LLM 翻译缓存 |
| `src/ts/process/group.ts` | 群聊点名/权重顺序 |
| `src/lib/ChatScreens/EmotionBox.svelte` / `TransitionImage.svelte` | 表情立绘显示与淡入 |
| `src/lib/Setting/Pages/PromptSettings.svelte` / `PromptDataItem.svelte` / `PromptDiffModal.svelte` | 提示词模板 UI、条目编辑、差异对比 |
| `src/lib/Others/HypaV3Modal.svelte` | 长记忆可视化/编辑/重摘要 |
| `src/ts/drive/backuplocal.ts` | `.risudat` 本地整库备份与恢复（含部分备份限制） |
| `src-tauri/src/main.rs` | `native_request`/`streamed_fetch`/取消、OAuth、Tauri 命令 |
| `plugins.md` / `src/ts/plugins/migrationGuide.md` | 插件开发与迁移文档 |

Mingle 对照关键路径：`E:\codex\chat-app\src\characters.js`（提示词组装/角色）、`src\cardimport.js`（角色卡/世界书转换）、`src\library.js`（预设/世界书）、`src\texttools.js`（只读正则/全局记忆）、`src\chatImages.js`（内嵌配图）、`src\workflows.js`（ComfyUI）、`src\pluginRuntime.js`（Tavo 运行时）、`src\App.jsx`（发送/记忆/持久化）、`main.cjs`（IPC/存储/备份/生图）。

## 7. 未确认与边界

- Android/iOS 原生打包：仅有 `capacitor.config.ts`，无 Capacitor 依赖与 `android/` 工程；移动浏览器/PWA 路径已确认，原生 App 发布状态未确认。
- RisuAI 的 `hypaV3` experimental 实现与部分云端/账号/Realm/Hub 路径未逐行验证；本报告只确认本地可见调用链。
- 各类第三方 API 的实际行为、配额、模型列表时效性未测试（未联网）；文件引用仅表示代码存在适配分支。
- 未确认是否存在未纳入本报告的运行时分支/动态插件路径；RisuAI 代码量大（>11 万行），本报告聚焦与 Mingle 直接相关的机制。
