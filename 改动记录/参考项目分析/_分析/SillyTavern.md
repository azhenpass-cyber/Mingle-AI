# SillyTavern 源码分析报告（供 Mingle AI 参考）

> 分析对象：`E:\参考项目\SillyTavern`（shallow clone，`release` 分支，commit `591f1eb`，`package.json` 版本 `1.20.1`，提交日期 2026-12-20）。
> 方法：只读源码 + 仓库自带的 `AGENTS.md` / `.agents/skills/*` 维护文档；未安装依赖、未启动服务、未访问外网、未读取 Mingle AI 代码。行号均对应当前 clone；静态阅读无法确认的结论已标“未确认”。

## 1. 项目概览

### 1.1 定位与许可
- README：**“SillyTavern — LLM Frontend for Power Users”**，浏览器前端 + 本地 Node 代理服务，面向角色扮演用户与扩展开发者。
- License：**AGPL-3.0**（`LICENSE`、`package.json`）。对 Mingle 的含义：不能直接拷贝其源码进闭源产品，但可学习数据模型、交互与协议并重写。
- 产品原则（根 `AGENTS.md`）：Chat Completion 与 Text Completion 同等重要；没有“首选 API”；`getContext()`、事件、STscript 是公共 API 承诺；角色卡紧跟 V2、V3 只支持部分；明确写道“**已经有太多开关（too many toggles）**”；多用户只是目录 profile，不是安全边界。

### 1.2 技术栈
| 层 | 实现 | 位置 |
| --- | --- | --- |
| 运行时 | Node ≥ 20，纯 ESM（`"type": "module"`） | `package.json` |
| 服务端 | Express 4.21；helmet、csrf-sync、cookie-session、cors、compression、multer、rate-limiter-flexible、request-proxy/proxy-agent | `src/server-main.js`、`src/middleware/` |
| 文件/图片 | `write-file-atomic`、`node-persist`、Jimp、png-chunks-extract/png-chunk-text、yauzl/archiver、sanitize-filename | `src/endpoints/*` |
| 文本/Token | `tiktoken`、`@agnai/sentencepiece-js`、`@agnai/web-tokenizers` | `src/endpoints/tokenizers.js`、`public/scripts/tokenizers.js` |
| 向量 | 本地 `vectra.LocalIndex` | `src/endpoints/vectors.js` |
| 前端 | **无框架**：jQuery 3.5.1 + 原生 ES Modules，无构建步骤（`public/AGENTS.md`：“There is no framework and no build step for our own code. Do not add one.”）；仅第三方库由 webpack 从 `public/lib.js` 打到缓存目录 | `webpack.config.js:95,118`、`public/lib/`（2.6MB） |
| 页面 | 单页 `public/index.html`（8,342 行）；Markdown 为 showdown + DOMPurify | `public/script.js:1-4` |
| 测试 | 110 个文件，jest 单测 + Playwright 前端 e2e | `tests/{util,frontend}` |

### 1.3 目录结构
| 路径 | 作用 |
| --- | --- |
| `server.js` | 入口：解析 CLI → `globalThis.DATA_ROOT` → 动态 import `src/server-main.js` |
| `src/server-main.js` / `src/server-startup.js` | Express 装配、中间件、`setupPrivateEndpoints()` 挂载全部 `/api/*` 路由 |
| `src/endpoints/` | 数据 CRUD：characters、chats、groups、worldinfo、presets、settings、extensions、files、images、secrets、themes、vectors、moving-ui… |
| `src/endpoints/backends/` | 生成适配：`chat-completions.js`（2,706 行）、`text-completions.js`（586 行）等 |
| `src/prompt-converters.js` | 统一 messages ↔ Claude/Gemini 等原生格式（1,319 行） |
| `src/users.js`、`src/constants.js` | 用户目录模板、`getUserDirectories()`、默认内容 |
| `public/` | 前端资源：`index.html`、`script.js`（13,114 行）、`scripts/`（211 个 JS）、`css/`、`locales/`（18 个文件） |
| `public/scripts/extensions/` | 14 个内置扩展（regex、quick-reply、vectors、memory、stable-diffusion、tts、gallery、caption、translate、expressions、token-counter、attachments、assets、connection-manager） |
| `public/scripts/macros/` | 新宏引擎：`engine/{MacroLexer,MacroParser,MacroEngine,MacroRegistry,MacroEnvBuilder}.js` + `definitions/*` |
| `public/scripts/slash-commands/` | STscript 解析/执行器（29 个文件，`public/scripts/slash-commands.js` 6,762 行） |
| `default/content/` | 默认内容种子：settings.json、presets（34 context、38 instruct、Default openai）、Seraphina 角色卡、默认 Comfy 工作流、主题/背景 |
| `default/config.yaml` | 默认配置（port 8000、listen false、whitelist 仅本机、dataRoot ./data、enableUserAccounts false） |
| `plugins/`、`plugins.js`、`src/plugin-loader.js` | 服务端插件（`enableServerPlugins` 默认 false），CLI `node plugins.js install|update` |
| `src/electron/` | 极简 Electron 壳：import `server-global.js` 起本地服务，`SERVER_STARTED` 后 `BrowserWindow.loadURL(appUrl)` |
| `tests/`、`docker/`、`colab/`、`.agents/skills/` | 测试、部署、编码代理指南（st-generation/st-world-info/st-macros 等，极具参考价值） |

### 1.4 规模（当前 clone，排除 `.git`）
- 文件约 1,110 个，自有 JS 321 个约 16.5 万行（不含空行计数）；`public/scripts` 下 211 个 JS。
- 关键文件行数：`public/script.js` 13,114；`public/scripts/openai.js` 8,079；`world-info.js` 6,651；`stable-diffusion/index.js` 6,186；`group-chats.js` 2,617；`vectors/index.js` 2,439；`variables.js` 2,348；`extensions.js` 2,344；`regex/index.js` 2,180；`PromptManager.js` 2,144；`characters.js` 1,776；`chat-completions.js` 2,706；`prompt-converters.js` 1,319；`users.js` 1,139。
- 内置扩展 14 个、测试 110 个文件、locale 18 个。

### 1.5 启动方式
- `npm install` → `node server.js`（`Start.bat` 同；`UpdateAndStart.bat` = `git pull --rebase --autostash` + `npm install --no-save --ignore-scripts` + `node server.js`）。
- 首次启动由 `src/endpoints/content-manager.js` 的 `checkForNewContent()` / `seedContentForUser()`（:136-242）把 `default/content` 种子到 `data/<user>/`；仓库内 `data/` 为空。
- Electron：`npm run start:electron` → `src/electron/index.js`（见 1.3）。

## 2. 核心架构

