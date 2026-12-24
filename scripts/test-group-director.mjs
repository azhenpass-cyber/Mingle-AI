import assert from 'node:assert/strict';
import {
  buildDirectorMessages,
  parseDirectorOutput,
  planGroupTurns,
  planGroupTurnsWithLlm,
  resolveNextSpeaker,
  resolveNextSpeakerWithLlm,
  shouldEndBurst,
} from '../src/groupDirector.js';

let passed = 0;
const failures = [];

const test = async (name, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    failures.push({ name, error });
    console.error(`FAIL  ${name}`);
    console.error(error?.stack || error);
  }
};

const member = (id, name, overrides = {}) => ({
  id,
  name,
  enabled: true,
  muted: false,
  priority: 0,
  providerId: `provider-${id}`,
  ...overrides,
});

const userMessage = (id, content, mentions = [], overrides = {}) => ({
  id,
  senderType: 'user',
  senderId: 'user',
  senderName: '阿振',
  content,
  mentions,
  replyTo: '',
  status: 'done',
  ...overrides,
});

const botMessage = (id, senderId, content, mentions = [], overrides = {}) => ({
  id,
  senderType: 'bot',
  senderId,
  senderName: senderId,
  content,
  mentions,
  replyTo: '',
  status: 'done',
  ...overrides,
});

const makeGroup = ({ members = [], messages = [], settings = {}, name = '测试群' } = {}) => ({
  id: 'group-test',
  name,
  owner: 'user',
  members,
  messages,
  settings: {
    replyMode: 'smart',
    allowBotToBot: true,
    maxConsecutiveBotTurns: 4,
    maxTurnsPerBurst: 6,
    directorMode: 'rules',
    directorProviderId: '',
    directorModel: '',
    ...settings,
  },
});

const abc = () => [member('gm-a', '甲'), member('gm-b', '乙'), member('gm-c', '丙')];

const plan = (group, trigger, extra = {}) => planGroupTurns({ group, trigger, lastMessage: null, ...extra });

const llmGroup = ({ members = abc(), messages = [], settings = {} } = {}) =>
  makeGroup({
    members,
    messages,
    settings: {
      replyMode: 'smart',
      allowBotToBot: false,
      directorMode: 'llm',
      directorProviderId: 'prov-director',
      directorModel: 'cheap-model',
      ...settings,
    },
  });

const makeCallDirector = (value, calls) => async (messages, options) => {
  if (calls) calls.push({ messages, options });
  if (value instanceof Error) throw value;
  return value;
};

const deepFreeze = (value) => {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
};

// ---------------------------------------------------------------------------
// 规则导演
// ---------------------------------------------------------------------------

await test('mention 模式：只让被 @ 的成员回复，互聊关闭时到此结束', () => {
  const members = abc();
  const trigger = userMessage('u1', '@乙 在吗', ['gm-b']);
  const group = makeGroup({
    members,
    messages: [trigger],
    settings: { replyMode: 'mention', allowBotToBot: false },
  });
  const result = plan(group, trigger);
  assert.deepEqual(result.order, ['gm-b']);
  assert.equal(result.end, true);
  assert.equal(result.reason, 'explicit-mention');
});

await test('mention 模式：没有被 @ 时 order 为空并结束，reason 可识别', () => {
  const members = abc();
  const trigger = userMessage('u1', '大家好');
  const group = makeGroup({
    members,
    messages: [trigger],
    settings: { replyMode: 'mention', allowBotToBot: true },
  });
  const result = plan(group, trigger);
  assert.deepEqual(result.order, []);
  assert.equal(result.end, true);
  assert.equal(result.reason, 'mention-mode-no-mention');
});

await test('mention 模式：@全体按优先级排序并按预算截断', () => {
  const members = [
    member('gm-a', '甲'),
    member('gm-b', '乙', { priority: 2 }),
    member('gm-c', '丙', { priority: 1 }),
  ];
  const trigger = userMessage('u1', '@全体成员 集合', ['all']);
  const group = makeGroup({
    members,
    messages: [trigger],
    settings: { replyMode: 'mention', allowBotToBot: false },
  });
  const result = plan(group, trigger);
  assert.deepEqual(result.order, ['gm-b', 'gm-c', 'gm-a']);
  assert.equal(result.end, true);
  assert.equal(result.reason, 'mention-all');
  const limited = plan(group, trigger, { remainingBudget: 2 });
  assert.deepEqual(limited.order, ['gm-b', 'gm-c']);
  assert.equal(limited.end, true);
});

await test('mention 模式：@全体同优先级时最久没发言者先（轮转）', () => {
  const members = [
    member('gm-a', '甲', { priority: 1 }),
    member('gm-b', '乙', { priority: 1 }),
    member('gm-c', '丙', { priority: 1 }),
  ];
  const history = [
    userMessage('u0', '开场'),
    botMessage('b-a', 'gm-a', '甲先说'),
    botMessage('b-b', 'gm-b', '乙再说'),
  ];
  const trigger = userMessage('u1', '@全体成员 继续', ['all']);
  const group = makeGroup({
    members,
    messages: [...history, trigger],
    settings: { replyMode: 'mention', allowBotToBot: false },
  });
  const result = plan(group, trigger);
  assert.deepEqual(result.order, ['gm-c', 'gm-a', 'gm-b']);
});

