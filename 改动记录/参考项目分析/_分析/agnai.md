# Agnaistic (agnai) 源码分析报告

> 对象：`E:\参考项目\agnai`（shallow clone，`dev` 分支，HEAD `739b1ab`，2026-11-25，仅 1 个提交；`package.json:3` 版本 1.0.27）。
> 方式：仅做只读源码检查，未安装依赖、未构建、未启动、未访问外网；行号对应本 HEAD。
> 说明：Mingle AI 目录（`E:\codex\chat-app`）按要求未触碰；第 5 节的 Mingle 侧描述仅依据任务给出的定位（Electron + React + Vite，本地优先），不声称读过其代码。

## 1. 项目概览
- **定位**：面向 AI 角色扮演的多租户 Web 聊天应用（“Agnostic AI Chat”）；核心卖点是**多用户 + 多角色同房**、多模型服务、角色卡、Memory/Lore Books、图像与语音、订阅计费；官方托管站 `agnai.chat`（`README.md`）。
- **License**：AGPL-3.0（`package.json:6`、`LICENSE.md`）。AGPL 对“通过网络提供修改版服务”也触发源提供义务；如 Mingle AI 直接复用代码需做许可证评估（非法律意见）。
- **技术栈（实际代码）**：
  - 后端：Node.js + Express 4 + TypeScript；`tsc` 编译 `srv/`、`common/`（`srv.tsconfig.json`），`srv/bin.ts` 为 CLI。
  - 前端：**SolidJS 1.8** + `@solidjs/router` + TailwindCSS + Vite 8（**不是 React**，全仓 261 处 `solid-js` import，未发现 React/zustand 运行时依赖使用；`web/App.tsx`、`vite.config.mts`）。
  - 数据：MongoDB（`mongodb` 驱动，`srv/db/client.ts`；可选，无 DB 时禁用登录但不一定禁用匿名模式）、Redis（`ws` 跨进程/多实例消息总线，可选；`srv/api/ws/redis.ts`）。
  - 其它：`ws`、`jsonwebtoken`、`bcryptjs`、`multer`、`needle`、`pino`、`peggy`（模板语法解析）、`localforage`（浏览器匿名存储）、Stripe/Patreon 计费、S3 可选资产存储。
  - 可选 Python Pipeline：Flask，`model/app.py`（`/pipeline/status`、`/pipeline/summarize`，默认 5001）。
  - 版本细节：Dockerfile 用 `node:26.10.0-trixie-slim`（`Dockerfile:1`），PRD workflow 用 Node `22.14.0`（`.github/workflows/prd-deploy.yml`）；README 的开发说明明显滞后于当前 Vite 构建。
- **仓库结构**：`srv/` 服务端（`api/`、`db/`、`adapter/`、`image/`、`voice/`、`domains/` 订阅域、`sp-models/` 分词表）；`common/` 前后端共享（模型类型、prompt 组装、模板解析、请求适配、presets、valid 校验）；`web/` SolidJS SPA（`pages/`、`store/`、`shared/`、`tours/`）；`model/` Python pipeline；`db/` 仅占位（运行时数据目录）；`tests/` 8 个 spec（2 个空文件）；`LICENSE.md`。
- **部署方式**：
  - **npm 全局包**：`npm i -g agnai`，bin 为 `agnai`/`agnaistic`（`package.json:18-21`、`srv/bin.ts`）；默认开启 `JSON_STORAGE=1`、`SAVE_IMAGES=1`，数据写 `~/.agnai`；支持 `-p/--port`、`-d/--debug`、`-t/--tunnel`（LocalTunnel）、`-f/--files` 等（`srv/bin.ts:20-56`）。
  - **Docker**：镜像 `ghcr.io/agnaistic/agnaistic:latest`（`Dockerfile`）；`self-host.docker-compose.yml` 带 Mongo 8 与持久卷；`docker-compose.yml` 仅拉起 Mongo 8/Redis 7 供本地开发；`npm run up`。
  - **源码开发**：pnpm 10；`npm run build:all`（前端 Vite + 服务端 tsc）；`npm start`/`start:win`/`start:all`；`selfhost` 脚本构建后以 `SELF_HOST=1` 启动。
  - **配置**：`.env.template` + `srv/config.ts`（`JWT_SECRET`、`ADAPTERS`、`DB_*`、`REDIS_*`、`INITIAL_USER/PASSWORD`、`JSON_STORAGE`、`PIPELINE_PROXY`、`USE_S3`、Stripe/Patreon 等）；根目录 `settings.json` 仅支持 `baseEndTokens`（`README.md`、`template.settings.json`）。
  - **可选能力**：`CLUSTERING` 通过 `throng` 起多 worker（`srv/start.ts:92-110`）；`PUBLIC_TUNNEL` 启动 LocalTunnel；`PIPELINE_PROXY` 把 `/api/pipeline` 代理到 `localhost:5001`（`srv/app.ts:86-88`、`srv/api/pipeline.ts`）。

## 2. 核心架构
### 2.1 前后端边界（关键）
- 单体仓库、共享 `common/`：同一套 TypeScript 既被 Node 端编译运行，也被 Vite 打包进浏览器；两端通过 `module-alias`/Vite alias 解析 `/common/*`、`/srv/*`。
- **Prompt 主要在浏览器组装**：`web/store/data/bot-generate.ts` 的 `createActiveChatPrompt`/`buildChatRequest` 调用 `common/prompt.ts` 的 `createPromptParts`/`buildPromptPlaceholders`，再由 `common/template-messages.ts` 的 `toChatMessages` 生成 messages；请求体带完整 `prompt`、`messages`、`settings` 发给 `/api/chat/inference-stream`（`web/store/data/inference.ts`、`web/store/data/bot-generate.ts:572-634`）。
- 服务端 `/api/chat/inference*` 只做权限/预设选择与 provider 调度（`srv/api/chat/inference.ts:72-232` → `srv/adapter/generate.ts:197 createInferenceStream`），**不重建聊天 prompt**；`srv/adapter/generate.ts:321 createChatStream` 虽有服务端组装逻辑，但全仓未发现调用，疑似遗留/未启用（未确认其是否被外部脚本调用）。
- 服务端负责：Mongo 持久化、邀请/成员状态、WebSocket/SSE 分发、API Key 与计费、文件/图片资产、订阅模型缓存、适配器调用。前端负责：聊天状态机、prompt 与模板渲染、消息树、swipe/retry、场景事件、图片/语音触发、本地嵌入缓存。
- 结论：这是“**无状态推理网关 + 客户端编排**”架构，不是服务端权威会话；多用户共享会话时该边界带来一致性/信任问题（见 3.1、3.6）。

