import assert from 'node:assert/strict';
import { defaults, normalizeGroupChats as appCoreNormalizeGroupChats } from '../src/appCore.js';
import {
  GROUP_LIMITS,
  MAX_GROUP_CHATS,
  MAX_MEMBER_NOTE_CHARS,
  MAX_GROUP_MEMBERS,
  MAX_GROUP_MESSAGES,
  MAX_PINNED_MESSAGES,
  addMember,
  appendMessage,
  buildGroupRoster,
  buildGroupSummaryText,
  clearMessages,
  createDefaultGroupSettings,
  createGroup,
  createGroupMember,
  createGroupMessage,
  createPersonaMemberInput,
  deleteGroup,
  deleteMessage,
  detectGroupCharacters,
  detectGroupCharactersGrouped,
  estimateGroupUsage,
  isPassText,
  markMessageDone,
  markMessageError,
  markMessageStreaming,
  markMessageStopped,
  mergeGroupMemberNotes,
  nextTurnBudget,
  normalizeGroupChat,
  normalizeGroupChats,
  normalizeGroupMember,
  normalizeGroupMemberNotes,
  normalizeGroupMessage,
  normalizeGroupProfile,
  normalizeGroupSettings,
  parseMentions,
  removeMember,
  reorderMembers,
  resolveDetectionWorldBooks,
  resolvePersonaWorldBookIds,
  resolvePersonaWorldBooks,
  setAnnouncement,
  setMemberEnabled,
  setMemberMuted,
  setPinned,
  summarizeGroupDraft,
  trimGroupMessages,
  updateGroup,
  updateGroupMemberNote,
  updateMember,
  updateMessage,
} from '../src/groupChatCore.js';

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

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const DEFAULT_SETTINGS = {
  replyMode: 'smart',
  allowBotToBot: true,
  maxConsecutiveBotTurns: 4,
  maxTurnsPerBurst: 6,
  directorMode: 'rules',
  directorProviderId: '',
  directorModel: '',
  autoSummary: false,
  summaryEvery: 20,
  contextMessages: 30,
  maxMessageChars: 1200,
  eventCardsEnabled: false,
  privateChatEnabled: true,
  costTracking: true,
  singleRoleCard: true,
  memberImageMode: 'auto',
  memberImageMaxPerTurn: 1,
  memberImageCooldownTurns: 3,
  memberAvatarAuto: false,
  momentsEnabled: true,
  whisperEnabled: true,
};
const clone = (value) => JSON.parse(JSON.stringify(value));
const freeze = (value) => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) freeze(item);
  }
  return value;
};
const makeMessages = (count, start = 1) => Array.from({ length: count }, (_, index) => {
  const number = index + start;
  const isBot = index % 2 === 1;
  return {
    id: `msg-${number}`,
    senderType: isBot ? 'bot' : 'user',
    senderId: isBot ? `gm-${(index % 2) + 1}` : 'user',
    senderName: isBot ? 'AI' : '群主',
    content: `消息 ${number}`,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, number)).toISOString(),
  };
});
const mentionMembers = () => [
  createGroupMember({ id: 'gm-a', name: '秦书瑶', personaName: '书瑶', aliases: ['瑶瑶'] }),
  createGroupMember({ id: 'gm-b', name: '林夏', personaName: '林夏' }),
];

test('groupCore: createGroup 默认结构与群主', () => {
  const group = createGroup({ name: ' 星澄学园 ', createdAt: '2026-01-01T00:00:00.000Z' });
  assert.match(group.id, /^group-/);
  assert.equal(group.name, '星澄学园');
  assert.equal(group.avatar, '');
  assert.equal(group.owner, 'user');
  assert.deepEqual(group.members, []);
  assert.deepEqual(group.messages, []);
  assert.deepEqual(group.settings, DEFAULT_SETTINGS);
  assert.equal(group.summary, '');
  assert.equal(group.announcement, '');
  assert.deepEqual(group.pinned, []);
  assert.deepEqual(group.usage, { turns: 0, promptTokens: 0, completionTokens: 0, estimatedCost: 0, byMember: {} });
  assert.equal(group.createdAt, '2026-01-01T00:00:00.000Z');
  assert.equal(group.updatedAt, '2026-01-01T00:00:00.000Z');
  assert.equal(createGroup().name, '新群聊');
});

test('groupCore: 默认群设置与设置归一化', () => {
  assert.deepEqual(normalizeGroupSettings(undefined), DEFAULT_SETTINGS);
  assert.deepEqual(createDefaultGroupSettings(), DEFAULT_SETTINGS);
  assert.deepEqual(createDefaultGroupSettings({ replyMode: 'all' }), { ...DEFAULT_SETTINGS, replyMode: 'all' });

  const settings = normalizeGroupSettings({
    replyMode: 'bad',
    allowBotToBot: 'false',
    maxConsecutiveBotTurns: 99,
    maxTurnsPerBurst: 0,
    directorMode: 'nope',
    autoSummary: 'true',
    summaryEvery: 0,
    contextMessages: 999,
    maxMessageChars: 'abc',
    eventCardsEnabled: 1,
    privateChatEnabled: 'true',
    costTracking: false,
    apiKey: 'sk-settings',
  });
  assert.equal(settings.replyMode, 'smart');
  assert.equal(settings.allowBotToBot, false);
  assert.equal(settings.maxConsecutiveBotTurns, 10);
  assert.equal(settings.maxTurnsPerBurst, 1);
  assert.equal(settings.directorMode, 'rules');
  assert.equal(settings.autoSummary, true);
  assert.equal(settings.summaryEvery, 1);
  assert.equal(settings.contextMessages, 200);
  assert.equal(settings.maxMessageChars, 1200);
  assert.equal(settings.eventCardsEnabled, true);
  assert.equal(settings.privateChatEnabled, true);
  assert.equal(settings.costTracking, false);
  assert.equal(settings.memberImageMode, 'auto');
  assert.equal(settings.memberImageMaxPerTurn, 1);
  assert.equal(settings.memberImageCooldownTurns, 3);
  assert.equal(settings.memberAvatarAuto, false);
  assert.equal(settings.momentsEnabled, true);
  assert.equal(settings.whisperEnabled, true);
  assert.equal('apiKey' in settings, false);
});

test('groupCore: 新增群设置（发图/头像/动态/密语/私聊）默认值与范围', () => {
  const defaults = createDefaultGroupSettings();
  assert.equal(defaults.privateChatEnabled, true);
  assert.equal(defaults.memberImageMode, 'auto');
  assert.equal(defaults.memberImageMaxPerTurn, 1);
  assert.equal(defaults.memberImageCooldownTurns, 3);
  assert.equal(defaults.memberAvatarAuto, false);
  assert.equal(defaults.momentsEnabled, true);
  assert.equal(defaults.whisperEnabled, true);

  const custom = normalizeGroupSettings({
    privateChatEnabled: 'false',
    memberImageMode: ' ASKED ',
    memberImageMaxPerTurn: 9,
    memberImageCooldownTurns: 99,
    memberAvatarAuto: 'true',
    momentsEnabled: 0,
    whisperEnabled: 'false',
  });
  assert.equal(custom.privateChatEnabled, false);
  assert.equal(custom.memberImageMode, 'asked');
  assert.equal(custom.memberImageMaxPerTurn, 4);
  assert.equal(custom.memberImageCooldownTurns, 20);
  assert.equal(custom.memberAvatarAuto, true);
  assert.equal(custom.momentsEnabled, false);
  assert.equal(custom.whisperEnabled, false);

  const low = normalizeGroupSettings({
    memberImageMode: 'bad',
    memberImageMaxPerTurn: -5,
    memberImageCooldownTurns: -3,
  });
  assert.equal(low.memberImageMode, 'auto');
  assert.equal(low.memberImageMaxPerTurn, 1);
  assert.equal(low.memberImageCooldownTurns, 0);
  assert.equal(normalizeGroupSettings({ memberImageMode: 'off' }).memberImageMode, 'off');
});

test('groupCore: normalizeGroupProfile 归一签名/简介/标签并去重限长', () => {
  const raw = freeze({
    signature: ' 签名 ',
    bio: ' 简介 ',
    tags: ['标签A', '标签A', '标签B', '  '],
    coverImageId: ' img-cover ',
    updatedAt: '2026-12-20T00:00:00.000Z',
  });
  const before = JSON.stringify(raw);
  const profile = normalizeGroupProfile(raw);
  assert.equal(JSON.stringify(raw), before, '不得修改入参');
  assert.deepEqual(profile, {
    signature: '签名',
    bio: '简介',
    tags: ['标签A', '标签B'],
    coverImageId: 'img-cover',
    updatedAt: '2026-12-20T00:00:00.000Z',
  });
  assert.deepEqual(normalizeGroupProfile(null), {
    signature: '', bio: '', tags: [], coverImageId: '', updatedAt: '',
  });
  assert.deepEqual(normalizeGroupProfile('bad'), {
    signature: '', bio: '', tags: [], coverImageId: '', updatedAt: '',
  });
  const stringTags = normalizeGroupProfile({ tags: '甲，乙、甲', updatedAt: 'bad' });
  assert.deepEqual(stringTags.tags, ['甲', '乙']);
  assert.equal(stringTags.updatedAt, '');
  const long = normalizeGroupProfile({
    signature: 'x'.repeat(200),
    bio: 'y'.repeat(3000),
    tags: Array.from({ length: 30 }, (_, index) => `tag${index}`),
  });
  assert.equal(long.signature.length, 120);
  assert.equal(long.bio.length, 2000);
  assert.equal(long.tags.length, 20);
});