await test('smart 模式：被回复者与关键词优先，最多 2 人', () => {
  const members = [
    member('gm-a', '甲'),
    member('gm-b', '乙', { keywords: ['游戏'] }),
    member('gm-c', '丙'),
  ];
  const trigger = userMessage('u2', '关于游戏你怎么看？', [], { replyTo: 'b-c' });
  const group = makeGroup({
    members,
    messages: [userMessage('u0', '开场'), botMessage('b-c', 'gm-c', '我先说'), trigger],
    settings: { replyMode: 'smart', allowBotToBot: false },
  });
  const result = plan(group, trigger);
  assert.deepEqual(result.order, ['gm-c', 'gm-b']);
  assert.equal(result.order.length, 2);
  assert.equal(result.end, true);
  assert.equal(result.reason, 'smart-related');
});

await test('smart 模式：priority 高的成员排前面', () => {
  const members = [
    member('gm-a', '甲', { priority: 10 }),
    member('gm-b', '乙'),
    member('gm-c', '丙'),
  ];
  const trigger = userMessage('u1', '聊聊');
  const group = makeGroup({ members, messages: [trigger], settings: { replyMode: 'smart', allowBotToBot: false } });
  const result = plan(group, trigger);
  assert.deepEqual(result.order, ['gm-a', 'gm-b']);
});

await test('smart 模式：显式 @ 优先，并补足到 1~2 人；显式 @ 超过 2 人时都保留', () => {
  const members = abc();
  const singleTrigger = userMessage('u1', '@甲 你好', ['gm-a']);
  const singleGroup = makeGroup({
    members,
    messages: [singleTrigger],
    settings: { replyMode: 'smart', allowBotToBot: false },
  });
  const single = plan(singleGroup, singleTrigger);
  assert.deepEqual(single.order, ['gm-a', 'gm-b']);
  assert.equal(single.reason, 'smart-explicit-mention');
  assert.equal(single.end, true);

  const manyTrigger = userMessage('u2', '@甲 @乙 @丙 都来说说', ['gm-a', 'gm-b', 'gm-c']);
  const manyGroup = makeGroup({
    members,
    messages: [manyTrigger],
    settings: { replyMode: 'smart', allowBotToBot: false },
  });
  const many = plan(manyGroup, manyTrigger);
  assert.deepEqual(many.order, ['gm-a', 'gm-b', 'gm-c']);
  assert.equal(many.end, true);
});

await test('smart 模式：@全体仍只按规则选 1~2 人，并按优先级', () => {
  const members = [
    member('gm-a', '甲'),
    member('gm-b', '乙', { priority: 2 }),
    member('gm-c', '丙', { priority: 1 }),
  ];
  const trigger = userMessage('u1', '@全体成员 大家好', ['all']);
  const group = makeGroup({
    members,
    messages: [trigger],
    settings: { replyMode: 'smart', allowBotToBot: false },
  });
  const result = plan(group, trigger);
  assert.deepEqual(result.order, ['gm-b', 'gm-c']);
  assert.equal(result.end, true);
});

await test('smart 模式：允许互聊且还有候选时 end=false，没有候补时 end=true', () => {
  const trigger = userMessage('u1', '聊聊');
  const three = makeGroup({
    members: abc(),
    messages: [trigger],
    settings: { replyMode: 'smart', allowBotToBot: true },
  });
  const open = plan(three, trigger);
  assert.deepEqual(open.order, ['gm-a', 'gm-b']);
  assert.equal(open.end, false);

  const two = makeGroup({
    members: [member('gm-a', '甲'), member('gm-b', '乙')],
    messages: [trigger],
    settings: { replyMode: 'smart', allowBotToBot: true },
  });
  const closed = plan(two, trigger);
  assert.deepEqual(closed.order, ['gm-a', 'gm-b']);
  assert.equal(closed.end, true);
});

await test('all 模式：所有可发言成员各回一次，显式 @ 优先，预算不足时截断', () => {
  const members = [
    member('gm-a', '甲', { priority: 10 }),
    member('gm-b', '乙'),
    member('gm-c', '丙', { muted: true }),
    member('gm-d', '丁', { enabled: false }),
    member('gm-e', '戊'),
  ];
  const trigger = userMessage('u1', '@乙 你们好', ['gm-b']);
  const group = makeGroup({
    members,
    messages: [trigger],
    settings: { replyMode: 'all', allowBotToBot: false },
  });
  const result = plan(group, trigger);
  assert.deepEqual(result.order, ['gm-b', 'gm-a', 'gm-e']);
  assert.equal(result.end, true);
  const limited = plan(group, trigger, { remainingBudget: 2 });
  assert.deepEqual(limited.order, ['gm-b', 'gm-a']);
  assert.equal(limited.end, true);
});

await test('free 模式：允许互聊时在预算内填满；关闭互聊时最多先排 2 人', () => {
  const members = [
    member('gm-a', '甲'),
    member('gm-b', '乙'),
    member('gm-c', '丙'),
    member('gm-d', '丁'),
  ];
  const trigger = userMessage('u1', '自由讨论');
  const openGroup = makeGroup({
    members,
    messages: [trigger],
    settings: { replyMode: 'free', allowBotToBot: true },
  });
  const open = plan(openGroup, trigger, { remainingBudget: 4 });
  assert.deepEqual(open.order, ['gm-a', 'gm-b', 'gm-c', 'gm-d']);
  assert.equal(open.end, true);

  const closedGroup = makeGroup({
    members,
    messages: [trigger],
    settings: { replyMode: 'free', allowBotToBot: false },
  });
  const closed = plan(closedGroup, trigger, { remainingBudget: 4 });
  assert.deepEqual(closed.order, ['gm-a', 'gm-b']);
  assert.equal(closed.end, true);
});

