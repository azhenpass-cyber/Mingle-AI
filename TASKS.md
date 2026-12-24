# TASKS.md — 并行任务板

最后更新：2026-12-24

本文件给**其他对话中的智能体**领取任务使用。开始前必须先读 `AGENTS.md`、`README.md`、`改动记录/00-索引.md`，并遵守其中的安全、测试与提交规则。

## 领取规则

1. 每次只领取一个任务，只修改该任务“写入范围”内的文件；不要碰其他任务或“进行中”任务的文件。
2. 默认不启动 Electron GUI、不 `git push`、不 `git add` 其他任务文件、不改写已推送历史。
3. 改完必须运行任务列出的验收命令；失败要如实报告，不要隐藏。
4. 完成后按下面格式报告：
   - 任务编号与结论
   - 修改/新增文件
   - 关键行为与验证命令结果
   - 未完成项、风险、需要主 Agent 集成的事项
5. 如果发现写入范围与当前工作区未提交改动冲突，停止并先报告，不要覆盖别人的改动。

## 用户视角审视后续任务（2026-12-24，已完成并提交）

> 来源：6 个智能体从新用户/信息架构、群聊+真实手机、预设/世界书/正则/生图/成本、隐私/数据/发布、视觉/无障碍/性能、红队/产品战略审视后，按用户影响与可落地性选出的七项。详细规格、写入范围、不要改与验收：`改动记录/2026-12-24 用户视角审视七项任务.md`。
>
> 状态：T37–T43 已由并行智能体完成、主 Agent 集成验收并本地提交（记录见各任务记录与 `2026-12-24 用户视角七项任务集成与打包.md`），不要重复领取。以下保留原始规格便于查阅。
>
> 冲突提示：T37/T39/T40/T41/T42 都可能改 `src/App.jsx`；T38/T41/T42 都可能改 `src/GroupChat.jsx` / `src/GroupMemberDrawer.jsx`；T39/T40 都改 `src/settings.jsx`/`App.jsx`。同一文件同一时间只允许一个智能体；请按顺序领取或在报告中说明修改范围，由集成者合并。T43 纯 CSS 可优先并行。

- **T37 三步「开始聊天」向导 + 示例角色**（已完成）
  - 目标：首启从“数据目录+ComfyUI”改为「配聊天接口 → 选示例角色/导入/新建 → 第一句话」；示例角色程序本地提供；数据目录/ComfyUI/工作流后置可选；首启卡片不再残留遮挡输入区。
  - 写入：`src/FirstRunSetup.jsx`、`src/firstRun.css`、`src/App.jsx`、`src/CharacterStartScreen.jsx`、`src/characters.jsx`（仅新建基础/高级分组需要）、`src/settings.jsx/.css`（仅迁移设置项）、测试、文档。
  - 验收：`npm test`、`test:workflows`、`build` 通过；新增首启/示例角色/跳过/无 ComfyUI 依赖测试；不调用真实付费接口。
  - 详见：`改动记录/2026-12-24 用户视角审视七项任务.md#T37`。

- **T38 群聊支持「从已有角色卡选成员」并改进建群默认值**（已完成）
  - 目标：成员来源默认“从已有角色卡选择”（多选 persona，不要求世界书外观标签）；世界书自动识别作为可选来源并可限定扫描范围/显示来源；共享卡可选不强制；空状态给出手动添加；成员模型改可搜索选择器/批量应用/备用接口入口。
  - 写入：`src/GroupChat.jsx`、`src/groupChatCore.js`、`src/groupChat.css`、`src/GroupChatModesPanel.jsx`（如群设置需要）、`scripts/test-group-core.mjs`、`scripts/test-group-ui.mjs`、`scripts/test-group-prompt.mjs`（如需）、文档。
  - 验收：只有一张普通角色卡也能建群；自动识别来源可见；`npm test`、`test:workflows`、`build` 通过。
  - 详见同记录 `#T38`。

- **T39 成本护栏 v1：Token 透明 + 统一口径 + 群成本面板挂载**（已完成）
  - 目标：预设/世界书列表显示启用条目/字符/估算 token 与超大预警；发送前显示固定块/历史/预算并在固定块超预算时阻止/确认；统一 token 估算口径并标“估算”；挂载 `GroupCostPanel` 到群设置/群页（修复 props）；未接硬停前不展示误导性硬停承诺；私聊用量按完整私聊提示词估算；有真实 usage 时透传并注明来源。
  - 写入：`src/App.jsx`、`src/appCore.js`、`src/library.js`/`library.jsx`、`src/settings.jsx`/`.css`、`src/worldinfo.js`、`src/promptBudget.js`、`src/GroupCostPanel.jsx`、`src/GroupChat.jsx`、`src/GroupChatModesPanel.jsx`、`src/groupChatCore.js`、`src/groupRunner.js`、`src/groupUsage.js`、`main.cjs`（仅真实 usage 如需要）、相关测试、文档。
  - 验收：体积/token 可见；超预算有阻止/确认；成本面板真实可达；估算/真实来源标注清楚；`npm test`、`test:workflows`、`build` 通过。
  - 详见同记录 `#T39`。

- **T40 生图规则单一真相：`世界书优先 / 软件规则` UI 切换 + 正确预览**（已完成）
  - 目标：设置页提供 `imageRuleSource` 选择器；当前模式无效的旧规则区折叠/灰化并显示“当前生效”；“预览当前规则文本”按真实分支生成；检测旧世界书 `<image>`/旧规则冲突并提示；保持 T35 默认 worldbook 与旧哈希兼容。
  - 写入：`src/settings.jsx`/`.css`、`src/App.jsx`、`src/appCore.js`、`src/chatImages.js`、`src/imageRule.js`（如需 helper）、`test-image-rule`/`test-worldbook-image`/`test-app-core`/`test-group-ui`（如源码检查）、文档。
  - 验收：切换持久化；worldbook 模式不显示可编辑旧规则且预览为真实 worldbook 规则；software 模式预览/请求一致；`npm test`、`test:workflows`、`build` 通过。
  - 详见同记录 `#T40`。

- **T41 小手机体验减摩擦：跳过/记住解锁、直达资料页、通知跳转与滚动修复**（已完成）
  - 目标：打开 `initialTab='profile'` 解锁后直达资料页；同一会话/成员不因 key 重挂载每次强制锁屏（可加跳过锁屏偏好，保留一键锁屏）；锁屏只显示私聊/密语未读且可点击跳对应 App；密语未读用 `whisperUnread`、chip 传 threadId；修复自动滚动容器（`.gmd-body` 或独立列表）；便签优先迁入 `state.groupMemberNotes` 纳入保存/备份/迁移，或至少明示不备份且保存失败可见；关键触摸目标适度 ≥44px。
  - 写入：`src/GroupMemberDrawer.jsx`、`src/groupMemberDrawer.css`、`src/GroupChat.jsx`（仅 openMemberDrawer/key/初始 tab/密语线程）、`src/appCore.js`、`src/App.jsx`（仅便签迁 state/迁移需要）、`src/groupChatCore.js`、`src/groupPrivate.js`（如需未读/定位 helper）、`main.cjs`（仅备份/迁移 state 字段）、相关测试、文档。
  - 验收：头像/姓名打开解锁后直达资料；已解锁不重复锁；私聊/密语新消息滚动到底；便签数据安全路径明确；`npm test`、`test:workflows`、`build` 通过。
  - 详见同记录 `#T41`。