### 2.2 数据模型（collection 名与 `common/types/schema.ts`）
- `user` + `profile`（`schema.ts:84`、`:72`）：`User` 保存账号、bcrypt hash、加密的服务 key、`providers`、`defaultPreset`、`imageProviders/imagePresets`、`ui`、`sub`/`patreon`/`billing`、`apiKey` 等；`Profile` 仅 handle/avatar。
- `character`（`common/types/library.ts:16-66`、`schema.ts:44`）：`name/description/appearance/avatar`、`persona`（`wpp/sbf/boostyle/attributes/text`，`common/characters.ts:92-137`）、`greeting/scenario/sampleChat`；V2 扩展字段 `alternateGreetings`、`characterBook`、`extensions`、`systemPrompt`、`postHistoryInstructions`、`insert`、`prefill`、`creator`、`characterVersion`；另有 `json`/`voice`/`sprite`/`imagePresetId`。
- `chat`（`schema.ts:270-319`）：`userId`（房主）、`memberIds[]`、`characters: {charId: boolean}`、`tempCharacters`（会话内临时角色）、`memoryId`（逗号分隔多本书）、`scenarioIds/scenarioStates`、`treeLeafId`、`genPreset`/`genSettings`/`overrides`、`invisible`、`imageSource`、`mode`（`standard|adventure|companion`）。
- `chat-message`（`schema.ts:331-370`）：`chatId`、`msg`、`characterId`（AI 作者）、`userId`（真人作者）、`parent`（消息树）、`retries[]`（候选回复/旧 swipe）、`json`、`event/ooc/system`、`invisible`、`state`、`meta`、`imagePrompt`。
- `chat-member`（`:321`）、`chat-invite`（`:374`，`state: pending|rejected|accepted`）、`chat-lock`（`:385`，TTL 锁）。
- `memory`（`common/types/memory.ts`）：`MemoryBook{ userId, entries[] }` + `MemoryEntry{ name, entry, keywords[], priority, weight, enabled }`，并保留部分未支持的 V2 字段（`scanDepth/tokenBudget/recursiveScanning/extensions` 及条目的 `id/comment/secondaryKeys/constant/position/selective` 等）。
- `scenario`（`schema.ts:401-447`）：`ScenarioBook{ text, instructions, overwriteCharacterScenario, states[], entries[] }`；事件 `{name, requires[], assigns[], type, text, trigger}`，trigger 含 `onGreeting`、`onChatOpened(awayHours)`、`onCharacterMessageReceived(minMessagesSinceLastEvent)`、`onManualTrigger(probability)`。
- 其它：`gen-setting`（`UserGenPreset`，即 `GenSettings`，`common/types/presets.ts:100,127`）、`prompt-template`、`subscription-setting/tier/model`、`configuration`、`apikey`、`saga-template/saga-session`、`image-preset`；图片 provider/preset 实际存于 `user` 内数组。`srv/db/index.ts` 以 `store.{chats,characters,users,invites,presets,msgs,memory,...}` 聚合；索引由 `srv/db/client.ts:createIndexes` 建立。

### 2.3 API 路由
- 挂载（`srv/api/index.ts:22-36`）：`/api/user`、`/chat`、`/character`、`/classify`、`/admin`（subscriptions + admin）、`/horde`、`/settings`、`/memory`、`/scenario`、`/voice`、`/announce`；`JSON_STORAGE` 开启时另有 `/api/json`。
- `/api/chat` 路由（`srv/api/chat/index.ts:26-65`）：`/inference`、`/inference-stream`、`/completion`、`/guidance`、`/reguidance`、`/sd-models`、`/image-models`、`/embed-texts`、`/:id/send`、`/:id/image`、`/:id/voice` **均在 `router.use(loggedIn)` 之前**；之后才是 `/`（列表）、`/:id` 详情、`/:id/messages`、`/:id/message*`、`/:id/characters*`、`/invites`、`/:id/invite|uninvite|accept|reject`、`/:id/restart`、`/:id/image` 等。
- `/api/character`：列表/详情/创建/局部更新/全量更新/批量/收藏/删除/头像；`/api/memory`：书 CRUD；`/api/scenario`：书 CRUD；`/api/user`：登录注册、`/init`、资料、配置/密钥（含 `reveal-key`、`generate-key`）、preset 与 template CRUD、provider/image provider、删号；`/api/admin` 需 admin。
- OpenAI 兼容网关（`srv/api/index.ts:40-48`）：`POST /v1/completions`、`/v1/chat/completions`、`GET /v1/models`、`POST /v1/image|generate-image`（以及无前缀 `completions`/`chat/completions`/`models`），均经 `apiKeyUsage`，由 `inferenceApi`/`generateImageApi` 处理。
- 健康检查 `/healthcheck`（`srv/app.ts:53`）；静态资源 `/assets`、`/` 与 SPA fallback（`srv/app.ts:90-104`）。

### 2.4 认证与匿名模式
- JWT Bearer：`srv/middleware.ts:61-109` 解析 `Authorization: Bearer`（`verifyJwt`，`srv/db/user.ts:454`），`req.userId`/`req.authed` 注入；默认密钥 `JWT_SECRET`，缺失时生成并写 `.token_secret`（生产没有则启动报错，`srv/config.ts:27-48`）；默认有效期 `120d`（`:67`）。登录/注册/Google OAuth/Patreon 在 `srv/api/user/auth.ts`。
- 前端 JWT 存在 **JS 可读 cookie**（`Cookies.set('auth', jwt, { sameSite:'strict', expires:120 })`，`web/store/api.ts:687-705`），非 HttpOnly；XSS 可直接窃取。
- `srv/api/auth.ts`：`loggedIn`（仅 `req.userId`）、`isAdmin`、`apiKeyUsage`（先试 JWT，再查用户 `apiKey`，`srv/db/user.ts:516 validateApiAccess` 按服务端配置 `apiAccess: off|users|subscribers|admins` 限制）。`apiKey` 通过 `/api/user/config/generate-key` 生成并明文存于 user 文档（`srv/api/user/settings.ts:65-78`）。
- 匿名模式：无 Mongo 时 `getAppConfig` 返回 `canAuth:false`（`srv/api/settings.ts:77,187`），前端隐藏登录；匿名数据存浏览器 IndexedDB（localforage，`web/store/data/storage.ts` 的 `localApi`/`KEYS`/`fallbacks`，可下载/导入 guest-data JSON）。服务端匿名请求用 `Socket-ID` 头绑定 WS 连接（`srv/api/chat/message.ts:46-58` 仅回发 `sendGuest`，不落库；推理经 `sendGuest` 流式回传）。
- **自架 JSON 模式**：`JSON_STORAGE=1`（npm 包默认开启）时 `/api/json` 直接读写 `db/*.json`（`srv/api/json/index.ts:10-97`），**没有任何 `loggedIn`/`apiKeyUsage` 校验**；npm 包还默认 `SAVE_IMAGES=1` 并可用 `-t` 暴露公网。若公网可达，等同于未认证的全量数据读写接口（详见 3.6）。

### 2.5 流式生成
- 客户端 `web/store/data/inference.ts` 的 `inferenceStream`：默认走 `api.fetchSSE` 调 `/api/chat/inference-stream`（带 `Accept: text/event-stream`）；`sseRequest` 自行解析 SSE（`web/store/api.ts`），支持 abort、超时（open 120s/read 180s）。`localRequests` 的 self-host provider 走 `api.localSSE` 直接连本地端点。
- 服务端 `srv/api/chat/inference.ts:72 inferenceStream`：`isEventStream` 分支写 SSE；适配器是 async generator，产出 `partial/meta/error/thoughts`；`wrapped` 把事件写 SSE 并通过 `sendOne`/`sendMany`/`sendGuest` 发 WS；结束发 `data: [DONE]`。非 SSE 分支立即返回 `requestId`，靠 WS 推送。`/chat/inference`（`:511`）为非流式单次调用。
- 并发：`obtainLock(chatId|userId, 10s)`（`srv/api/chat/lock.ts:14`），但 `verifyLock` 被注释禁用，注释称改为“乐观策略”；锁的实现为先查后 upsert，非原子；长于 TTL 的生成可能与另一请求并发。
- 共享房间广播：`body.broadcast` 存在时 `getBroadcastMembers`（`:545`）取 `chat.memberIds` 并 `sendMany`（`:135-155`）；普通消息通过 `sendMany(chat.memberIds + owner)` 推 `message-created`/`message-edited` 等。
- 生成结果持久化：前端收到完整响应后调用 `/api/chat/:id/send` 以 `bot:true` 创建 AI 消息（`web/store/data/bot-generate.ts:545-560`、`srv/api/chat/message.ts:39-84`），即“客户端写回”；并非服务端直接落库。

