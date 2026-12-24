/**
 * G11 群聊私聊 / 密语纯逻辑测试（agent B）。
 * 不启动 Electron、不调用真实 API、不写用户数据。
 */
import assert from 'node:assert/strict';
import {
  MAX_WHISPER_CONTENT_CHARS,
  appendPrivateMessage,
  buildPrivateMessages,
  clearPrivateMessages,
  countMemberUnread,
  countMemberWhisperUnread,
  deletePrivateMessage,
  ensureDirectThread,
  ensureWhisperThread,
  findDirectThread,
  findWhisperThread,
  findWhisperThreadsForMember,
  markThreadRead,
  normalizePrivateThread,
  normalizePrivateThreads,
  parseWhisperBlocks,
  publishPrivateToGroup,
  updatePrivateMessage,
} from '../src/groupPrivate.js';
import { createEmptyUsage, normalizeUsage, recordPrivateUsage, summarizeUsage } from '../src/groupUsage.js';
import { buildRoleGuardMessage } from '../src/roleGuard.js';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('PASS  ' + name);
  } catch (error) {
    failed += 1;
    console.error('FAIL  ' + name);
    console.error(error);
  }
}

function deepFreeze(value, seen = new WeakSet()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return value;
  seen.add(value);
  for (const key of Object.keys(value)) deepFreeze(value[key], seen);
  return Object.freeze(value);
}

const MEMBER_A = Object.freeze({
  id: 'm1', name: '甲', personaId: 'p1', aliases: ['小甲'], worldBookIds: ['wb1'], enabled: true, muted: false,
});
const MEMBER_B = Object.freeze({
  id: 'm2', name: '乙', personaId: 'p2', aliases: ['小乙'], worldBookIds: ['wb2'], enabled: true, muted: false,
});
const MEMBER_C = Object.freeze({ id: 'm3', name: '丙', personaId: 'p3', aliases: [], worldBookIds: [], enabled: true, muted: false });

function makeGroup(overrides = {}) {
  return {
    id: 'group-1',
    name: '测试群',
    owner: 'user',
    personaId: 'p1',
    members: [MEMBER_A, MEMBER_B, MEMBER_C],
    messages: [
      { id: 'pub-1', senderType: 'user', senderId: 'user', senderName: '阿振', content: '群公开消息 PUBLIC_MSG_1', status: 'done', createdAt: '2026-01-01T10:00:00.000Z' },
      { id: 'pub-2', senderType: 'bot', senderId: 'm2', senderName: '乙', content: '乙在群里说话 PUBLIC_MSG_2', status: 'done', createdAt: '2026-01-01T10:01:00.000Z' },
      { id: 'pub-hidden', senderType: 'bot', senderId: 'm1', senderName: '甲', content: 'PRIVATE_HIDDEN_IN_GROUP', status: 'done', meta: { private: true }, createdAt: '2026-01-01T10:02:00.000Z' },
    ],
    settings: { replyMode: 'smart', contextMessages: 30 },
    summary: '群摘要 GROUP_SUMMARY',
    announcement: '群公告 GROUP_ANNOUNCEMENT',
    ...overrides,
  };
}

function makeState(overrides = {}) {
  return {
    providers: [{ id: 'prov1', name: '接口一', type: 'chat', kind: 'openai', model: 'model-1' }],
    personas: [
      { id: 'p1', name: '甲角色', systemPrompt: 'OWN_PERSONA_甲是学生' },
      { id: 'p2', name: '乙角色', systemPrompt: 'OTHER_PERSONA_乙是老师' },
      { id: 'p3', name: '丙角色', systemPrompt: 'OTHER_PERSONA_丙是管理员' },
    ],
    presets: [{ id: 'preset-1', name: '预设', entries: [{ role: 'system', position: 'system', content: 'PRESET_TEXT_文风要求' }] }],
    worldBooks: [
      {
        id: 'wb1', name: '世界书一', enabled: true,
        entries: [
          { id: 'e1', name: '甲设定', keywords: ['甲'], content: 'WORLDBOOK_OWN_ENTRY', enabled: true, constant: true },
        ],
      },
      { id: 'wb2', name: '世界书二', enabled: true, entries: [{ id: 'e2', name: '乙设定', keywords: ['乙'], content: 'WORLDBOOK_OTHER_ENTRY', enabled: true, constant: true }] },
    ],
    appearanceArchives: {
      p1: { present: ['甲角色'], characters: { 甲角色: { name: '甲角色', eyes: 'brown eyes', hair: 'black hair', clothing: 'white shirt' } } },
      p2: { present: ['乙角色'], characters: { 乙角色: { name: '乙角色', eyes: 'green eyes' } } },
    },
    settings: {
      userName: '阿振',
      userDescription: 'USER_DESC_阿振是大学生',
      defaultPresetId: 'preset-1',
    },
    ...overrides,
  };
}

function makeDirectThread(messages = [], overrides = {}) {
  return normalizePrivateThread({
    id: 'thread-direct-1',
    groupId: 'group-1',
    memberId: 'm1',
    kind: 'direct',
    participantIds: ['user', 'm1'],
    messages,
    unread: 0,
    createdAt: '2026-12-24T11:00:00.000Z',
    updatedAt: '2026-12-24T11:00:00.000Z',
    ...overrides,
  });
}

