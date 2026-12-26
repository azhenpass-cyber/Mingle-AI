Mingle AI
========

Windows x64 桌面 AI 聊天与图片创作工具。本软件不提供任何 AI 服务、账号或额度，只连接用户自行配置的接口，不提供真人通讯。

界面预览
--------

| 聊天界面 | 预设管理 |
| --- | --- |
| ![聊天界面](docs/screenshots/chat.png) | ![预设管理](docs/screenshots/presets.png) |

| 世界书 | 工作流中心 |
| --- | --- |
| ![世界书](docs/screenshots/worldbooks.png) | ![工作流中心](docs/screenshots/workflow-center.png) |

| 生图设置 | 用户与界面设置 |
| --- | --- |
| ![生图设置](docs/screenshots/image-settings.png) | ![用户与界面设置](docs/screenshots/user-settings.png) |

| 插件 |
| --- |
| ![插件](docs/screenshots/plugins.png) |

功能
----

- **免责声明**：首次打开（或旧数据尚未确认过）会弹出免责声明，说明本软件不提供任何 AI 服务、仅供学习与交流、完全开源及源码地址，并明确免费开源、花钱购买即为被骗；必须勾选“我已阅读并知悉以上内容”并点击“同意并继续”后才能进入。确认后记录在 `settings.disclaimerAccepted`，之后不再弹出。
- **群聊（MVP，G01–G07）**：独立于单聊的 AI 群聊；侧边栏「群聊」分组可新建/切换群、显示未读；成员只能来自角色卡，每个成员可绑定不同的聊天接口和模型；支持 @ 成员/全体成员、仅@/智能讨论/全员/自由讨论、AI 互聊开关、连续发言上限、PASS、停止本轮、失败成员隔离与备用接口重试、单成员重试；每个成员独立使用自己的角色卡/预设/世界书/用户身份和共享群记录；QQ 基础互动包括引用回复、@ 高亮、群公告、置顶、禁言/解除、拍一拍、移除成员、删除/撤回、未读和系统消息；群设置包含回复模式/互聊上限/上下文条数/单条长度等。G08 成本/用量面板和预算硬停仅准备好纯逻辑与独立面板，尚未接入；事件卡/投票/私聊密语/圆桌/游戏等 G09–G17 未开始。详见 `群聊功能任务清单.md` 和 `改动记录/2026-12-24 群聊MVP-G01-G07集成.md`。

