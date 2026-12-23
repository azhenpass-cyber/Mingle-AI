import assert from 'node:assert/strict';
import {
  compactRequestSnapshot,
  newSessionId,
  normalizeMessage,
  normalizeSession,
  personaAuthorFields,
  sessionPreviewOf,
  sessionStamp,
  sortSessionsByList,
  stripEmotionTagsForDisplay,
} from '../src/sessionModel.js';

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
const avatarPrefix = 'data:image/png;base64,';

test('sessionModel: stripEmotionTagsForDisplay 移除各类表情标签并保留正文', () => {
  assert.equal(
    stripEmotionTagsForDisplay('你好{{emotion:开心}}[emotion:难过]<emotion>愤怒</emotion>@@emo blush 结束'),
    '你好 结束',
  );
  assert.equal(
    stripEmotionTagsForDisplay('A<EMOTION>joy</EMOTION>B{{emotion::calm}}C[EMOTION: sad]D'),
    'ABCD',
  );
  assert.equal(stripEmotionTagsForDisplay('{{emotion}}尾部'), '尾部');
  assert.equal(stripEmotionTagsForDisplay('{{user}} 和 {{char}} 保持不变'), '{{user}} 和 {{char}} 保持不变');
  assert.equal(stripEmotionTagsForDisplay('普通文本'), '普通文本');
  assert.equal(stripEmotionTagsForDisplay(null), '');
  assert.equal(stripEmotionTagsForDisplay(undefined), '');
  assert.equal(stripEmotionTagsForDisplay(123), '123');
});

test('sessionModel: personaAuthorFields 只把不超过 50000 字符的头像写进消息快照', () => {
  const small = `${avatarPrefix}small`;
  assert.deepEqual(
    personaAuthorFields({ id: 'p1', name: '林夏', avatar: small, color: '#123456' }),
    { personaId: 'p1', personaName: '林夏', personaAvatar: small, personaColor: '#123456' },
  );

  // 阈值边界：dataURL 恰好 50000 字符仍会保留，超过才丢弃。
  const exact = avatarPrefix + 'a'.repeat(50000 - avatarPrefix.length);
  assert.equal(exact.length, 50000);
  assert.equal(personaAuthorFields({ id: 'p2', name: '边界', avatar: exact }).personaAvatar, exact);

  const large = avatarPrefix + 'a'.repeat(50001 - avatarPrefix.length);
  assert.equal(large.length, 50001);
  assert.deepEqual(
    personaAuthorFields({ id: 'p3', name: '大头像', avatar: large }),
    { personaId: 'p3', personaName: '大头像', personaColor: '' },
  );

  // 普通 URL 不受 dataURL 体积限制影响。
  assert.equal(
    personaAuthorFields({ id: 'p4', name: 'URL', avatar: 'https://example.test/a.png' }).personaAvatar,
    'https://example.test/a.png',
  );

  assert.deepEqual(personaAuthorFields(null), { personaId: '', personaName: '', personaColor: '' });
  assert.deepEqual(personaAuthorFields({}), { personaId: '', personaName: '', personaColor: '' });
  assert.deepEqual(
    personaAuthorFields({ id: 'p5', avatar: 123 }),
    { personaId: 'p5', personaName: '', personaColor: '' },
  );
});

test('sessionModel: compactRequestSnapshot 截断超长字段并保留请求快照白名单', () => {
  assert.equal(compactRequestSnapshot(null), null);
  assert.equal(compactRequestSnapshot(undefined), null);

  const longWorldInfo = 'w'.repeat(12005);
  const longMemories = 'm'.repeat(4005);
  const longMemory = 'l'.repeat(4005);
  const longPluginText = 'q'.repeat(4005);
  const longMessage = 'a'.repeat(12005);
  const preview = {
    providerId: 'pv',
    worldInfo: longWorldInfo,
    memories: longMemories,
    longMemory,
    pluginPreparedText: longPluginText,
    extra: 'kept',
    messages: [
      { role: 'assistant', content: longMessage, images: ['ignored'] },
      { content: 'hi' },
      { role: '', content: 123 },
    ],
  };

  const snapshot = compactRequestSnapshot(preview);
  assert.equal(snapshot.persisted, true);
  assert.match(snapshot.note, /精简请求快照/);
  assert.equal(snapshot.providerId, 'pv');
  assert.equal(snapshot.extra, 'kept');
  assert.equal(snapshot.worldInfo, `${'w'.repeat(12000)}\n…（已截断，原文共 12005 字）`);
  assert.equal(snapshot.memories, `${'m'.repeat(4000)}\n…（已截断，原文共 4005 字）`);
  assert.equal(snapshot.longMemory, `${'l'.repeat(4000)}\n…（已截断，原文共 4005 字）`);
  assert.equal(snapshot.pluginPreparedText, `${'q'.repeat(4000)}\n…（已截断，原文共 4005 字）`);
  assert.deepEqual(snapshot.messages, [
    { role: 'assistant', content: `${'a'.repeat(12000)}\n…（已截断，原文共 12005 字）` },
    { role: 'user', content: 'hi' },
    { role: 'user', content: '123' },
  ]);

  // 入参不被修改；缺少 messages 时回退为空数组。
  assert.equal(preview.worldInfo, longWorldInfo);
  assert.deepEqual(compactRequestSnapshot({}).messages, []);
  assert.equal(compactRequestSnapshot({}).worldInfo, '');
});