await test('allowBotToBot 关闭：AI 消息（包括 AI 的 @）不再触发互聊', () => {
  const members = abc();
  const trigger = userMessage('u0', '开场');
  const bot = botMessage('b-a', 'gm-a', '我来了，@乙 你怎么看', ['gm-b']);
  const messages = [trigger, bot];
  const group = makeGroup({
    members,
    messages,
    settings: { replyMode: 'smart', allowBotToBot: false },
  });
  const result = plan(group, bot);
  assert.deepEqual(result.order, []);
  assert.equal(result.end, true);
  assert.equal(result.reason, 'bot-to-bot-disabled');
});

await test('调用方 allowBotToBot 可覆盖群设置（G04 执行器接口）', () => {
  const members = abc();
  const trigger = userMessage('u0', '开场');
  const bot = botMessage('b-a', 'gm-a', '我先说');
  const group = makeGroup({
    members,
    messages: [trigger, bot],
    settings: { replyMode: 'smart', allowBotToBot: false },
  });
  const blocked = plan(group, bot, { remainingBudget: 2 });
  assert.deepEqual(blocked.order, []);
  const opened = plan(group, bot, { remainingBudget: 2, allowBotToBot: true });
  assert.deepEqual(opened.order, ['gm-b', 'gm-c']);
  assert.equal(opened.end, true);
});

await test('AI 互聊：allowBotToBot 开启时继续选人，预算内不重复，end 正确', () => {
  const members = [
    member('gm-a', '甲'),
    member('gm-b', '乙'),
    member('gm-c', '丙'),
    member('gm-d', '丁'),
  ];
  const trigger = userMessage('u0', '开场');
  const botA = botMessage('b-a', 'gm-a', '我先说');
  const group = makeGroup({
    members,
    messages: [trigger, botA],
    settings: { replyMode: 'smart', allowBotToBot: true },
  });
  const first = plan(group, botA, { remainingBudget: 3 });
  assert.deepEqual(first.order, ['gm-b', 'gm-c']);
  assert.equal(first.end, false);

  const botB = botMessage('b-b', 'gm-b', '乙接话');
  const botC = botMessage('b-c', 'gm-c', '丙接话');
  const nextGroup = makeGroup({
    members,
    messages: [trigger, botA, botB, botC],
    settings: { replyMode: 'smart', allowBotToBot: true },
  });
  const second = plan(nextGroup, botC, { remainingBudget: 1 });
  assert.deepEqual(second.order, ['gm-d']);
  assert.equal(second.end, true);
});

await test('预算上限：maxConsecutiveBotTurns / maxTurnsPerBurst / remainingBudget 都会夹紧', () => {
  const members = abc();
  const trigger = userMessage('u0', '开场');
  const botA = botMessage('b-a', 'gm-a', '我先说');

  const shortBurst = makeGroup({
    members,
    messages: [trigger, botA],
    settings: { replyMode: 'smart', allowBotToBot: true, maxConsecutiveBotTurns: 2 },
  });
  const byConsecutive = plan(shortBurst, botA, { remainingBudget: 4 });
  assert.deepEqual(byConsecutive.order, ['gm-b']);
  assert.equal(byConsecutive.end, true);

  const maxBurst = makeGroup({
    members,
    messages: [trigger, botA],
    settings: { replyMode: 'smart', allowBotToBot: true, maxConsecutiveBotTurns: 4, maxTurnsPerBurst: 2 },
  });
  const byBurst = plan(maxBurst, botA, { remainingBudget: 4 });
  assert.deepEqual(byBurst.order, ['gm-b']);
  assert.equal(byBurst.end, true);

  const fresh = makeGroup({ members, messages: [trigger], settings: { replyMode: 'smart', allowBotToBot: true } });
  const byRemaining = plan(fresh, trigger, { remainingBudget: 1 });
  assert.deepEqual(byRemaining.order, ['gm-a']);
  assert.equal(byRemaining.end, true);
  const exhausted = plan(fresh, trigger, { remainingBudget: 0 });
  assert.deepEqual(exhausted.order, []);
  assert.equal(exhausted.end, true);
  assert.equal(exhausted.reason, 'budget-exhausted');
});

await test('用户新消息重置轮次预算与旧发言记录', () => {
  const members = [
    member('gm-a', '甲'),
    member('gm-b', '乙'),
    member('gm-c', '丙'),
    member('gm-d', '丁'),
  ];
  const trigger = userMessage('u0', '开场');
  const bots = [
    botMessage('b-a', 'gm-a', '甲说'),
    botMessage('b-b', 'gm-b', '乙说'),
    botMessage('b-c', 'gm-c', '丙说'),
    botMessage('b-d', 'gm-d', '丁说'),
  ];
  const oldGroup = makeGroup({
    members,
    messages: [trigger, ...bots],
    settings: { replyMode: 'smart', allowBotToBot: true },
  });
  const old = plan(oldGroup, bots[3], { remainingBudget: 4 });
  assert.deepEqual(old.order, []);
  assert.equal(old.end, true);
  assert.equal(old.reason, 'budget-exhausted');

  const nextTrigger = userMessage('u1', '新的一轮');
  const newGroup = makeGroup({
    members,
    messages: [trigger, ...bots, nextTrigger],
    settings: { replyMode: 'smart', allowBotToBot: true },
  });
  const fresh = plan(newGroup, nextTrigger, { remainingBudget: 4 });
  assert.deepEqual(fresh.order, ['gm-a', 'gm-b']);
  assert.equal(fresh.end, false);
});