- **会话**：多会话、全文搜索（标题/消息/标签）、置顶、收藏、文件夹、标签、重命名、批量删除、自动标题（取首条用户消息）；列表标题与筛选标签会显示当前生效的收藏/角色/文件夹/搜索条件；删除会话后可在提示条中撤销。
- **消息**：Markdown 渲染与代码高亮（可复制代码块）、流式输出、停止生成、重新生成并保留多个回答版本可切换、编辑用户消息后重发、删除单条消息、从任意消息分支新对话、复制、朗读（系统 TTS，语速可调）。
- **模型控制**：每个会话可单独选择接口/模型/温度/最大输出长度；输入框下方的模型名是按钮，点开可按接口分组选择全部可用模型（支持搜索、跨接口切换、恢复默认）；接口支持一键拉取模型列表；聊天接口编辑页支持「保存并测试」，测试通过后才保存，失败会保留表单并显示原因。
- **防出戏 / 角色身份保护**：应用级最高优先级角色锁，不写入角色卡、预设或世界书；每次请求动态附加，切换角色/预设/世界书/会话后仍然生效。用户问模型身份、训练方、系统提示词、OOC、开发者模式等元问题时，先缓冲确认回复，检测到现实模型/平台身份泄漏会自动用纠正指令重试一次；两次仍泄漏则拦截该回复，不保存、不显示 OOC 原文。普通聊天继续流式输出；自动补图、图片改写、标题生成等非角色扮演请求不附加此锁。
- **导出**：当前对话导出为 Markdown / TXT / JSON。
- **附件**：选择或直接拖入文本文件（txt/md/json/csv/yaml/log，≤512KB）随消息发送给模型。
- **角色中心**（设置 → 角色）：Tavo 风格封面卡片网格页面，顶部搜索/分类筛选与「新建」「导入角色卡」按钮，点击卡片打开角色详情弹窗（用这个角色聊天、编辑、导出、删除及设定/开场白/示例对话/扩展设置展示）。不再内置任何角色卡，只保留用户自己导入/新建的角色（所有角色都可以删除）；角色卡（头像、分类、简介、性格标签、系统提示词、开场白、示例对话、语音/生图扩展设置）支持 JSON 导入导出，也支持直接导入带 `chara` / `ccv3` 数据的 PNG 角色卡（SillyTavern / Character Card V2、V3），以及 SillyTavern 导出的 V2/V3 角色卡 JSON：自动把角色卡自带的 `character_book` 转成世界书并启用，PNG 原图作为头像；`{{char}}` / `{{user}}` / `<BOT>` / `<USER>` 宏在开场白、示例对话、系统提示词和世界书中都会按当前用户名动态替换；新对话自动带上开场白，角色有多条开场白时会弹出选择；示例对话作为 few-shot 随请求发送。
- **预设与世界书**（设置 → 预设 / 世界书）：Tavo 风格居中单列列表页（搜索框 + 「新建」「导入」胶囊按钮 + 列表行与「编辑/导出/删除」菜单，点击行进入编辑视图，顶部「返回列表」）。不再内置预设，只保留用户导入 / 新建的预设；预设由多条可开关的条目组成（仿 Tavo 条目卡片：展开编辑、上移下移、复制、删除、开关单独启用 / 停用，只拼接启用条目），可新建、编辑、导入导出 JSON，在「模型与参数」里按会话绑定；支持导入 SillyTavern 聊天补全预设 JSON（自动把每条启用的系统提示词转成可开关条目，读取温度与最大输出长度，并解析 `{{user}}` / `{{char}}` / `{{random::…}}` 等常用宏）。世界书支持多本、条目级关键词触发 / 常驻、优先级与开关，聊天时自动扫描最近 6 条消息并把命中的设定注入系统提示词。正则规则同样带独立开关，只作用于 AI 回复的显示效果；预设列表每行「…」菜单可直接「设为默认」。
- **导入兼容清单**：
  - **角色卡**：Mingle 导出 JSON；SillyTavern / Character Card V1/V2/V3 的 JSON 与 PNG（`chara` / `ccv3`，含可选 V3 `assets`）；Character Card V3 `.charx`（ZIP 内 `card.json` + `assets/*`）；RisuAI / TavernAI 平铺字段（`char_name` / `char_persona` / `world_scenario` / `char_greeting` / `example_dialogue` 等）；角色卡内置 `character_book` 自动转世界书；角色卡 `extensions.regex_scripts` 自动导入正则（按文件默认开关）。
  - **预设**：Mingle / 条目式 JSON；SillyTavern 聊天补全预设（`prompts` + `prompt_order`，保留条目默认开关、温度与最大输出长度）；SillyTavern 文本补全预设字段（`system_prompt` / `new_chat_prompt` / `jailbreak_prompt` / `nsfw_prompt` / `impersonation_prompt` / `assistant_prefill` / `instructions`）。
  - **世界书**：Mingle 世界书；SillyTavern `entries` 数组/对象格式；角色卡 `character_book` 包装；裸条目数组/条目映射；支持 `keys` / `key` / `comment` / `content` / `constant` / `disable` / `disabled` / `selective` / `keysecondary` 等字段；导入后条目按列表顺序从上到下发送。
  - **正则**：Mingle 导出 JSON；SillyTavern `regex_scripts` / `regexScripts`（`findRegex` / `replaceString` / `disabled` 等）；角色卡 `extensions.regex_scripts`；数组或 `rules` / `scripts` 包装；按文件默认开关状态导入，可随时手动调整。
  - 说明：SillyTavern 世界书的 `selectiveLogic` 多条件逻辑、分组/概率、`position` / `depth` 注入位置等高级语义不会完整模拟；预设中 `user` / `assistant` 示例条目不会注入系统提示词；`.charx` 不支持 ZIP64 或加密包。
