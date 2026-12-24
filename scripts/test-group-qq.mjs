import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { appendMessage, createGroup, setPinned } from '../src/groupChatCore.js';
import {
  QQ_LIMITS,
  appendSystemMessage,
  buildAnnouncementPreview,
  buildPatEvent,
  canDeleteMessage,
  canManageGroup,
  canPinMessage,
  canRecallMessage,
  canReplyToMessage,
  countUnreadMessages,
  createSystemMessage,
  deleteGroupMessage,
  getGroupActorRole,
  getMessagePermissions,
  getPinnedMessages,
  getReplyPreview,
  getReplyTargetMessage,
  getUnreadState,
  isGroupOwner,
  isMentionAll,
  isMessageMentioning,
  isPinnedMessage,
  kickMember,
  markGroupOpened,
  markGroupRead,
  muteMember,
  parseReplyTo,
  patMember,
  recallGroupMessage,
  resolveMentionData,
  setPinnedMessage,
  summarizeMessage,
  togglePinnedMessage,
  unmuteMember,
  updateGroupAnnouncement,
  validateAnnouncement,
} from '../src/groupQQ.js';

let passed = 0;
const test = (name, fn) => {
  try {
    fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    console.error(`FAIL  ${name}`);
    throw error;
  }
};

const clone = (value) => JSON.parse(JSON.stringify(value));
const freeze = (value) => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) freeze(item);
  }
  return value;
};

function makeGroup(overrides = {}) {
  return createGroup({
    id: 'group-qq',
    name: 'G07 测试群',
    createdAt: '2026-12-24T00:00:00.000Z',
    members: [
      { id: 'gm-a', name: '秦书瑶', personaName: '书瑶', providerId: 'prov-a', model: 'model-a' },
      { id: 'gm-b', name: '林夏', providerId: 'prov-b', model: 'model-b' },
    ],
    ...overrides,
  });
}

const at = (minute, second = 0) => new Date(Date.UTC(2026, 11, 24, 0, minute, second)).toISOString();
const userMessage = (id, minute, patch = {}) => ({
  id,
  senderType: 'user',
  senderId: 'user',
  senderName: '群主',
  content: `用户消息 ${id}`,
  createdAt: at(minute),
  ...patch,
});
const botMessage = (id, senderId, minute, patch = {}) => ({
  id,
  senderType: 'bot',
  senderId,
  content: `AI 消息 ${id}`,
  createdAt: at(minute),
  ...patch,
});

// ---------------------------------------------------------------------------
// 1. 系统消息
// ---------------------------------------------------------------------------

test('系统消息：构造、追加、空内容、长度与密钥过滤', () => {
  const base = freeze(makeGroup());
  const snapshot = clone(base);
  const notice = createSystemMessage('  群主更新了群公告  ', {
    createdAt: at(1),
    qqEvent: 'announcement-updated',
    meta: { keep: 1, apiKey: 'sk-qq-secret' },
  });
  assert.match(notice.id, /^msg-/);
  assert.equal(notice.senderType, 'system');
  assert.equal(notice.senderId, 'system');
  assert.equal(notice.senderName, '系统');
  assert.equal(notice.content, '群主更新了群公告');
  assert.equal(notice.meta.keep, 1);
  assert.equal(notice.meta.qqEvent, 'announcement-updated');
  assert.ok(!JSON.stringify(notice).includes('sk-qq'));

  const appended = appendSystemMessage(base, '群主创建了群聊');
  assert.equal(appended.messages.length, 1);
  assert.equal(appended.messages.at(-1).senderType, 'system');
  assert.equal(appended.messages.at(-1).content, '群主创建了群聊');
  assert.notEqual(appended, base);
  assert.deepEqual(base, snapshot);

  assert.equal(appendSystemMessage(base, '   '), base);
  assert.equal(createSystemMessage(''), null);
  assert.equal(createSystemMessage({}), null);
  assert.equal(createSystemMessage('x'.repeat(QQ_LIMITS.systemMessageChars + 10)).content.length, QQ_LIMITS.systemMessageChars);
  assert.equal(JSON.stringify(appendSystemMessage(base, '通知', { meta: { apiKey: 'sk-other' } })).includes('sk-other'), false);
  assert.equal(appendSystemMessage(null, 'x'), null);
});

// ---------------------------------------------------------------------------
// 2. 引用
// ---------------------------------------------------------------------------

test('引用：replyTo 解析、安全摘要、预览截断与非法目标', () => {
  let group = makeGroup();
  group = appendMessage(group, {
    ...userMessage('m1', 1),
    content: '看这张图，内容不要泄露',
    images: [{ id: 'img-1', data: 'data:image/png;base64,AAAA', apiKey: 'sk-img' }],
    meta: { apiKey: 'sk-meta' },
  });
  group = appendMessage(group, botMessage('m2', 'gm-a', 2, { content: '收到', replyTo: 'm1' }));
  group = freeze(group);
  const snapshot = clone(group);
  const message = group.messages.find((item) => item.id === 'm2');

  assert.equal(parseReplyTo(' m1 '), 'm1');
  assert.equal(parseReplyTo(message), 'm1');
  assert.equal(parseReplyTo({ replyTo: ' m1 ' }), 'm1');
  assert.equal(parseReplyTo({}), '');
  assert.equal(parseReplyTo(null), '');
  assert.equal(getReplyTargetMessage(group, message).id, 'm1');

  const preview = getReplyPreview(group, message, { previewChars: 20 });
  assert.equal(preview.messageId, 'm1');
  assert.equal(preview.found, true);
  assert.equal(preview.deleted, false);
  assert.equal(preview.senderName, '群主');
  assert.equal(preview.imageCount, 1);
  assert.equal(preview.hasImages, true);
  assert.match(preview.contentPreview, /看这张图/);
  assert.ok(!/base64|data:image|sk-/.test(JSON.stringify(preview)));

  const summary = summarizeMessage(group.messages[0]);
  assert.equal(summary.hasImages, true);
  assert.equal(summary.imageCount, 1);
  assert.ok(!/base64|data:image|sk-/.test(JSON.stringify(summary)));

  assert.equal(getReplyPreview(group, null), null);
  assert.equal(getReplyPreview(group, ''), null);
  assert.equal(getReplyPreview(null, 'm1'), null);
  const missing = getReplyPreview(group, 'm-404');
  assert.equal(missing.found, false);
  assert.equal(missing.deleted, true);
  assert.equal(missing.contentPreview, '原消息已删除');

  const later = appendMessage(group, botMessage('m-long', 'gm-b', 3, { content: '一'.repeat(200) }));
  const longPreview = getReplyPreview(later, { replyTo: 'm-long' }, { previewChars: 10 });
  assert.equal(longPreview.contentPreview.length, 11);
  assert.ok(longPreview.contentPreview.endsWith('…'));
  assert.deepEqual(group, snapshot);
});