test('sessionModel: normalizeMessage 默认值、角色回退与旧数据迁移', () => {
  const empty = normalizeMessage(null);
  assert.equal(typeof empty.id, 'string');
  assert.ok(empty.id.length > 0);
  assert.equal(empty.role, 'assistant');
  assert.equal(empty.content, '');
  assert.match(empty.createdAt, ISO_RE);
  assert.deepEqual(empty.versions, [{ content: '', createdAt: empty.createdAt, model: '' }]);
  assert.equal(empty.versionIndex, 0);
  assert.equal('streaming' in empty, false);

  const raw = {
    id: 'keep',
    role: 'system',
    content: 42,
    createdAt: '2020-01-01T00:00:00.000Z',
    streaming: true,
    personaAvatar: avatarPrefix + 'a'.repeat(50001 - avatarPrefix.length),
    custom: 'x',
  };
  const msg = normalizeMessage(raw);
  assert.equal(msg.id, 'keep');
  assert.equal(msg.role, 'assistant');
  assert.equal(msg.content, '');
  assert.equal(msg.createdAt, '2020-01-01T00:00:00.000Z');
  assert.equal('streaming' in msg, false);
  assert.equal('personaAvatar' in msg, false);
  assert.equal(msg.custom, 'x');
  assert.deepEqual(msg.versions, [{ content: '', createdAt: '2020-01-01T00:00:00.000Z', model: '' }]);

  const error = normalizeMessage({ role: 'error', content: '429 限流' });
  assert.equal(error.role, 'error');
  assert.equal(error.content, '429 限流');
  assert.equal('versions' in error, false);

  const user = normalizeMessage({ role: 'user', content: '  保留空白  ' });
  assert.equal(user.role, 'user');
  assert.equal(user.content, '  保留空白  ');
  assert.equal('versions' in user, false);

  const smallAvatar = normalizeMessage({ role: 'user', content: 'x', personaAvatar: `${avatarPrefix}small` });
  assert.equal(smallAvatar.personaAvatar, `${avatarPrefix}small`);
});

test('sessionModel: normalizeMessage 归一化版本列表、截断索引与附件', () => {
  const raw = {
    role: 'assistant',
    content: '顶层内容会被选中版本覆盖',
    createdAt: '2020-01-01T00:00:00.000Z',
    versions: [
      '第一版',
      {
        content: '第二版',
        createdAt: '2020-01-02T00:00:00.000Z',
        model: 'm1',
        reasoning: '第二版思考',
        requestSnapshot: { messages: [] },
        images: [{ id: 'img1', url: 'u1' }, { url: 'no-id' }, null, { id: '' }],
        extra: 'drop',
      },
      { content: 42 },
    ],
    versionIndex: '2',
  };
  const message = normalizeMessage(raw);
  assert.equal(message.versionIndex, 2);
  assert.equal(message.content, '42');
  assert.equal(message.reasoning, '');
  assert.deepEqual(message.versions, [
    { content: '第一版', createdAt: '2020-01-01T00:00:00.000Z', model: '' },
    {
      content: '第二版',
      createdAt: '2020-01-02T00:00:00.000Z',
      model: 'm1',
      reasoning: '第二版思考',
      requestSnapshot: { messages: [] },
      images: [{ id: 'img1', url: 'u1' }],
    },
    { content: '42', createdAt: '2020-01-01T00:00:00.000Z', model: '' },
  ]);
  assert.equal(raw.content, '顶层内容会被选中版本覆盖');
  assert.equal(raw.versions[0], '第一版');

  const low = normalizeMessage({ role: 'assistant', content: 'x', versions: ['a', 'b'], versionIndex: -5 });
  assert.equal(low.versionIndex, 0);
  assert.equal(low.content, 'a');

  const high = normalizeMessage({ role: 'assistant', content: 'x', versions: ['a', 'b'], versionIndex: 99 });
  assert.equal(high.versionIndex, 1);
  assert.equal(high.content, 'b');

  const bad = normalizeMessage({ role: 'assistant', content: 'x', versions: ['a'], versionIndex: 'abc' });
  assert.equal(bad.versionIndex, 0);
  assert.equal(bad.content, 'a');

  // 空版本数组等同于没有版本：助手消息会生成一条当前内容版本。
  const noVersions = normalizeMessage({ role: 'assistant', content: 'hello', versions: [] });
  assert.equal(noVersions.versionIndex, 0);
  assert.deepEqual(noVersions.versions, [
    { content: 'hello', createdAt: noVersions.createdAt, model: '' },
  ]);

  // 字符串版本会继承消息级 reasoning。
  const withReasoning = normalizeMessage({
    role: 'assistant', content: 'x', reasoning: '顶层思考', versions: ['旧版本'],
  });
  assert.equal(withReasoning.content, '旧版本');
  assert.equal(withReasoning.reasoning, '顶层思考');
  assert.equal(withReasoning.versions[0].reasoning, '顶层思考');
});