- **T42 群聊去机器流程 + 「让 TA 发张图」与发图控制**（已完成）
  - 目标：正常结束不再追加“本轮 AI 对话结束”并让侧栏预览跳过系统消息；顶部/输入区显示回复模式/AI互聊/发图模式并修正“全员回复”文案；增加指定成员「让 TA 发张图」入口；未 @ 的明确要图只让一个目标 `must`，`@全体` 才多人；冷却语义与文案统一（按用户轮次/每用户轮最多 1 张）；主动频率档位/概率可见；补充关键词与反例；兜底图标来源/减少通用模板感；可选补群聊 120 条窗口/回到底部/菜单裁剪。
  - 写入：`src/groupRunner.js`、`src/groupMedia.js`、`src/groupPrompt.js`（仅 cue/文案/组规则）、`src/GroupChat.jsx`、`src/GroupChatModesPanel.jsx`、`src/groupModes.js`、`src/groupChatCore.js`、`src/GroupChatInteractions.jsx`、`src/groupChat.css`/`groupChatModes.css`/`groupChatInteractions.css`、`src/GroupMemberDrawer.jsx`（仅如加按钮，需与 T41 串行）、相关测试、文档。
  - 验收：正常轮无结束系统行/侧栏预览正确；模式可见；未 @ 要图最多一人发图；按钮只对目标成员生效；冷却/文案一致；`npm test`、`test:workflows`、`build` 通过。
  - 详见同记录 `#T42`。

- **T43 夜墨/主题可读性 + 字号基线 + 免责声明选择器修复**（已完成）
  - 目标：修复 ink 主题 `.task-row/.md th/.md blockquote/.msg-attachments/.msg-model/.msg-error/.msg-streaming/.toast button`/停止按钮等硬编码浅色背景对比度；提高 mist/classic danger、ink/classic seal-soft、侧栏 muted 对比；可点击 10–11.5px 控件提到 ≥12px（badge/元信息 ≥11px）；手机私聊/密语正文 13→14px；修正群聊正文选择器 `.group-msg-bubble`；`paper.css` `.disclaimer-card`→`.disclaimer-dialog`。
  - 写入：`src/paper.css`、`src/themes.css`、`src/chat.css`、`src/groupChat.css`、`src/groupMemberDrawer.css`、`src/dialogs.css`、`src/firstRun.css`、`src/disclaimer.css`、`src/imageStudio.css`（如需）、测试（如 CSS source check）、文档；不改 JSX 逻辑。
  - 验收：ink 关键区域对比度达标；字号基线达标；免责声明纸本样式生效；`npm test`、`test:workflows`、`build` 通过。
  - 详见同记录 `#T43`。

## 已完成（不要重复领取）

- **App.jsx 拆分第一阶段**：已拆分 `src/appCore.js`、`src/CharacterStartScreen.jsx`、`src/ImageStudio.jsx`，新增 `scripts/test-app-core.mjs`；`src/App.jsx` 从 5249 行降到 4880 行；`npm test` 63 项 + workflows 1 项通过；详见 `改动记录/2026-12-23 App.jsx拆分第一阶段.md` 与 `改动记录/2026-12-23 App.jsx拆分计划.md`。
- 拆分第一阶段涉及的文件：`src/App.jsx`、`src/appCore.js`、`src/CharacterStartScreen.jsx`、`src/ImageStudio.jsx`、`scripts/test-app-core.mjs`、`package.json`。其他智能体不要重做；后续改动这些文件前请先看当前 `git status`。

## 本会话进行中（其他智能体不要领取）

- **T6 长会话性能**：分段加载已完成（默认最近 120 条 + 显示更早消息）；会话内搜索与流式重渲染优化仍待后续，涉及 `App.jsx` 时同一时间只允许一个智能体。
- **T11 安全加固**：第一批低风险项已完成（导航拦截、IPC sender 校验、最小 CSP、ZIP 解压上限、移除 `plugin:install-file`、安全测试 14 项、发布 SHA-256/`--publish never`、权限知情提示）；剩余：插件隔离/密钥降敏、完整 CSP 折中、代码签名、`image:save` 主进程 fetch 收紧、`will-frame-navigate` 子 frame 导航。方案见 `改动记录/2026-12-23 安全加固方案.md`。
- **T1–T5 已由其他对话完成并合并**，其他智能体不要重复领取。

## 下一步目标（按顺序领取）

> 详细规格：`改动记录/2026-12-23 T30-T31-下一步目标.md`。T30、T31 都会改 `main.cjs` 和 `src/App.jsx`，**必须串行，不要同时领取**。

1. **T30 开放工作流导入 + 提示词节点手动映射**（已完成，主 Agent 已验收合并）
   - 实现记录：`改动记录/2026-12-23 T30-开放工作流导入.md`。
   - 结果：任意 API 格式工作流照收、未知节点原样透传；不做节点/模型/LoRA 适配、不预检；自动识别不到提示词加载器时，工作流中心可手动选择正向/负向节点（支持搜索；负向必须明确选择，或显式确认无负向节点）；`main.cjs` 已去掉 `CLIPTextEncode` 强制依赖；支持自定义提示词字段。新增 `workflowPrompt.cjs`（主进程提示词纯逻辑）与 `scripts/test-workflow-open.mjs`（14 项），测试结果见记录。
   - 写入范围：`src/workflows.js`、`src/workflows.jsx`、`main.cjs`、`src/App.jsx`（仅工作流校验接线）、`scripts/test-workflow-open.mjs`、`package.json`（测试接线，另将 `workflowPrompt.cjs` 加入打包 files）、文档。
   - 不要改：`src/characters.js`、`src/imageRule.js`、`src/imageAppearance.js`、`src/imageRealism.js`、`src/ImageStudio.jsx`、`src/settings.jsx`、`src/library.js`、世界书/角色数据。
   - 详见 `改动记录/2026-12-23 T30-T31-下一步目标.md` 的 T30 部分。