// ---------------------------------------------------------------------------
// 3. @ 提及
// ---------------------------------------------------------------------------

test('@：@成员/@全体解析、正文回退、邮箱/自己/系统不误判', () => {
  const group = makeGroup();
  const data = resolveMentionData('@秦书瑶 晚上好 @全体成员 @不存在', group);
  assert.deepEqual(data.memberIds, ['gm-a']);
  assert.equal(data.all, true);
  assert.deepEqual(data.mentions, ['gm-a', 'all']);
  assert.equal(data.cleanText, '晚上好 @不存在');
  assert.equal(data.originalText, '@秦书瑶 晚上好 @全体成员 @不存在');

  const byId = resolveMentionData('@gm-b 在吗', group);
  assert.deepEqual(byId.memberIds, ['gm-b']);
  assert.equal(byId.all, false);
  assert.deepEqual(byId.mentions, ['gm-b']);
  assert.equal(byId.cleanText, '在吗');

  const userMsg = {
    id: 'u1', senderType: 'user', senderId: 'user', content: '@秦书瑶 在吗', mentions: ['gm-a'],
  };
  assert.equal(isMessageMentioning(userMsg, 'gm-a'), true);
  assert.equal(isMessageMentioning(userMsg, 'user'), false);

  const botAll = { senderType: 'bot', senderId: 'gm-b', content: '@全体成员 开会', mentions: [] };
  assert.equal(isMentionAll(botAll, { group }), true);
  assert.equal(isMessageMentioning(botAll, 'user', { group }), true);
  assert.equal(isMessageMentioning(botAll, 'gm-a', { group }), true);

  const botMention = { senderType: 'bot', senderId: 'gm-b', content: '@秦书瑶 你好', mentions: [] };
  assert.equal(isMentionAll(botMention, { group }), false);
  assert.equal(isMessageMentioning(botMention, 'gm-a', { group }), true);
  assert.equal(isMessageMentioning(botMention, 'gm-b', { group }), false);

  const email = { senderType: 'bot', senderId: 'gm-b', content: '联系 foo@秦书瑶.com', mentions: [] };
  assert.equal(isMessageMentioning(email, 'gm-a', { group }), false);
  const emailUser = { senderType: 'bot', senderId: 'gm-b', content: '联系 foo@群主.com', mentions: [] };
  assert.equal(isMessageMentioning(emailUser, 'user', { group }), false);

  const own = {
    senderType: 'user', senderId: 'user', content: '@秦书瑶 我自己的消息', mentions: ['gm-a'],
  };
  assert.equal(isMessageMentioning(own, 'gm-a'), true);
  assert.equal(isMessageMentioning(own, 'user'), false);
  const selfAll = {
    senderType: 'user', senderId: 'user', content: '@全体成员 通知', mentions: ['all'],
  };
  assert.equal(isMessageMentioning(selfAll, 'user'), false);
  assert.equal(isMessageMentioning(selfAll, 'user', { includeOwn: true }), true);

  const system = { senderType: 'system', senderId: 'system', content: '@全体成员', mentions: ['all'] };
  assert.equal(isMessageMentioning(system, 'user'), false);
  assert.equal(isMentionAll(system), false);
});

// ---------------------------------------------------------------------------
// 4. 消息权限
// ---------------------------------------------------------------------------

