# AGENTS.md — Mingle AI 协作说明

本文件给所有参与本项目的 AI 编码助手（Codex、Claude Code、Cursor、Copilot 及其他 Agent）阅读。开始工作前请先读本文件，再读 `README.md`、`SECURITY.md`、`改动记录/00-索引.md` 和并行任务板 `TASKS.md`。

## 1. 项目概览

- 项目：Mingle AI（`mingle-ai-desktop`），Windows x64 桌面 AI 聊天与图片创作工具。
- 技术栈：Electron 44 + React 18 + Vite 8 + lucide-react；主进程 `main.cjs`，预加载 `preload.cjs`，前端 `src/`。
- 仓库：`https://github.com/azhenpass-cyber/Mingle-AI`，默认分支 `main`。
- 本地目录：`E:\codex\chat-app`（不要假设所有机器路径相同，按仓库根目录操作）。
- 界面语言：简体中文；默认主题「极简 · 纸白」，另有 4 套主题。
- 数据本地优先：API 密钥由 Electron safeStorage 加密；用户数据在用户数据目录，不在仓库内。

## 2. 常用命令

在仓库根目录执行：

```powershell
npm install                 # 首次安装
npm test                    # 40 个脚本全部通过：chat-images / models / image-prompt / import-compat / app-core / session-model / chat-meta / image-presets / texttools / provider-url / workflows-extra / workflow-open / security / role-guard / content-pack / worldinfo-extra / prompt-slots / prompt-budget / structured-memory / image-rule / data-root / user-identity / story-state / appearance-archive / worldbook-image / dev-tools / group-core / group-director / group-prompt / group-media / group-private / group-runner / group-modes / group-qq / group-settings / group-ui / first-run / theme-contrast / token-estimate / status-variables
npm run test:data-root      # 16 项数据目录/迁移/ComfyUI 探测纯逻辑测试（无 Electron）
npm run test:worldbook-image # 18 项世界书优先生图测试（无 Electron）
npm run test:dev-tools      # 14 项调试工具纯逻辑（参数/state 摘要/提示词验收/测试数据准备）
npm run test:workflows      # 1 项 ComfyUI 工作流测试
npm run build               # Vite 生产构建到 dist/
npm start                   # 启动 Electron（默认不要运行，见“隔离测试”）
npm run dev:app             # Vite + Electron 开发模式（React/CSS 热更新；建议 --data 独立目录，默认系统临时目录）
node scripts/dev-cdp.mjs help # D01 统一 CDP 调试工具（launch/send/wait/prompts/screenshot/close）
node scripts/prepare-test-data.mjs --out <目录> # D04 一键准备隔离测试数据
npm run dist:zip            # vite build + electron-builder --win zip --publish never
npm run release:checksum    # 生成 release-package/SHA256SUMS.txt
```

说明：

- 需要 Node.js 22.12+；当前开发机为 Node 24。
- `npm test` 不包含 `test:workflows`，提交前请两条都跑。
- 改了源码后必须至少跑：`npm test`、`npm run test:workflows`、`npm run build`。
- 改了界面/打包配置且用户需要安装包时，再执行 electron-builder；重建前先确认没有 `Mingle AI.exe` 在运行，否则 `release-package/win-unpacked` 会 `EBUSY`。若用户忘记关闭，可直接结束 `Mingle AI.exe` 进程后再覆盖打包（用户 2026-12-24 已授权，不必再询问）；覆盖 `win-unpacked` 时保留其中的 `data/` 便携数据。

## 3. 仓库边界与安全规则

### 不要提交

- `node_modules/`、`dist/`、`release/`、`release-package/`
- `*.exe`、`*.msi`、`*.zip`、`*.asar`、`*.dll`、`*.pak`
- `state.json`、`images/`、`plugins/`、`plugin-data/`、`*.log`、`*.bak`
- `.env`、`*.pem`、`*.key`、`*.p12`、`*.pfx`、`.npmrc`、`credentials*.json`
- `workflows/*.local.json`、`workflows/*.private.json`（个人完整提示词/敏感变体）
- `改动记录/参考项目分析/_logs/`（本机克隆日志）

### 成人内容与 GitHub 政策