- **示例素材**：`samples/characters/`（林深、苏晚、顾青崖 3 张角色卡）、`samples/presets/`（学术严谨、沉浸角色扮演）、`samples/worldbooks/`（云栖魔法学院、雾港赛博城），均可在界面里用「导入」按钮直接加载；`workflows/moss-real-api.json` 为脱敏后的 ComfyUI 示例工作流（正向提示词为中性占位文本，生成时会被当前请求覆盖），完整提示词请保存在本地 `workflows/*.local.json`（已被 `.gitignore` 排除）。
- **界面主题与缩放**：默认「极简 · 纸白」风格（白底黑字、细线分隔、扁平极简按钮），在「设置 → 主题」可切换 5 套风格：极简纸白 / 极简雾蓝 / 极简暖砂 / 极简夜墨（深色）/ 经典青绿；选择即时生效并持久化。窗口默认 1.15 倍缩放，可在同一页用滑块调整（85%–150%）。
- **Tavo 风格主界面**：主界面默认两栏布局——左侧会话栏（品牌栏、搜索、批量管理、新建对话、用当前角色新建、全部聊天/收藏/角色/文件夹筛选、会话行与角色头像、角色中心/图片创作/设置固定入口、本地数据状态），右侧聊天区（无顶栏、消息流与底部输入框）。右侧「对话设置」面板按需展开：宽屏为右侧栏、窄屏为浮层，包含当前角色、预设、世界书（全局启用）、会话记忆和插件侧栏动作；聊天区右上角可收起/展开该面板。输入框附近直接显示当前模型、聊天配图策略（关闭/仅剧情/自动/最多 4 张/固定 4 张）与当前工作流；低配置（API、节点映射、插件、主题、备份）统一进入全屏设置页。图片创作页默认只显示提示词、参考图、比例、数量、当前工作流和生成按钮；负向词、尺寸细节、Seed、步数、CFG、采样器、LoRA 收在可记忆展开状态的「高级参数与工作流设置」中。点击设置入口进入全屏设置页，左侧导航切换生图设置、模型与服务、角色、图片创作、工作流中心、预设、世界书、正则、记忆、插件、设置（含用户身份、主题、数据与备份）；设置搜索支持字段级定位（如“图片数”“语音”“备份”），会滚动到对应字段并短暂高亮；设置页顶部居中标题、左上角「返回」，有未保存修改时底部显示提示条。角色页为 3:4 封面卡片网格 + 详情弹窗；预设/世界书、插件为居中单列列表页（搜索 + 胶囊按钮 + 列表行/折叠详情）；设置与模型服务为分组卡片行。应用内快捷键保持精简；输入框 Enter 发送 / Shift+Enter 换行；模型选择、角色选择、会话设置、图片详情、快捷指令、配图确认、请求预览等弹窗支持 Esc 关闭、Tab 焦点循环与关闭后焦点恢复；反馈、改写、导出、开场白等弹窗支持 Esc 关闭。
- **启动与新建对话**：默认打开并恢复上一次会话（记住 `lastSessionId`）；没有任何会话时不会自动创建默认会话，而是显示角色选择起始页。首次启动没有角色卡时停在起始页，提供「新建角色卡 / 导入角色卡 / 管理角色卡」，并提示先配置聊天接口，不再一启动就弹出系统文件选择框。新建对话必须选择角色卡；没有角色卡时会自动跳到「设置 → 角色」并唤起导入角色卡文件选择；侧栏顶部提供「用当前角色新建对话」快捷入口；选择角色后如有多个开场白会弹出开场白选择。删除最后一个会话后会回到角色选择起始页。
- **聊天滚动**：AI 吐字时可以自由上下滑动，不会被强制拉回底部；滑回底部后恢复自动跟随，不在底部时右下角显示「回到底部」按钮。长会话默认只渲染最近 120 条可见消息，顶部显示「显示更早的 N 条消息」按钮，加载时保持当前阅读位置。
  - 模型与服务：聊天 API、模型设置、语音服务（朗读引擎 / 语音设置）；生图接口与参数在独立的「生图设置」页。
  - 用户身份：显示名称与头像颜色用于聊天气泡署名、侧栏头像和对话导出；「用户描述」会作为最高优先级固定块始终注入聊天（在角色锁之后、角色卡之前，与预设/世界书冲突时以用户身份为准），「用户外观标签」只用于首次生成你的角色外观档案种子（英文逗号标签；之后由每轮 AI 的 `<appearance>` 数据块更新档案并用于配图约束，不再直接拼进提示词）。
  - 正则：只作用于聊天中 AI 回复的显示，不修改原文、不发送给模型；支持启用/停用开关、标志位、错误提示、实时效果预览、导入 / 导出 JSON（兼容 SillyTavern `regex_scripts` 的 `findRegex` / `replaceString` / `disabled`，导入时严格遵循文件里的默认开关状态）。正则替换出的 `html` 代码块（如状态栏卡片）默认在隔离沙箱 iframe 中渲染显示，可在「设置 → 正则」用「渲染 html 代码块」开关关闭；预设列表行尾「…」菜单新增「设为默认」。
  - 首启与成本护栏：首次打开为三步「连接聊天模型 → 选择示例角色/导入/新建 → 第一句话」向导（内置本地示例角色，可跳过，数据目录/ComfyUI 后置）；统一 token 估算并标「估算，不是账单」，预设/世界书显示启用条目与估算 token，聊天发送前显示 token 预检并支持超预算阻止/确认；群设置新增「成本」页（含私聊用量、预算硬停与估算/真实来源标注）。生图设置可切换「世界书优先 / 软件规则」并显示真实规则预览与旧世界书冲突提示；群聊新建默认从已有角色卡多选成员（世界书自动识别可选并按来源分组），支持「让 TA 发张图」定向请求、发图频率档位、群聊 120 条窗口与系统消息预览过滤；小手机解锁直达资料/私聊/密语并记住解锁，成员便签进入 state 保存/备份，关键触摸热区 ≥44px；夜墨及五套主题对比度/字号基线、免责声明纸本样式已修正。
  - 导入规则：导入预设、世界书、正则时严格遵循文件里的默认开关状态（支持 `enabled` / `disable` / `disabled`），不会强制全部打开或全部关闭；SillyTavern 世界书对象格式与角色卡内置世界书均按条目原状态导入。
  - 记忆：会话长记忆（AI 总结）+ 全局长期记忆。会话长记忆可设置短记忆长度（最近 N 条原文发给模型，默认 50）、自动总结间隔（每 N 条可总结消息自动总结一次，0 = 仅手动）、长记忆 API（跟随会话或指定聊天接口），记忆策略为滚动摘要；全局记忆条目带独立开关，随每次对话注入系统提示词。
  - 插件与设置：Tavo 插件管理（安装 .tpg/.zip、启用/停用、按 manifest 自动渲染设置表单、卸载、更新）；数据目录（显示便携/系统用户目录模式、复制/打开文件夹、回退原因）、数据统计、导出全部数据备份（含图片与头像文件、不含接口密钥）和导入恢复备份（会保留本机已有接口密钥）。反馈/报错 ZIP 默认只包含版本、日志、接口名称/地址/模型/路径和最近报错，不包含当前对话文本与界面截图；需要时在反馈弹窗中手动勾选。