test('消息权限：群主可删任意消息；AI 只能撤回自己在时限内的消息', () => {
  let group = makeGroup();
  group = appendMessage(group, userMessage('u1', 1));
  group = appendMessage(group, botMessage('b1', 'gm-a', 2));
  group = appendMessage(group, createSystemMessage('系统提示', { id: 's1', createdAt: at(3) }));
  group = freeze(group);

  const ownerOnBot = getMessagePermissions(group, 'b1', 'user', { now: at(10) });
  assert.equal(ownerOnBot.role, 'owner');
  assert.equal(ownerOnBot.canDelete, true);
  assert.equal(ownerOnBot.canPin, true);
  assert.equal(ownerOnBot.canReply, true);
  assert.equal(ownerOnBot.canRecall, false);
  assert.equal(ownerOnBot.reasons.recall, 'not-sender');

  const ownerOnOwn = getMessagePermissions(group, 'u1', 'user', { now: at(10) });
  assert.equal(ownerOnOwn.canRecall, true);
  assert.equal(ownerOnOwn.canDelete, true);

  const aiOwn = getMessagePermissions(group, 'b1', 'gm-a', { now: at(3) });
  assert.equal(aiOwn.role, 'member');
  assert.equal(aiOwn.canDelete, false);
  assert.equal(aiOwn.canPin, false);
  assert.equal(aiOwn.canRecall, true);
  assert.equal(aiOwn.canReply, true);
  assert.equal(aiOwn.reasons.delete, 'not-owner');

  const aiExpired = getMessagePermissions(group, 'b1', 'gm-a', { now: at(10) });
  assert.equal(aiExpired.canRecall, false);
  assert.equal(aiExpired.reasons.recall, 'recall-expired');

  const otherAi = getMessagePermissions(group, 'b1', 'gm-b', { now: at(3) });
  assert.equal(otherAi.canRecall, false);
  assert.equal(otherAi.reasons.recall, 'not-sender');

  const ownerOnSystem = getMessagePermissions(group, 's1', 'user');
  assert.equal(ownerOnSystem.canDelete, true);
  assert.equal(ownerOnSystem.canPin, true);
  assert.equal(ownerOnSystem.canRecall, false);
  assert.equal(ownerOnSystem.reasons.recall, 'system-message');

  const unknown = getMessagePermissions(group, 'b1', 'gm-x');
  assert.equal(unknown.role, null);
  assert.equal(unknown.canDelete, false);
  assert.equal(unknown.canRecall, false);
  assert.equal(unknown.canPin, false);
  assert.equal(unknown.canReply, false);
  assert.equal(unknown.reasons.delete, 'invalid-actor');

  const missing = getMessagePermissions(group, 'missing', 'user');
  assert.equal(missing.canDelete, false);
  assert.equal(missing.canReply, false);
  assert.equal(missing.reason, 'message-not-found');

  assert.equal(canDeleteMessage(group, 'b1'), true);
  assert.equal(canRecallMessage(group, 'u1'), true);
  assert.equal(canPinMessage(group, 'b1'), true);
  assert.equal(canReplyToMessage(group, 's1'), true);

  const withPlaceholder = appendMessage(group, createSystemMessage('更早的 2 条群消息已省略', {
    id: 'ph',
    createdAt: at(4),
    meta: { summaryPlaceholder: true },
  }));
  const placeholderPerms = getMessagePermissions(withPlaceholder, 'ph', 'user');
  assert.equal(placeholderPerms.canReply, false);
  assert.equal(placeholderPerms.reasons.reply, 'summary-placeholder');
  assert.equal(placeholderPerms.canDelete, true);
});

// ---------------------------------------------------------------------------
// 5. 角色 / AI 管理限制
// ---------------------------------------------------------------------------

test('群管理权限：只有 user 是群主，AI 不能删除/置顶/禁言/踢人/改公告/拍人', () => {
  let group = makeGroup();
  group = appendMessage(group, userMessage('m1', 1));
  group = freeze(group);
  const snapshot = clone(group);

  assert.equal(getGroupActorRole(group, 'user'), 'owner');
  assert.equal(getGroupActorRole(group, 'gm-a'), 'member');
  assert.equal(getGroupActorRole(group, 'gm-x'), null);
  assert.equal(isGroupOwner(group, 'user'), true);
  assert.equal(isGroupOwner(group, 'gm-a'), false);
  assert.equal(canManageGroup(group, 'user'), true);
  assert.equal(canManageGroup(group, 'gm-a'), false);

  const results = [
    muteMember(group, 'gm-b', { actorId: 'gm-a' }),
    unmuteMember(group, 'gm-b', { actorId: 'gm-a' }),
    kickMember(group, 'gm-b', { actorId: 'gm-a' }),
    updateGroupAnnouncement(group, '公告', { actorId: 'gm-a' }),
    setPinnedMessage(group, 'm1', true, { actorId: 'gm-a' }),
    togglePinnedMessage(group, 'm1', { actorId: 'gm-a' }),
    deleteGroupMessage(group, 'm1', { actorId: 'gm-a' }),
    recallGroupMessage(group, 'm1', { actorId: 'gm-a' }),
    patMember(group, 'gm-b', { actorId: 'gm-a' }),
  ];
  for (const result of results) {
    assert.equal(result.ok, false);
    assert.equal(result.code, 'forbidden');
    assert.equal(result.group, group);
  }
  assert.equal(getMessagePermissions(group, 'm1', 'gm-a').canDelete, false);
  assert.equal(getMessagePermissions(group, 'm1', 'gm-a').canPin, false);
  assert.deepEqual(group, snapshot);
});

// ---------------------------------------------------------------------------
// 6. 禁言 / 解除
// ---------------------------------------------------------------------------

test('禁言/解除：群主操作、系统消息、幂等、AI 无权限、不改入参', () => {
  const base = freeze(makeGroup());
  const snapshot = clone(base);

  const muted = muteMember(base, 'gm-a');
  assert.equal(muted.ok, true);
  assert.equal(muted.code, 'ok');
  assert.equal(muted.changed, true);
  assert.equal(muted.group.members.find((member) => member.id === 'gm-a').muted, true);
  assert.equal(muted.systemMessage.senderType, 'system');
  assert.match(muted.systemMessage.content, /群主已禁言/);
  assert.match(muted.systemMessage.content, /秦书瑶/);
  assert.equal(muted.systemMessage.meta.qqEvent, 'member-muted');
  assert.equal(muted.group.messages.at(-1).id, muted.systemMessage.id);

  const again = muteMember(muted.group, 'gm-a');
  assert.equal(again.ok, true);
  assert.equal(again.code, 'no-change');
  assert.equal(again.changed, false);
  assert.equal(again.group, muted.group);
  assert.equal(again.systemMessage, null);

  const denied = muteMember(base, 'gm-a', { actorId: 'gm-b' });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'forbidden');
  assert.equal(denied.group, base);

  const missing = muteMember(base, 'gm-x');
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'member-not-found');
  assert.equal(missing.group, base);

  const unmuted = unmuteMember(muted.group, 'gm-a');
  assert.equal(unmuted.ok, true);
  assert.equal(unmuted.changed, true);
  assert.equal(unmuted.group.members.find((member) => member.id === 'gm-a').muted, false);
  assert.match(unmuted.systemMessage.content, /群主已解除/);
  assert.match(unmuted.systemMessage.content, /秦书瑶/);
  assert.equal(unmuted.systemMessage.meta.qqEvent, 'member-unmuted');

  const noChange = unmuteMember(base, 'gm-a');
  assert.equal(noChange.ok, true);
  assert.equal(noChange.code, 'no-change');
  assert.equal(noChange.changed, false);
  assert.equal(noChange.group, base);
  assert.equal(noChange.systemMessage, null);
  assert.deepEqual(base, snapshot);
});