const msg = (id, senderType, content, extra = {}) => ({
  id,
  senderType,
  senderId: senderType === 'user' ? 'user' : senderType === 'system' ? 'system' : 'm1',
  senderName: senderType === 'user' ? '阿振' : senderType === 'system' ? '系统' : '甲',
  content,
  status: 'done',
  createdAt: `2026-12-24T11:${String(Number(String(id).replace(/\D/g, '')) || 0).padStart(2, '0')}:00.000Z`,
  ...extra,
});

// ---------------------------------------------------------------------------
// 1. 线程归一化
// ---------------------------------------------------------------------------
await test('normalizePrivateThread：direct 归一化、白名单字段、剔除密钥与非法消息', () => {
  const raw = {
    id: ' t1 ',
    groupId: ' group-1 ',
    memberId: 'm1',
    kind: 'direct',
    participantIds: ['m1', 'user', 'm1'],
    unread: '3',
    apiKey: 'sk-should-drop',
    secretKey: 'drop',
    createdAt: '2026-12-24T11:00:00.000Z',
    updatedAt: 'invalid-date',
    messages: [
      { id: 'a', senderType: 'user', senderId: 'user', senderName: '阿振', content: '你好', meta: { apiKey: 'sk-meta', ok: 1 } },
      { id: 'b', senderType: 'bot', senderId: 'm1', senderName: '甲', content: '在' },
      null,
      'bad',
      { id: 'a', senderType: 'bot', senderId: 'm1', content: '重复 id' },
    ],
  };
  const frozen = deepFreeze(raw);
  const thread = normalizePrivateThread(frozen);
  assert.equal(thread.id, 't1');
  assert.equal(thread.groupId, 'group-1');
  assert.equal(thread.kind, 'direct');
  assert.equal(thread.memberId, 'm1');
  assert.equal(thread.participantIds.length, 2);
  assert.ok(thread.participantIds.includes('m1'));
  assert.equal(thread.unread, 3);
  assert.equal(thread.messages.length, 2);
  assert.equal(thread.messages[0].meta.apiKey, undefined);
  assert.equal(thread.messages[0].meta.ok, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(thread, 'apiKey'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(thread, 'secretKey'), false);
  assert.equal(thread.updatedAt, thread.createdAt);
  assert.equal(frozen.messages.length, 5);
});

await test('normalizePrivateThread：whisper 参与人排序去重、memberId 为第一位、非法项返回 null', () => {
  const thread = normalizePrivateThread({
    id: 't-whisper', groupId: 'group-1', kind: 'whisper', participantIds: ['m2', 'm1', 'm2'], unread: -2,
  });
  assert.deepEqual(thread.participantIds, ['m1', 'm2']);
  assert.equal(thread.memberId, 'm1');
  assert.equal(thread.unread, 0);
  // 不足两人或缺少关键字段时返回 null
  assert.equal(normalizePrivateThread({ groupId: 'group-1', kind: 'whisper', participantIds: ['m1'] }), null);
  assert.equal(normalizePrivateThread({ kind: 'direct', memberId: 'm1' }), null);
  assert.equal(normalizePrivateThread({ groupId: 'group-1', kind: 'direct' }), null);
  assert.equal(normalizePrivateThread(null), null);
  assert.equal(normalizePrivateThread('bad'), null);
  assert.equal(normalizePrivateThread([]), null);
});

await test('normalizePrivateThreads：过滤非法项、按 id 去重且不修改入参', () => {
  const raw = [
    { id: 'a', groupId: 'group-1', memberId: 'm1', kind: 'direct' },
    null,
    'bad',
    { id: 'a', groupId: 'group-1', memberId: 'm2', kind: 'direct' },
    { id: 'b', groupId: 'group-1', kind: 'whisper', participantIds: ['m2', 'm1'] },
    { id: 'c', groupId: 'group-1', kind: 'direct' },
  ];
  const frozen = deepFreeze(raw);
  const list = normalizePrivateThreads(frozen);
  assert.deepEqual(list.map((item) => item.id), ['a', 'b']);
  assert.equal(list[0].memberId, 'm1');
  assert.deepEqual(normalizePrivateThreads(null), []);
  assert.deepEqual(normalizePrivateThreads('bad'), []);
  assert.equal(frozen.length, 6);
});

// ---------------------------------------------------------------------------
// 2. direct / whisper 查找与创建
// ---------------------------------------------------------------------------
await test('ensureDirectThread：不存在时创建、重复调用幂等、findDirectThread 只匹配同群同成员', () => {
  const group = makeGroup();
  const first = ensureDirectThread([], group, MEMBER_A);
  assert.ok(first.thread);
  assert.equal(first.thread.kind, 'direct');
  assert.equal(first.thread.groupId, 'group-1');
  assert.equal(first.thread.memberId, 'm1');
  assert.deepEqual(first.thread.participantIds, ['user', 'm1']);
  assert.equal(first.thread.messages.length, 0);
  assert.equal(first.threads.length, 1);

  const second = ensureDirectThread(first.threads, group, MEMBER_A);
  assert.equal(second.thread.id, first.thread.id);
  assert.equal(second.threads.length, 1);
  assert.equal(findDirectThread(second.threads, 'group-1', 'm1').id, first.thread.id);
  assert.equal(findDirectThread(second.threads, 'group-2', 'm1'), null);
  assert.equal(findDirectThread(second.threads, 'group-1', 'm2'), null);
  assert.equal(findDirectThread(second.threads, 'group-1', ''), null);
  // 不修改入参
  assert.equal(first.threads.length, 1);
  assert.equal(ensureDirectThread([], group, null).thread, null);
});

await test('ensureWhisperThread / findWhisperThread：同一对成员只有一条线程，顺序无关', () => {
  const group = makeGroup();
  const first = ensureWhisperThread([], group, MEMBER_B, MEMBER_A);
  assert.ok(first.thread);
  assert.equal(first.thread.kind, 'whisper');
  assert.deepEqual(first.thread.participantIds, ['m1', 'm2']);
  assert.equal(first.thread.memberId, 'm1');
  assert.equal(first.threads.length, 1);

  const same = ensureWhisperThread(first.threads, group, 'm1', 'm2');
  assert.equal(same.thread.id, first.thread.id);
  assert.equal(same.threads.length, 1);
  assert.equal(findWhisperThread(same.threads, 'group-1', 'm2', 'm1').id, first.thread.id);
  assert.equal(findWhisperThread(same.threads, 'group-2', 'm1', 'm2'), null);
  assert.equal(findWhisperThread(same.threads, 'group-1', 'm1', 'm3'), null);
  assert.equal(findWhisperThread(same.threads, 'group-1', 'm1', 'm1'), null);
  assert.equal(ensureWhisperThread(first.threads, group, 'm1', 'm1').thread, null);
  assert.equal(ensureWhisperThread([], group, 'm1', '').thread, null);
});

// ---------------------------------------------------------------------------
// 3. 消息增删改 / 清空 / 未读
// ---------------------------------------------------------------------------
await test('appendPrivateMessage：补 id/createdAt/status，不修改原线程，重复 id 自动改 id', () => {
  const base = deepFreeze(makeDirectThread());
  const appended = appendPrivateMessage(base, { id: 'p1', senderType: 'user', content: '用户第一句' });
  assert.equal(appended.messages.length, 1);
  const first = appended.messages[0];
  assert.equal(first.id, 'p1');
  assert.equal(first.senderType, 'user');
  assert.equal(first.status, 'done');
  assert.ok(first.createdAt);
  assert.equal(base.messages.length, 0);
  assert.notEqual(appended.updatedAt, base.updatedAt);

  const noId = appendPrivateMessage(appended, { senderType: 'bot', senderId: 'm1', senderName: '甲', content: '回复' });
  assert.match(noId.messages[1].id, /^msg-/);
  assert.equal(noId.messages[1].senderType, 'bot');
  assert.ok(noId.messages[1].createdAt);

  const dup = appendPrivateMessage(noId, { id: 'p1', senderType: 'user', content: '重复' });
  assert.equal(dup.messages[2].id === 'p1', false);
  assert.equal(dup.messages.length, 3);
  assert.equal(appendPrivateMessage(null, { content: 'x' }), null);
});

await test('updatePrivateMessage：合并 meta、保留 id/createdAt/sender*，不改原线程', () => {
  const base = deepFreeze(makeDirectThread([
    { id: 'a', senderType: 'bot', senderId: 'm1', senderName: '甲', content: '旧内容', meta: { k1: 1 }, createdAt: '2026-12-24T11:00:00.000Z' },
  ]));
  const updated = updatePrivateMessage(base, 'a', { content: '新内容', status: 'error', error: '失败', meta: { k2: 2, apiKey: 'drop' } });
  const message = updated.messages[0];
  assert.equal(message.id, 'a');
  assert.equal(message.senderType, 'bot');
  assert.equal(message.senderId, 'm1');
  assert.equal(message.senderName, '甲');
  assert.equal(message.createdAt, '2026-12-24T11:00:00.000Z');
  assert.equal(message.content, '新内容');
  assert.equal(message.status, 'error');
  assert.equal(message.error, '失败');
  assert.deepEqual(message.meta, { k1: 1, k2: 2 });
  assert.equal(base.messages[0].content, '旧内容');
  // 找不到 / 空 patch 返回等价的规范化新对象
  assert.equal(updatePrivateMessage(base, 'missing', { content: 'x' }).messages[0].content, '旧内容');
  assert.equal(updatePrivateMessage(base, 'a', {}).messages[0].content, '旧内容');
});

await test('deletePrivateMessage / clearPrivateMessages / markThreadRead：不可变更新', () => {
  const base = deepFreeze(makeDirectThread([
    msg('1', 'user', 'u1'), msg('2', 'bot', 'b1'), msg('3', 'user', 'u2'),
  ], { unread: 4 }));
  const deleted = deletePrivateMessage(base, '2');
  assert.deepEqual(deleted.messages.map((item) => item.id), ['1', '3']);
  assert.equal(base.messages.length, 3);
  assert.equal(deletePrivateMessage(base, 'missing').messages.length, 3);

  const cleared = clearPrivateMessages(base);
  assert.deepEqual(cleared.messages, []);
  assert.equal(cleared.unread, 0);
  assert.equal(base.messages.length, 3);
  assert.equal(base.unread, 4);

  const read = markThreadRead(base);
  assert.equal(read.unread, 0);
  assert.equal(base.unread, 4);
  const alreadyRead = markThreadRead(read);
  assert.equal(alreadyRead.unread, 0);
});

await test('countMemberUnread / findWhisperThreadsForMember：direct + whisper 未读与排序', () => {
  const threads = [
    makeDirectThread([], { id: 'd1', memberId: 'm1', unread: 2, updatedAt: '2026-12-24T11:10:00.000Z' }),
    normalizePrivateThread({ id: 'w1', groupId: 'group-1', kind: 'whisper', participantIds: ['m1', 'm2'], unread: 3, updatedAt: '2026-12-24T11:20:00.000Z' }),
    normalizePrivateThread({ id: 'w2', groupId: 'group-1', kind: 'whisper', participantIds: ['m1', 'm3'], unread: 1, updatedAt: '2026-12-24T11:30:00.000Z' }),
    makeDirectThread([], { id: 'd2', memberId: 'm2', unread: 4 }),
    normalizePrivateThread({ id: 'w3', groupId: 'group-2', kind: 'whisper', participantIds: ['m1', 'm2'], unread: 9 }),
  ];
  const frozen = deepFreeze(threads);
  assert.equal(countMemberUnread(frozen, 'group-1', 'm1'), 6);
  assert.equal(countMemberUnread(frozen, 'group-1', 'm2'), 7);
  assert.equal(countMemberUnread(frozen, 'group-1', 'm3'), 1);
  assert.equal(countMemberUnread(frozen, 'group-1', 'm9'), 0);
  assert.equal(countMemberUnread(frozen, 'group-2', 'm1'), 9);

  const whisperList = findWhisperThreadsForMember(frozen, 'group-1', 'm1');
  assert.deepEqual(whisperList.map((item) => item.id), ['w2', 'w1']);
  assert.equal(findWhisperThreadsForMember(frozen, 'group-1', 'm2').length, 1);
  assert.deepEqual(findWhisperThreadsForMember(frozen, 'group-1', 'm9'), []);
  assert.equal(frozen.length, 5);
});

// ---------------------------------------------------------------------------
// 4. parseWhisperBlocks
// ---------------------------------------------------------------------------
await test('parseWhisperBlocks：解析多个块、单双引号/空格容错、公开正文剥离', () => {
  const raw = '公开正文第一句。\n<<whisper to="乙">>只对乙说<</whisper>>\n中间公开\n<< whisper to=\'甲\' >>  第二句悄悄话  << / whisper >>\n结尾。';
  const parsed = parseWhisperBlocks(raw);
  assert.deepEqual(parsed.whispers, [
    { to: '乙', content: '只对乙说' },
    { to: '甲', content: '第二句悄悄话' },
  ]);
  assert.ok(parsed.content.includes('公开正文第一句。'));
  assert.ok(parsed.content.includes('中间公开'));
  assert.ok(parsed.content.includes('结尾。'));
  assert.equal(parsed.content.includes('只对乙说'), false);
  assert.equal(parsed.content.includes('第二句悄悄话'), false);
  assert.equal(parsed.content.includes('<<whisper'), false);
});

await test('parseWhisperBlocks：空目标/空内容/重复块过滤，内容截断，无密语原样返回', () => {
  const parsed = parseWhisperBlocks('正文<<whisper to="">>空目标<</whisper>><<whisper to="乙">>   <</whisper>><<whisper to="乙">>有效<</whisper>><<whisper to="乙">>有效<</whisper>>');
  assert.equal(parsed.content, '正文');
  assert.deepEqual(parsed.whispers, [{ to: '乙', content: '有效' }]);

  const longText = '很长'.repeat(MAX_WHISPER_CONTENT_CHARS);
  const longParsed = parseWhisperBlocks(`<<whisper to="乙">>${longText}<</whisper>>`);
  assert.equal(longParsed.whispers.length, 1);
  assert.equal(longParsed.whispers[0].content.length, MAX_WHISPER_CONTENT_CHARS);
  assert.equal(longParsed.content, '');

  const plain = parseWhisperBlocks('只有公开文字');
  assert.deepEqual(plain, { content: '只有公开文字', whispers: [] });
  assert.deepEqual(parseWhisperBlocks(''), { content: '', whispers: [] });
  assert.deepEqual(parseWhisperBlocks(null), { content: '', whispers: [] });
});

// ---------------------------------------------------------------------------
// 5. buildPrivateMessages 隔离
// ---------------------------------------------------------------------------
await test('buildPrivateMessages：只含本成员角色卡/预设/世界书/外观/用户身份 + 群公开上下文 + 私聊历史', () => {
  const group = makeGroup();
  const state = makeState();
  const thread = makeDirectThread([
    msg('1', 'user', '甲，这是私聊问题 PRIVATE_USER_Q'),
    msg('2', 'bot', '这是甲的回答 PRIVATE_BOT_A'),
    msg('3', 'system', 'SYS_SHOULD_SKIP'),
    msg('4', 'bot', 'ERROR_SHOULD_SKIP', { status: 'error' }),
    msg('5', 'bot', 'STREAMING_SHOULD_SKIP', { status: 'streaming' }),
    msg('6', 'user', '当前最后一条用户消息 LAST_USER_MSG'),
  ]);
  const frozen = deepFreeze({ group, state, thread });
  const messages = buildPrivateMessages({ group: frozen.group, member: MEMBER_A, state: frozen.state, thread: frozen.thread });

  assert.equal(messages[0].role, 'system');
  const system = messages[0].content;
  // 身份锁 + 平台级保护
  assert.ok(system.includes('私聊身份锁'));
  assert.ok(system.includes('不是群主'));
  assert.ok(system.includes('不是 GM'));
  assert.ok(system.includes('API Key'));
  assert.ok(system.includes(buildRoleGuardMessage()));
  // 隐私说明
  assert.ok(system.includes('只有群主和你本人能看到'));
  assert.ok(system.includes('其他群成员不知道'));
  assert.ok(system.includes('不要在群聊中提起私聊内容'));
  // 本成员自己的角色卡 / 预设 / 世界书 / 外观 / 用户身份
  assert.ok(system.includes('OWN_PERSONA_甲是学生'));
  // 成员未显式绑定 presetId：使用私聊专用轻量预设，不回退全局 defaultPresetId，也不带群聊/PASS 措辞。
  assert.ok(system.includes('你正在和对方一对一私聊'));
  assert.equal(system.includes('你在群聊里是一个真实的群成员'), false);
  assert.equal(system.includes('直接输出 PASS'), false);
  assert.equal(system.includes('PASS'), false);
  assert.equal(system.includes('PRESET_TEXT_文风要求'), false);
  assert.ok(system.includes('WORLDBOOK_OWN_ENTRY'));
  assert.ok(system.includes('brown eyes'));
  assert.ok(system.includes('USER_DESC_阿振是大学生'));
  // 群公开上下文（只读参考）
  assert.ok(system.includes('群公开上下文'));
  assert.ok(system.includes('PUBLIC_MSG_1'));
  assert.ok(system.includes('PUBLIC_MSG_2'));
  assert.ok(system.includes('GROUP_SUMMARY'));
  assert.ok(system.includes('GROUP_ANNOUNCEMENT'));
  // 隔离：不包含其他成员角色卡/世界书/外观、不包含隐藏私聊、不包含其他成员私聊
  assert.equal(system.includes('OTHER_PERSONA_乙是老师'), false);
  assert.equal(system.includes('OTHER_PERSONA_丙是管理员'), false);
  assert.equal(system.includes('WORLDBOOK_OTHER_ENTRY'), false);
  assert.equal(system.includes('green eyes'), false);
  assert.equal(system.includes('PRIVATE_HIDDEN_IN_GROUP'), false);
  assert.equal(system.includes('sk-'), false);

  const history = messages.slice(1);
  assert.deepEqual(history, [
    { role: 'user', content: '甲，这是私聊问题 PRIVATE_USER_Q' },
    { role: 'assistant', content: '这是甲的回答 PRIVATE_BOT_A' },
    { role: 'user', content: '当前最后一条用户消息 LAST_USER_MSG' },
  ]);
  assert.equal(history.some((item) => item.content.includes('SYS_SHOULD_SKIP')), false);
  assert.equal(history.some((item) => item.content.includes('ERROR_SHOULD_SKIP')), false);
  assert.equal(history.some((item) => item.content.includes('STREAMING_SHOULD_SKIP')), false);
  assert.equal(messages.some((item) => item.role === 'system' && item !== messages[0]), false);
  // 入参未被修改
  assert.equal(thread.messages.length, 6);
});

await test('buildPrivateMessages：成员显式 presetId 优先于群聊专用预设', () => {
  const group = makeGroup();
  const state = makeState();
  const memberWithPreset = { ...MEMBER_A, presetId: 'preset-1' };
  const thread = makeDirectThread([msg(1, 'user', '在吗')]);
  const messages = buildPrivateMessages({ group, member: memberWithPreset, state, thread });
  const system = messages[0].content;
  assert.ok(system.includes('PRESET_TEXT_文风要求'));
  assert.equal(system.includes('你在群聊里是一个真实的群成员'), false);
  assert.equal(system.includes('你正在和对方一对一私聊'), false);
});

await test('buildPrivateMessages：不含其他线程私聊内容与密钥；无 archived/worldbook 时也不崩', () => {
  const group = makeGroup();
  const state = makeState({ worldBooks: [], appearanceArchives: {}, presets: [], personas: [] });
  const thread = makeDirectThread([
    msg('1', 'user', '你好', { meta: { apiKey: 'sk-user-meta' } }),
    msg('2', 'bot', '你好呀', { meta: { apiKey: 'sk-bot-meta', secret: 'should-strip' } }),
  ]);
  const messages = buildPrivateMessages({
    group, member: MEMBER_A, state, thread, userName: '自定义群主',
  });
  const all = messages.map((item) => item.content).join('\n');
  assert.ok(all.includes('自定义群主'));
  assert.equal(all.includes('sk-user-meta'), false);
  assert.equal(all.includes('sk-bot-meta'), false);
  assert.equal(all.includes('should-strip'), false);
  assert.ok(messages[0].content.includes('群公开上下文'));
  const history = messages.slice(1);
  assert.deepEqual(history.map((item) => item.role), ['user', 'assistant']);
});

await test('buildPrivateMessages：whisper 线程提示参与双方与私密说明，用户身份与外观不串其他成员', () => {
  const group = makeGroup();
  const state = makeState();
  const thread = normalizePrivateThread({
    id: 'w1', groupId: 'group-1', kind: 'whisper', participantIds: ['m1', 'm2'],
    messages: [msg('1', 'bot', '密语内容 WHISPER_BODY', { senderId: 'm1', senderName: '甲' })],
  });
  const messages = buildPrivateMessages({ group, member: MEMBER_A, state, thread });
  const system = messages[0].content;
  assert.ok(system.includes('成员之间的密语'));
  assert.ok(system.includes('乙'));
  assert.ok(system.includes('甲'));
  assert.equal(system.includes('OTHER_PERSONA_乙是老师'), false);
});

// ---------------------------------------------------------------------------
// 6. publishPrivateToGroup
// ---------------------------------------------------------------------------
await test('publishPrivateToGroup：direct 用户/成员消息公开，前缀、meta、images 浅拷贝，幂等返回原群', () => {
  const group = deepFreeze(makeGroup());
  const thread = deepFreeze(makeDirectThread());
  const images = [{ id: 'img-1', url: 'mingle-image://x' }];
  const userMsg = deepFreeze({ id: 'pm-u1', senderType: 'user', senderId: 'user', senderName: '阿振', content: '公开这条', images });
  const published = publishPrivateToGroup(group, thread, userMsg, { userName: '阿振' });

  assert.notEqual(published, group);
  assert.equal(group.messages.length, 3);
  const publicMsg = published.messages.at(-1);
  assert.equal(publicMsg.senderType, 'user');
  assert.equal(publicMsg.senderId, 'user');
  assert.equal(publicMsg.senderName, '阿振');
  assert.equal(publicMsg.content, '【公开私聊 · 与甲】 公开这条');
  assert.deepEqual(publicMsg.images, images);
  assert.notEqual(publicMsg.images, images);
  assert.equal(publicMsg.meta.privatePublished, true);
  assert.equal(publicMsg.meta.fromThreadId, 'thread-direct-1');
  assert.equal(publicMsg.meta.originalMessageId, 'pm-u1');
  assert.equal(publicMsg.meta.originalKind, 'direct');
  assert.equal(publicMsg.status, 'done');

  // 已标记公开 => 返回原 group 引用
  const marked = { ...userMsg, meta: { privatePublished: true } };
  assert.equal(publishPrivateToGroup(group, thread, marked), group);
  // 群内已有同源公开消息 => 返回原 group 引用
  assert.equal(publishPrivateToGroup(published, thread, userMsg, { userName: '阿振' }), published);

  // bot 消息以 system 公开，前缀仍是私聊对象
  const botMsg = deepFreeze({ id: 'pm-b1', senderType: 'bot', senderId: 'm1', senderName: '甲', content: '甲在私聊里说' });
  const publishedBot = publishPrivateToGroup(group, thread, botMsg);
  const botPublic = publishedBot.messages.at(-1);
  assert.equal(botPublic.senderType, 'system');
  assert.equal(botPublic.content, '【公开私聊 · 与甲】 甲在私聊里说');
  assert.equal(botPublic.meta.originalKind, 'direct');
  // 入参 group/thread 未被修改
  assert.equal(group.messages.length, 3);
  assert.equal(thread.messages.length, 0);
});

await test('publishPrivateToGroup：whisper 公开前缀为「密语公开 · A 对 B」，支持顺序与选项覆盖', () => {
  const group = deepFreeze(makeGroup());
  const thread = deepFreeze(normalizePrivateThread({
    id: 'w1', groupId: 'group-1', kind: 'whisper', participantIds: ['m1', 'm2'],
  }));
  const fromA = publishPrivateToGroup(group, thread, { id: 'wm1', senderType: 'bot', senderId: 'm1', senderName: '甲', content: '悄悄话A' });
  const publicA = fromA.messages.at(-1);
  assert.equal(publicA.content, '【密语公开 · 甲 对 乙】 悄悄话A');
  assert.equal(publicA.senderType, 'system');
  assert.equal(publicA.meta.originalKind, 'whisper');
  assert.equal(publicA.meta.fromThreadId, 'w1');

  const fromB = publishPrivateToGroup(group, thread, { id: 'wm2', senderType: 'bot', senderId: 'm2', senderName: '乙', content: '悄悄话B' });
  assert.equal(fromB.messages.at(-1).content, '【密语公开 · 乙 对 甲】 悄悄话B');

  const overridden = publishPrivateToGroup(group, thread, { id: 'wm3', senderType: 'bot', senderId: 'm1', content: '选项覆盖' }, { fromName: '甲', toName: '丙' });
  assert.equal(overridden.messages.at(-1).content, '【密语公开 · 甲 对 丙】 选项覆盖');
  // 非法入参不崩
  assert.equal(publishPrivateToGroup(null, thread, { id: 'x' }), null);
  assert.equal(publishPrivateToGroup(group, null, { id: 'x' }), group);
});

// ---------------------------------------------------------------------------
// 7. recordPrivateUsage / groupUsage 私聊统计
// ---------------------------------------------------------------------------
await test('recordPrivateUsage：累加 private* 单列与群/成员总计，不修改入参', () => {
  const base = deepFreeze(normalizeUsage({
    turns: 1,
    promptTokens: 100,
    completionTokens: 20,
    estimatedCost: 0.01,
    byMember: {
      m1: { turns: 1, promptTokens: 100, completionTokens: 20, cost: 0.01 },
      m2: { turns: 0, promptTokens: 0, completionTokens: 0, cost: 0 },
    },
  }));
  const next = recordPrivateUsage(base, 'm1', { turns: 2, promptTokens: 50, completionTokens: 10, cost: 0.02 });

  assert.equal(next.turns, 3);
  assert.equal(next.promptTokens, 150);
  assert.equal(next.completionTokens, 30);
  assert.ok(Math.abs(next.estimatedCost - 0.03) < 1e-12);
  assert.equal(next.privateTurns, 2);
  assert.equal(next.privatePromptTokens, 50);
  assert.equal(next.privateCompletionTokens, 10);
  assert.ok(Math.abs(next.privateEstimatedCost - 0.02) < 1e-12);

  const row = next.byMember.m1;
  assert.equal(row.turns, 3);
  assert.equal(row.promptTokens, 150);
  assert.equal(row.completionTokens, 30);
  assert.ok(Math.abs(row.cost - 0.03) < 1e-12);
  assert.equal(row.privateTurns, 2);
  assert.equal(row.privatePromptTokens, 50);
  assert.equal(row.privateCompletionTokens, 10);
  assert.ok(Math.abs(row.privateCost - 0.02) < 1e-12);

  // 其他成员不受影响；私聊单列默认 0
  assert.equal(next.byMember.m2.privateTurns, 0);
  assert.equal(next.byMember.m2.privateCost, 0);
  // 不修改入参
  assert.equal(base.turns, 1);
  assert.equal(base.privateTurns, 0);
  assert.equal(base.byMember.m1.privateTurns, 0);
});

await test('recordPrivateUsage：turns 缺省 1、非法 memberId 只记总计、空输入安全', () => {
  const first = recordPrivateUsage(null, 'm2', { promptTokens: 10, completionTokens: 5, cost: 0.01 });
  assert.equal(first.turns, 1);
  assert.equal(first.privateTurns, 1);
  assert.equal(first.promptTokens, 10);
  assert.equal(first.completionTokens, 5);
  assert.equal(first.privatePromptTokens, 10);
  assert.equal(first.privateCompletionTokens, 5);
  assert.ok(Math.abs(first.privateEstimatedCost - 0.01) < 1e-12);
  assert.equal(first.byMember.m2.privateTurns, 1);
  assert.equal(first.byMember.m2.privateCost, 0.01);

  const invalid = recordPrivateUsage(first, '__proto__', { turns: 1, promptTokens: 7, completionTokens: 3, cost: 0.002 });
  assert.equal(invalid.turns, 2);
  assert.equal(invalid.privateTurns, 2);
  assert.equal(invalid.promptTokens, 17);
  assert.equal(Object.prototype.hasOwnProperty.call(invalid.byMember, '__proto__'), false);
  assert.equal(Object.prototype.polluted, undefined);
  assert.deepEqual(Object.keys(invalid.byMember), ['m2']);

  const badDelta = recordPrivateUsage(null, 'm1', null);
  assert.equal(badDelta.privateTurns, 1);
  assert.equal(badDelta.byMember.m1.privateTurns, 1);
  assert.deepEqual(badDelta.byMember.m1.privatePromptTokens, 0);
});

await test('summarizeUsage：私聊统计进入群合计与成员行', () => {
  const usage = recordPrivateUsage(createEmptyUsage(), 'm1', { turns: 1, promptTokens: 40, completionTokens: 8, cost: 0.004 });
  const group = deepFreeze({
    id: 'g', name: '测试群', members: [MEMBER_A, MEMBER_B], usage,
    settings: { costTracking: true },
  });
  const summary = summarizeUsage(group);
  assert.equal(summary.turns, 1);
  assert.equal(summary.promptTokens, 40);
  assert.equal(summary.completionTokens, 8);
  assert.ok(Math.abs(summary.estimatedCost - 0.004) < 1e-12);
  assert.equal(summary.privateTurns, 1);
  assert.equal(summary.privatePromptTokens, 40);
  assert.equal(summary.privateCompletionTokens, 8);
  assert.ok(Math.abs(summary.privateEstimatedCost - 0.004) < 1e-12);
  const rowA = summary.members.find((row) => row.memberId === 'm1');
  assert.equal(rowA.privateTurns, 1);
  assert.equal(rowA.privatePromptTokens, 40);
  assert.equal(rowA.privateCompletionTokens, 8);
  assert.ok(Math.abs(rowA.privateCost - 0.004) < 1e-12);
  assert.equal(rowA.hasUsage, true);
});

await test('私聊 GM 根因修复：共享 GM 卡原文/世界书机制条目/历史 GM 输出不进私聊提示词', () => {
  const sharedPersona = {
    id: 'persona-gm', name: '星澄学园',
    systemPrompt: 'GM_CARD_MARKER：你是故事讲述者/主持人（GM）与旁白，负责推进事件、扮演所有 NPC。',
    description: 'SHARED_GM_DESC：GM 与旁白，负责扮演所有 NPC。',
    postHistoryInstructions: 'POST_SHARED_MARKER：输出 NPC 状态栏与行动选项。',
  };
  const sharedMember = { ...MEMBER_A, personaId: 'persona-gm', personaName: '星澄学园', autoDetected: true, source: 'worldbook', worldBookIds: ['wb-shared'] };
  const others = [
    { ...MEMBER_B, personaId: 'persona-gm', personaName: '星澄学园', autoDetected: true, source: 'worldbook', worldBookIds: ['wb-shared'] },
  ];
  const group = makeGroup({ personaId: 'persona-gm', members: [sharedMember, ...others], settings: { singleRoleCard: true, contextMessages: 30 } });
  const state = {
    ...makeState(),
    personas: [sharedPersona, ...makeState().personas],
    worldBooks: [{
      id: 'wb-shared', name: '共享世界书', enabled: true,
      entries: [
        { id: 'su-core', name: 'NPC｜甲｜核心卡（完整）', keywords: ['甲'], content: 'SU_CORE_MARKER：甲是学生。', enabled: true, constant: true },
        { id: 'gm-status', name: '机制层：NPC状态栏', keywords: [], content: '【强制输出：NPC状态栏（每次必带）】\nNPC状态栏：\n- 好感A：50/100', enabled: true, constant: true },
        { id: 'gm-aff', name: '机制层：NPC好感度系统（常驻）', keywords: [], content: '【NPC好感度】好感度数值 0–100。', enabled: true, constant: true },
        { id: 'gm-line', name: '角色资料层：演员表', keywords: [], content: '使用规则：GM可直接让相应教师自然入场。\n保留普通设定：校园是大学部。', enabled: true, constant: true },
        { id: 'npc-other', name: 'NPC｜叶沫｜核心卡（完整）', keywords: ['叶沫'], content: 'NPC_YE_MARKER：叶沫是英语老师。', enabled: true, constant: true },
      ],
    }],
  };
  const thread = makeDirectThread([
    msg(1, 'user', '你好'),
    msg(2, 'bot', 'GM_MSG：我也在。\n【推进·前往食堂】\n旁白：大家来到食堂。\n1. 去打饭\n2. 去占座'),
    msg(3, 'bot', '【推进·前往食堂】\n旁白：全是旁白。\n1. 选项一\n2. 选项二'),
  ]);
  const messages = buildPrivateMessages({ group, member: sharedMember, state, thread, userName: '阿振' });
  const system = messages[0].content;
  const all = messages.map((item) => item.content).join('\n');
  assert.equal(system.includes('GM_CARD_MARKER'), false, '共享卡 systemPrompt 不应注入');
  assert.equal(system.includes('SHARED_GM_DESC'), false, '共享卡 GM 简介行应被剔除');
  assert.equal(system.includes('POST_SHARED_MARKER'), false, '共享卡后置指令不应注入');
  assert.equal(system.includes('每次必带'), false, 'GM 状态栏条目应被剔除');
  assert.equal(system.includes('好感度数值 0–100'), false, 'GM 好感度条目应被剔除');
  assert.equal(system.includes('GM可直接让相应教师自然入场'), false, 'GM 指令行应被剔除');
  assert.match(system, /保留普通设定：校园是大学部。/);
  assert.equal(system.includes('NPC_YE_MARKER'), false, '非本群 NPC 核心卡应被剔除');
  assert.match(system, /SU_CORE_MARKER/);
  assert.match(system, /本群聊不注入共享角色卡正文|本次私聊不注入共享角色卡正文/);
  // 历史消息里混合 GM 输出保留正常正文；纯 GM 消息整条跳过。
  assert.match(all, /GM_MSG：我也在。/);
  assert.equal(all.includes('【推进·前往食堂】'), false);
  assert.equal(all.includes('旁白：大家来到食堂'), false);
  assert.equal(all.includes('去打饭'), false);
  assert.equal(all.includes('全是旁白'), false);
  assert.equal(all.includes('选项一'), false);
});

await test('像真人私聊：私聊提示词包含短口语/反总结/反客服从容约束', () => {
  const group = makeGroup();
  const state = makeState();
  const thread = makeDirectThread([msg(1, 'user', '在干嘛')]);
  const messages = buildPrivateMessages({ group, member: MEMBER_A, state, thread, userName: '阿振' });
  const system = messages[0].content;
  assert.ok(system.includes('【说话方式 · 像真人私聊（最高优先级；优先于文风预设）】'));
  assert.ok(system.includes('1–2 句短口语'));
  assert.ok(system.includes('不要总结对方的话'));
  assert.ok(system.includes('像客服、心理医生或标准 AI 助手'));
  assert.ok(system.includes('禁止套话'));
  assert.ok(system.includes('不是每条都要长篇回应'));
});

await test('T41 countMemberWhisperUnread：密语未读只算 whisper，不混入 direct 私聊；findWhisperThread 可定位线程', () => {
  const threads = [
    makeDirectThread([], { id: 'd1', memberId: 'm1', unread: 5 }),
    normalizePrivateThread({ id: 'w1', groupId: 'group-1', kind: 'whisper', participantIds: ['m1', 'm2'], unread: 3 }),
    normalizePrivateThread({ id: 'w2', groupId: 'group-1', kind: 'whisper', participantIds: ['m1', 'm3'], unread: 2 }),
    normalizePrivateThread({ id: 'w3', groupId: 'group-2', kind: 'whisper', participantIds: ['m1', 'm2'], unread: 9 }),
  ];
  const frozen = deepFreeze(threads);
  assert.equal(countMemberUnread(frozen, 'group-1', 'm1'), 10);
  assert.equal(countMemberWhisperUnread(frozen, 'group-1', 'm1'), 5);
  assert.equal(countMemberWhisperUnread(frozen, 'group-1', 'm2'), 3);
  assert.equal(countMemberWhisperUnread(frozen, 'group-1', 'm3'), 2);
  assert.equal(countMemberWhisperUnread(frozen, 'group-1', 'm9'), 0);
  assert.equal(countMemberWhisperUnread(frozen, 'group-2', 'm1'), 9);
  assert.equal(countMemberWhisperUnread(frozen, 'group-1', ''), 0);
  assert.equal(findWhisperThread(frozen, 'group-1', 'm2', 'm1').id, 'w1');
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