test('groupCore: 成员头像/资料字段归一、avatarMeta 去敏与状态默认', () => {
  const defaults = createGroupMember();
  assert.equal(defaults.avatar, '');
  assert.equal(defaults.avatarFile, '');
  assert.equal(defaults.avatarStatus, 'none');
  assert.equal(defaults.avatarPrompt, '');
  assert.deepEqual(defaults.avatarMeta, {});
  assert.deepEqual(defaults.profile, {
    signature: '', bio: '', tags: [], coverImageId: '', updatedAt: '',
  });

  const raw = freeze({
    id: 'gm-1',
    name: 'A',
    avatar: 'data:image/png;base64,abc',
    avatarFile: ' 0,0,1,1 ',
    avatarPrompt: ` ${'x'.repeat(2500)} `,
    avatarMeta: {
      style: 'anime',
      nested: { apiKey: 'sk-nested', token: 'tok-value', ok: 1 },
      apiKey: 'sk-meta',
      authorization: 'Bearer secret',
      safe: 'yes',
    },
    profile: { signature: ' hi ', bio: ' bio ', tags: ['a', 'a', ' b '] },
  });
  const before = JSON.stringify(raw);
  const member = normalizeGroupMember(raw);
  assert.equal(JSON.stringify(raw), before, '不得修改入参');
  assert.equal(member.avatar, 'data:image/png;base64,abc');
  assert.equal(member.avatarStatus, 'ready');
  assert.equal(member.avatarFile, '0,0,1,1');
  assert.equal(member.avatarPrompt.length, 2000);
  assert.deepEqual(member.avatarMeta, { style: 'anime', nested: { ok: 1 }, safe: 'yes' });
  const memberJson = JSON.stringify(member);
  for (const secret of ['sk-', 'tok-value', 'Bearer secret', 'authorization', 'apiKey', 'api_key']) {
    assert.equal(memberJson.includes(secret), false, `不应保留：${secret}`);
  }
  assert.deepEqual(member.profile, {
    signature: 'hi', bio: 'bio', tags: ['a', 'b'], coverImageId: '', updatedAt: '',
  });

  for (const status of ['none', 'generating', 'ready', 'error']) {
    assert.equal(createGroupMember({ avatarStatus: status }).avatarStatus, status);
  }
  assert.equal(createGroupMember({ avatarStatus: 'bad' }).avatarStatus, 'none');
  assert.equal(createGroupMember({ avatarStatus: 'bad', avatar: 'x' }).avatarStatus, 'ready');
  assert.equal(createGroupMember({ avatarStatus: 'generating', avatar: 'x' }).avatarStatus, 'generating');

  const group = createGroup({ id: 'g', name: 'x', members: [{ id: 'gm-1', name: 'A' }] });
  const next = updateMember(group, 'gm-1', {
    profile: { bio: '新简介', tags: ['x'] },
    avatarStatus: 'generating',
    avatarPrompt: ' headshot prompt ',
  });
  assert.equal(next.members[0].profile.bio, '新简介');
  assert.deepEqual(next.members[0].profile.tags, ['x']);
  assert.equal(next.members[0].avatarStatus, 'generating');
  assert.equal(next.members[0].avatarPrompt, 'headshot prompt');
});