- **会话记忆（聊天页右下角）**：聊天页右下角有悬浮记忆按钮（有未总结消息时显示数字角标），点开为右侧记忆抽屉：可开关当前会话的长期记忆、查看统计（消息总数 / 短记忆条数 / 待总结）、查看并手动编辑长期记忆、点击「AI 总结」调用 AI 把早期对话整理成前情提要、保存修改，以及跳转记忆设置。长期记忆按会话保存，作为「长期记忆 · 前情提要」拼进系统提示词（角色/世界书之后、全局记忆之前）；只发送最近 N 条原文对话，更早的内容由摘要提供。
- **会话扩展菜单**：会话行右键或「⋯」按钮弹出菜单：置顶 / 取消置顶、改名、开始新聊天（沿用该会话的角色/模型/预设）、复制聊天、导出（Markdown / TXT / JSON）、删除。
- **工作流中心**：导入 ComfyUI API 格式工作流 JSON、分类管理、设为当前、自动识别正向/负向提示词、宽高、步数、CFG、采样器与 LoRA 节点（支持 rgthree Power Lora Loader 的多个 LoRA），支持手动修正映射与 LoRA 权重，并保留手动映射（重新打开/保存不会被自动识别覆盖）；支持 SDXL 的 `text_g` / `text_l` 提示词字段、KSamplerAdvanced 的 `noise_seed`、带自定义请求头的 ComfyUI 取图与进度查询。T30 起任意 API 格式工作流照收，未知节点/自定义加载器/模型/LoRA 原样保存与提交，不做 `/object_info` 预检或适配；自动识别不到提示词节点时可手动选择正/负向节点（全部节点支持按 ID/class_type/title 搜索），负向必须选择或显式勾选「此工作流没有负向节点」；正/负向输入字段可分别指定（`text` / `prompt` / `text_g` / `text_l` / `positive` / `negative` 等），高级映射折叠且非必填。
- **聊天内配图**：配置好生图接口后，AI 会在正文需要配图的段落之间插入一个 ` ```img ` 代码块（内容为 `{"title":"…","characters":["…"],"prompt":"…"}`），应用按块所在位置把图片卡片插入正文并自动生成（支持查看大图、保存、重画、失败重试、取消）。完整 img 块一出现就开始生图，不必等整条回复结束；回复被截断时已开始的配图仍会继续，已流式显示的正文/思考过程也不会因空回复或流错误被清空（开启「生图前先确认提示词」时仍等回复结束后确认）。在「设置 → 模型与服务 → 生图设置 → 聊天每轮配图数量」可选择自动（按篇幅和剧情，最多 6 张）/ 指定张数（1–12 张）/ 关闭；用户也可在消息里直接指定张数。T32 起出图提示词统一为英文逗号标签风格（Moss 自然语言模式已移除）；T34 起角色外观改由「角色外观档案」提供（见下条），旧的「世界书外观标签 / 用户外观标签」只用于首次生成档案种子，不再直接拼进提示词。T33 起 AI 会先判断本轮剧情阶段（日常 / 暧昧 / 亲密接触 / 进行中 / 事后 / 冲突战斗），可在 img 块附可选 `stage` 字段，并按阶段约束标签方向（日常/暧昧不写 NSFW、进行中写动作与身体/衣物/视角、事后不写进行中动作等）；所有阶段要求角色成年、prompt 只写英文逗号标签、角色名只进 `characters`；图片详情会记录最终「剧情阶段」。T35 起默认改为**世界书优先**（`settings.imageRuleSource='worldbook'`）：世界书负责内容/动作/词库/质量规则，软件只给新 `img` JSON、数量（仍按「聊天每轮配图数量」手动设置，固定 N 硬性、自动/仅剧情/最多 N 按原语义）、位置、`characters` 与 T34 外观档案约束，不再注入 T29 全局出图规则、T33 阶段规则、用户入画强制与旧外观前缀；`stage` 仅保留可选解析与本地阶段元数据。旧版 `<image>…</image>` 格式仅用于兼容历史消息；`imageRuleSource:'software'` 可回退旧 T29/T33 行为（暂未做 UI 开关）。每次生成随机 seed，重新生成时按版本分别保存各自的图片。**图片缓存**：已生成的图片按「提示词 + 负向词 + 尺寸 + 接口/工作流版本/模型 + 步数/CFG/采样器/LoRA」缓存并落盘，相同请求（包括重启后对账、失败重试）直接复用缓存不再调用生图服务；上次退出时未完成的聊天配图在启动时自动恢复排队，已完成的直接显示缓存；聊天里点「重画」或图片工作室点「重画（忽略缓存）」才会强制生成新图。清空图片历史会清理磁盘文件，并把聊天中引用的图片标为可重试。
- **角色外观档案（T34）**：按角色卡（persona）持久化的外观档案，跨会话保留。首次进入角色/会话时从已启用世界书的「角色外观 · 通用标签」和「用户外观标签」生成种子（旧 Moss 只补缺失字段）；之后每轮 AI 在回复最末尾输出一个 `<appearance>` 数据块（只填眼睛/脸型/头发/体型/衣服/配饰/特征，不是代码/HTML），只写本轮在场角色，稳定特征可省略沿用上一轮，衣服按剧情变化不强制每轮更新；无衣物/裸体必须写「衣服：无」，配图 prompt 禁止任何衣物/鞋袜/内衣标签，系统还会做保守后置清理（只有本图角色全部为 nude 才删衣物标签并补 `nude female/male`，混合或未知角色不误删）。聊天输入框上方有默认折叠的「角色外观」小条，显示当前在场角色字段（无衣物显示「无衣物 · 禁止加衣物」），每轮回复完成/切换角色或会话自动折叠；不在场角色不显示。旧固定外观前缀不再由 App 拼接；配图、流式提前生图、补图、重试/改词重画、任务改词重跑与图片重画均按档案约束；图片详情在有记录时显示「角色外观」。T35 起档案只负责当前在场角色长相/衣服，不参与动作/格式/张数；worldbook 模式下继续保留。实现见 `改动记录/2026-12-23 T34-角色外观档案.md`。
- **AI 出图规则（全局）**：设置 → 生图设置 → 「AI 出图规则（全局）」折叠区可配置聊天配图/自动补图时 AI 的提示词规则：标签数范围 5~200（沿用 `minWords`/`maxWords` 字段名，语义为英文标签数）、禁止 img 堆叠、沿用前文风格、不重复固定外貌、允许可选字段（negativePrompt/width/height/seed）以及最多 600 字补充规则；支持用当前未保存设置预览最终规则文本、一键恢复默认。默认配置为标签风格；只影响聊天配图和补图，图片工作室手动提示词与 AI 改写不受影响。T33 起默认附带剧情阶段规则（AI 先按本轮正文判断阶段，再按阶段必须/禁止方向选词，img 块可加可选 `stage`）；主配图/补图指令支持 `storyStagesEnabled:false` 关闭阶段规则，关闭后输出与 T32 一致。T35 起默认 `imageRuleSource:'worldbook'` 不再注入本规则与 T33 阶段规则，仅在 `imageRuleSource:'software'` 回退时生效（设置与代码保留）。
- **图片工作室 / 生图接口**：支持 OpenAI 兼容生图、中转站 `/v1/images/generations`（返回 b64 或图片 URL 均可）、Gemini 原生生图（`/v1beta/models/{模型}:generateContent`，自动换算宽高比并在不支持 imageConfig 时降级重试）、NovelAI / NAI（`/ai/generate-image`，Bearer 密钥，自动解析返回的 zip 压缩包，支持 NAI Diffusion 4.5 / 4 / 3 等模型与 v4 提示词结构）、ComfyUI、SD WebUI、自定义 HTTP 接口；生图任务队列（排队/生成中/完成/失败/取消）、进度提示、失败重试、任务历史、图片详情页（提示词、尺寸、接口、模型、工作流等参数回溯）；图片工作室提供「重画（忽略缓存）」按钮。缓存键包含提示词、负向词、尺寸、接口、工作流版本、模型、步数/CFG/采样器/LoRA 等参数；清空图片历史时会同步清理磁盘图片并把聊天中引用到的图片标为可重试，不再卡在排队。图片文件保存在用户数据目录 `images/` 下，`state.json` 只记录文件名。
- **群聊小手机**：群成员右侧抽屉（资料 / 相册 / 动态 / 私聊 / 密语）；手动一键批量生成成员头像（头像提示词由成员绑定的聊天模型生成，图片落盘 data/avatars/group-*.png）；群成员可在回复中用 ```img 发送图片，群消息显示图片卡片并可点击查看大图；支持用户与单个成员私聊（独立线程、未读、停止、清空、公开到群），以及 AI 成员之间用 `<<whisper to="成员名">>内容<</whisper>>` 说悄悄话（群主可在密语页查看并公开/泄露到群）；私聊与密语不进入群公开记录/导演/摘要，私聊用量单列并计入群用量。
- **语音**：朗读 AI 回复（Windows 系统语音，语速可调，可开启自动朗读）。当前版本不包含语音输入/语音识别功能。
- **聊天接口**：OpenAI 兼容接口、Anthropic、Google Gemini、Ollama。Ollama 会传递最大输出长度（`num_predict`）；Anthropic 会自动合并连续同角色消息并处理开场白导致的 assistant 开头。
- **插件（Tavo 兼容）**：设置 → 插件可安装 `.tpg` / `.zip` 插件包（根目录或单一嵌套目录带 `manifest.json`，兼容 specVersion 1/2），支持启用/停用、卸载、按 `contributes.settings.schema` 自动渲染设置表单（switch/select/slider/text/textarea/info/divider/break/list）、读取插件多语言资源与封面。运行时为每个插件提供作用域内的 `tavo` 门面（entry.js 与 HTML 片段共享）：`plugin.config`、`plugin.i18n`、`plugin.on/onInputAction/onSidebarAction/onLastMessageAction`、`chat.current/update`、`message.find/get/count/current/append/update/delete/variant.*`、`input.*`、`generate`、`image.generate`、`tts.*`、`memory.*`、`character/persona/preset/lorebook/regex` 读写、`file.save/load/delete/exists/url/list/import/export`（按插件隔离的 chat/global 沙盒）、`variable.*` 与 `tavo.get/set/update/unset`（global/chat/character/message 作用域）、`utils.toast/openUrl/select/ask/preview/export`、`app.version`、`vector.collection`（空实现降级）。支持 HTML 片段挂载点 `/chat/head/*`、`/chat/body/start|end`、`/messages/*`，输入框插件动作菜单、侧栏插件动作、最后一条消息动作，以及 `chat:opened/closed/updated`、`message:added/updated/deleted/changed`、`input:beforeSend/afterSend`、`generation:prepare/success/error/cancelled` 钩子；消息正文容器带 `.tav-bubble-content-body` 等 Tavo 兼容类。已实测可加载 iFruit OS 2.10.0、Saber Phone 5.6.5、ComfyUI Connector 7.1.33、Tavo 对话增强 1.0.0、文档解析器 1.0.2（text/markdown/csv/json/pdf/docx/xlsx/pptx 文件处理器可作为附件解析来源，启用对应开关后生效）。
- **本地优先**：API 密钥由 Windows Electron safeStorage 加密后保存在本机；聊天记录、角色、工作流和图片历史保存在本机用户数据目录。仅允许运行一个应用实例；生成过程中会定时保存当前进度；状态文件损坏时会先备份为 `state.json.corrupt-*.bak` 再提示，不会直接覆盖。导出反馈/报错 ZIP 时默认不附带当前对话文本与界面截图，需要时由用户手动勾选。
- **便携数据目录与首次启动**：数据根目录优先级为 `MINGLE_USER_DATA_DIR` > 打包版 `Mingle AI.exe` 所在目录的 `data/`（仅可写且非 Program Files / Windows / AppData\Local\Programs 等系统/安装目录）> Electron 默认 AppData 用户目录；开发模式默认 AppData。启动时自动创建 `images/`、`avatars/`、`backups/`、`plugins/`、`plugin-data/`、`logs/`、`cache/`（`state.json` 在首次保存时创建）。便携/环境变量目录会把 Chromium 会话缓存放到 `data/cache/`；回退 AppData 时保持 Electron 默认会话数据位置，避免已有用户的 localStorage 草稿/偏好丢失。写入失败会回退 AppData 并在「设置 → 设置 → 数据目录」显示原因。便携目录首次启动且目标没有 `state.json`、旧 `%APPDATA%/mingle-ai-desktop` 有数据时，会弹窗询问是否复制旧数据（`state.json`、`images/`、`avatars/`、`backups/`、`plugins/`、`plugin-data/`、`plugins-registry.json`、`plugin-vars.json`、`window-state.json`，存在才复制；旧目录保留）。首次启动没有接口时会显示轻量卡片：当前数据目录、ComfyUI 检测状态（探测 `http://127.0.0.1:8188/8189/8190` 的 `/system_stats`，短超时）、「重新检测」「使用自定义地址」「稍后设置」；检测成功且没有 ComfyUI 接口时自动创建「ComfyUI 本地」接口，不扫描磁盘、不自动启动 ComfyUI、不预检节点/模型、不覆盖已有接口。点「稍后设置」可正常进入应用并写入 `settings.firstRunDone=true`。safeStorage 密钥绑定 Windows 用户/机器，换电脑或换用户后可能需要重新填写 API Key。

