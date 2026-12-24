import assert from 'node:assert/strict';
import fs from 'node:fs';

/** G05/G06/G07 群聊界面源码检查（不启动 Electron、不调用真实接口、不写用户数据）。 */

const read = (relativePath) => fs.readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8');
const ui = read('src/GroupChat.jsx');
const css = read('src/groupChat.css');
const interactions = read('src/GroupChatInteractions.jsx');
const interactionCss = read('src/groupChatInteractions.css');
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

test('GroupChat：使用 G01 core 的建群/消息/@ 解析，不重复实现数据层', () => {
  assert.match(ui, /from '\.\/groupChatCore\.js'/);
  assert.match(ui, /createGroup\(/);
  assert.match(ui, /appendMessage\(/);
  assert.match(ui, /normalizeGroupChat\(/);
  assert.match(ui, /parseMentions\(/);
  assert.match(ui, /deleteGroup\(/);
});

test('GroupChat：G04 执行器通过 props 接入，支持停止与单成员重试', () => {
  assert.match(ui, /runBurst/);
  assert.match(ui, /cancelBurst/);
  assert.match(ui, /onlyMemberId/);
  assert.match(ui, /failedMessageId/);
  assert.match(ui, /停止本轮/);
  assert.match(ui, /role="alert"/);
});

test('GroupChat：群主发送时先把用户消息写入群，再由执行器生成，不伪造 AI 回复', () => {
  assert.match(ui, /senderType: 'user'/);
  assert.match(ui, /senderId: 'user'/);
  assert.match(ui, /triggerMessage/);
  assert.match(ui, /消息已保存；群聊执行器尚未接入/);
  // 群聊界面不直接调用单聊 IPC，也不读取/展示任何密钥字段
  assert.doesNotMatch(ui, /window\.mingle\.startChat/);
  assert.doesNotMatch(ui, /apiKey|baseUrl|Authorization/);
});

test('GroupChat：建群/成员编辑包含角色卡、接口、模型、启用/静音/移除', () => {
  for (const label of ['新建群聊', '群聊设置', '角色卡', '群名片', '接口', '模型', '启用', '静音', '移除成员', '至少选择 1 个角色卡']) {
    assert.ok(ui.includes(label), `缺少界面文案：${label}`);
  }
  // 只能选择聊天类型接口（过滤 providers）
  assert.match(ui, /provider\.type === 'chat'/);
  // 群成员只能来自角色卡
  assert.match(ui, /群成员只能选择角色卡作为 AI/);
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
  assert.match(ui, /还没有可用的聊天接口/);
  assert.match(ui, /配置接口/);
  assert.match(ui, /这个群还没有 AI 成员/);
  assert.match(ui, /群聊执行器尚未接入/);
  assert.match(ui, /onOpenSettings\?\.\('models', 'chat-api'\)/);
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
  assert.match(ui, /getRemainingBotTurns\(group\)/);
  assert.ok(ui.includes('<GroupChatModesPanel'));
  assert.ok(ui.includes('settings={modeSettings}'));
  assert.ok(ui.includes('onChange={(nextSettings) => setModeSettings(nextSettings)}'));
  assert.ok(ui.includes('settings: modeSettings'));
  assert.ok(ui.includes('settings: draft.settings || {}'));
  assert.ok(ui.includes('settings: draft.settings || latest.settings'));
  assert.ok(ui.includes('onStop={onStop}'));
  assert.ok(ui.includes('running={running}'));
  assert.ok(ui.includes('stopping={stopping}'));
  assert.ok(ui.includes('activeSpeakerName={activeSpeakerName}'));
  assert.ok(ui.includes('remainingTurns={remainingTurns}'));
  assert.ok(ui.includes('onStop={handleStop}'));
  assert.ok(ui.includes('running={activeBusy}'));
  assert.ok(ui.includes('const [modeSettings, setModeSettings]'));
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
});

console.log(`\n${passed} group-ui source checks passed.`);
