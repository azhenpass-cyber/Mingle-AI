import assert from 'node:assert/strict';
import fs from 'node:fs';

/**
 * 群聊界面源码检查（不启动 Electron、不调用真实接口、不写用户数据）。
 * 覆盖：G05 群聊界面、G06 模式面板、G07 QQ 互动；
 * 以及「单张角色卡 + 自动识别角色」建群与界面简洁化（成员/消息操作收纳、设置分页、停止按钮按需出现）。
 */

const read = (relativePath) => fs.readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8');
const ui = read('src/GroupChat.jsx');
const css = read('src/groupChat.css');
const modesPanel = read('src/GroupChatModesPanel.jsx');
const modesCss = read('src/groupChatModes.css');
const interactions = read('src/GroupChatInteractions.jsx');
const interactionCss = read('src/groupChatInteractions.css');
const core = read('src/groupChatCore.js');
const app = read('src/App.jsx');
const main = read('src/main.jsx');
const drawer = read('src/GroupMemberDrawer.jsx');
const drawerCss = read('src/groupMemberDrawer.css');
const costPanel = read('src/GroupCostPanel.jsx');
const costCss = read('src/groupCost.css');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    console.error(`FAIL  ${name}`);
    throw error;
  }
}

test('GroupChat：侧边栏群聊分组入口/空状态/新建按钮', () => {
  assert.match(ui, /export function GroupSidebarSection/);
  assert.match(ui, /还没有群聊/);
  assert.match(ui, /新建群聊/);
  assert.match(ui, /group-side-unread/);
  assert.match(ui, /group-side-preview/);
});

test('GroupChat：使用 G01 core 的建群/消息/@ 解析与自动识别，不重复实现数据层', () => {
  assert.match(ui, /from '\.\/groupChatCore\.js'/);
  assert.ok(ui.includes('createGroup('));
  assert.ok(ui.includes('appendMessage('));
  assert.ok(ui.includes('normalizeGroupChat('));
  assert.ok(ui.includes('parseMentions('));
  assert.ok(ui.includes('deleteGroup('));
  // 自动识别复用后端导出的纯函数（内部用 collectCharacterAppearances 过滤 isUser）
  assert.ok(ui.includes('detectGroupCharacters'));
  assert.ok(core.includes('export function detectGroupCharacters'));
  assert.ok(core.includes('collectCharacterAppearances'));
  assert.ok(core.includes('isUser'));
});

test('T38 成员来源：默认从已有角色卡选择，世界书自动识别可选，共享设定卡不自动成为成员', () => {
  assert.ok(ui.includes('function detectCharactersInScope'));
  assert.ok(ui.includes('detectGroupCharactersGrouped'));
  assert.ok(ui.includes('resolveDetectionWorldBooks'));
  assert.ok(ui.includes('resolvePersonaWorldBookIds'));
  assert.ok(ui.includes('createPersonaMemberInput'));
  assert.ok(core.includes('export function detectGroupCharactersGrouped'));
  assert.ok(core.includes('export function resolveDetectionWorldBooks'));
  assert.ok(core.includes('export function createPersonaMemberInput'));
  for (const label of ['成员来源', '从已有角色卡选择', '从世界书自动识别', '群设定卡/主持卡（可选）', '不会自动成为成员']) {
    assert.ok(ui.includes(label), `缺少成员来源文案：${label}`);
  }
  // 默认 persona 来源；新建不默认第一张卡、不静默全选
  assert.ok(ui.includes("memberSource: 'persona'"));
  assert.ok(ui.includes('function changeMemberSource'));
  assert.ok(ui.includes('GROUP_MEMBER_SOURCE_MODES'));
  assert.ok(ui.includes("sharedPersonaId: '',"));
  assert.ok(ui.includes('rows: [],'));
  assert.ok(ui.includes('selectAll: false'));
  assert.ok(ui.includes('selected: previous ? previous.selected !== false : selectAll === true'));
  // 自动识别扫描范围：默认只扫所选角色卡关联世界书 + 显式“扫描全部已启用世界书”开关
  assert.ok(ui.includes('scanAllWorldBooks'));
  assert.ok(ui.includes('扫描全部已启用世界书'));
  assert.ok(ui.includes('默认只扫描所选角色卡关联/自带的世界书'));
  assert.ok(ui.includes('function toggleScanAllWorldBooks'));
  // 识别结果按世界书分组显示来源
  for (const marker of ['识别来源（按世界书分组）', 'group-detect-groups', 'group-detect-group', 'row.sources.map((item) => item.name)', '来源：']) {
    assert.ok(ui.includes(marker), `缺少来源展示：${marker}`);
  }
  assert.ok(ui.includes('sources: Array.isArray(character.sources) ? character.sources : []'));
  // 角色卡多选成员
  assert.ok(ui.includes('group-persona-picker'));
  assert.ok(ui.includes('group-persona-pick'));
  assert.ok(ui.includes('togglePersonaMember'));
  assert.ok(ui.includes('personaRowFor'));
  assert.ok(ui.includes('resolvePersonaWorldBookIds(persona, worldBooks)'));
  assert.ok(ui.includes('personaId: row.personaId'));
  assert.ok(ui.includes("source: 'persona'"));
  assert.ok(ui.includes('autoDetected: false'));
  // 世界书自动识别成员（共享设定卡可选，personaId 可空）
  assert.ok(ui.includes('personaId: sharedPersonaId || \'\''));
  assert.ok(ui.includes("source: 'worldbook'"));
  assert.ok(ui.includes('autoDetected: true'));
  assert.ok(ui.includes("personaName: ''"));
  assert.ok(ui.includes('worldBookIds'));
  // 保存不再强制共享角色卡/至少勾选自动识别角色
  assert.equal(ui.includes('if (sharedMode && !sharedPersonaId)'), false);
  assert.equal(ui.includes('至少勾选 1 位自动识别的角色作为 AI 成员'), false);
  assert.ok(ui.includes('if (sharedPersonaId && !sharedPersona)'));
  assert.ok(ui.includes('至少选择 1 位成员'));
  assert.ok(ui.includes('singleRoleCard: draft.singleRoleCard === true'));
  assert.ok(ui.includes('nextSettings.singleRoleCard = draft.singleRoleCard === true'));
  assert.ok(ui.includes('settings: { ...(draft.settings || {}), singleRoleCard: draft.singleRoleCard === true }'));
  // 空状态与技术文案改成普通用户能懂的提示 + 手动从角色卡添加入口
  assert.ok(ui.includes('先选成员：可直接选已有角色卡，也可让软件从世界书识别'));
  assert.ok(ui.includes('手动从角色卡添加'));
  assert.ok(ui.includes('没有从已扫描的世界书里识别到带外观/资料的角色'));
  assert.equal(ui.includes('群成员只能来自角色卡与自动识别角色'), false);
  assert.equal(ui.includes('群成员只能来自角色卡/自动识别角色，不能添加真人'), false);
  // 每个成员可单独选接口/模型，并保留启用/静音（收进更多设置）
  for (const label of ['接口', '模型', '启用', '静音（不主动发言）', '更多设置', '保留成员', '接口已删除']) {
    assert.ok(ui.includes(label), `缺少界面文案：${label}`);
  }
  assert.match(ui, /provider\.type === 'chat'/);
  // @ 候选与共享卡模式：T38 persona 群即使选了群设定卡仍显示成员各自角色卡
  assert.ok(ui.includes('sharedCardMode'));
  assert.ok(ui.includes('...(sharedCardMode ? [] : [member.personaName, persona?.name])'));
  assert.ok(ui.includes('const cardName = !sharedCardMode && persona?.name'));
  assert.ok(ui.includes('const showRoleCard = Boolean(persona?.name)'));
  assert.ok(ui.includes('&& !sharedCardMode'));
  assert.ok(ui.includes("&& member?.autoDetected !== true"));
  assert.ok(ui.includes('const showRoleCard = Boolean(persona)'));
  assert.ok(ui.includes("&& member.autoDetected !== true"));
  assert.ok(ui.includes('{showRoleCard ? <span className="group-msg-rolecard">'));
  // 不再逐个成员选角色卡/添加成员行（T38 改为角色卡多选候选）
  assert.equal(ui.includes('addRow'), false);
  assert.equal(ui.includes('UserPlus'), false);
  assert.equal(ui.includes('群名片'), false);
  assert.equal(ui.includes('至少选择 1 个角色卡'), false);
});

