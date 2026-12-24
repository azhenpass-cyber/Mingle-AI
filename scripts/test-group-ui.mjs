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

test('单张角色卡建群：只选一张共享角色卡，自动识别角色，不再手动加成员', () => {
  assert.ok(ui.includes('detectCharactersFromWorldBooks'));
  assert.ok(ui.includes('角色卡（群共享）'));
  assert.ok(ui.includes('自动识别'));
  assert.ok(ui.includes('全选'));
  assert.ok(ui.includes('已选'));
  assert.ok(ui.includes('detectCharactersFromWorldBooks(worldBooks, settings, persona)'));
  assert.ok(ui.includes('detectCharactersFromWorldBooks(worldBooks, settings, nextPersona)'));
  // 群级 personaId / singleRoleCard；成员 personaId 同群、source=worldbook、autoDetected=true
  assert.ok(ui.includes('personaId: draft.personaId'));
  assert.ok(ui.includes('singleRoleCard: true'));
  assert.ok(ui.includes("source: 'worldbook'"));
  assert.ok(ui.includes('autoDetected: true'));
  assert.ok(ui.includes("personaName: ''"));
  assert.ok(ui.includes('worldBookIds'));
  // 不再逐个成员选角色卡，也没有“添加成员”行
  assert.equal(ui.includes('addRow'), false);
  assert.equal(ui.includes('UserPlus'), false);
  assert.equal(ui.includes('添加成员'), false);
  assert.equal(ui.includes('群名片'), false);
  assert.equal(ui.includes('至少选择 1 个角色卡'), false);
  // 每个角色可单独选接口/模型，并保留启用/静音（收进更多设置）
  for (const label of ['接口', '模型', '启用', '静音（不主动发言）', '更多设置', '保留成员']) {
    assert.ok(ui.includes(label), `缺少界面文案：${label}`);
  }
  assert.match(ui, /provider\.type === 'chat'/);
  assert.ok(ui.includes('群成员只能来自角色卡与自动识别角色'));
  assert.ok(ui.includes('群成员只能来自角色卡/自动识别角色，不能添加真人'));
  // @ 候选：单卡模式下不把共享 GM 卡名当作成员匹配名/说明，避免 @星澄学园 列出所有成员
  assert.ok(ui.includes('sharedCardMode'));
  assert.ok(ui.includes('...(sharedCardMode ? [] : [member.personaName, persona?.name])'));
  assert.ok(ui.includes('const cardName = !sharedCardMode && persona?.name'));
  // 单卡/自动识别成员：消息头与成员面板都不再显示共享 GM 卡名
  assert.ok(ui.includes('const showRoleCard = Boolean(persona?.name)'));
  assert.ok(ui.includes('&& !sharedCardMode'));
  assert.ok(ui.includes("&& member?.autoDetected !== true"));
  assert.ok(ui.includes('const showRoleCard = Boolean(persona)'));
  assert.ok(ui.includes("&& member.autoDetected !== true"));
  assert.ok(ui.includes('{showRoleCard ? <span className="group-msg-rolecard">'));
});

test('旧群编辑兼容：共享角色卡可重选重新识别，保留接口/模型；旧多角色卡群保持原成员', () => {
  assert.ok(ui.includes('保持旧版多角色卡（不重新识别）'));
  assert.ok(ui.includes('legacyGroup'));
  assert.ok(ui.includes('bindingFromRows'));
  assert.ok(ui.includes('已绑定的接口/模型已保留'));
  assert.ok(ui.includes('重新识别'));
  assert.ok(ui.includes('existingOnly: true'));
  assert.ok(ui.includes('selected: previous ? true : selectAll'));
  assert.ok(ui.includes('personaId: sharedPersonaId'));
  // 旧群保存时保留原成员字段与角色卡
  assert.ok(ui.includes('const source = row.source || {}'));
  assert.ok(ui.includes('personaName: rowPersona.name || source.personaName'));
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
  // 没有自动识别到角色时给出世界书入口，而不是手动加成员
  assert.ok(ui.includes('没有从已启用的世界书里识别到角色'));
  assert.ok(ui.includes("onOpenSettings?.('worldbooks')"));
});

test('App：群聊状态归一、侧边栏入口、群聊页面与 G04 接线', () => {
  assert.match(app, /normalizeGroupChats\(saved\.groupChats\)/);
  assert.match(app, /<GroupSidebarSection/);
  assert.match(app, /<GroupChat/);
  assert.match(app, /runBurst=\{runGroupBurst\}/);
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

console.log(`\n${passed} group-ui source checks passed.`);