test('sessionModel: normalizeSession 默认结构、字段归一化与消息过滤', () => {
  const empty = normalizeSession(null);
  assert.equal(typeof empty.id, 'string');
  assert.ok(empty.id.length > 0);
  assert.equal(empty.title, '新对话');
  assert.equal(empty.personaId, '');
  assert.equal(empty.providerId, '');
  assert.equal(empty.model, '');
  assert.equal(empty.presetId, '');
  assert.equal(empty.temperature, null);
  assert.equal(empty.maxTokens, null);
  assert.equal(empty.pinned, false);
  assert.equal(empty.favorite, false);
  assert.equal(empty.folder, '');
  assert.deepEqual(empty.tags, []);
  assert.deepEqual(empty.memory, {
    summary: '', summarizedUntilId: '', summarizedAt: '', enabled: true, facts: [],
  });
  assert.deepEqual(empty.messages, []);
  assert.equal(empty.background, null);
  assert.match(empty.createdAt, ISO_RE);
  assert.match(empty.updatedAt, ISO_RE);
  assert.equal(Object.keys(empty).length, 17);

  const full = normalizeSession({
    id: 's1',
    title: '标题',
    personaId: 'p1',
    providerId: 'pv',
    model: 'm',
    presetId: 'pr',
    temperature: 0.7,
    maxTokens: 0,
    pinned: 'yes',
    favorite: 1,
    folder: ' f ',
    tags: ['a', '', 'b', 5],
    memory: {
      summary: '摘要', summarizedUntilId: 'm2', summarizedAt: '2020-01-01T00:00:00.000Z', enabled: false,
    },
    messages: [
      { id: 'u1', role: 'user', content: '你好' },
      null,
      'bad',
      { id: 'a1', role: 'assistant', content: '回复' },
    ],
    background: { kind: 'image' },
    createdAt: '2020-01-01T00:00:00.000Z',
    updatedAt: '2020-01-02T00:00:00.000Z',
    extra: 'drop',
  });
  assert.equal(full.id, 's1');
  assert.equal(full.title, '标题');
  assert.equal(full.temperature, 0.7);
  assert.equal(full.maxTokens, 0);
  assert.equal(full.pinned, true);
  assert.equal(full.favorite, true);
  assert.equal(full.folder, ' f ');
  assert.deepEqual(full.tags, ['a', 'b', '5']);
  assert.deepEqual(full.memory, {
    summary: '摘要',
    summarizedUntilId: 'm2',
    summarizedAt: '2020-01-01T00:00:00.000Z',
    enabled: false,
    facts: [],
  });
  assert.equal(full.messages.length, 2);
  assert.deepEqual(full.messages.map((message) => [message.id, message.role]), [['u1', 'user'], ['a1', 'assistant']]);
  assert.equal(full.messages[0].content, '你好');
  assert.deepEqual(full.messages[1].versions, [
    { content: '回复', createdAt: full.messages[1].createdAt, model: '' },
  ]);
  assert.deepEqual(full.background, { kind: 'image' });
  assert.equal(full.createdAt, '2020-01-01T00:00:00.000Z');
  assert.equal(full.updatedAt, '2020-01-02T00:00:00.000Z');
  assert.equal('extra' in full, false);

  // 非数字参数回退 null；memory.enabled 只有显式 false 才关闭。
  const coerced = normalizeSession({
    temperature: '0.7', maxTokens: '10', memory: {}, tags: 'not-array',
  });
  assert.equal(coerced.temperature, null);
  assert.equal(coerced.maxTokens, null);
  assert.equal(coerced.memory.enabled, true);
  assert.deepEqual(coerced.tags, []);
  assert.equal(normalizeSession({ memory: { enabled: 0 } }).memory.enabled, false);
});