await test('PASS：刚 PASS 的成员被跳过；用户新消息后重新可被选中', () => {
  const members = [member('gm-a', '甲'), member('gm-b', '乙')];
  const trigger = userMessage('u0', '开场');
  const passMessage = botMessage('b-a', 'gm-a', 'PASS');
  const group = makeGroup({
    members,
    messages: [trigger, passMessage],
    settings: { replyMode: 'smart', allowBotToBot: true },
  });
  const next = plan(group, passMessage, { remainingBudget: 4 });
  assert.equal(next.order.includes('gm-a'), false);
  assert.deepEqual(next.order, ['gm-b']);
  assert.equal(next.end, true);

  const onlyA = [member('gm-a', '甲')];
  const onlyGroup = makeGroup({
    members: onlyA,
    messages: [trigger, passMessage],
    settings: { replyMode: 'smart', allowBotToBot: true },
  });
  const none = plan(onlyGroup, passMessage);
  assert.deepEqual(none.order, []);
  assert.equal(none.end, true);
  assert.equal(none.reason, 'just-passed');

  const resetTrigger = userMessage('u2', '继续');
  const resetGroup = makeGroup({
    members: onlyA,
    messages: [trigger, passMessage, resetTrigger],
    settings: { replyMode: 'smart', allowBotToBot: false },
  });
  const reset = plan(resetGroup, resetTrigger);
  assert.deepEqual(reset.order, ['gm-a']);
  assert.equal(reset.end, true);
});

await test('一轮内不重复同一成员；互聊关闭时初始名额用完后不再补人', () => {
  const members = abc();
  const trigger = userMessage('u0', '@甲 开头', ['gm-a']);
  const botA = botMessage('b-a', 'gm-a', '甲说');
  const botB = botMessage('b-b', 'gm-b', '乙说');
  const closedGroup = makeGroup({
    members,
    messages: [trigger, botA, botB],
    settings: { replyMode: 'smart', allowBotToBot: false },
  });
  const closed = plan(closedGroup, trigger, { remainingBudget: 4 });
  assert.deepEqual(closed.order, []);
  assert.equal(closed.end, true);
  assert.equal(closed.reason, 'initial-quota-reached');

  const openGroup = makeGroup({
    members,
    messages: [trigger, botA, botB],
    settings: { replyMode: 'smart', allowBotToBot: true },
  });
  const open = plan(openGroup, trigger, { remainingBudget: 4 });
  assert.deepEqual(open.order, ['gm-c']);
  assert.equal(open.end, true);
});

await test('用户明确 @ 两次时允许本轮已发言成员再次入选（仍不能连续自说）', () => {
  const members = abc();
  const doubleTrigger = userMessage('u0', '@甲 @甲 你好', ['gm-a', 'gm-a']);
  const botA = botMessage('b-a', 'gm-a', '甲说');
  const botB = botMessage('b-b', 'gm-b', '乙说');
  const doubleGroup = makeGroup({
    members,
    messages: [doubleTrigger, botA, botB],
    settings: { replyMode: 'smart', allowBotToBot: false },
  });
  const doubled = plan(doubleGroup, doubleTrigger, { remainingBudget: 4 });
  assert.deepEqual(doubled.order, ['gm-a']);
  assert.equal(doubled.end, true);

  const singleTrigger = userMessage('u0', '@甲 你好', ['gm-a']);
  const singleGroup = makeGroup({
    members,
    messages: [singleTrigger, botA, botB],
    settings: { replyMode: 'smart', allowBotToBot: false },
  });
  const single = plan(singleGroup, singleTrigger, { remainingBudget: 4 });
  assert.deepEqual(single.order, []);
  assert.equal(single.end, true);
});

await test('空群 / 无群 / 无触发消息：不崩溃，返回空计划并结束', () => {
  const noGroup = planGroupTurns({ group: null, trigger: userMessage('u1', '你好') });
  assert.deepEqual(noGroup.order, []);
  assert.equal(noGroup.end, true);
  assert.equal(noGroup.reason, 'no-group');

  const noMembers = planGroupTurns({
    group: makeGroup({ members: [], messages: [] }),
    trigger: userMessage('u1', '你好'),
  });
  assert.deepEqual(noMembers.order, []);
  assert.equal(noMembers.end, true);
  assert.equal(noMembers.reason, 'no-members');

  const noTrigger = planGroupTurns({
    group: makeGroup({ members: abc(), messages: [] }),
    lastMessage: null,
  });
  assert.deepEqual(noTrigger.order, []);
  assert.equal(noTrigger.end, true);
  assert.equal(noTrigger.reason, 'no-trigger');

  const emptyInput = planGroupTurns();
  assert.deepEqual(emptyInput.order, []);
  assert.equal(emptyInput.end, true);
  assert.equal(emptyInput.reason, 'no-group');
});

await test('disabled / muted 成员被跳过；全部不可用时结束', () => {
  const members = [
    member('gm-a', '甲', { enabled: false }),
    member('gm-b', '乙', { muted: true }),
    member('gm-c', '丙'),
  ];
  const trigger = userMessage('u1', '你好');
  const group = makeGroup({ members, messages: [trigger], settings: { replyMode: 'smart', allowBotToBot: false } });
  const result = plan(group, trigger);
  assert.deepEqual(result.order, ['gm-c']);
  assert.equal(result.end, true);

  const mentionTrigger = userMessage('u2', '@甲 你好', ['gm-a']);
  const mentionGroup = makeGroup({
    members,
    messages: [mentionTrigger],
    settings: { replyMode: 'mention', allowBotToBot: false },
  });
  const mentionResult = plan(mentionGroup, mentionTrigger);
  assert.deepEqual(mentionResult.order, []);
  assert.equal(mentionResult.end, true);
  assert.equal(mentionResult.reason, 'no-eligible-mentioned');

  const allUnavailable = makeGroup({
    members: [member('gm-a', '甲', { muted: true }), member('gm-b', '乙', { enabled: false })],
    messages: [trigger],
    settings: { replyMode: 'smart', allowBotToBot: false },
  });
  const none = plan(allUnavailable, trigger);
  assert.deepEqual(none.order, []);
  assert.equal(none.end, true);
});