### 2.6 导入/导出格式
- 角色导入（`web/pages/Character/port.ts:27-199`）：支持 Agnaistic 原生、Ooba（`char_name/char_persona/...`）、Tavern V1（顶层 `name/first_mes/...`）、Tavern V2（`spec === 'chara_card_v2'`，读取 `data.*`、`character_book`）、CAI/Charas（`extensions.charas`，读取 `data`）。图片卡：PNG/APNG `tEXt` chunk（`png-chunks-extract` + base64 JSON）、WebP EXIF `UserComment`、JSON 文件（`web/pages/Character/card-utils.ts`）；也支持 CharacterHub 下载（`downloadCharacterHub`，走 Chub API）。
- 角色导出（`common/characters.ts:28` `exportCharacter`、`web/pages/Character/DownloadModal.tsx`）：Tavern V2（`spec:'chara_card_v2', spec_version:'2.0'`，Agnaistic 专有字段放 `data.extensions.agnai`）、原生 JSON（去 `_id`）、Ooba JSON；有头像时导出 PNG 卡（`web/pages/Character/util.ts:188 createCharacterImageBlob`）；支持批量 zip（`web/store/character.ts:727 downloadCharacters`）。
- 聊天导出：`web/pages/Chat/ChatExport.tsx` 导出 `{name,greeting,sampleChat,scenario,treeLeafId,messages[]}`，`_id/parent` 截断为 8 位；对应服务端 `/api/chat/import` 再导入（`srv/api/chat/create.ts:95-172`）。
- 其它：preset JSON 导入/导出（`web/store/presets.ts:418 exportPreset`）；scenario JSON 带 `$schema: https://agnai.chat/schemas/scenario-schema-v1.json`（`web/pages/Scenario/components/DownloadScenarioModal.tsx`）；匿名整体数据 `guest-data-*.json`（`web/store/data/storage.ts:271 downloadGuestData`、`:293 importGuestData`）；Memory Book 未见独立导入/导出 UI（未确认）。

## 3. 功能机制（路径/符号/行号）
### 3.1 多真人 + 多 AI 同房（房间/邀请/成员/Turn/权限）
- 房间即 `chat` 文档：房主 `chat.userId`；同房真人 = `chat-member` 记录 + `chat.memberIds`；多个 AI = 主角色 `chat.characterId` + `chat.characters`（持久角色） + `chat.tempCharacters`（会话内临时角色，`srv/api/chat/characters.ts:68-157 upsertTempCharacter`）。`srv/db/chats.ts:168 canViewChat` 判定房主或 `chat-member` 可看。
- 邀请流程：`MemberModal.tsx:317 InviteUser` 让房主输入对方 **userId（UUID）**；`POST /api/chat/:id/invite` → `srv/db/invite.ts:49 create` 校验房主、不能邀自己、目标 profile 存在、非成员；`answer` 接受后插入 `chat-member` 并把 userId 拼进 `chat.memberIds`，`sendMany` 推 `member-added`，删除邀请（`:97-143`）。邀请列表 `GET /api/chat/invites` 仅按 `invitedId` 查询。
- 缺陷：
  - `create` 的重复邀请检查查的是 `{ chatId, inviteId: invite.invitedId }`（字段名写错，模型里是 `invitedId`），实际无效；`invite.ts:13-14` 的 TODO 也承认没有邀请上限/黑名单（`srv/api/chat/invite.ts:13-14`）。
  - `removeMember`（`srv/db/invite.ts:145-166`）和成员自行退出（`srv/api/chat/remove.ts:112-126`）只删 `chat-member`，**不从 `chat.memberIds` 移除**；`chat.memberIds` 仍被 `message.ts:63`、`edit.ts:97/130/189`、`inference.ts:550`、`ws/handlers.ts:97-98`、`image/index.ts` 用作广播/判断，导致已移除成员仍可能收到 WS 广播，且权限来源不一致。
  - 无角色（owner/member/admin 之外没有 moderator/editor）、无禁言/踢人权限细分、无在线 presence（`getActiveMembers` 只是查 `chat-member`，`srv/db/chats.ts:257`）、无邀请/消息频率限制、无用户搜索（只能贴 UUID）。
- Turn 控制：
  - **服务端没有 turn 队列/发言顺序**；`replyAs` 是前端 `chatStore.details[lastChatId].replyAs` 的本地状态（`web/store/chat.ts:27,280-285`；`getChatDetail` 返回的 `active` 只是成员列表）。
  - 发消息时 `ChatDetail.tsx:252-281`：OOC 走 `ooc`；`replyAs` 不存在且活跃 bot ≤1 时走 `send`，否则走 `send-noreply`（只保存不触发 AI）。多 bot 时需先在角色胶囊栏选 `replyAs` 或点某个角色触发 `request`（`responseStore.request`，`ChatFooter.tsx:81-110`；`bot-generate.ts:1086-1091`）。**角色胶囊栏仅在 `isOwner && activeBots.length > 1` 时渲染**（`ChatFooter.tsx:81`），非房主成员在多 bot 房间的选角/回合体验受限；可用键盘快捷键或对已有角色消息操作，但未逐路径验证。
  - 生成种类：`send`/`send-noreply`/`request(characterId)`/`retry`/`continue`/`self`（以 impersonate 角色身份生成）/`summary`/`chat-query`（`bot-generate.ts:60-90`、`:1024-1125`）。`retry` 按消息位置选 `replyAs`/截断历史（`:1024-1062`），由前端把新文本写回旧消息（见 3.4）。
  - 并发控制：`obtainLock(chatId, 10)` 在 `/inference-stream`（`inference.ts:158-162`）按 chatId 加锁；`verifyLock` 停用（`lock.ts:48-60`）；多个真人同时触发各自的 bot 是允许的，但可能产生并发写/树冲突。
- 权限矩阵（由代码读取归纳）：
  - 房主：改聊天设置/预设/记忆书/场景、增删角色、邀请/移除成员、编辑/删除/重试任意消息、删房（`edit.ts:10`/`:93`/`:116`/`:164` 等均校验 `chat.userId`；`remove.ts:17`/`:66`/`:129`）；`restartChat` 仅房主。
  - 成员：可看详情（`canViewChat`）、发消息、触发推理（`getRequestPreset` 在共享 chat 上允许成员使用房主 preset，`srv/adapter/generate.ts:305-312`）；可自行退出（`remove.ts:119-126`）。**不能**改设置/预设/角色/删除或重试消息（各路由仍要求 owner）。
  - 但 `GET /api/chat/:id/messages`（`srv/api/chat/message.ts:29-36`）与 `POST /api/chat/:id/send`（`:39-84`）**没有调用 `canViewChat` 或任何成员校验**：任意登录用户知道 chatId 即可读任意房间全部消息、向任意房间写入消息；guest 分支也不校验。`/chat/:id/image`、`/chat/:id/voice` 位于 `loggedIn` 之前，其中图片更新未校验 messageId 与 chat 的关系（见 3.6）。