2. **T31 便携数据目录 + 首次启动 ComfyUI 检测**（已完成，主 Agent 已验收合并）
   - 写入范围：`main.cjs`、`preload.cjs`、`src/App.jsx`、`src/settings.jsx`、新增首次启动组件/数据目录纯模块、测试、`package.json`、文档。
   - 目标：打包版默认把数据放在解压目录的 `data/`（不可写则回退 AppData）；首次启动识别/迁移旧数据、分类目录；设置页显示实际数据路径；首次启动探测本机 ComfyUI（`127.0.0.1:8188/system_stats`），不扫描磁盘、不自动启动、不覆盖已有接口。
   - 结果：已新增 `dataPaths.cjs`（根目录解析、分类目录、迁移计划/执行、ComfyUI 探测纯逻辑）、`src/FirstRunSetup.jsx` + `src/firstRun.css`、`scripts/test-data-root.mjs`（15 项）；`main.cjs` 在 app ready 前解析并 `app.setPath('userData')`，支持便携/环境变量/回退与旧数据迁移确认；`preload.cjs` 新增 `dataDirectoryInfo` / `detectComfyUI` / `migrateLegacyData`；设置页显示实际目录、模式与回退原因，并支持 ComfyUI 检测；首次启动卡片支持重新检测/自定义地址/稍后设置。实现记录：`改动记录/2026-12-23 T31-便携数据目录与首次启动.md`。
   - 不要改：`src/workflows.js`、`src/workflows.jsx`、`src/characters.js`、`src/imageRule.js`、`src/imageAppearance.js`、`src/imageRealism.js`、`src/ImageStudio.jsx`、`src/library.js`。
   - 详见 `改动记录/2026-12-23 T30-T31-下一步目标.md` 的 T31 部分。

## 已完成（免责声明弹窗，本会话）

- **首次打开免责声明**（已完成，待用户确认是否更新推送）
  - 文案：标题「免责声明」；正文说明不提供任何 AI 服务、不内置/不代售账号模型额度、仅供学习与交流、源码地址 `https://github.com/azhenpass-cyber/Mingle-AI`、免费开源且花钱购买即为被骗；复选框「我已阅读并知悉以上内容」，按钮「同意并继续」。
  - 行为：首次打开（`settings.disclaimerAccepted !== true`）弹出；未勾选按钮禁用；背景点击/Esc 不关闭；确认后立即写入 `settings.disclaimerAccepted=true` 并保存，之后不再弹；弹窗层级高于首次启动卡片。
  - 修改：`src/appCore.js`、`src/App.jsx`、新增 `src/DisclaimerDialog.jsx` + `src/disclaimer.css`、`scripts/test-app-core.mjs`、文档。
  - 验证：隔离 Electron 首次弹窗/禁用/居中层级/勾选后保存/重载不再弹通过；`npm test` 237 项、`test:workflows` 1 项、`build`、`git diff --check` 通过。
  - 记录：`改动记录/2026-12-23 首次打开免责声明.md`。
  - 未提交、未推送、未重新打包；未做焦点陷阱。

## 已完成（T32，本会话）

- **T32 标签化出图与用户身份**（已完成并合并，commit `1e007a7`；数据与发布已落地，见记录「数据与发布」）
  - 移除 Moss 自然语言出图模式：`IMAGE_PROMPT_MODES` 只保留 tags，`normalizeImagePromptMode()` 恒返回 `'tags'`；`appearanceTags` 统一外观，旧 `appearanceMoss` 仅在 tags 为空时兼容回退且保存不丢；聊天配图/补图提示词只保留英文逗号标签风格；设置页移除“角色外观提示词风格”下拉，保存固定 `imagePromptMode: 'tags'`；T29 的 `minWords`/`maxWords` 字段名保留，语义改为标签数，默认输出哈希按 tags 重新生成 16 组基线。
  - 新增 `settings.userDescription`（聊天最高优先级固定块，角色锁之后、角色卡之前，始终注入；与预设/世界书/角色卡冲突以用户身份为准）与 `settings.userAppearanceTags`（生图 synthetic user 放在角色列表最前，`characters` 含用户并按顺序拼 tags 前缀；可用角色名单含用户）；旧数据无新字段时为空、不注入、不生成 synthetic user。
  - 写入范围：`src/imageAppearance.js`、`src/chatImages.js`、`src/characters.js`、`src/appCore.js`、`src/App.jsx`、`src/settings.jsx`、`src/dialogs.jsx`、`src/library.jsx`、`src/library.js`、`scripts/test-user-identity.mjs`、`scripts/test-*.mjs`、`package.json`、文档。
  - 不要改：`src/imageRealism.js`、`src/workflows.*`、`main.cjs`、`preload.cjs`、`src/ImageStudio.jsx`、用户 `state.json`。
  - 主 Agent 补充：同步移除 `src/imagePromptTools.js` 的“Moss 自然语言”片段分组，AI 改写统一标签风格（`ImageStudio.jsx` 未改）。
  - 实现记录：`改动记录/2026-12-23 T32-标签化出图与用户身份.md`；测试：`scripts/test-user-identity.mjs`（9 项）；`npm test` 237 项 / 22 脚本。

## 已完成（T33，本会话）

- **T33 剧情阶段自动判断 + 生图提示词用词约束**（已完成，已验收/提交/推送；真实测试结论见 T34 记录）
  - 新增 `src/storyState.js`：6 阶段（日常 daily / 暧昧 ambiguous / 亲密接触 intimate / 进行中 explicit / 事后 aftercare / 冲突战斗 conflict）；每阶段含中英文关键词、必须/禁止标签方向与成年边界；`detectStoryState` 关键词加权 + 基本否定（没有/不要/未/没/别等，排除“忍不住/不禁/不得不”正例）+ 无命中/仅单个弱关键词回退 daily 低置信；`resolveStoryState` 合并 AI 自报 `stage` 与本地检测（本地高置信冲突用本地，低/中置信时用 AI，AI 无效且本地无信号回退 daily）；`buildStoryStageRulebook`（522 字符 / 351 中文字符）与 `buildStoryStageConstraint`（进行中输出与方案示例一致）。
  - `src/chatImages.js`：`buildImageInstruction` 在“提示词”要求前加入阶段规则与 `stage` 字段说明，支持 `options.storyState`（“当前参考阶段：X（以本轮正文为准，可变化）”）与 `storyStagesEnabled:false`；`buildImageFillInstruction` 有 `storyState` 时加具体约束、无则让 AI 按上下文选阶段；`parseFenceBody`/宽松 JSON/补图解析保留 `stage`，旧块无 stage 正常、非法类型不崩、旧 `<image>` 兼容。
  - `src/App.jsx`：`imageGen` 加入最近 6 条正文（去 img 块、截断 2400 字）的 `detectStoryState`；补图用当前回复 + 最近 4 条检测；done/流式/补图逐块 `resolveStoryState({ aiStage: block.stage, text: 当前回复正文 })`；`storyStage` 写入图片块、任务、新图片元数据，重试/复制保留；缓存键未加 stage；T30/T31、T32 核心、免责声明逻辑未改。
  - `src/dialogs.jsx`：图片详情新增「剧情阶段」一行（有元数据时）。
  - 写入范围：`src/storyState.js`（新增）、`src/chatImages.js`、`src/App.jsx`、`src/dialogs.jsx`、`scripts/test-story-state.mjs`（新增）、`scripts/test-image-rule.mjs`、`package.json`、文档。
  - 测试：`scripts/test-story-state.mjs` 26 项；`test-image-rule` 14 → 15 项（T33 新哈希 + T32 旧哈希关闭兼容）；`npm test` 265 项 / 23 脚本、`test:workflows` 1 项、`build`、`git diff --check` 通过。
  - 实现记录：`改动记录/2026-12-23 T33-剧情阶段与用词约束.md`。
  - 风险：规则是提示词约束，真实模型是否遵守需真实接口抽样；关键词判断为启发式；参考阶段来自最近上下文可能滞后；图片详情「剧情阶段」未做 Electron 视觉验证；无 UI 开关（仅 `storyStagesEnabled` 代码选项）。

