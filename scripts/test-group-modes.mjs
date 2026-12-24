/**
 * G06 回复模式与 AI 互聊控制测试。
 * 纯逻辑 + 少量源码静态检查；不启动 Electron、不调用真实 API、不写用户数据。
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BURST_END_REASONS,
  DEFAULT_MODE_SETTINGS,
  MODE_LIMITS,
  MODE_SETTING_KEYS,
  REPLY_MODE_DESCRIPTIONS,
  REPLY_MODE_LABELS,
  REPLY_MODE_OPTIONS,
  REPLY_MODES,
  canBotContinue,
  canMemberSpeak,
  createBurstTracker,
  describeBurstEnd,
  effectiveBotTurnLimit,
  evaluateBotReply,
  findDuplicateMessage,
  getBurstEndMessage,
  getBurstStatusText,
  getModeSummaryText,
  getRemainingBotTurns,
  getReplyModeDescription,
  getReplyModeLabel,
  isDefaultModeSettings,
  isDuplicateContent,
  isPassText as modesIsPassText,
  normalizeBotToBot,
  normalizeComparableContent,
  normalizeCooldownMs,
  normalizeMaxConsecutiveBotTurns,
  normalizeMaxTurnsPerBurst,
  normalizeModeSettings,
  normalizeReplyMode,
  recordBotTurn,
  updateModeSettings,
} from '../src/groupModes.js';
import {
  isPassText as coreIsPassText,
  nextTurnBudget as coreNextTurnBudget,
} from '../src/groupChatCore.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readProjectFile = (relativePath) => readFileSync(resolve(ROOT, relativePath), 'utf8');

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

/** 冻结入参：严格模式下任何写入都会抛错，用来验证纯函数不修改入参。 */
function deepFreeze(value, seen = new WeakSet()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return value;
  seen.add(value);
  for (const key of Object.keys(value)) deepFreeze(value[key], seen);
  return Object.freeze(value);
}

const DEFAULT_SETTINGS = {
  replyMode: 'smart',
  allowBotToBot: true,
  maxConsecutiveBotTurns: 4,
  maxTurnsPerBurst: 6,
  contextMessages: 30,
  maxMessageChars: 1200,
};

// ---------------------------------------------------------------------------
// 回复模式归一与显示
// ---------------------------------------------------------------------------

test('模式归一：四种合法 id 原样返回', () => {
  for (const mode of ['mention', 'smart', 'all', 'free']) {
    assert.equal(normalizeReplyMode(mode), mode);
    assert.ok(REPLY_MODES.includes(mode));
  }
});

test('模式归一：中文文案、别名、大小写和空白都能识别', () => {
  assert.equal(normalizeReplyMode('仅 @ 回复'), 'mention');
  assert.equal(normalizeReplyMode('仅@回复'), 'mention');
  assert.equal(normalizeReplyMode('智能讨论'), 'smart');
  assert.equal(normalizeReplyMode('智能回复'), 'smart');
  assert.equal(normalizeReplyMode('全员回复'), 'all');
  assert.equal(normalizeReplyMode('自由讨论'), 'free');
  assert.equal(normalizeReplyMode(' FREE-discussion '), 'free');
  assert.equal(normalizeReplyMode('  Mention  '), 'mention');
});

test('模式归一：非法值回退，支持自定义 fallback', () => {
  assert.equal(normalizeReplyMode(undefined), 'smart');
  assert.equal(normalizeReplyMode(null), 'smart');
  assert.equal(normalizeReplyMode(''), 'smart');
  assert.equal(normalizeReplyMode(123), 'smart');
  assert.equal(normalizeReplyMode('随便聊聊'), 'smart');
  assert.equal(normalizeReplyMode('随便聊聊', 'free'), 'free');
  assert.equal(normalizeReplyMode('随便聊聊', '不存在'), 'smart');
  assert.equal(normalizeReplyMode('', '全员回复'), 'all');
});

test('模式显示文案与选项：四种模式齐全、中文正确、非法回退 smart', () => {
  assert.equal(getReplyModeLabel('mention'), '仅 @ 回复');
  assert.equal(getReplyModeLabel('smart'), '智能讨论');
  assert.equal(getReplyModeLabel('all'), '全员回复');
  assert.equal(getReplyModeLabel('free'), '自由讨论');
  assert.equal(getReplyModeLabel('bad'), '智能讨论');
  assert.equal(getReplyModeDescription('free'), REPLY_MODE_DESCRIPTIONS.free);
  assert.equal(getReplyModeDescription('bad'), REPLY_MODE_DESCRIPTIONS.smart);
  // T42：全员回复文案解释两个上限取较小值，不再承诺所有成员都一定发言。
  assert.match(REPLY_MODE_DESCRIPTIONS.all, /较小值/);
  assert.match(REPLY_MODE_DESCRIPTIONS.all, /上限/);

  assert.deepEqual(
    REPLY_MODE_OPTIONS.map((option) => option.id),
    ['mention', 'smart', 'all', 'free'],
  );
  assert.deepEqual(
    REPLY_MODE_OPTIONS.map((option) => option.label),
    REPLY_MODES.map((mode) => REPLY_MODE_LABELS[mode]),
  );
  assert.ok(REPLY_MODE_OPTIONS.every((option) => option.description === REPLY_MODE_DESCRIPTIONS[option.id]));
  assert.ok(Object.isFrozen(REPLY_MODE_OPTIONS));
  assert.ok(REPLY_MODE_OPTIONS.every((option) => Object.isFrozen(option)));
  assert.ok(REPLY_MODES.every((mode) => REPLY_MODE_LABELS[mode] && REPLY_MODE_DESCRIPTIONS[mode]));
});