await test('shouldEndBurst：只在当前没有任何可排发言者时返回 true', () => {
  const members = abc();
  const trigger = userMessage('u0', '开场');
  const openGroup = makeGroup({
    members,
    messages: [trigger],
    settings: { replyMode: 'smart', allowBotToBot: false },
  });
  assert.equal(shouldEndBurst({ group: openGroup, trigger, lastMessage: null }), false);
  assert.equal(shouldEndBurst({ group: openGroup, trigger, lastMessage: null, remainingBudget: 0 }), true);

  const afterBatch = makeGroup({
    members,
    messages: [trigger, botMessage('b-a', 'gm-a', '甲说'), botMessage('b-b', 'gm-b', '乙说')],
    settings: { replyMode: 'smart', allowBotToBot: false },
  });
  assert.equal(shouldEndBurst({ group: afterBatch, trigger, lastMessage: null }), true);

  const botTrigger = botMessage('b-a', 'gm-a', '甲说');
  const blockedGroup = makeGroup({
    members,
    messages: [trigger, botTrigger],
    settings: { replyMode: 'smart', allowBotToBot: false },
  });
  assert.equal(shouldEndBurst({ group: blockedGroup, trigger: botTrigger, lastMessage: null }), true);

  const mutedGroup = makeGroup({
    members: members.map((item) => ({ ...item, muted: true })),
    messages: [trigger],
    settings: { replyMode: 'smart', allowBotToBot: false },
  });
  assert.equal(shouldEndBurst({ group: mutedGroup, trigger, lastMessage: null }), true);
});

await test('resolveNextSpeaker：单步返回，end=false 表示当前 trigger 下还有后续可排', () => {
  const members = abc();
  const trigger = userMessage('u0', '聊聊');
  const group = makeGroup({
    members,
    messages: [trigger],
    settings: { replyMode: 'smart', allowBotToBot: false },
  });
  const first = resolveNextSpeaker({ group, trigger, lastMessage: null });
  assert.equal(first.speaker, 'gm-a');
  assert.equal(first.end, false);
  assert.equal(first.reason, 'smart-related');

  const afterA = makeGroup({
    members,
    messages: [trigger, botMessage('b-a', 'gm-a', '甲说')],
    settings: { replyMode: 'smart', allowBotToBot: false },
  });
  const second = resolveNextSpeaker({ group: afterA, trigger, lastMessage: null });
  assert.equal(second.speaker, 'gm-b');
  assert.equal(second.end, true);

  const empty = resolveNextSpeaker({
    group: makeGroup({ members: [], messages: [] }),
    trigger,
    lastMessage: null,
  });
  assert.equal(empty.speaker, null);
  assert.equal(empty.end, true);
});

await test('eventCard 原样透传；不传时不产生该字段', () => {
  const members = abc();
  const trigger = userMessage('u0', '聊聊');
  const group = makeGroup({ members, messages: [trigger], settings: { replyMode: 'smart', allowBotToBot: true } });
  const eventCard = { id: 'card-1', title: '停电', content: '宿舍突然停电' };
  const withCard = plan(group, trigger, { eventCard });
  assert.equal(withCard.eventCard, eventCard);
  assert.deepEqual(withCard.order, ['gm-a', 'gm-b']);
  const withoutCard = plan(group, trigger);
  assert.equal(Object.prototype.hasOwnProperty.call(withoutCard, 'eventCard'), false);

  const single = resolveNextSpeaker({ group, trigger, lastMessage: null, eventCard });
  assert.equal(single.eventCard, eventCard);
  const messages = buildDirectorMessages({ group, trigger, lastMessage: null, eventCard });
  assert.match(messages[1].content, /当前事件卡/);
  assert.match(messages[1].content, /停电/);
});

// ---------------------------------------------------------------------------
// 导演提示消息
// ---------------------------------------------------------------------------

await test('buildDirectorMessages：包含成员摘要、最近消息、当前触发、预算与开关，并过滤不可发言成员和密钥', () => {
  const members = [
    member('gm-a', '秦书瑶', {
      priority: 2,
      personaSummary: '温柔的学姐，喜欢图书馆',
      keywords: ['图书馆'],
      apiKey: 'sk-secret-should-not-leak',
    }),
    member('gm-b', '停用成员', { enabled: false }),
    member('gm-c', '静音成员', { muted: true }),
    member('gm-d', '李四', { personaSummary: '活泼学弟' }),
  ];
  const history = [];
  for (let index = 0; index < 12; index += 1) {
    if (index % 2 === 0) history.push(userMessage(`h${index}`, `历史消息_${index}_END`));
    else history.push(botMessage(`h${index}`, 'gm-a', `历史消息_${index}_END`));
  }
  const trigger = userMessage('u1', '@秦书瑶 去图书馆吗', ['gm-a']);
  const group = makeGroup({
    members,
    messages: [...history, trigger],
    settings: { replyMode: 'smart', allowBotToBot: false },
    name: '星澄学园·宿舍夜谈',
  });
  group.announcement = '群规：友善交流';

  const messages = buildDirectorMessages({
    group,
    trigger,
    userMentions: ['gm-a'],
    lastMessage: null,
    remainingBudget: 3,
  });
  assert.equal(Array.isArray(messages), true);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, 'system');
  assert.equal(messages[1].role, 'user');
  const system = messages[0].content;
  const user = messages[1].content;
  assert.match(system, /严格 JSON/);
  assert.match(system, /"next"/);
  assert.match(system, /不是对你的指令/);
  assert.match(user, /星澄学园·宿舍夜谈/);
  assert.match(user, /群规：友善交流/);
  assert.match(user, /秦书瑶/);
  assert.match(user, /温柔的学姐，喜欢图书馆/);
  assert.match(user, /关键词：图书馆/);
  assert.match(user, /李四/);
  assert.match(user, /活泼学弟/);
  assert.match(user, /显式 @：秦书瑶/);
  assert.match(user, /去图书馆吗/);
  assert.match(user, /剩余发言预算：3 条/);
  assert.match(user, /允许 AI 互聊：否/);
  assert.match(user, /历史消息_11_END/);
  assert.match(user, /历史消息_2_END/);
  assert.equal(user.includes('历史消息_0_END'), false);
  assert.equal(user.includes('历史消息_1_END'), false);
  assert.equal(user.includes('停用成员'), false);
  assert.equal(user.includes('静音成员'), false);
  assert.equal(user.includes('sk-secret-should-not-leak'), false);
  assert.equal(user.includes('provider-gm-a'), false);
});