- GitHub 的 Sexually Obscene Content 政策禁止色情内容及包括文字在内的露骨性行为描写；私人仓库同样受服务条款约束。
- 仓库里的 `workflows/moss-real-api.json` 是脱敏版本：节点 8 正向提示词是中性占位文本；生成时会被当前请求的提示词覆盖（`main.cjs` 的 `applyWorkflowMapping`），不影响功能。
- 不要提交完整成人提示词、成人图片/截图或露骨聊天记录。需要完整提示词时保存为 `workflows/*.local.json`（已被忽略）。
- 不要把来源不明的 EXE/ZIP 合并进仓库或发布为 Release。

### 不要泄露

- 不要把 API 密钥、用户聊天记录、`state.json`、图片文件、插件数据写进代码、测试、日志或提交。
- 测试只用本地 mock 或用户明确提供的测试配置；不要调用真实付费接口。

### 默认不要做的事

- 除非用户明确要求，**不要 `git push`、不要 `git push --force`、不要改写已推送历史**。
- 不要随意删除用户数据、未跟踪文件、本地 `*.local.json` 或 `改动记录/`。
- 不要为了“顺手”升级依赖或大改架构；先完成用户指定的任务。

## 4. 隔离测试

用户可能正在使用电脑。启动 Electron 前先确认：

1. 用户是否允许打开 GUI；
2. 使用独立数据目录，避免污染正式数据：

```powershell
$env:MINGLE_USER_DATA_DIR = "E:\codex\不重要\_agent-test-<task>\userdata"
npm start
```

   `MINGLE_USER_DATA_DIR` 优先级最高，会覆盖便携目录与 AppData；设置页「设置 → 设置 → 数据目录」会显示实际目录与模式。便携版默认使用 exe 所在目录的 `data/`（不可写或位于系统/安装目录时回退 AppData）；首次启动可能弹出旧数据迁移确认。T31 新增的无界面测试为 `npm run test:data-root`，不会启动 Electron。

3. 测试结束停止 Electron，并清理临时目录。
4. 能用无界面验证（单元测试、构建、静态检查、mock HTTP）就不要开 GUI。
5. 不要把测试截图、日志、临时目录提交进仓库。

## 5. 代码与界面约定

- 不引入新依赖，除非用户同意；图标优先用已有 `lucide-react` 图标。
- 不要重写 `src/App.jsx` 等大文件；做小而清晰的局部修改，保留既有功能与中文文案。
- 保持现有主题变量（`--t-*`、`--st-muted`、`--t-muted-strong`）；可读性底线：元信息 ≥ 11px、按钮/标签 ≥ 12px、聊天正文 14px。
- 弹窗优先复用 `src/modalA11y.js` 的 `useModalA11y`（Esc、焦点陷阱、关闭后恢复焦点）；App 全局 Esc 已覆盖部分内联弹窗，避免重复绑定。
- 设置页有未保存修改保护（`dirtyBus` / `useDirtyFlag` / `onDirtyChange`），新增表单要接入，不要绕过。
- 图片任务/会话/角色的状态修改保持不可变更新；不要直接 mutate `state`。
- 用户可见文案使用简体中文；代码注释可中文。
- 长会话/大数据场景注意性能，不要无条件全量重渲染或复制巨大对象。

## 6. 并行 Agent 规则

- 同一个文件同一时间只允许一个 Agent 写入；`src/App.jsx` 是高频冲突文件，尽量只交给一个 Agent。
- 推荐拆分：主聊天/会话、设置与接口、弹窗无障碍与全局 CSS、测试/构建/文档。
- 每个 Agent 开始前先看 `git status`，不要覆盖其他 Agent 的未提交改动。
- 完成后必须报告：修改文件、关键行为、验证命令与结果、未完成项、风险。
- 集成者负责最终 `git diff` 审查、测试、构建和提交。

## 7. 文档与提交约定

- 重要改动在 `改动记录/` 新增记录，并更新 `改动记录/00-索引.md`；不要改写历史记录。
- 每次改动完成后必须同时做本地 git commit（英文短句，如 `feat: ...` / `fix: ...` / `docs: ...`），确保本地改动、改动记录与仓库提交同步；提交只包含相关文件，不自动 push（推送仍由用户明确要求后再执行）。
- 提交前检查 `git status`，只 `git add` 相关文件，不要盲目 `git add -A`。
- 提交信息使用英文、短句，例如：
  - `feat: ...`
  - `fix: ...`
  - `docs: ...`
  - `chore: ...`
- 推送前确认没有包含 `release-package/`、`dist/`、密钥、用户数据或本地敏感文件。
- 推送由用户明确要求后再执行。

## 8. 当前状态与常见后续任务

截至 2026-12-24：