test('sessionModel: sortSessionsByList 置顶优先、更新时间倒序、稳定且不修改入参', () => {
  const list = [
    { id: 'a', pinned: false, updatedAt: '2026-01-02T00:00:00.000Z' },
    { id: 'b', pinned: true, updatedAt: '2025-01-01T00:00:00.000Z' },
    { id: 'c', pinned: false, updatedAt: '2026-03-01T00:00:00.000Z' },
    { id: 'd', pinned: true, updatedAt: '2025-06-01T00:00:00.000Z' },
    { id: 'e', pinned: false, updatedAt: '2026-01-02T00:00:00.000Z' },
    { id: 'f', pinned: false },
  ];
  const snapshot = list.map((item) => item.id);
  const sorted = sortSessionsByList(list);
  assert.deepEqual(sorted.map((item) => item.id), ['d', 'b', 'c', 'a', 'e', 'f']);
  assert.deepEqual(list.map((item) => item.id), snapshot);
  assert.notEqual(sorted, list);
  // 相同 updatedAt 保持原相对顺序。
  assert.deepEqual(
    sortSessionsByList([
      { id: 'x', updatedAt: '2026-01-01T00:00:00.000Z' },
      { id: 'y', updatedAt: '2026-01-01T00:00:00.000Z' },
    ]).map((item) => item.id),
    ['x', 'y'],
  );
  // pinned 按真值处理。
  assert.deepEqual(
    sortSessionsByList([{ id: 'p' }, { id: 'q', pinned: 'yes' }]).map((item) => item.id),
    ['q', 'p'],
  );
});

test('sessionModel: sessionPreviewOf 预览、隐藏过滤与搜索命中上下文', () => {
  const fallback = { hit: false, text: '开始一段新对话' };
  assert.deepEqual(sessionPreviewOf(null), fallback);
  assert.deepEqual(sessionPreviewOf({}), fallback);
  assert.deepEqual(sessionPreviewOf({ messages: [] }), fallback);
  assert.deepEqual(
    sessionPreviewOf({ messages: [{ role: 'user', content: '  hi   there \n' }] }),
    { hit: false, text: 'hi there' },
  );

  const hiddenLast = {
    messages: [
      { role: 'user', content: '第一行\n第二行' },
      { role: 'assistant', content: '隐藏内容', hidden: true },
    ],
  };
  assert.deepEqual(sessionPreviewOf(hiddenLast), { hit: false, text: '第一行 第二行' });
  assert.deepEqual(
    sessionPreviewOf({ messages: [{ content: '全隐藏', hidden: true }] }),
    fallback,
  );

  const content = `${'a'.repeat(30)}Target${'b'.repeat(70)}`;
  const hit = sessionPreviewOf({ messages: [{ content }] }, ' target ');
  assert.equal(hit.hit, true);
  assert.equal(hit.before, `…${'a'.repeat(20)}`);
  assert.equal(hit.match, 'Target');
  assert.equal(hit.after, `${'b'.repeat(60)}…`);

  const startHit = sessionPreviewOf(
    { messages: [{ content: `TARGET ${'c'.repeat(100)}` }] },
    'target',
  );
  assert.equal(startHit.hit, true);
  assert.equal(startHit.before, '');
  assert.equal(startHit.match, 'TARGET');
  assert.equal(startHit.after, ` ${'c'.repeat(59)}…`);

  // 命中前空白折叠，命中文本保留原始大小写；error 消息也参与搜索。
  const mixed = sessionPreviewOf(
    { messages: [{ role: 'error', content: 'abc\n\ndef TARGET xyz' }] },
    'target',
  );
  assert.deepEqual(mixed, { hit: true, before: 'abc def ', match: 'TARGET', after: ' xyz' });

  // 跳过 hidden 消息，继续在后面的可见消息里查找。
  const skipped = sessionPreviewOf({
    messages: [
      { content: 'hidden target', hidden: true },
      { content: 'visible target text' },
    ],
  }, 'target');
  assert.equal(skipped.hit, true);
  assert.equal(skipped.match, 'target');

  // 纯空白查询等价于没有查询；查不到时回退到最后一条可见消息。
  assert.deepEqual(
    sessionPreviewOf({ messages: [{ content: 'abc' }, { content: 'last' }] }, '   '),
    { hit: false, text: 'last' },
  );
  assert.deepEqual(
    sessionPreviewOf({ messages: [{ content: 'abc' }, { content: 'last' }] }, '找不到'),
    { hit: false, text: 'last' },
  );
});

test('sessionModel: newSessionId / sessionStamp 生成可用标识与 ISO 时间', () => {
  const ids = new Set(Array.from({ length: 20 }, () => newSessionId()));
  assert.equal(ids.size, 20);
  for (const id of ids) {
    assert.equal(typeof id, 'string');
    assert.ok(id.length > 0);
  }
  const stamp = sessionStamp();
  assert.match(stamp, ISO_RE);
  assert.equal(new Date(stamp).toISOString(), stamp);
});

console.log(`\n${passed} session-model tests passed.`);