// ---------------------------------------------------------------------------
// 7. 踢出成员
// ---------------------------------------------------------------------------

test('踢出成员：保留历史/置顶/usage、系统消息、空群提示、AI 无权限', () => {
  let base = makeGroup({
    usage: { turns: 2, byMember: { 'gm-a': { turns: 1, promptTokens: 10, completionTokens: 20, cost: 0.1 } } },
  });
  base = appendMessage(base, userMessage('m1', 1));
  base = appendMessage(base, botMessage('m2', 'gm-a', 2));
  base = setPinned(base, 'm1', true);
  base = freeze(base);
  const snapshot = clone(base);

  const result = kickMember(base, 'gm-a');
  assert.equal(result.ok, true);
  assert.equal(result.changed, true);
  assert.deepEqual(result.group.members.map((member) => member.id), ['gm-b']);
  assert.equal(result.group.messages.filter((message) => message.id === 'm1' || message.id === 'm2').length, 2);
  assert.deepEqual(result.group.pinned, ['m1']);
  assert.equal(result.group.usage.byMember['gm-a'].turns, 1);
  assert.equal(result.group.usage.byMember['gm-a'].cost, 0.1);
  assert.match(result.systemMessage.content, /群主将 秦书瑶 移出了群聊/);
  assert.equal(result.systemMessage.meta.qqEvent, 'member-kicked');
  assert.equal(result.remainingMembers, 1);
  assert.equal(result.empty, false);
  assert.equal(result.warning, '');

  const denied = kickMember(base, 'gm-a', { actorId: 'gm-b' });
  assert.equal(denied.code, 'forbidden');
  assert.equal(denied.group, base);
  const missing = kickMember(base, 'gm-x');
  assert.equal(missing.code, 'member-not-found');
  const kickOwner = kickMember(base, 'user');
  assert.equal(kickOwner.code, 'member-not-found');
  assert.equal(kickOwner.group, base);

  const last = kickMember(result.group, 'gm-b');
  assert.equal(last.ok, true);
  assert.equal(last.empty, true);
  assert.deepEqual(last.group.members, []);
  assert.match(last.warning, /没有 AI 成员/);
  assert.equal(last.systemMessage.meta.remainingMembers, 0);
  assert.equal(last.group.messages.filter((message) => message.id === 'm1' || message.id === 'm2').length, 2);
  assert.deepEqual(base, snapshot);
});

// ---------------------------------------------------------------------------
// 8. 删除消息
// ---------------------------------------------------------------------------

test('删除消息：群主可删任意消息、清理置顶、引用变已删除、系统提示不泄露原文与图片', () => {
  let group = makeGroup();
  group = appendMessage(group, {
    ...userMessage('m1', 1),
    content: '秘密内容-abc',
    images: [{ id: 'img-1', data: 'data:image/png;base64,AAAA', apiKey: 'sk-img' }],
  });
  group = appendMessage(group, botMessage('m2', 'gm-a', 2, { content: '回复引用', replyTo: 'm1' }));
  group = appendMessage(group, botMessage('m3', 'gm-b', 3, { content: '后续消息' }));
  group = setPinned(group, 'm1', true);
  group = setPinned(group, 'm2', true);
  group = freeze(group);
  const snapshot = clone(group);

  const result = deleteGroupMessage(group, 'm1');
  assert.equal(result.ok, true);
  assert.equal(result.action, 'delete');
  assert.equal(result.changed, true);
  assert.equal(result.removedMessageId, 'm1');
  assert.equal(result.target.id, 'm1');
  assert.equal(result.target.imageCount, 1);
  assert.equal(result.removedImageCount, 1);
  assert.equal(result.wasPinned, true);
  assert.deepEqual(result.affectedReplyIds, ['m2']);
  assert.equal(result.group.messages.some((message) => message.id === 'm1'), false);
  assert.equal(result.group.pinned.includes('m1'), false);
  assert.equal(result.group.pinned.includes('m2'), true);
  assert.equal(result.systemMessage.senderType, 'system');
  assert.equal(result.systemMessage.content, '群主删除了一条消息');
  assert.equal(result.systemMessage.meta.qqEvent, 'message-deleted');
  assert.equal(result.systemMessage.content.includes('秘密内容-abc'), false);
  assert.ok(!/base64|data:image|sk-/.test(JSON.stringify(result)));
  assert.equal(result.group.messages.at(-1).id, result.systemMessage.id);

  const deletedPreview = getReplyPreview(result.group, 'm1');
  assert.equal(deletedPreview.found, false);
  assert.equal(deletedPreview.deleted, true);
  assert.equal(deletedPreview.contentPreview, '原消息已删除');
  const replySource = result.group.messages.find((message) => message.id === 'm2');
  assert.equal(getReplyPreview(result.group, replySource).deleted, true);

  const botDeleted = deleteGroupMessage(result.group, 'm2');
  assert.equal(botDeleted.ok, true);
  assert.equal(botDeleted.target.senderName, '秦书瑶');
  assert.deepEqual(botDeleted.group.pinned, []);
  assert.equal(botDeleted.systemMessage.content, '群主删除了一条消息');

  const beforeSystemDelete = botDeleted.group.messages.length;
  const systemDeleted = deleteGroupMessage(botDeleted.group, botDeleted.systemMessage.id);
  assert.equal(systemDeleted.ok, true);
  assert.equal(systemDeleted.systemMessage, null);
  assert.equal(systemDeleted.group.messages.length, beforeSystemDelete - 1);

  const silentBase = freeze(appendMessage(makeGroup(), botMessage('m-silent', 'gm-b', 1, { content: '静默删除' })));
  const silent = deleteGroupMessage(silentBase, 'm-silent', { silent: true });
  assert.equal(silent.ok, true);
  assert.equal(silent.systemMessage, null);
  assert.deepEqual(silent.group.messages, []);

  const denied = deleteGroupMessage(group, 'm2', { actorId: 'gm-a' });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'forbidden');
  assert.equal(denied.group, group);
  const missing = deleteGroupMessage(group, 'm-404');
  assert.equal(missing.code, 'message-not-found');
  assert.equal(missing.group, group);
  assert.deepEqual(group, snapshot);
});