- 仓库已初始化并推送；`main` 包含 UX 优化、双栏布局、生图高级参数收纳、导入兼容测试与工作流脱敏。
- 测试：`npm test` 40 个脚本全部通过 + `npm run test:workflows` 1 项通过。
- 第二批参考项目任务：T21 防出戏、T22 提示词槽位、T23 上下文预算、T24 世界书高级语义、T25 结构化长期记忆、T26 内容包核心已完成并验收；T27/T28 低优先登记。
- T30 开放工作流导入 + 提示词节点手动映射已完成并验收：任意 API 格式工作流照收、未知节点原样透传、提示词节点可手动映射与搜索、主进程去掉强制 `CLIPTextEncode` 依赖；实现见 `改动记录/2026-12-23 T30-开放工作流导入.md`，测试见 `scripts/test-workflow-open.mjs`。
- T31 便携数据目录 + 首次启动 ComfyUI 检测已完成并验收：数据根解析/回退、旧数据迁移计划与确认、首次启动卡片、本机 ComfyUI 短超时探测；实现见 `改动记录/2026-12-23 T31-便携数据目录与首次启动.md`，测试见 `scripts/test-data-root.mjs`（15 项）。T30 的 `workflowPrompt.cjs`、`src/workflows.js`、`src/workflows.jsx` 未被 T31 修改。
- 首次打开免责声明弹窗已完成（待用户确认是否更新推送）：首次打开/旧数据未确认时弹出，必须勾选“我已阅读并知悉以上内容”后“同意并继续”；确认后写入 `settings.disclaimerAccepted=true`，之后不弹；文案说明不提供 AI 服务、仅供学习交流、源码地址、花钱购买即为被骗。实现见 `改动记录/2026-12-23 首次打开免责声明.md`。
- T32 标签化出图与用户身份已完成（待主 Agent 验收合并）：移除 Moss 自然语言出图模式，统一英文逗号标签（`imagePromptMode` 恒为 `tags`，旧 `appearanceMoss` 仅作 tags 为空时的兼容 fallback）；新增 `settings.userDescription`（聊天最高优先级固定注入，位于角色锁之后、角色卡之前）与 `settings.userAppearanceTags`（生图 synthetic user，放在角色列表最前，`characters` 含用户并按顺序拼 tags 前缀）。实现见 `改动记录/2026-12-23 T32-标签化出图与用户身份.md`，测试见 `scripts/test-user-identity.mjs`（9 项）；T29 的 `minWords`/`maxWords` 字段名保留，语义改为标签数，默认输出哈希已按 tags 重新生成 16 组基线。
- T33 剧情阶段自动判断 + 生图提示词用词约束已实现（待主 Agent 验收与真实模型测试）：新增 `src/storyState.js`（日常/暧昧/亲密接触/进行中/事后/冲突战斗 6 阶段关键词检测、否定处理、AI 自报 `stage` 与本地检测冲突合并、规则文本与具体约束）；`buildImageInstruction` / `buildImageFillInstruction` 默认加入阶段规则（`storyStagesEnabled:false` 可关闭，关闭后与 T32 输出哈希一致）；img 块支持可选 `stage`；App 将最终 `storyStage` 写入图片块、任务、图片元数据，图片详情新增「剧情阶段」。实现见 `改动记录/2026-12-23 T33-剧情阶段与用词约束.md`，测试见 `scripts/test-story-state.mjs`（26 项）；`test-image-rule` 已按 T33 新默认输出重新生成 16 组哈希并保留 T32 旧哈希兼容断言（15 项）。阶段规则仅为提示词约束，是否被真实模型遵守需主 Agent 用真实接口抽样验证。
- T34 角色外观档案已实现（待主 Agent 验收与真实模型测试）：新增 `src/appearanceArchive.js` + `src/appearance.css`；从世界书/用户外观标签生成 persona 级档案种子（旧标签只用于首次种子解析，不再拼进 prompt）；每轮 AI 在回复末尾输出 `<appearance>` 字段块（只写在场角色、稳定特征可沿用、衣服按剧情不强制、无衣物必须写「衣服：无」）；档案按 `appearanceArchives[personaId]` 跨会话持久化；App 去掉旧固定外观前缀，配图/补图/重试/改词重画/工作室重画按档案约束并做保守无衣物后置清理（仅本图角色全部 nude 时删衣物标签）；输入框上方新增可折叠「角色外观」小条，每轮完成自动折叠；图片详情可显示「角色外观」。实现见 `改动记录/2026-12-23 T34-角色外观档案.md`，测试见 `scripts/test-appearance-archive.mjs`（36 项）；`test-user-identity` 9→10、`test-story-state` 26→27；无档案时 T33/T29 输出哈希不变。真实模型是否按字段输出、无衣物清理是否误伤需主 Agent 用真实接口抽样验证。
- T35 世界书优先生图模式已实现（待主 Agent 验收与真实模型测试）：新增 `settings.imageRuleSource`（默认 `'worldbook'`，非法回退 `'worldbook'`，`'software'` 回退旧 T29/T33 行为，暂无 UI 开关）；worldbook 模式使用 `buildWorldbookImageInstruction` / `buildWorldbookImageFillInstruction`，只给新 `img` JSON（title/characters/prompt，不要求 stage）、数量（沿用 `chatImageCount`：固定 N 硬性、auto/story 最多 6、soft 最多 N，用户明确要求优先）、位置、characters 与 T34 外观档案约束；不再注入 T29 全局规则、T33 阶段规则、用户入画强制、旧外观前缀，`customInstruction`/`forbidFixedAppearance` 不再生效。保留 T34 档案/小条/nude 清理、写实锁定 `applyRealismLock`、新格式解析、旧 `<image>` 兼容解析、T33 可选 `stage` 与本地阶段元数据。App 显式传 `imageRuleSource`；`buildImageInstruction`/`buildImageFillInstruction` 默认参数仍为 `software`（旧哈希/测试不变）。实现见 `改动记录/2026-12-24 T35-世界书优先生图.md`，测试见 `scripts/test-worldbook-image.mjs`（18 项）；`npm test` 318 项 / 25 脚本。风险：真实模型是否遵守世界书 v2 新格式、适配后的世界书若删掉角色外观标签会让 T34 档案种子为空、archive 与 faceless male/无外貌角色可能冲突、T29 设置 UI 在 worldbook 默认下不生效。
- 流式配图提前启动与截断消息保留已完成：完整 img 块流式出现即入队生图，截断/空回复/流错误保留已输出正文、思考过程与已开始图片；详见 `改动记录/2026-12-23 流式配图提前启动与截断消息保留.md`。
- 群聊 MVP（G01–G07）已完成并提交（`069ac49`）：独立 `state.groupChats`、每成员不同接口/模型、导演调度/互聊上限/PASS/停止、成员独立角色卡/世界书/上下文、多 API 顺序执行与备用重试、侧栏群聊与群页面、G06 回复模式设置、G07 引用/@/公告/置顶/禁言/拍一拍/移除/删除撤回/未读/系统消息；G08 成本/用量纯逻辑、面板和测试已准备但未接入；G09–G17 未开始。实现记录见 `改动记录/2026-12-24 群聊MVP-G01-G07集成.md`；验收见 `改动记录/2026-12-24 群聊MVP-验收.md`。
- 群聊单张角色卡 + UI 简洁化（2026-12-24）：群级 `personaId`/`settings.singleRoleCard`；新建群只选一张角色卡，软件从已启用世界书自动识别角色（过滤用户/共享 GM 卡），成员可分别绑定不同接口/模型；共享 GM 卡只作世界观背景、成员只扮演自己（提示词去 GM/旁白/替他人写动作）；群聊页顶部精简、成员栏默认收起、成员/消息操作收进“…”菜单、设置分基础/互动/高级；G05–G07 功能保留。记录：`改动记录/2026-12-24 群聊单张角色卡-核心与提示词.md`、`...界面与简洁化.md`、`...验收与整合.md`。真实测试：`星澄学园` 单卡自动识别 4 角色，选秦书瑶（量 3.6）+苏惜妍（次 3.8 flash）建群；@、AI 互聊、落盘正常；3.8 flash 回复干净，3.6 仍出现 GM 式 `【…】/【推进】` 段落（角色越界风险仍在，见验收记录）。`npm test` 595 项 / 34 脚本。
- 调试工具 D01–D05 已验收并修复（`debug-review`）：`scripts/dev-cdp.mjs`（launch/attach/state/send/wait/prompts/set-model/stop/screenshot/close，Node 内置 fetch+WebSocket，无新依赖）、`scripts/dev-app.mjs`（`MINGLE_DEV_URL` 开发模式 + `npm run dev:app`，React/CSS HMR）、`scripts/prepare-test-data.mjs`（隔离测试数据一键准备）、`settings.imageDryRun` 提示词测试模式（仅 `MINGLE_DEV_TOOLS=1` 生效，不建生图任务）、`scripts/dev-scenarios.mjs` 批量场景报告（可选）。实现/验收见 `scripts/dev-cdp.md`、`改动记录/2026-12-24 调试工具.md`，测试见 `scripts/test-dev-tools.mjs`（14 项）+ `test-security` 17 项；`npm test` 595 项 / 34 脚本。风险：选择器依赖界面类名；最小化截图可能黑图；`eval` 可执行页面 JS；不要对正式数据/发布版使用。
- 群聊小手机（2026-12-24）：角色资料右侧抽屉（资料/相册/动态/私聊/密语）、成员头像手动批量生成（用成员绑定的聊天模型生成提示词，落盘 `avatars/group-*`）、角色发图默认允许主动（` ```img ` 解析→群图片任务→消息图片卡片/点击大图复用 ImageDetailModal）、用户↔AI 私聊 + AI↔AI 密语/公开泄露（`state.groupPrivateChats` 独立存储、不进入群公开记录/导演/摘要、可公开到群）、私聊用量计入群用量；新增 `groupMedia.js` / `groupPrivate.js` / `GroupMemberDrawer.jsx`，测试 `test-group-media` 17 / `test-group-private` 19；真实模型与界面未抽样。记录：`改动记录/2026-12-24 群聊小手机-资料头像发图私聊.md`。
- GM 根因修复与群聊口语化（2026-12-24）：定位群聊 GM 输出主因为共享 GM 角色卡原文 + 世界书 GM 机制条目/指令（预设非主因）；`groupPrompt.js`/`groupPrivate.js` 不再注入共享卡 systemPrompt/postHistory，世界书剔除 GM 机制条目/行与非本群 NPC 核心卡，角色卡/预设/世界书/后置指令与历史 GM 消息统一清洗；新增“像真人群聊/私聊”风格段（1–3 句短口语、不逐条回应/不总结/不客服腔、@ 最多 1 个、可 PASS、给长度示例）；头像仅新增“重新生成全部头像”（成员抽屉保留“重新生成头像”），不改头像画风。记录：`改动记录/2026-12-24 GM根因修复与群聊口语化.md`。
- 群聊专用预设、主动发图与真实手机（2026-12-24）：新增 `src/groupPreset.js`（群聊专用 463 字轻量预设 + 私聊变体，不写入 `state.presets`、只在手机设置 App 展示，成员显式 presetId 优先，绝不回退全局 `defaultPresetId`；实测单成员提示词约 75,210→15,647 字符 / 约 18,900→3,912 token 估算）；群聊/私聊 `groupPrompt/groupRunner/groupPrivate` 接入群聊预设；`groupMedia.js` 新增 `isExplicitImageRequest` / `resolveGroupImagePolicy`（off/asked/auto、明确要图+发送者/@过滤、冷却、0.35/0.65 概率）/ `buildFallbackGroupImageRequest`（仅当前成员外观、风格识别）；`groupRunner` 严格执行策略（off/拒绝态清空 img、maxPerTurn 截断、模型漏图兜底、must PASS 兜底）；`GroupMemberDrawer.jsx`/`groupMemberDrawer.css` 重构为真实手机（锁屏上滑解锁、主屏 App 网格与 Dock：私聊/相册/动态/密语/资料/便签/日历/设置，设置只读展示群聊专用预设，保留全部既有功能）。记录：`改动记录/2026-12-24 群聊专用预设-主动发图-真实手机.md`。
- 正则 HTML 渲染与预设默认菜单（2026-12-24）：预设列表行「…」菜单新增「设为默认/当前默认」（复用 `onSetActivePreset`）；正则替换出的 ```html 代码块在最小沙箱 iframe（`sandbox="allow-scripts"`，无 same-origin/弹窗/表单/顶层导航）中渲染并自动高度，`settings.renderHtmlBlocks` 默认开启，可在「设置 → 正则」关闭（单聊/群聊/手机私聊一致，流式期间仍按代码块显示）；记录：`改动记录/2026-12-24 正则HTML渲染与预设默认菜单.md`。
- 用户视角七项任务 T37–T43 已完成并集成（2026-12-24）：T37 首启三步「连接聊天模型 → 选择角色 → 第一句话」向导 + 本地示例角色 + 聊天接口真实短请求测试与中文错误映射 + 跳过 + 数据目录/ComfyUI 后置；T38 建群默认从已有角色卡多选成员、世界书自动识别可选并按来源分组、共享卡变可选设定卡、模型列表/批量应用/备用接口/保存摘要；T39 新增统一 `src/tokenEstimate.js`（标注估算不是账单）、预设/世界书体积与 token 提示、聊天发送前预检与超预算阻止/确认、`GroupCostPanel` 挂到群设置「成本」页、群执行器接 `costTracking` + `evaluateBudget` 硬停、私聊按完整提示词估算、主进程被动透传 provider usage；T40 生图设置新增「世界书优先 / 软件规则」切换、无效区灰显、预览按真实分支、旧世界书轻量冲突提示；T41 小手机解锁直达资料/私聊/密语并记住解锁、锁屏仅私聊/密语未读可跳转、密语未读/线程定位分离、修复 `.gmd-body` 滚动、成员便签迁入 `state.groupMemberNotes`（含旧 localStorage 迁移与失败提示）、触摸热区 ≥44px 与安全区；T42 去掉例行“本轮 AI 对话结束”系统消息并修正侧栏预览、顶部显示回复/互聊/发图模式、新增「让 TA 发张图」定向请求、未 @ 明确要图仅第一位 `must`、冷却按群主轮次且每轮最多 1 张主动图、发图频率档位、兜底图标注来源、群聊 120 条窗口/显示更早/回到底部、portal 防裁剪菜单、修复 T38 单成员角色卡与无设定卡回退；T43 清理 ink 硬编码、提升五主题 muted/danger/seal 对比度、字号基线（手机气泡 14px）、修正免责声明 `.disclaimer-dialog` 与纸本样式。新增/更新测试：`test-first-run` 9、`test-theme-contrast` 22、`test-token-estimate` 17、`test-app-core` 19、`test-group-core` 52、`test-group-prompt` 69、`test-group-runner` 51、`test-group-media` 27、`test-group-private` 23、`test-group-ui` 36 等；`npm test` 39 脚本、`test:workflows`、`build` 通过。记录：`改动记录/2026-12-24 T37…` 至 `T43…` 与 `改动记录/2026-12-24 用户视角七项任务集成与打包.md`。未启动 Electron GUI 真实视觉/模型抽样；未做真实接口付费测试。
- MVU 状态栏兼容（2026-12-26）：新增 `src/statusVariables.js` 解析世界书 `[InitVar]` + `<UpdateVariable>`，HTML 状态栏 iframe 注入 `getChatMessages/getCurrentMessageId/stat_data` 并去掉双滚动条；仅对带 `<StatusPlaceHolderImpl/>` 的变量卡给最新 AI 回复补状态栏，其它角色卡（如星橙学园文本 NPC 状态栏）保持自带格式；会话预览清理元数据标签；`test-status-variables` 10 项，`npm test` 40 脚本、`test:workflows`、`build` 通过。记录：`改动记录/2026-12-26 MVU状态栏变量注入与卡格式隔离.md`。
- 便携包：`release-package/Mingle AI-0.1.0-win.zip`（本地构建，不入库）。
- 可继续优化的方向见 `改动记录/2026-12-23 UX体验优化记录.md` 与 `2026-12-23 第二轮界面与导入优化.md` 的“未完成/后续”：
  - 设置搜索字段级定位
  - 长会话虚拟列表 / 会话内搜索
  - 图片工作室顶部/底部主按钮合并、任务队列折叠
  - 导出/开场白/反馈/改写等内联弹窗统一接入 `useModalA11y`
  - 五套主题与窄窗口的完整视觉回归
  - 会话“改名”菜单文案与实际编辑内容对齐
  - 跨场景长相一致性（T34 已用 persona 级外观档案持久化解决基础）：后续可做档案手动编辑/重置、生图前角色特征一致性校验、工作室/参考图带入档案、世界书级共享基础档案等

## 9. 给 Agent 的任务模板

用户/主 Agent 可以这样下发任务：

```text
你负责 <任务名称>。仓库：<仓库根目录>。
先读 AGENTS.md、README.md、改动记录/00-索引.md 和最近相关记录。
只修改：<文件/目录范围>。不要修改：<其他范围>。
要求：
- <具体行为 1>
- <具体行为 2>
验收：
- npm test
- npm run test:workflows
- npm run build
约束：不启动 Electron GUI（除非明确允许）；不 push；不提交 release-package/dist/密钥/用户数据；不引入新依赖。
完成后报告：修改文件、关键行为、测试结果、未完成项、风险。
```

如果多个 Agent 并行，请给它们互不重叠的文件范围，并在完成后由主 Agent 统一审查与提交。