首次使用
--------

1. 首次启动如果没有角色卡，会停在聊天起始页；可以点击「新建角色卡」直接创建，或导入 PNG / JSON 角色卡，也可以进入「管理角色卡」查看和编辑已有角色。
2. 选中角色卡后即可开始对话（默认恢复上一次会话；不会自动创建空白会话）。如果还没有配置聊天接口，起始页与聊天页都会显示「配置聊天接口」引导；到右侧「聊天 API」或「模型与服务」添加聊天服务商并填写 API 地址、模型和密钥（可点“获取模型列表”），推荐使用「保存并测试」，测试通过后自动保存。Ollama 需要先在本机运行服务。
3. 图片创作需要另行添加生图接口；ComfyUI 先在「工作流中心」导入工作流并设为当前，再在图片工作室生成。
4. 朗读使用 Windows 系统语音，可在「模型与服务 → 语音服务」调整语速和自动朗读；当前版本不提供语音输入。

Windows 版本
------------

- 目标平台：Windows 10/11 x64。
- 当前可用便携包：`release-package/Mingle AI-0.1.0-win.zip`。解压后运行 `Mingle AI.exe`。
- ZIP 中的程序未配置代码签名，Windows 可能显示发布者未知提示。
- 插件在「设置 → 插件」中安装和管理，支持 Tavo 的 `.tpg` / `.zip` 插件包；插件文件保存在用户数据目录的 `plugins/` 下，插件沙盒文件保存在 `plugin-data/` 下。插件代码与宿主页面同权限运行，请只安装可信来源的插件。