test('T38 成员接口/模型：模型列表+手输、批量应用/复制上一成员、备用接口入口与保存摘要', () => {
  // 模型：datalist 列表 + 手输 + 刷新；不把 baseUrl/apiKey 写进组件
  assert.ok(ui.includes('listModels'));
  assert.ok(ui.includes('datalist'));
  assert.ok(ui.includes('group-model-options-'));
  assert.ok(ui.includes('刷新模型列表'));
  assert.ok(ui.includes('正在获取模型列表…'));
  assert.equal(/apiKey|baseUrl|Authorization/.test(ui), false);
  // 备用接口/模型入口（收在成员更多设置）
  for (const label of ['备用接口（可选）', '备用模型（可选）', '不使用备用接口', '备用接口已删除', '备用模型（可选）']) {
    assert.ok(ui.includes(label), `缺少备用接口文案：${label}`);
  }
  assert.ok(ui.includes('fallbackProviderId'));
  assert.ok(ui.includes('fallbackModel'));
  assert.ok(ui.includes('changeFallbackProvider'));
  // 批量/复制
  for (const label of ['应用到所有成员', '复制上一成员配置']) {
    assert.ok(ui.includes(label), `缺少批量配置文案：${label}`);
  }
  assert.ok(ui.includes('function applyRowToAll'));
  assert.ok(ui.includes('function copyPreviousRow'));
  // 保存前摘要
  assert.ok(ui.includes('summarizeGroupDraft'));
  assert.ok(ui.includes('saveSummary.text'));
  assert.ok(ui.includes('group-editor-summary'));
  assert.ok(core.includes('将创建'));
  assert.ok(core.includes('每轮最多'));
  assert.ok(core.includes('export function summarizeGroupDraft'));
  // CSS
  for (const sel of [
    '.group-source-switch', '.group-source-option', '.group-persona-picker', '.group-persona-pick',
    '.group-detect-scope', '.group-detect-groups', '.group-detect-group', '.group-member-edit-actions',
    '.group-editor-summary', '.group-model-refresh-btn',
  ]) {
    assert.ok(css.includes(sel), `缺少样式：${sel}`);
  }
});

test('旧群编辑兼容：共享角色卡可重选识别，保留接口/模型；旧多角色卡群保持原成员', () => {
  assert.ok(ui.includes('legacyGroup'));
  assert.ok(ui.includes('这是旧版多角色卡群'));
  assert.ok(ui.includes('bindingFromRows'));
  assert.ok(ui.includes('重新识别'));
  assert.ok(ui.includes('existingOnly: true'));
  assert.ok(ui.includes('existingOnly: true'));
  assert.ok(ui.includes('personaId: sharedPersonaId'));
  // 旧共享卡/自动识别群初始仍扫描全部已启用世界书并保留既有成员
  assert.ok(ui.includes('const scanAllWorldBooks = true;'));
  assert.ok(ui.includes('detectedRowsFor({'));
  assert.ok(ui.includes('selected: row.selected !== false'));
  // 旧群保存时保留原成员字段与角色卡
  assert.ok(ui.includes('const source = row.source || {}'));
  assert.ok(ui.includes('personaName: rowPersona.name || row.personaName || source.personaName'));
  // 旧成员 worldBookIds / 备用接口在 rowFromMember 保留
  assert.ok(ui.includes('worldBookIds: Array.isArray(member?.worldBookIds) ? member.worldBookIds : []'));
  assert.ok(ui.includes("fallbackProviderId: member?.fallbackProviderId || ''"));
});

test('GroupChat：G04 执行器通过 props 接入，支持停止与单成员重试', () => {
  assert.ok(ui.includes('runBurst'));
  assert.ok(ui.includes('cancelBurst'));
  assert.ok(ui.includes('onlyMemberId'));
  assert.ok(ui.includes('failedMessageId'));
  assert.ok(ui.includes('停止本轮'));
  assert.ok(ui.includes('role="alert"'));
});

test('GroupChat：群主发送时先把用户消息写入群，再由执行器生成，不伪造 AI 回复', () => {
  assert.ok(ui.includes("senderType: 'user'"));
  assert.ok(ui.includes("senderId: 'user'"));
  assert.ok(ui.includes('triggerMessage'));
  assert.ok(ui.includes('消息已保存；群聊执行器尚未接入'));
  // 群聊界面不直接调用单聊 IPC，也不读取/展示任何密钥字段
  assert.equal(/window\.mingle\.startChat/.test(ui), false);
  assert.equal(/apiKey|baseUrl|Authorization/.test(ui), false);
});

test('简洁化·顶部栏：只保留群名/成员数/群设置/成员面板开关，公告收成细条', () => {
  const headerMatch = ui.match(/<header className="group-chat-head">([\s\S]*?)<\/header>/);
  assert.ok(headerMatch, '缺少群聊顶部栏');
  const header = headerMatch[1];
  assert.equal((header.match(/group-head-btn/g) || []).length, 2, '顶部只应有成员开关和群设置两个按钮');
  assert.ok(header.includes('group-members-toggle'));
  assert.ok(header.includes('群设置'));
  assert.ok(header.includes('位成员'));
  assert.equal(header.includes('群公告'), false);
  assert.equal(header.includes('group-send-btn'), false);
  // 公告收成可展开细条，G07 公告面板仍可用
  assert.ok(ui.includes('group-announcement-bar'));
  assert.ok(ui.includes('group-announcement-toggle'));
  assert.ok(ui.includes('group-announcement-preview'));
  assert.ok(ui.includes('<GroupAnnouncementPanel'));
  assert.ok(ui.includes('onSaveAnnouncement={handleSaveAnnouncement}'));
  assert.ok(ui.includes('panelId="group-announcement-panel"'));
  assert.match(css, /\.group-announcement-bar/);
  assert.match(css, /\.group-announcement-toggle/);
});