### 2.1 服务器/前端边界与生成链路
- 路由集中在 `src/server-startup.js:141-189`：`/api/characters`、`/api/chats`、`/api/groups`、`/api/worldinfo`、`/api/presets`、`/api/settings`、`/api/extensions`、`/api/files`、`/api/images`、`/api/sd`、`/api/speech`、`/api/vector`、`/api/secrets`、`/api/backends/chat-completions`、`/api/backends/text-completions`、`/api/provider-request` 等约 45 个。
- 每个请求由 `src/users.js` 解析 `request.user` / `request.user.directories`；**密钥只存服务端**，生成时 `readSecret(request.user.directories, SECRET_KEYS.*)` 取出，浏览器不接触 key。
- Chat Completion 链路：`Generate()`（`public/script.js:4472`）收集 chat、跑正则、取世界书（`getWorldInfoPrompt`，`script.js:4839`）→ `prepareOpenAIMessages()`（`openai.js:1546`）→ `sendOpenAIRequest()`（`openai.js:3187`）POST `/api/backends/chat-completions/generate` → 服务端按 `chat_completion_source` 转发 → 流式/整包回应 → `saveReply()` + `reasoning.js`；工具调用时 Generate 可再次进入。
- 生成钩子：`GENERATION_AFTER_COMMANDS`、`GENERATE_BEFORE_COMBINE_PROMPTS`、`GENERATE_AFTER_COMBINE_PROMPTS`（`script.js:5438`）、`CHAT_COMPLETION_PROMPT_READY`、`GENERATE_AFTER_DATA`；扩展拦截器在 `script.js:4767` 调 `runGenerationInterceptors()`（`extensions.js:2043-2065`）。

### 2.2 数据目录与持久化
- 用户目录模板 `src/constants.js:16`（`USER_DIRECTORY_TEMPLATE`），运行时 `data/<handle>/`；写入规范见 `src/AGENTS.md`（一律 `request.user.directories`、`sanitize-filename`、`write-file-atomic`、保留未知字段、读失败不覆盖）。
- 关键落盘位置：

| 数据 | 路径（`data/<user>/` 下） | 形态 | 入口 |
| --- | --- | --- | --- |
| 设置 | `settings.json` | 一个巨大 JSON：`power_user`、`extension_settings`、`oai_settings`、`world_info_settings`、`tags`、`active_character` 等 | `saveSettings()`（`script.js:8440-8484`）→ `/api/settings/save`（`settings.js:220`） |
| 角色卡 | `characters/<name>.png` | PNG + tEXt 块内嵌 `chara`(V2) / `ccv3`(V3) JSON | `/api/characters/import|export|create|edit` |
| 单聊 | `chats/<avatar>/<chat>.jsonl` | 首行 `chat_metadata` 头，后每行一条消息；每 swipe 数据在 `swipes[]/swipe_info[]`，每消息附加在 `extra` | `/api/chats/*`，客户端 `public/scripts/chats.js` |
| 群组 | `groups/*.json` + `group chats/*.jsonl` | 成员/激活策略/生成模式；群聊消息 JSONL | `src/endpoints/groups.js` |
| 世界书 | `worlds/*.json` | `{entries: {uid: entry}}` | `/api/worldinfo/get|edit|import|list` |
| 预设 | `OpenAI Settings/`、`TextGen Settings/`、`NovelAI Settings/`、`KoboldAI Settings/`、`instruct/`、`context/`、`sysprompt/`、`reasoning/` | JSON；chat completion 预设含模型参数 + `prompts[]` + `prompt_order[]` + `extensions` | `src/endpoints/presets.js:16`（`getPresetSettingsByAPI`）、`public/scripts/preset-manager.js` |
| 备份 | `backups/` | 聊天 `.jsonl` 备份、设置快照（`/api/settings/make-snapshot|get-snapshots|restore-snapshot`，`settings.js:312-380`） | 各写入路径 |
| 向量 | `vectors/<collection>/` | `vectra` LocalIndex 文件 | `src/endpoints/vectors.js` |
| 扩展 | `extensions/<name>/` | git 仓库 + `manifest.json` | `/api/extensions/*` |
| 其他 | `backgrounds/`、`themes/`、`User Avatars/`、`assets/`、`user/workflows/`（ComfyUI 工作流）、`QuickReplies/`、`movingUI/`、`thumbnails/` | 文件 | 对应端点/扩展（目录名见 `src/constants.js:16-46`） |

- 设置保存痛点：客户端把整个 payload（含全部 `extension_settings`）POST，服务端直接 `writeFileAtomicSync(settings.json)`；官方 `public/AGENTS.md` 也承认“大型值会拖慢任何设置改动”。

### 2.3 API 适配层
- Chat Completion 来源 `chat_completion_sources`（`openai.js:178`）共 26 个：openai、claude、openrouter、ai21、makersuite、vertexai、mistralai、custom、cohere、perplexity、groq、electronhub、chutes、nanogpt、deepseek、aimlapi、xai、pollinations、moonshot、fireworks、cometapi、azure_openai、zai、siliconflow、workers_ai、minimax。
- `settingsToUpdate`（`openai.js:306`）是“设置字段 → 控件 id → 是否入预设”的注册表；新增一个生成参数要同时改：`default_settings`（:413）、`settingsToUpdate`、`index.html` 控件与事件、`createGenerationParameters()`（:2723）、服务端每个 provider 的手写 body 构造（`chat-completions.js` 2,706 行）、旧预设兼容、Connection Profiles。**扩展成本很高，Mingle 应把“请求参数映射”收敛到单一 adapter**。
- 自定义端点：`reverse_proxy` + `proxy_password`；OpenAI 兼容用 `chat_completion_sources.CUSTOM` + `custom_url` + `custom_include_body/exclude_body/include_headers`；`custom-providers.js` 管理用户自定义 provider 列表；`connection-manager` 扩展把“来源+模型+参数+密钥引用”存为 Connection Profile。
- Text Completion：`public/scripts/textgen-settings.js` + `/api/backends/text-completions/generate`；Ollama 的 NDJSON 流由 `parseOllamaStream()`（`text-completions.js:67`）转 SSE。
- `src/prompt-converters.js` 负责向 Claude/Gemini 等原生字段（system、image block、tool schema）转换。

### 2.4 流式输出
- 服务端直接转发上游 SSE（`forwardFetchResponse`），不在服务端解析内容；客户端 `public/scripts/sse-stream.js` 的 `EventSourceStream`/`SmoothEventSourceStream` 处理二进制分帧和跨 chunk 行缓冲（`getEventSourceStream()`，`openai.js:3211-3232`）。
- `getStreamingReply(data, state)`（`openai.js:3272`）把各家 delta 归一为文本/推理/工具调用/停止；`StreamingProcessor`（`script.js:3675`）逐帧刷消息并触发 `STREAM_TOKEN_RECEIVED`/`SMOOTH_STREAM_TOKEN_RECEIVED`；`power_user.smooth_streaming` 控制逐字平滑。
- 推理内容单列并折叠显示；工具调用与推理按 swipe 保存。取消：AbortController + 服务端监听 `request.socket.on('close')` 中断上游（如 ComfyUI `/interrupt`，`stable-diffusion.js:571-577`）。