## 已完成（T34，本会话）

- **T34 角色外观档案（Appearance Archive）**（已完成，主 Agent 已验收：真实 AI + 本地 ComfyUI 测试通过；已提交/推送；已重新打包）
  - 新增 `src/appearanceArchive.js`（纯函数）：7 个固定字段（眼睛/脸型/头发/体型/衣服/配饰/特征；稳定 eyes/face/hair/body/marks，可变 clothing/accessories）；`normalizeClothing`（无/没有/none/nude/裸体/未穿/不穿/光着 等 → `nude`，显示「无衣物」）；`seedAppearanceArchive` 从已启用世界书外观 + 用户外观标签生成种子（旧 Moss 只补缺失字段；已有档案只补缺失、不覆盖）；`parseAppearanceBlock` / `stripAppearanceBlock` 解析/去除回复末尾 `<appearance>` 数据块（支持中英文冒号/等号、`【名字】`/`名字：`/单行 `名字 | 字段=值`、多角色、省略/空值、未闭合）；`mergeAppearanceUpdate`（只更新在场/已知角色、稳定字段继承、衣服省略沿用、`nude` 覆盖且不因省略回退、present 只含本轮、不改入参）；`buildAppearancePromptBlock`（每轮 `<appearance>` 规则 + 档案摘要，约 850 字符）；`buildAppearanceImageConstraint`；`enforceNudityInPrompt`（仅本图角色全部 nude 时删衣物/鞋袜/内衣标签并补 `nude female/male`，混合/未知不误删）；`appearanceSummary`（底部小条）。
  - 聊天：`buildChatMessagesWithMeta` 注入外观规则块（无档案不注入）；App 按 persona 持久化 `appearanceArchives`、进入会话/角色时 seed；每轮 done 解析/合并/去块、自动折叠小条；流式隐藏未闭合块；无档案/旧会话回退旧行为。
  - 生图：旧外观前缀停用（App 不再调用 `enrichImageBlocksWithAppearances` / `applyCharacterAppearanceToPrompt`；旧标签只用于首次种子解析）；`buildImageInstruction` / `buildImageFillInstruction` 支持 `appearanceArchive`，加入档案约束并替换 T33 旧“固定外貌由系统前缀提供”边界（无档案时 T33/T29 输出不变）；done/流式/补图/重试/改词重画/确认提示词/任务改词/图片重画/工作室手动生成按档案做保守无衣物清理；任务/图片记录 `appearanceNames`；图片详情新增「角色外观」行。
  - UI：输入框上方新增默认折叠的「角色外观」小条（`src/appearance.css`）；只显示当前在场角色，展开显示 7 字段；无衣物显示「无衣物 · 禁止加衣物」；每轮完成/切换角色或会话自动折叠；无档案/无在场不显示；移动端单列。
  - 写入范围：`src/appearanceArchive.js`（新增）、`src/appearance.css`（新增）、`src/chatImages.js`、`src/characters.js`、`src/appCore.js`、`src/App.jsx`、`src/dialogs.jsx`、`src/settings.jsx`、`src/library.jsx`、`src/main.jsx`、`scripts/test-appearance-archive.mjs`（新增）、`scripts/test-user-identity.mjs`、`scripts/test-story-state.mjs`、`scripts/test-app-core.mjs`、`package.json`、文档。
  - 测试：`scripts/test-appearance-archive.mjs` 33 项；`test-user-identity` 9→10；`test-story-state` 26→27；`test-app-core` 仍 15（新增默认值断言）；`test-image-rule` 仍 15（无档案哈希不变）；`npm test` 300 项 / 24 脚本、`test:workflows` 1 项、`build`、`git diff --check` 通过。
  - 实现记录：`改动记录/2026-12-23 T34-角色外观档案.md`。
  - 真实测试（主 Agent）：独立数据目录、弱甲 3.8、真实接口 + 本地 ComfyUI、固定 6 张；日常/明确/无衣物/事后/次日日常 5 场；`<appearance>` 正常解析并去块，小条自动折叠/展开 7 字段，present 只含在场；无衣物场景 AI 标记 `nude` 后提示词衣物标签被清掉、图片确认无衣物；次日日常衣服从 `nude` 更新回校服；稳定字段（发/眼/脸型）跨场景沿用；6/6 张均满足。详见 T34 记录「真实 AI + 本地 ComfyUI 测试」。
  - 风险：真实模型字段语义偶有偏差（脸型写成 clean-shaven、特征写成 student）；无衣物清理为英文标签级后置清理，生僻/中文衣物词可能漏删；混合 nude/穿衣依赖 AI 遵守档案；无衣物清理依赖 AI 先把衣服标为 `无`/`nude`，模型漏标时无法自动识别；流式提前生图与 done 在极端情况下清理结果可能不同；底部小条已做真实 DOM 点测但未做主题/窄屏完整视觉验收，图片详情「角色外观」行未实际点开；测试在独立目录进行，未改正式数据；正式设置恢复固定 6 张。
  - 发布：`release-package\Mingle AI-0.1.0-win.zip` SHA-256 `f1f993958c68f9f3c1c45cf729d199c4d54110ca96f80287c52470e69e064ca7`；`win-unpacked\Mingle AI.exe` SHA-256 `43b2ded0f6051670dbb954c4745ba7fe51819fec24cc7bbfbdc2f96150b3159e`；已重建并恢复正式便携数据。
  - 清洁版：桌面 `C:\Users\Administrator\Desktop\Mingle AI-0.1.0-win.zip`（SHA-256 `8ECFB8B48B181025FC016D2403367B6B4D80BECCC03FD4A00837B647988A018C`）；保留世界书/预设/角色卡/工作流/本地 ComfyUI，清除聊天、图片、密钥/聊天接口、用户资料、头像、外观档案、插件/日志/备份/缓存；已解压启动验证，测试目录已删。
  - **跨场景长相一致性后续思路**（本次已用档案持久化解决基础：同 persona 跨会话沿用同一份档案、稳定字段继承、nude 不回退、配图按档案约束）：① 档案手动编辑/重置与按新世界书重种子；② 生图前按档案做角色特征缺失兜底/冲突校验；③ 工作室与参考图带入档案；④ 字段来源/版本与“世界书优先/AI 优先”合并策略；⑤ 无衣物清理词表与否定语境增强；⑥ 世界书级基础档案 + persona 级覆盖（多个主角路线共享 NPC 长相）。

## 已完成（T35，本会话）