test('简洁化·成员栏：默认收起、可滑出/抽屉；成员操作收进“…”菜单', () => {
  assert.ok(ui.includes('const [membersOpen, setMembersOpen] = useState(false)'));
  assert.ok(ui.includes('group-members-scrim'));
  assert.ok(ui.includes('aria-controls="group-members-panel"'));
  assert.ok(ui.includes('编辑群与成员'));
  // 成员行使用 menu 模式；旧的内联按钮模式仍保留兼容
  assert.match(ui, /<GroupMemberActions[\s\S]*?showPat[\s\S]*?menu[\s\S]*?onToggleMute=\{handleToggleMemberMute\}/);
  assert.ok(ui.includes('onKick={handleKickMember}'));
  assert.ok(ui.includes('onPat={handlePatMember}'));
  assert.ok(interactions.includes('menu = false'));
  assert.ok(interactions.includes('gqi-member-menu'));
  assert.ok(interactions.includes('gqi-menu-pop'));
  assert.ok(interactions.includes('gqi-menu-item'));
  assert.ok(interactions.includes('useMenuDismiss'));
  assert.ok(interactions.includes('aria-haspopup="menu"'));
  assert.ok(interactions.includes("role=\"menuitem\""));
  assert.match(interactionCss, /\.gqi-menu-pop/);
  assert.match(interactionCss, /\.gqi-menu-item/);
  assert.match(interactionCss, /\.gqi-member-menu/);
  // 面板默认隐藏（不再常驻占宽度），打开才显示
  assert.match(css, /\.group-members-panel\{[\s\S]*?display:none/);
  assert.match(css, /\.group-members-panel\.is-open\{display:flex\}/);
  assert.match(css, /\.group-members-scrim/);
});

test('简洁化·消息操作：默认不常驻，悬停/聚焦出现“…”菜单，保留回复/置顶/撤回/删除', () => {
  assert.equal((ui.match(/<GroupMessageActions/g) || []).length, 3, '系统/用户/AI 消息都应接菜单');
  assert.ok(ui.includes('gqi-menu-trigger') || interactions.includes('gqi-menu-trigger'));
  assert.ok(interactions.includes('gqi-msg-menu'));
  // 消息操作默认隐藏，悬停/聚焦或触屏时出现
  assert.match(interactionCss, /\.group-g07-msg-tools\s*\{[^}]*opacity:\s*0/);
  assert.match(interactionCss, /\.group-msg:hover \.group-g07-msg-tools/);
  assert.match(interactionCss, /\.group-msg:focus-within \.group-g07-msg-tools/);
  assert.match(interactionCss, /\.group-g07-system-tools\s*\{[^}]*opacity:\s*0/);
  assert.match(interactionCss, /@media \(hover: none\)/);
  // 四个动作仍在菜单里
  for (const label of ['回复', '置顶', '取消置顶', '撤回', '删除']) {
    assert.ok(interactions.includes(`label: '${label}'`) || interactions.includes(`'${label}'`), `缺少消息动作：${label}`);
  }
  // 菜单打开/关闭的键盘与外部点击处理
  assert.ok(interactions.includes("event.key !== 'Escape'"));
  assert.ok(interactions.includes("document.addEventListener('mousedown'"));
});

test('简洁化·停止按钮只在生成时出现；群设置分「基础 / 互动 / 高级」', () => {
  // 聊天页：生成中才把发送按钮换成停止
  assert.ok(ui.includes('{activeBusy ? ('));
  assert.ok(ui.includes('group-send-btn stop'));
  // 设置面板：仅 running/stopping 时渲染停止按钮；空闲不显示“当前没有进行中的 AI 讨论”
  assert.ok(modesPanel.includes('running === true || stopping === true'));
  assert.ok(modesPanel.includes('showStop ? ('));
  assert.ok(modesPanel.includes('停止本轮'));
  assert.equal(modesPanel.includes('当前没有进行中的 AI 讨论'), false);
  // 设置分页
  assert.ok(ui.includes('EDITOR_TABS'));
  for (const label of ['基础', '互动', '高级']) {
    assert.ok(ui.includes(`label: '${label}'`), `缺少设置页签：${label}`);
  }
  assert.ok(ui.includes('role="tablist"'));
  assert.ok(ui.includes('role="tab"'));
  assert.ok(ui.includes('role="tabpanel"'));
  assert.ok(ui.includes('part="interaction"'));
  assert.ok(ui.includes('part="advanced"'));
  assert.ok(modesPanel.includes("part !== 'interaction'"));
  assert.ok(modesPanel.includes("part !== 'advanced'"));
  assert.ok(modesPanel.includes('part = \'all\''));
  // 高级项（上限/上下文/字数）只在高级页签出现
  assert.ok(modesPanel.includes('最大连续 AI 发言'));
  assert.ok(modesPanel.includes('单轮发言总上限'));
  assert.ok(modesPanel.includes('成员可见最近消息数'));
  assert.ok(modesPanel.includes('单条回复字数上限'));
  assert.match(css, /\.group-editor-tabs/);
  assert.match(css, /\.group-editor-tab/);
  assert.match(css, /\.group-rolecard-field/);
  assert.match(css, /\.group-member-edit-toolbar/);
  assert.match(css, /\.group-member-pick/);
  assert.match(css, /\.group-member-edit-tag/);
  assert.match(css, /\.group-detect-note/);
});

test('GroupChat：@ 自动补全、键盘选择、流式/错误/重试/停止与成员状态', () => {
  assert.match(ui, /detectMentionRange/);
  assert.match(ui, /group-mention-menu/);
  assert.match(ui, /role="option"/);
  assert.match(ui, /ArrowDown/);
  assert.match(ui, /group-stream-cursor/);
  assert.match(ui, /正在输入…/);
  assert.match(ui, /思考中/);
  assert.match(ui, /已静音/);
  assert.match(ui, /已停用/);
  assert.match(ui, /handleRetryMessage/);
});

test('GroupChat：无 provider / 无成员 / 无 runner 均有明确提示和配置入口', () => {
  assert.ok(ui.includes('还没有可用的聊天接口'));
  assert.ok(ui.includes('配置接口'));
  assert.ok(ui.includes('这个群还没有 AI 成员'));
  assert.ok(ui.includes('群聊执行器尚未接入'));
  assert.ok(ui.includes("onOpenSettings?.('models', 'chat-api')"));
  // 识别不到角色时给出“手动从角色卡添加”入口，而不是只让检查外观标签
  assert.ok(ui.includes('没有从已扫描的世界书里识别到带外观/资料的角色'));
  assert.ok(ui.includes('手动从角色卡添加'));
  assert.ok(ui.includes("onOpenSettings?.('worldbooks')"));
  // 落地页/空群文案：普通用户能懂，先选成员
  assert.ok(ui.includes('选好成员，开个群聊'));
  assert.ok(ui.includes('先选成员：可直接选已有角色卡，也可让软件从世界书识别'));
  assert.ok(ui.includes('先在群设置里添加 AI 成员'));
  assert.equal(ui.includes('群成员只能来自角色卡与自动识别角色'), false);
  assert.equal(ui.includes('请检查世界书是否启用、角色条目是否包含外观标签'), false);
});

test('App：群聊状态归一、侧边栏入口、群聊页面与 G04 接线', () => {
  assert.match(app, /normalizeGroupChats\(saved\.groupChats\)/);
  assert.match(app, /<GroupSidebarSection/);
  assert.match(app, /<GroupChat/);
  assert.match(app, /runBurst=\{runGroupBurst(?:WithMedia)?\}/);
  assert.match(app, /cancelBurst=\{cancelGroupBurst\}/);
  assert.match(app, /groupChats: resolved/);
  assert.match(app, /setGroupView\(false\)/);
  assert.match(app, /loadGroupReadMap/);
  assert.match(app, /saveGroupReadMap/);
});

test('G06：群设置弹窗接入回复模式面板，保存合并 settings 并支持停止本轮', () => {
  assert.match(ui, /from '\.\/GroupChatModesPanel\.jsx'/);
  assert.match(ui, /from '\.\/groupModes\.js'/);
  assert.ok(ui.includes('getRemainingBotTurns(group)'));
  assert.ok(ui.includes('<GroupChatModesPanel'));
  assert.ok(ui.includes('settings={modeSettings}'));
  assert.ok(ui.includes('onChange={(nextSettings) => setModeSettings(nextSettings)}'));
  assert.ok(ui.includes('settings: nextSettings'));
  assert.ok(ui.includes('draft.settings || {}'));
  assert.ok(ui.includes('draft.settings || latest.settings'));
  assert.ok(ui.includes('onStop={onStop}'));
  assert.ok(ui.includes('running={running}'));
  assert.ok(ui.includes('stopping={stopping}'));
  assert.ok(ui.includes('activeSpeakerName={activeSpeakerName}'));
  assert.ok(ui.includes('remainingTurns={remainingTurns}'));
  assert.ok(ui.includes('onStop={handleStop}'));
  assert.ok(ui.includes('running={activeBusy}'));
  assert.ok(ui.includes('const [modeSettings, setModeSettings]'));
  assert.ok(ui.includes("part=\"interaction\""));
  assert.ok(ui.includes("part=\"advanced\""));
});

test('G07：引用回复接入输入框、发送 replyTo、消息引用摘要与回复按钮', () => {
  assert.ok(ui.includes("from './GroupChatInteractions.jsx'"));
  assert.ok(ui.includes("from './groupQQ.js'"));
  assert.ok(ui.includes('const [replyToId, setReplyToId] = useState'));
  assert.ok(ui.includes('replyTo: replyTargetId'));
  assert.ok(ui.includes('<GroupReplyBar'));
  assert.ok(ui.includes('<GroupReplyQuote'));
  assert.ok(ui.includes('onReply={handleReplyMessage}'));
  assert.ok(ui.includes("onClear={() => setReplyToId('')}"));
  assert.ok(ui.includes('function handleReplyMessage'));
  assert.ok(ui.includes('function jumpToMessage'));
  assert.match(ui, /GroupReplyQuote group=\{group\} replyTo=\{message\.replyTo\}/);
});

test('G07：@ 高亮接入消息元信息并复用 G07 判定', () => {
  assert.ok(ui.includes("isMessageMentioning(message, 'user', { group })"));
  assert.ok(ui.includes('<GroupMentionBadge'));
  assert.ok(ui.includes('viewerId="user"'));
  assert.match(interactionCss, /\.group-g07-mentioned/);
});

test('G07：公告查看/编辑走 updateGroupAnnouncement 并生成系统消息', () => {
  assert.ok(ui.includes('<GroupAnnouncementPanel'));
  assert.ok(ui.includes('onSaveAnnouncement={handleSaveAnnouncement}'));
  assert.ok(ui.includes('async function handleSaveAnnouncement'));
  assert.ok(ui.includes('validateAnnouncement('));
  assert.ok(ui.includes('updateGroupAnnouncement(updated, nextAnnouncement'));
  assert.ok(ui.includes('needsSystemNotice'));
  assert.ok(ui.includes('announcementOpen'));
});

test('G07：置顶、成员禁言/移除/拍一拍、消息删除/撤回均走 G07 纯逻辑', () => {
  for (const marker of [
    '<GroupPinnedPanel',
    '<GroupMemberActions',
    '<GroupMessageActions',
    'setPinnedMessage(',
    'isPinnedMessage(group, message.id)',
    'muteMember(',
    'unmuteMember(',
    'kickMember(',
    'patMember(',
    'deleteGroupMessage(',
    'recallGroupMessage(',
    'onDelete={handleDeleteMessage}',
  ]) {
    assert.ok(ui.includes(marker), `缺少 G07 接入：${marker}`);
  }
  assert.ok(ui.includes('onToggleMute={handleToggleMemberMute}'));
  assert.ok(ui.includes('onKick={handleKickMember}'));
  assert.ok(ui.includes('onPat={handlePatMember}'));
  assert.ok(ui.includes('onRecall={handleRecallMessage}'));
  assert.ok(ui.includes('onPin={handlePinMessage}'));
  assert.ok(ui.includes('onUnpin={handleUnpinMessage}'));
  assert.ok(ui.includes("from './GroupChatModesPanel.jsx'"));
});

test('G07：未读复用 getUnreadState/GroupUnreadBadge，系统消息展示可删除', () => {
  assert.ok(ui.includes('getUnreadState('));
  assert.ok(ui.includes('getGroupUnreadInfo'));
  assert.ok(ui.includes('<GroupUnreadBadge'));
  assert.ok(ui.includes('className="group-side-unread"'));
  assert.ok(ui.includes('permissions={systemPermissions}'));
  assert.ok(ui.includes('message.meta?.summaryPlaceholder'));
  assert.ok(ui.includes('group-msg-system-text'));
  assert.ok(ui.includes('ensureIdleForNotice'));
  assert.ok(ui.includes('AI 正在回复，请等本轮结束或先停止本轮'));
});

test('G07：独立组件导出引用摘要与忙碌态，集成 CSS 使用主题变量', () => {
  for (const name of [
    'GroupAnnouncementPanel',
    'GroupPinnedPanel',
    'GroupReplyBar',
    'GroupReplyQuote',
    'GroupMemberActions',
    'GroupMessageActions',
  ]) {
    assert.ok(interactions.includes(`export function ${name}`), `缺少组件导出：${name}`);
  }
  assert.ok(interactions.includes('busy = false'));
  assert.match(interactionCss, /\.group-g07-pinned-wrap/);
  assert.match(interactionCss, /\.group-g07-msg-tools/);
  assert.match(interactionCss, /\.group-g07-announcement-wrap/);
  assert.match(interactionCss, /\.gqi-reply-quote/);
  assert.match(interactionCss, /var\(--t-/);
});

test('main.jsx 引入群聊样式；CSS 使用主题变量并适配窄屏', () => {
  assert.match(main, /import '\.\/groupChat\.css'/);
  assert.match(css, /var\(--t-/);
  assert.match(css, /@media \(max-width:1100px\)/);
  assert.match(css, /\.group-members-panel\.is-open/);
  assert.match(css, /flex-direction:column/);
  assert.match(css, /\.group-members-scrim/);
  assert.match(css, /\.group-announcement-bar/);
  assert.match(modesCss, /@media \(max-width: 640px\)/);
});


test('小手机·图片消息：单图大卡片/网格、排队/生成中/失败重试、点击打开大图', () => {
  assert.ok(ui.includes("from './imageModel.js'"));
  assert.ok(ui.includes('imageSrc'));
  assert.ok(ui.includes('renderMessageImages(message)'));
  assert.ok(ui.includes('renderMessageImage(imageInput, message, index)'));
  assert.ok(ui.includes('message.images') || ui.includes('message?.images'));
  assert.ok(ui.includes('group-msg-images'));
  assert.ok(ui.includes('group-msg-image'));
  assert.ok(ui.includes('排队中'));
  assert.ok(ui.includes('生成中'));
  assert.ok(ui.includes('生成失败'));
  assert.ok(ui.includes('group-msg-image-retry'));
  assert.ok(ui.includes('onRetryGroupImage'));
  assert.ok(ui.includes('onOpenImage'));
  assert.ok(ui.includes('is-single'));
  assert.ok(ui.includes('is-grid'));
  // 消息里对 meta.whispers 的悄悄话提示
  assert.ok(ui.includes('renderMessageWhispers'));
  assert.ok(ui.includes('meta?.whispers'));
  assert.ok(ui.includes('group-whisper-chip'));
  assert.ok(ui.includes('说了悄悄话'));
  // 图片/悄悄话样式使用主题变量
  assert.match(css, /\.group-msg-images/);
  assert.match(css, /\.group-msg-image/);
  assert.match(css, /\.group-msg-image\.is-loading/);
  assert.match(css, /\.group-msg-image\.is-error/);
  assert.match(css, /\.group-msg-image-retry/);
  assert.match(css, /\.group-msg-whispers/);
  assert.match(css, /\.group-whisper-chip/);
  assert.match(css, /\.group-msg-avatar-btn/);
  assert.match(css, /\.group-avatar-unread/);
  assert.match(css, /var\(--t-/);
});

test('小手机：GroupChat 接入抽屉/头像入口/未读红点与全部新 props', () => {
  assert.ok(ui.includes("from './GroupMemberDrawer.jsx'"));
  assert.ok(ui.includes('GroupImageLightbox'));
  assert.ok(ui.includes('<GroupMemberDrawer'));
  assert.ok(ui.includes("from './groupPrivate.js'"));
  assert.ok(ui.includes('countMemberUnread'));
  assert.ok(ui.includes('UnreadDot'));
  assert.ok(ui.includes('openMemberDrawer'));
  assert.ok(ui.includes("openMemberDrawer(target, 'private')"));
  assert.ok(ui.includes('onOpenProfile={handleOpenMemberProfile}'));
  assert.ok(ui.includes('onPrivateChat={handleOpenMemberPrivate}'));
  assert.ok(ui.includes('privateThreads = []'));
  assert.ok(ui.includes('privateBusyThreadId ='));
  assert.ok(ui.includes('onSendPrivateMessage'));
  assert.ok(ui.includes('onStopPrivateMessage'));
  assert.ok(ui.includes('onMarkPrivateRead'));
  assert.ok(ui.includes('onClearPrivateMessage'));
  assert.ok(ui.includes('onPublishPrivateMessage'));
  assert.ok(ui.includes('onGenerateAvatar'));
  assert.ok(ui.includes('onGenerateAvatars'));
  assert.ok(ui.includes('onOpenImage'));
  assert.ok(ui.includes('initialTab={drawer?.tab || \'profile\'}'));
  assert.ok(ui.includes('handleSaveMemberProfile'));
  assert.ok(ui.includes('profile: { ...currentProfile, ...clean }'));
  assert.ok(ui.includes('成员资料已保存'));
  // 成员头像/发送者名字/成员条都可打开小手机
  assert.ok(ui.includes('group-msg-avatar-btn'));
  assert.ok(ui.includes('group-msg-sender'));
  assert.ok(ui.includes('group-member-avatar-btn'));
  // App 已把新 props 接到 GroupChat
  for (const prop of ['privateThreads=', 'onSendPrivateMessage=', 'onGenerateAvatar=', 'onGenerateAvatars=', 'onOpenImage=']) {
    assert.ok(app.includes(prop), `App 尚未传入：${prop}`);
  }
});

test('小手机·真实手机 UI：锁屏上滑解锁 + 主屏 App 网格 + 保留全部既有功能', () => {
  assert.ok(drawer.includes("from './groupMedia.js'"));
  assert.ok(drawer.includes("from './groupPrivate.js'"));
  assert.ok(drawer.includes("from './groupPreset.js'"));
  assert.ok(drawer.includes('GROUP_CHAT_PRESET'));
  assert.ok(drawer.includes('deriveMemberProfile'));
  assert.ok(drawer.includes('collectMemberImages'));
  assert.ok(drawer.includes('collectMemberMoments'));
  assert.ok(drawer.includes('findDirectThread'));
  assert.ok(drawer.includes('findWhisperThreadsForMember'));
  assert.ok(drawer.includes('countMemberWhisperUnread'));
  assert.equal(drawer.includes('countMemberUnread'), false);
  assert.ok(drawer.includes('export function GroupImageLightbox'));
  assert.ok(drawer.includes('export default function GroupMemberDrawer'));
  for (const tab of ["label: '资料'", "label: '相册'", "label: '动态'", "label: '私聊'", "label: '密语'", "label: '便签'", "label: '日历'", "label: '设置'"]) {
    assert.ok(drawer.includes(tab), `缺少 app 文案：${tab}`);
  }
  assert.ok(drawer.includes('whisperEnabled !== false'));
  assert.ok(drawer.includes('privateChatEnabled !== false'));
  assert.ok(drawer.includes('momentsEnabled !== false'));

  // 真实手机外壳：全屏覆盖层 + 居中手机壳 + 状态栏/灵动岛/Home 指示条/关闭按钮 + a11y
  assert.ok(drawer.includes('className="gmd-drawer"'));
  assert.ok(drawer.includes('className="gmd-phone"'));
  assert.ok(drawer.includes('gmd-phone-screen'));
  assert.ok(drawer.includes('gmd-wallpaper'));
  assert.ok(drawer.includes('className="gmd-statusbar"'));
  assert.ok(drawer.includes('className="gmd-island"'));
  assert.ok(drawer.includes('className="gmd-homebar"'));
  assert.ok(drawer.includes('aria-label="关闭小手机"'));
  assert.ok(drawer.includes('useModalA11y'));
  assert.ok(drawer.includes('GroupImageLightbox'));

  // 锁屏：默认显示、实时时钟（30s 定时器清理）、日期/星期、成员信息、未读通知摘要
  assert.ok(drawer.includes('useState(() => !isPhoneUnlocked(noteGroupId, noteMemberId))'));
  assert.ok(drawer.includes('isPhoneUnlocked'));
  assert.ok(drawer.includes('rememberPhoneUnlocked'));
  assert.ok(drawer.includes('PHONE_UNLOCK_STORAGE_KEY = \'mingle:group-member-unlocked:v1\''));
  assert.ok(drawer.includes('function renderLockScreen'));
  assert.ok(drawer.includes('setInterval(() => setNow(new Date()), 30000)'));
  assert.ok(drawer.includes('clearInterval(timer)'));
  assert.ok(drawer.includes('formatClock'));
  assert.ok(drawer.includes('formatLockDate'));
  assert.ok(drawer.includes('WEEKDAYS'));
  assert.ok(drawer.includes('gmd-lock-clock'));
  assert.ok(drawer.includes('gmd-lock-avatar'));
  assert.ok(drawer.includes('gmd-lock-notifs'));
  assert.ok(drawer.includes('条私聊未读'));
  assert.ok(drawer.includes('条密语未读'));
  assert.ok(drawer.includes('条动态'));
  // 上滑手势（>60px）+ 点击/Enter/Space 解锁 + 上滑提示与箭头
  assert.ok(drawer.includes('LOCK_SWIPE_THRESHOLD = 60'));
  assert.ok(drawer.includes('onPointerDown={handleLockPointerDown}'));
  assert.ok(drawer.includes('onPointerMove={handleLockPointerMove}'));
  assert.ok(drawer.includes('onPointerUp={handleLockPointerUp}'));
  assert.ok(drawer.includes('onPointerCancel={handleLockPointerCancel}'));
  assert.ok(drawer.includes('setPointerCapture'));
  assert.ok(drawer.includes('upDistance >= LOCK_SWIPE_THRESHOLD'));
  assert.ok(drawer.includes('上滑解锁'));
  assert.ok(drawer.includes('ChevronUp'));
  assert.ok(drawer.includes("event.key !== 'Enter' && event.key !== ' '"));
  assert.ok(drawer.includes('resolveInitialApp'));
  assert.ok(drawer.includes("if (!wanted || wanted === 'home') return 'home';"));
  assert.equal(drawer.includes("wanted === 'profile' || wanted === 'home'"), false);
  // 锁屏按钮 / 返回主屏 / Home 指示条
  assert.ok(drawer.includes('function lockPhone'));
  assert.ok(drawer.includes('function handleHomeBar'));
  assert.ok(drawer.includes('aria-label="锁屏"'));
  assert.ok(drawer.includes('返回主屏'));
  assert.ok(drawer.includes('回到主屏'));
  assert.ok(drawer.includes('is-locked'));
  assert.ok(drawer.includes('is-home'));
  assert.ok(drawer.includes('is-app'));

  // 主屏：小组件 + App 网格 + Dock
  assert.ok(drawer.includes('function renderHomeScreen'));
  assert.ok(drawer.includes('gmd-home-widget'));
  assert.ok(drawer.includes('gmd-widget-avatar'));
  assert.ok(drawer.includes('gmd-widget-chips'));
  assert.ok(drawer.includes('gmd-app-grid'));
  assert.ok(drawer.includes('gmd-app-tile'));
  assert.ok(drawer.includes('gmd-app-badge'));
  assert.ok(drawer.includes('gmd-dock'));
  assert.ok(drawer.includes('gmd-dock-item'));
  assert.ok(drawer.includes('const PHONE_APPS ='));
  assert.ok(drawer.includes("DOCK_APP_IDS = ['private', 'album', 'moments', 'profile']"));
  assert.ok(drawer.includes('function renderAppPage'));
  assert.ok(drawer.includes('gmd-app-head'));
  assert.ok(drawer.includes('gmd-app-title'));
  // 未读/计数角标：私聊未读、密语未读、相册/动态数量
  assert.ok(drawer.includes('appBadges.private'));
  assert.ok(drawer.includes('appBadges.whisper'));
  assert.ok(drawer.includes('appBadges.album'));
  assert.ok(drawer.includes('appBadges.moments'));
  assert.ok(drawer.includes("(app.id === 'whisper' ? whisperEnabled : true)"));
  assert.ok(drawer.includes('privateEnabled === false'));
  assert.ok(drawer.includes('momentsEnabled === false'));

  // 头部：群名片/角色卡名/身份标签/签名/头像预览
  assert.ok(drawer.includes('title="群名片"'));
  assert.ok(drawer.includes('角色卡：'));
  assert.ok(drawer.includes('gmd-role-tag'));
  assert.ok(drawer.includes('gmd-signature'));
  assert.ok(drawer.includes('openAvatarPreview'));
  assert.ok(drawer.includes('function renderMemberHead'));

  // 资料页：外观/简介/标签/统计/模型/操作
  assert.ok(drawer.includes('appearance'));
  for (const label of ['外观', '简介', '标签', '群内发言', '加入时间', '模型', '编辑资料', '@TA', '重新生成头像', '生成头像', '生成中…']) {
    assert.ok(drawer.includes(label), `抽屉缺少文案：${label}`);
  }
  assert.ok(drawer.includes('onSaveProfile'));
  assert.ok(drawer.includes('onGenerateAvatar'));
  assert.ok(drawer.includes('onMention'));
  assert.ok(drawer.includes('avatarStatus'));

  // 相册/动态空态与图片大图
  assert.ok(drawer.includes('TA 还没发过图片'));
  assert.ok(drawer.includes('TA 还没有动态'));
  assert.ok(drawer.includes('成员动态已关闭'));
  assert.ok(drawer.includes('openAlbumImage'));
  assert.ok(drawer.includes('GroupImageLightbox'));

  // 私聊：仅你与 TA 可见、Enter 发送、停止、清空、公开
  assert.ok(drawer.includes('仅你与'));
  assert.ok(drawer.includes('Enter 发送 · Shift+Enter 换行'));
  assert.ok(drawer.includes('onSendPrivateMessage'));
  assert.ok(drawer.includes('onStopPrivateMessage'));
  assert.ok(drawer.includes('onMarkPrivateRead'));
  assert.ok(drawer.includes('onClearPrivateMessage'));
  assert.ok(drawer.includes('清空聊天'));
  assert.ok(drawer.includes('onPublishPrivateMessage'));
  assert.ok(drawer.includes('公开到群里'));
  assert.ok(drawer.includes('threadId: directThread?.id || \'\''));
  assert.ok(drawer.includes('handleStopPrivate'));
  assert.ok(drawer.includes('handleClearPrivate'));
  assert.ok(drawer.includes('handlePublish'));
  assert.ok(drawer.includes('isMessagePublished'));
  assert.ok(drawer.includes('已公开'));
  // 自动 markRead 在解锁且进入对应 app 后触发
  assert.ok(drawer.includes("if (locked || activeTab !== 'private') return;"));
  assert.ok(drawer.includes("if (locked || activeTab !== 'whisper') return;"));

  // 密语
  assert.ok(drawer.includes('AI 成员之间的悄悄话；群主可查看/公开'));
  assert.ok(drawer.includes('whisperTitle'));
  assert.ok(drawer.includes('whisperThreads.map'));

  // 便签：成员摘要 + 本机 localStorage 备注（按群/成员隔离，容错读写）
  assert.ok(drawer.includes('function renderNotesTab'));
  assert.ok(drawer.includes('gmd-notes-card'));
  assert.ok(drawer.includes('gmd-note-input'));
  assert.ok(drawer.includes('我的备注'));
  assert.ok(drawer.includes('自动保存到本地数据'));
  assert.ok(drawer.includes('不会发送给模型'));
  assert.ok(drawer.includes('NOTE_STORAGE_PREFIX'));
  assert.ok(drawer.includes('localStorage'));
  assert.ok(drawer.includes('encodeURIComponent'));
  assert.ok(drawer.includes('onSaveMemberNote'));
  assert.ok(drawer.includes('groupMemberNotes'));
  assert.ok(drawer.includes('gmd-note-error'));
  assert.ok(drawer.includes('不在备份/迁移中'));
  assert.ok(drawer.includes('保存失败'));

  // 日历：真实当月网格、今天高亮、年月切换
  assert.ok(drawer.includes('function renderCalendarTab'));
  assert.ok(drawer.includes('buildMonthCells'));
  assert.ok(drawer.includes('new Date(year, month + 1, 0).getDate()'));
  assert.ok(drawer.includes('gmd-calendar'));
  assert.ok(drawer.includes('gmd-cal-grid'));
  assert.ok(drawer.includes('gmd-cal-cell'));
  assert.ok(drawer.includes('is-today'));
  assert.ok(drawer.includes('上个月'));
  assert.ok(drawer.includes('下个月'));
  assert.ok(drawer.includes('回到今天'));
  assert.ok(drawer.includes('todayKey'));

  // 设置：群聊专用预设信息卡（只读展示 name/description/systemPrompt）+ 手机/成员信息
  assert.ok(drawer.includes('function renderSettingsTab'));
  assert.ok(drawer.includes('gmd-settings-card'));
  assert.ok(drawer.includes('GROUP_CHAT_PRESET?.name'));
  assert.ok(drawer.includes('GROUP_CHAT_PRESET?.description'));
  assert.ok(drawer.includes('GROUP_CHAT_PRESET?.systemPrompt'));
  assert.ok(drawer.includes('群聊专用预设'));
  assert.ok(drawer.includes('群聊专用预设只在手机中显示，不会出现在单聊/外部预设列表。'));
  assert.ok(drawer.includes('gmd-preset-prompt'));
  assert.ok(drawer.includes('成员与手机信息'));

  // 手机样式：外壳/状态栏/锁屏/主屏/App 页/便签/日历/设置 + 主题变量 + 响应式 + 减弱动效
  for (const sel of [
    '.gmd-drawer', '.gmd-scrim', '.gmd-phone', '.gmd-phone-screen', '.gmd-wallpaper', '.gmd-statusbar',
    '.gmd-island', '.gmd-status-icons', '.gmd-homebar', '.gmd-homebar-bar', '.gmd-close',
    '.gmd-lock', '.gmd-lock-inner', '.gmd-lock-clock', '.gmd-lock-notifs', '.gmd-lock-unlock',
    '.gmd-home', '.gmd-home-widget', '.gmd-home-scroll', '.gmd-app-grid', '.gmd-app-tile',
    '.gmd-app-badge', '.gmd-dock', '.gmd-dock-item', '.gmd-app-page', '.gmd-app-head',
    '.gmd-notes', '.gmd-note-input', '.gmd-calendar', '.gmd-cal-grid', '.gmd-cal-cell',
    '.gmd-settings-card', '.gmd-preset-prompt', '.gmd-phone-meta',
    '.gmd-head', '.gmd-album-grid', '.gmd-moments', '.gmd-private', '.gmd-whisper',
    '.gmd-lightbox', '.gmd-avatar-btn', '.gmd-send-btn',
  ]) {
    assert.ok(drawerCss.includes(sel), `抽屉缺少样式：${sel}`);
  }
  assert.match(drawerCss, /@media \(max-width: 720px\)/);
  assert.match(drawerCss, /border-radius: 46px/);
  assert.match(drawerCss, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(drawerCss, /var\(--t-/);
});

test('小手机·群设置：角色发图模式/张数/冷却、私聊/密语/动态/头像开关与批量生成头像', () => {
  for (const key of ['memberImageMode', 'memberImageMaxPerTurn', 'memberImageCooldownTurns', 'privateChatEnabled', 'whisperEnabled', 'momentsEnabled', 'memberAvatarAuto']) {
    assert.ok(modesPanel.includes(key), `设置面板缺少字段：${key}`);
  }
  for (const label of ['角色发图模式', '每次最多张数', '主动发图冷却轮数', '角色发图与私聊', '批量生成头像', '重新生成全部头像', '正在生成头像…', '仅被要求', '允许主动', '成员私聊', '悄悄话', '成员动态', '自动生成头像']) {
    assert.ok(modesPanel.includes(label), `设置面板缺少文案：${label}`);
  }
  assert.ok(modesPanel.includes('onGenerateAvatars'));
  assert.ok(modesPanel.includes('missingAvatarIds'));
  assert.ok(modesPanel.includes('regeneratableAvatarIds'));
  assert.ok(modesPanel.includes('handleRegenerateAllAvatars'));
  assert.ok(modesPanel.includes('avatarStatus'));
  assert.ok(modesPanel.includes("runAvatarBatch(missingAvatarIds, '生成')"));
  assert.ok(modesPanel.includes("runAvatarBatch(regeneratableAvatarIds, '重新生成')"));
  assert.ok(modesPanel.includes("onGenerateAvatars(group.id, ids)"));
  assert.ok(modesPanel.includes('group?.members'));
  // GroupChat 把 group/members/回调传给设置面板
  assert.ok(ui.includes('members={groupMembers}'));
  assert.ok(ui.includes('onGenerateAvatars={onGenerateAvatars}'));
  assert.ok(ui.includes('onToast={notify}'));
  // 设置面板样式
  assert.match(modesCss, /\.gcm-media/);
  assert.match(modesCss, /\.gcm-select/);
  assert.match(modesCss, /\.gcm-switch-list/);
  assert.match(modesCss, /\.gcm-batch/);
  assert.match(modesCss, /\.gcm-batch-btn/);
  assert.match(modesCss, /\.gcm-batch-btn-secondary/);
});

test('小手机·成员操作菜单：查看资料与小手机 / 私聊入口', () => {
  assert.ok(interactions.includes('onOpenProfile'));
  assert.ok(interactions.includes('onPrivateChat'));
  assert.ok(interactions.includes("label: '查看资料'"));
  assert.ok(interactions.includes("label: '私聊'"));
  assert.ok(interactions.includes('Smartphone'));
  assert.ok(interactions.includes('MessageCircle'));
});

test('小手机·成本面板：有私聊用量时展示“私聊用量”小行', () => {
  assert.ok(costPanel.includes('privateTurns'));
  assert.ok(costPanel.includes('privatePromptTokens'));
  assert.ok(costPanel.includes('privateCompletionTokens'));
  assert.ok(costPanel.includes('privateEstimatedCost'));
  assert.ok(costPanel.includes('私聊用量'));
  assert.ok(costPanel.includes('gcp-private'));
  assert.match(costCss, /\.gcp-private/);
  assert.match(costCss, /var\(--t-/);
});

test('T39 成本面板挂载：群设置「成本」页签 + 完整 props + 私聊总计标注 + 本轮上限', () => {
  assert.ok(ui.includes("from './GroupCostPanel.jsx'"));
  assert.ok(ui.includes("from './groupUsage.js'"));
  assert.ok(ui.includes('<GroupCostPanel'));
  assert.ok(ui.includes('group={group}'));
  assert.ok(ui.includes('settings={modeSettings}'));
  assert.ok(ui.includes('onChange={(nextSettings) => setModeSettings(nextSettings)}'));
  assert.ok(ui.includes('onReset={typeof onResetUsage === \'function\' ? () => onResetUsage(group.id) : undefined}'));
  assert.ok(ui.includes('onToast={onToast}'));
  assert.ok(ui.includes("label: '成本'"));
  assert.ok(ui.includes("tab === 'cost'"));
  assert.ok(ui.includes('onResetUsage={handleResetGroupUsage}'));
  assert.ok(ui.includes('clearGroupUsage'));
  // 顶部/发送前显示本轮预计调用上限；发图/头像另计说明
  assert.ok(ui.includes('本轮最多'));
  assert.ok(ui.includes('turnLimit'));
  assert.ok(ui.includes('不含在聊天 token 内'));
  assert.ok(modesPanel.includes('不含在聊天 token 内'));
  // 成本面板文案：估算/真实来源、总计含私聊、其中私聊关系
  assert.ok(costPanel.includes('估算，不是账单'));
  assert.ok(costPanel.includes('总计含私聊'));
  assert.ok(costPanel.includes('其中：私聊'));
  assert.ok(costPanel.includes('接口返回真实 usage'));
  assert.ok(costPanel.includes('按字符估算'));
  // 硬停已接入执行器；不得再声称“需执行器接入后才会真正中止”
  assert.equal(costPanel.includes('需执行器接入后才会真正中止'), false);
  assert.equal(costPanel.includes('执行器接入后应停止'), false);
  assert.ok(costPanel.includes('会停止本轮后续'));
  // 执行器确实读取 costTracking / evaluateBudget
  assert.ok(ui.includes('evaluateBudget') || fs.readFileSync(new URL('../src/groupRunner.js', import.meta.url), 'utf8').includes('evaluateBudget'));
  const runnerSource = fs.readFileSync(new URL('../src/groupRunner.js', import.meta.url), 'utf8');
  assert.ok(runnerSource.includes('evaluateBudget'));
  assert.ok(runnerSource.includes('normalizeCostSettings'));
  assert.ok(runnerSource.includes('costTrackingEnabled'));
  assert.ok(runnerSource.includes('budgetBlockedNow'));
  assert.ok(runnerSource.includes("stopReason === 'budget'") || runnerSource.includes("finalStopReason = 'budget'"));
  // main.cjs done 事件透传真实 usage（拿不到时由执行器标按字符估算）
  const mainSource = fs.readFileSync(new URL('../main.cjs', import.meta.url), 'utf8');
  assert.ok(mainSource.includes('readProviderUsage'));
  assert.ok(mainSource.includes('usage: result.usage || null'));
  assert.ok(mainSource.includes('usage: providerUsage'));
});

test('T39 App 发送前预检：固定块/历史/预算 + 阻止发送动作 + 预设/世界书体积提示', () => {
  assert.ok(app.includes('summarizePreSendBudget'));
  assert.ok(app.includes('buildChatPromptProjection'));
  assert.ok(app.includes('token-precheck'));
  assert.ok(app.includes('Token 预检'));
  assert.ok(app.includes('估算，不是账单'));
  assert.ok(app.includes('固定块'));
  assert.ok(app.includes('换轻量预设'));
  assert.ok(app.includes('裁剪历史并发送'));
  assert.ok(app.includes('仍然发送'));
  assert.ok(app.includes('裁剪历史无法降低固定块'));
  assert.ok(app.includes('allowOverBudget'));
  assert.ok(app.includes('summarizePresetSize'));
  assert.ok(app.includes('summarizeWorldBookSize'));
  const librarySource = fs.readFileSync(new URL('../src/library.jsx', import.meta.url), 'utf8');
  assert.ok(librarySource.includes('summarizePresetSize'));
  assert.ok(librarySource.includes('summarizeWorldBookSize'));
  assert.ok(librarySource.includes('lib-size-summary'));
  assert.ok(librarySource.includes('lib-size-line'));
  assert.ok(librarySource.includes('估算，不是账单') || librarySource.includes('formatWorldBookSizeText'));
});

test('T41 小手机：解锁直达/记住解锁、通知与密语未读、滚动容器、便签入 state、触摸目标与安全区', () => {
  // 1. 解锁策略：profile/private/whisper 解锁后直达；同一成员已解锁保持解锁；一键锁屏重锁；无假 PIN 文案误导
  assert.ok(drawer.includes('resolveInitialApp(initialTab'));
  assert.equal(drawer.includes("wanted === 'profile' || wanted === 'home'"), false);
  assert.ok(drawer.includes('isPhoneUnlocked(noteGroupId, noteMemberId)'));
  assert.ok(drawer.includes('rememberPhoneUnlocked(noteGroupId, noteMemberId, true)'));
  assert.ok(drawer.includes('rememberPhoneUnlocked(noteGroupId, noteMemberId, false)'));
  assert.ok(drawer.includes('function lockPhone'));
  assert.ok(drawer.includes('仅外观效果，不是加密锁'));
  assert.ok(drawer.includes('openSeq'));
  assert.ok(ui.includes('key={`${group.id}:${drawerMember.id}`}'));
  assert.ok(ui.includes('openSeq={drawer?.seq || 0}'));
  assert.ok(ui.includes('initialWhisperId={drawer?.whisperId || \'\'}'));
  assert.ok(ui.includes("function openMemberDrawer(memberOrId, tab = 'profile', options = {})"));
  assert.ok(ui.includes('whisperId: threadId'));
  assert.ok(ui.includes('findWhisperThread(privateThreads'));

  // 2. 通知/未读：锁屏只显示私聊/密语未读，可点击跳转；密语角标只用 whisperUnread
  assert.ok(drawer.includes("notifications.push({ key: 'private'"));
  assert.ok(drawer.includes("notifications.push({ key: 'whisper'"));
  assert.equal(drawer.includes("notifications.push({ key: 'moments'"), false);
  assert.equal(drawer.includes("notifications.push({ key: 'album'"), false);
  assert.ok(drawer.includes('gmd-lock-notif is-action'));
  assert.ok(drawer.includes('function handleNotificationOpen'));
  assert.ok(drawer.includes('handleNotificationOpen(item.tab)'));
  assert.ok(drawer.includes('event.stopPropagation()'));
  assert.ok(drawer.includes('countMemberWhisperUnread'));
  assert.ok(drawer.includes('{whisperUnread} 条未读'));
  assert.equal(drawer.includes('totalUnread'), false);
  // 主屏相册/动态保留中性数量角标（unread:false）
  assert.ok(drawer.includes('appBadges.album'));
  assert.ok(drawer.includes('appBadges.moments'));

  // 3. 滚动修复：.gmd-body 是真实滚动容器，私聊/密语与流式更新滚到底
  assert.ok(drawer.includes('const bodyRef = useRef(null)'));
  assert.ok(drawer.includes('ref={bodyRef}'));
  assert.ok(drawer.includes('el.scrollTop = el.scrollHeight'));
  assert.ok(drawer.includes('directTailKey'));
  assert.ok(drawer.includes('whisperTailKey'));
  assert.equal(drawer.includes('privateListRef'), false);
  assert.equal(drawer.includes('whisperListRef'), false);
  assert.match(drawerCss, /\.gmd-body\s*\{[^}]*overflow:\s*auto/s);

  // 4. 便签入 state + 旧 localStorage 一次性迁移 + 失败可见
  assert.ok(app.includes('groupMemberNotes'));
  assert.ok(app.includes('normalizeGroupMemberNotes(saved.groupMemberNotes)'));
  assert.ok(app.includes('collectLegacyMemberNotes(window.localStorage)'));
  assert.ok(app.includes('clearLegacyMemberNotes(window.localStorage, pendingLegacyNoteKeysRef.current)'));
  assert.ok(app.includes('function handleSaveGroupMemberNote'));
  assert.ok(app.includes('onSaveMemberNote={handleSaveGroupMemberNote}'));
  assert.ok(ui.includes('onSaveMemberNote={onSaveMemberNote}'));
  assert.ok(core.includes('export function normalizeGroupMemberNotes'));
  assert.ok(core.includes('export function updateGroupMemberNote'));
  assert.ok(core.includes('export function mergeGroupMemberNotes'));
  assert.ok(drawer.includes('handleNoteChange'));
  assert.ok(drawer.includes('flushNoteSave'));
  assert.ok(drawer.includes('gmd-note-error'));
  assert.ok(drawer.includes('保存失败，请检查下面的错误提示'));

  // 5. 触摸目标 >=44px 与底部安全区
  assert.ok(drawerCss.includes('.gmd-icon-btn::after'));
  assert.ok(drawerCss.includes('.gmd-close::after'));
  assert.ok(drawerCss.includes('.gmd-lock-unlock::after'));
  assert.ok(drawerCss.includes('.gmd-lock-notif.is-action'));
  assert.ok(drawerCss.includes('min-height: 44px'));
  assert.ok(drawerCss.includes('env(safe-area-inset-bottom'));
  assert.match(drawerCss, /\.gmd-composer\s*\{[^}]*env\(safe-area-inset-bottom/s);
  assert.match(drawerCss, /\.gmd-close::after\s*\{[^}]*inset:\s*-7px/s);
  assert.match(drawerCss, /\.gmd-app-tile\s*\{[^}]*min-height:\s*44px/s);
  assert.match(drawerCss, /\.gmd-dock-item\s*\{[^}]*min-height:\s*44px/s);
});

test('T42 去机器流程：侧栏预览跳过系统消息与占位、正常结束不写系统行', () => {
  assert.ok(ui.includes('function isPreviewableMessage'));
  assert.ok(ui.includes("if (message.meta?.summaryPlaceholder === true) return false;"));
  assert.ok(ui.includes("if (senderType === 'system' || message.senderId === 'system') return false;"));
  assert.ok(ui.includes('visibleMessagesOf(group).filter(isPreviewableMessage)'));
  assert.ok(ui.includes('回退到最近一条 bot/user 内容'));
  assert.ok(ui.includes('function groupPreviewText'));
  assert.ok(ui.includes('function groupActivityTime'));
  const runnerSource = fs.readFileSync(new URL('../src/groupRunner.js', import.meta.url), 'utf8');
  assert.equal(runnerSource.includes("else finalText = '本轮 AI 对话结束'"), false);
  assert.ok(runnerSource.includes("finalStopReason === 'director-end'"));
  assert.ok(runnerSource.includes("finalStopReason === 'bot-to-bot-disabled'"));
  assert.ok(runnerSource.includes('本轮已达到发言上限'));
  assert.ok(runnerSource.includes('本轮没有可发言的内容。'));
});

test('T42 可见模式：顶部模式条显示回复模式/互聊/发图模式并可跳到设置；仅 @ 模式未 @ 提醒', () => {
  for (const marker of [
    'describeGroupImageSettings', 'replyModeLabel', 'botToBotOn',
    'group-mode-bar', 'group-mode-chip', 'group-mode-summary',
    "openEditor({ mode: 'edit', groupId: group.id, tab: 'interaction' })",
    "openEditor({ mode: 'edit', groupId: group.id, tab: 'advanced' })",
    '互聊开', '互聊关', '每轮最多 1 张主动图', '冷却',
    'mentionModeWarning', 'group-composer-warn', '仅 @ 回复', '发送后不会触发 AI 回复',
    "normalizeReplyMode(latest?.settings?.replyMode) === 'mention'",
  ]) {
    assert.ok(ui.includes(marker), `缺少 T42 界面标记：${marker}`);
  }
  assert.ok(ui.includes('${replyModeLabel} · ${enabledMembers.length} 位成员可发言'));
  assert.ok(ui.includes("mode === 'edit' && EDITOR_TABS.some((item) => item.id === initialTab) ? initialTab : 'basic'"));
  const modesSource = fs.readFileSync(new URL('../src/groupModes.js', import.meta.url), 'utf8');
  assert.ok(modesSource.includes('取“最大连续 AI 发言”和“单轮发言总上限”的较小值'));
  for (const sel of ['.group-mode-bar', '.group-mode-chip', '.group-composer-warn']) {
    assert.ok(css.includes(sel), `缺少 T42 样式：${sel}`);
  }
});

test('T42 让 TA 发张图：成员菜单/消息菜单/小手机按钮 + 显式目标成员元数据', () => {
  assert.ok(ui.includes('async function handleAskMemberImage'));
  assert.ok(ui.includes('explicitImageRequest: true'));
  assert.ok(ui.includes('imageTargetMemberId: member.id'));
  assert.ok(ui.includes("source: 'ask-image-button'"));
  assert.ok(ui.includes('handleAskMemberImage(member)'));
  assert.ok(ui.includes('onAskImage={handleAskMemberImage}'));
  assert.ok(ui.includes('onAskImage={() => handleAskMemberImage(drawerMember)}'));
  assert.ok(interactions.includes('onAskImage'));
  assert.ok(interactions.includes("label: '让 TA 发张图'"));
  assert.ok(interactions.includes('ImageIcon'));
  assert.ok(interactions.includes('hasAskImage'));
  assert.ok(interactions.includes('showAskImage'));
  assert.ok(interactions.includes('messageSenderId'));
  assert.ok(drawer.includes('onAskImage'));
  assert.ok(drawer.includes('让 TA 发张图'));
  assert.ok(ui.includes('当前群发图模式为「关闭」'));
  assert.ok(ui.includes('已停用'));
  assert.ok(ui.includes('已静音'));
});

test('T42 发图控制：频率档位与概率、群主轮次冷却、每群主轮次最多 1 张、兜底补图来源标注', () => {
  for (const key of ['memberImageAutoFrequency', 'memberImageMode', 'memberImageCooldownTurns']) {
    assert.ok(modesPanel.includes(key), `缺发图设置字段：${key}`);
  }
  for (const label of [
    '主动发图频率', '少（普通', '正常（普通', '多（普通',
    '主动发图冷却轮数（群主轮次）', '群主发言轮数', '每群主轮次最多 1 位成员主动发图',
    '当前生效：', '不受冷却限制',
  ]) {
    assert.ok(modesPanel.includes(label), `缺少发图文案：${label}`);
  }
  assert.ok(modesPanel.includes('describeGroupImageSettings'));
  assert.ok(modesPanel.includes('getImageAutoFrequencyProfile'));
  assert.ok(ui.includes('group-mode-sub'));
  assert.ok(ui.includes('group-msg-image-fallback'));
  assert.ok(ui.includes('兜底补图'));
  assert.ok(ui.includes('message.meta?.imageFallback'));
  const runnerSource = fs.readFileSync(new URL('../src/groupRunner.js', import.meta.url), 'utf8');
  assert.ok(runnerSource.includes('imageFallback: true'));
  assert.ok(runnerSource.includes('usedImageFallback'));
  assert.ok(runnerSource.includes('explicitImageClaimed'));
  assert.ok(runnerSource.includes('canTakeExplicitImage'));
  const mediaSource = fs.readFileSync(new URL('../src/groupMedia.js', import.meta.url), 'utf8');
  assert.ok(mediaSource.includes('isDirectImageRequest'));
  assert.ok(mediaSource.includes('explicit-claimed'));
  assert.ok(mediaSource.includes('turn-image-limit'));
  assert.ok(mediaSource.includes('IMAGE_AUTO_FREQUENCY_PROFILES'));
  assert.ok(mediaSource.includes('describeGroupImageSettings'));
  assert.ok(mediaSource.includes('群主发言轮次'));
  assert.match(css, /\.group-msg-image-fallback/);
  assert.match(modesCss, /\.gcm-image-summary/);
});

test('T42 长聊基础与菜单防裁剪：120 条窗口/显示更早/回到底部 + portal 菜单', () => {
  assert.ok(ui.includes('DEFAULT_GROUP_MESSAGE_WINDOW = 120'));
  assert.ok(ui.includes('const [messageLimit, setMessageLimit]'));
  assert.ok(ui.includes('const [atBottom, setAtBottom]'));
  assert.ok(ui.includes('displayedMessages'));
  assert.ok(ui.includes('hiddenMessageCount'));
  assert.ok(ui.includes('function loadEarlierMessages'));
  assert.ok(ui.includes('function scrollToBottom'));
  assert.ok(ui.includes('显示更早的'));
  assert.ok(ui.includes('group-load-earlier-wrap'));
  assert.ok(ui.includes('group-chat-jump'));
  assert.ok(ui.includes('回到底部'));
  assert.ok(ui.includes('prependScrollRef'));
  assert.ok(ui.includes('displayedMessages.map(renderMessage)'));
  for (const sel of ['.group-load-earlier-wrap', '.group-load-earlier-btn', '.group-chat-jump', '.group-chat-center{position:relative}']) {
    assert.ok(css.includes(sel), `缺少长聊样式：${sel}`);
  }
  assert.ok(interactions.includes("import { createPortal } from 'react-dom'"));
  assert.ok(interactions.includes('function PortalMenu'));
  assert.ok(interactions.includes('usePortalMenuPosition'));
  assert.ok(interactions.includes('gqi-menu-pop is-portal'));
  assert.match(interactionCss, /\.gqi-menu-pop\.is-portal\s*\{[^}]*position:\s*fixed/s);
  assert.ok(interactions.includes('rect.bottom + 4'));
  assert.ok(interactions.includes('rect.top - height - 4'));
  assert.ok(interactions.includes("addEventListener('scroll', update, true)"));
});

console.log(`\n${passed} group-ui source checks passed.`);