### 2.5 角色卡 V2/V3、导入导出与群聊数据
- 卡片 PNG 规范：`src/character-card-parser.js:13-79` 写时同时写 `chara`(V2) 与 `ccv3`(V3)，读时 V3 优先；导出 JSON 用 `getCharaCardV2()` + `unsetPrivateFields()`（`characters.js:1735-1769`）。即**内部规范是 V2，V3 仅导入时接受**。
- 校验：`src/validator/TavernCardValidator.js:32`（V1/V2/V3；V2 校验 `data` 必填字段与 `character_book`；V3 校验 `spec_version` 3.0–3.x）。
- 导入：`/api/characters/import`（`characters.js:1649`）→ `importFromPng`（:1011）/`importFromJson`（:925）；支持 V1、V2、V3、Pygmalion JSON、**CharX**（`.charx` zip，`CharXParser`，`src/charx.js:51`，带表情/背景资源）、**BYAF**（`src/byaf.js`）、Risu 精灵图迁移（`importRisuSprites`）。
- V2 字段落地：`data.alternate_greetings` 统一为数组（:580-620）；`data.extensions.depth_prompt.{prompt,depth,role}`（:630-634）；`data.character_book` ↔ 世界书（读 `convertCharacterBook`，`world-info.js:5860`；写 `convertWorldInfoToCharacterBook`，`characters.js:671`）；未知字段保留。
- 角色卡携带扩展数据：`data.extensions.<name>`（如 `regex_scripts`、`sd_character_prompt`、quick reply 配置），由 `writeExtensionField()` 写回卡片（`st-context.js` 暴露）。
- 聊天 JSONL：首行头含 `chat_metadata`（用户/角色名、`world_info`、`timedWorldInfo`、`note_prompt`、`variables`、`integrity` 等），之后每条消息一行；`is_system` 表示“对 prompt 隐藏”而非 system 角色（`public/AGENTS.md`）。
- 群聊：`groups/*.json`（成员、`activation_strategy`、`generation_mode`、`disabled_members`、`allow_self_responses`、`auto_mode_delay`）+ `group chats/<id>.jsonl`；消息带 `original_avatar`/`force_avatar` 以区分发言成员。
- 导出面：角色卡 PNG/JSON、聊天 JSONL、预设 JSON、Prompt list、世界书、正则、Quick Reply、主题；`/api/content/*` 另支持 Chub/AICC 在线导入（`content-manager.js:400-693`，Mingle 本地优先可不接）。

### 2.6 插件/扩展加载机制
- 发现：`GET /api/extensions/discover`（`src/endpoints/extensions.js:545`）扫描三层（必须有 `manifest.json`）：内置 `public/scripts/extensions/<name>`、用户 `data/<user>/extensions/<name>`（显示为 `third-party/<name>`）、全局 `public/scripts/extensions/third-party/<name>`；同名时用户级优先。
- 客户端 `public/scripts/extensions.js`：`discoverExtensions()`（:308）→ `getManifests()`（:549）→ `activateExtensions()`（:580）。规则：按 `manifest.loading_order` 排序；检查 `requires`（Extras 模块）、`dependencies`（缺依赖或依赖被禁用则不加载）、`minimum_client_version`（对比 `/version` 的 client 版本）、`extension_settings.disabledExtensions` 黑名单；通过 `<script type="module">` 动态插入 JS（`addExtensionScript` :825）、追加 CSS 与 locale；`hooks`（`activate/disable/delete/clean/enable` 等）由 `callExtensionHook()`（:416-478）`await import(url)` 取**具名导出函数**执行，超时 5 秒。
- 生成拦截器：manifest 的 `generate_interceptor` 指定 `globalThis` 函数，`runGenerationInterceptors()`（`extensions.js:2043-2065`）在每次生成前调用，可 `abort`、改写 `chat`、写 extension prompt。SD 用 `SD_ProcessTriggers`（交互式“画…”触发，`stable-diffusion/index.js:387-448`）；Vectors 用 `vectors_rearrangeChat`（重排/回填长记忆，`vectors/index.js:805`）。
- 安装/更新：`src/endpoints/extensions.js` 用 `simple-git` 克隆/拉取/切分支/查版本/删除（:157-545），前端显示可更新提示；第三方扩展受 `enableExtensionsAutoUpdate` 控制（未确认具体读取位置）；服务端插件走 `src/plugin-loader.js` + `plugins/` + `node plugins.js install|update`（`enableServerPlugins: false`、`enableServerPluginsAutoUpdate: true`，`default/config.yaml:423-425`）。
- 公共 API：`SillyTavern.getContext()`（`public/scripts/st-context.js:143`）返回稳定对象（`characters/chat/chatMetadata/extensionSettings/chatCompletionSettings/powerUserSettings/macros/eventSource/eventTypes/setExtensionPrompt/substituteParams/generateQuietPrompt/generateRaw/getWorldInfoPrompt/getPresetManager/SlashCommand*/executeSlashCommandsWithOptions/callGenericPopup/writeExtensionField/tokenizers/streamingProcessor/chatInput` 等）；`events.js` 约 110 个事件；STscript 在 `public/scripts/slash-commands.js` + `slash-commands/`；**Quick Reply**（`public/scripts/extensions/quick-reply/`，v2.0.0）是可导入导出的脚本按钮集（按钮承载 STscript），是最接近“Tavo 插件”且低风险的数据驱动扩展形态。

## 3. 角色扮演核心机制深挖

### 3.1 Prompt Manager / Chat Completion 预设
- 类与入口（`public/scripts/PromptManager.js`）：`Prompt`（:80，字段 `identifier/role/content/name/system_prompt/position/injection_position/injection_depth/injection_order/forbid_overrides/extension/injection_trigger`）、`PromptCollection`（:201）、`PromptManager`（:300；`init` :432、`getPromptCollection` :1516、`shouldTrigger` :1549、`preparePrompt` :1277、`getPromptOrderForCharacter` :1207、`export` :1793、`import` :1819、`makeDraggable` :1918）。
- 预设 = 模型参数 + `prompts[]` + `prompt_order[]`。`default/content/presets/openai/Default.json` 有 12 个条目：`main`、`nsfw`、`dialogueExamples`(marker)、`jailbreak`、`chatHistory`(marker)、`worldInfoAfter/Before`(marker)、`charDescription`、`charPersonality`、`scenario`、`personaDescription`、`enhanceDefinitions`。`prompt_order[character_id].order[]` 是“条目 + 顺序 + 启用”的清单；`openai.js:700-703` 定为 `strategy:'global', dummyId:100001`，默认顺序：main → worldInfoBefore → personaDescription → charDescription → charPersonality → scenario → enhanceDefinitions(关) → nsfw → worldInfoAfter → dialogueExamples → chatHistory → jailbreak。
- 组装步骤（`preparePromptsForChatCompletion`，`openai.js:1371`；`populateChatCompletion`，:1189）：
  1. 生成侧传入的 worldInfoBefore/After、角色描述/性格/场景、quietPrompt、bias、extensionPrompts 组成 `systemPrompts[]`，按 `identifier` 与用户 prompt 合并（marker 条目被填充内容/角色/深度/优先级，:1476-1497）。
  2. `getPromptCollection(type)` 按顺序收启用且 `shouldTrigger(prompt, generationType)` 的条目；禁用 `main` 仍以空内容保留（扩展相对插入锚点）；`preparePrompt` 做 `substituteParams()`（群聊带 `groupOverride`）。
  3. 角色卡 `system_prompt`/`post_history_instructions` 覆盖 main/jailbreak，除非 `forbid_overrides` 或该 prompt 被禁用（:1499-1517）。
  4. 固定先放 worldInfoBefore/main/worldInfoAfter/charDescription/charPersonality/scenario/personaDescription，再按用户顺序放其余 system/user 条目（`nsfw`、`jailbreak` 始终在该组）；`enhanceDefinitions`、`bias` 追加。
  5. 相对插入的扩展 prompt（`summary`、`authorsNote`、`vectorsMemory`、`vectorsDataBank`、`smartContext` 及任意 `extension && position`）经 `injectToMain()` 放在 main 前/后（:1269-1311）；`injection_position === ABSOLUTE` 的走 in-chat。
  6. `populationInjectionPrompts()`（:814）：按 `injection_depth` 从 0 向上插入（0=最新消息处），按 `injection_order` 分组、按 system/user/assistant 合并；depth 上限 `MAX_INJECTION_DEPTH=10000`（`script.js:525`）。
  7. `populateChatHistory()`（:889）：先预留 newChat/groupNudge/continueNudge 预算；**从最新消息向前**加入，`!canAfford` 即 `break`（自然丢弃旧消息，:1074）；最后 `newChat`（`[Start a new Chat]`）置顶、`groupNudge`（`[Write the next reply only as {{char}}.]`）置底；`continue` 可改用 assistant prefill（:1324-1335）。
  8. `populateDialogueExamples()`（:1105）：把示例按 `<START>` 分段并插入 `dialogueExamples`，预算不足即停。
  9. `squashSystemMessages()`（:3972，:1613 调用）合并连续无名 system 消息（默认关闭）；`names_behavior` 控制名字写入位置（NONE/DEFAULT/COMPLETION/CONTENT，:207）。
  10. 预算：`setTokenBudget(openai_max_context, openai_max_tokens)`（:1571）；`ChatCompletion.add/insert` 超预算抛 `TokenBudgetExceededError`；`reserveBudget()` 为工具/预填预留。