// ---------------------------------------------------------------------------
// 开关 / 上限 / 设置合并
// ---------------------------------------------------------------------------

test('互聊开关归一：布尔、数字、字符串与非法回退', () => {
  assert.equal(normalizeBotToBot(true), true);
  assert.equal(normalizeBotToBot(false), false);
  assert.equal(normalizeBotToBot('true'), true);
  assert.equal(normalizeBotToBot('false'), false);
  assert.equal(normalizeBotToBot(1), true);
  assert.equal(normalizeBotToBot(0), false);
  assert.equal(normalizeBotToBot('1'), true);
  assert.equal(normalizeBotToBot('0'), false);
  assert.equal(normalizeBotToBot('yes'), true);
  assert.equal(normalizeBotToBot(undefined), true);
  assert.equal(normalizeBotToBot('yes', false), false);
  assert.equal(normalizeBotToBot(null, false), false);
});

test('上限归一：用 1~10 / 1~20 夹紧，支持字符串和小数取整', () => {
  assert.equal(normalizeMaxConsecutiveBotTurns(0), 1);
  assert.equal(normalizeMaxConsecutiveBotTurns(-3), 1);
  assert.equal(normalizeMaxConsecutiveBotTurns(99), 10);
  assert.equal(normalizeMaxConsecutiveBotTurns('3.6'), 4);
  assert.equal(normalizeMaxConsecutiveBotTurns('abc'), 4);
  assert.equal(normalizeMaxConsecutiveBotTurns(undefined), 4);
  assert.equal(normalizeMaxConsecutiveBotTurns(7), 7);

  assert.equal(normalizeMaxTurnsPerBurst(0), 1);
  assert.equal(normalizeMaxTurnsPerBurst(99), 20);
  assert.equal(normalizeMaxTurnsPerBurst('7.4'), 7);
  assert.equal(normalizeMaxTurnsPerBurst(undefined), 6);
});