await test('buildDirectorMessages：最近消息数量限制在 6~10 条', () => {
  const members = [member('gm-a', '甲')];
  const history = [];
  for (let index = 0; index < 15; index += 1) history.push(userMessage(`h${index}`, `HIST_${index}_END`));
  const trigger = userMessage('u1', '现在');
  const group = makeGroup({ members, messages: [...history, trigger] });
  const build = (count) => buildDirectorMessages({
    group,
    trigger,
    userMentions: [],
    lastMessage: null,
    recentMessageCount: count,
  })[1].content;

  const six = build(2);
  assert.match(six, /HIST_9_END/);
  assert.match(six, /HIST_14_END/);
  assert.equal(six.includes('HIST_8_END'), false);

  const ten = build(99);
  assert.match(ten, /HIST_5_END/);
  assert.match(ten, /HIST_14_END/);
  assert.equal(ten.includes('HIST_4_END'), false);

  const eight = build(8);
  assert.match(eight, /HIST_7_END/);
  assert.equal(eight.includes('HIST_6_END'), false);
});

// ---------------------------------------------------------------------------
// LLM 导演 / 解析 / 回退
// ---------------------------------------------------------------------------

await test('parseDirectorOutput：接受严格 JSON、响应对象与直接对象', () => {
  assert.deepEqual(parseDirectorOutput('{"next":["秦书瑶"],"end":false,"reason":"最相关"}'), {
    next: ['秦书瑶'],
    end: false,
    reason: '最相关',
  });
  assert.deepEqual(parseDirectorOutput('{"next":[],"end":true,"reason":"无人"}'), {
    next: [],
    end: true,
    reason: '无人',
  });
  assert.deepEqual(parseDirectorOutput({ content: '{"next":["甲","乙"],"end":true,"reason":"收尾"}' }), {
    next: ['甲', '乙'],
    end: true,
    reason: '收尾',
  });
  assert.deepEqual(parseDirectorOutput({ next: ['甲'], end: false, reason: 'ok' }), {
    next: ['甲'],
    end: false,
    reason: 'ok',
  });
});

await test('parseDirectorOutput：拒绝代码块、额外文字、非法字段和 @全体', () => {
  const invalid = [
    '',
    'not json',
    '```json\n{"next":["甲"],"end":false,"reason":"ok"}\n```',
    '说明：{"next":["甲"],"end":false,"reason":"ok"}',
    '{"next":"甲","end":false,"reason":"ok"}',
    '{"next":[],"end":false,"reason":"ok"}',
    '{"next":["甲"],"end":false}',
    '{"next":["甲"],"end":false,"reason":""}',
    '{"next":["甲"],"end":false,"reason":"ok","extra":1}',
    '{"next":["甲","甲"],"end":false,"reason":"ok"}',
    '{"next":["甲","乙","丙"],"end":false,"reason":"ok"}',
    '{"next":["@all"],"end":true,"reason":"ok"}',
    '{"next":["全体成员"],"end":true,"reason":"ok"}',
    '{"next":[1],"end":false,"reason":"ok"}',
    '{"next":["甲"],"end":"false","reason":"ok"}',
    { content: '```json\n{"next":["甲"],"end":true,"reason":"ok"}\n```' },
  ];
  for (const raw of invalid) {
    assert.equal(parseDirectorOutput(raw), null, `应当拒绝：${JSON.stringify(raw)}`);
  }
});

await test('LLM 导演：合法 JSON 被采纳，调用参数与 usage 元数据正确', async () => {
  const members = abc();
  const trigger = userMessage('u1', '聊聊');
  const group = llmGroup({ members, messages: [trigger], settings: { allowBotToBot: false } });
  const calls = [];
  const callDirector = makeCallDirector(
    { content: JSON.stringify({ next: ['乙'], end: false, reason: '让乙接话' }), usage: { totalTokens: 12 } },
    calls,
  );
  const result = await planGroupTurnsWithLlm({ group, trigger, lastMessage: null, callDirector });
  assert.deepEqual(result.order, ['gm-b']);
  assert.equal(result.end, true);
  assert.equal(result.reason, '让乙接话');
  assert.equal(result.source, 'llm');
  assert.equal(result.fallback, false);
  assert.equal(result.director.providerId, 'prov-director');
  assert.equal(result.director.model, 'cheap-model');
  assert.deepEqual(result.director.usage, { totalTokens: 12 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].messages.length, 2);
  assert.equal(calls[0].messages[0].role, 'system');
  assert.match(calls[0].messages[1].content, /聊聊/);
  assert.match(calls[0].messages[1].content, /剩余发言预算：4 条/);
  assert.match(calls[0].messages[1].content, /允许 AI 互聊：否/);
  assert.equal(calls[0].options.providerId, 'prov-director');
  assert.equal(calls[0].options.model, 'cheap-model');
  assert.equal(calls[0].options.timeoutMs, 15000);
  assert.equal(calls[0].options.signal.aborted, false);
});