- 开关与触发：逐条 checkbox；`injection_trigger` 生成类型过滤（`normal/continue/impersonate/swipe/regenerate/quiet`，`public/scripts/constants.js:36`）；`isPromptDisabledForActiveCharacter()` 按角色禁用。
- UI：拖拽排序（jQuery sortable :1919）、单条/总 token 计数、main/nsfw/jailbreak 行内 quick edit、角色/深度/优先级/`forbid_overrides` 编辑、Inspect 弹窗查看最终 messages、导入/导出/重置/新建（`templates/promptManagerHeader.html`、`promptManagerFooter.html`）。
- 导入导出：`export()` 输出 `{version, type:'global'|'full'|'character', data:{prompts, prompt_order}}`；`import()` 结构校验 + 按 `identifier` 合并（新覆盖旧）+ 按策略覆盖 `prompt_order`。扩展字段（如 `regex_scripts`）通过 `preset-manager.js` 的 `readPresetExtensionField/writePresetExtensionField` 随预设走。

### 3.2 宏与变量替换
- 双引擎：新引擎 `public/scripts/macros/`（入口 `substituteParams()` `script.js:3111`、`substituteParamsExtended()` `script.js:2945`），旧引擎 `public/scripts/macros.js`（747 行），由 `power_user.experimental_macro_engine` 切换（默认新引擎）。新引擎语法：`{{name}}`、`{{name::a::b}}`、`{{name}}text{{/name}}`、`{{#name}}`；参数内宏先求值；未知宏原样保留；handler **同步**返回字符串；flag 仅 `/` 与 `#` 生效（`.agents/skills/st-macros/SKILL.md`）。
- 内置宏（`macros/definitions/*.js`）：环境类 `{{user}} {{char}} {{group}} {{groupNotMuted}} {{notChar}} {{charPrompt}} {{charInstruction}} {{charDescription}} {{charPersonality}} {{charScenario}} {{persona}} {{mesExamples}} {{charDepthPrompt}} {{charCreatorNotes}} {{charFirstMessage}} {{charVersion}} {{model}} {{original}} {{isMobile}}`；聊天类 `{{lastMessage}} {{lastMessageId}} {{lastUserMessage}} {{lastCharMessage}} {{firstIncludedMessageId}} {{firstDisplayedMessageId}} {{lastSwipeId}} {{currentSwipeId}} {{allChatRange}}`；工具类 `{{if}}/{{else}} {{trim}} {{reverse}} {{space}} {{newline}} {{noop}} {{//}} {{input}} {{roll}} {{random}} {{pick}} {{banned}} {{outlet::name}} {{maxPrompt}}/{{maxContext}}/{{maxResponse}}`；时间类。
- 变量宏（`definitions/variable-macros.js`，共 18 个）：`{{setvar::name::value}}`、`{{getvar::name}}`、`{{addvar}}`、`{{incvar}}`、`{{decvar}}`、`{{hasvar}}`、`{{deletevar}}`、`{{setvarkey}}/{{getvarkey}}`，以及 `global` 前缀版本（`setglobalvar/getglobalvar/...`）。作用域：local → `chat_metadata.variables`（每聊天持久化，`variables.js:23-77`）；global → `extension_settings.variables.global`（随 settings，`variables.js:83-130`）。**副作用陷阱**：`setvar` 在任何 `substituteParams` 时机都会执行（含预览、token 计数），官方 skill 明确“除变量宏外宏不得改状态”。
- 扩展注册：`const { macros } = SillyTavern.getContext(); macros.register(name, {category, description, unnamedArgs, exampleUsage, handler})`（`macros/macro-system.js`）；单次占位符用 `substituteParams(text, {dynamicMacros:{...}})`；别名 `macros.registerAlias`；`macros.envBuilder` 可加环境值。

### 3.3 World Info / Lorebook（`public/scripts/world-info.js`，6,651 行）
- 入口：`getWorldInfoPrompt(chat, maxContext, isDryRun, globalScanData)`（:902，由 `script.js:4839` 调用）→ `checkWorldInfo()`（:4975）；扫描缓冲 `WorldInfoBuffer`（:209）；计时效果 `WorldInfoTimedEffects`（:489）；选书/排序 `getSortedEntries()`（:4855，合并 global/character/chat/persona 四类书，按 `world_info_character_strategy` 排列）；包含组 `filterByInclusionGroups()`（:5631）；条目定义 `newWorldInfoEntryDefinition`（:4345）；书缓存 `worldInfoCache`（`StructuredCloneMap`）。
- 条目字段（节选）：`key[]`、`keysecondary[]`、`selective/selectiveLogic`、`constant`、`vectorized`、`order`、`position`、`depth`、`role`、`probability/useProbability`、`group/groupOverride/groupWeight/useGroupScoring`、`excludeRecursion/preventRecursion/delayUntilRecursion`、`ignoreBudget`、`sticky/cooldown/delay`、`scanDepth`、`caseSensitive`、`matchWholeWords`、`matchPersonaDescription/matchCharacterDescription/matchCharacterPersonality/matchCharacterDepthPrompt/matchScenario/matchCreatorNotes`、`triggers[]`、`characterFilter[]`、`outletName`、`automationId`、`disable`。
- 触发与扫描（`checkWorldInfo`）：
  - 扫描文本 = 最近 `scanDepth`（全局 `world_info_depth`，:79；条目可覆盖，上限 `MAX_SCAN_DEPTH`）条消息（`WorldInfoBuffer.get()` :289），可附加扩展 prompt 的 `scan` 内容、全局来源（按条目开关）、递归缓冲；`matchKeys()`（:347）先尝试 `parseRegexFromString(key)`，正则键直接 `test`；否则按大小写/全词做包含或 `\W` 边界匹配；主键先 `substituteParams(key)`（:5165-5168）。
  - 过滤顺序（:5051-5255）：disabled → `triggers` 生成类型 → `characterFilter` → delay/cooldown/sticky → 递归标志 → 装饰器 `@@activate`/`@@dont_activate` → 外部激活（`WORLDINFO_FORCE_ACTIVATE`）→ `constant` → 活跃 sticky → 主键（+次键逻辑）→ `filterByInclusionGroups()`（组内按权重/分数选胜者）→ `verifyProbability()`（sticky 不重掷；失败者本轮不再尝试）→ token 预算（超出则停或对 `ignoreBudget` 放行）。
  - 预算：`budget = round(world_info_budget * maxContext / 100)`，默认 `world_info_budget=25`，`world_info_budget_cap` 可封顶（:83-91、:5002-5007）。
  - 递归：`world_info_recursive` 开启且本轮有成功新条目（去掉 `preventRecursion`）时，把其内容加入递归缓冲，下一轮 `scan_state.RECURSION` 再扫；`excludeRecursion` 阻止递归轮激活；`delayUntilRecursion` 按层级依次解锁（:5019-5027、:5371-5376）；`world_info_max_recursion_steps` 限制轮数；`world_info_min_activations` 在激活不足时逐步加大扫描深度（`scan_state.MIN_ACTIVATIONS`，配 `min_activations_depth_max`，:5352-5369）。
  - 事件：`WORLDINFO_ENTRIES_LOADED`；每轮 `WORLDINFO_SCAN_DONE`（监听器可改 `state/budget`）；`WORLDINFO_FORCE_ACTIVATE`；非 dry-run 结束发 `WORLD_INFO_ACTIVATED`（:910-913）。