- **T35 世界书优先生图模式**（已完成，真实 AI/ComfyUI 测试通过；已提交/推送；2026-12-24 已切换主数据到适配 v2 并重建发布包/清洁版，见“群聊入口与发布包重建”）
  - 默认 `settings.imageRuleSource = 'worldbook'`（旧 state 无该字段默认 worldbook；非法回退 worldbook；`'software'` 保留旧 T29/T33 行为，测试/回退用；暂无 UI 开关）。
  - 新增 `buildWorldbookImageInstruction` / `buildWorldbookImageFillInstruction`：只给新 `img` JSON（`title`/`characters`/`prompt`，不要求 `stage`）、数量（沿用 `chatImageCount` / `parseImageCountPolicy`：fixed N 硬性、auto/story 最多 6、soft 最多 N，用户明确要求优先）、位置（紧跟剧情段落，禁止堆叠/末尾/选项后）、characters（实际出场、左到右、没有写 `[]`、可用角色来自档案/世界书、不强制用户入画）与 T34 外观档案约束；不注入 T29 全局规则、T33 阶段规则、`customInstruction`、`forbidFixedAppearance`、旧外观前缀、旧 `<image>`/`image###`。
  - 保留：T34 档案/`<appearance>`/小条/nude 清理、写实锁定 `applyRealismLock`、新格式解析、旧 `<image>` 兼容解析、T33 可选 `stage` 解析与本地阶段元数据（worldbook 指令不提阶段规则）。
  - 接线：`src/appCore.js` 默认值与 `normalizeImageRuleSource`；`src/chatImages.js` 分支；`src/characters.js` 转发 `imageRuleSource`；`src/App.jsx` 加载归一、`imageGen`/补图传 `imageRuleSource`、worldbook 模式不追加旧补图文案；`buildImageInstruction`/`buildImageFillInstruction` 默认仍为 software（旧哈希/测试不变），App 显式传 worldbook。
  - 写入范围：`src/appCore.js`、`src/chatImages.js`、`src/characters.js`、`src/App.jsx`、`scripts/test-worldbook-image.mjs`（新增）、`scripts/test-app-core.mjs`、`package.json`、文档。
  - 测试：`scripts/test-worldbook-image.mjs` 18 项；`npm test` 300→318 项 / 24→25 脚本、`test:workflows` 1 项、`build`、`git diff --check` 通过。
  - 实现记录：`改动记录/2026-12-24 T35-世界书优先生图.md`。
  - 真实测试（主 Agent）：独立数据目录、适配 v2 新格式、本地 ComfyUI、固定 6 张。弱甲 3.8 出现一次 `terminated` 流中断（上游断开；重跑正常）、拒绝/空回复；按用户要求换 3.6 后完成日常/明确/无衣物/事后/冲突 5 类场景，均 6/6；无衣物场景档案记 `nude`、提示词无衣物、识图确认；冲突场景修复后衣服更新为白衬衫、无 sex/插入标签。修复：拒绝后不再自动补图（防“补图中…”卡住）、换场景必须重写衣服、世界书非成人场景禁 sex/插入、无衣物标签插在写实前缀后。详见 T35 记录。
  - 风险：弱甲 3.8 存在上游 `terminated`/拒绝/空回复，未做自动重试；拒绝后补图保护未再用真实拒绝复测；archive 与 faceless male/无外貌角色可能冲突；T29 设置 UI 在 worldbook 默认下不生效；`imageRuleSource` 无 UI 开关；主数据暂未切换、发布包未更新。

## 群聊功能（G01–G07 + 单张角色卡/UI 已完成，G08 基础准备）

- 详细任务清单：[群聊功能任务清单.md](群聊功能任务清单.md)（G01~G17；含数据模型、导演/AI 互聊控制、多 API 执行器、QQ 基础互动、事件卡/投票、幕后采访、私聊密语、多模型圆桌、关系图/群记忆、表情包/相册、隐藏身份/游戏、平行世界/模板、语音/跨群等）。
- **已完成（2026-12-24，主 Agent 提交 `069ac49`）**：G01 群聊数据模型与纯逻辑（`src/groupChatCore.js`，39 项）、G02 导演/调度（`src/groupDirector.js`，37 项）、G03 成员提示词/上下文（`src/groupPrompt.js`，37 项）、G04 多 API 顺序执行器（`src/groupRunner.js`，23 项）、G05 MVP 界面/App 接线（`src/GroupChat.jsx`、`groupChat.css`、App/main；16 项源码检查）、G06 回复模式/互聊控制（`src/groupModes.js`、`GroupChatModesPanel.jsx`，35 项）、G07 QQ 互动/群管理（`src/groupQQ.js`、`GroupChatInteractions.jsx`，18 项，已接入群聊页）。测试已加入 `package.json` 的 `test` 链；`npm test` 551 项 / 33 脚本。
- **G08 基础准备（未接入界面）**：`src/groupUsage.js`、`GroupCostPanel.jsx`、`groupCost.css`、`scripts/test-group-settings.mjs`（28 项）已完成；成本面板、成本设置白名单、预算硬停、失败统计持久化尚未接入，G08 不算完成。
- **单张角色卡 + 自动识别角色 + UI 简洁化（2026-12-24，已完成，待提交）**：
  - 群级 `personaId`、`settings.singleRoleCard`；`detectGroupCharacters` 从世界书自动识别角色（星澄学园识别 苏惜妍/林兰馨/秦书瑶/秋月爱莉，过滤用户阿振）；成员 `source:'worldbook'`、`autoDetected:true`、`personaId` 同群；每成员独立接口/模型。
  - 提示词：共享 GM 角色卡只作世界观背景，成员只扮演自己；禁止 GM/旁白/替群主或其他成员写动作对白；世界书角色专属条目作自己的角色参考；旧多角色卡群兼容。
  - UI：新建群只选一张角色卡 + 自动识别成员勾选/接口模型；群聊页顶部精简、成员栏默认收起、成员/消息操作收进“…”菜单、设置分基础/互动/高级；@ 候选/消息头/成员面板不再显示共享 GM 卡名。
  - 测试：group-core 44、group-prompt 51、group-ui 21；全量 `npm test` 595 项 / 34 脚本通过；build 通过。
  - 真实测试（`星澄学园` 单卡；秦书瑶 量 3.6 + 苏惜妍 次 3.8 flash）：自动识别 4 角色、建群、@、AI 互聊、结束、落盘正常；3.8 flash 回复干净；**3.6 秦书瑶仍出现 GM 式 `【…】/【推进·前往食堂】` 段落**（角色越界风险仍在，提示词已禁止但模型未完全遵守）。
  - 记录：`改动记录/2026-12-24 群聊单张角色卡-核心与提示词.md`、`...界面与简洁化.md`、`...验收与整合.md`。
- **验收（2026-12-24，主 Agent）**：G01–G07 基本通过，G08 不通过，G09–G17 未开始；真实测试用 2 个不同接口/模型（次 3.8 high + 量 3.6）跑通建群、@、AI 互聊、结束、落盘/重启恢复。单张角色卡/UI 改造后已用单卡 + 自动识别重测。剩余 P1：3.6 角色越界/GM 结构；G08 未接线；G09–G17 未开始。详见 `改动记录/2026-12-24 群聊MVP-验收.md` 与 `...验收与整合.md`。
- 验收：隔离 Electron（两个 mock provider）验证了群列表、@Alpha/@Beta 分别由不同接口/模型回复、消息落盘/刷新恢复、群设置模式面板；另验证新建群并绑定两个不同接口。未调真实 API/ComfyUI、未改正式数据。
- 记录：`改动记录/2026-12-24 群聊MVP-G01-G07集成.md` 及 `群聊G01`–`群聊G08` 独立记录。
- 未开始：G09–G17（事件卡/投票/待办、幕后采访/日报、私聊密语、多模型圆桌/评审团、关系图/群记忆/群文件、表情包/相册、隐藏身份/游戏、平行世界/模板、语音/跨群）。
- 已确认：群成员只有 AI、用户为群主；每个 AI 成员可绑定不同角色卡/接口/模型；支持 AI 互聊；默认智能讨论、连续 AI 发言上限 4、PASS、停止本轮；群聊用独立 `state.groupChats`，优先复用现有聊天 IPC，不改单聊核心。
- 开工前置已处理：T35 未提交改动已提交，群聊任务在干净工作区完成。