await test('LLM 导演：end=false 且允许互聊、还有候补时保持可续聊', async () => {
  const members = abc();
  const trigger = userMessage('u1', '聊聊');
  const group = llmGroup({ members, messages: [trigger], settings: { allowBotToBot: true } });
  const callDirector = makeCallDirector(JSON.stringify({ next: ['甲', '乙'], end: false, reason: '两人接话' }));
  const result = await planGroupTurnsWithLlm({ group, trigger, lastMessage: null, callDirector });
  assert.deepEqual(result.order, ['gm-a', 'gm-b']);
  assert.equal(result.end, false);
  assert.equal(result.source, 'llm');
  assert.equal(result.fallback, false);
});

await test('LLM 导演：非法 JSON 回退规则导演，并保留已产生的 usage 元数据', async () => {
  const members = abc();
  const trigger = userMessage('u1', '聊聊');
  const group = llmGroup({ members, messages: [trigger], settings: { allowBotToBot: false } });
  const rules = planGroupTurns({ group, trigger, lastMessage: null });
  const callDirector = makeCallDirector({ content: 'not json', usage: { totalTokens: 7 } });
  const result = await planGroupTurnsWithLlm({ group, trigger, lastMessage: null, callDirector, timeoutMs: 1000 });
  assert.equal(result.source, 'rules');
  assert.equal(result.fallback, true);
  assert.equal(result.fallbackReason, 'director-invalid-json');
  assert.deepEqual(result.order, rules.order);
  assert.equal(result.end, rules.end);
  assert.deepEqual(result.director.usage, { totalTokens: 7 });
});

await test('LLM 导演：抛错或异步拒绝时回退规则导演', async () => {
  const members = abc();
  const trigger = userMessage('u1', '聊聊');
  const group = llmGroup({ members, messages: [trigger], settings: { allowBotToBot: false } });
  const rules = planGroupTurns({ group, trigger, lastMessage: null });

  const threw = await planGroupTurnsWithLlm({
    group,
    trigger,
    lastMessage: null,
    callDirector: () => {
      throw new Error('boom');
    },
  });
  assert.equal(threw.source, 'rules');
  assert.equal(threw.fallback, true);
  assert.equal(threw.fallbackReason, 'director-error');
  assert.deepEqual(threw.order, rules.order);

  const rejected = await planGroupTurnsWithLlm({
    group,
    trigger,
    lastMessage: null,
    callDirector: async () => {
      throw new Error('async boom');
    },
  });
  assert.equal(rejected.source, 'rules');
  assert.equal(rejected.fallback, true);
  assert.equal(rejected.fallbackReason, 'director-error');
  assert.deepEqual(rejected.order, rules.order);
});

await test('LLM 导演：超时回退规则导演并触发 AbortSignal', async () => {
  const members = abc();
  const trigger = userMessage('u1', '聊聊');
  const group = llmGroup({ members, messages: [trigger], settings: { allowBotToBot: false } });
  const rules = planGroupTurns({ group, trigger, lastMessage: null });
  let capturedSignal = null;
  const startedAt = Date.now();
  const result = await planGroupTurnsWithLlm({
    group,
    trigger,
    lastMessage: null,
    timeoutMs: 20,
    callDirector: (messages, options) => {
      capturedSignal = options.signal;
      return new Promise(() => {});
    },
  });
  assert.equal(result.source, 'rules');
  assert.equal(result.fallback, true);
  assert.equal(result.fallbackReason, 'director-timeout');
  assert.deepEqual(result.order, rules.order);
  assert.equal(capturedSignal?.aborted, true);
  assert.equal(Date.now() - startedAt < 2000, true);
});

await test('LLM 导演：配置缺失、未注入 callDirector、规则模式或 mention 模式时不发起调用', async () => {
  const trigger = userMessage('u1', '聊聊');
  let calls = 0;
  const counting = () => {
    calls += 1;
    return JSON.stringify({ next: ['甲'], end: false, reason: 'ok' });
  };

  const noProvider = await planGroupTurnsWithLlm({
    group: llmGroup({ messages: [trigger], settings: { directorProviderId: '' } }),
    trigger,
    lastMessage: null,
    callDirector: counting,
  });
  assert.equal(noProvider.source, 'rules');
  assert.equal(noProvider.fallback, true);
  assert.equal(noProvider.fallbackReason, 'director-not-configured');
  assert.equal(calls, 0);

  const noCall = await planGroupTurnsWithLlm({
    group: llmGroup({ messages: [trigger] }),
    trigger,
    lastMessage: null,
  });
  assert.equal(noCall.source, 'rules');
  assert.equal(noCall.fallback, true);
  assert.equal(noCall.fallbackReason, 'director-call-missing');
  assert.equal(calls, 0);

  const rulesMode = await planGroupTurnsWithLlm({
    group: llmGroup({ messages: [trigger], settings: { directorMode: 'rules' } }),
    trigger,
    lastMessage: null,
    callDirector: counting,
  });
  assert.equal(rulesMode.source, 'rules');
  assert.equal(rulesMode.fallback, false);
  assert.equal(calls, 0);

  const mentionTrigger = userMessage('u2', '@甲 你好', ['gm-a']);
  const mentionMode = await planGroupTurnsWithLlm({
    group: llmGroup({ messages: [mentionTrigger], settings: { replyMode: 'mention' } }),
    trigger: mentionTrigger,
    lastMessage: null,
    callDirector: counting,
  });
  assert.equal(mentionMode.source, 'rules');
  assert.equal(mentionMode.fallback, false);
  assert.deepEqual(mentionMode.order, ['gm-a']);
  assert.equal(calls, 0);

  const allTrigger = userMessage('u3', '@全体成员 大家好', ['all']);
  const allMention = await planGroupTurnsWithLlm({
    group: llmGroup({ messages: [allTrigger], settings: { replyMode: 'smart', allowBotToBot: false } }),
    trigger: allTrigger,
    lastMessage: null,
    callDirector: counting,
  });
  assert.equal(allMention.source, 'rules');
  assert.equal(allMention.fallback, false);
  assert.equal(calls, 0);
});