- 插入位置（`world_info_position`，:865）：`before:0`、`after:1`、`ANTop:2`、`ANBottom:3`（并入 Authors Note 的 extension prompt，:5511-5515）、`atDepth:4`（按 `depth/role` 合并进 `WIDepthEntries`，:5478-5489）、`EMTop:5`/`EMBottom:6`（进对话示例）、`outlet:7`（`{{outlet::name}}` 引用）。激活内容先过正则（`getRegexedString(..., regex_placement.WORLD_INFO, {depth})`，:5448），再按 `order` 排序组装：`sortFn=(a,b)=>b.order-a.order` 后逐个 `unshift`（:98、:5444-5506），**最终文本块内 `order` 小的在前**（由代码推导，未运行验证）。
- 规模约束：官方 skill 指出真实用户有单本 2,000+ 条目；热路径禁止逐条 await/DOM/token 计数/编译正则；`loadWorldInfo()` 返回拷贝，大书需复用。推荐读 `tests/frontend/WorldInfoActivationOrder.e2e.js` 了解如何用事件驱动测试激活顺序。

### 3.4 Regex 脚本（`public/scripts/extensions/regex/`）
- 引擎 `engine.js`：`SCRIPT_TYPES`（:11）= `GLOBAL:0`、`PRESET:2`、`SCOPED:1`；`getRegexScripts()`（:98）按 `Object.values` 顺序合并 → **GLOBAL → PRESET → SCOPED**（即优先级）。SCOPED 存角色卡 `data.extensions.regex_scripts`；PRESET 存预设 `extensions.regex_scripts`；GLOBAL 存 `extension_settings.regex_scripts`。
- 作用范围 `regex_placement`（:281）：`USER_INPUT:1`、`AI_OUTPUT:2`、`SLASH_COMMAND:3`、`WORLD_INFO:5`、`REASONING:6`（`MD_DISPLAY:0` 已废弃）。
- 执行 `getRegexedString(raw, placement, {isMarkdown, isPrompt, isEdit, depth, characterOverride})`（:334）：按 `markdownOnly`/`promptOnly` 区分显示与提示词；`runOnEdit` 控制编辑时是否重跑；`minDepth/maxDepth` 按深度过滤；对每个 `placement` 命中的脚本按序调用 `runRegexScript()`（:391）。`findRegex` 可写 `/pattern/flags`；`substituteRegex`（:298）支持对 find 串做宏替换（NONE/RAW/ESCAPED）；`replaceString` 支持捕获组；`trimStrings` 过滤匹配；`RegexProvider`（:40）LRU 缓存 1000 条并重置 global/sticky 的 `lastIndex`。
- 调用点：显示侧 `messageFormatting`（`script.js:1954`）；生成侧 `script.js:4709/4749`（消息历史）、`6113`（用户输入）、`6720`（回复/impersonate）、`5744`（推理）；世界书 `world-info.js:5448`。
- 导入/导出（`index.js`）：`onRegexImportFileChange()`（:1563）接受单对象或数组，补 `uuidv4()` 后加入指定类型；导出单条 `regex-<name>.json`（:723）；字段 `scriptName/findRegex/replaceString/trimStrings/placement[]/disabled/markdownOnly/promptOnly/runOnEdit/substituteRegex/minDepth/maxDepth`。另有 `migrateSettings()`（:1396）、调试器与测试面板（`executeRegexScriptForDebugging` :965）；角色/预设删除时清理对应 scoped/preset 脚本（:1609-1731）。

### 3.5 长记忆 / 总结 / 向量 / 历史压缩
四条相互独立的路径，通过 `setExtensionPrompt(key, value, position, depth, scan, role, filter)`（`script.js:9330`）接入 prompt：
1. **Summary**（`public/scripts/extensions/memory/index.js`，973 行）：`MODULE_NAME='1_memory'`；默认提示词“Summarize the most important facts and events…”（:106），模板 `[Summary: {{summary}}]`（:107）；按 `promptInterval` 条消息自动总结（`summarizeChat` :542），或手动/斜杠命令 `forceSummarizeChat`（:479）；来源可选主 API（`summarizeChatMain` :682，走 `generateQuietPrompt`，可 `skipWIAN`）、WebLLM（:629）、Extras（:828）；结果写回聊天并 `setExtensionPrompt('1_memory', ...)`（:966），Generate 以 `extensionPrompts['1_memory']` 合并（`openai.js:1393`）。
2. **Authors Note**（`public/scripts/authors-note.js`）：`2_floating_prompt`；`note_prompt/note_interval/note_depth/note_position/note_role` 存 `chat_metadata`，按间隔重复注入，位置 IN_PROMPT / IN_CHAT(depth) / BEFORE_PROMPT；`allowWIScan` 时参与世界书扫描；世界书的 ANTop/ANBottom 也并到这里。
3. **向量 RAG**（`public/scripts/extensions/vectors/index.js`，2,439 行）：两个 extension prompt `3_vectors`（聊天记忆）与 `4_vectors_data_bank`（Data Bank 文件）。拦截器 `vectors_rearrangeChat` → `rearrangeChat()`（:805）：生成前用 `getQueryText(chat)` 检索最相关的 `insert` 条历史消息（保护最近 `protect` 条），按相似度重排、从 chat 中**移除**并拼成文本，经 `setExtensionPrompt('3_vectors', ..., position, depth, include_wi)` 回填（:889）；`enabled_files` 对 Data Bank 附件按 `chunk_size_db/overlap/chunk_count_db` 检索注入 `4_vectors_data_bank`；`enabled_world_info` 用相似度强制激活 WI 条目（发 `WORLDINFO_FORCE_ACTIVATE`，:1761）。嵌入源：transformers（本地 ONNX/WebLLM）、OpenAI/OpenRouter/Google/Cohere/Ollama/llama.cpp/vLLM 等（`src/endpoints/vectors.js`、`src/vectors/*`）；本地索引 `vectra`，`data/<user>/vectors/`；消息分块 `message_chunk_size`、按内容 hash 去重。
4. **Smart Context / ChromaDB**：仅保留 `extensionPrompts.chromadb` 兼容位（`openai.js:1428`），依赖外部 Extras/Chroma 服务，当前仓库内无实现（未确认其可用性）。
- 另有 `request-compression.js`（超长请求压缩）与 `tool-calling.js`/`reasoning.js` 处理工具结果与推理，不属记忆但影响上下文预算。