### 3.2 角色卡 V2/V3、Memory Books/世界书触发、prompt/预设组装
- **版本支持**：`getImportFormat` 只显式识别 `spec === 'chara_card_v2'`（`web/pages/Character/port.ts:182-194`）；V3 无专门分支。V3 卡若带顶层 V1 兼容字段会落入 `tavern` 分支（只读顶层 + `data.character_book`/`alternate_greetings`），丢失 `system_prompt`/`post_history_instructions`/`creator`/`tags`/`character_version` 等；若不带则抛 `Unknown import format`。导出只生成 V2（`common/characters.ts:43-44`）。V2→native 转换见 `port.ts:49-179`；`characterBookToNative`（`common/memory.ts:228`）把 `entries[].keys/content/extensions/insertion_order/...` 映射为 `MemoryEntry`，但 `probability/useProbability/selectiveLogic/excludeRecursion` 等条目字段未复制（类型里有、转换里没有）。
- **Memory Book 挂载**：
  - 角色自带 `characterBook` 在每次回复时附加：`buildPromptPlaceholders` 汇总 `opts.books + replyAs.characterBook + opts.book`（`common/prompt.ts:604-612`）。
  - 聊天可挂多本书：`chat.memoryId` 是逗号分隔 ID（`ManageMemoryBooks.tsx`；前端 `getAuthedPromptEntities` 按 ID 过滤自己的 memory store，`web/store/data/common.ts:215-219`）。
  - **触发算法**（`common/memory.ts:73-225`）：取所有启用条目；只扫描最近 `memoryDepth` 条历史（`presetDefaults.memoryDepth=50`，`common/default-preset.ts:46`）；对每个条目的 `keywords` 在历史中按“从新到旧”找首个匹配（大小写不敏感，去掉除 `*`/`?` 外的正则元字符，`*`→`\w*`、`?`→`\w`，外加 `\b(...)\b` 与 `giu`）；条目不做 `constant`/`selective`/`secondaryKeys`/`probability`/`position`/递归扫描处理（`MemoryBook.scanDepth/tokenBudget` 只是保留字段，实际用 preset 的 `memoryDepth` 与 `memoryContextLimit`，默认 500）。匹配项按 `priority` 降序、`messageAge` 升序取预算内的项（`:199-218`），再按 `weight` 降序、`messageAge` 升序排序后反转拼接（`:220-226`，高 weight 在底部）。`{{char}}`/`{{user}}` 在条目内替换。
  - **多用户坑**：注释明确“非 owner 发起生成时拿不到房主的 memory book”（`srv/adapter/generate.ts:361-365`）；前端 memory store 只加载当前登录用户自己的书，所以共享房间里的 `chat.memoryId` 对成员实际不生效（`characterBook` 随角色对象可生效）。若在多用户产品中复用，必须把书放到服务端/房间级并做 ACL。
- **Prompt 组装**：
  - 模板语法由 Peggy 解析（`common/template-parser.ts`、`common/grammar.ts`）：支持 `{{placeholder}}`、`{{#if}}...{{else}}...{{/if}}`、`{{#each msg}}`（`.isbot/.isuser/.name/.msg`）、`vars.*`、`{{post}}`、`{{history}}`、`{{ujb}}`、`{{example_dialogue}}`、`{{chat_embed}}`/`{{user_embed}}` 等；`ModelFormat` 标签替换为 Alpaca/Vicuna/ChatML/Mistral/Llama3/Gemma/None 的 `<user>/<bot>/<system>` 包裹（`common/presets/templates.ts:5-95`）。
  - 预设优先级：`chat.genPreset` → `chat.genSettings` → `user.defaultPreset` → `user.defaultPresets[service]` → fallback（`srv/adapter/generate.ts:494-545 getGenerationSettings`）；preset 可指定 `promptTemplateId`/`gaslight`（自定义模板）、`useAdvancedPrompt`、`modelFormat`、`promptOrder`、sampler 参数、`parsers`（原文替换/移除）、`jsonEnabled/jsonSource` 等（`common/types/presets.ts:100-292`）。
  - 组装顺序：`createPromptParts`（`common/prompt.ts:251`）先算 `getPromptHistory`（`:717`，含消息可见性、角色/成员作者名、`{{char}}/{{user}}` 填充），`buildPromptPlaceholders`（`:508`）生成 `persona/scenario/sampleChat/greeting/memory/userEmbeds/chatEmbeds/post`，再由 `injectPlaceholders`（`:421`）渲染模板；`getSupplementaryParts`（`:646`）决定 systemPrompt 与 ujb 的覆盖顺序（角色 `systemPrompt/postHistoryInstructions` 覆盖 preset，chat override 仅在 `replyAs` 为主角色时覆盖，支持 `{{original}}`）；`getContextLimit`（`:951`）计算上下文；`fillPromptWithLines`（`:842`）从最新消息向前塞入 token 预算，`inserts` 按 depth 插入。
  - 简单模式的 `promptOrder` 由 `SIMPLE_ORDER` 转成模板（`getTemplate`，`:380`）；`ensureValidTemplate`（`:465`）在模板没有 history/post 时自动补。`getTemplate` 没有服务端校验缓存，模板来自 preset.gaslight/promptTemplate（DB/客户端），所以本质是“数据模板”，不是可执行代码。
  - `buildMemoryPrompt` 在不同回复角色（多 bot）下只绑定 `replyAs.characterBook`；`allPersonas` 会把房间内其他角色的人设注入（`:538-576`），这是多 AI 同房性格一致性的关键实现。
- **场景/预设模板**：ScenarioBook 的 `text/instructions/states/entries` 在聊天里作为 OOC/事件消息注入（见 3.4）；Saga（`common/types/saga.ts`）是另一套“冒险模板 + fields + init/loop/history”的结构化生成功能（前端路由仅 guidanceAccess/admin 可见，`web/App.tsx:63-66`）。