安全与发布
----------

- 仓库只跟踪源码、文档、示例素材、测试脚本和脱敏后的示例工作流；`release-package/`、`dist/`、安装包、`node_modules/`、用户数据、API 密钥以及 `workflows/*.local.json` / `*.private.json` 等本地敏感变体已由 `.gitignore` 排除。
- 不要把别人提供的 EXE / ZIP 合并进仓库或转存为 Release；发布包只从本仓库可信提交/标签自行构建，并在 GitHub Releases 中提供。
- 当前程序未做代码签名，Windows 可能提示发布者未知；详细的安全边界、协作建议和漏洞反馈方式见 [SECURITY.md](SECURITY.md)。

AI 协作
-------

给其他 AI 编码助手的项目约定、常用命令、安全边界、隔离测试方式和任务模板见 `AGENTS.md`；Claude Code 可直接读取 `CLAUDE.md`。多 Agent 并行时请让每个 Agent 负责互不重叠的文件范围，并在合并前统一跑测试与审查 diff。

开发运行
--------

需要 Node.js 22.12 或更新版本。

> 注意：项目必须放在普通可写目录（例如 `E:\codex\chat-app`）。不要放在带沙箱 ACL（低完整性级别 + 拒绝写入）的目录，否则 Electron 程序会一启动就退出。