// ---------------------------------------------------------------------------
// 9. 撤回
// ---------------------------------------------------------------------------

test('撤回：自己的消息、时限、群主无时限、不能撤回他人', () => {
  let group = makeGroup();
  group = appendMessage(group, userMessage('m-user', 1));
  group = appendMessage(group, botMessage('m-bot', 'gm-a', 2));
  group = appendMessage(group, botMessage('m-other', 'gm-b', 3));
  group = freeze(group);
  const snapshot = clone(group);

  const ownerRecall = recallGroupMessage(group, 'm-user');
  assert.equal(ownerRecall.ok, true);
  assert.equal(ownerRecall.action, 'recall');
  assert.equal(ownerRecall.target.id, 'm-user');
  assert.equal(ownerRecall.systemMessage.content, '群主撤回了一条消息');
  assert.equal(ownerRecall.systemMessage.meta.qqEvent, 'message-recalled');
  assert.equal(ownerRecall.group.messages.some((message) => message.id === 'm-user'), false);

  const aiOwn = recallGroupMessage(group, 'm-bot', { actorId: 'gm-a', now: at(3) });
  assert.equal(aiOwn.ok, true);
  assert.equal(aiOwn.systemMessage.content, '秦书瑶撤回了一条消息');

  const expired = recallGroupMessage(group, 'm-bot', { actorId: 'gm-a', now: at(10) });
  assert.equal(expired.ok, false);
  assert.equal(expired.code, 'forbidden');
  assert.equal(expired.reason, 'recall-expired');
  assert.match(expired.error, /撤回时限/);
  assert.equal(expired.group, group);

  const otherAi = recallGroupMessage(group, 'm-user', { actorId: 'gm-a', now: at(3) });
  assert.equal(otherAi.ok, false);
  assert.equal(otherAi.reason, 'not-sender');

  const ownerOther = recallGroupMessage(group, 'm-bot');
  assert.equal(ownerOther.ok, false);
  assert.equal(ownerOther.reason, 'not-sender');

  const missing = recallGroupMessage(group, 'm-404');
  assert.equal(missing.code, 'message-not-found');
  assert.deepEqual(group, snapshot);
});

// ---------------------------------------------------------------------------
// 10. 公告校验
// ---------------------------------------------------------------------------

test('公告校验：去空白、2000 字上限、空值清空、非文本拒绝与摘要', () => {
  const ok = validateAnnouncement('  公告一\n公告二  ');
  assert.equal(ok.ok, true);
  assert.equal(ok.code, 'ok');
  assert.equal(ok.value, '公告一\n公告二');
  assert.equal(ok.length, 7);
  assert.equal(ok.limit, 2000);
  assert.equal(ok.remaining, 1993);

  const exact = validateAnnouncement('字'.repeat(QQ_LIMITS.announcementChars));
  assert.equal(exact.ok, true);
  assert.equal(exact.length, QQ_LIMITS.announcementChars);
  assert.equal(exact.remaining, 0);

  const tooLong = validateAnnouncement('字'.repeat(QQ_LIMITS.announcementChars + 1));
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.code, 'too-long');
  assert.equal(tooLong.tooLong, true);
  assert.equal(tooLong.length, 2001);
  assert.equal(tooLong.remaining, 0);
  assert.match(tooLong.error, /2000/);

  const empty = validateAnnouncement('   ');
  assert.equal(empty.ok, true);
  assert.equal(empty.code, 'empty');
  assert.equal(empty.value, '');
  assert.equal(validateAnnouncement(null).ok, true);
  assert.equal(validateAnnouncement(undefined).code, 'empty');

  const invalid = validateAnnouncement({});
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, 'invalid-text');

  assert.equal(buildAnnouncementPreview('第一行\n第二行'), '第一行 第二行');
  const preview = buildAnnouncementPreview('甲'.repeat(100), 10);
  assert.equal(preview.length, 11);
  assert.ok(preview.endsWith('…'));
});

// ---------------------------------------------------------------------------
// 11. 公告更新
// ---------------------------------------------------------------------------

test('公告更新：写入/系统消息/清空/无变化/超长/AI 无权限/不改入参', () => {
  const base = freeze(makeGroup());
  const snapshot = clone(base);

  const updated = updateGroupAnnouncement(base, '  十点熄灯  ');
  assert.equal(updated.ok, true);
  assert.equal(updated.code, 'ok');
  assert.equal(updated.changed, true);
  assert.equal(updated.group.announcement, '十点熄灯');
  assert.equal(updated.systemMessage.content, '群主更新了群公告：十点熄灯');
  assert.equal(updated.systemMessage.meta.qqEvent, 'announcement-updated');
  assert.equal(updated.systemMessage.senderType, 'system');
  assert.equal(updated.group.messages.at(-1).id, updated.systemMessage.id);

  const noChange = updateGroupAnnouncement(updated.group, '十点熄灯');
  assert.equal(noChange.ok, true);
  assert.equal(noChange.code, 'no-change');
  assert.equal(noChange.changed, false);
  assert.equal(noChange.group, updated.group);
  assert.equal(noChange.systemMessage, null);

  const tooLong = updateGroupAnnouncement(updated.group, '字'.repeat(QQ_LIMITS.announcementChars + 1));
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.code, 'too-long');
  assert.equal(tooLong.group, updated.group);
  assert.equal(tooLong.group.announcement, '十点熄灯');

  const invalid = updateGroupAnnouncement(updated.group, 123);
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, 'invalid-text');
  assert.equal(invalid.group, updated.group);

  const denied = updateGroupAnnouncement(updated.group, 'AI 不能改公告', { actorId: 'gm-a' });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'forbidden');
  assert.equal(denied.group, updated.group);

  const cleared = updateGroupAnnouncement(updated.group, '   ');
  assert.equal(cleared.ok, true);
  assert.equal(cleared.changed, true);
  assert.equal(cleared.cleared, true);
  assert.equal(cleared.group.announcement, '');
  assert.equal(cleared.systemMessage.content, '群主清空了群公告');
  assert.equal(cleared.systemMessage.meta.qqEvent, 'announcement-cleared');

  const clearAgain = updateGroupAnnouncement(cleared.group, '');
  assert.equal(clearAgain.ok, true);
  assert.equal(clearAgain.code, 'no-change');
  assert.equal(clearAgain.changed, false);
  assert.equal(clearAgain.group, cleared.group);
  assert.deepEqual(base, snapshot);
});