test('normalizeModeSettings：六项默认值、范围与取整', () => {
  assert.deepEqual(normalizeModeSettings(), DEFAULT_SETTINGS);
  assert.deepEqual(normalizeModeSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(normalizeModeSettings('不是对象'), DEFAULT_SETTINGS);

  const normalized = normalizeModeSettings({
    replyMode: '自由讨论',
    allowBotToBot: '0',
    maxConsecutiveBotTurns: '12',
    maxTurnsPerBurst: 0,
    contextMessages: '999',
    maxMessageChars: 99,
  });
  assert.deepEqual(normalized, {
    replyMode: 'free',
    allowBotToBot: false,
    maxConsecutiveBotTurns: 10,
    maxTurnsPerBurst: 1,
    contextMessages: 200,
    maxMessageChars: 100,
  });

  const fallback = normalizeModeSettings({
    replyMode: '乱写',
    allowBotToBot: '乱写',
    maxConsecutiveBotTurns: '乱写',
    maxTurnsPerBurst: null,
    contextMessages: null,
    maxMessageChars: '乱写',
  });
  assert.deepEqual(fallback, DEFAULT_SETTINGS);
  assert.equal(MODE_LIMITS.maxConsecutiveBotTurns.max, 10);
  assert.equal(MODE_LIMITS.maxTurnsPerBurst.max, 20);
  assert.equal(MODE_LIMITS.contextMessages.max, 200);
  assert.equal(MODE_LIMITS.maxMessageChars.max, 10000);
});

test('normalizeModeSettings 只返回六项并丢弃 apiKey 等未知字段', () => {
  const input = deepFreeze({
    replyMode: 'all',
    allowBotToBot: false,
    maxConsecutiveBotTurns: 5,
    maxTurnsPerBurst: 8,
    contextMessages: 40,
    maxMessageChars: 900,
    apiKey: 'should-not-leak',
    api_key: 'should-not-leak',
    unknownField: { nested: true },
  });
  const normalized = normalizeModeSettings(input);
  assert.deepEqual(Object.keys(normalized).sort(), [...MODE_SETTING_KEYS].sort());
  assert.equal('apiKey' in normalized, false);
  assert.equal('api_key' in normalized, false);
  assert.equal('unknownField' in normalized, false);
  assert.equal(normalized.replyMode, 'all');
  assert.equal(input.replyMode, 'all');
  assert.equal(input.apiKey, 'should-not-leak');
});

test('updateModeSettings：合并模式补丁、保留其他设置、丢弃密钥且不改入参', () => {
  const current = deepFreeze({
    ...DEFAULT_SETTINGS,
    directorMode: 'llm',
    directorProviderId: 'provider-1',
    directorModel: 'model-1',
    autoSummary: true,
    summaryEvery: 10,
    eventCardsEnabled: true,
    privateChatEnabled: true,
    costTracking: false,
    apiKey: 'secret',
  });
  const patch = deepFreeze({
    replyMode: '自由讨论',
    allowBotToBot: 'false',
    maxConsecutiveBotTurns: 99,
    unknownField: 'ignored',
  });
  const next = updateModeSettings(current, patch);

  assert.equal(next.replyMode, 'free');
  assert.equal(next.allowBotToBot, false);
  assert.equal(next.maxConsecutiveBotTurns, 10);
  assert.equal(next.maxTurnsPerBurst, 6);
  assert.equal(next.contextMessages, 30);
  assert.equal(next.maxMessageChars, 1200);
  assert.equal(next.directorMode, 'llm');
  assert.equal(next.directorProviderId, 'provider-1');
  assert.equal(next.directorModel, 'model-1');
  assert.equal(next.autoSummary, true);
  assert.equal(next.summaryEvery, 10);
  assert.equal(next.eventCardsEnabled, true);
  assert.equal(next.privateChatEnabled, true);
  assert.equal(next.costTracking, false);
  assert.equal('apiKey' in next, false);
  assert.equal('unknownField' in next, false);

  assert.equal(current.replyMode, 'smart');
  assert.equal(current.allowBotToBot, true);
  assert.equal(current.apiKey, 'secret');

  const untouched = updateModeSettings(current, {});
  assert.equal(untouched.replyMode, 'smart');
  assert.equal(untouched.maxConsecutiveBotTurns, 4);
  assert.equal(untouched.directorMode, 'llm');
});

test('恢复默认：isDefaultModeSettings 判断六项默认值', () => {
  assert.equal(isDefaultModeSettings(), true);
  assert.equal(isDefaultModeSettings({}), true);
  assert.equal(isDefaultModeSettings(null), true);
  assert.equal(isDefaultModeSettings({ ...DEFAULT_SETTINGS }), true);
  assert.equal(isDefaultModeSettings({ ...DEFAULT_SETTINGS, allowBotToBot: false }), false);
  assert.equal(isDefaultModeSettings({ ...DEFAULT_SETTINGS, replyMode: 'free' }), false);
});

// ---------------------------------------------------------------------------
// 预算摘要 / 与 G01 复用
// ---------------------------------------------------------------------------

test('有效上限与状态摘要：取两个上限较小值', () => {
  assert.equal(effectiveBotTurnLimit({}), 4);
  assert.equal(effectiveBotTurnLimit({ maxConsecutiveBotTurns: 3, maxTurnsPerBurst: 5 }), 3);
  assert.equal(effectiveBotTurnLimit({ maxConsecutiveBotTurns: 5, maxTurnsPerBurst: 2 }), 2);

  assert.equal(getModeSummaryText({}), '智能讨论 · AI 互聊开 · 每轮最多 4 条');
  assert.equal(
    getModeSummaryText({
      replyMode: 'mention',
      allowBotToBot: false,
      maxConsecutiveBotTurns: 5,
      maxTurnsPerBurst: 3,
    }),
    '仅 @ 回复 · AI 互聊关 · 每轮最多 3 条',
  );
});

test('getRemainingBotTurns 复用 G01 nextTurnBudget', () => {
  const group = deepFreeze({
    settings: { maxConsecutiveBotTurns: 3, maxTurnsPerBurst: 6 },
    messages: [
      { senderType: 'user', content: '开始' },
      { senderType: 'bot', content: '第一条' },
      { senderType: 'bot', content: '第二条' },
    ],
  });
  assert.equal(getRemainingBotTurns(group), 1);
  assert.equal(getRemainingBotTurns(group), coreNextTurnBudget(group));
  assert.equal(getRemainingBotTurns(group, 'user'), 3);
  assert.equal(getRemainingBotTurns(group, { senderType: 'user' }), 3);
  assert.equal(getRemainingBotTurns(group, { usedTurns: 2 }), 1);
  assert.equal(getRemainingBotTurns(group, { usedTurns: 99 }), 0);
  assert.equal(getRemainingBotTurns(null), 0);
});

// ---------------------------------------------------------------------------
// PASS / 空回复 / 重复内容
// ---------------------------------------------------------------------------

test('PASS 判定直接复用 G01：大写、括号与“不发言”都识别', () => {
  assert.equal(modesIsPassText, coreIsPassText);
  assert.equal(modesIsPassText('PASS'), true);
  assert.equal(modesIsPassText('pass'), true);
  assert.equal(modesIsPassText('[pass]'), true);
  assert.equal(modesIsPassText('（不发言）'), true);
  assert.equal(modesIsPassText('PASS（不发言）'), true);
  assert.equal(modesIsPassText('跳过'), true);
  assert.equal(modesIsPassText('沉默'), true);

  const result = evaluateBotReply('PASS（不发言）', { previous: 'PASS（不发言）' });
  assert.equal(result.action, 'pass');
  assert.equal(result.reason, 'pass');
  assert.equal(result.skip, true);
  assert.equal(result.pass, true);
  assert.equal(result.duplicate, false);
  assert.equal(result.text, 'PASS（不发言）');
});

test('PASS 不误伤普通句子里的“跳过/沉默”', () => {
  assert.equal(modesIsPassText('我不想跳过这个话题'), false);
  const result = evaluateBotReply('我不想跳过这个话题');
  assert.equal(result.action, 'speak');
  assert.equal(result.skip, false);
  assert.equal(result.reason, 'ok');
});

test('空回复（含只有空白/零宽字符）标记为 skip', () => {
  for (const text of ['', '   ', '\n\t ', '\u200B\u200B', '\uFEFF']) {
    const result = evaluateBotReply(text);
    assert.equal(result.action, 'empty');
    assert.equal(result.reason, 'empty');
    assert.equal(result.skip, true);
    assert.equal(result.pass, false);
    assert.equal(result.duplicate, false);
  }
});

test('normalizeComparableContent：统一换行、压缩空白、去零宽、默认忽略大小写', () => {
  assert.equal(normalizeComparableContent('  Hello\r\nWorld  '), 'hello\nworld');
  assert.equal(normalizeComparableContent('A\u200B B\uFEFF'), 'a b');
  assert.equal(normalizeComparableContent('甲\t乙　丙'), '甲 乙 丙');
  assert.equal(normalizeComparableContent('Hello', { caseSensitive: true }), 'Hello');
  assert.equal(normalizeComparableContent(null), '');
  assert.equal(normalizeComparableContent(123), '');
});

test('isDuplicateContent：相等/不等、空白大小写、空文本、消息对象', () => {
  assert.equal(isDuplicateContent(' 你好 ', '你好'), true);
  assert.equal(isDuplicateContent('Hello', 'hello'), true);
  assert.equal(isDuplicateContent('Hello', 'hello', { caseSensitive: true }), false);
  assert.equal(isDuplicateContent('你好', '你好呀'), false);
  assert.equal(isDuplicateContent('', ''), false);
  assert.equal(isDuplicateContent('   ', '   '), false);
  assert.equal(isDuplicateContent('你好', ''), false);
  assert.equal(isDuplicateContent('你好', { id: 'm1', content: ' 你好 ', senderType: 'bot' }), true);
  assert.equal(isDuplicateContent('你好', { id: 'm1', content: '再见' }), false);
});

test('findDuplicateMessage：只和上一条有效消息比较，跳过系统/PASS/skipped/空内容', () => {
  const messages = deepFreeze([
    { id: 'old', senderType: 'bot', content: '旧消息', status: 'done' },
    { id: 'sys', senderType: 'system', content: '系统消息', status: 'done' },
    { id: 'skipped', senderType: 'bot', content: '上一条有效', status: 'skipped' },
    { id: 'pass', senderType: 'bot', content: 'PASS', status: 'done' },
    { id: 'empty', senderType: 'bot', content: '   ', status: 'done' },
    { id: 'last', senderType: 'bot', content: '上一条有效', status: 'done' },
  ]);
  assert.equal(findDuplicateMessage('上一条有效', messages)?.id, 'last');
  // 最后一条有效消息是“上一条有效”，不是“旧消息”；不应向更早回溯。
  assert.equal(findDuplicateMessage('旧消息', messages), null);
  assert.equal(findDuplicateMessage('', messages), null);
  assert.equal(findDuplicateMessage('上一条有效', null), null);

  const withoutLast = messages.filter((message) => message.id !== 'last');
  assert.equal(findDuplicateMessage('旧消息', withoutLast)?.id, 'old');
});

test('findDuplicateMessage：senderTypes 过滤、ignoreMessageId 与不同内容返回 null', () => {
  const messages = deepFreeze([
    { id: 'u1', senderType: 'user', content: '你好', status: 'done' },
    { id: 'b1', senderType: 'bot', content: '你好呀', status: 'done' },
  ]);
  assert.equal(findDuplicateMessage('你好', messages), null);
  assert.equal(findDuplicateMessage('你好呀', messages)?.id, 'b1');
  assert.equal(findDuplicateMessage('你好', messages, { senderTypes: ['user'] })?.id, 'u1');

  const same = deepFreeze([
    { id: 'd1', senderType: 'bot', content: '重复内容', status: 'done' },
    { id: 'd2', senderType: 'bot', content: '重复内容', status: 'done' },
  ]);
  assert.equal(findDuplicateMessage('重复内容', same, { ignoreMessageId: 'd2' })?.id, 'd1');
  assert.equal(findDuplicateMessage('重复内容', same, { ignoreMessageId: 'd2', senderTypes: ['user'] }), null);
  assert.equal(findDuplicateMessage('重复内容', same, { ignorePass: false })?.id, 'd2');
});

test('evaluateBotReply：重复检测支持 previous 字符串/消息对象并给出 duplicateOf', () => {
  const fromString = evaluateBotReply('  你好  ', { previous: '你好' });
  assert.equal(fromString.action, 'duplicate');
  assert.equal(fromString.reason, 'duplicate');
  assert.equal(fromString.skip, true);
  assert.equal(fromString.duplicate, true);
  assert.equal(fromString.text, '你好');
  assert.equal(fromString.duplicateOf, '');

  const fromMessage = evaluateBotReply('你好', {
    previous: { id: 'm-prev', senderType: 'bot', content: '你好', status: 'done' },
  });
  assert.equal(fromMessage.action, 'duplicate');
  assert.equal(fromMessage.duplicateOf, 'm-prev');

  const different = evaluateBotReply('你好', { previous: '你好呀' });
  assert.equal(different.action, 'speak');
  assert.equal(different.skip, false);
  assert.equal(different.reason, 'ok');
  assert.equal(different.duplicate, false);
});

test('evaluateBotReply：用 messages 找到上一条重复消息', () => {
  const messages = [
    { id: 'a', senderType: 'bot', content: '以前说过', status: 'done' },
    { id: 'b', senderType: 'system', content: '系统' },
    { id: 'c', senderType: 'bot', content: '上一条有效', status: 'done' },
  ];
  const duplicate = evaluateBotReply('上一条有效', { messages });
  assert.equal(duplicate.action, 'duplicate');
  assert.equal(duplicate.duplicateOf, 'c');
  assert.equal(duplicate.skip, true);

  const fresh = evaluateBotReply('旧话', { messages });
  assert.equal(fresh.action, 'speak');
  assert.equal(fresh.duplicateOf, '');
});

test('evaluateBotReply：判定顺序 PASS → 空 → 截断 → 重复 → 正常', () => {
  const pass = evaluateBotReply('PASS', { previous: 'PASS' });
  assert.equal(pass.action, 'pass');

  const empty = evaluateBotReply('   ', { previous: '   ' });
  assert.equal(empty.action, 'empty');

  const dupAfterClip = evaluateBotReply('啊'.repeat(200), { maxMessageChars: 100, previous: '啊'.repeat(100) });
  assert.equal(dupAfterClip.action, 'duplicate');
  assert.equal(dupAfterClip.truncated, true);
  assert.equal(Array.from(dupAfterClip.text).length, 100);

  const normal = evaluateBotReply('  正常回复  ', { previous: '别的' });
  assert.equal(normal.action, 'speak');
  assert.equal(normal.text, '正常回复');
  assert.equal(normal.originalText, '正常回复');
  assert.equal(normal.truncated, false);
});

test('evaluateBotReply：maxMessageChars 截断（设置、单次覆盖、码点、下限 100）', () => {
  const fromSettings = evaluateBotReply('字'.repeat(150), { settings: { maxMessageChars: 120 } });
  assert.equal(fromSettings.action, 'speak');
  assert.equal(fromSettings.truncated, true);
  assert.equal(Array.from(fromSettings.text).length, 120);
  assert.equal(fromSettings.originalText.length, 150);

  const emoji = evaluateBotReply('😀'.repeat(105), { maxMessageChars: 100 });
  assert.equal(emoji.truncated, true);
  assert.equal(Array.from(emoji.text).length, 100);
  assert.equal(emoji.text, '😀'.repeat(100));

  const low = evaluateBotReply('a'.repeat(105), { maxMessageChars: 1 });
  assert.equal(Array.from(low.text).length, 100);

  const fromDefault = evaluateBotReply('a'.repeat(1300));
  assert.equal(fromDefault.truncated, true);
  assert.equal(fromDefault.text.length, 1200);

  const short = evaluateBotReply('短消息');
  assert.equal(short.truncated, false);
  assert.equal(short.text, '短消息');
});

// ---------------------------------------------------------------------------
// 轮次跟踪 / 冷却
// ---------------------------------------------------------------------------

test('createBurstTracker：初始化、上限、复制冷却表且不修改入参', () => {
  const settings = deepFreeze({
    replyMode: 'smart',
    allowBotToBot: true,
    maxConsecutiveBotTurns: 3,
    maxTurnsPerBurst: 5,
    contextMessages: 30,
    maxMessageChars: 1200,
  });
  const options = deepFreeze({
    usedTurns: 1,
    lastSpeakerId: 'gm-a',
    lastBotMessageId: 'msg-1',
    memberLastSpokeAt: { 'gm-a': 1000 },
  });
  const tracker = createBurstTracker(settings, options);
  assert.equal(tracker.replyMode, 'smart');
  assert.equal(tracker.allowBotToBot, true);
  assert.equal(tracker.limit, 3);
  assert.equal(tracker.usedTurns, 1);
  assert.equal(tracker.remainingTurns, 2);
  assert.equal(tracker.lastSpeakerId, 'gm-a');
  assert.equal(tracker.lastBotMessageId, 'msg-1');
  assert.deepEqual(tracker.memberLastSpokeAt, { 'gm-a': 1000 });
  assert.notEqual(tracker.memberLastSpokeAt, options.memberLastSpokeAt);

  const defaults = createBurstTracker();
  assert.deepEqual(defaults, {
    replyMode: 'smart',
    allowBotToBot: true,
    limit: 4,
    usedTurns: 0,
    remainingTurns: 4,
    lastSpeakerId: '',
    lastBotMessageId: '',
    memberLastSpokeAt: {},
  });

  assert.equal(createBurstTracker(settings, { usedTurns: -5 }).usedTurns, 0);
  assert.equal(createBurstTracker(settings, { usedTurns: 99 }).usedTurns, 3);
  assert.equal(createBurstTracker(settings, { usedTurns: 99 }).remainingTurns, 0);
});

test('canMemberSpeak：剩余轮次、同一人连续发言、用户 @ 可覆盖', () => {
  const tracker = createBurstTracker(
    { maxConsecutiveBotTurns: 3, maxTurnsPerBurst: 5 },
    { usedTurns: 1, lastSpeakerId: 'gm-a' },
  );
  assert.deepEqual(canMemberSpeak(tracker, 'gm-a'), {
    allowed: false, reason: 'same-speaker', remainingTurns: 2,
  });
  assert.deepEqual(canMemberSpeak(tracker, 'gm-a', { userMentioned: true }), {
    allowed: true, reason: 'ok', remainingTurns: 2,
  });
  assert.deepEqual(canMemberSpeak(tracker, 'gm-b'), {
    allowed: true, reason: 'ok', remainingTurns: 2,
  });

  const exhausted = createBurstTracker(
    { maxConsecutiveBotTurns: 3, maxTurnsPerBurst: 5 },
    { usedTurns: 3, lastSpeakerId: 'gm-a' },
  );
  assert.deepEqual(canMemberSpeak(exhausted, 'gm-b'), {
    allowed: false, reason: 'limit', remainingTurns: 0,
  });
  assert.equal(canMemberSpeak(exhausted, 'gm-a', { userMentioned: true }).allowed, false);
});

test('canMemberSpeak：单成员冷却按毫秒判断，用户 @ 可绕过；非法输入有明确原因', () => {
  const tracker = createBurstTracker(
    { maxConsecutiveBotTurns: 4, maxTurnsPerBurst: 6 },
    { usedTurns: 1, lastSpeakerId: 'gm-z', memberLastSpokeAt: { 'gm-a': 1000 } },
  );
  const cooling = canMemberSpeak(tracker, 'gm-a', deepFreeze({ cooldownMs: 5000, now: 3000 }));
  assert.deepEqual(cooling, {
    allowed: false, reason: 'cooldown', retryInMs: 3000, remainingTurns: 3,
  });
  assert.equal(canMemberSpeak(tracker, 'gm-a', { cooldownMs: 5000, now: 6000 }).allowed, true);
  assert.equal(canMemberSpeak(tracker, 'gm-a', { cooldownMs: 5000, now: 3000, userMentioned: true }).allowed, true);
  assert.equal(
    canMemberSpeak(tracker, 'gm-a', { cooldownMs: 5000, now: '1970-01-01T00:00:06.000Z' }).allowed,
    true,
  );
  assert.equal(canMemberSpeak(tracker, 'gm-a', { cooldownMs: 0, now: 3000 }).allowed, true);
  assert.equal(canMemberSpeak(tracker, 'gm-b', { cooldownMs: 5000, now: 3000 }).allowed, true);

  assert.equal(canMemberSpeak(null, 'gm-a').reason, 'invalid-tracker');
  assert.equal(canMemberSpeak(tracker, '').reason, 'invalid-member');
  assert.equal(canMemberSpeak(tracker, 123).reason, 'invalid-member');
});

test('recordBotTurn：递增已用轮次、更新最后发言人和冷却时间，不修改原对象', () => {
  const tracker = createBurstTracker(
    { maxConsecutiveBotTurns: 3, maxTurnsPerBurst: 5 },
    { usedTurns: 1, lastSpeakerId: 'gm-a', memberLastSpokeAt: { 'gm-a': 1000 } },
  );
  Object.freeze(tracker.memberLastSpokeAt);

  const next = recordBotTurn(tracker, 'gm-b', deepFreeze({ now: 5000, messageId: 'msg-2' }));
  assert.notEqual(next, tracker);
  assert.equal(tracker.usedTurns, 1);
  assert.equal(tracker.remainingTurns, 2);
  assert.equal(tracker.lastSpeakerId, 'gm-a');
  assert.deepEqual(tracker.memberLastSpokeAt, { 'gm-a': 1000 });

  assert.equal(next.usedTurns, 2);
  assert.equal(next.remainingTurns, 1);
  assert.equal(next.lastSpeakerId, 'gm-b');
  assert.equal(next.lastBotMessageId, 'msg-2');
  assert.deepEqual(next.memberLastSpokeAt, { 'gm-a': 1000, 'gm-b': 5000 });
  assert.notEqual(next.memberLastSpokeAt, tracker.memberLastSpokeAt);

  const third = recordBotTurn(next, 'gm-c', { now: 6000 });
  assert.equal(third.usedTurns, 3);
  assert.equal(third.remainingTurns, 0);
  const fourth = recordBotTurn(third, 'gm-d', { now: 7000 });
  assert.equal(fourth.usedTurns, 3);
  assert.equal(fourth.remainingTurns, 0);
  assert.equal(fourth.lastSpeakerId, 'gm-d');

  const fromNull = recordBotTurn(null, 'gm-x', {
    settings: { maxConsecutiveBotTurns: 2, maxTurnsPerBurst: 5 },
    now: 100,
  });
  assert.equal(fromNull.limit, 2);
  assert.equal(fromNull.usedTurns, 1);
  assert.equal(fromNull.remainingTurns, 1);
  assert.equal(fromNull.memberLastSpokeAt['gm-x'], 100);
});

test('canBotContinue：互聊开关、轮次上限与无效跟踪器', () => {
  const open = createBurstTracker({ allowBotToBot: true, maxConsecutiveBotTurns: 2, maxTurnsPerBurst: 4 });
  assert.deepEqual(canBotContinue(open), { allowed: true, reason: 'ok' });

  const closed = createBurstTracker({ allowBotToBot: false });
  assert.deepEqual(canBotContinue(closed), { allowed: false, reason: 'bot-to-bot-disabled' });

  const exhausted = createBurstTracker(
    { allowBotToBot: true, maxConsecutiveBotTurns: 1, maxTurnsPerBurst: 4 },
    { usedTurns: 1 },
  );
  assert.deepEqual(canBotContinue(exhausted), { allowed: false, reason: 'limit' });
  assert.deepEqual(canBotContinue(null), { allowed: false, reason: 'invalid-tracker' });
});

test('normalizeCooldownMs：负数归零、字符串/小数取整、非法回退', () => {
  assert.equal(normalizeCooldownMs(0), 0);
  assert.equal(normalizeCooldownMs(-5), 0);
  assert.equal(normalizeCooldownMs('1500'), 1500);
  assert.equal(normalizeCooldownMs(12.4), 12);
  assert.equal(normalizeCooldownMs('abc'), 0);
  assert.equal(normalizeCooldownMs(null, 2000), 2000);
  assert.equal(normalizeCooldownMs(undefined, -3), 0);
});

// ---------------------------------------------------------------------------
// 结束原因 / 状态提示
// ---------------------------------------------------------------------------

test('describeBurstEnd：所有结束原因代码都有已知文案与标志（正常结束安静，异常才提示）', () => {
  const silentCodes = new Set(['director-end', 'bot-to-bot-disabled']);
  const codes = Object.values(BURST_END_REASONS).filter((code) => code !== 'retry');
  for (const code of codes) {
    const info = describeBurstEnd(code);
    assert.equal(info.known, true, `${code} 应已知`);
    assert.equal(info.reason, code);
    assert.equal(typeof info.hint, 'string');
    if (silentCodes.has(code)) {
      assert.equal(info.systemMessage, false, `${code} 是正常结束，不应追加系统消息`);
      assert.equal(info.message, '', `${code} 不应有例行结束文案：${info.message}`);
      assert.equal(getBurstEndMessage(code), '');
    } else {
      assert.equal(info.systemMessage, true, `${code} 应追加系统消息`);
      assert.ok(info.message.length > 0, `${code} 应有系统消息文案`);
      assert.equal(info.message.includes('本轮 AI 对话结束'), false, `${code} 不应使用例行结束文案`);
    }
  }
  assert.equal(describeBurstEnd('user').stopped, true);
  assert.equal(describeBurstEnd('user').message, '群主停止了本轮 AI 讨论');
  assert.equal(describeBurstEnd('limit').stopped, false);
  assert.match(describeBurstEnd('limit').message, /发言上限/);
  assert.match(describeBurstEnd('limit').message, /再发一条消息/);
  assert.ok(describeBurstEnd('limit').hint.includes('上限'));
  assert.equal(describeBurstEnd('director-end').message, '');
  assert.equal(describeBurstEnd('director-end').systemMessage, false);
  assert.equal(describeBurstEnd('bot-to-bot-disabled').message, '');
  assert.equal(describeBurstEnd('bot-to-bot-disabled').systemMessage, false);
  assert.ok(describeBurstEnd('bot-to-bot-disabled').hint.includes('互聊'));
  assert.equal(describeBurstEnd('no-members').message, '没有可发言的群成员。');
  assert.equal(describeBurstEnd('error-limit').isError, true);
  assert.ok(describeBurstEnd('timeout').message.includes('超时'));
  assert.equal(describeBurstEnd('timeout').stopped, false);
  assert.equal(describeBurstEnd('client-unavailable').isError, true);
  assert.equal(describeBurstEnd('director-error').isError, true);
  assert.equal(getBurstEndMessage('bot-to-bot-disabled'), '');
  assert.equal(getBurstEndMessage('no-members'), '没有可发言的群成员。');
});

test('describeBurstEnd：retry 不追加消息、未知原因安静回退、可覆盖消息', () => {
  const retry = describeBurstEnd('retry');
  assert.equal(retry.known, true);
  assert.equal(retry.message, '');
  assert.equal(retry.systemMessage, false);

  const unknown = describeBurstEnd(' future-code ');
  assert.equal(unknown.reason, 'future-code');
  assert.equal(unknown.known, false);
  assert.equal(unknown.message, '');
  assert.equal(unknown.systemMessage, false);

  const overridden = describeBurstEnd('director-error', { message: '导演接口失败' });
  assert.equal(overridden.message, '导演接口失败');
  assert.equal(overridden.isError, true);
  assert.equal(overridden.known, true);

  assert.equal(describeBurstEnd(null).known, false);
  assert.equal(describeBurstEnd(null).message, '');
  assert.equal(describeBurstEnd(undefined).systemMessage, false);
});

test('getBurstStatusText：未开始/讨论中/正在输入/正在停止/剩余条数', () => {
  assert.equal(getBurstStatusText(), '');
  assert.equal(getBurstStatusText({ running: false }), '');
  assert.equal(getBurstStatusText({ running: true }), '正在讨论…');
  assert.equal(getBurstStatusText({ running: true, activeSpeakerName: '秦书瑶' }), '秦书瑶 正在输入…');
  assert.equal(
    getBurstStatusText({ running: true, remainingTurns: 2 }),
    '正在讨论…（本轮还可发言 2 条）',
  );
  assert.equal(
    getBurstStatusText({ running: true, activeSpeakerName: ' 秦书瑶 ', remainingTurns: '1' }),
    '秦书瑶 正在输入…（本轮还可发言 1 条）',
  );
  assert.equal(getBurstStatusText({ running: true, stopping: true }), '正在停止…');
  assert.equal(getBurstStatusText({ stopping: true }), '正在停止…');
});

// ---------------------------------------------------------------------------
// 组合纯函数检查 / 静态检查
// ---------------------------------------------------------------------------

test('深层冻结入参后串行调用所有主要函数均不修改入参', () => {
  const settings = deepFreeze({
    ...DEFAULT_SETTINGS,
    replyMode: 'all',
    allowBotToBot: '0',
    maxTurnsPerBurst: 99,
    directorMode: 'rules',
    unknown: { nested: [1, 2] },
  });
  const patch = deepFreeze({ replyMode: 'free', allowBotToBot: '1' });
  const trackerOptions = deepFreeze({ usedTurns: 1, memberLastSpokeAt: { 'gm-a': 1000 } });
  const messages = deepFreeze([
    { id: 'm1', senderType: 'bot', content: '你好', status: 'done' },
    { id: 'm2', senderType: 'system', content: '系统' },
  ]);
  const statusOptions = deepFreeze({ running: true, activeSpeakerName: 'A', remainingTurns: 1 });

  const normalized = normalizeModeSettings(settings);
  assert.equal(normalized.replyMode, 'all');
  assert.equal(normalized.allowBotToBot, false);
  assert.equal(normalized.maxTurnsPerBurst, 20);

  const updated = updateModeSettings(settings, patch);
  assert.equal(updated.replyMode, 'free');
  assert.equal(updated.allowBotToBot, true);
  assert.equal(updated.directorMode, 'rules');

  const evaluated = evaluateBotReply('你好', { settings, messages });
  assert.equal(evaluated.action, 'duplicate');
  assert.equal(evaluated.duplicateOf, 'm1');

  const duplicate = findDuplicateMessage('你好', messages);
  assert.equal(duplicate?.id, 'm1');

  const tracker = createBurstTracker(settings, trackerOptions);
  const nextTracker = recordBotTurn(tracker, 'gm-b', deepFreeze({ now: 2000, messageId: 'm3' }));
  assert.equal(tracker.usedTurns, 1);
  assert.equal(nextTracker.usedTurns, 2);
  assert.equal(tracker.memberLastSpokeAt['gm-a'], 1000);
  assert.equal(nextTracker.memberLastSpokeAt['gm-b'], 2000);

  canMemberSpeak(tracker, 'gm-a', deepFreeze({ cooldownMs: 5000, now: 2000 }));
  canBotContinue(tracker);
  describeBurstEnd('user');
  getBurstStatusText(statusOptions);
  isDefaultModeSettings(settings);

  assert.equal(settings.replyMode, 'all');
  assert.equal(settings.maxTurnsPerBurst, 99);
  assert.deepEqual(settings.unknown, { nested: [1, 2] });
  assert.equal(patch.replyMode, 'free');
  assert.equal(tracker.memberLastSpokeAt['gm-a'], 1000);
});

test('源码静态检查：groupModes 只依赖 groupChatCore，无 React/Electron/fetch', () => {
  const source = readProjectFile('src/groupModes.js');
  assert.ok(/from\s+['"]\.\/groupChatCore\.js['"]/.test(source), '应导入 G01 纯逻辑');
  assert.ok(/nextTurnBudget/.test(source) && /normalizeGroupSettings/.test(source));
  const importSpecs = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1]);
  assert.ok(importSpecs.length > 0);
  assert.ok(importSpecs.every((spec) => spec === './groupChatCore.js' || spec.startsWith('node:')), '不应依赖 React/Electron/其他模块');
  assert.equal(/\bfetch\s*\(/.test(source), false, '不应调用网络请求');
  assert.equal(/from\s+['"]react['"]/.test(source), false);
  assert.equal(/require\s*\(/.test(source), false);
});

test('源码静态检查：面板 props、六项设置、停止按钮与主题 CSS 均在', () => {
  const panelPath = 'src/GroupChatModesPanel.jsx';
  const cssPath = 'src/groupChatModes.css';
  assert.equal(existsSync(resolve(ROOT, panelPath)), true);
  assert.equal(existsSync(resolve(ROOT, cssPath)), true);

  const panel = readProjectFile(panelPath);
  assert.ok(/export default function GroupChatModesPanel/.test(panel));
  for (const propName of ['settings', 'onChange', 'onStop', 'running', 'stopping', 'activeSpeakerName', 'remainingTurns', 'disabled', 'className', 'title']) {
    assert.ok(new RegExp(`\\b${propName}\\b`).test(panel), `面板应支持 props.${propName}`);
  }
  assert.ok(panel.includes('停止本轮'));
  assert.ok(panel.includes('恢复默认'));
  assert.ok(panel.includes("import './groupChatModes.css'"));
  assert.ok(panel.includes('REPLY_MODE_OPTIONS'));
  assert.ok(panel.includes('allowBotToBot'));
  for (const key of ['maxConsecutiveBotTurns', 'maxTurnsPerBurst', 'contextMessages', 'maxMessageChars']) {
    assert.ok(panel.includes(key), `面板应编辑 ${key}`);
  }
  assert.equal(/from\s+['"]electron['"]/.test(panel), false);
  const panelImports = [...panel.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1]);
  assert.ok(
    panelImports.every((spec) => ['react', './groupModes.js', './groupMedia.js'].includes(spec)),
    `面板不应引入新依赖：${panelImports.join(', ')}`,
  );

  const source = readProjectFile('src/groupModes.js');
  for (const exportName of [
    'normalizeReplyMode', 'getReplyModeLabel', 'normalizeModeSettings',
    'allowBotToBot', 'evaluateBotReply', 'findDuplicateMessage',
    'describeBurstEnd', 'createBurstTracker', 'canMemberSpeak',
  ]) {
    assert.ok(source.includes(exportName), `groupModes 应导出/实现 ${exportName}`);
  }

  const css = readProjectFile(cssPath);
  assert.ok(css.includes('--t-surface') && css.includes('--t-ink') && css.includes('--t-accent'));
  assert.ok(css.includes('--t-danger'));
  assert.ok(css.includes('.gcm-panel') && css.includes('.gcm-mode') && css.includes('.gcm-stop'));
  assert.ok(css.includes('@media (max-width: 640px)'));
});

console.log(`\n群聊 G06 模式与互聊控制测试：${passed} 项全部通过`);