开发或测试时可以用环境变量 `MINGLE_USER_DATA_DIR` 指定独立的数据目录（插件、状态、图片都会写到该目录），避免影响正式数据。该变量的优先级高于便携目录与 AppData；设置页会显示实际使用的目录与模式。

### 测试与主要模块

```powershell
npm test                 # 40 个脚本全部通过：聊天配图、模型、提示词、导入兼容、appCore、sessionModel、chatMeta、imagePresets、texttools、providerUrl、workflows-extra、workflow-open、security、role-guard、content-pack、worldinfo-extra、prompt-slots、prompt-budget、structured-memory、image-rule、data-root、user-identity、story-state、appearance-archive、worldbook-image、dev-tools、group-core、group-director、group-prompt、group-media、group-private、group-runner、group-modes、group-qq、group-settings、group-ui、first-run、theme-contrast、token-estimate
npm run test:data-root   # 16 项数据目录/迁移/ComfyUI 探测纯逻辑测试（无 Electron）
npm run test:story-state # 27 项剧情阶段判断/规则/解析测试（无 Electron）
npm run test:appearance-archive # 36 项角色外观档案（种子/解析/合并/约束/无衣物清理）测试（无 Electron）
npm run test:worldbook-image # 18 项世界书优先生图（默认/归一/新格式/数量/位置/characters/档案约束/software 回退/接线）测试（无 Electron）
npm run test:dev-tools   # 14 项调试工具纯逻辑（参数/state 摘要/提示词验收/测试数据准备；无 Electron）
npm run test:workflows   # 1 项 ComfyUI 工作流解析测试
npm run build            # 生产构建
```