## 已完成（T36，本会话）

- **T36 外观档案冲突修复（faceless / 截断兜底 / 在场按会话）**（已完成；真实测试通过；已随 `9ebbc5c` 提交推送）
  - F01：档案角色增加 `faceless`；从世界书 `faceless male` 自动给用户/男主标记；生图约束跳过眼睛/脸型/头发/胡须，保留体型/衣服/配饰与 `faceless male`。
  - F02：`<appearance>` 改为放在 `<Slate>` 后、正文/首图前；只有本轮有块才更新档案/衣服；无块（过滤/截断/漏块）保留上一轮 present、不做旧 nude 清理、不自动补图，小条显示“本轮外观未更新”。
  - F04：档案增加 `presentBySession`；小条/清理按当前会话；旧会话回退最后一条图片 `appearanceNames`；不串场。
  - 测试：`test-appearance-archive` 33 → 36 项；真实测试用弱甲 3.8 high/flash + 本地 ComfyUI：faceless 不再与用户脸/发同现；切旧会话小条正确；flash 漏 `<appearance>` 时兜底保留 present、显示“本轮外观未更新”、不误删新衣服。
  - 未做：F03 标签数不足（用户否决自动重试模型，另行决定）。
  - 记录：`改动记录/2026-12-24 T36-外观冲突修复.md`。

## 群聊入口与发布包重建（2026-12-24）

- 用户选 A：保留源码群聊，重新打包；不搬插件。原因：之前按“包先不更新”只改源码，旧发布包/桌面清洁版没有群聊入口。
- 发布包：`npm run dist:zip` 重建；`release-package/Mingle AI-0.1.0-win.zip` 154,164,036 字节 SHA-256 `98ef252ea48b41b52c861c55ed33e7b0f5761c902ee5f56fa0777a7751446521`；`win-unpacked/Mingle AI.exe` SHA-256 `e71a075ea29113eae3410ffeb7bc284f17b526770c3b291ad6c93d590ebd88c8`；`SHA256SUMS.txt` 已更新；正式便携数据已恢复。
- 清洁版：桌面 `Mingle AI-0.1.0-win.zip` 159,982,190 字节 SHA-256 `72F873FD2870300C0DF770130D98DD535AA4B8A6E2D87FC0B2E898119F7A2BE2`；旧版备份 `E:\codex\不重要\backups\Mingle AI-0.1.0-win-clean-20261223.zip`；只留星澄学园角色卡、2 本世界书（星澄学园+适配 v2）、4 预设、Moss 工作流、本地 ComfyUI；清除聊天/图片/群聊/外观/密钥/聊天接口/用户资料/头像/插件/缓存；首次免责声明 + 群聊入口 + 自动识别 4 角色已解压验证。
- 正式数据：切到适配 v2 新格式（v3 停用、`imageRuleSource:'worldbook'`、`customInstruction` 清空、固定 6 张）；旧数据备份 `E:\codex\不重要\portable-data-backup-20261224-1235`；切换后备份 `...-1235-new`；保留 11 会话、用户阿振、角色卡/预设/工作流；`groupChats:0`。
- 重建 exe 已实测左侧「群聊 → 新建群聊」和自动识别 4 角色；未创建群、未调真实 AI；ComfyUI 未动；测试窗口已关闭。
- 记录：`改动记录/2026-12-24 群聊入口与发布包重建.md`。

## 调试工具（D01–D05 已验收，待提交）

- 详细任务清单：[调试工具任务清单.md](调试工具任务清单.md)
- **验收（debug-review，2026-12-24）**：可提交；`test:dev-tools` 14、`test-security` 17、全量 `npm test` 595、`test:workflows` 1、build 均通过；修复了 dry-run 被改词重画绕过、wait 忽略 --data/误认旧轮次、dev-scenarios 缺 --data、prepare-test-data 的 keep-images/大小写/非法参数/目标保护、提示词 personaNames 未接线、close/eval/stop 正式数据保护、文档计数 572→571 等问题。剩余风险：未重跑完整 GUI/真实模型；选择器依赖类名；`eval` 可执行页面 JS。
- 已完成（2026-12-24，待提交）：
  - D01 统一 CDP 脚本 `scripts/dev-cdp.mjs`（launch/attach/state/send/wait/prompts/set-model/stop/screenshot/eval/close；事件轮询代替固定等待；只关自己启动的 PID；不输出 Key）+ `scripts/dev-cdp.md` + 纯逻辑测试 `scripts/test-dev-tools.mjs`。
  - D02 提示词测试模式 `settings.imageDryRun`：仅 `MINGLE_DEV_TOOLS=1` 启动时生效，只保留 img 块/提示词，不创建生图任务、不弹确认、不自动补图；图片卡显示“提示词测试模式”。
  - D04 `scripts/prepare-test-data.mjs`：一键准备隔离测试数据（清空会话/图片/任务/档案，保留接口/角色/世界书，可注入 v2 世界书、指定接口/模型/张数）。
  - D05 `scripts/dev-scenarios.mjs`（可选）：批量场景报告，默认只打印计划，`--run` 才发送；示例见 `scripts/dev-scenarios.example.json`。
  - 记录：`改动记录/2026-12-24 调试工具.md`；隔离 Electron 冒烟（本地 mock 接口）：launch → send（6 个 dry-run img 块）→ prompts（0 冲突）→ screenshot → close 通过。
- 已确认边界：ComfyUI 是用户自己开的，不启动/停止/重启；自动化测试不调真实 API；主数据/发布包/桌面清洁版先不动；不 commit/push 由主 Agent 统一验收。
- 说明：T35 遗留冲突（faceless、外观块截断、标签数、present 串场）**尚未定稿，已从本清单移除**，不在本任务范围内。

## 已完成（第二批）

- **T7 图片工作室细节优化**：`src/ImageStudio.jsx`、`src/imageStudio.css`（顶部保留唯一主生成按钮；已完成/已取消任务折叠；批量全部取消确认；详见 `改动记录/2026-12-23 T1-T5集成与T7-T8完成.md`）。
- **T8 内联弹窗拆分 + useModalA11y**：`src/App.jsx`、`src/AppDialogs.jsx`（导出、角色选择、开场白、改写、反馈、划词工具栏迁出；弹窗接入 `useModalA11y` 焦点陷阱/恢复，Esc 仍由 App 全局分支处理；详见同一记录）。
- **T10 会话列表细节**：`src/App.jsx`（会话菜单「改名」改为「编辑会话信息」；新增标签筛选、生效标签与清除逻辑；详见同一记录）。
- **T12 主题可读性 M1–M3**：`src/themes.css`、`src/characters.css`、`src/tavo.css`、`src/imageStudio.css`、`src/dialogs.css`（sand accent、classic 图片详情 fallback、角色封面 scrim、对话设置/任务重试字号；详见同一记录）。