// ---------------------------------------------------------------------------
// 12. 置顶消息
// ---------------------------------------------------------------------------

test('置顶：群主置顶/取消、上限挤出、摘要安全、AI 无权限、未知消息', () => {
  let group = makeGroup();
  group = appendMessage(group, {
    ...botMessage('m1', 'gm-a', 1, { content: '带图消息' }),
    images: [{ data: 'data:image/png;base64,BBBB', apiKey: 'sk-img' }],
  });
  group = appendMessage(group, botMessage('m2', 'gm-b', 2, { content: '第二条' }));
  group = appendMessage(group, botMessage('m3', 'gm-a', 3, { content: '第三条' }));
  group = appendMessage(group, botMessage('m4', 'gm-b', 4, { content: '第四条' }));
  group = freeze(group);
  const snapshot = clone(group);

  const p1 = setPinnedMessage(group, 'm1');
  assert.equal(p1.ok, true);
  assert.equal(p1.pinned, true);
  assert.equal(p1.changed, true);
  assert.equal(p1.systemMessage, null);
  assert.deepEqual(p1.group.pinned, ['m1']);
  assert.equal(p1.limit, QQ_LIMITS.pinnedMessages);
  assert.equal(isPinnedMessage(p1.group, 'm1'), true);
  assert.equal(isPinnedMessage(group, 'm1'), false);

  const p2 = setPinnedMessage(p1.group, 'm2', true, { maxPinned: 2 });
  assert.deepEqual(p2.group.pinned, ['m1', 'm2']);
  const p3 = setPinnedMessage(p2.group, 'm3', true, { maxPinned: 2 });
  assert.equal(p3.ok, true);
  assert.deepEqual(p3.group.pinned, ['m2', 'm3']);
  assert.deepEqual(p3.evictedMessageIds, ['m1']);
  assert.equal(p3.limit, 2);

  const list = getPinnedMessages(p3.group);
  assert.deepEqual(list.map((message) => message.id), ['m2', 'm3']);
  assert.equal(list.every((message) => message.pinned === true), true);
  assert.ok(!/base64|data:image|sk-/.test(JSON.stringify(list)));
  const imageList = getPinnedMessages(p1.group);
  assert.equal(imageList[0].imageCount, 1);
  assert.ok(!/base64|data:image|sk-/.test(JSON.stringify(imageList)));

  const unpinned = togglePinnedMessage(p3.group, 'm3');
  assert.equal(unpinned.ok, true);
  assert.equal(unpinned.pinned, false);
  assert.equal(unpinned.changed, true);
  assert.deepEqual(unpinned.group.pinned, ['m2']);
  assert.deepEqual(p3.group.pinned, ['m2', 'm3']);

  const pinnedAgain = setPinnedMessage(p3.group, 'm2', true, { maxPinned: 2 });
  assert.equal(pinnedAgain.ok, true);
  assert.equal(pinnedAgain.code, 'no-change');
  assert.equal(pinnedAgain.changed, false);
  assert.equal(pinnedAgain.group, p3.group);
  assert.deepEqual(pinnedAgain.evictedMessageIds, []);

  const denied = setPinnedMessage(p3.group, 'm1', true, { actorId: 'gm-a' });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'forbidden');
  assert.equal(denied.group, p3.group);

  const missing = setPinnedMessage(p3.group, 'm-404');
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'message-not-found');

  const zero = setPinnedMessage(group, 'm1', true, { maxPinned: 0 });
  assert.equal(zero.ok, false);
  assert.equal(zero.code, 'limit');
  assert.equal(zero.group, group);
  assert.deepEqual(group, snapshot);
});

// ---------------------------------------------------------------------------
// 13. 未读 / @ 高亮
// ---------------------------------------------------------------------------