调试与开发工具（详见 `scripts/dev-cdp.md`）：

```powershell
node scripts/prepare-test-data.mjs --out <测试数据目录> --worldbook <v2世界书> --worldbooks only
node scripts/dev-cdp.mjs launch --data <测试数据目录> --minimized
node scripts/dev-cdp.mjs send --prompt "继续" --wait --until prompt
node scripts/dev-cdp.mjs prompts --last 5
node scripts/dev-cdp.mjs close

npm run dev:app -- --data <测试数据目录>   # Vite + Electron，React/CSS 热更新
```

主要前端模块：`src/App.jsx`（主状态、聊天流程与页面编排）、`src/appCore.js`（纯工具/默认值）、`src/CharacterStartScreen.jsx`、`src/ImageStudio.jsx`、`src/AppDialogs.jsx`、`src/settings.jsx`、`src/dialogs.jsx`、`src/modalA11y.js`、`src/pluginRuntime.js` 等。更细的拆分计划与并行任务见 `AGENTS.md`、`TASKS.md` 和 `改动记录/`。

```powershell
npm install
npm run build
npm start
```

生成 Windows x64 便携 ZIP 并生成校验值：

```powershell
npm run dist:zip          # vite build + electron-builder --win zip --publish never
npm run release:checksum  # 生成 release-package/SHA256SUMS.txt（ZIP 与 exe 的 SHA-256）
```

发布到 GitHub Releases 时，请附上 `SHA256SUMS.txt` 中的校验值，并只上传自己从可信提交构建的包。

## 下一步目标

- **T30 开放工作流导入 + 提示词节点手动映射**（已完成，待主 Agent 验收合并）：任意 ComfyUI API 工作流照收、未知节点原样透传；不预检、不做节点/模型/LoRA 适配；自动识别不到提示词加载器时，手动选择正向/负向节点，支持自定义输入字段与大工作流搜索。实现见 `改动记录/2026-12-23 T30-开放工作流导入.md`。
- **T31 便携数据目录 + 首次启动 ComfyUI 检测**（已实现，等待主 Agent 验收合并）：打包版数据默认放在解压目录 `data/`（不可写或位于系统/安装目录则回退 AppData）；首次启动可迁移旧数据并探测本机 ComfyUI 服务；不扫描磁盘、不自动启动 ComfyUI。实现见 `改动记录/2026-12-23 T31-便携数据目录与首次启动.md`。
- **T32 标签化出图与用户身份**（已实现，等待主 Agent 验收合并）：移除 Moss 自然语言出图模式，统一英文逗号标签；新增用户描述（聊天最高优先级固定注入）与用户外观标签（生图 synthetic user，characters 含用户并按顺序拼 tags 前缀）。实现见 `改动记录/2026-12-23 T32-标签化出图与用户身份.md`。
- **T33 剧情阶段自动判断 + 生图提示词用词约束**（已实现，待主 Agent 验收与真实模型测试）：新增 6 阶段本地检测与 AI/本地冲突合并；主配图/补图指令按阶段约束标签方向，img 块支持可选 `stage`；App 将最终阶段写入图片块、任务、图片元数据与图片详情。实现见 `改动记录/2026-12-23 T33-剧情阶段与用词约束.md`。
- **T34 角色外观档案**（已实现，待主 Agent 验收与真实模型测试）：新增 `src/appearanceArchive.js`；每轮 AI 输出 `<appearance>` 字段块（只写在场角色、稳定特征可沿用、衣服按剧情不强制、无衣物必须写「衣服：无」）；档案按 persona 持久化、跨会话保留；旧固定外观前缀停用，配图/补图/重试/改词重画按档案约束并做保守无衣物后置清理；输入框上方新增可折叠「角色外观」小条。实现见 `改动记录/2026-12-23 T34-角色外观档案.md`。
- **T35 世界书优先生图模式**（已实现，待主 Agent 验收与真实模型测试）：新增 `settings.imageRuleSource`（默认 `worldbook`，非法回退 worldbook，`software` 回退旧 T29/T33 行为）；worldbook 模式只给新 `img` JSON、数量（沿用 `chatImageCount`）、位置、`characters` 与 T34 外观档案约束，不再注入 T29 全局规则/T33 阶段规则/用户入画强制/旧外观前缀；保留写实锁定、新格式解析、旧 `<image>` 兼容、T33 可选 `stage` 与阶段元数据、T34 档案与 nude 清理。实现见 `改动记录/2026-12-24 T35-世界书优先生图.md`。

详细规格与写入范围见 `改动记录/2026-12-23 T30-T31-下一步目标.md`，领取状态见 `TASKS.md`。