### 3.3 多模型 API 适配、OpenAI 兼容代理、Claude/Kobold/AI Horde
- 适配器枚举：`AI_ADAPTERS` 含 `agnaistic, third-party, kobold, novel, ooba, horde, openai, scale, claude, claude-v2, goose, replicate, openrouter, openrouter-completion, mancer, petals, venus`（`common/adapters.ts:181-197`）；第三方兼容格式 18 种：`kobold/openai/openai-chat/openai-chatv2/claude/ooba/llamacpp/aphrodite/exllamav2/koboldcpp/tabby/mistral/ollama/vllm/featherless/arli/gemini/lm-studio`（`:160-179`）；`THIRDPARTY_HANDLERS` 把格式映射到处理函数（`:131-152`）。
- 服务端 handler 表：`srv/adapter/agnaistic.ts:429-447` 映射到 `handleNovel/handleThirdParty/handleOAI/handleClaude/handleHorde/...`；`getHandlers`（`:449`）优先按 provider 解析，否则按 `settings.service`。`registerAdapter`（`srv/adapter/register.ts:9`）只注册部分外置 provider（`goose/mancer/openrouter/petals/replicate/venus/agnaistic`），其余走静态 handler 表；`config.adapters`（`ADAPTERS` env）决定 UI 可见列表。
- Provider 体系（`common/providers.ts`）：`KNOWN_PROVIDERS`（OpenAI、Anthropic、OpenRouter、Google、Mistral、DeepSeek、NanoGPT、Arli、Featherless、Chutes、Z.ai、DeepInfra、xAI、Nvidia、OrcaRouter、SpicyAPI…）、`KNOWN_SELF_HOST`（local 下的 OpenAI Compat、Tabby、Aphrodite、vLLM、llama.cpp、koboldcpp、Ollama、LM Studio、LocalAI、ooba）、`CUSTOM_PROVIDERS`（openai-chatv2/openai-chat/openai、remote 格式）；`getPresetConnection`（`:248`）从 preset + `user.providers` 解析 `service/format/url/key/local`。
- URL 与请求：`getOaiCompatibleUrl`（`common/requests/util.ts:203`）对第三方 URL 自动补 `/v1`（或 `thirdPartyUrlNoSuffix`）；`getBasePayload/getLocalPayload/getThirdPartyPayload`（`common/requests/payloads.ts:29/61/99`）统一构造 payload；`srv/adapter/openai.ts:53 handleOAI` 处理 OpenAI/兼容格式（`/chat/completions` 或 completions、reasoning 模型改 `max_completion_tokens`、图像输入、stop 序列）；Claude 见 `srv/adapter/claude.ts:59 handleClaude`（`claude`/`claude-v2`）；Kobold/Ooba 走 `srv/adapter/kobold.ts` 的 `handleThirdParty`；AI Horde 走 `srv/adapter/horde.ts`（匿名 key `0000000000`，模型/worker 过滤，`common/horde-gen.ts`）；OpenRouter 见 `srv/adapter/openrouter.ts`。`ChatAdapter` 可在会话级覆盖。
- `agnaistic` 托管适配器（`srv/adapter/agnaistic.ts:75 handleAgnaistic`）：校验订阅等级/平台 Patreon/Stripe，允许 guest 使用（受 `allowGuestUsage` 限制），按订阅模型下发服务端 API key 或直接走第三方 handler，或用自己的 WebSocket 流 `.../api/v1/stream` 输出 partial；这是官方托管站的订阅/模型路由核心。
- OpenAI 兼容服务端：`/v1/chat/completions` 等由 `inferenceApi`（`srv/api/chat/inference.ts:348`）处理；`model` 可以是 subscription model `_id` 或自己的 preset `_id`（`inference.ts` 的 preset 选择），messages 模式经 `renderMessagesToPrompt`（`common/template-messages.ts:205`）变成文本 prompt；支持 `stream` SSE。`inferenceModels`（`:303`）返回订阅模型与用户默认 preset。
- 本地请求（local-first 元素）：`getProviderConnection` 对 `self-*` 置 `local:true`，`getPresetConnection` 设 `localRequests`；前端 `web/store/data/inference.ts` 判断 `conn.local` 后直接 `api.localSSE({ host: conn.url, ... })` 调本地服务，认证头用 `provider.userKey`（`toSafeUser` 只对 `self-*` provider 解密并回传 `userKey`，`srv/db/user.ts:686-696`）。
- 风险：客户端提交的 `settings` 被服务端用于选 preset/URL；`getRequestPreset`（`srv/adapter/generate.ts:252-319`）在 `settings._id` 为空/default 或 `settings.userId` 与当前用户一致时不做 DB 归属校验；guest 分支直接跳过 preset 归属检查。构造 `service:'kobold'`、`thirdPartyFormat:'openai-chatv2'`、`thirdPartyUrl:'http://内网'` 等即可让服务端发起任意 URL 请求（SSRF 面；公网托管是否另有网关限制未确认）。`thirdPartyKey` 可为空从而回落到用户自己的 `oaiKey`，再发送到选定 URL。

### 3.4 场景/群聊/角色切换、消息编辑/分支/重新生成
- 场景事件引擎完全在前端（`web/store/event.ts:29-240`）：`onGreeting` 在首屏把 scenario.instructions 作为 OOC 入队，并按权重选事件；`onChatOpened` 按 `awayHours` 选间隔最久的事件；`onCharacterMessageReceived` 按 `minMessagesSinceLastEvent` 选事件并用 `preventLoop` 防止事件链循环；`onManualTrigger` 按 `probability` 加权随机。`requires` 支持 `!state` 取反，`assigns` 增删 `chat.scenarioStates` 并调用 `updateChatScenarioStates` 写回 chat；事件文本通过 `queue(chatId, text, 'send-event:<type>')` 发送，type 为 `world|character|hidden|ooc`（`getScenarioEventType`，`common/scenario.ts`）。服务端只存 scenario 与 chat 的 `scenarioStates`，**不校验也不自动触发**（`srv/api/scenario/index.ts` 只做 CRUD）。
- 多角色切换/群聊：`getActiveBots` 合并主角色、`chat.characters` 启用项与 `tempCharacters`（过滤 `favorite===false`/`deletedAt`）（`web/pages/Chat/util.ts:140-176`）；`Bot` 选择见 3.1。`tempCharacters` 可在 Participants 面板创建/停用/删除/恢复（`MemberModal.tsx`、`srv/api/chat/characters.ts:68`）。`impersonate` 允许用户以某个角色身份发言（`characterStore.impersonate`；`message.ts` 的服务端归属校验见下）。
- 消息树：`ChatMessage.parent` + `Chat.treeLeafId`；`toChatGraph`/`resolveChatPath`（`common/chat.ts:161/223`）在前端按 `treeLeafId` 还原当前路径；`toQuickGraph`（`:63`）、`getDeletionChanges`（`:127`）在删除时区分尾删与中间删除：中间删除把被删尾节点的子节点 `parent` 重挂到被删头节点的父节点（`srv/api/chat/remove.ts:8-57` 在事务中更新）。`forkChat`（`web/store/chat.ts`）只是把当前 leaf 指向某条消息，不复制数据，从而形成分支。`ChatGraph`/`GraphModal` 可视化树。
- 重新生成/编辑/swipe：
  - `retries` 是字符串数组：`retry` 把旧 `replacing.msg` 插到 `retries` 前面、把新响应写回 `msg`，`state:'retried'`（`web/store/data/bot-generate.ts:475-491`）；`continue` 在旧文本后追加（`:493-504`）；`swapMessage` 服务端可替换 `msg/retries/extras/imagePrompt`（`srv/api/chat/edit.ts:107-140`）；`updateMessageProps` 支持改 `parent`、`invisible`、`characterId`、`name` 等并可选更新 `treeLeafId`（`:142-199`）。
  - UI：`ChatDetail.tsx:129-147` 把最后一条消息的 `retries + msg` 组成可切换列表，`SwipeMessage` 仅 `isOwner && list.length>1` 或最后一条时显示（`:507-516`）；`Message.tsx` 的 `MessageOptions` 包含 edit/regenerate/fork/delete/visible/attach/gen-image（`Message.tsx:751-900`），`onKeyDown` 快捷键在 `ChatDetail.tsx:325-400`（Alt+数字选角色、Alt+R 重试、Alt+I 扮演、Alt+A 再要、Alt+P 生图、Alt+G 图、Alt+J 查询）。
  - 回归：重试/编辑/删除/角色管理的服务端都要求 `chat.userId === userId`（`edit.ts:93/116/164`、`remove.ts:17/66`），共享房间成员对消息没有写回权限；这与客户端显示的“可编辑/可重试”可能不一致（非 owner 时 UI 大多隐藏，但 API 是权威）。
- `mode`：
  - `standard`/`adventure` 仅类型/校验字段，未见专门服务端分支；`companion`（“Everything is permanent”）在 UI 中隐藏编辑/重试/删除/预设/内存/角色胶囊（`ChatMenu.tsx:78`、`ChatOptions.tsx:53-55`、`Message.tsx:516`、`CreateChatForm.tsx:254-264`、`ChatSettings.tsx:354-367`），但**服务端 `updateChat/deleteChat/deleteMessages/editMessageProps` 未检查 `chat.mode === 'companion'`**（`srv/api/chat/edit.ts`、`remove.ts`），因此只是前端约束，不是安全/不可逆保证（可被直接调用 API 绕过）。切换是“不可逆”的提示也仅 UI 文案。