### 3.6 群聊与多人角色发言控制（`public/scripts/group-chats.js`，2,617 行）
- 激活策略 `group_activation_strategy`（:129）：`NATURAL:0`（`activateNaturalOrder` :1340：先匹配输入里被提到的成员名，再按 `talkativeness` 掷骰激活，最后随机兜底，并排除上一位发言者除非 `allow_self_responses`）、`LIST:1`（列表顺序 :1278）、`MANUAL:2`（不自动选人：用户输入只发消息，由 `force_chid` 指定成员触发；非用户输入时随机 1 人，:1127-1129）、`POOLED:3`（候选池轮转 :1295）；自动模式由 `groupChatAutoModeWorker`（:1496）按 `auto_mode_delay` 定时触发。
- 生成模式 `group_generation_mode`（:136）：`SWAP:0`（只用当前发言者角色卡）、`APPEND:1`（追加全部成员）、`APPEND_DISABLED:2`。
- 流程 `generateGroupWrapper()`（:1043）：按 type（normal/swipe/continue/quiet/impersonate）选出 `activatedMembers` → 逐个 `setCharacterId(chId)` 调 `Generate()`（:1161）→ 每人一条独立消息，支持自动续写与“队列”显示（`show_group_chat_queue`）。
- 群内差异：`getGroupDepthPrompts()`（:493）在非 SWAP 模式下为每个成员的 `extensions.depth_prompt` 按各自 depth 注入（`inject_ids.DEPTH_PROMPT_INDEX`，`script.js:4654`）；`groupNudge` 置于 chatHistory 底部（`openai.js:904,1086-1089`）；`new_group_chat_prompt` 占位。
- 成员管理：禁用成员（`disabled_members`）、排序（`reorderGroupMember` :1559）、`allow_self_responses`、静音精灵隐藏、群头像/成员头像；`groupCandidatesFilter`/`groupMembersFilter` 做候选筛选。

### 3.7 生图与 TTS 扩展
**生图**（`public/scripts/extensions/stable-diffusion/index.js` 6,186 行；`src/endpoints/stable-diffusion.js` 2,442 行）：
- 来源 `sources`（:74）：extras、horde、auto(A1111)、sdcpp、novel、vlad、openai、aimlapi、comfy、togetherai、drawthings、pollinations、stability、huggingface、chutes、electronhub、nanogpt、minimax、bfl、falai、xai、google、zai、openrouter、workersai、custom（本地 + 云全覆盖）。
- ComfyUI：`comfy_type` = `standard`（`comfy_url` 默认 `http://127.0.0.1:8188`）或 `runpod_serverless`；工作流存 `data/<user>/user/workflows/*.json`（`directories.comfyWorkflows`，`src/constants.js:41`），端点 `/api/sd/comfy/{workflows,workflow,save-workflow,delete-workflow,rename-workflow,ping,samplers,models,schedulers,vaes,generate}`（`stable-diffusion.js:487-635`）。客户端 `generateComfyImageCommon()`（:4346）读取工作流文本，替换 `"%prompt%"/"%negative_prompt%"/"%seed%"/"%denoise%"/"%clip_skip%"` 与 `"%model% %vae% %sampler% %scheduler% %steps% %scale% %width% %height%"`（:4429-4438）为 JSON 字面量；自定义占位符 `comfy_placeholders[{find, replace}]` 支持宏（:4373-4375）；`"%user_avatar%"/"%char_avatar%"` 内联为 base64（:4376-4397）。服务端 POST ComfyUI `/prompt`、轮询 `/history/<id>`、取 `/view` 转 base64（:564-635）；断开时调 `/interrupt`（:571-577）。默认工作流 `default/content/Default_Comfy_Workflow.json`。
- 触发 `initiators`（:108）：command（斜杠命令）、action（消息按钮）、interactive（用户消息匹配触发正则，经 `generate_interceptor: "SD_ProcessTriggers"` 在 Generate 前拦截）、wand（魔杖提示词）、swipe（追加图片）、tool（函数调用）。`generationMode`（:115）：CHARACTER/USER/SCENARIO/RAW_LAST/NOW/FACE/FREE/BACKGROUND/多模态变体；`generatePrompt()`（:3374）用 `generateQuietPrompt` 让 LLM 扩写提示词，结合 `prompt_prefix/suffix/negative_prompt`、角色专属 `character_prompts`（可写入卡 `extensions.sd_character_prompt`）、风格预设与 `refinePrompt()`（:839）；支持多模态 caption。
- 结果作消息图片/附件保存，`gallery` 扩展浏览，`image-metadata` 读 PNG 元数据；角色头像/背景可复用。

**TTS**（`public/scripts/extensions/tts/index.js` 1,470 行 + 30 余 provider 文件）：
- provider 注册：`registerTtsProvider(name, provider)` / `unregisterTtsProvider()`（:105/:132），内置映射 `ttsProviders`（:160）含 Edge、ElevenLabs、OpenAI、OpenAI-compatible、Azure、Google、Coqui、XTTS、GPT-SoVITS、Kokoro、Chatterbox、MiniMax、Volcengine、Pollinations、TTS-WebUI、System 等；provider 接口：`settingsHtml/loadSettings/getVoice/generateTts/fetchTtsVoiceObjects/previewTtsVoice/processText/dispose`（见 `tts/openai.js`、`tts/edge.js`；Edge 走 `/api/edge-tts/generate` 或服务端插件 `/api/plugins/edge-tts/generate`）。
- 角色→声音 `voiceMap` 存 `extension_settings.tts`；自动朗读由 1s 定时器（`moduleWorker`，:1656-1662）监听 `MESSAGE_SWIPED/CHAT_CHANGED/MESSAGE_DELETED/GENERATION_ENDED` 驱动，按段落/引号把文本拆成 `dialogue/action/other`（:667-673）应用不同路由；`saveTtsProviderSettings()` 持久化；语音识别走 `/api/speech/recognize`（`src/endpoints/speech.js:43`）。

## 4. UX / 交互设计亮点与痛点

**亮点**
1. **多抽屉布局**：顶栏 8 个抽屉（AI 配置 `#ai-config-button`、AI 响应 `#sys-settings-button`、格式化 `#advanced-formatting-button`、世界书 `#WI-SP-button`、用户设置 `#user-settings-button`、背景 `#backgrounds-button`、扩展 `#extensions-settings-button`、Persona `#persona-management-button`）+ 左抽屉 `#left-nav-panel`（采样参数）+ 右抽屉 `#right-nav-panel`（角色管理与卡编辑）+ 中枢聊天 `#sheld`；左右面板可钉住、可拖拽（Moving UI：`power_user.movingUI/movingUIState`，`RossAscends-mods.js` 的 `initMovingUI`，预设存 `/api/moving-ui/save` → `movingUI/<name>.json`）。
2. **消息级操作完整**：swipe 分支、重生成、继续、编辑、分支/删除、附件/图片、TTS 播放、SD 快捷按钮；每 swipe 独立生成数据（`extra`），推理折叠（`reasoning.js`），工具调用折叠（`tool-calling.js`）。
3. **可调试性强**：Prompt Manager 单条/总 token、Inspect 最终 messages（`PromptManager.js:1428-1465`）；消息的“提示词明细”（`itemized-prompts.js`，`localforage` 存 `promptStorage`）；正则调试器/测试面板；WI 全流程 console.debug（`[WI]`）；`/api/stats` 统计。
4. **设置搜索与说明**：`setting-search.js` 高亮用户设置内匹配项；设置项带 `?` tooltip 与文档链接；18 语言 i18n；`data-i18n` 属性。
5. **生态体验**：预设一键导出/导入；扩展面板查看依赖、加载错误、更新、切分支；支持从 Git URL 安装；Quick Replies 可分享；主题/背景/角色卡预览。
6. **移动端并非缺失**：`public/css/mobile-styles.css` + 多断点（1000px/768px/450px 等）+ `jquery.ui.touch-punch` + `isMobile` 宏；但窄屏上多抽屉叠加仍拥挤。