test('未读：排除系统/自己/skipped、游标计数、readMap 兼容、@ 高亮与时间兜底', () => {
  let group = makeGroup();
  group = appendMessage(group, userMessage('m1', 1, { content: '我发的' }));
  group = appendMessage(group, botMessage('m2', 'gm-a', 2, { content: '大家好' }));
  group = appendMessage(group, createSystemMessage('系统提示', { id: 'm3', createdAt: at(3) }));
  group = appendMessage(group, botMessage('m4', 'gm-b', 4, { content: '@秦书瑶 你好' }));
  group = appendMessage(group, botMessage('m5', 'gm-a', 5, { content: '@全体成员 开会' }));
  group = appendMessage(group, botMessage('m6', 'gm-a', 6, { content: 'PASS', status: 'skipped' }));
  group = freeze(group);
  const snapshot = clone(group);

  const all = getUnreadState(group, { readMap: {} });
  assert.equal(all.readerId, 'user');
  assert.equal(all.total, 6);
  assert.equal(all.count, 3);
  assert.deepEqual(all.unreadMessageIds, ['m2', 'm4', 'm5']);
  assert.equal(all.mentionCount, 1);
  assert.deepEqual(all.mentionMessageIds, ['m5']);
  assert.deepEqual(all.unreadMentionMessageIds, ['m5']);
  assert.deepEqual(all.highlightedMessageIds, ['m5']);
  assert.equal(all.hasMention, true);

  const member = getUnreadState(group, { readerId: 'gm-a', marker: 'm1' });
  assert.equal(member.count, 1);
  assert.deepEqual(member.unreadMessageIds, ['m4']);
  assert.equal(member.mentionCount, 1);
  assert.deepEqual(member.mentionMessageIds, ['m4']);

  const marker = getUnreadState(group, { marker: 'm2' });
  assert.equal(marker.count, 2);
  assert.deepEqual(marker.unreadMessageIds, ['m4', 'm5']);
  assert.equal(marker.mentionCount, 1);

  const viaReadMap = getUnreadState(group, { [group.id]: 'm2' });
  assert.equal(viaReadMap.count, 2);
  const viaReadMapOption = getUnreadState(group, { readMap: { [group.id]: 'm2' } });
  assert.equal(viaReadMapOption.count, 2);
  assert.equal(countUnreadMessages(group, { [group.id]: 'm2' }), 2);

  const missingMarker = getUnreadState(group, { marker: 'm-404' });
  assert.equal(missingMarker.count, 3);

  const timeBased = getUnreadState(group, { lastReadAt: at(4) });
  assert.equal(timeBased.count, 1);
  assert.deepEqual(timeBased.unreadMessageIds, ['m5']);
  assert.equal(timeBased.mentionCount, 1);

  const opened = markGroupOpened(group, { now: at(7) });
  const afterOpen = getUnreadState(group, { readState: opened });
  assert.equal(afterOpen.count, 0);
  assert.equal(afterOpen.mentionCount, 0);
  assert.equal(afterOpen.hasMention, false);
  assert.deepEqual(afterOpen.mentionMessageIds, ['m5']);
  assert.deepEqual(afterOpen.highlightedMessageIds, ['m5']);
  assert.deepEqual(group, snapshot);
});

// ---------------------------------------------------------------------------
// 14. 打开清零与空群
// ---------------------------------------------------------------------------

test('打开清零：markGroupOpened 生成游标、不改群、之后新消息重新计未读、空群不误判', () => {
  let group = makeGroup();
  group = appendMessage(group, botMessage('m1', 'gm-a', 1));
  group = appendMessage(group, botMessage('m2', 'gm-a', 2));
  group = freeze(group);
  const snapshot = clone(group);

  const opened = markGroupOpened(group, { now: at(3) });
  assert.equal(opened.groupId, group.id);
  assert.equal(opened.readerId, 'user');
  assert.equal(opened.marker, 'm2');
  assert.equal(opened.lastReadMessageId, 'm2');
  assert.equal(opened.readAt, at(3));
  assert.equal(opened.openedAt, at(3));
  assert.deepEqual(opened.readMessageIds, ['m1', 'm2']);
  assert.equal(countUnreadMessages(group, { readState: opened }), 0);
  assert.deepEqual(group, snapshot);

  const withNew = appendMessage(group, botMessage('m3', 'gm-a', 4));
  assert.equal(countUnreadMessages(withNew, { readState: opened }), 1);
  assert.deepEqual(getUnreadState(withNew, { readState: opened }).unreadMessageIds, ['m3']);

  const empty = makeGroup();
  const emptyOpened = markGroupOpened(empty, { now: at(3) });
  assert.equal(emptyOpened.marker, '');
  assert.deepEqual(emptyOpened.readMessageIds, []);
  assert.equal(markGroupOpened(null), null);
  assert.equal(markGroupRead, markGroupOpened);

  const emptyWithMessage = appendMessage(empty, botMessage('m1', 'gm-a', 3, { createdAt: at(3) }));
  assert.equal(countUnreadMessages(emptyWithMessage, { readState: emptyOpened }), 1);
});

// ---------------------------------------------------------------------------
// 15. 拍一拍
// ---------------------------------------------------------------------------

test('拍一拍：基础触发数据、后缀、系统消息、静音提示、AI 无权限与非法目标', () => {
  const base = freeze(makeGroup());
  const snapshot = clone(base);

  const event = buildPatEvent(base, 'gm-a', { suffix: '的肩膀', at: at(5) });
  assert.match(event.id, /^pat-/);
  assert.equal(event.groupId, base.id);
  assert.equal(event.actorId, 'user');
  assert.equal(event.actorName, '群主');
  assert.equal(event.targetId, 'gm-a');
  assert.equal(event.targetName, '秦书瑶');
  assert.equal(event.suffix, '的肩膀');
  assert.equal(event.text, '群主拍了拍 秦书瑶的肩膀');
  assert.equal(event.replyAllowed, true);
  assert.equal(event.trigger.type, 'pat');
  assert.equal(event.trigger.memberId, 'gm-a');
  assert.match(event.trigger.prompt, /群主拍了拍 秦书瑶的肩膀/);

  const longSuffix = buildPatEvent(base, 'gm-a', { suffix: 'x'.repeat(100) });
  assert.equal(longSuffix.suffix.length, QQ_LIMITS.patSuffixChars);
  assert.equal(buildPatEvent(base, 'gm-x'), null);
  assert.equal(buildPatEvent(base, 'gm-a', { actorId: 'gm-x' }), null);

  const result = patMember(base, 'gm-b', { suffix: '的后背', at: at(5) });
  assert.equal(result.ok, true);
  assert.equal(result.changed, true);
  assert.equal(result.event.targetId, 'gm-b');
  assert.equal(result.systemMessage.senderType, 'system');
  assert.equal(result.systemMessage.content, '群主拍了拍 林夏的后背');
  assert.equal(result.systemMessage.meta.qqEvent, 'pat');
  assert.equal(result.group.messages.length, 1);
  assert.equal(result.group.messages.at(-1).id, result.systemMessage.id);
  assert.equal(result.replyAllowed, true);

  const mutedGroup = freeze(createGroup({
    id: 'group-muted',
    name: '静音群',
    createdAt: at(0),
    members: [{ id: 'gm-a', name: '秦书瑶', muted: true }],
  }));
  const mutedEvent = buildPatEvent(mutedGroup, 'gm-a');
  assert.equal(mutedEvent.replyAllowed, false);
  const mutedPat = patMember(mutedGroup, 'gm-a');
  assert.equal(mutedPat.ok, true);
  assert.equal(mutedPat.event.replyAllowed, false);
  assert.match(mutedPat.warning, /静音/);
  assert.equal(mutedPat.systemMessage.meta.qqEvent, 'pat');

  const denied = patMember(base, 'gm-a', { actorId: 'gm-b' });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'forbidden');
  assert.equal(denied.group, base);
  const missing = patMember(base, 'gm-x');
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'member-not-found');
  assert.deepEqual(base, snapshot);
});