## 已完成（T1–T5，其他对话完成，主 Agent 已合并）

T1–T5 已由其他对话的智能体完成并报告，主 Agent 已验收、接入测试与更新索引；其他智能体不要重复领取。详见 `改动记录/2026-12-23 T1-T5并行任务报告.md` 与 `改动记录/2026-12-23 T1-T5集成与T7-T8完成.md`。

### T1. 设置搜索字段级定位（UX 优化）

- **写入范围**：`src/settings.jsx`、`src/settings.css`
- **不要改**：`App.jsx`、`chat.css`、`tavo.css`、`package.json`、其他文件
- **目标**：
  - 设置页左侧搜索目前只定位到导航项/面板；改为能定位到具体字段并滚动高亮。
  - 至少覆盖：搜索“图片数 / 每轮 / 配图数量”定位到生图设置里的「每轮生成图片数」；搜索“语音 / 朗读”定位到语音设置；搜索“备份 / 数据目录”定位到设置页数据与备份区域。
  - 保持现有未保存修改保护（dirty 提示、离开确认）和窄窗口布局。
- **验收**：`npm test`、`npm run test:workflows`、`npm run build` 全部通过。
- **提示**：不要重构整个设置中心；优先在现有 `NAV_KEYWORDS` / `SettingsPage` 搜索逻辑上扩展，用 `data-settings-anchor` 或等效方式滚动/高亮。

### T2. 依赖与安全审计（只读 + 报告）

- **写入范围**：只新增 `改动记录/2026-12-23 依赖与安全审计.md`；不要改源码、`package.json`、lockfile 或依赖。
- **目标**：
  - 运行 `npm audit --omit=dev` / `npm audit`（如网络可用），记录结果与处理建议。
  - 审查 Electron 版本、主进程 IPC、插件权限、外部链接/文件访问、`preload.cjs` 暴露面。
  - 检查发布包签名/哈希、GitHub Actions/发布流程风险。
  - 输出按优先级排序的风险清单和可执行建议，不夸大结论。
- **验收**：报告文件内容完整；不改任何源码；不启动 Electron。

### T3. 纯逻辑测试补齐

- **写入范围**：新增 `scripts/test-*.mjs`（例如 `test-session-model.mjs`、`test-chat-meta.mjs`、`test-image-presets.mjs`、`test-texttools.mjs`、`test-provider-url.mjs`、`test-workflows-extra.mjs`）；**暂不改 `package.json`**（主 Agent 统一接入 `npm test`）。
- **不要改**：`src/` 源码、`App.jsx`、现有测试脚本
- **目标**：为尚未覆盖的纯逻辑补测试，重点：
  - `sessionModel.js`：normalizeSession / normalizeMessage / sessionPreviewOf / sortSessionsByList / stripEmotionTagsForDisplay
  - `chatMeta.js`：extractChapterInfo / stripIncompleteAuxTail / hasCompleteZw 等
  - `imagePresets.js`：normalize / apply / createFromStudio / summary
  - `texttools.js`：正则规则、记忆信息、导入归一
  - `providerUrl.js`、`workflows.js` 边界
- **验收**：每个新脚本单独 `node scripts/test-xxx.mjs` 通过；不引入依赖；不启动 Electron。
- **报告**：列出新增脚本与建议的 `package.json` 接入命令。

### T4. 主题与窄窗口静态可读性审查（只读报告）

- **写入范围**：只新增 `改动记录/2026-12-23 主题可读性审查.md`；不要改 CSS/JS。
- **目标**：静态审查 `src/*.css` 五套主题（paper/mist/sand/ink/classic）与 900/720 窄宽度下的对比度、字号、换行、溢出风险；重点看弹窗底栏、图片详情、插件权限徽标、角色卡片、工作流映射。
- **报告**：按“文件:行号 + 问题 + 建议”列出，区分必须修复/可选优化。不要启动 Electron。

### T5. GitHub Actions CI（可选）

- **写入范围**：只新增 `.github/workflows/ci.yml`。
- **目标**：在 push / PR 时运行 `npm ci`、`npm test`、`npm run test:workflows`、`npm run build`。
- **安全要求**：
  - `permissions` 最小化（如 `contents: read`）；
  - 官方 Action 固定到完整 commit SHA，不用浮动 tag；
  - 不使用 `pull_request_target`，不接触 Secrets，不执行 PR 里的脚本；
  - 不发布 Release、不签名、不接触真实 API。
- **验收**：YAML 语法正确；不改 `package.json`；在报告中说明为何安全。若不确定 Action SHA 或无法验证，先只写方案不提交。

## 需要改 App.jsx 的任务（同一时间只允许一个智能体领取）

以下任务会改 `App.jsx` / `ImageStudio.jsx` / `package.json` / `AGENTS.md`。由于 `App.jsx` 是单写入文件，同一时间只允许一个智能体领取其中一项；领取前先看 `git status`，并在任务报告里写清自己改了哪些文件。