**痛点**
1. **单文件巨石**：`script.js` 13,114 行、`index.html` 8,342 行；全局可变状态（`chat`、`chat_metadata`、`this_chid` 用数组下标而非稳定 id、`oai_settings`）；`Generate()` 1,300+ 行，官方称 “fragile”；DOM id 与逻辑/扩展强耦合，重构与测试困难。
2. **设置分散**：顶栏 8 抽屉 + 左右面板 + 多个独立预设管理器（OpenAI preset、Context/Instruct/Sysprompt、TTS、SD、Regex、Vectors、Quick Replies 各自弹窗），同类设置出现在多个位置；官方自认“开关太多”。
3. **全量设置保存**：任一设置变更都序列化并 POST 整个 `settings.json`（含所有扩展设置），数据大时卡顿且易冲突；无字段级持久化。
4. **无统一迁移层**：文件 + 各扩展自行读写 JSON，升级靠每个扩展的 `migrateSettings`；旧数据兼容需人工 checklist；并发多窗口无锁（官方明确“同账号多窗口不支持”）。
5. **提示词行为隐式**：相对/绝对注入、marker 合并、system 合并、`names_behavior`、`system_prompt` 字段名等对用户不透明，需 Inspect/console 才能理解最终发送内容。
6. **双轨 API 带来复杂度**：Chat Completion 与 Text Completion/Instruct/NovelAI/Kobold 并行，产生大量条件分支（`openai.js` 8,079 行、`textgen-settings.js` 1,677 行），对只做 Chat Completion 的产品是负担。
7. **前端无构建/依赖 jQuery**：`public/lib` 2.6MB，全局脚本顺序敏感，i18n 依赖巨大 HTML 与模板混写；对 React/Vite 团队不可直接复用。

## 5. 与 Mingle AI 的对比 + 可借鉴清单

> 前提：未读取 `E:\codex\chat-app` 源码；Mingle 侧能力依据任务说明（Windows Electron + React + Vite、本地优先、Tavo 风格三栏、预设/世界书/正则/角色卡/长记忆/ComfyUI+云生图/Tavo 插件兼容）。ST 侧结论均出自上文源码。

**总体对比**：ST 是“浏览器 SPA + 本地 Express 服务 + 纯文件”的形态，Mingle 是“Electron + React”，二者在“本地文件 + 角色卡/预设 JSON + ComfyUI 工作流”上高度同构；最大差异是 ST 把提示词/世界书/正则/记忆做成了**高度可组合的提示词工程管线**，而 UI 与状态管理是反面教材；ST 的 Electron 壳只是“起本地服务再 loadURL”，并无可直接迁移的桌面能力。

### 立刻可做（低成本、高收益）
1. **Prompt 条目模型 + 拖拽排序**：把 Mingle 预设改为 `{id, role, content, enabled, marker, injectionPosition, injectionDepth, injectionOrder, forbidOverrides}` 列表；React 用 dnd-kit 实现拖拽；marker 键沿用 `main/worldInfoBefore/worldInfoAfter/charDescription/charPersonality/scenario/personaDescription/dialogueExamples/chatHistory/jailbreak/nsfw`。参考 `PromptManager.js:80,1516,1207,1277,1582-1596` 与 `openai.js:1189,1371-1520,700-703`；预设 JSON 结构参考 `default/content/presets/openai/Default.json`。附带做“每条 + 总计 token”、行内 quick edit、Inspect 最终 messages（`PromptManager.js:1428-1465`、`itemized-prompts.js`）。
2. **上下文预算器**：从新到旧填历史、超预算 `break`、为 newChat/群提示/工具预留（`openai.js:889-1096,1214,1242,1313-1320`）；用内容 hash 缓存 token（`tokenizers.js:444-482` 思路），本地优先可先 guesstimate（ST `BYTES_PER_TOKEN=3.35`，导出为 `CHARACTERS_PER_TOKEN_RATIO`，`tokenizers.js:11-13`）再可选接入精确 tokenizer。
3. **世界书基础**：主/次关键词、正则键、`caseSensitive/matchWholeWords`、`constant`、`probability`、`order`、百分比预算（`newWorldInfoEntryDefinition` :4345、`matchKeys` :347、`checkWorldInfo` :4975）；接着实现**递归**（`world_info_recursive` + `excludeRecursion/preventRecursion/delayUntilRecursion`，:5340-5387）与 **depth 注入**（:5478-5489、`openai.js:814`）——这是 ST 世界书体验的核心。
4. **正则脚本**：直接采用 ST 字段集 `findRegex/replaceString/placement[]/disabled/markdownOnly/promptOnly/runOnEdit/minDepth/maxDepth/substituteRegex/trimStrings`；区分“显示态替换”和“发送给模型的替换”；参考 `engine.js:281-465`、`regex/index.js:1522-1583`。导入支持单对象或数组（ST 兼容格式），便于复用社区脚本。
5. **角色卡 V2 兼容**：PNG `chara`/`ccv3` + JSON 读写，V2 为规范、V3 仅导入；`alternate_greetings`、`character_book`→世界书、`extensions.depth_prompt`、`extensions.regex_scripts` 映射到现有模块，未知 `extensions` 原样保留（`character-card-parser.js:13-79`、`characters.js:620-647,925-1063,1649,1735`、`world-info.js:5860`、`TavernCardValidator.js:32`）。
6. **宏引擎最小集（同步注册表）**：`{{user}}/{{char}}/{{group}}` + 角色字段宏 + `setvar/getvar/addvar/incvar`（local/global）+ `if/random/pick/roll` + `lastMessage` 类 + `outlet`；参考 `public/scripts/macros/{engine,definitions}`。做成纯函数 + 显式变量写入动作，避免 ST 的“替换即副作用”陷阱。
7. **预设/世界书/正则/角色卡导入导出**：Prompt list `{version,type,data:{prompts,prompt_order}}`、预设整包 JSON、世界书 JSON、正则兼容 ST 格式；导入按 `id` 合并、保留未知字段（`PromptManager.js:1793-1893`、`presets.js`、`world-info.js:6093`、`regex/index.js:1523`）。
8. **记忆双件套**：摘要（`memory/index.js` 的“提示词+间隔+注入 depth/role/scan”）与作者注（`authors-note.js` 的“间隔重复注入、位置可选、可扫描”）；几乎零依赖，能立刻把“长记忆”从一句设定变成可用功能。
9. **设置搜索 + 本地快照**：参考 `setting-search.js` 与 `settings.js:312-380`（make/get/restore-snapshot）；Mingle 用 SQLite/JSON 更简单。
10. **默认内容种子**：内置一套默认预设/示例角色/背景（对照 `default/content/index.json` + `content-manager.js:136-242`），新装即可用。