test('groupCore: createGroup 成员归一化、去重与非法丢弃', () => {
  const group = createGroup({
    name: '群',
    members: [
      {
        id: 'gm-1', name: 'A', apiKey: 'sk-member', providerId: 'prov', model: 'model',
        aliases: ['小A', 'A', 'gm-1'], worldBookIds: ['w1', 'w1', ''], priority: 5, temperature: 0.6, maxTokens: 512,
      },
      { id: 'gm-1', name: '重复' },
      null,
      'bad',
      { name: '仅有名字' },
      { id: 'gm-2', personaName: '卡名', enabled: false, muted: true, priority: 500, temperature: 9, maxTokens: -1 },
    ],
  });
  assert.equal(group.members.length, 3);
  const first = group.members[0];
  assert.equal(first.id, 'gm-1');
  assert.equal(first.name, 'A');
  assert.equal(first.personaName, '');
  assert.deepEqual(first.aliases, ['小A']);
  assert.equal(first.providerId, 'prov');
  assert.equal(first.model, 'model');
  assert.deepEqual(first.worldBookIds, ['w1']);
  assert.equal(first.priority, 5);
  assert.equal(first.temperature, 0.6);
  assert.equal(first.maxTokens, 512);
  assert.match(first.color, /^#[0-9a-f]{6}$/i);
  assert.equal(first.enabled, true);
  assert.equal(first.muted, false);
  assert.match(first.joinedAt, ISO_RE);
  assert.equal('apiKey' in first, false);

  const unnamed = group.members[1];
  assert.equal(unnamed.name, '仅有名字');
  assert.match(unnamed.id, /^gm-/);

  const last = group.members[2];
  assert.equal(last.name, '卡名');
  assert.equal(last.personaName, '卡名');
  assert.deepEqual(last.aliases, []);
  assert.equal(last.enabled, false);
  assert.equal(last.muted, true);
  assert.equal(last.priority, 100);
  assert.equal(last.temperature, 2);
  assert.equal(last.maxTokens, null);
});

test('groupCore: createGroup 不保留 apiKey 等密钥字段', () => {
  const group = createGroup({
    id: 'g-secret',
    name: 'x',
    apiKey: 'sk-top',
    settings: { apiKey: 'sk-set', replyMode: 'mention' },
    members: [{ id: 'gm-1', name: 'A', apiKey: 'sk-mem', provider: { apiKey: 'sk-provider' } }],
    usage: { apiKey: 'sk-usage', turns: 3, byMember: { 'gm-1': { turns: 1, apiKey: 'sk-row' } } },
  });
  const json = JSON.stringify(group);
  assert.ok(!json.includes('sk-'));
  assert.ok(!/apikey|api_key/i.test(json));
  assert.equal(group.settings.replyMode, 'mention');
  assert.equal(group.usage.turns, 3);
  assert.deepEqual(group.usage.byMember['gm-1'], { turns: 1, promptTokens: 0, completionTokens: 0, cost: 0 });
  assert.deepEqual(group.messages, []);
});

test('groupCore: createGroupMember 默认值、颜色与别名字符串', () => {
  const member = createGroupMember();
  assert.match(member.id, /^gm-/);
  assert.equal(member.name, '成员');
  assert.equal(member.enabled, true);
  assert.equal(member.muted, false);
  assert.equal(member.priority, 0);
  assert.equal(member.temperature, null);
  assert.equal(member.maxTokens, null);
  assert.deepEqual(member.worldBookIds, []);
  assert.deepEqual(member.aliases, []);
  assert.match(member.joinedAt, ISO_RE);

  const a = createGroupMember({ name: '同名' });
  const b = createGroupMember({ name: '同名' });
  assert.equal(a.color, b.color);

  const withStringAliases = createGroupMember({ name: '阿', personaName: '卡', aliases: '甲，乙,丙', id: 'gm-x' });
  assert.deepEqual(withStringAliases.aliases, ['甲', '乙', '丙']);
  assert.equal(withStringAliases.personaName, '卡');
  assert.equal(normalizeGroupMember(null), null);
  assert.equal(normalizeGroupMember('bad'), null);
});

test('groupCore: createGroupMessage 默认值、发送者推断与状态归一', () => {
  const message = createGroupMessage({ content: '  你好\n' });
  assert.match(message.id, /^msg-/);
  assert.equal(message.senderType, 'bot');
  assert.equal(message.senderId, '');
  assert.equal(message.senderName, 'AI');
  assert.equal(message.content, '  你好\n');
  assert.deepEqual(message.mentions, []);
  assert.equal(message.replyTo, '');
  assert.deepEqual(message.images, []);
  assert.equal(message.status, 'done');
  assert.equal(message.error, '');
  assert.equal(message.turnIndex, 0);
  assert.equal(message.requestId, '');
  assert.deepEqual(message.meta, {});
  assert.match(message.createdAt, ISO_RE);

  const user = createGroupMessage({ senderType: 'user', content: 'hi' });
  assert.equal(user.senderId, 'user');
  assert.equal(user.senderName, '群主');
  const system = createGroupMessage({ senderType: 'system' });
  assert.equal(system.senderId, 'system');
  assert.equal(system.senderName, '系统');

  const weird = createGroupMessage({
    senderType: 'bot', senderId: 'gm-1', senderName: 'A', content: 'x',
    status: 'weird', turnIndex: -3, mentions: ['gm-1', 'gm-1', 'all', 5],
  });
  assert.equal(weird.status, 'done');
  assert.equal(weird.turnIndex, 0);
  assert.deepEqual(weird.mentions, ['gm-1', 'all']);
  assert.equal(createGroupMessage({ status: 'skipped' }).status, 'skipped');
  assert.equal(normalizeGroupMessage(null), null);
});

test('groupCore: updateGroup 更新字段、合并设置且不改入参', () => {
  const group = freeze(createGroup({
    id: 'g-1',
    name: '旧名',
    settings: { replyMode: 'mention', maxConsecutiveBotTurns: 3 },
    members: [{ id: 'gm-1', name: 'A' }],
  }));
  const before = clone(group);
  const next = updateGroup(group, {
    name: ' 新名 ',
    avatar: 'data:image/png;base64,abc',
    settings: { replyMode: 'all', maxTurnsPerBurst: 9 },
    id: 'hacked',
    owner: 'admin',
    members: [],
    apiKey: 'sk',
  });
  assert.notEqual(next, group);
  assert.equal(next.name, '新名');
  assert.equal(next.avatar, 'data:image/png;base64,abc');
  assert.equal(next.settings.replyMode, 'all');
  assert.equal(next.settings.maxConsecutiveBotTurns, 3);
  assert.equal(next.settings.maxTurnsPerBurst, 9);
  assert.equal(next.id, 'g-1');
  assert.equal(next.owner, 'user');
  assert.equal(next.members.length, 1);
  assert.match(next.updatedAt, ISO_RE);
  assert.equal('apiKey' in next, false);
  assert.deepEqual(group, before);

  const noop = updateGroup(group, { id: 'x', apiKey: 'sk' });
  assert.deepEqual(noop, before);
  assert.equal(normalizeGroupChats(undefined).length, 0);
});

test('groupCore: deleteGroup 返回过滤后的新数组且不改入参', () => {
  const groups = freeze([
    createGroup({ id: 'g1', name: '一' }),
    createGroup({ id: 'g2', name: '二' }),
  ]);
  const snapshot = clone(groups);
  const next = deleteGroup(groups, 'g1');
  assert.deepEqual(next.map((group) => group.id), ['g2']);
  assert.deepEqual(groups, snapshot);
  assert.deepEqual(deleteGroup(groups, { id: 'g2' }).map((group) => group.id), ['g1']);
  assert.equal(deleteGroup(groups, 'missing').length, 2);
  assert.equal(deleteGroup(groups, 'missing')[0], groups[0]);
  assert.deepEqual(deleteGroup(null, 'g1'), []);
  assert.deepEqual(deleteGroup('bad', 'g1'), []);
});

test('groupCore: addMember 追加、id 冲突重生成与成员上限', () => {
  const group = freeze(createGroup({ id: 'g', name: 'x', members: [{ id: 'gm-1', name: 'A' }] }));
  const before = clone(group);
  let next = addMember(group, { name: 'B', personaId: 'p', personaName: '卡B', aliases: ['乙'], providerId: 'prov', model: 'm' });
  assert.equal(next.members.length, 2);
  assert.equal(next.members[1].name, 'B');
  assert.equal(next.members[1].personaName, '卡B');
  assert.deepEqual(next.members[1].aliases, ['乙']);
  assert.match(next.members[1].id, /^gm-/);
  assert.match(next.updatedAt, ISO_RE);
  assert.deepEqual(group, before);

  next = addMember(next, { id: 'gm-1', name: 'C' });
  assert.equal(next.members.length, 3);
  assert.equal(next.members[2].name, 'C');
  assert.notEqual(next.members[2].id, 'gm-1');

  const unchanged = addMember(group, null);
  assert.deepEqual(unchanged, before);
  const limited = addMember(createGroup({ id: 'g', name: 'x', members: [{ id: 'gm-1', name: 'A' }] }), { name: 'B' }, { maxMembers: 1 });
  assert.equal(limited.members.length, 1);
});

test('groupCore: removeMember 移除成员但保留消息、置顶与用量', () => {
  let group = createGroup({ id: 'g', name: 'x', members: [{ id: 'gm-1', name: 'A' }, { id: 'gm-2', name: 'B' }] });
  group = appendMessage(group, { id: 'msg-1', senderType: 'user', content: 'hi' });
  group = setPinned(group, 'msg-1', true);
  group = updateMember(group, 'gm-1', {});
  group.usage.byMember['gm-1'] = { turns: 2, promptTokens: 10, completionTokens: 20, cost: 0.3 };
  freeze(group);
  const next = removeMember(group, 'gm-1');
  assert.deepEqual(next.members.map((member) => member.id), ['gm-2']);
  assert.equal(next.messages.length, 1);
  assert.deepEqual(next.pinned, ['msg-1']);
  assert.deepEqual(next.usage.byMember['gm-1'], { turns: 2, promptTokens: 10, completionTokens: 20, cost: 0.3 });
  assert.deepEqual(removeMember(group, 'missing'), group);
  assert.equal(removeMember(null, 'gm-1'), null);
});

test('groupCore: updateMember 字段裁剪、保留 id/joinedAt 与防 apiKey', () => {
  const group = freeze(createGroup({
    id: 'g', name: 'x',
    members: [{ id: 'gm-1', name: 'A', personaId: 'p', joinedAt: '2026-01-01T00:00:00.000Z', providerId: 'old' }],
  }));
  const before = clone(group);
  const next = updateMember(group, 'gm-1', { name: 'A2', model: 'm2', enabled: false, apiKey: 'sk', id: 'hack', joinedAt: '2000-01-01T00:00:00.000Z', providerId: undefined });
  const member = next.members[0];
  assert.equal(member.name, 'A2');
  assert.equal(member.model, 'm2');
  assert.equal(member.enabled, false);
  assert.equal(member.id, 'gm-1');
  assert.equal(member.joinedAt, '2026-01-01T00:00:00.000Z');
  assert.equal(member.providerId, 'old');
  assert.equal('apiKey' in member, false);
  assert.deepEqual(group, before);
  assert.deepEqual(updateMember(group, 'missing', { name: 'X' }), before);
});

test('groupCore: setMemberMuted / setMemberEnabled 切换', () => {
  const group = freeze(createGroup({ id: 'g', name: 'x', members: [{ id: 'gm-1', name: 'A' }] }));
  const before = clone(group);
  let next = setMemberMuted(group, 'gm-1', true);
  assert.equal(next.members[0].muted, true);
  assert.equal(next.members[0].enabled, true);
  next = setMemberMuted(next, 'gm-1', false);
  assert.equal(next.members[0].muted, false);
  next = setMemberEnabled(next, 'gm-1', false);
  assert.equal(next.members[0].enabled, false);
  next = setMemberEnabled(next, 'gm-1', true);
  assert.equal(next.members[0].enabled, true);
  assert.deepEqual(setMemberMuted(group, 'missing', true), before);
  assert.deepEqual(setMemberEnabled(group, 'missing', false), before);
  assert.deepEqual(group, before);
});

test('groupCore: reorderMembers 支持成员 id 顺序与 from/to 下标', () => {
  const group = freeze(createGroup({
    id: 'g', name: 'x',
    members: [{ id: 'gm-1', name: 'A' }, { id: 'gm-2', name: 'B' }, { id: 'gm-3', name: 'C' }],
  }));
  const before = clone(group);
  const byIds = reorderMembers(group, ['gm-3', 'gm-1', 'missing', 'gm-3']);
  assert.deepEqual(byIds.members.map((member) => member.id), ['gm-3', 'gm-1', 'gm-2']);
  assert.deepEqual(group, before);

  const byIndex = reorderMembers(group, 0, 2);
  assert.deepEqual(byIndex.members.map((member) => member.id), ['gm-2', 'gm-3', 'gm-1']);
  assert.deepEqual(reorderMembers(group, 0, 9), before);
  assert.deepEqual(reorderMembers(group, 1, 1), before);
  assert.deepEqual(reorderMembers(group, []), before);
});

test('groupCore: appendMessage 默认值、发送者名回填、排序与重复 id', () => {
  const group = freeze(createGroup({
    id: 'g', name: 'x', createdAt: '2026-01-01T00:00:00.000Z',
    members: [{ id: 'gm-1', name: 'A' }],
  }));
  const before = clone(group);
  let next = appendMessage(group, { senderType: 'bot', senderId: 'gm-1', content: '你好' });
  const first = next.messages[0];
  assert.equal(next.messages.length, 1);
  assert.match(first.id, /^msg-/);
  assert.equal(first.senderType, 'bot');
  assert.equal(first.senderId, 'gm-1');
  assert.equal(first.senderName, 'A');
  assert.equal(first.status, 'done');
  assert.match(first.createdAt, ISO_RE);
  assert.match(next.updatedAt, ISO_RE);
  assert.deepEqual(group, before);

  next = appendMessage(next, { id: first.id, senderType: 'user', content: '重复 id' });
  assert.equal(next.messages.length, 2);
  assert.notEqual(next.messages[1].id, first.id);
  next = appendMessage(next, {
    id: 'msg-old', senderType: 'user', content: '更早', createdAt: '2025-01-01T00:00:00.000Z',
  });
  assert.equal(next.messages[0].id, 'msg-old');
});

test('groupCore: markMessageStreaming/Done/Error/Stopped 状态流转', () => {
  let group = createGroup({ id: 'g', name: 'x', members: [{ id: 'gm-1', name: 'A' }] });
  group = appendMessage(group, { id: 'msg-1', senderType: 'bot', senderId: 'gm-1', content: '' });
  const before = clone(group);

  let next = markMessageStreaming(group, 'msg-1', 'req-1');
  assert.equal(next.messages[0].status, 'streaming');
  assert.equal(next.messages[0].requestId, 'req-1');
  assert.equal(next.messages[0].error, '');

  next = markMessageDone(next, 'msg-1', { content: '最终', meta: { tokens: 5 } });
  assert.equal(next.messages[0].status, 'done');
  assert.equal(next.messages[0].content, '最终');
  assert.deepEqual(next.messages[0].meta, { tokens: 5 });
  assert.equal(next.messages[0].requestId, 'req-1');
  assert.equal(next.messages[0].error, '');

  next = markMessageError(next, 'msg-1', '网络失败');
  assert.equal(next.messages[0].status, 'error');
  assert.equal(next.messages[0].error, '网络失败');

  next = markMessageStopped(next, 'msg-1', { content: '部分' });
  assert.equal(next.messages[0].status, 'stopped');
  assert.equal(next.messages[0].error, '');
  assert.equal(next.messages[0].content, '部分');
  assert.equal(next.messages[0].requestId, 'req-1');

  assert.deepEqual(markMessageDone(group, 'missing'), before);
  assert.deepEqual(group, before);
});

test('groupCore: updateMessage 只接受消息内容补丁并合并 meta', () => {
  const group = freeze(appendMessage(
    createGroup({ id: 'g', name: 'x', members: [{ id: 'gm-1', name: 'A' }] }),
    { id: 'msg-1', senderType: 'bot', senderId: 'gm-1', senderName: 'A', content: 'a', mentions: ['gm-1'], meta: { old: 1 } },
  ));
  const before = clone(group);
  const next = updateMessage(group, 'msg-1', {
    content: 'b',
    mentions: ['all'],
    meta: { added: 2 },
    id: 'hack',
    senderType: 'user',
    senderId: 'user',
    senderName: 'hack',
    createdAt: '2000-01-01T00:00:00.000Z',
  });
  const message = next.messages[0];
  assert.equal(message.content, 'b');
  assert.deepEqual(message.mentions, ['all']);
  assert.deepEqual(message.meta, { old: 1, added: 2 });
  assert.equal(message.id, 'msg-1');
  assert.equal(message.senderType, 'bot');
  assert.equal(message.senderId, 'gm-1');
  assert.equal(message.senderName, 'A');
  assert.equal(message.createdAt, group.messages[0].createdAt);
  assert.deepEqual(group, before);

  const noop = updateMessage(group, 'msg-1', { id: 'x', senderType: 'user' });
  assert.deepEqual(noop, before);
  assert.equal(updateMessage(group, 'missing', { content: 'x' }).messages.length, 1);
  assert.equal(updateMessage(group, 'msg-1', { status: 'skipped' }).messages[0].status, 'skipped');
});

test('groupCore: deleteMessage 清理置顶，clearMessages 清空消息与置顶', () => {
  let group = createGroup({ id: 'g', name: 'x', members: [{ id: 'gm-1', name: 'A' }] });
  group = updateGroup(group, { summary: '既有摘要' });
  group = appendMessage(group, { id: 'msg-1', senderType: 'user', content: 'hi' });
  group = appendMessage(group, { id: 'msg-2', senderType: 'bot', senderId: 'gm-1', content: 'yo' });
  group = setPinned(group, 'msg-1', true);
  group = setPinned(group, 'msg-2', true);
  const before = clone(group);

  let next = deleteMessage(group, 'msg-1');
  assert.deepEqual(next.messages.map((message) => message.id), ['msg-2']);
  assert.deepEqual(next.pinned, ['msg-2']);
  assert.deepEqual(group, before);
  assert.deepEqual(deleteMessage(group, 'missing'), before);

  next = clearMessages(next);
  assert.deepEqual(next.messages, []);
  assert.deepEqual(next.pinned, []);
  assert.equal(next.summary, '既有摘要');
  assert.deepEqual(clearMessages(createGroup({ id: 'g2', name: '空群' })).messages, []);
});

test('groupCore: setPinned 置顶/取消、上限与未知消息', () => {
  let group = createGroup({ id: 'g', name: 'x' });
  for (let index = 1; index <= 4; index += 1) {
    group = appendMessage(group, { id: `msg-${index}`, senderType: 'user', content: `消息 ${index}` });
  }
  group = setPinned(group, 'msg-1', true, { maxPinned: 2 });
  assert.deepEqual(group.pinned, ['msg-1']);
  group = setPinned(group, 'msg-2', true, { maxPinned: 2 });
  assert.deepEqual(group.pinned, ['msg-1', 'msg-2']);
  group = setPinned(group, 'msg-3', true, { maxPinned: 2 });
  assert.deepEqual(group.pinned, ['msg-2', 'msg-3']);
  group = setPinned(group, 'msg-2', false, { maxPinned: 2 });
  assert.deepEqual(group.pinned, ['msg-3']);
  const before = clone(group);
  assert.deepEqual(setPinned(group, 'msg-3', true, { maxPinned: 2 }), before);
  assert.deepEqual(setPinned(group, 'msg-404', true, { maxPinned: 2 }), before);
  assert.deepEqual(setPinned(group, 'msg-2', false, { maxPinned: 2 }), before);
});

test('groupCore: setAnnouncement 修剪、长度上限与空值', () => {
  const group = freeze(createGroup({ id: 'g', name: 'x' }));
  const before = clone(group);
  const next = setAnnouncement(group, '  规则一\n规则二  ');
  assert.equal(next.announcement, '规则一\n规则二');
  assert.deepEqual(group, before);
  const long = setAnnouncement(next, '字'.repeat(2100));
  assert.equal(long.announcement.length, 2000);
  assert.deepEqual(setAnnouncement(next, '规则一\n规则二'), next);
  assert.equal(setAnnouncement(next, null).announcement, '');
});

test('groupCore: parseMentions 名称、群名片、角色卡名、别名与成员 id', () => {
  const members = mentionMembers();
  let result = parseMentions('@秦书瑶 晚上好 @gm-b', members);
  assert.deepEqual(result.memberIds, ['gm-a', 'gm-b']);
  assert.equal(result.all, false);
  assert.equal(result.text, '晚上好');

  assert.deepEqual(parseMentions('@书瑶 在吗', members).memberIds, ['gm-a']);
  assert.deepEqual(parseMentions('@瑶瑶 在吗', members).memberIds, ['gm-a']);
  assert.deepEqual(parseMentions('@林夏 在吗', members).memberIds, ['gm-b']);
  assert.deepEqual(parseMentions('@gm-a 在吗', members).memberIds, ['gm-a']);
  assert.deepEqual(parseMentions('@gm-a在吗', members).memberIds, ['gm-a']);
  assert.equal(parseMentions('@gm-a在吗', members).text, '在吗');
});

test('groupCore: parseMentions @全体成员 与 @all', () => {
  const members = mentionMembers();
  let result = parseMentions('@全体成员 开会 @秦书瑶', members);
  assert.equal(result.all, true);
  assert.deepEqual(result.memberIds, ['gm-a']);
  assert.equal(result.text, '开会');

  result = parseMentions('@all 通知', members);
  assert.equal(result.all, true);
  assert.deepEqual(result.memberIds, []);
  assert.equal(result.text, '通知');
  assert.equal(parseMentions('@ALL 通知', members).all, true);
  assert.equal(parseMentions('@全体成员们 你好', members).all, false);
});

test('groupCore: parseMentions 不误判邮箱与无关 @', () => {
  const members = mentionMembers();
  const email = '联系我 user@example.com，@不存在 或 @allhands';
  const result = parseMentions(email, members);
  assert.deepEqual(result.memberIds, []);
  assert.equal(result.all, false);
  assert.equal(result.text, email);
  assert.equal(parseMentions('user@秦书瑶', members).memberIds.length, 0);
  assert.equal(parseMentions('@秦书瑶@林夏', members).memberIds.length, 2);
});

test('groupCore: parseMentions 共享别名、最长别名与空输入', () => {
  const members = [
    createGroupMember({ id: 'gm-1', name: '秦书', aliases: ['小A'] }),
    createGroupMember({ id: 'gm-2', name: '秦书瑶', aliases: ['小A'] }),
  ];
  let result = parseMentions('@秦书瑶 你好', members);
  assert.deepEqual(result.memberIds, ['gm-2']);
  assert.equal(result.text, '你好');

  result = parseMentions('@小A 你们好', members);
  assert.deepEqual(result.memberIds, ['gm-1', 'gm-2']);
  assert.equal(result.text, '你们好');

  assert.deepEqual(parseMentions('', members), { memberIds: [], all: false, text: '' });
  assert.deepEqual(parseMentions(null, null), { memberIds: [], all: false, text: '' });
  assert.deepEqual(parseMentions('@秦书瑶', null), { memberIds: [], all: false, text: '@秦书瑶' });
});

test('groupCore: normalizeGroupChat 非对象返回 null，缺失字段补默认值', () => {
  assert.equal(normalizeGroupChat(null), null);
  assert.equal(normalizeGroupChat([]), null);
  assert.equal(normalizeGroupChat('bad'), null);
  const group = normalizeGroupChat({
    id: 'group-x',
    name: '',
    owner: 'admin',
    apiKey: 'sk',
    members: [
      { id: 'gm-1', name: 'A' },
      { id: 'gm-1', name: '重复' },
      null,
      { name: '无名' },
    ],
    messages: [],
    settings: { replyMode: 'all' },
    createdAt: 'bad-time',
    updatedAt: 'bad-time',
  });
  assert.equal(group.name, '未命名群聊');
  assert.equal(group.owner, 'user');
  assert.equal(group.members.length, 2);
  assert.equal(group.members[0].name, 'A');
  assert.equal(group.members[1].name, '无名');
  assert.match(group.members[1].id, /^gm-/);
  assert.equal(group.settings.replyMode, 'all');
  assert.equal(group.settings.maxConsecutiveBotTurns, 4);
  assert.match(group.createdAt, ISO_RE);
  assert.equal(group.updatedAt, group.createdAt);
  assert.equal('apiKey' in group, false);
  assert.deepEqual(group.usage, { turns: 0, promptTokens: 0, completionTokens: 0, estimatedCost: 0, byMember: {} });
});

test('groupCore: normalizeGroupChat 成员去重与消息排序/去重', () => {
  const group = normalizeGroupChat({
    id: 'g',
    name: 'x',
    members: [
      { id: 'gm-1', name: 'A' },
      { id: 'gm-1', name: 'B' },
      { id: 'gm-2', name: 'C' },
    ],
    messages: [
      { id: 'msg-b', senderType: 'user', content: 'b', createdAt: '2026-01-02T00:00:00.000Z' },
      { id: 'msg-a', senderType: 'bot', senderId: 'gm-1', content: 'a', createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 'msg-c', senderType: 'system', content: 'c', createdAt: '2026-01-03T00:00:00.000Z' },
      { id: 'msg-b', senderType: 'user', content: '重复 id' },
      null,
    ],
  });
  assert.deepEqual(group.members.map((member) => member.id), ['gm-1', 'gm-2']);
  assert.equal(group.members[0].name, 'A');
  assert.deepEqual(group.messages.map((message) => message.id), ['msg-a', 'msg-b', 'msg-c']);
  assert.equal(group.messages[0].senderName, 'A');
  assert.equal(group.messages[1].content, 'b');
});

test('groupCore: normalizeGroupChat 不保留任意层级 apiKey', () => {
  const group = normalizeGroupChat({
    id: 'g',
    name: 'x',
    apiKey: 'sk-8',
    members: [{ id: 'gm-1', name: 'A', apiKey: 'sk-1' }],
    messages: [{
      id: 'msg-1', senderType: 'bot', senderId: 'gm-1', content: 'x',
      meta: { apiKey: 'sk-2', nested: { api_key: 'sk-3', ok: 1 } },
      images: [{ apiKey: 'sk-4', name: 'i' }],
    }],
    settings: { apiKey: 'sk-5' },
    usage: { apiKey: 'sk-6', turns: 2, byMember: { 'gm-1': { apiKey: 'sk-7', turns: 1 } } },
  });
  const json = JSON.stringify(group);
  assert.ok(!/sk-\d/.test(json));
  assert.ok(!/apikey|api_key/i.test(json));
  assert.equal(group.messages[0].meta.nested.ok, 1);
  assert.deepEqual(group.messages[0].images, [{ name: 'i' }]);
  assert.equal(group.usage.turns, 2);
  assert.equal(group.usage.byMember['gm-1'].turns, 1);
});

test('groupCore: normalizeGroupChat usage 默认值与非法数字处理', () => {
  const group = normalizeGroupChat({
    id: 'g',
    name: 'x',
    usage: {
      turns: '3',
      promptTokens: -5,
      completionTokens: '7.9',
      estimatedCost: '1.5',
      byMember: {
        'gm-1': { turns: '2', promptTokens: 'x', completionTokens: 4, cost: '0.25', apiKey: 'sk' },
        '': { turns: 1 },
        bad: 'not-object',
      },
    },
  });
  assert.equal(group.usage.turns, 3);
  assert.equal(group.usage.promptTokens, 0);
  assert.equal(group.usage.completionTokens, 7);
  assert.equal(group.usage.estimatedCost, 1.5);
  assert.deepEqual(group.usage.byMember, {
    'gm-1': { turns: 2, promptTokens: 0, completionTokens: 4, cost: 0.25 },
  });
});

test('groupCore: 默认 500 条消息上限、摘要占位与置顶清理', () => {
  const group = normalizeGroupChat({
    id: 'g',
    name: 'x',
    messages: makeMessages(505),
    pinned: ['msg-1', 'msg-500', 'msg-x'],
    createdAt: '2026-01-01T00:00:00.000Z',
  });
  assert.equal(group.messages.length, MAX_GROUP_MESSAGES);
  assert.equal(group.messages[0].id, 'msg-summary-omitted');
  assert.equal(group.messages[0].senderType, 'system');
  assert.equal(group.messages[0].meta.summaryPlaceholder, true);
  assert.equal(group.messages[0].meta.omitted, 6);
  assert.match(group.messages[0].content, /6 条群消息已省略/);
  assert.equal(group.messages[1].id, 'msg-7');
  assert.equal(group.messages[499].id, 'msg-505');
  assert.deepEqual(group.pinned, ['msg-500']);
});

test('groupCore: 截断占位合并、append 后保持上限且归一幂等', () => {
  const raw = normalizeGroupChat({ id: 'g', name: 'x', messages: makeMessages(5) }, { maxMessages: 3 });
  assert.deepEqual(raw.messages.map((message) => message.id), ['msg-summary-omitted', 'msg-4', 'msg-5']);
  assert.equal(raw.messages[0].meta.omitted, 3);
  assert.deepEqual(normalizeGroupChat(raw, { maxMessages: 3 }), raw);

  const appended = appendMessage(raw, { id: 'msg-6', senderType: 'user', content: '新' }, { maxMessages: 3 });
  assert.equal(appended.messages.length, 3);
  assert.equal(appended.messages[0].id, 'msg-summary-omitted');
  assert.equal(appended.messages[0].meta.omitted, 4);
  assert.deepEqual(appended.messages.slice(1).map((message) => message.id), ['msg-5', 'msg-6']);
  assert.equal(trimGroupMessages([], 3).length, 0);
  assert.equal(trimGroupMessages(raw.messages, 3).length, 3);
});

test('groupCore: normalizeGroupChat 不修改入参（深度冻结）', () => {
  const raw = freeze({
    id: 'g',
    name: ' 群 ',
    members: [{ id: 'gm-1', name: 'A' }],
    messages: [
      { id: 'msg-1', senderType: 'user', content: 'hi', createdAt: '2026-01-01T00:00:00.000Z', meta: { a: 1 }, images: [] },
      { id: 'msg-2', senderType: 'bot', senderId: 'gm-1', content: 'yo', createdAt: '2026-01-02T00:00:00.000Z' },
    ],
    settings: { replyMode: 'all' },
    pinned: ['msg-1'],
    usage: { turns: 1, byMember: { 'gm-1': { turns: 1 } } },
  });
  const snapshot = JSON.stringify(raw);
  const group = normalizeGroupChat(raw);
  assert.equal(JSON.stringify(raw), snapshot);
  assert.notEqual(group, raw);
  assert.equal(group.name, '群');
  assert.equal(group.messages.length, 2);
  assert.equal(group.pinned[0], 'msg-1');
});

test('groupCore: normalizeGroupChats 旧数据缺字段、非法丢弃、去重与群数上限', () => {
  assert.deepEqual(normalizeGroupChats(undefined), []);
  assert.deepEqual(normalizeGroupChats(null), []);
  assert.deepEqual(normalizeGroupChats('bad'), []);
  assert.deepEqual(normalizeGroupChats({}), []);
  assert.deepEqual(normalizeGroupChats([null, 'bad']), []);

  const groups = freeze(Array.from({ length: 35 }, (_, index) => ({ id: `group-${index}`, name: `群${index}` })));
  const list = normalizeGroupChats(groups);
  assert.equal(list.length, MAX_GROUP_CHATS);
  assert.equal(list[0].id, 'group-5');
  assert.equal(list[29].id, 'group-34');

  const deduped = normalizeGroupChats([
    { id: 'g1', name: 'a' },
    { id: 'g1', name: 'dup' },
    { id: 'g2', name: 'b' },
  ]);
  assert.deepEqual(deduped.map((group) => group.id), ['g1', 'g2']);
  assert.equal(deduped[0].name, 'a');
  assert.deepEqual(normalizeGroupChats([
    { id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' },
  ], { maxGroups: 2 }).map((group) => group.id), ['b', 'c']);
});

test('groupCore: isPassText 识别 PASS、不发言、跳过、沉默与反例', () => {
  for (const text of [
    'PASS', 'pass', ' Pass! ', '[pass]', '（不发言）', '不发言', 'PASS（不发言）',
    '跳过', '跳过。', '沉默', '**PASS**', 'skip', 'silent', '（跳过）',
  ]) {
    assert.equal(isPassText(text), true, `应识别为 PASS: ${text}`);
  }
  for (const text of ['', '   ', '我选择沉默', '我不想跳过这个话题', 'pass the salt', '跳过这段剧情', 'PASS：这次不说了', null, undefined, 123]) {
    assert.equal(isPassText(text), false, `不应识别为 PASS: ${String(text)}`);
  }
});

test('groupCore: nextTurnBudget 用户消息重置与连续 AI 上限', () => {
  const base = createGroup({ id: 'g', name: 'x', members: [{ id: 'gm-1', name: 'A' }] });
  let group = appendMessage(base, { id: 'msg-u1', senderType: 'user', content: '开始' });
  assert.equal(nextTurnBudget(group, { senderType: 'user' }), 4);
  assert.equal(nextTurnBudget(group, 'user'), 4);
  group = appendMessage(group, { id: 'msg-b1', senderType: 'bot', senderId: 'gm-1', content: '回1' });
  group = appendMessage(group, { id: 'msg-b2', senderType: 'bot', senderId: 'gm-1', content: '回2' });
  assert.equal(nextTurnBudget(group), 2);
  assert.equal(nextTurnBudget(group, { senderType: 'bot' }), 2);
  assert.equal(nextTurnBudget(group, { senderType: 'user' }), 4);
  group = appendMessage(group, { id: 'msg-sys', senderType: 'system', content: '本轮结束' });
  assert.equal(nextTurnBudget(group), 2);

  const capped = createGroup({
    id: 'g2', name: 'x', settings: { maxConsecutiveBotTurns: 10, maxTurnsPerBurst: 6 },
  });
  let other = appendMessage(capped, { id: 'u1', senderType: 'user', content: '开始' });
  other = appendMessage(other, { id: 'b1', senderType: 'bot', senderId: 'gm-1', content: '1' });
  other = appendMessage(other, { id: 'b2', senderType: 'bot', senderId: 'gm-1', content: '2' });
  other = appendMessage(other, { id: 'b3', senderType: 'bot', senderId: 'gm-1', content: '3' });
  assert.equal(nextTurnBudget(other), 3);
  assert.equal(nextTurnBudget(other, { senderType: 'user' }), 6);
  assert.equal(nextTurnBudget(other, { usedTurns: 5 }), 1);
  assert.equal(nextTurnBudget(other, { usedTurns: 99 }), 0);
  assert.equal(nextTurnBudget(null), 0);
});

test('groupCore: buildGroupRoster 生成成员名单与状态标记', () => {
  const group = createGroup({
    id: 'g', name: '群',
    members: [
      { id: 'gm-1', name: '秦书瑶', personaName: '书瑶' },
      { id: 'gm-2', name: '林夏', enabled: false, muted: true },
    ],
  });
  const roster = buildGroupRoster(group);
  assert.match(roster, /【群成员名单】/);
  assert.match(roster, /秦书瑶/);
  assert.match(roster, /角色卡：书瑶/);
  assert.match(roster, /\[gm-1\]/);
  assert.match(roster, /林夏/);
  assert.match(roster, /已停用/);
  assert.match(roster, /已静音/);
  assert.equal(buildGroupRoster(createGroup({ id: 'g2', name: '空' })), '【群成员名单】\n（暂无成员）');
  assert.match(buildGroupRoster(null), /暂无成员/);
});

test('groupCore: buildGroupSummaryText 汇总群名、成员、公告与前情提要', () => {
  let group = createGroup({ id: 'g', name: '夜谈', members: [{ id: 'gm-1', name: 'A' }, { id: 'gm-2', name: 'B' }] });
  group = setAnnouncement(group, '十点熄灯');
  group = updateGroup(group, { summary: '昨天聊了考试' });
  const text = buildGroupSummaryText(group);
  assert.match(text, /群名：夜谈/);
  assert.match(text, /群成员：A、B/);
  assert.match(text, /群公告：十点熄灯/);
  assert.match(text, /前情提要：昨天聊了考试/);
  const empty = buildGroupSummaryText(createGroup({ id: 'g2', name: '空' }));
  assert.match(empty, /群成员：（暂无）/);
  assert.match(empty, /群公告：（无）/);
  assert.match(empty, /前情提要：（无）/);
});

test('groupCore: estimateGroupUsage 按历史字符估算 tokens/成本（不改入参）', () => {
  const messages = freeze([
    { senderType: 'user', content: '12345678' },
    { senderType: 'bot', senderId: 'gm-1', content: 'abcd', status: 'done' },
    { senderType: 'user', content: 'xy' },
    { senderType: 'bot', senderId: 'gm-2', content: '1234567890', status: 'done' },
  ]);
  const snapshot = JSON.stringify(messages);
  const usage = estimateGroupUsage(messages, { promptPricePerMillion: 1, completionPricePerMillion: 2 });
  assert.equal(JSON.stringify(messages), snapshot);
  assert.equal(usage.turns, 2);
  assert.equal(usage.promptTokens, 6);
  assert.equal(usage.completionTokens, 4);
  assert.equal(usage.totalTokens, 10);
  assert.deepEqual(usage.chars, { prompt: 22, completion: 14, total: 36 });
  assert.ok(Math.abs(usage.estimatedCost - 0.000014) < 1e-12);
  assert.deepEqual(usage.byMember['gm-1'], { turns: 1, promptTokens: 2, completionTokens: 1, cost: 0.000004 });
  assert.deepEqual(usage.byMember['gm-2'], { turns: 1, promptTokens: 4, completionTokens: 3, cost: 0.00001 });
  const noPrice = estimateGroupUsage({ messages });
  assert.equal(noPrice.estimatedCost, 0);
  assert.equal(noPrice.promptTokens, 6);
  assert.deepEqual(estimateGroupUsage([]), {
    turns: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedCost: 0,
    chars: { prompt: 0, completion: 0, total: 0 }, byMember: {},
  });
});

test('groupCore: estimateGroupUsage 跳过占位、skipped 计调用但不进入上下文', () => {
  const usage = estimateGroupUsage([
    { senderType: 'system', content: '系统', meta: { summaryPlaceholder: true, omitted: 5 } },
    { senderType: 'user', content: '1234' },
    { senderType: 'bot', senderId: 'gm-1', content: 'PASS', status: 'skipped' },
    { senderType: 'bot', senderId: 'gm-1', content: '12345678', status: 'done' },
  ]);
  assert.equal(usage.turns, 2);
  // 第一次 prompt=4、completion=4；第二次上下文仍为 4（PASS 不进入上下文），prompt=4、completion=8。
  assert.equal(usage.promptTokens, 2);
  assert.equal(usage.completionTokens, 1 + 2);
  assert.deepEqual(usage.byMember['gm-1'], {
    turns: 2, promptTokens: 2, completionTokens: 3, cost: 0,
  });
  assert.equal(estimateGroupUsage(null).turns, 0);
});

test('groupCore: 常量与上限导出', () => {
  assert.equal(MAX_GROUP_CHATS, 30);
  assert.equal(MAX_GROUP_MEMBERS, 50);
  assert.equal(MAX_GROUP_MESSAGES, 500);
  assert.equal(MAX_PINNED_MESSAGES, 10);
  assert.equal(GROUP_LIMITS.groups, 30);
  assert.equal(GROUP_LIMITS.messages, 500);
});

test('groupCore: appCore 复用 groupChats 默认值与 normalizeGroupChats', () => {
  assert.deepEqual(defaults.groupChats, []);
  assert.equal(defaults.groupChats, defaults.groupChats);
  const list = appCoreNormalizeGroupChats([
    { id: 'g1', name: '群一', members: [{ id: 'gm-1', name: 'A', apiKey: 'sk' }] },
    { id: 'g1', name: '重复' },
    { id: 'g2', name: '群二' },
    null,
  ]);
  assert.deepEqual(list.map((group) => group.id), ['g1', 'g2']);
  assert.equal(list[0].members.length, 1);
  assert.equal('apiKey' in list[0].members[0], false);
  assert.deepEqual(appCoreNormalizeGroupChats(undefined), []);
  assert.deepEqual(appCoreNormalizeGroupChats(null), []);
});

// ---------------------------------------------------------------------------
// 单张角色卡 + 自动识别角色（task-13）
// ---------------------------------------------------------------------------

const detectBook = () => ({
  id: 'wb-xingcheng',
  name: '星澄学园世界书',
  enabled: true,
  apiKey: 'sk-book-secret',
  entries: [
    {
      id: 'e-su', name: 'NPC｜苏惜妍｜核心卡（完整）', keywords: ['苏惜妍', '惜妍', '苏老师', '班主任', '你'],
      appearanceTags: '1woman, teacher, dark low ponytail, glasses, white blouse, beige blazer, calm',
      content: 'SU_CORE：苏惜妍是班主任。', enabled: true,
    },
    {
      id: 'e-lin', name: 'NPC｜林兰馨｜核心卡（完整）', keywords: ['林兰馨', '兰馨', '会长'],
      appearanceTags: '1girl, tall, black high ponytail, violet eyes, glasses',
      content: 'LIN_CORE：林兰馨是学生会会长。', enabled: true,
    },
    {
      id: 'e-qin', name: 'NPC｜秦书瑶｜核心卡（完整）', keywords: ['秦书瑶', '书瑶'],
      appearanceTags: '1girl, long dark hair, cream knit cardigan',
      content: 'QIN_CORE：秦书瑶温柔细腻。', enabled: true,
    },
    {
      id: 'e-aili', name: 'NPC｜秋月爱莉｜核心卡（完整）', keywords: ['秋月爱莉', '爱莉'],
      appearanceTags: '1girl, petite, golden blonde twin tails, blue eyes',
      content: 'AILI_CORE：秋月爱莉嘴硬心软。', enabled: true,
    },
    {
      id: 'e-user', name: 'NPC｜阿振｜核心卡（完整）', keywords: ['阿振', '主角'],
      appearanceTags: '1boy, short black hair, dark hoodie',
      content: 'USER_CARD：阿振是群主。', enabled: true,
    },
    {
      id: 'e-gm', name: 'NPC｜星澄学园｜核心卡（完整）', keywords: ['星澄学园', 'GM'],
      appearanceTags: 'stage, school',
      content: 'GM_CARD：星澄学园是 GM。', enabled: true,
    },
    {
      id: 'e-disabled', name: 'NPC｜停用角色｜核心卡（完整）', keywords: ['停用角色'],
      appearanceTags: '1girl, pink dress', content: 'DISABLED_CARD', enabled: false,
    },
    {
      id: 'e-noappearance', name: 'NPC｜无外观角色｜核心卡（完整）', keywords: ['无外观角色'],
      content: 'NO_APPEARANCE_CARD', enabled: true,
    },
  ],
});

const detectSettings = () => ({
  userName: '阿振',
  userAppearanceTags: '1boy, male, short black hair, dark hoodie',
  apiKey: 'sk-settings-secret',
});

test('groupCore: 单张角色卡字段 personaId/singleRoleCard/source/autoDetected 归一与保留', () => {
  const group = createGroup({
    name: '星澄学园·宿舍夜谈',
    personaId: 'persona-gm',
    settings: { singleRoleCard: true, replyMode: 'smart' },
    members: [
      {
        name: '苏惜妍', aliases: ['苏老师', '惜妍'], personaId: 'persona-gm', personaName: '星澄学园',
        source: 'worldbook', autoDetected: true, worldBookIds: ['wb-1'], providerId: 'prov-a', model: 'm-a',
      },
      { name: '林兰馨', personaId: 'persona-gm', personaName: '星澄学园', source: 'worldbook', autoDetected: true },
    ],
  });
  assert.equal(group.personaId, 'persona-gm');
  assert.equal(group.settings.singleRoleCard, true);
  assert.equal(group.settings.replyMode, 'smart');
  assert.equal(group.members[0].source, 'worldbook');
  assert.equal(group.members[0].autoDetected, true);
  assert.deepEqual(group.members[0].aliases, ['苏老师', '惜妍']);
  assert.equal(group.members[0].personaId, 'persona-gm');
  assert.deepEqual(group.members[0].worldBookIds, ['wb-1']);

  // 新群默认单张角色卡；未传 personaId 时为空。
  const plain = createGroup({ name: '新群' });
  assert.equal(plain.personaId, '');
  assert.equal(plain.settings.singleRoleCard, true);
  assert.equal(createDefaultGroupSettings().singleRoleCard, true);

  // 成员归一：旧成员缺省为 ''/false；source 非法回退；autoDetected=true 时 source 补 worldbook。
  const legacy = createGroupMember({ name: '旧成员', personaId: 'p-old', personaName: '旧卡' });
  assert.equal(legacy.source, '');
  assert.equal(legacy.autoDetected, false);
  const auto = createGroupMember({ name: '自动成员', autoDetected: 'true', source: 'bad-source' });
  assert.equal(auto.autoDetected, true);
  assert.equal(auto.source, 'worldbook');
  const manual = createGroupMember({ name: '手动成员', source: 'manual' });
  assert.equal(manual.source, 'manual');
  assert.equal(manual.autoDetected, false);

  // updateGroup 可改群 personaId；updateMember 保留来源标记并可改别名。
  const moved = updateGroup(group, { personaId: 'persona-2' });
  assert.equal(moved.personaId, 'persona-2');
  assert.equal(moved.members[0].source, 'worldbook');
  const renamed = updateMember(moved, moved.members[0].id, { aliases: ['苏老师'], name: '苏惜妍' });
  assert.equal(renamed.members[0].source, 'worldbook');
  assert.equal(renamed.members[0].autoDetected, true);
  assert.deepEqual(renamed.members[0].aliases, ['苏老师']);
  assert.equal(renamed.members[0].personaName, '星澄学园');
});

test('groupCore: 旧群缺失 singleRoleCard 时按成员角色卡分布推断，旧多角色卡群继续可用', () => {
  // 旧多角色卡群：成员各自绑定不同角色卡 => false，group.personaId 保持空。
  const legacyMulti = normalizeGroupChat({
    id: 'g-legacy', name: '旧多角色卡群',
    members: [
      { id: 'gm-1', name: '秦书瑶', personaId: 'p-qin', personaName: '秦书瑶' },
      { id: 'gm-2', name: '林兰馨', personaId: 'p-lin', personaName: '林兰馨' },
    ],
  });
  assert.equal(legacyMulti.settings.singleRoleCard, false);
  assert.equal(legacyMulti.personaId, '');
  assert.deepEqual(legacyMulti.members.map((member) => member.personaId), ['p-qin', 'p-lin']);

  // 旧共享卡群：成员共享同一张卡但群级没写 personaId => true，并补 personaId。
  const legacyShared = normalizeGroupChat({
    id: 'g-shared', name: '旧共享卡群',
    members: [
      { id: 'gm-1', name: '苏惜妍', personaId: 'p-gm', source: 'worldbook', autoDetected: true },
      { id: 'gm-2', name: '林兰馨', personaId: 'p-gm', source: 'worldbook', autoDetected: true },
    ],
  });
  assert.equal(legacyShared.settings.singleRoleCard, true);
  assert.equal(legacyShared.personaId, 'p-gm');

  // 旧群完全没有 personaId：按单角色卡处理，personaId 为空。
  const noPersona = normalizeGroupChat({ id: 'g-none', name: '无卡旧群', members: [{ id: 'gm-1', name: 'A' }] });
  assert.equal(noPersona.settings.singleRoleCard, true);
  assert.equal(noPersona.personaId, '');

  // 显式值优先；显式 true 不会被成员分布改写。
  const explicitTrue = normalizeGroupChat({
    id: 'g-true', name: '显式单卡',
    settings: { singleRoleCard: true },
    members: [{ id: 'gm-1', name: 'A', personaId: 'p1' }, { id: 'gm-2', name: 'B', personaId: 'p2' }],
  });
  assert.equal(explicitTrue.settings.singleRoleCard, true);
  const explicitFalse = normalizeGroupChat({
    id: 'g-false', name: '显式多卡',
    settings: { singleRoleCard: false },
    members: [{ id: 'gm-1', name: 'A', personaId: 'p-gm' }, { id: 'gm-2', name: 'B', personaId: 'p-gm' }],
  });
  assert.equal(explicitFalse.settings.singleRoleCard, false);

  // createGroup 同理：成员各自不同角色卡 => false；无成员/共享卡 => true。
  const createdMulti = createGroup({
    name: '多卡', members: [{ name: 'A', personaId: 'p1' }, { name: 'B', personaId: 'p2' }],
  });
  assert.equal(createdMulti.settings.singleRoleCard, false);
  const createdShared = createGroup({
    name: '单卡', personaId: 'p-gm', members: [{ name: 'A', personaId: 'p-gm' }, { name: 'B', personaId: 'p-gm' }],
  });
  assert.equal(createdShared.settings.singleRoleCard, true);
  assert.equal(createdShared.personaId, 'p-gm');

  // 归一幂等。
  assert.deepEqual(normalizeGroupChat(legacyMulti), legacyMulti);
  assert.deepEqual(normalizeGroupChat(legacyShared), legacyShared);
});

test('groupCore: detectGroupCharacters 从世界书识别角色，过滤 isUser/群主/共享卡/停用/无外观', () => {
  const book = freeze(detectBook());
  const settings = freeze(detectSettings());
  const persona = freeze({ id: 'persona-gm', name: '星澄学园', systemPrompt: '你是 GM，扮演所有 NPC。' });
  const snapshot = JSON.stringify({ book, settings, persona });
  const detected = detectGroupCharacters({ persona, worldBooks: [book], settings });
  assert.equal(JSON.stringify({ book, settings, persona }), snapshot, '不得修改入参');
  assert.deepEqual(detected.map((item) => item.name), ['苏惜妍', '林兰馨', '秦书瑶', '秋月爱莉']);

  const su = detected[0];
  assert.deepEqual(su.aliases, ['惜妍', '苏老师', '班主任']);
  assert.match(su.appearanceTags, /^1woman, teacher/);
  assert.equal('NPC｜苏惜妍｜核心卡（完整）' in su, false);
  assert.equal(su.aliases.includes('NPC｜苏惜妍｜核心卡（完整）'), false, '长条目名不作为别名');
  assert.equal(su.aliases.includes('你'), false, '通用用户别名不混入成员别名');
  assert.equal(detected.some((item) => item.name === '阿振'), false, '用户/群主不应被识别为成员');
  assert.equal(detected.some((item) => item.name === '星澄学园'), false, '共享角色卡本身不作为成员');
  assert.equal(detected.some((item) => item.name === '停用角色'), false);
  assert.equal(detected.some((item) => item.name === '无外观角色'), false);

  // 传 persona: null 时不按共享卡名排除。
  const withoutPersona = detectGroupCharacters({ persona: null, worldBooks: [book], settings });
  assert.equal(withoutPersona.some((item) => item.name === '星澄学园'), true);

  // 不读 key：结果与输入不含任何密钥。
  const json = JSON.stringify(detected);
  assert.ok(!/sk-|apiKey|secret/i.test(json));

  // 无世界书/无角色返回 []。
  assert.deepEqual(detectGroupCharacters({ persona, worldBooks: [], settings }), []);
  assert.deepEqual(detectGroupCharacters({}), []);
  assert.deepEqual(detectGroupCharacters(null), []);
  assert.deepEqual(
    detectGroupCharacters({ persona, worldBooks: [{ id: 'b', name: '空', entries: [] }], settings }),
    [],
  );
});

test('groupCore: detectGroupCharacters 支持 existing 去重、同名合并与群主同名过滤', () => {
  const book = detectBook();
  const settings = detectSettings();
  const persona = { id: 'persona-gm', name: '星澄学园' };
  const all = detectGroupCharacters({ persona, worldBooks: [book], settings });

  // existing 传成员数组：已存在的不再返回。
  const existingMembers = [{ id: 'gm-1', name: '苏惜妍', aliases: ['苏老师'] }, { id: 'gm-2', name: '林兰馨', aliases: [] }];
  const remaining = detectGroupCharacters({ persona, worldBooks: [book], settings, existing: existingMembers });
  assert.deepEqual(remaining.map((item) => item.name), ['秦书瑶', '秋月爱莉']);

  // existing 传名称数组/群对象也支持。
  assert.deepEqual(
    detectGroupCharacters({ persona, worldBooks: [book], settings, existing: ['秦书瑶'] }).map((item) => item.name),
    ['苏惜妍', '林兰馨', '秋月爱莉'],
  );
  assert.deepEqual(
    detectGroupCharacters({ persona, worldBooks: [book], settings, existing: { members: existingMembers } }).map((item) => item.name),
    ['秦书瑶', '秋月爱莉'],
  );

  // 同名角色跨世界书合并 aliases，appearanceTags 取第一个非空值。
  const duplicateBooks = [
    { id: 'b1', name: '书一', entries: [{ id: 'a', name: 'NPC｜苏惜妍｜核心卡', keywords: ['苏惜妍', '苏老师'], appearanceTags: 'legacy-tags', content: 'A' }] },
    { id: 'b2', name: '书二', entries: [{ id: 'b', name: 'NPC｜苏惜妍｜外观', keywords: ['苏惜妍', '惜妍'], appearanceTags: 'teacher, glasses', content: 'B' }] },
  ];
  const merged = detectGroupCharacters({ persona, worldBooks: duplicateBooks, settings: { userName: '阿振' } });
  assert.equal(merged.length, 1);
  assert.equal(merged[0].name, '苏惜妍');
  assert.deepEqual(merged[0].aliases, ['苏老师', '惜妍']);
  assert.equal(merged[0].appearanceTags, 'legacy-tags');

  // 世界书里与群主同名、带外观的条目也要过滤。
  const withUserEntry = [{
    id: 'b-user', name: '书', entries: [
      { id: 'u', name: '阿振', keywords: ['阿振'], appearanceTags: '1boy, short hair' },
      { id: 's', name: '苏惜妍', keywords: ['苏惜妍'], appearanceTags: '1woman, glasses' },
    ],
  }];
  const filtered = detectGroupCharacters({ persona: null, worldBooks: withUserEntry, settings: { userName: '阿振' } });
  assert.deepEqual(filtered.map((item) => item.name), ['苏惜妍']);
  assert.equal(all.length, 4);
});

test('groupCore: 自动识别成员的 @ 与名单兼容，不把共享角色卡名当成员别名', () => {
  const group = createGroup({
    id: 'g-auto', name: '星澄学园群', personaId: 'persona-gm', settings: { singleRoleCard: true },
    members: [
      {
        id: 'gm-su', name: '苏惜妍', aliases: ['苏老师', '惜妍'], personaId: 'persona-gm', personaName: '星澄学园',
        source: 'worldbook', autoDetected: true,
      },
      {
        id: 'gm-lin', name: '林兰馨', aliases: ['兰馨', '会长'], personaId: 'persona-gm', personaName: '星澄学园',
        source: 'worldbook', autoDetected: true,
      },
    ],
  });
  // 别名可 @ 到本人。
  assert.deepEqual(parseMentions('@苏老师 在吗', group.members).memberIds, ['gm-su']);
  assert.deepEqual(parseMentions('@会长 在吗', group.members).memberIds, ['gm-lin']);
  assert.deepEqual(parseMentions('@苏惜妍 在吗', group.members).memberIds, ['gm-su']);
  // 共享角色卡名（星澄学园）不是任何成员的别名，不误 @ 全员。
  assert.deepEqual(parseMentions('@星澄学园 在吗', group.members).memberIds, []);

  const roster = buildGroupRoster(group);
  assert.match(roster, /苏惜妍/);
  assert.match(roster, /林兰馨/);
  assert.equal(roster.includes('角色卡：星澄学园'), false, '共享卡名不应作为个人角色卡展示');

  // 旧多角色卡成员的“角色卡：X”展示保持兼容。
  const legacy = createGroup({
    id: 'g-old', name: '旧群',
    members: [{ id: 'gm-1', name: '秦书瑶', personaName: '书瑶', personaId: 'p-qin' }],
  });
  assert.match(buildGroupRoster(legacy), /角色卡：书瑶/);
});

// ---------------------------------------------------------------------------
// T38：群聊成员来源（已有角色卡默认 / 世界书可选）与建群默认值
// ---------------------------------------------------------------------------

test('T38: resolvePersonaWorldBooks / resolveDetectionWorldBooks 只扫关联世界书并支持显式扫描全部', () => {
  const book = freeze(detectBook());
  const otherBook = freeze({
    id: 'wb-other', name: '其他世界书', enabled: true,
    entries: [{ id: 'o1', name: 'NPC｜路人甲｜核心卡', keywords: ['路人甲'], appearanceTags: '1boy, cap' }],
  });
  const disabledBook = freeze({
    id: 'wb-off', name: '苏惜妍 · 停用世界书', enabled: false,
    entries: [{ id: 'off1', name: 'NPC｜苏惜妍｜停用', keywords: ['苏惜妍'], appearanceTags: '1woman' }],
  });
  const su = freeze({ id: 'p-su', name: '苏惜妍' });
  const stranger = freeze({ id: 'p-stranger', name: '完全无关角色' });
  const explicit = freeze({ id: 'p-explicit', name: '无关联名', worldBookIds: ['wb-other'] });
  const snapshot = JSON.stringify({ book, otherBook, disabledBook, su, stranger, explicit });

  // 自带/关联：世界书条目里有带外观的同名角色 => 关联所选角色卡。
  assert.deepEqual(resolvePersonaWorldBooks(su, [book, otherBook, disabledBook]).map((item) => item.id), ['wb-xingcheng']);
  assert.deepEqual(resolvePersonaWorldBookIds(su, [book, otherBook, disabledBook]), ['wb-xingcheng']);
  // 无关角色卡不关联任何世界书（不会静默扫描全部）。
  assert.deepEqual(resolvePersonaWorldBooks(stranger, [book, otherBook]), []);
  assert.deepEqual(resolvePersonaWorldBookIds(stranger, [book, otherBook]), []);
  // 角色卡显式 worldBookIds 关联（按 id，即使名字无关）；停用世界书永不返回。
  assert.deepEqual(resolvePersonaWorldBookIds(explicit, [book, otherBook, disabledBook]), ['wb-other']);
  // 世界书名称/描述含角色名也关联。
  const namedBook = { id: 'wb-named', name: '苏惜妍 · 世界书', enabled: true, entries: [] };
  assert.deepEqual(resolvePersonaWorldBookIds(su, [namedBook]), ['wb-named']);
  const describedBook = { id: 'wb-desc', name: '导入卡', description: '导入自角色卡「苏惜妍」的内置世界书', enabled: true, entries: [] };
  assert.deepEqual(resolvePersonaWorldBookIds(su, [describedBook]), ['wb-desc']);
  // 普通世界书（无外观标签）只要条目名/关键词与角色卡同名也视为关联。
  const plainLinked = { id: 'wb-plain-link', name: '校园设定', enabled: true, entries: [{ id: 'pl', name: '苏惜妍', keywords: ['苏惜妍'], content: '普通条目' }] };
  assert.deepEqual(resolvePersonaWorldBookIds(su, [plainLinked]), ['wb-plain-link']);

  // 扫描范围：默认只返回所选角色卡关联的书；scanAll=true 返回全部已启用书。
  const linked = resolveDetectionWorldBooks({ worldBooks: [book, otherBook, disabledBook], personas: [su], scanAll: false });
  assert.equal(linked.scanAll, false);
  assert.equal(linked.totalEnabled, 2);
  assert.deepEqual(linked.books.map((item) => item.id), ['wb-xingcheng']);
  const all = resolveDetectionWorldBooks({ worldBooks: [book, otherBook, disabledBook], personas: [su], scanAll: true });
  assert.equal(all.scanAll, true);
  assert.equal(all.totalEnabled, 2);
  assert.deepEqual(all.books.map((item) => item.id), ['wb-xingcheng', 'wb-other']);
  // 多张角色卡命中的同一世界书去重；没有选中角色卡时返回空数组。
  const sharedBook = {
    id: 'wb-shared', name: '共享舞台', enabled: true,
    entries: [
      { id: 's1', name: '苏惜妍', keywords: ['苏惜妍'], appearanceTags: '1woman' },
      { id: 's2', name: '林兰馨', keywords: ['林兰馨'], appearanceTags: '1girl' },
    ],
  };
  const lin = { id: 'p-lin', name: '林兰馨' };
  const deduped = resolveDetectionWorldBooks({ worldBooks: [sharedBook], personas: [su, lin], scanAll: false });
  assert.deepEqual(deduped.books.map((item) => item.id), ['wb-shared']);
  assert.deepEqual(resolveDetectionWorldBooks({ worldBooks: [book], personas: [], scanAll: false }).books, []);
  assert.equal(JSON.stringify({ book, otherBook, disabledBook, su, stranger, explicit }), snapshot, '不得修改入参');
});

test('T38: detectGroupCharacters 附带来源世界书，并按世界书分组', () => {
  const bookA = freeze({
    id: 'wb-a', name: '世界书 A', enabled: true,
    entries: [
      { id: 'a1', name: 'NPC｜苏惜妍｜核心卡', keywords: ['苏惜妍', '苏老师'], appearanceTags: '1woman, glasses' },
      { id: 'a2', name: 'NPC｜林兰馨｜核心卡', keywords: ['林兰馨', '会长'], appearanceTags: '1girl, ponytail' },
    ],
  });
  const bookB = freeze({
    id: 'wb-b', name: '世界书 B', enabled: true,
    entries: [
      { id: 'b1', name: 'NPC｜林兰馨｜外观', keywords: ['兰馨'], appearanceTags: '1girl, tall' },
      { id: 'b2', name: 'NPC｜秦书瑶｜核心卡', keywords: ['秦书瑶'], appearanceTags: '1girl, cardigan' },
    ],
  });
  const settings = { userName: '阿振' };
  const detected = detectGroupCharacters({ persona: null, worldBooks: [bookA, bookB], settings });
  assert.deepEqual(detected.map((item) => item.name), ['苏惜妍', '林兰馨', '秦书瑶']);
  const linItem = detected.find((item) => item.name === '林兰馨');
  assert.deepEqual(linItem.worldBookIds, ['wb-a', 'wb-b']);
  assert.deepEqual(linItem.sources.map((item) => item.name), ['世界书 A', '世界书 B']);
  assert.deepEqual(linItem.aliases.filter((item) => item === '会长' || item === '兰馨'), ['会长', '兰馨']);
  const suItem = detected.find((item) => item.name === '苏惜妍');
  assert.deepEqual(suItem.worldBookIds, ['wb-a']);
  assert.deepEqual(suItem.sources, [{ id: 'wb-a', name: '世界书 A' }]);

  const grouped = detectGroupCharactersGrouped({ persona: null, worldBooks: [bookA, bookB], settings });
  assert.deepEqual(grouped.groups.map((group) => ({ id: group.id, name: group.name, characters: group.characters })), [
    { id: 'wb-a', name: '世界书 A', characters: ['苏惜妍', '林兰馨'] },
    { id: 'wb-b', name: '世界书 B', characters: ['林兰馨', '秦书瑶'] },
  ]);
  // 旧 detectBook 同样带来源，原有过滤/顺序不变。
  const oldDetected = detectGroupCharacters({ persona: null, worldBooks: [detectBook()], settings: detectSettings() });
  assert.deepEqual(oldDetected.map((item) => item.name), ['苏惜妍', '林兰馨', '秦书瑶', '秋月爱莉', '星澄学园']);
  assert.ok(oldDetected.every((item) => item.sources.length === 1 && item.sources[0].id === 'wb-xingcheng'));
});

test('T38: createPersonaMemberInput 让只有一张普通角色卡也能建群，不要求外观标签/世界书/共享卡', () => {
  const plainPersona = freeze({ id: 'p-plain', name: '小满', description: '普通角色卡', avatar: 'data:image/png;base64,AA==', color: '#337f74' });
  const input = createPersonaMemberInput(plainPersona, {
    providerId: 'prov-a', model: 'm-a', fallbackProviderId: 'prov-b', fallbackModel: 'm-b',
  });
  assert.equal(input.source, 'persona');
  assert.equal(input.autoDetected, false);
  assert.equal(input.personaId, 'p-plain');
  assert.equal(input.personaName, '小满');
  assert.equal(input.name, '小满');
  assert.equal(input.providerId, 'prov-a');
  assert.equal(input.model, 'm-a');
  assert.equal(input.fallbackProviderId, 'prov-b');
  assert.equal(input.fallbackModel, 'm-b');
  assert.deepEqual(input.worldBookIds, []);
  assert.equal(createPersonaMemberInput(null), null);
  assert.equal(createPersonaMemberInput({ name: '无 id' }), null);

  const group = createGroup({
    id: 'g-persona-only', name: '只有小满的群',
    members: [createPersonaMemberInput(plainPersona, { providerId: 'prov-a', model: 'm-a' })],
  });
  assert.equal(group.members.length, 1);
  assert.equal(group.members[0].name, '小满');
  assert.equal(group.members[0].personaId, 'p-plain');
  assert.equal(group.members[0].source, 'persona');
  assert.equal(group.members[0].autoDetected, false);
  assert.equal(group.members[0].providerId, 'prov-a');
  // source=persona 的成员各自独立：不推断成群共享角色卡，默认不是单张共享卡模式。
  assert.equal(group.personaId, '');
  assert.equal(group.settings.singleRoleCard, false);

  // 从已有角色卡多选：各自绑定不同角色卡、可配不同接口/模型。
  const multi = createGroup({
    id: 'g-persona-multi', name: '角色卡群',
    members: [
      createPersonaMemberInput(plainPersona, { providerId: 'prov-a', model: 'm-a' }),
      createPersonaMemberInput({ id: 'p-two', name: '阿青' }, { providerId: 'prov-b', model: 'm-b', worldBookIds: ['wb-1'] }),
    ],
  });
  assert.deepEqual(multi.members.map((member) => member.name), ['小满', '阿青']);
  assert.deepEqual(multi.members.map((member) => member.personaId), ['p-plain', 'p-two']);
  assert.equal(multi.settings.singleRoleCard, false);
  assert.equal(multi.personaId, '');
  assert.deepEqual(multi.members[1].worldBookIds, ['wb-1']);
  // 不修改入参，结果不含密钥。
  assert.ok(!/sk-|apiKey|secret/i.test(JSON.stringify(multi)));
  assert.equal(plainPersona.name, '小满');
});

test('T38: summarizeGroupDraft 生成保存前摘要（成员数 / 每轮最多 AI 发言 / 接口模型）', () => {
  const providers = [
    { id: 'prov-a', name: '接口甲', type: 'chat', model: 'm-a', apiKey: 'sk-secret' },
    { id: 'prov-b', name: '接口乙', type: 'chat', model: 'm-b' },
    { id: 'prov-c', name: '接口丙', type: 'chat', model: 'm-c' },
  ];
  const members = [
    { name: 'A', providerId: 'prov-a', model: 'm-a', selected: true },
    { name: 'B', providerId: 'prov-b', model: '', selected: true },
    { name: 'C', providerId: 'prov-c', model: 'm-c', selected: true, enabled: false },
    { name: 'D', providerId: 'prov-a', model: 'm-a', selected: false },
  ];
  const snapshot = JSON.stringify({ members, providers });
  const summary = summarizeGroupDraft(members, { settings: { maxConsecutiveBotTurns: 4, maxTurnsPerBurst: 6 }, providers, mode: 'create' });
  assert.equal(summary.memberCount, 3);
  assert.equal(summary.maxAiTurns, 4);
  assert.deepEqual(summary.endpoints, ['接口甲 · m-a', '接口乙 · m-b']);
  assert.equal(summary.text, '将创建 3 位成员，每轮最多 4 条 AI 发言，使用 接口甲 · m-a / 接口乙 · m-b');
  // 编辑模式措辞 + 上限取两个字段较小值。
  const edit = summarizeGroupDraft(members.slice(0, 2), { settings: { maxConsecutiveBotTurns: 3, maxTurnsPerBurst: 5 }, providers, mode: 'edit' });
  assert.equal(edit.maxAiTurns, 3);
  assert.equal(edit.text, '保存后保留 2 位成员，每轮最多 3 条 AI 发言，使用 接口甲 · m-a / 接口乙 · m-b');
  // 同接口+模型去重；超过 3 种时提示总数。
  const many = [
    { providerId: 'prov-a', model: 'm-a' },
    { providerId: 'prov-b', model: 'm-b' },
    { providerId: 'prov-c', model: 'm-c' },
    { providerId: 'prov-a', model: 'm-a2' },
  ];
  const manySummary = summarizeGroupDraft(many, { settings: {}, providers });
  assert.deepEqual(manySummary.endpoints, ['接口甲 · m-a', '接口乙 · m-b', '接口丙 · m-c', '接口甲 · m-a2']);
  assert.equal(manySummary.maxAiTurns, 4);
  assert.equal(manySummary.text, '将创建 4 位成员，每轮最多 4 条 AI 发言，使用 接口甲 · m-a / 接口乙 · m-b / 接口丙 · m-c 等 4 种接口模型');
  // 未绑定接口 / 空成员 / 全部停用 / 不修改入参 / 不泄露密钥。
  const unbound = summarizeGroupDraft([{ providerId: '', model: 'custom-m' }], { settings: {}, providers });
  assert.equal(unbound.text, '将创建 1 位成员，每轮最多 4 条 AI 发言，使用 未绑定接口 · custom-m');
  const empty = summarizeGroupDraft([], { settings: {}, providers });
  assert.equal(empty.text, '将创建 0 位成员，每轮最多 4 条 AI 发言，尚未绑定接口模型');
  const disabledOnly = summarizeGroupDraft([{ providerId: 'prov-a', enabled: false }], { settings: {}, providers });
  assert.equal(disabledOnly.text, '将创建 1 位成员，每轮最多 4 条 AI 发言，所有成员均已停用');
  assert.equal(JSON.stringify({ members, providers }), snapshot);
  assert.ok(!/sk-|apiKey|secret/i.test(JSON.stringify([summary, edit, manySummary, unbound, empty, disabledOnly])));
});

test('T41 成员便签：normalizeGroupMemberNotes / updateGroupMemberNote / mergeGroupMemberNotes', () => {
  assert.equal(MAX_MEMBER_NOTE_CHARS, 2000);
  assert.equal(GROUP_LIMITS.memberNoteChars, 2000);
  const raw = {
    ' group-1 ': {
      ' gm-1 ': '  第一行\n第二行  ',
      'gm-2': '   ',
      'gm-3': 123,
      'gm-4': 'x'.repeat(MAX_MEMBER_NOTE_CHARS + 50),
    },
    'group-2': { 'gm-1': '' },
    '__proto__': { polluted: 'x' },
    'constructor': { polluted: 'x' },
  };
  const normalized = normalizeGroupMemberNotes(raw);
  assert.deepEqual(Object.keys(normalized).sort(), ['group-1']);
  assert.deepEqual(Object.keys(normalized['group-1']).sort(), ['gm-1', 'gm-4']);
  assert.equal(normalized['group-1']['gm-1'], '  第一行\n第二行  ');
  assert.equal(normalized['group-1']['gm-4'].length, MAX_MEMBER_NOTE_CHARS);
  assert.equal(Object.prototype.polluted, undefined);
  assert.deepEqual(normalizeGroupMemberNotes(null), {});
  assert.deepEqual(normalizeGroupMemberNotes('bad'), {});

  const base = freeze({ 'group-1': { 'gm-1': '旧备注' } });
  const added = updateGroupMemberNote(base, 'group-1', 'gm-2', '新备注');
  assert.deepEqual(added, { 'group-1': { 'gm-1': '旧备注', 'gm-2': '新备注' } });
  assert.deepEqual(base, { 'group-1': { 'gm-1': '旧备注' } }, '不修改入参');
  assert.deepEqual(updateGroupMemberNote(added, 'group-1', 'gm-2', '新备注'), { 'group-1': { 'gm-1': '旧备注', 'gm-2': '新备注' } });
  const cleared = updateGroupMemberNote(added, 'group-1', 'gm-1', '   ');
  assert.deepEqual(cleared, { 'group-1': { 'gm-2': '新备注' } });
  assert.deepEqual(updateGroupMemberNote(cleared, 'group-1', 'gm-2', ''), {});
  assert.deepEqual(updateGroupMemberNote(added, '', 'gm-2', 'x'), { 'group-1': { 'gm-1': '旧备注', 'gm-2': '新备注' } });

  const merged = mergeGroupMemberNotes(
    { 'group-1': { 'gm-1': 'state 新值' } },
    { 'group-1': { 'gm-1': '旧缓存', 'gm-2': '仅旧缓存' }, 'group-2': { 'gm-9': '旧群便签' } },
  );
  assert.deepEqual(merged, {
    'group-1': { 'gm-1': 'state 新值', 'gm-2': '仅旧缓存' },
    'group-2': { 'gm-9': '旧群便签' },
  });
  assert.deepEqual(mergeGroupMemberNotes(null, null), {});
});

console.log(`\n${passed} group-core tests passed.`);