- **T6. 长会话性能**（部分完成，见 `改动记录/2026-12-23 T6长会话分段加载.md`）：默认只渲染最近 120 条消息，可点击加载更早消息并保持阅读位置；会话内搜索与流式重渲染优化仍待后续。
- **T7. 图片工作室后续**（已完成，见“已完成（第二批）”）：顶部/底部主生成按钮合并、已完成任务折叠、批量取消确认。
- **T8. 剩余内联弹窗接入 `useModalA11y`**（已完成，见“已完成（第二批）”）：导出、开场白、角色选择、反馈、改写等。
- **T9. 文档同步**（已完成，见“已完成（T1–T5）”）：README / AGENTS / 改动记录测试计数与架构说明已更新为 117 项 `npm test` + 1 项 workflows。
- **T10. 会话列表细节**（已完成，见“已完成（第二批）”）：`改名` 文案改为 `编辑会话信息`、标签筛选、筛选标签细节。
- **T11. 安全加固第一批**（第一批已完成，见 `改动记录/2026-12-23 T11-a安全加固第一批.md`）：已做最小 CSP、导航拦截、IPC sender 校验、ZIP 解压上限、移除 `plugin:install-file`、安全测试 14 项；剩余插件隔离/密钥降敏、完整 CSP 折中、代码签名、发布 SHA-256/`--publish never`、权限知情提示、`image:save` 主进程 fetch 收紧。
- **T12. 主题可读性修复**（已完成，见“已完成（第二批）”）：M1–M3 已修；M4/M5 仍需实际渲染验证。
- **T21. 防出戏 / 全局角色身份锁定（已完成，本会话验收）**：应用级身份保密规则 + 元问题请求保护 + OOC 输出检测/重试；跨角色卡/预设/世界书切换生效，不改角色卡/预设数据。实现见 `改动记录/2026-12-23 T21-防出戏实施记录.md`；测试见 `scripts/test-role-guard.mjs`，已接入 `npm test`。其他智能体不要重复领取或覆盖 `App.jsx`/`characters.js` 中相关逻辑。
- **T22. 提示词插槽 + Author's Note / Post-History + 预设角色条目（已完成，本会话）**：已实现预设条目角色/位置、ST 导入保留 user/assistant 与 jailbreak 映射、角色卡 Post-History 独立槽位；记录见 `改动记录/2026-12-23 T22-T25-提示词槽位与预算及结构化记忆.md`。
- **T23. 全提示词上下文预算（已完成，本会话）**：新增 `src/promptBudget.js`、上下文预算设置、请求预览统计与历史裁剪；只裁历史、保护固定块/最新消息/平台锁。记录同上。
- **T25. 结构化长期记忆（已完成，本会话）**：会话重要事实、全局记忆重要/分类、记忆注入预算；确定性注入，尚未实现向量检索。记录同上。
- **QA 双智能体测试与全量修复（已完成，本会话）**：修复思考过程 OOC、仅思考停止、清空记忆文案、超预算可见提示、重试快照、ComfyUI 取消/竞态、2× 放大元数据、固定 seed 批量重复、state.json EPERM 重试；实现记录见 `改动记录/2026-12-23 QA测试与全量修复.md`。
- **T29. 全局 AI 出图规则（可配置，已完成，本会话）**：聊天配图/补图的 AI img 提示词规则全局可配置（标签数、堆叠、风格一致、固定外貌、可选字段、补充规则），设置页折叠区支持预览/恢复默认。T32 起 `minWords`/`maxWords` 语义改为标签数，默认输出基线按 tags 重新生成；实现见 `改动记录/2026-12-23 T29-全局出图规则.md` 与 `改动记录/2026-12-23 T32-标签化出图与用户身份.md`，测试 `scripts/test-image-rule.mjs` 已接入 `npm test`。
- **T30. 开放工作流导入 + 提示词节点手动映射（已完成，主 Agent 已验收合并）**：任意 API 工作流照收、未知节点原样透传；识别不到提示词加载器时工作流中心手动选择正/负向节点（可搜索、支持显式无负向与自定义字段）；`main.cjs` 已去掉强制 `CLIPTextEncode` 依赖；不做节点/模型适配、不预检。详见 `改动记录/2026-12-23 T30-开放工作流导入.md` 与 `改动记录/2026-12-23 T30-T31-下一步目标.md`。
- **T31. 便携数据目录 + 首次启动 ComfyUI 检测（已完成，主 Agent 已验收合并）**：数据默认放解压目录 `data/`、旧数据迁移、ComfyUI 服务探测；不扫描磁盘、不自动启动。实现见 `改动记录/2026-12-23 T31-便携数据目录与首次启动.md`，测试见 `scripts/test-data-root.mjs`。后续修复：便携模式首次启动会复制旧 `Local State` 到 `data/cache/Local State`，避免 safeStorage 密钥解密失败（详见同记录「后续修复」）。
- **T33. 剧情阶段自动判断 + 生图提示词用词约束（已完成，待主 Agent 验收与真实模型测试）**：`src/storyState.js` 6 阶段检测与冲突合并；主配图/补图指令按阶段约束标签方向，img 块支持可选 `stage`；App 写入 `storyStage` 元数据，图片详情显示「剧情阶段」。实现见 `改动记录/2026-12-23 T33-剧情阶段与用词约束.md`，测试见 `scripts/test-story-state.mjs`（26 项）。
- **流式配图提前启动与截断消息保留（已完成）**：完整 img 块流式出现即入队生图；截断/空回复/流错误时保留已输出正文、思考过程与已开始图片。详见 `改动记录/2026-12-23 流式配图提前启动与截断消息保留.md`。
- **T27. 多角色群聊与发言控制（已由 2026-12-24 群聊 MVP G01–G07 实现）**：群成员轮换、点名、排除上轮发言者、轮次上限、停止；保留每角色及平台级身份锁。详见群聊 MVP 记录。
- **T28. Provider 体验（后续低优先，暂不执行）**：provider 能力标志、多 Key 轮换/冷却、命名连接配置；密钥继续使用现有加密存储，不引入云同步。当前仅登记。

## 可独立并行领取（不要碰 `App.jsx`）

### T24. 世界书高级匹配语义核心

- **分配状态**：已完成并验收（由另一个会话完成；主 Agent 已接入 `npm test`）；其他智能体不要重复领取。
- **实现记录**：`改动记录/2026-12-23 T24-世界书高级语义.md`。
- **写入范围**：`src/worldinfo.js`、`src/library.js`、`src/library.jsx`，新增测试脚本/文档。
- **不要改**：`src/App.jsx`、`src/characters.js`、`src/settings.jsx`、`package.json` 或角色卡/预设数据。
- **目标**：实现 `selectiveLogic`（AND_ANY/AND_ALL/NOT_ANY/NOT_ALL）、`caseSensitive`、`matchWholeWords`；保留现有 scanDepth/recursive/secondary/budget 兼容；返回命中/跳过 reason；新增测试脚本单独运行通过。
- **参考**：`改动记录/2026-12-23 后续任务拆分.md`。

### T26. 声明式内容包核心

- **分配状态**：核心已完成并验收（本会话）；UI 集成作为后续事项。
- **写入范围**：新增 `src/contentPack.js`、`scripts/test-content-pack.mjs`、相关文档；实现记录见 `改动记录/2026-12-23 T26-声明式内容包核心.md`。
- **不要改**：`App.jsx`、现有角色/预设/世界书导入 UI、`package.json`。
- **目标**：manifest + 角色/预设/世界书/正则/资源打包解析、校验、导出核心；严防路径穿越/超大资源/执行脚本；不启动 Electron、不新增依赖。
- **参考**：`改动记录/2026-12-23 后续任务拆分.md`。

## 当前基线（供领取任务时参考）

- `npm test`：39 个测试脚本全部通过（含 first-run / theme-contrast / token-estimate；单项计数见 `改动记录/2026-12-24 用户视角七项任务集成与打包.md`；历史基线 34 个测试脚本：chat-images 12、models 14、image-prompt 18、import-compat 6、app-core 15、session-model 9、chat-meta 10、image-presets 10、texttools 9、provider-url 5、workflows-extra 12、workflow-open 14、security 17、role-guard 8、content-pack 13、worldinfo-extra 16、prompt-slots 5、prompt-budget 6、structured-memory 3、image-rule 15、data-root 16、user-identity 10、story-state 27、appearance-archive 36、worldbook-image 18、dev-tools 14、group-core 39、group-director 37、group-prompt 37、group-runner 23、group-modes 35、group-qq 18、group-settings 28、group-ui 16）
- `npm run test:workflows`：1 项
- `npm run build`：通过
- 便携包：`release-package/Mingle AI-0.1.0-win.zip`（本地构建，不入库）
- 最近提交：见 `git log --oneline -5`