### 3.5 插件系统 / 扩展接口与限制
- **没有插件运行时/插件市场/第三方脚本加载器**：全仓未发现 plugin manifest、hook 注册或扩展沙箱（`plugin`/`webhook` 检索仅命中文档/分词表/无关字段）。
- 实际扩展点：
  1. 代码级适配器：`srv/adapter/register.ts:9 registerAdapter` + `srv/adapter/agnaistic.ts:429 handlers`；新增 provider 需改服务端代码并重新构建，不能由用户安装。
  2. 模型/服务配置：`common/providers.ts` 的 KNOWN/SELF/CUSTOM provider + OpenAI 兼容 URL（用户可添加自定义 provider，仅配置数据，无代码执行）；`user.providers` 支持 `key`（加密存储，self provider 回传 `userKey` 给浏览器）。
  3. Prompt 扩展：PromptTemplate + Peggy 模板语法 + `PresetParser`（replace/remove）+ 自定义 `ModelFormat` 标签 + JSON 结构化输出（`ResponseSchema`，`common/prompt.ts:1086-1315`，通过响应解析/guidance 填写 `msg.json.values`）；模板是声明式数据，不能执行 JS。
  4. 外部 API：用户 `apiKey` 与 `/v1/*` OpenAI 兼容端点（scope 在 `oauthScopes` 里声明 `characters/chats/presets/profile`，`schema.ts:36`，但网关实际按用户/订阅限制）；`/api/chat` 的 inference 端点可被外部脚本调用（带 JWT 或 API key）。
  5. 静态扩展：`EXTRA_FOLDER` 将外部静态目录挂到 `/`（`srv/app.ts:90-96`）；`settings.json` 仅 `baseEndTokens`；Python pipeline 可作为独立进程通过 `PIPELINE_PROXY` 提供文本能力。
  6. `saga` 结构化模板（`common/types/saga.ts`）可看作“冒险类型扩展”，但仍是内建 UI/存储，不是插件。
- 限制：无客户端插件/主题包/脚本钩子；无事件总线对外 webhook；无租户级自定义适配器；无版本化扩展 API；扩展几乎都要改源码（AGPL 下的分发/托管义务需一并考虑）。

### 3.6 数据安全 / 账号 / 匿名本地存储风险
- **高危/明确代码问题**：
  - `/api/chat/:id/messages` 与 `/api/chat/:id/send` 无成员校验（3.1）；任何登录用户可越权读/写任意 chat（chatId 为 UUID，但可通过邀请、广播、日志、共享链接等泄露；未确认线上是否有额外网关）。
  - `/api/json` 无认证（`srv/api/index.ts:35-37`、`srv/api/json/index.ts:91-97`），npm 包默认开启并支持 `-t` 公网隧道（`srv/bin.ts:39-44,20`）；`saveFile` 对头像做 base64 落盘，任意访问者可读/改全部匿名数据与文件。
  - 匿名/共享生成路径信任客户端 `settings`/`prompt`：`getRequestPreset`（`srv/adapter/generate.ts:252-319`）未对普通客户端 preset 做 DB 归属校验，guest 不校验；可构造 `thirdPartyUrl` 触发服务端 SSRF（见 3.3）。
  - 图片/语音相关路由 `/chat/:id/image`、`/chat/:id/voice` 位于 `loggedIn` 之前（`chat/index.ts:36-37`）；`srv/image/index.ts:287-322 updateMessageImages` 与 `generateImage` 末尾的 `store.msgs.editMessage(messageId, { imagePrompt })` 只按 `messageId` 更新，不验证 message 属于该 chat 或调用者有权访问（`srv/image/index.ts:45-220`）；知道 messageId 可改他人消息的 `imagePrompt`/`extras`（SAVE_IMAGES 开启时）。`textToSpeech` 与 `generateAppImage` 同样仅用 body 里的 `user`/chatId 选择配置，未做房间成员校验。
  - `companion` 仅前端约束（3.4），可绕过。
  - 成员移除不清理 `chat.memberIds`（3.1），残留广播/WS `message-ready` 成员判断（`ws/handlers.ts:97-98`）。
- **认证/账号**：
  - 密码 bcrypt（`srv/db/util.ts:28-32`）；JWT 默认 120 天（`config.ts:67`）；JWT 在非 HttpOnly cookie（`web/store/api.ts:687-705`），XSS 风险；`changePassword` 只要求已登录、不校验旧密码（`srv/db/admin.ts` `changePassword`；未见邮箱验证/2FA/登录限流/CSRF 中间件；`cors({ origin: true })` 由 `srv/app.ts:33` 反射任意 Origin）。
  - 服务 key 加密：`srv/db/util.ts:8-10` 用 `scrypt(jwtSecret, 'salt', 24)` 派生 AES-192-CBC key，逐条随机 IV；CBC 无完整性校验，且**轮换 JWT_SECRET 会让所有已存 key 解密失败**（`decryptText` 会报“Try re-entering”）；`toSafeUser` 对 key 置空并返回 `*Set` 标记（`srv/db/user.ts:620-724`），`providers` 仅对 `self-*` 回传 `userKey` 给浏览器。
  - 用户 `apiKey` 明文存储、`reveal-key` 可再次读取（`srv/api/user/settings.ts:65-78`）；API key 经 `validateApiAccess` 受 `configuration.apiAccess` 限制（`srv/db/user.ts:516-540`）；无 key 哈希/轮换 UI。
  - 删号 `deleteUserAccount`（`srv/db/user.ts:496-513`）删用户自己的角色/书/场景/预设/会话及消息，但保留 Profile 骨架（`Unknown`），且不删除其在他人会话中的 `chat-member`/消息/`chat.memberIds`（账号注销后残留身份与消息）。
- **匿名本地存储**：localforage/IndexedDB 无加密，清除浏览器数据即丢失；多设备/多浏览器不共享；匿名填过的服务 key 以明文存于浏览器 `config`（如 `user.oaiKey`），并随 `guest-data` 导出整体序列化（`web/store/data/storage.ts:271-320`；JWT 单独在非 HttpOnly cookie）。`localApi.loadItem` 有 fallback 默认数据但无版本迁移保护（除少量 legacy key 迁移）；`migrateToJson` 会把浏览器数据一次性推到服务端（自架模式）。
- **资产**：本地文件写入 `ASSET_FOLDER`（默认 `dist/assets`），S3 上传使用 `ACL: 'public-read'`（`srv/api/upload.ts:86-94,105-115`）；随机文件名但一旦 URL 泄露即可公开访问；游客图片不落盘，只通过 WS 以 base64 回传。

## 4. UX/交互亮点与问题、更新活跃度/生态
- **亮点**：
  - SolidJS 细粒度响应式，聊天页性能与交互丰富：分支图（`ChatGraph`/`GraphModal`）、swipe 切换候选回复、消息可见性（按角色隐藏消息，`Visibility.tsx`）、OOC/事件消息、角色卡/临时角色、impersonate、prompt 预览（`PromptModal.tsx`）、TTS/STT、sprite/背景/split view、自定义主题与字体、键盘快捷键、引导 tours（`web/tours/`）、图片生成（文生图/图生图/caption/summary）等（`web/pages/Chat/ChatDetail.tsx`、`web/pages/Settings`、`web/shared/Mode`）。
  - 极低的部署门槛：npm 一条命令即可本地单用户运行；Docker 自架；浏览器无登录即可匿名体验；OpenAI 兼容 `/v1` 便于接第三方客户端。
  - 数据可移植性：角色 Png/JSON、聊天 JSON、scenario JSON、preset JSON、guest 全量 JSON；V2 `extensions.agnai` 保留 Agnaistic 专有字段，设计思路值得抄。
  - provider 归一化程度高：同一 preset 结构覆盖 sampler/model/token 预算/JSON schema/停止串/图像与语音配置。