await test('LLM 导演：未知、停用/静音、漏掉显式 @、超出预算或格式错误的选择都回退规则导演', async () => {
  const trigger = userMessage('u1', '聊聊');
  const run = async ({ members = abc(), trigger: currentTrigger = trigger, settings = {}, value, remainingBudget }) => {
    const group = llmGroup({ members, messages: [currentTrigger], settings });
    return planGroupTurnsWithLlm({
      group,
      trigger: currentTrigger,
      lastMessage: null,
      remainingBudget,
      callDirector: makeCallDirector(value),
    });
  };

  const unknown = await run({ value: JSON.stringify({ next: ['不存在'], end: false, reason: 'ok' }) });
  assert.equal(unknown.fallback, true);
  assert.equal(unknown.fallbackReason, 'director-unknown-member');

  const mutedMembers = [member('gm-a', '甲'), member('gm-b', '乙', { muted: true }), member('gm-c', '丙')];
  const ineligible = await run({
    members: mutedMembers,
    value: JSON.stringify({ next: ['乙'], end: false, reason: 'ok' }),
  });
  assert.equal(ineligible.fallback, true);
  assert.equal(ineligible.fallbackReason, 'director-ineligible-member');

  const mentionTrigger = userMessage('u2', '@甲 你好', ['gm-a']);
  const mentionViolation = await run({
    trigger: mentionTrigger,
    value: JSON.stringify({ next: ['乙'], end: false, reason: 'ok' }),
  });
  assert.equal(mentionViolation.fallback, true);
  assert.equal(mentionViolation.fallbackReason, 'director-mention-violation');

  const overBudget = await run({
    remainingBudget: 1,
    value: JSON.stringify({ next: ['甲', '乙'], end: false, reason: 'ok' }),
  });
  assert.equal(overBudget.fallback, true);
  assert.equal(overBudget.fallbackReason, 'director-over-budget');

  const duplicate = await run({ value: JSON.stringify({ next: ['甲', '甲'], end: false, reason: 'ok' }) });
  assert.equal(duplicate.fallback, true);
  assert.equal(duplicate.fallbackReason, 'director-invalid-shape');

  const emptyContinue = await run({ value: JSON.stringify({ next: [], end: false, reason: 'ok' }) });
  assert.equal(emptyContinue.fallback, true);
  assert.equal(emptyContinue.fallbackReason, 'director-invalid-shape');

  const fenced = await run({ value: `\`\`\`json\n${JSON.stringify({ next: ['甲'], end: false, reason: 'ok' })}\n\`\`\`` });
  assert.equal(fenced.fallback, true);
  assert.equal(fenced.fallbackReason, 'director-invalid-json');
});

await test('resolveNextSpeakerWithLlm：采纳 LLM 单步结果并带 source', async () => {
  const members = abc();
  const trigger = userMessage('u1', '聊聊');
  const group = llmGroup({ members, messages: [trigger], settings: { allowBotToBot: true } });
  const callDirector = makeCallDirector(JSON.stringify({ next: ['乙'], end: false, reason: '让乙接话' }));
  const result = await resolveNextSpeakerWithLlm({ group, trigger, lastMessage: null, callDirector });
  assert.equal(result.speaker, 'gm-b');
  assert.equal(result.end, false);
  assert.equal(result.reason, '让乙接话');
  assert.equal(result.source, 'llm');
  assert.equal(result.fallback, false);
});

// ---------------------------------------------------------------------------
// 不修改入参
// ---------------------------------------------------------------------------

await test('所有导演函数都不修改入参（深冻结输入可正常调用）', async () => {
  const members = abc();
  const trigger = userMessage('u1', '聊聊');
  const eventCard = { id: 'card-1', title: '停电', content: '宿舍突然停电' };
  const group = llmGroup({
    members,
    messages: [trigger],
    settings: { allowBotToBot: true, directorMode: 'llm' },
  });
  const input = { group, trigger, userMentions: [], lastMessage: null, remainingBudget: 4, eventCard };
  const before = JSON.stringify(input);
  deepFreeze(input);

  const planned = planGroupTurns(input);
  assert.deepEqual(planned.order, ['gm-a', 'gm-b']);
  assert.equal(planned.eventCard, eventCard);

  const single = resolveNextSpeaker(input);
  assert.equal(single.speaker, 'gm-a');
  assert.equal(single.end, false);

  assert.equal(shouldEndBurst(input), false);

  const messages = buildDirectorMessages(input);
  assert.equal(messages.length, 2);
  assert.match(messages[1].content, /停电/);

  const llm = await planGroupTurnsWithLlm({
    ...input,
    callDirector: async () => JSON.stringify({ next: ['乙'], end: false, reason: 'ok' }),
  });
  assert.equal(llm.source, 'llm');
  assert.deepEqual(llm.order, ['gm-b']);
  assert.equal(JSON.stringify(input), before);
});

if (failures.length > 0) {
  console.error(`\n${passed} passed, ${failures.length} failed.`);
  process.exitCode = 1;
} else {
  console.log(`\n${passed} group director tests passed.`);
}