### 中期
1. **完整世界书状态机**：包含组（`filterByInclusionGroups` :5631）、时控效果 sticky/cooldown/delay（`WorldInfoTimedEffects` :489）、`WORLDINFO_SCAN_DONE` 式扩展点（:5418）、扫描文本缓存与 2000+ 条目性能；抽成纯函数模块并照 `tests/frontend/WorldInfoActivationOrder.e2e.js` 写测试。
2. **向量长记忆**：本地 embedding + 本地索引（vectra 或 SQLite 向量）；沿用“相关旧消息重排回填（保护最近 N 条）+ Data Bank 分块检索 + 可选 WI 相似度激活”（`vectors/index.js:805-926,1659-1761`）；注意按需向量化、hash 去重、分块 overlap、失败可重试（`onVectorizeAllClick` 的跳过与重试思路）。
3. **群聊/多角色**：参考 4 种激活策略 + `SWAP/APPEND` + 群内 per-character depth prompt（`group-chats.js:129-136,493,1043-1190`）；先 `LIST+SWAP`，再考虑 `NATURAL` 打分与自动续聊。
4. **插件/扩展机制（面向 Tavo 兼容）**：ST 的 manifest 字段（`display_name/loading_order/requires/dependencies/minimum_client_version/js/css/hooks/generate_interceptor`）+ 禁用列表 + `getContext()` 稳定 API + 事件 + Quick Reply 式脚本按钮（`quick-reply/`）值得作为“插件 2.0”设计蓝本；但 ST 的 `<script type=module>` + `globalThis` 注入信任模型不能直接搬到可云同步的插件；Mingle 应做权限声明、沙箱/Worker、明确 API 版本，且“Tavo 插件格式”需另行适配（未确认 Tavo 格式，ST 本身无 Tavo 兼容层）。
5. **生成拦截器管线**：预留 before/after 生成、可 abort、可改写 chat 与注入 prompt 的 hook（对照 `extensions.js:2043-2065`、`script.js:4767`），SD 交互触发与向量重排都依赖它；给每个 hook 加超时与可见错误。
6. **ComfyUI 占位符与工作流编辑**：补齐 `%prompt%/%negative_prompt%/%seed%/%model%/%vae%/%sampler%/%scheduler%/%steps%/%scale%/%width%/%height%`、自定义占位符宏替换、角色/用户头像内联、取消时 `/interrupt`、按角色/风格保存提示词（`stable-diffusion/index.js:4346-4458`、`stable-diffusion.js:564-635`）。
7. **角色卡携带扩展数据**：把世界书/正则/SD 提示词/Quick Replies 写入 `data.extensions.<name>`（`writeExtensionField`），导出即随卡迁移；让“导入一张卡就恢复完整设定”。
8. **TTS provider 抽象**：若后续扩多 TTS，参考 `tts/index.js` 的 provider 接口 + voiceMap + 自动朗读 + 文本分段（dialogue/action/other）。

### 不建议照搬
1. jQuery + 无框架 + 单 `script.js`/`index.html` 的架构与 DOM id 耦合；Mingle 的 React/Vite 应保持组件化，不要为“兼容 ST 扩展”引入全局 DOM 约定。
2. 单 `settings.json` 全量保存（ST 自认的反例）；用 SQLite/分表 JSON + 字段级更新。
3. 多用户 profile 目录、以 avatar 文件名为 id、`this_chid` 数组下标标识角色（`public/AGENTS.md` 明确警告）；Mingle 应从第一天使用稳定 UUID + 索引。
4. Text Completion/Instruct/NovelAI/Kobold 双轨与大量 provider 手写分支（`openai.js` 8,079 行、`chat-completions.js` 2,706 行）；只做 OpenAI 兼容 + 少数原生协议，把差异收敛到一个 adapter。
5. Electron 壳起本地 Express 再 `loadURL`（`src/electron/index.js`）；React 渲染进程直接 import 业务逻辑即可，无需 HTTP 服务。
6. `git pull + npm install` 式更新（`UpdateAndStart.bat`）；Windows Electron 应用 autoUpdater/增量包，并给本地数据做迁移版本号。
7. 直接改造 AGPL-3.0 源码进闭源产品；参考结构与协议，代码重写。
8. 宏求值带副作用（`setvar` 在预览/token 计数中多次执行）；模板替换保持纯函数。
9. 隐式的系统消息合并、名字注入等默认改写；默认透明，提供“查看最终请求”入口（Inspect 弹窗值得抄，但行为应显式可选）。

## 6. 关键文件 / 路径索引
| 主题 | 路径 | 关键点 |
| --- | --- | --- |
| 启动与路由 | `server.js`、`src/server-main.js`、`src/server-startup.js:141-189` | Express 装配、约 45 个 `/api` 路由 |
| 配置 | `default/config.yaml` | 端口、白名单、dataRoot、多用户、服务端插件 |
| 用户目录 | `src/constants.js:16`、`src/users.js` | `USER_DIRECTORY_TEMPLATE`、`getUserDirectories` |
| 设置 | `src/endpoints/settings.js:220-380`、`public/script.js:8440-8505` | 全量保存、快照、自动备份 |
| 预设 | `src/endpoints/presets.js`、`public/scripts/preset-manager.js` | 目录映射、扩展字段随预设 |
| 提示词管理 | `public/scripts/PromptManager.js`、`public/scripts/openai.js:1189-1520,1546,2723` | 条目/顺序/marker/注入/预算 |
| 默认预设 | `default/content/presets/openai/Default.json` | 12 条目 + prompt_order + 模型参数 |
| 宏 | `public/scripts/macros/`、`public/script.js:2945,3111`、`public/scripts/macros.js` | 新/旧引擎、变量宏 |
| 世界书 | `public/scripts/world-info.js`（:209,:489,:902,:4345,:4855,:4975,:5444,:5631,:5860） | 扫描/递归/预算/位置/包含组/选书 |
| 正则 | `public/scripts/extensions/regex/engine.js`、`.../regex/index.js` | placement、显示/prompt 分流、导入导出 |
| 记忆 | `public/scripts/extensions/memory/index.js`、`authors-note.js` | 摘要、间隔注入、`setExtensionPrompt` |
| 向量 | `public/scripts/extensions/vectors/index.js`、`src/endpoints/vectors.js`、`src/vectors/*` | 重排回填、Data Bank、vectra |
| 群聊 | `public/scripts/group-chats.js` | 激活策略、SWAP/APPEND、depth prompt |
| 生图 | `public/scripts/extensions/stable-diffusion/index.js`、`src/endpoints/stable-diffusion.js` | 26 来源、ComfyUI 占位符/工作流/取消 |
| TTS | `public/scripts/extensions/tts/index.js`、`tts/*.js`、`src/endpoints/speech.js` | provider 注册、voiceMap、自动朗读 |
| 角色卡 | `src/character-card-parser.js`、`src/endpoints/characters.js`、`src/validator/TavernCardValidator.js`、`src/charx.js`、`src/byaf.js` | PNG V2/V3、CharX/BYAF、内嵌世界书 |
| 聊天 | `src/endpoints/chats.js`、`public/scripts/chats.js` | JSONL 头+消息行 |
| 扩展 | `public/scripts/extensions.js`、`src/endpoints/extensions.js`、`public/scripts/extensions/*/manifest.json` | manifest、hooks、拦截器、Git 安装更新 |
| 公开 API | `public/scripts/st-context.js:143`、`public/scripts/events.js`、`public/scripts/slash-commands.js` | `getContext()`、事件、STscript |
| 续流 | `public/scripts/sse-stream.js`、`public/script.js:3675` | SSE 分帧、流式处理器 |
| Token | `src/endpoints/tokenizers.js`、`public/scripts/tokenizers.js` | tiktoken/sentencepiece、估算与缓存 |