- **问题**：
  - 代码组织偏“大文件/状态机”：`web/pages/Chat/components/Message.tsx` 约 46KB、`web/store/data/bot-generate.ts` 约 35KB、`ChatDetail.tsx` 约 19KB；核心逻辑前后端各一份（`common` 共享但状态/持久化分散），排障成本高。
  - 无 i18n（全英文硬编码）；UI 信息密度高，多用户/多 bot 的 turn 选择对非 owner 不直观；移动端虽有适配但未做桌面端/离线（无 Electron/Service Worker 证据）。
  - 可访问性、键盘/焦点、错误提示未系统测试（未确认）。
  - 依赖外网：`common/tokenize.ts:113` 通过 `https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1` 动态加载分词器；embeddings/caption 需要下载 HF 模型（`web/store/embeddings/index.ts`）；当前 `initSimiliary` 硬编码 `model:'server'`（`:96`），本地嵌入路径实际被旁路（未确认是否临时开关）。对“本地优先/离线可用”的产品这是负面示范。
  - 分页被禁用：`srv/db/messages.ts` 中 `PAGE_SIZE` 被注释（`getMessages` 返回整个 chat 消息），长会话内存/首屏压力大；多用户场景也放大越权读取影响。
  - 测试薄弱：8 个 spec 集中在模板/解析/提示词纯函数（2 个空文件），缺少 API 权限/多用户/安全/集成测试；`tests/` 需先 `build:server` 生成 `.js`（`srv.tsconfig.json` 包含 `tests`）。
- **更新活跃度/生态（受 shallow clone 限制）**：
  - 当前 HEAD 2026-11-25，提交 `fix inject order for prod builds (#1341)`；`git rev-list --count HEAD = 1`，无法从历史评估提交频率。
  - 版本 1.0.27；依赖使用较新的 Vite 8、TypeScript 7.0.2、Solid 1.8.17、Node 26 Docker 基础镜像，OpenAI reasoning 模型/Gemini 2.5/Qwen/DeepSeek 等条目在代码中出现，说明仍在跟进模型生态（未联网核实外部发布）。
  - 仓库有完整 GitHub Actions（部署/API/pipeline/publish）、issue 模板、SECURITY、Discord/官网；生态集成包括 Chub/CharacterHub、OpenRouter、AI Horde、Stripe/Patreon 订阅；**没有公开插件生态**；npm 包/Fork 自架是最主要的使用形态。README 提到 BrowserStack 测试，但代码侧未见相关配置。

## 5. 与 Mingle AI 对比 + 可借鉴清单
> Mingle AI 侧仅按任务描述（Windows Electron + React + Vite、本地优先、AI 角色扮演/生图工作台）；未读取/修改 `E:\codex\chat-app`，下表中 Mingle 列为架构判断，具体功能以 Mingle 现有实现为准（未确认）。

| 维度 | Agnaistic | Mingle AI（按定位推断） |
|---|---|---|
| 运行形态 | Web SPA + Node/Express 服务（单机 npm 或 Docker） | Electron 桌面，本地数据为主 |
| 前端框架 | SolidJS + Vite + Tailwind | React + Vite |
| 数据层 | MongoDB（可选）+ Redis（可选）+ JSON 文件匿名模式 | 本地存储/文件（细节未确认） |
| Prompt 组装 | 浏览器组装，服务端转发 (服务端重建逻辑未被调用) | 适合同样本地组装，但需自洽的版本/迁移 |
| 多用户 | 房主/成员 + 邀请 + WS 广播（权限粗、缺陷多、无 turn 队列） | 若只需本地单用户，多用户可放中期；共享需自建服务 |
| 模型接入 | 20+ adapter，provider 注册表，OpenAI 兼容网关，AI Horde/Novel/Claude/Kobold/本地服务 | 可借鉴其 provider 抽象与 payload 归一化 |
| 角色/记忆 | Tavern V1/V2（无 V3 专门支持）、Memory Book 关键词触发、Scenario 事件 | 应补齐 V3、世界书语义与导入保真 |
| 图片/语音 | 服务端图像 provider + 前端 Horde/本地 Swarm；TTS/STT 可选 | Mingle 的本地生图是差异化点，注意 provider 抽象 |
| 许可 | AGPL-3.0 | 若闭源分发，避免直接复制 AGPL 代码 |
| 代码健康 | 功能全但大文件、测试少、权限校验不一致 | 借结构不借实现 |

**立刻可做（低风险、纯本地）**：

1. 角色卡导入/导出补齐：以 `web/pages/Character/port.ts` 的 V1/V2/CAI/Ooba 映射表为参照，显式加入 `spec === 'chara_card_v3'` 分支；`character_book` 转 `MemoryBook` 时保留 `constant/selective/secondary_keys/position/probability` 等字段并决定是否解释；导出时保留未知扩展字段（Agnai 用 `extensions.agnai` 命名空间，Mingle 应用自己的命名空间），PNG/JSON/截图卡都做 round-trip 测试。Agnai 的 V3 缺口正好是 Mingle 的差异化机会。
2. 抽一个 Memory 触发模块（可直接移植 `common/memory.ts` 的纯函数思路）：只解析 `enabled`、关键词正则（`*`/`?` 通配与词边界）、`memoryDepth`、`memoryContextLimit`、`priority`→预算筛选、`weight`→注入顺序；同时明确标注不支持的 V2 字段，避免“导入了但行为不同”。把书挂载做成“角色卡自带 book + 会话多书 + 全局书”三层，并在 UI 展示每条触发命中（Agnai 没有命中可视化，这是改善点）。
3. 消息模型直接采用 Agnai 的 `parent` + `treeLeafId` + `retries[]`：`common/chat.ts` 的 `toQuickGraph`/`getDeletionChanges`/`resolveChatPath` 无 DOM/Node 依赖，适合搬进本地 SQLite/IndexedDB；删除按“尾删/中删重挂 parent”处理，swipe 只改 `retries`，fork 只改 leaf，避免复制整段历史。注意在导入导出时保留树与 8 位 ID 的映射。
4. Prompt 预设优先级与裁剪策略：按 `chat.genPreset > chat.genSettings > user.defaultPreset > per-service default` 的优先级（`getGenerationSettings`）；token 预算用 `fillPromptWithLines` 的“从最新向前、插槽/深度插入、`memoryDepth`/上下文上限”思路；`systemPrompt/ujb` 覆盖顺序（`getSupplementaryParts`）和 `<START>`/`{{char}}`/`{{user}}` 占位符替换可直接借鉴。不要整包搬 Peggy 模板引擎除非确实需要条件/循环。
5. Provider 层：借鉴 `common/requests/payloads.ts` 的“统一 base payload + third-party 变体 + 停止串生成（`getStoppingStrings`/`getEndTokens`）+ reasoning 字段处理”，以及 `getOaiCompatibleUrl` 的 `/v1` 自动补全；对 Mingle 的本地模型/云模型定义统一 `ProviderDefinition`（url/format/key/local），在本地优先架构下把 key 放 OS keychain/加密文件，不要学 Agnai 的明文 apiKey。
6. 备份/导出补一个版本化格式：角色 JSON/PNG、会话 JSON（含树）、预设 JSON、scenario JSON、全量 `guest-data`；Agnai 的 `chat-export` 只导出部分字段且截断 ID，Mingle 应导出完整 ID + schema 版本号 + 校验和。