// ---------------------------------------------------------------------------
// 16. 非法输入
// ---------------------------------------------------------------------------

test('非法输入：空群/非对象/缺字段不抛错，动作返回失败且不修改入参', () => {
  const badGroups = [null, undefined, 'bad', 0, []];
  for (const bad of badGroups) {
    assert.equal(getPinnedMessages(bad).length, 0);
    assert.equal(getUnreadState(bad).count, 0);
    assert.equal(getReplyPreview(bad, 'm1'), null);
    assert.equal(getReplyTargetMessage(bad, 'm1'), null);
    assert.equal(markGroupOpened(bad), null);
    assert.equal(muteMember(bad, 'gm-a').ok, false);
    assert.equal(unmuteMember(bad, 'gm-a').ok, false);
    assert.equal(kickMember(bad, 'gm-a').ok, false);
    assert.equal(updateGroupAnnouncement(bad, 'x').ok, false);
    assert.equal(setPinnedMessage(bad, 'm1').ok, false);
    assert.equal(togglePinnedMessage(bad, 'm1').ok, false);
    assert.equal(deleteGroupMessage(bad, 'm1').ok, false);
    assert.equal(recallGroupMessage(bad, 'm1').ok, false);
    assert.equal(patMember(bad, 'gm-a').ok, false);
    assert.equal(buildPatEvent(bad, 'gm-a'), null);
    assert.equal(getMessagePermissions(bad, 'm1').canDelete, false);
    assert.equal(getGroupActorRole(bad, 'user'), null);
    assert.equal(isGroupOwner(bad, 'user'), false);
    assert.equal(canManageGroup(bad), false);
  }

  const group = freeze(makeGroup());
  assert.equal(getReplyPreview(group, null), null);
  assert.equal(getReplyPreview(group, '  '), null);
  assert.equal(getUnreadState(group, null).count, 0);
  assert.equal(getMessagePermissions(group, '').reason, 'message-not-found');
  assert.equal(muteMember(group, '').code, 'member-not-found');
  assert.equal(deleteGroupMessage(group, '').code, 'message-not-found');
  assert.equal(setPinnedMessage(group, '').code, 'message-not-found');
  assert.equal(summarizeMessage(null), null);
  assert.equal(createSystemMessage(null), null);
  assert.equal(validateAnnouncement(null).ok, true);
  assert.equal(validateAnnouncement(123).code, 'invalid-text');
});

// ---------------------------------------------------------------------------
// 17. 不改入参
// ---------------------------------------------------------------------------

test('不改入参：读取与失败操作保持群对象，成功操作返回新对象', () => {
  let group = makeGroup();
  group = appendMessage(group, userMessage('m1', 1));
  group = appendMessage(group, botMessage('m2', 'gm-a', 2));
  group = appendMessage(group, createSystemMessage('系统提示', { id: 'm3', createdAt: at(3) }));
  group = setPinned(group, 'm1', true);
  group = freeze(group);
  const snapshot = clone(group);

  getUnreadState(group);
  getPinnedMessages(group);
  getReplyPreview(group, 'm1');
  getMessagePermissions(group, 'm1');
  summarizeMessage(group.messages[0]);
  const failed = muteMember(group, 'gm-a', { actorId: 'gm-b' });
  assert.equal(failed.group, group);
  const noChange = setPinnedMessage(group, 'm1', true);
  assert.equal(noChange.group, group);
  assert.deepEqual(group, snapshot);

  const muted = muteMember(group, 'gm-a');
  assert.notEqual(muted.group, group);
  assert.deepEqual(group, snapshot);
  assert.equal(muted.group.members.find((member) => member.id === 'gm-a').muted, true);
});

// ---------------------------------------------------------------------------
// 18. 独立组件源码约束
// ---------------------------------------------------------------------------

test('组件源码：面板导出齐全、独立引入 CSS、使用主题变量且不接 Electron/IPC/密钥', () => {
  const jsx = readFileSync(new URL('../src/GroupChatInteractions.jsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/groupChatInteractions.css', import.meta.url), 'utf8');

  for (const name of [
    'GroupAnnouncementPanel',
    'GroupPinnedPanel',
    'GroupReplyBar',
    'GroupReplyQuote',
    'GroupMemberActions',
    'GroupMessageActions',
    'GroupSystemNotice',
    'GroupSystemNoticeList',
    'GroupUnreadBadge',
    'GroupMentionBadge',
  ]) {
    assert.ok(jsx.includes(`export function ${name}`), `缺少导出：${name}`);
  }
  assert.ok(jsx.includes('export default function GroupChatInteractions'));
  assert.ok(jsx.includes("import './groupChatInteractions.css';"));
  assert.ok(!/window\.mingle|ipcRenderer|startChat|apiKey/.test(jsx));
  assert.ok(!/from ['"]electron['"]/.test(jsx));
  assert.match(css, /var\(--t-/);
  assert.match(css, /\.gqi-root/);
});

console.log(`\n${passed} group-qq tests passed.`);