**中期（需要服务端/共享房间时再做）**：

1. 若做“多真人同房/共享会话”，不要照搬 Agnai 的权限模型。采用服务端权威状态 + 明确角色（owner/editor/participant/observer）、幂等的消息写入（Agnai 的 `createChatMessage` 用确定性 `_id` + upsert 去重，`srv/db/messages.ts:58-100` 可借鉴）、基于版本的 optimistic concurrency（不要用当前非原子 `chat-lock`）、原子成员增删（不要出现 `memberIds` 残留）、邀请限流与可撤销、在线 presence、服务端 turn 队列/顺序，而不是前端本地 `replyAs`。
2. 共享会话里 prompt 与记忆书必须在服务端/房间级权威生成，或至少由有权限的成员在客户端生成后签名/校验；不能像 Agnai 那样把 `memoryId` 只存房主书、成员客户端拿不到，也不能信任客户端 `settings` 决定服务端请求 URL。共享预设/密钥需定义“房间级密钥托管”与“成员自带 key”两种模式，并在 UI 明示谁付费/谁出 key。
3. 自架服务建议只做**可选 relay**：默认本地模式不依赖服务；relay 用 SQLite/Postgres 持久化 + 短期 token，避免 Mongo+Redis 双组件；如提供浏览器访问，必须给 `/json` 类似接口加鉴权、CSRF/Origin 校验、限流和路径限制。Agnai 的 `srv/api/upload.ts` 随机文件名 + `safeRelativeResolve` 思路可参考，但不要 `public-read` ACL 默认公开。
4. 图片/语音 provider 抽象：Agnai 的 `ImageProviderSettings`（novel/horde/sd/agnai/swarm/openai）和 `ImagePresetSettings`（prefix/suffix/negative/steps/cfg/sampler/seed/LoRA）可以做成 schema 参考；Mingle 本地优先应优先 ComfyUI/SwarmUI 等本地后端，云服务作为 fallback。客户端直连本地 provider 的 `localSSE` 思路可借，但需处理 CORS、取消、超时和流解析。
5. 扩展机制：Agnai 没有插件系统，只有声明式模板 + 代码级 adapter。若 Mingle 想长期做生态，应尽早定义小型、可版本化的扩展契约（导入器、provider、prompt 函数/模板、图像后端），至少保证“模板/预设/角色卡/世界书”这些数据层扩展不需要重启应用，而代码级 provider 用受控清单加载。

**不建议照搬**：

- **不要复制 Agnai 代码**：AGPL-3.0 + SolidJS/React 不匹配；只借架构/数据结构并自行实现。
- **不要把 prompt 组装放在客户端却让服务端信任客户端**（及让服务端使用客户端提供的 `thirdPartyUrl`/preset）；这在公网是 SSRF/越权入口。也不要把 `/api/chat/:id/messages`、`/send` 做成无成员校验。
- **不要使用无鉴权的 JSON 单例存储 + 公网隧道**作为多用户/公网方案；Agnai 的匿名模式适合本机单人，不适合共享服务器。
- **不要照搬仅前端强制的 `companion` 不可逆模式与“非 owner 无 turn 选择”的交互**；这些是权限/UX 债。共享房间的“谁发言、谁生成、谁出 key、谁可改历史”要在领域模型层定义清楚。
- **不要照搬 120 天非 HttpOnly cookie JWT、明文 apiKey、AES-CBC 只用 JWT_SECRET 派生且无完整性校验的密钥存储**；Mingle 应使用 OS keychain/安全存储，至少加认证加密（AES-GCM）与密钥轮换。
- **不要照搬超大型组件/状态机（`Message.tsx`、`bot-generate.ts`）与几乎空白的测试策略**；Agnai 的 prompt 纯模块反而适合以单元测试先行的方式借鉴。
- **不要依赖 CDN 动态加载分词器**（`common/tokenize.ts`）；本地优先产品应把 tokenizer/嵌入模型随应用打包或按需缓存，并处理离线降级。

## 6. 关键文件/路径索引
| 路径 | 作用 |
|---|---|
| `package.json` / `pnpm-workspace.yaml` / `vite.config.mts` | 依赖、脚本、bin、Vite/Solid 配置与 alias |
| `srv/bin.ts` / `srv/start.ts` / `srv/config.ts` | CLI、启动/集群/DB/Redis 初始化、环境配置 |
| `srv/app.ts` / `srv/middleware.ts` / `srv/api/wrap.ts` | Express 组装、CORS/静态/错误、JWT 解析、请求包装 |
| `srv/api/index.ts` / `srv/api/chat/index.ts` | API 挂载与 OpenAI 兼容端点；chat 子路由（注意鉴权顺序） |
| `srv/api/chat/inference.ts` / `srv/api/chat/lock.ts` | 推理 SSE/WS 桥、preset 选择、锁 |
| `srv/api/chat/message.ts` / `edit.ts` / `remove.ts` | 发消息/成员广播、编辑/swipe/重试、删除与树重挂 |
| `srv/api/chat/invite.ts` / `srv/db/invite.ts` | 邀请与成员管理（含已知缺陷） |
| `srv/api/chat/characters.ts` / `srv/api/chat/get.ts` | 房间角色/临时角色；会话详情与列表 |
| `srv/api/json/index.ts` | 自架 JSON 单文件存储（无鉴权） |
| `srv/api/user/*.ts` / `srv/api/auth.ts` | 登录注册、用户配置、preset/template、API key 与权限中间件 |
| `srv/adapter/generate.ts` / `agnaistic.ts` / `register.ts` | 推理入口、服务端重建(未用)、订阅与 handler 表、适配器注册 |
| `srv/adapter/{openai,claude,kobold,horde,novel,openrouter}.ts` | 各 provider 的流式/非流式实现 |
| `srv/image/index.ts` / `srv/api/image-api.ts` / `common/image.ts` | 图像生成、provider 类型与预设、prompt 修饰 |
| `common/types/schema.ts` / `library.ts` / `memory.ts` / `presets.ts` | 全部核心数据模型与生成配置 |
| `common/prompt.ts` / `template-parser.ts` / `template-messages.ts` | 占位符、token 裁剪、模板解析、messages 转换 |
| `common/memory.ts` / `common/characters.ts` | Memory 触发/转换、角色格式导出、V2 转换 |
| `common/adapters.ts` / `providers.ts` / `requests/*` | 适配器/格式枚举、provider 注册表、统一 payload/URL/停止串 |
| `common/chat.ts` / `common/scenario.ts` / `web/store/event.ts` | 消息树工具、Scenario 事件模型与客户端触发引擎 |
| `web/store/data/bot-generate.ts` / `web/store/data/inference.ts` / `web/store/api.ts` | 前端生成状态机、SSE/本地直连、认证/API 封装 |
| `web/store/data/storage.ts` / `web/store/embeddings/*` | 匿名 localforage 数据层、嵌入/分词 worker |
| `web/pages/Character/port.ts` / `card-utils.ts` / `DownloadModal.tsx` | 角色卡导入/PNG 提取、导出 |
| `web/pages/Chat/{ChatDetail.tsx,ChatFooter.tsx,MemberModal.tsx}` | 聊天主界面、角色回合 UI、参与者/邀请 |
| `web/pages/Chat/components/{Message.tsx,GraphModal.tsx,MemoryModal.tsx}` | 消息操作/swipe/图、分支图、记忆书挂载 |
| `model/app.py` / `srv/api/pipeline.ts` | 可选 Python pipeline 与代理 |
| `tests/*.spec.ts` | 模板/解析/prompt 等少量单测 |
