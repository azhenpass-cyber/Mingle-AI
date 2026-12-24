import assert from 'node:assert/strict';
import { runGroupBurst, cancelGroupBurst, stopGroup, resolveMemberProvider, runPrivateMessage } from '../src/groupRunner.js';
import { GROUP_CHAT_PRESET_ID } from '../src/groupPreset.js';
import { estimateMessagesTokens } from '../src/promptBudget.js';
import { estimateTokens } from '../src/tokenEstimate.js';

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

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function waitFor(predicate, timeoutMs = 1500) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('waitFor 超时');
}

const baseMembers = [
  { id: 'm1', name: '甲', personaId: 'p1', providerId: 'prov1', model: 'model-m1', enabled: true, muted: false },
  { id: 'm2', name: '乙', personaId: 'p2', providerId: 'prov2', model: 'model-m2', enabled: true, muted: false },
  { id: 'm3', name: '丙', personaId: 'p3', providerId: 'prov3', model: 'model-m3', enabled: true, muted: false },
];

const baseSettings = {
  replyMode: 'smart',
  allowBotToBot: true,
  maxConsecutiveBotTurns: 4,
  maxTurnsPerBurst: 6,
  directorMode: 'rules',
  contextMessages: 30,
};

function makeGroup({ members = baseMembers, messages = [], settings = {}, ...rest } = {}) {
  return {
    id: 'group-test',
    name: '测试群',
    owner: 'user',
    members: members.map((member) => ({ enabled: true, muted: false, ...member })),
    messages: messages.map((message) => ({ ...message })),
    settings: { ...baseSettings, ...settings },
    usage: { turns: 0, promptTokens: 0, completionTokens: 0, estimatedCost: 0, byMember: {} },
    ...rest,
  };
}

const userMessage = (content = '大家好', id = 'user-1') => ({
  id,
  senderType: 'user',
  senderId: 'user',
  senderName: '群主',
  content,
  mentions: [],
  replyTo: '',
  images: [],
  status: 'done',
  error: '',
  turnIndex: 0,
  requestId: '',
  meta: {},
  createdAt: '2026-12-24T00:00:00.000Z',
});

function withUser(group, content = '大家好', id = 'user-1') {
  return { ...group, messages: [userMessage(content, id), ...group.messages] };
}

function makeState(overrides = {}) {
  return {
    providers: [
      { id: 'prov1', name: '接口一', type: 'chat', kind: 'openai', model: 'provider-model-1' },
      { id: 'prov2', name: '接口二', type: 'chat', kind: 'openai', model: 'provider-model-2' },
      { id: 'prov3', name: '备用接口', type: 'chat', kind: 'openai', model: 'fallback-model' },
      { id: 'img1', name: '生图接口', type: 'image', kind: 'openai-image', model: 'image-model' },
    ],
    personas: [
      { id: 'p1', name: '甲角色', systemPrompt: '甲是学生' },
      { id: 'p2', name: '乙角色', systemPrompt: '乙是老师' },
      { id: 'p3', name: '丙角色', systemPrompt: '丙是管理员' },
    ],
    presets: [],
    worldBooks: [],
    appearanceArchives: {},
    settings: { userName: '群主', userDescription: '', defaultPresetId: 'preset-default', temperature: 0.65, maxTokens: 1234 },
    sessions: [{ id: 'single-session', messages: [{ id: 'single-m1', role: 'user', content: '单聊内容' }] }],
    ...overrides,
  };
}

function createMockClient(script) {
  const client = {
    listeners: new Set(),
    starts: [],
    cancels: [],
    controls: new Map(),
    onChatEvent(handler) { client.listeners.add(handler); },
    offChatEvent(handler) { client.listeners.delete(handler); },
    emit(payload) { for (const handler of [...client.listeners]) handler(payload); },
    cancelChat(requestId) {
      client.cancels.push(requestId);
      const control = client.controls.get(requestId);
      if (control) control.abort();
    },
    startChat(requestId, provider, messages, options) {
      const record = { requestId, provider, messages, options };
      const index = client.starts.length;
      client.starts.push(record);
      const spec = script({ requestId, provider, messages, options, index, client }) || {};
      if (spec.manual) {
        return new Promise((resolve) => {
          const control = {
            abort() {
              client.emit({ requestId, type: 'aborted' });
              resolve({ ok: false, cancelled: true });
            },
            emit(payload) { client.emit({ requestId, ...payload }); },
            delta(delta, reasoningDelta) {
              client.emit({ requestId, type: 'delta', delta, ...(reasoningDelta ? { reasoningDelta } : {}) });
            },
            done(content, extra = {}) { client.emit({ requestId, type: 'done', content, ...extra }); resolve({ ok: true }); },
            fail(message) { client.emit({ requestId, type: 'error', message }); resolve({ ok: false, error: message }); },
          };
          client.controls.set(requestId, control);
          for (const delta of spec.deltas || []) control.delta(delta);
        });
      }
      if (spec.stray) client.emit({ requestId: 'not-my-request', type: 'delta', delta: spec.stray });
      if (spec.strayDone) client.emit({ requestId: 'not-my-request', type: 'done', content: spec.strayDone });
      if (spec.throwError) return Promise.reject(new Error(spec.throwError));
      if (spec.error) {
        client.emit({ requestId, type: 'error', message: spec.error });
        return Promise.resolve({ ok: false, error: spec.error });
      }
      const chunks = Array.isArray(spec.deltas) ? spec.deltas : [];
      for (const chunk of chunks) client.emit({ requestId, type: 'delta', delta: chunk });
      const content = typeof spec.content === 'string' ? spec.content : chunks.join('');
      const extra = {};
      if (spec.finishReason) extra.finishReason = spec.finishReason;
      if (spec.usage) extra.usage = spec.usage;
      client.emit({ requestId, type: 'done', content, ...extra });
      return Promise.resolve({ ok: true, ...(spec.resultUsage ? { usage: spec.resultUsage } : {}) });
    },
  };
  return client;
}

function makeDeps({ plans = [], planScript, buildScript } = {}) {
  const planQueue = Array.isArray(plans) ? plans.slice() : [];
  const planCalls = [];
  const buildCalls = [];
  let planIndex = 0;
  const deps = {
    planTurns(input) {
      planCalls.push(input);
      const index = planIndex;
      planIndex += 1;
      if (planScript) return planScript(input, index, planCalls);
      if (planQueue.length) return planQueue.shift();
      return { order: [], end: true, reason: '没有更多成员' };
    },
    buildMessages(input) {
      buildCalls.push(input);
      if (buildScript) return buildScript(input, buildCalls.length - 1, buildCalls);
      return [
        { role: 'system', content: `你是${input.member.name}。` },
        { role: 'user', content: input.transcript.map((message) => `${message.senderName}:${message.content}`).join('\n') || '（空）' },
      ];
    },
    nextTurnBudget(group) {
      return Math.min(group.settings?.maxConsecutiveBotTurns ?? 4, group.settings?.maxTurnsPerBurst ?? 6);
    },
    planCalls,
    buildCalls,
  };
  return deps;
}

async function executeBurst({
  group, state, client, deps, trigger,
  signal, onlyMemberId, failedMessageId, eventTimeoutMs = 20,
}) {
  const updates = [];
  const result = await runGroupBurst({
    group,
    state,
    chatClient: client,
    triggerMessage: trigger,
    signal,
    onlyMemberId,
    failedMessageId,
    eventTimeoutMs,
    onUpdate: (nextGroup, event) => updates.push({ group: nextGroup, event }),
    planTurns: deps.planTurns,
    buildMessages: deps.buildMessages,
    nextTurnBudget: deps.nextTurnBudget,
  });
  return { result, updates };
}

const botMessages = (group) => group.messages.filter((message) => message.senderType === 'bot');
const systemMessages = (group) => group.messages.filter((message) => message.senderType === 'system');

// ---------------------------------------------------------------------------
// 1. 接口解析
// ---------------------------------------------------------------------------
await test('resolveMemberProvider：主接口、model 覆盖、备用、缺失、忽略图片接口', () => {
  const state = makeState();
  const primary = resolveMemberProvider({
    id: 'm1', name: '甲', providerId: 'prov1', model: '自定义模型', fallbackProviderId: 'prov3', fallbackModel: '备用模型',
  }, state);
  assert.equal(primary.provider.id, 'prov1');
  assert.equal(primary.model, '自定义模型');
  assert.equal(primary.usedFallback, false);
  assert.equal(primary.hasFallback, true);
  assert.equal(primary.fallbackProvider.id, 'prov3');
  assert.equal(primary.fallbackProviderId, 'prov3');
  assert.equal(primary.fallbackModel, '备用模型');
  assert.equal(primary.error, '');

  const onlyFallback = resolveMemberProvider({ id: 'm2', name: '乙', providerId: 'missing', fallbackProviderId: 'prov3' }, state);
  assert.equal(onlyFallback.provider.id, 'prov3');
  assert.equal(onlyFallback.model, 'fallback-model');
  assert.equal(onlyFallback.usedFallback, true);
  assert.equal(onlyFallback.hasFallback, false);
  assert.equal(onlyFallback.error, '');

  const noProvider = resolveMemberProvider({ id: 'm3', name: '丙' }, state);
  assert.equal(noProvider.provider, null);
  assert.match(noProvider.error, /未配置聊天接口/);

  const missing = resolveMemberProvider({ id: 'm4', name: '丁', providerId: 'missing' }, state);
  assert.equal(missing.provider, null);
  assert.match(missing.error, /不存在或不可用/);

  const image = resolveMemberProvider({ id: 'm5', name: '戊', providerId: 'img1' }, state);
  assert.equal(image.provider, null);
});

// ---------------------------------------------------------------------------
// 2. 顺序执行 / 流式 / 事件 / 监听清理
// ---------------------------------------------------------------------------
await test('3 个成员按导演顺序逐个调用，不同接口/模型，流式更新并清理监听', async () => {
  const state = makeState();
  const group = withUser(makeGroup());
  const trigger = group.messages[0];
  const client = createMockClient(({ provider }) => ({ deltas: [`${provider.id}-1`, `${provider.id}-2`] }));
  const deps = makeDeps({ plans: [{ order: ['m1', 'm2', 'm3'], end: true, reason: '顺序测试' }] });
  const { result, updates } = await executeBurst({ group, state, client, deps, trigger });

  assert.deepEqual(client.starts.map((start) => start.provider.id), ['prov1', 'prov2', 'prov3']);
  assert.deepEqual(client.starts.map((start) => start.options.model), ['model-m1', 'model-m2', 'model-m3']);
  assert.equal(new Set(client.starts.map((start) => start.requestId)).size, 3);
  assert.equal(client.starts.every((start) => start.requestId.startsWith('grp-')), true);
  assert.equal(client.listeners.size, 0);
  assert.equal(client.cancels.length, 0);

  const bots = botMessages(result.group);
  assert.deepEqual(bots.map((message) => message.senderId), ['m1', 'm2', 'm3']);
  assert.deepEqual(bots.map((message) => message.status), ['done', 'done', 'done']);
  assert.deepEqual(bots.map((message) => message.content), ['prov1-1prov1-2', 'prov2-1prov2-2', 'prov3-1prov3-2']);
  assert.equal(new Set(bots.map((message) => message.id)).size, 3);
  assert.equal(result.replies, 3);
  assert.equal(result.turns, 3);
  assert.equal(result.stopReason, 'director-end');
  assert.equal(result.stopped, false);

  // T42：正常导演结束不再追加例行“本轮 AI 对话结束”系统消息，最后一条是成员回复。
  const last = result.group.messages.at(-1);
  assert.equal(last.senderType, 'bot');
  assert.equal(last.senderId, 'm3');
  assert.equal(result.group.messages.some((message) => message.senderType === 'system'), false);

  const types = updates.map((update) => update.event.type);
  for (const type of ['burst-start', 'member-start', 'delta', 'member-done', 'burst-end']) {
    assert.ok(types.includes(type), `缺少事件 ${type}`);
  }
  assert.equal(types.includes('system'), false, '正常结束不应发布 system 事件');
  assert.equal(updates.filter((update) => update.event.type === 'member-start').every((update) => Boolean(update.event.memberName)), true);
  assert.equal(updates.filter((update) => update.event.type === 'member-done').length, 3);
  const deltaUpdate = updates.find((update) => update.event.type === 'delta');
  assert.equal(deltaUpdate.group.messages.some((message) => message.id === 'user-1'), true);
  assert.equal(deltaUpdate.group.messages.find((message) => message.senderId === 'm1').status, 'streaming');
  assert.equal(deltaUpdate.event.memberId, 'm1');
  assert.equal(deltaUpdate.event.memberName, '甲');
});

await test('后一个成员能看到前面成员的回复（每轮重新取 transcript）', async () => {
  const state = makeState();
  const group = withUser(makeGroup());
  const trigger = group.messages[0];
  const client = createMockClient(({ provider }) => ({
    content: provider.id === 'prov1' ? '甲先说的话' : '乙接着说的话',
  }));
  const deps = makeDeps({ plans: [{ order: ['m1', 'm2'], end: true }] });
  await executeBurst({ group, state, client, deps, trigger });

  assert.equal(deps.buildCalls.length, 2);
  const first = deps.buildCalls[0];
  const second = deps.buildCalls[1];
  assert.equal(first.transcript.some((message) => message.senderType === 'bot'), false);
  const prior = second.transcript.find((message) => message.senderType === 'bot');
  assert.ok(prior);
  assert.equal(prior.senderId, 'm1');
  assert.equal(prior.content, '甲先说的话');
  assert.equal(prior.status, 'done');
  assert.equal(second.group.messages.some((message) => message.senderId === 'm1' && message.content === '甲先说的话'), true);
  assert.deepEqual(second.transcript.map((message) => message.senderType), ['user', 'bot']);
});

await test('requestId 唯一，且忽略其他 requestId 的事件（不串台）', async () => {
  const state = makeState();
  const group = withUser(makeGroup());
  const client = createMockClient(() => ({ stray: '不该出现', strayDone: '串台结束', deltas: ['正常', '内容'] }));
  const deps = makeDeps({ plans: [{ order: ['m1'], end: true }] });
  const { result } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });

  const bot = botMessages(result.group)[0];
  assert.equal(bot.content, '正常内容');
  assert.equal(bot.status, 'done');
  assert.equal(result.replies, 1);
  assert.equal(client.listeners.size, 0);
});

// ---------------------------------------------------------------------------
// 3. 失败隔离 / 备用接口 / 无 provider
// ---------------------------------------------------------------------------
await test('单个成员失败标记 error，不影响后续成员继续', async () => {
  const state = makeState();
  const group = withUser(makeGroup());
  const client = createMockClient(({ provider }) => (
    provider.id === 'prov2' ? { error: '接口二异常' } : { deltas: [`${provider.id}好`] }
  ));
  const deps = makeDeps({ plans: [{ order: ['m1', 'm2', 'm3'], end: true }] });
  const { result } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });

  assert.equal(client.starts.length, 3);
  const bots = botMessages(result.group);
  assert.equal(bots[1].status, 'error');
  assert.equal(bots[1].error, '接口二异常');
  assert.equal(bots[0].status, 'done');
  assert.equal(bots[2].status, 'done');
  assert.equal(result.failed, 1);
  assert.equal(result.replies, 2);
  assert.equal(result.turns, 3);
  assert.equal(result.group.messages.at(-1).senderType, 'bot');
  assert.equal(result.group.messages.at(-1).senderId, 'm3');
  assert.equal(result.group.messages.some((message) => message.senderType === 'system'), false);
});

await test('主接口失败后用 fallbackProviderId/fallbackModel 重试一次并成功', async () => {
  const state = makeState();
  const members = baseMembers.map((member) => (member.id === 'm1'
    ? { ...member, fallbackProviderId: 'prov3', fallbackModel: 'model-fb' }
    : member));
  const group = withUser(makeGroup({ members }));
  const client = createMockClient(({ provider }) => (
    provider.id === 'prov1' ? { error: '主接口失败' } : { deltas: ['备用', '回复'] }
  ));
  const deps = makeDeps({ plans: [{ order: ['m1'], end: true }] });
  const { result, updates } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });

  assert.deepEqual(client.starts.map((start) => start.provider.id), ['prov1', 'prov3']);
  assert.deepEqual(client.starts.map((start) => start.options.model), ['model-m1', 'model-fb']);
  assert.notEqual(client.starts[0].requestId, client.starts[1].requestId);
  const bot = botMessages(result.group)[0];
  assert.equal(bot.status, 'done');
  assert.equal(bot.content, '备用回复');
  assert.equal(bot.meta.fallback, true);
  assert.equal(bot.meta.attempt, 2);
  assert.equal(bot.error, '');
  assert.equal(result.failed, 0);
  assert.equal(result.replies, 1);
  assert.equal(result.turns, 1);
  assert.equal(result.usage.byMember.m1.turns, 1);
  const errorEvents = updates.filter((update) => update.event.type === 'member-error');
  assert.equal(errorEvents.length, 1);
  assert.equal(errorEvents[0].event.willRetry, true);
  assert.equal(errorEvents[0].event.final, false);
  const doneEvent = updates.find((update) => update.event.type === 'member-done');
  assert.equal(doneEvent.event.fallback, true);
});

await test('备用接口也失败则跳过，继续后面的成员', async () => {
  const state = makeState();
  const members = baseMembers.map((member) => (member.id === 'm1'
    ? { ...member, fallbackProviderId: 'prov3', fallbackModel: 'model-fb' }
    : member));
  const group = withUser(makeGroup({ members }));
  const client = createMockClient(({ provider }) => {
    if (provider.id === 'prov1') return { error: '主接口失败' };
    if (provider.id === 'prov3') return { error: '备用接口也失败' };
    return { deltas: ['乙正常'] };
  });
  const deps = makeDeps({ plans: [{ order: ['m1', 'm2'], end: true }] });
  const { result, updates } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });

  assert.deepEqual(client.starts.map((start) => start.provider.id), ['prov1', 'prov3', 'prov2']);
  const bots = botMessages(result.group);
  assert.equal(bots[0].status, 'error');
  assert.equal(bots[0].error, '备用接口也失败');
  assert.equal(bots[0].meta.attempt, 2);
  assert.equal(bots[1].status, 'done');
  assert.equal(bots[1].content, '乙正常');
  assert.equal(result.failed, 1);
  assert.equal(result.replies, 1);
  assert.equal(result.turns, 2);
  const finalErrors = updates.filter((update) => update.event.type === 'member-error' && update.event.final === true);
  assert.equal(finalErrors.length, 1);
});

await test('成员没有可用 provider 时不崩，写 error 消息并继续下一位', async () => {
  const state = makeState();
  const members = baseMembers.map((member) => (member.id === 'm1'
    ? { ...member, providerId: 'missing-provider', fallbackProviderId: '' }
    : member));
  const group = withUser(makeGroup({ members }));
  const client = createMockClient(() => ({ deltas: ['乙回复'] }));
  const deps = makeDeps({ plans: [{ order: ['m1', 'm2'], end: true }] });
  const { result, updates } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });

  assert.equal(client.starts.length, 1);
  assert.equal(client.starts[0].provider.id, 'prov2');
  const bots = botMessages(result.group);
  assert.equal(bots[0].status, 'error');
  assert.match(bots[0].error, /不存在或不可用/);
  assert.equal(bots[1].status, 'done');
  assert.equal(bots[1].content, '乙回复');
  assert.equal(result.failed, 1);
  assert.equal(result.replies, 1);
  assert.equal(result.turns, 2);
  assert.equal(updates.some((update) => update.event.type === 'member-error' && update.event.memberId === 'm1'), true);
});

// ---------------------------------------------------------------------------
// 4. PASS
// ---------------------------------------------------------------------------
await test('PASS 标记 skipped、不进入正文、仍消耗 turn', async () => {
  const state = makeState();
  const group = withUser(makeGroup());
  const client = createMockClient(({ provider }) => (
    provider.id === 'prov1' ? { content: 'PASS' } : { content: '乙正常回复' }
  ));
  const deps = makeDeps({ plans: [{ order: ['m1', 'm2'], end: true }] });
  const { result } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });

  const bots = botMessages(result.group);
  assert.equal(bots[0].status, 'skipped');
  assert.equal(bots[0].content, '');
  assert.equal(bots[0].error, '');
  assert.equal(bots[0].meta.pass, true);
  assert.equal(bots[1].status, 'done');
  assert.equal(result.skipped, 1);
  assert.equal(result.replies, 1);
  assert.equal(result.turns, 2);
  assert.equal(result.group.usage.turns, 2);
  const secondBuild = deps.buildCalls[1];
  assert.equal(secondBuild.transcript.map((message) => message.content).join('|').includes('PASS'), false);
  assert.equal(secondBuild.transcript.find((message) => message.senderType === 'bot').content, '');
});

// ---------------------------------------------------------------------------
// 5. 停止 / 取消
// ---------------------------------------------------------------------------
await test('signal 停止：取消当前请求、保留已生成内容、消息 stopped、不执行后续成员', async () => {
  const state = makeState();
  const group = withUser(makeGroup());
  const client = createMockClient(({ provider }) => (
    provider.id === 'prov1' ? { manual: true, deltas: ['正在', '生成'] } : { deltas: ['后续'] }
  ));
  const deps = makeDeps({ plans: [{ order: ['m1', 'm2'], end: true }] });
  const controller = new AbortController();
  const updates = [];
  const runPromise = runGroupBurst({
    group: group,
    triggerMessage: group.messages[0],
    state,
    chatClient: client,
    planTurns: deps.planTurns,
    buildMessages: deps.buildMessages,
    nextTurnBudget: deps.nextTurnBudget,
    onUpdate: (nextGroup, event) => updates.push({ group: nextGroup, event }),
    signal: controller.signal,
    eventTimeoutMs: 20,
  });
  await waitFor(() => client.starts.length === 1 && updates.some((update) => update.event.type === 'delta'));
  const activeRequestId = client.starts[0].requestId;
  controller.abort();
  const result = await runPromise;

  assert.deepEqual(client.cancels, [activeRequestId]);
  assert.equal(client.starts.length, 1);
  assert.equal(client.listeners.size, 0);
  const m1 = result.group.messages.find((message) => message.senderId === 'm1');
  assert.equal(m1.status, 'stopped');
  assert.equal(m1.content, '正在生成');
  assert.equal(m1.error, '');
  assert.equal(m1.meta.stopped, true);
  assert.equal(m1.requestId, '');
  assert.equal(result.stopReason, 'user');
  assert.equal(result.stopped, true);
  assert.equal(result.turns, 1);
  assert.equal(result.replies, 0);
  assert.equal(result.group.messages.some((message) => message.senderId === 'm2'), false);
  const last = result.group.messages.at(-1);
  assert.equal(last.senderType, 'system');
  assert.equal(last.content, '群主停止了本轮 AI 讨论');
  const stoppedEvent = updates.find((update) => update.event.type === 'member-stopped');
  assert.ok(stoppedEvent);
  assert.equal(stoppedEvent.event.content, '正在生成');
});

await test('cancelGroupBurst(groupId) 中止当前轮并清理 requestId；stopGroup 为别名', async () => {
  const state = makeState();
  const group = withUser(makeGroup());
  const client = createMockClient(({ provider }) => (
    provider.id === 'prov1' ? { manual: true, deltas: ['半截'] } : { deltas: ['后续'] }
  ));
  const deps = makeDeps({ plans: [{ order: ['m1', 'm2'], end: true }] });
  const runPromise = runGroupBurst({
    group,
    triggerMessage: group.messages[0],
    state,
    chatClient: client,
    planTurns: deps.planTurns,
    buildMessages: deps.buildMessages,
    nextTurnBudget: deps.nextTurnBudget,
    onUpdate: () => {},
    eventTimeoutMs: 20,
  });
  await waitFor(() => client.starts.length === 1);
  const requestId = client.starts[0].requestId;
  assert.equal(cancelGroupBurst(group.id), true);
  const result = await runPromise;

  assert.deepEqual(client.cancels, [requestId]);
  assert.equal(result.stopReason, 'user');
  assert.equal(result.group.messages.find((message) => message.senderId === 'm1').status, 'stopped');
  assert.equal(result.group.messages.some((message) => message.senderId === 'm2'), false);
  assert.equal(cancelGroupBurst(group.id), false);
  assert.equal(stopGroup(group.id), false);
});

// ---------------------------------------------------------------------------
// 6. AI 互聊限制 / 轮次上限 / 导演结束
// ---------------------------------------------------------------------------
await test('allowBotToBot=false：不继续 AI 互聊，只执行用户触发的一轮', async () => {
  const state = makeState();
  const group = withUser(makeGroup({ settings: { allowBotToBot: false } }));
  const client = createMockClient(() => ({ deltas: ['回复'] }));
  const deps = makeDeps({ plans: [
    { order: ['m1'], end: false, reason: '初始' },
    { order: ['m2'], end: true, reason: '续聊' },
  ] });
  const { result } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });

  assert.equal(deps.planCalls.length, 1);
  assert.equal(client.starts.length, 1);
  assert.equal(result.replies, 1);
  assert.equal(result.stopReason, 'bot-to-bot-disabled');
  assert.equal(result.group.messages.some((message) => message.senderId === 'm2'), false);
  assert.equal(result.group.messages.at(-1).senderId, 'm1');
  assert.equal(result.group.messages.some((message) => message.senderType === 'system'), false);
});

await test('allowBotToBot=true：plan.end=false 时用刚生成的 bot 消息为 trigger 续聊', async () => {
  const state = makeState();
  const group = withUser(makeGroup());
  const client = createMockClient(({ provider }) => ({ content: `${provider.id}发言` }));
  const deps = makeDeps({ plans: [
    { order: ['m1'], end: false, reason: '初始' },
    { order: ['m2'], end: true, reason: '接话' },
  ] });
  const { result } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });

  assert.equal(deps.planCalls.length, 2);
  const secondPlan = deps.planCalls[1];
  assert.equal(secondPlan.trigger.senderType, 'bot');
  assert.equal(secondPlan.trigger.senderId, 'm1');
  assert.equal(secondPlan.trigger.content, 'prov1发言');
  assert.equal(secondPlan.lastMessage.senderType, 'user');
  assert.equal(secondPlan.remainingBudget, 3);
  assert.equal(deps.buildCalls[1].trigger.senderType, 'bot');
  assert.equal(deps.buildCalls[1].trigger.senderId, 'm1');
  assert.equal(client.starts.length, 2);
  assert.equal(result.turns, 2);
  assert.equal(result.replies, 2);
  assert.equal(result.stopReason, 'director-end');
});

await test('maxConsecutiveBotTurns 上限生效', async () => {
  const state = makeState();
  const group = withUser(makeGroup({ settings: { maxConsecutiveBotTurns: 2, maxTurnsPerBurst: 6 } }));
  const client = createMockClient(() => ({ content: '回复' }));
  const deps = makeDeps({ plans: [{ order: ['m1', 'm2', 'm3'], end: true }] });
  deps.nextTurnBudget = () => 6; // 即使预算函数返回更大值，也要被硬上限夹紧
  const { result } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });

  assert.equal(client.starts.length, 2);
  assert.equal(result.turns, 2);
  assert.equal(result.replies, 2);
  assert.equal(result.stopReason, 'limit');
  assert.equal(result.group.messages.some((message) => message.senderId === 'm3'), false);
  // T42：达到发言上限属于需要提醒的异常结束，提示不再使用“本轮 AI 对话结束”。
  const last = result.group.messages.at(-1);
  assert.equal(last.senderType, 'system');
  assert.match(last.content, /已达到发言上限/);
  assert.equal(last.content.includes('本轮 AI 对话结束'), false);
});

await test('maxTurnsPerBurst 上限生效', async () => {
  const state = makeState();
  const group = withUser(makeGroup({ settings: { maxConsecutiveBotTurns: 10, maxTurnsPerBurst: 2 } }));
  const client = createMockClient(() => ({ content: '回复' }));
  const deps = makeDeps({ plans: [{ order: ['m1', 'm2', 'm3'], end: true }] });
  deps.nextTurnBudget = () => 6;
  const { result } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });

  assert.equal(client.starts.length, 2);
  assert.equal(result.turns, 2);
  assert.equal(result.stopReason, 'limit');
  assert.equal(result.group.messages.some((message) => message.senderId === 'm3'), false);
});

await test('导演 end=true 且 order 非空：先执行完 order 后安静结束，不写例行系统消息、不再续聊', async () => {
  const state = makeState();
  const group = withUser(makeGroup());
  const client = createMockClient(() => ({ content: '回复' }));
  const deps = makeDeps({ plans: [{ order: ['m1', 'm2'], end: true, reason: '收尾' }] });
  const { result } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });

  assert.equal(deps.planCalls.length, 1);
  assert.equal(client.starts.length, 2);
  assert.equal(result.turns, 2);
  assert.equal(result.replies, 2);
  assert.equal(result.stopReason, 'director-end');
  assert.equal(systemMessages(result.group).length, 0);
  assert.equal(result.group.messages.at(-1).senderType, 'bot');
  assert.equal(result.group.messages.at(-1).senderId, 'm2');
});

await test('导演返回空 order 时提示没有可发言内容，不调用任何接口', async () => {
  const state = makeState();
  const group = withUser(makeGroup());
  const client = createMockClient(() => ({ content: '不应调用' }));
  const deps = makeDeps({ plans: [] });
  const { result } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });

  assert.equal(deps.planCalls.length, 1);
  assert.equal(client.starts.length, 0);
  assert.equal(result.turns, 0);
  assert.equal(result.stopReason, 'empty');
  assert.equal(result.group.messages.at(-1).content, '本轮没有可发言的内容。');
});

// ---------------------------------------------------------------------------
// 7. usage
// ---------------------------------------------------------------------------
await test('usage 累计 turns、字符估算，并在有真实 token 时优先用真实值', async () => {
  const state = makeState();
  const group = withUser(makeGroup());
  const client = createMockClient(({ provider }) => (
    provider.id === 'prov1'
      ? { content: 'A'.repeat(20), usage: { prompt_tokens: 100, completion_tokens: 20, total_cost: 0.01 } }
      : { content: '1234567890' }
  ));
  const deps = makeDeps({
    plans: [{ order: ['m1', 'm2'], end: true }],
    buildScript: () => [{ role: 'system', content: '12345678' }],
  });
  const { result } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });

  const usage = result.group.usage;
  assert.equal(usage.turns, 2);
  // T39：拿不到真实 usage 时按统一估算（8 个 ASCII 字符 → 2 + 每条消息 4 开销 = 6 tokens）。
  assert.equal(usage.promptTokens, 106); // 100 真实 + 6 估算
  assert.equal(usage.completionTokens, 23); // 20 真实 + 10 ASCII / 4 = 3 估算
  assert.equal(usage.estimatedPromptChars, 16); // 8 * 2 次请求
  assert.equal(usage.estimatedCompletionChars, 30); // 20 + 10
  assert.equal(usage.estimatedCost, 0.01);
  assert.equal(usage.promptTokensEstimated, true, '含估算的输入 token 应标记按字符估算');
  assert.equal(usage.completionTokensEstimated, true, '含估算的输出 token 应标记按字符估算');
  assert.equal(usage.byMember.m1.promptTokensEstimated, undefined, '真实 usage 不应标记估算');
  assert.equal(usage.byMember.m2.promptTokensEstimated, true);
  assert.equal(usage.byMember.m2.completionTokensEstimated, true);
  assert.deepEqual(
    { turns: usage.byMember.m1.turns, promptTokens: usage.byMember.m1.promptTokens, completionTokens: usage.byMember.m1.completionTokens, cost: usage.byMember.m1.cost },
    { turns: 1, promptTokens: 100, completionTokens: 20, cost: 0.01 },
  );
  assert.deepEqual(
    { turns: usage.byMember.m2.turns, promptTokens: usage.byMember.m2.promptTokens, completionTokens: usage.byMember.m2.completionTokens },
    { turns: 1, promptTokens: 6, completionTokens: 3 },
  );
  assert.equal(result.usage, usage);
});

// ---------------------------------------------------------------------------
// 8. 无成员 / 无客户端
// ---------------------------------------------------------------------------
await test('没有可发言成员：返回 no-members 并写系统消息，不调用导演/接口', async () => {
  const state = makeState();
  const group = withUser(makeGroup({ members: [] }));
  const client = createMockClient(() => ({ content: '不应调用' }));
  const deps = makeDeps({ plans: [{ order: ['m1'], end: true }] });
  const { result } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });

  assert.equal(deps.planCalls.length, 0);
  assert.equal(client.starts.length, 0);
  assert.equal(result.stopReason, 'no-members');
  assert.equal(result.group.messages.at(-1).content, '没有可发言的群成员。');
});

await test('没有聊天客户端：返回 client-unavailable，不抛错', async () => {
  const state = makeState();
  const group = withUser(makeGroup());
  const deps = makeDeps({ plans: [{ order: ['m1'], end: true }] });
  const { result } = await executeBurst({
    group, state, client: {}, deps, trigger: group.messages[0],
  });

  assert.equal(deps.planCalls.length, 0);
  assert.equal(result.stopReason, 'client-unavailable');
  assert.equal(result.group.messages.at(-1).content, '聊天接口不可用，无法生成群回复。');
});

// ---------------------------------------------------------------------------
// 9. 单成员重试
// ---------------------------------------------------------------------------
await test('onlyMemberId + failedMessageId：只重试该成员，移除旧失败消息，不调用导演、不重复写结束消息', async () => {
  const state = makeState();
  const failedMessage = {
    id: 'failed-1',
    senderType: 'bot',
    senderId: 'm1',
    senderName: '甲',
    content: '旧的半截内容',
    mentions: [],
    replyTo: '',
    images: [],
    status: 'error',
    error: '旧错误',
    turnIndex: 1,
    requestId: '',
    meta: { error: '旧错误' },
    createdAt: '2026-12-24T00:00:01.000Z',
  };
  const priorBotMessage = {
    id: 'm2-ok',
    senderType: 'bot',
    senderId: 'm2',
    senderName: '乙',
    content: '乙先回复',
    mentions: [],
    replyTo: '',
    images: [],
    status: 'done',
    error: '',
    turnIndex: 1,
    requestId: '',
    meta: {},
    createdAt: '2026-12-24T00:00:00.500Z',
  };
  const group = { ...makeGroup({ messages: [userMessage('请回答'), priorBotMessage, failedMessage] }) };
  const client = createMockClient(() => ({ deltas: ['重试', '成功'] }));
  const deps = makeDeps({ plans: [{ order: ['m1', 'm2'], end: true }] });
  // 模拟 G05 重试流程：不传 triggerMessage，只给 failedMessageId。
  const { result } = await executeBurst({
    group, state, client, deps, trigger: undefined,
    onlyMemberId: 'm1', failedMessageId: 'failed-1',
  });

  assert.equal(deps.planCalls.length, 0);
  assert.equal(client.starts.length, 1);
  assert.equal(client.starts[0].provider.id, 'prov1');
  assert.equal(result.group.messages.some((message) => message.id === 'failed-1'), false);
  assert.equal(result.group.messages.some((message) => message.id === 'user-1'), true);
  assert.equal(result.group.messages.some((message) => message.id === 'm2-ok'), true);
  assert.equal(deps.buildCalls[0].trigger.id, 'm2-ok');
  assert.equal(deps.buildCalls[0].trigger.senderType, 'bot');
  assert.equal(result.group.messages.filter((message) => message.senderType === 'system').length, 0);
  const bot = botMessages(result.group).at(-1);
  assert.equal(bot.senderId, 'm1');
  assert.equal(bot.status, 'done');
  assert.equal(bot.content, '重试成功');
  assert.equal(result.stopReason, 'retry');
  assert.equal(result.turns, 1);
  assert.equal(result.replies, 1);
  assert.equal(deps.buildCalls[0].transcript.some((message) => message.id === 'failed-1'), false);
  assert.equal(deps.buildCalls[0].transcript.some((message) => message.id === 'user-1'), true);
});

// ---------------------------------------------------------------------------
// 10. 不修改入参 / 不写单聊 / 不重复追加 trigger
// ---------------------------------------------------------------------------
await test('集成真实 G01/G02/G03：@甲 触发、群聊提示词、mock 客户端流式回复', async () => {
  const state = makeState();
  const group = makeGroup({
    members: baseMembers.slice(0, 2),
    settings: { replyMode: 'mention', allowBotToBot: false, maxConsecutiveBotTurns: 2, maxTurnsPerBurst: 4 },
  });
  const trigger = userMessage('@甲 你好');
  trigger.mentions = ['m1'];
  const groupWithUser = { ...group, messages: [trigger] };
  const client = createMockClient(() => ({ deltas: ['收到'] }));
  const updates = [];
  const result = await runGroupBurst({
    group: groupWithUser,
    triggerMessage: trigger,
    state,
    chatClient: client,
    onUpdate: (nextGroup, event) => updates.push({ group: nextGroup, event }),
    eventTimeoutMs: 20,
  });

  assert.equal(client.starts.length, 1);
  assert.equal(client.starts[0].provider.id, 'prov1');
  assert.equal(client.starts[0].options.model, 'model-m1');
  const messages = client.starts[0].messages;
  assert.equal(Array.isArray(messages), true);
  assert.ok(messages.some((message) => message.role === 'system'));
  assert.ok(messages.every((message) => typeof message.content === 'string'));
  const systemText = messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n');
  assert.equal(systemText.includes('甲是学生'), true);
  assert.equal(systemText.includes('甲角色'), true);
  assert.ok(messages.some((message) => message.content.includes('@甲 你好')));
  const bot = botMessages(result.group)[0];
  assert.equal(bot.senderId, 'm1');
  assert.equal(bot.content, '收到');
  assert.equal(bot.status, 'done');
  assert.equal(result.stopReason, 'director-end');
  assert.equal(result.replies, 1);
  assert.equal(result.group.messages.some((message) => message.senderId === 'm2'), false);
  assert.equal(updates.some((update) => update.event.type === 'member-done'), true);
});

await test('不修改入参 group/state，也不把群消息写进单聊 sessions', async () => {
  const state = makeState();
  const group = withUser(makeGroup());
  const groupSnapshot = structuredClone(group);
  const stateSnapshot = structuredClone(state);
  const client = createMockClient(() => ({ content: '群回复' }));
  const deps = makeDeps({ plans: [{ order: ['m1'], end: true }] });
  const { result } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });

  assert.deepEqual(group, groupSnapshot);
  assert.deepEqual(state, stateSnapshot);
  assert.equal(state.sessions.length, 1);
  assert.equal(state.sessions[0].messages.length, 1);
  assert.equal(state.sessions[0].messages[0].content, '单聊内容');
  assert.notEqual(result.group, group);
  assert.equal(result.group.messages.some((message) => message.senderType === 'bot'), true);
  assert.equal(result.group.messages.filter((message) => message.id === 'user-1').length, 1);
  assert.equal(result.group.messages.filter((message) => message.senderType === 'user').length, 1);
});

await test('群成员输出后置清理：GM/旁白结构被去掉，保留角色本人发言', async () => {
  const state = makeState();
  const group = withUser(makeGroup());
  const client = createMockClient(() => ({ content: '【温柔答应】甲点点头：“好。”\n【推进·前往食堂】旁白：众人一起走向食堂。\n旁白：乙跟在后面。' }));
  const deps = makeDeps({ plans: [{ order: ['m1'], end: true }] });
  const { result, updates } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });
  const bot = botMessages(result.group)[0];
  assert.ok(bot);
  assert.equal(bot.status, 'done');
  assert.match(bot.content, /甲点点头/);
  assert.equal(bot.content.includes('推进'), false);
  assert.equal(bot.content.includes('旁白'), false);
  assert.equal(bot.content.includes('众人一起'), false);
  assert.equal(bot.meta.gmFiltered, true);
  const done = updates.find((item) => item.event.type === 'member-done');
  assert.ok(done);
  assert.equal(done.event.content.includes('推进'), false);
});

await test('群成员输出纯 GM/旁白内容时按跳过处理，不显示 GM 内容', async () => {
  const state = makeState();
  const group = withUser(makeGroup());
  const client = createMockClient(() => ({ content: '旁白：众人来到食堂。\n好感度：+5' }));
  const deps = makeDeps({ plans: [{ order: ['m1'], end: true }] });
  const { result, updates } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });
  const bot = botMessages(result.group)[0];
  assert.ok(bot);
  assert.equal(bot.status, 'skipped');
  assert.equal(bot.content, '');
  assert.equal(bot.meta.gmFiltered, true);
  assert.equal(updates.some((item) => item.event.type === 'member-skipped'), true);
});

// ---------------------------------------------------------------------------
// 11. img 块 / 密语块剥离与事件契约
// ---------------------------------------------------------------------------
const IMG_BLOCK = '```img\n{"title":"测试画面","characters":["甲","乙"],"prompt":"a test scene in classroom"}\n```';

await test('成员输出含 img 块与密语块：公开正文剥离，meta 与 member-done 事件带出 imageRequests/whispers', async () => {
  const state = makeState();
  const group = withUser(makeGroup(), '发张自拍看看');
  const raw = `@乙 你看这个\n${IMG_BLOCK}\n<<whisper to="乙">>只告诉你<</whisper>><<whisper to="甲">>对自己说<</whisper>><<whisper to="不存在">>无效<</whisper>>`;
  const client = createMockClient(() => ({ content: raw }));
  const deps = makeDeps({ plans: [{ order: ['m1'], end: true }] });
  const { result, updates } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });
  const bot = botMessages(result.group)[0];
  assert.ok(bot);
  assert.equal(bot.status, 'done');
  assert.equal(bot.content, '@乙 你看这个');
  assert.equal(bot.content.includes('img'), false);
  assert.equal(bot.content.includes('whisper'), false);
  assert.deepEqual(bot.mentions, ['m2']);
  assert.equal(bot.meta.imageRequests.length, 1);
  assert.equal(bot.meta.imageRequests[0].title, '测试画面');
  assert.equal(bot.meta.imageRequests[0].prompt, 'a test scene in classroom');
  assert.deepEqual(bot.meta.whispers, [{ toMemberId: 'm2', toName: '乙', content: '只告诉你' }]);
  assert.equal(bot.meta.gmFiltered, undefined);
  assert.equal(result.replies, 1);

  const done = updates.find((item) => item.event.type === 'member-done');
  assert.ok(done);
  assert.equal(done.event.content, '@乙 你看这个');
  assert.equal(done.event.imageRequests.length, 1);
  assert.equal(done.event.imageRequests[0].title, '测试画面');
  assert.deepEqual(done.event.whispers, [{ toMemberId: 'm2', toName: '乙', content: '只告诉你' }]);
});

await test('只有密语没有公开正文：状态 done，公开消息显示（对 X 说了悄悄话），别名可匹配', async () => {
  const state = makeState();
  const members = baseMembers.map((member) => (member.id === 'm2' ? { ...member, aliases: ['小乙'] } : member));
  const group = withUser(makeGroup({ members }));
  const client = createMockClient(() => ({ content: '<<whisper to="小乙">>只对你说的秘密<</whisper>>' }));
  const deps = makeDeps({ plans: [{ order: ['m1'], end: true }] });
  const { result, updates } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });
  const bot = botMessages(result.group)[0];
  assert.ok(bot);
  assert.equal(bot.status, 'done');
  assert.equal(bot.content, '（对 乙 说了悄悄话）');
  assert.deepEqual(bot.meta.whispers, [{ toMemberId: 'm2', toName: '乙', content: '只对你说的秘密' }]);
  assert.equal(bot.meta.gmFiltered, undefined);
  assert.equal(result.replies, 1);
  const done = updates.find((item) => item.event.type === 'member-done');
  assert.equal(done.event.content, '（对 乙 说了悄悄话）');
  assert.equal(done.event.whispers[0].toMemberId, 'm2');
});

await test('纯 img 块消息保持 done、content 为空，不按 skipped 处理；无正文无图无密语才 skipped', async () => {
  const state = makeState();
  const group = withUser(makeGroup(), '发张自拍看看');
  const client = createMockClient(() => ({ content: IMG_BLOCK }));
  const deps = makeDeps({ plans: [{ order: ['m1'], end: true }] });
  const { result, updates } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });
  const bot = botMessages(result.group)[0];
  assert.ok(bot);
  assert.equal(bot.status, 'done');
  assert.equal(bot.content, '');
  assert.equal(bot.meta.imageRequests.length, 1);
  assert.equal(result.replies, 1);
  assert.equal(result.skipped, 0);
  const done = updates.find((item) => item.event.type === 'member-done');
  assert.ok(done);
  assert.equal(done.event.content, '');
  assert.equal(done.event.imageRequests.length, 1);

  // 只有空白/无效密语且无图无正文 => 仍按 skipped(gmFiltered)
  const state2 = makeState();
  const group2 = withUser(makeGroup());
  const client2 = createMockClient(() => ({ content: '<<whisper to="">>空<</whisper>>' }));
  const deps2 = makeDeps({ plans: [{ order: ['m1'], end: true }] });
  const second = await executeBurst({ group: group2, state: state2, client: client2, deps: deps2, trigger: group2.messages[0] });
  const skippedBot = botMessages(second.result.group)[0];
  assert.equal(skippedBot.status, 'skipped');
  assert.equal(skippedBot.meta.gmFiltered, true);
  assert.equal(second.result.skipped, 1);
});

// ---------------------------------------------------------------------------
// 12. runPrivateMessage
// ---------------------------------------------------------------------------
function makePrivateThread(messages = [], overrides = {}) {
  return {
    id: 'pth-test-1',
    groupId: 'group-test',
    memberId: 'm1',
    kind: 'direct',
    participantIds: ['user', 'm1'],
    messages,
    unread: 0,
    createdAt: '2026-12-24T00:00:00.000Z',
    updatedAt: '2026-12-24T00:00:00.000Z',
    ...overrides,
  };
}

function privateUserMessage(content = '私下问一下', id = 'pmsg-u1') {
  return {
    id,
    senderType: 'user',
    senderId: 'user',
    senderName: '群主',
    content,
    mentions: [],
    replyTo: '',
    images: [],
    status: 'done',
    error: '',
    turnIndex: 0,
    requestId: '',
    meta: {},
    createdAt: '2026-12-24T00:00:01.000Z',
  };
}

await test('runPrivateMessage：流式生成、清理 GM 旁白、事件顺序与 thread 更新，不修改入参/群消息', async () => {
  const state = makeState();
  const group = withUser(makeGroup());
  const member = group.members[0];
  const thread = makePrivateThread([privateUserMessage('私下问一下')]);
  const groupSnapshot = structuredClone(group);
  const stateSnapshot = structuredClone(state);
  const threadSnapshot = structuredClone(thread);
  const client = createMockClient(() => ({ deltas: ['私下回答第一句。\n', '旁白：路人经过。\n', '私下回答第二句。'] }));
  const updates = [];
  let currentThread = thread;
  const result = await runPrivateMessage({
    group,
    member,
    state,
    thread,
    chatClient: client,
    eventTimeoutMs: 20,
    onUpdate: (updatedThread, event) => {
      currentThread = updatedThread;
      updates.push({ thread: updatedThread, event });
    },
  });

  assert.equal(client.starts.length, 1);
  assert.equal(client.starts[0].provider.id, 'prov1');
  assert.equal(client.starts[0].options.model, 'model-m1');
  assert.equal(client.starts[0].requestId.startsWith('prv-'), true);
  assert.equal(client.listeners.size, 0);
  assert.equal(client.cancels.length, 0);

  const apiMessages = client.starts[0].messages;
  assert.equal(apiMessages[0].role, 'system');
  assert.ok(apiMessages[0].content.includes('私聊身份锁'));
  assert.ok(apiMessages[0].content.includes('甲'));
  assert.ok(apiMessages.some((item) => item.role === 'user' && item.content === '私下问一下'));

  assert.equal(result.outcome, 'done');
  assert.equal(result.error, '');
  assert.equal(result.content, '私下回答第一句。\n私下回答第二句。');
  assert.notEqual(result.thread, thread);
  assert.equal(result.thread.id, thread.id);
  assert.equal(result.thread.messages.length, 2);
  const assistant = result.thread.messages.find((item) => item.senderType === 'bot');
  assert.ok(assistant);
  assert.equal(assistant.status, 'done');
  assert.equal(assistant.content, '私下回答第一句。\n私下回答第二句。');
  assert.equal(assistant.error, '');
  assert.equal(assistant.requestId, '');
  assert.equal(assistant.senderId, 'm1');
  assert.equal(assistant.meta.private, true);
  assert.equal(assistant.meta.requestId, client.starts[0].requestId);
  assert.equal(assistant.content.includes('旁白'), false);

  const types = updates.map((item) => item.event.type);
  assert.equal(types[0], 'private-start');
  assert.ok(types.includes('private-delta'));
  assert.equal(types.at(-1), 'private-done');
  assert.equal(updates.filter((item) => item.event.type === 'private-delta').length, 3);
  const start = updates[0].event;
  assert.equal(start.threadId, thread.id);
  assert.equal(start.messageId, assistant.id);
  assert.equal(start.requestId, client.starts[0].requestId);
  assert.equal(start.attempt, 1);
  assert.equal(start.fallback, false);
  const lastDelta = updates.filter((item) => item.event.type === 'private-delta').at(-1).event;
  assert.equal(lastDelta.content, '私下回答第一句。\n旁白：路人经过。\n私下回答第二句。');
  assert.equal(lastDelta.threadId, thread.id);
  assert.equal(lastDelta.messageId, assistant.id);
  const done = updates.at(-1).event;
  assert.equal(done.threadId, thread.id);
  assert.equal(done.messageId, assistant.id);
  assert.equal(done.content, '私下回答第一句。\n私下回答第二句。');
  assert.ok(Object.prototype.hasOwnProperty.call(done, 'usage'));
  assert.equal(currentThread.messages.find((item) => item.id === assistant.id).status, 'done');

  // 不修改入参、不写群公开消息、不写单聊 sessions
  assert.deepEqual(group, groupSnapshot);
  assert.deepEqual(state, stateSnapshot);
  assert.deepEqual(thread, threadSnapshot);
  assert.equal(state.sessions.length, 1);
  assert.equal(state.sessions[0].messages.length, 1);
});

await test('runPrivateMessage：支持 assistantMessageId 复用占位消息，不重复追加', async () => {
  const state = makeState();
  const group = withUser(makeGroup());
  const member = group.members[0];
  const placeholder = {
    id: 'asst-pre', senderType: 'bot', senderId: 'm1', senderName: '甲',
    content: '', status: 'streaming', createdAt: '2026-12-24T00:00:02.000Z',
  };
  const thread = makePrivateThread([privateUserMessage('问占位'), placeholder]);
  const client = createMockClient(() => ({ deltas: ['占位', '回复'] }));
  const updates = [];
  const result = await runPrivateMessage({
    group,
    member,
    state,
    thread,
    assistantMessageId: 'asst-pre',
    chatClient: client,
    eventTimeoutMs: 20,
    onUpdate: (updatedThread, event) => updates.push({ thread: updatedThread, event }),
  });
  assert.equal(result.outcome, 'done');
  assert.equal(result.content, '占位回复');
  assert.equal(result.thread.messages.length, 2);
  const assistant = result.thread.messages.find((item) => item.senderType === 'bot');
  assert.equal(assistant.id, 'asst-pre');
  assert.equal(assistant.status, 'done');
  assert.equal(assistant.content, '占位回复');
  const start = updates.find((item) => item.event.type === 'private-start');
  assert.equal(start.event.messageId, 'asst-pre');
  // 传给接口的历史不重复包含空占位
  const apiMessages = client.starts[0].messages;
  assert.equal(apiMessages.filter((item) => item.content === '').length, 0);
});

await test('runPrivateMessage：主接口失败且无备用 => error 事件与消息 error 状态', async () => {
  const state = makeState();
  const group = withUser(makeGroup());
  const member = group.members[0];
  const thread = makePrivateThread([privateUserMessage('会失败')]);
  const client = createMockClient(() => ({ error: '接口挂了' }));
  const updates = [];
  const result = await runPrivateMessage({
    group,
    member,
    state,
    thread,
    chatClient: client,
    eventTimeoutMs: 20,
    onUpdate: (updatedThread, event) => updates.push({ thread: updatedThread, event }),
  });
  assert.equal(result.outcome, 'error');
  assert.equal(result.error, '接口挂了');
  assert.equal(client.starts.length, 1);
  const assistant = result.thread.messages.find((item) => item.senderType === 'bot');
  assert.equal(assistant.status, 'error');
  assert.equal(assistant.error, '接口挂了');
  assert.equal(assistant.meta.error, '接口挂了');
  const errorEvent = updates.find((item) => item.event.type === 'private-error');
  assert.ok(errorEvent);
  assert.equal(errorEvent.event.messageId, assistant.id);
  assert.equal(errorEvent.event.error, '接口挂了');
  assert.equal(errorEvent.event.final, true);
  assert.equal(errorEvent.event.willRetry, false);
  assert.equal(updates.some((item) => item.event.type === 'private-done'), false);
  assert.equal(client.listeners.size, 0);
});

await test('runPrivateMessage：主接口失败后自动用备用接口重试一次并成功', async () => {
  const state = makeState();
  const members = baseMembers.map((item) => (item.id === 'm1'
    ? { ...item, fallbackProviderId: 'prov3', fallbackModel: 'model-fb' }
    : item));
  const group = withUser(makeGroup({ members }));
  const member = group.members[0];
  const thread = makePrivateThread([privateUserMessage('备用重试')]);
  const client = createMockClient(({ provider }) => (
    provider.id === 'prov1' ? { error: '主接口失败' } : { deltas: ['备用', '成功'] }
  ));
  const updates = [];
  const result = await runPrivateMessage({
    group,
    member,
    state,
    thread,
    chatClient: client,
    eventTimeoutMs: 20,
    onUpdate: (updatedThread, event) => updates.push({ thread: updatedThread, event }),
  });
  assert.deepEqual(client.starts.map((item) => item.provider.id), ['prov1', 'prov3']);
  assert.deepEqual(client.starts.map((item) => item.options.model), ['model-m1', 'model-fb']);
  assert.notEqual(client.starts[0].requestId, client.starts[1].requestId);
  assert.equal(result.outcome, 'done');
  assert.equal(result.content, '备用成功');
  const assistant = result.thread.messages.find((item) => item.senderType === 'bot');
  assert.equal(assistant.status, 'done');
  assert.equal(assistant.meta.fallback, true);
  assert.equal(assistant.meta.attempt, 2);
  const starts = updates.filter((item) => item.event.type === 'private-start');
  assert.equal(starts.length, 2);
  assert.equal(starts[1].event.fallback, true);
  assert.equal(starts[1].event.retry, true);
  assert.equal(starts[1].event.attempt, 2);
  const errors = updates.filter((item) => item.event.type === 'private-error');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].event.willRetry, true);
  assert.equal(errors[0].event.final, false);
  const done = updates.find((item) => item.event.type === 'private-done');
  assert.equal(done.event.fallback, true);
  assert.equal(done.event.failure, '主接口失败');
});

await test('runPrivateMessage：signal abort 取消请求、保留已输出内容、标 stopped 并返回 aborted', async () => {
  const state = makeState();
  const group = withUser(makeGroup());
  const member = group.members[0];
  const thread = makePrivateThread([privateUserMessage('中途停止')]);
  const threadSnapshot = structuredClone(thread);
  const client = createMockClient(() => ({ manual: true, deltas: ['已经', '输出'] }));
  const controller = new AbortController();
  const updates = [];
  const runPromise = runPrivateMessage({
    group,
    member,
    state,
    thread,
    chatClient: client,
    signal: controller.signal,
    eventTimeoutMs: 20,
    onUpdate: (updatedThread, event) => updates.push({ thread: updatedThread, event }),
  });
  await waitFor(() => client.starts.length === 1 && updates.some((item) => item.event.type === 'private-delta'));
  const requestId = client.starts[0].requestId;
  controller.abort();
  const result = await runPromise;

  assert.deepEqual(client.cancels, [requestId]);
  assert.equal(client.starts.length, 1);
  assert.equal(client.listeners.size, 0);
  assert.equal(result.outcome, 'aborted');
  assert.equal(result.content, '已经输出');
  const assistant = result.thread.messages.find((item) => item.senderType === 'bot');
  assert.equal(assistant.status, 'stopped');
  assert.equal(assistant.content, '已经输出');
  assert.equal(assistant.error, '');
  assert.equal(assistant.meta.stopped, true);
  const aborted = updates.find((item) => item.event.type === 'private-aborted');
  assert.ok(aborted);
  assert.equal(aborted.event.messageId, assistant.id);
  assert.equal(aborted.event.requestId, requestId);
  assert.equal(aborted.event.content, '已经输出');
  assert.equal(updates.some((item) => item.event.type === 'private-done'), false);
  assert.deepEqual(thread, threadSnapshot);
});

await test('runPrivateMessage：成员无可用接口时写 error 并发布 private-error，不调用 startChat', async () => {
  const state = makeState();
  const members = baseMembers.map((item) => (item.id === 'm1' ? { ...item, providerId: 'missing', fallbackProviderId: '' } : item));
  const group = withUser(makeGroup({ members }));
  const member = group.members[0];
  const thread = makePrivateThread([privateUserMessage('没有接口')]);
  const client = createMockClient(() => ({ deltas: ['不应调用'] }));
  const updates = [];
  const result = await runPrivateMessage({
    group,
    member,
    state,
    thread,
    chatClient: client,
    onUpdate: (updatedThread, event) => updates.push({ thread: updatedThread, event }),
  });
  assert.equal(client.starts.length, 0);
  assert.equal(result.outcome, 'error');
  assert.match(result.error, /不存在或不可用/);
  const assistant = result.thread.messages.find((item) => item.senderType === 'bot');
  assert.equal(assistant.status, 'error');
  assert.match(assistant.error, /不存在或不可用/);
  const errorEvent = updates.find((item) => item.event.type === 'private-error');
  assert.ok(errorEvent);
  assert.equal(errorEvent.event.final, true);
});

// ---------------------------------------------------------------------------
// 13. 群聊专用预设 + 每轮发图兜底
// ---------------------------------------------------------------------------
await test('默认使用群聊专用预设而非全局 defaultPresetId；成员显式 presetId 仍生效', async () => {
  const bigDefault = {
    id: 'preset-default',
    name: '全局大预设',
    entries: [{
      id: 'e-big', enabled: true, role: 'system', position: 'system',
      content: `GLOBAL_DEFAULT_PRESET_MARKER ${'x'.repeat(20000)}`,
    }],
  };
  const memberPreset = {
    id: 'preset-member',
    name: '成员预设',
    entries: [{
      id: 'e-member', enabled: true, role: 'system', position: 'system',
      content: 'MEMBER_PRESET_MARKER',
    }],
  };
  const state = makeState({ presets: [bigDefault, memberPreset] });
  const presetsBefore = JSON.stringify(state.presets);

  const group = withUser(makeGroup());
  const client = createMockClient(() => ({ content: '普通回复' }));
  const result = await runGroupBurst({
    group,
    triggerMessage: group.messages[0],
    state,
    chatClient: client,
    planTurns: () => ({ order: ['m1'], end: true }),
    nextTurnBudget: () => 3,
    onUpdate: () => {},
    eventTimeoutMs: 20,
  });
  assert.equal(result.replies, 1);
  const system = client.starts[0].messages[0].content;
  assert.ok(system.includes('群聊里是一个真实的群成员'), '应注入群聊专用预设');
  assert.equal(system.includes('GLOBAL_DEFAULT_PRESET_MARKER'), false, '不应回退全局默认预设');
  assert.ok(system.length < 20000, '群聊提示词不应因全局大预设膨胀');
  assert.equal(JSON.stringify(state.presets), presetsBefore);
  assert.equal(state.presets.some((item) => item && item.id === GROUP_CHAT_PRESET_ID), false);
  // 群聊专用预设 temperature/maxTokens 为 null，不覆盖全局设置。
  assert.equal(client.starts[0].options.temperature, 0.65);
  assert.equal(client.starts[0].options.maxTokens, 1234);

  // 成员显式绑定 presetId 时优先使用该预设；成员显式 temperature/maxTokens 再优先。
  const explicitMembers = baseMembers.map((member) => (
    member.id === 'm1'
      ? { ...member, presetId: 'preset-member', temperature: 0.3, maxTokens: 555 }
      : member
  ));
  const group2 = withUser(makeGroup({ members: explicitMembers }));
  const client2 = createMockClient(() => ({ content: '普通回复' }));
  await runGroupBurst({
    group: group2,
    triggerMessage: group2.messages[0],
    state,
    chatClient: client2,
    planTurns: () => ({ order: ['m1'], end: true }),
    nextTurnBudget: () => 3,
    onUpdate: () => {},
    eventTimeoutMs: 20,
  });
  const system2 = client2.starts[0].messages[0].content;
  assert.ok(system2.includes('MEMBER_PRESET_MARKER'));
  assert.equal(system2.includes('GLOBAL_DEFAULT_PRESET_MARKER'), false);
  assert.equal(client2.starts[0].options.temperature, 0.3);
  assert.equal(client2.starts[0].options.maxTokens, 555);
});

await test('主动发图兜底：用户明确要图但模型只回文字时自动生成 imageRequests 并写入消息/事件', async () => {
  const state = makeState({
    appearanceArchives: {
      p1: {
        characters: {
          甲角色: { name: '甲角色', eyes: 'brown eyes', hair: 'black hair', clothing: 'white shirt' },
        },
        present: ['甲角色'],
      },
    },
  });
  const group = withUser(makeGroup(), '发张自拍看看');
  const trigger = group.messages[0];
  const client = createMockClient(() => ({ content: '好呀，等我一下' }));
  const deps = makeDeps({ plans: [{ order: ['m1'], end: true }] });
  const { result, updates } = await executeBurst({ group, state, client, deps, trigger });
  const bot = botMessages(result.group)[0];
  assert.ok(bot);
  assert.equal(bot.status, 'done');
  assert.equal(bot.content, '好呀，等我一下');
  assert.equal(Array.isArray(bot.meta.imageRequests), true);
  assert.equal(bot.meta.imageRequests.length, 1);
  const request = bot.meta.imageRequests[0];
  assert.equal(request.fallback, true);
  assert.equal(request.reason, 'fallback');
  assert.deepEqual(request.characters, ['甲']);
  assert.match(request.prompt, /photorealistic/);
  assert.match(request.prompt, /brown eyes/);
  assert.match(request.title, /^[\u4e00-\u9fff]{5,12}$/);
  assert.equal(JSON.stringify(request).includes('sk-'), false);
  const done = updates.find((item) => item.event.type === 'member-done');
  assert.ok(done);
  assert.equal(done.event.imageRequests.length, 1);
  assert.equal(done.event.imageRequests[0].fallback, true);
  const buildInput = deps.buildCalls[0];
  assert.equal(buildInput.imagePolicy.allow, true);
  assert.equal(buildInput.imagePolicy.must, true);
  assert.equal(buildInput.imagePolicy.fallback, true);
  assert.equal(buildInput.imagePolicy.reason, 'explicit');
});

await test('模型已输出 img 块时不再重复补兜底图（即使本轮明确要图）', async () => {
  const state = makeState();
  const group = withUser(makeGroup(), '发张自拍看看');
  const raw = `给你看\n${IMG_BLOCK}`;
  const client = createMockClient(() => ({ content: raw }));
  const deps = makeDeps({ plans: [{ order: ['m1'], end: true }] });
  const { result, updates } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });
  const bot = botMessages(result.group)[0];
  assert.ok(bot);
  assert.equal(bot.status, 'done');
  assert.equal(bot.content, '给你看');
  assert.equal(bot.meta.imageRequests.length, 1);
  assert.equal(bot.meta.imageRequests[0].title, '测试画面');
  assert.equal(bot.meta.imageRequests[0].prompt, 'a test scene in classroom');
  assert.equal(bot.meta.imageRequests[0].fallback, undefined);
  const done = updates.find((item) => item.event.type === 'member-done');
  assert.ok(done);
  assert.equal(done.event.imageRequests.length, 1);
  assert.equal(done.event.imageRequests[0].title, '测试画面');
});

await test('auto 主动发图命中但模型漏图时自动补 1 条兜底请求；off 模式不补', async () => {
  const state = makeState();
  const group = withUser(makeGroup({ settings: { memberImageMode: 'auto', memberImageCooldownTurns: 3 } }), '随便聊聊');
  const originalRandom = Math.random;
  Math.random = () => 0.01;
  try {
    const client = createMockClient(() => ({ content: '今天挺开心的' }));
    const deps = makeDeps({ plans: [{ order: ['m1'], end: true }] });
    const { result } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });
    const bot = botMessages(result.group)[0];
    assert.ok(bot);
    assert.equal(bot.status, 'done');
    assert.equal(bot.content, '今天挺开心的');
    assert.equal(bot.meta.imageRequests.length, 1);
    assert.equal(bot.meta.imageRequests[0].fallback, true);
    assert.equal(deps.buildCalls[0].imagePolicy.reason, 'auto-roll');
    assert.equal(deps.buildCalls[0].imagePolicy.allow, true);
    assert.equal(deps.buildCalls[0].imagePolicy.must, false);
  } finally {
    Math.random = originalRandom;
  }

  const offGroup = withUser(makeGroup({ settings: { memberImageMode: 'off' } }), '发张自拍看看');
  const offClient = createMockClient(() => ({ content: '不给看' }));
  const offDeps = makeDeps({ plans: [{ order: ['m1'], end: true }] });
  const off = await executeBurst({
    group: offGroup, state, client: offClient, deps: offDeps, trigger: offGroup.messages[0],
  });
  const offBot = botMessages(off.result.group)[0];
  assert.ok(offBot);
  assert.equal(offBot.status, 'done');
  assert.equal(offBot.meta.imageRequests, undefined);
});

await test('用户明确要图时模型回 PASS 不静默跳过：改走兜底图片消息', async () => {
  const state = makeState();
  const group = withUser(makeGroup(), '发张自拍看看');
  const client = createMockClient(() => ({ content: 'PASS' }));
  const deps = makeDeps({ plans: [{ order: ['m1'], end: true }] });
  const { result, updates } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });
  const bot = botMessages(result.group)[0];
  assert.ok(bot);
  assert.equal(bot.status, 'done');
  assert.equal(bot.content, '');
  assert.equal(bot.meta.pass, undefined);
  assert.equal(bot.meta.imageRequests.length, 1);
  assert.equal(bot.meta.imageRequests[0].fallback, true);
  assert.equal(bot.meta.mustImageFallback, true);
  assert.equal(result.replies, 1);
  assert.equal(result.skipped, 0);
  const done = updates.find((item) => item.event.type === 'member-done');
  assert.ok(done);
  assert.equal(done.event.imageRequests.length, 1);
  assert.equal(done.event.imageRequests[0].fallback, true);
  assert.equal(updates.some((item) => item.event.type === 'member-skipped'), false);
});

await test('未获许可时模型输出 img 块不生成图片任务（off / asked 普通消息 / 冷却），正文仍保留', async () => {
  const state = makeState();
  const raw = `正文还在\n${IMG_BLOCK}`;

  const offGroup = withUser(makeGroup({ settings: { memberImageMode: 'off' } }), '发张自拍看看');
  const offClient = createMockClient(() => ({ content: raw }));
  const offDeps = makeDeps({ plans: [{ order: ['m1'], end: true }] });
  const off = await executeBurst({ group: offGroup, state, client: offClient, deps: offDeps, trigger: offGroup.messages[0] });
  const offBot = botMessages(off.result.group)[0];
  assert.ok(offBot);
  assert.equal(offBot.status, 'done');
  assert.equal(offBot.content, '正文还在');
  assert.equal(offBot.meta.imageRequests, undefined);
  assert.equal(offDeps.buildCalls[0].imagePolicy.allow, false);

  const askedGroup = withUser(makeGroup({ settings: { memberImageMode: 'asked' } }), '今天怎么样');
  const askedClient = createMockClient(() => ({ content: raw }));
  const askedDeps = makeDeps({ plans: [{ order: ['m1'], end: true }] });
  const asked = await executeBurst({ group: askedGroup, state, client: askedClient, deps: askedDeps, trigger: askedGroup.messages[0] });
  const askedBot = botMessages(asked.result.group)[0];
  assert.ok(askedBot);
  assert.equal(askedBot.status, 'done');
  assert.equal(askedBot.content, '正文还在');
  assert.equal(askedBot.meta.imageRequests, undefined);
  assert.equal(askedDeps.buildCalls[0].imagePolicy.reason, 'asked');
  assert.equal(askedDeps.buildCalls[0].imagePolicy.allow, false);

  const imageMsg = {
    id: 'img-bot', senderType: 'bot', senderId: 'm2', senderName: '乙', content: '图',
    images: ['x.png'], status: 'done', createdAt: '2026-12-24T00:00:00.000Z',
  };
  const botAfter = {
    id: 'bot-after', senderType: 'bot', senderId: 'm2', senderName: '乙', content: '说话',
    status: 'done', createdAt: '2026-12-24T00:00:01.000Z',
  };
  const cooldownGroup = withUser(makeGroup({
    settings: { memberImageMode: 'auto', memberImageCooldownTurns: 3 },
    messages: [imageMsg, botAfter],
  }), '随便聊聊');
  const cooldownClient = createMockClient(() => ({ content: raw }));
  const cooldownDeps = makeDeps({ plans: [{ order: ['m1'], end: true }] });
  const cooldown = await executeBurst({
    group: cooldownGroup, state, client: cooldownClient, deps: cooldownDeps, trigger: cooldownGroup.messages[0],
  });
  const cooldownBot = cooldown.result.group.messages.find((message) => message.senderType === 'bot' && message.senderId === 'm1');
  assert.ok(cooldownBot);
  assert.equal(cooldownBot.status, 'done');
  assert.equal(cooldownBot.content, '正文还在');
  assert.equal(cooldownBot.meta.imageRequests, undefined);
  assert.equal(cooldownDeps.buildCalls[0].imagePolicy.reason, 'cooldown');
  assert.equal(cooldownDeps.buildCalls[0].imagePolicy.allow, false);
});

await test('获许可时模型输出多块 img 按 maxPerTurn 截断，不超限', async () => {
  const state = makeState();
  const imgBlock = (title) => `\`\`\`img\n${JSON.stringify({ title, characters: ['甲'], prompt: `scene ${title}` })}\n\`\`\``;
  const raw = `正文\n${imgBlock('图一')}\n${imgBlock('图二')}\n${imgBlock('图三')}`;
  const group = withUser(makeGroup({
    settings: { memberImageMode: 'auto', memberImageMaxPerTurn: 2 },
  }), '发张自拍看看');
  const client = createMockClient(() => ({ content: raw }));
  const deps = makeDeps({ plans: [{ order: ['m1'], end: true }] });
  const { result, updates } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });
  const bot = botMessages(result.group)[0];
  assert.ok(bot);
  assert.equal(bot.status, 'done');
  assert.equal(bot.content, '正文');
  assert.equal(bot.meta.imageRequests.length, 2);
  assert.deepEqual(bot.meta.imageRequests.map((item) => item.title), ['图一', '图二']);
  assert.equal(deps.buildCalls[0].imagePolicy.maxPerTurn, 2);
  const done = updates.find((item) => item.event.type === 'member-done');
  assert.ok(done);
  assert.equal(done.event.imageRequests.length, 2);
});

await test('T42 未 @ 的明确要图：只让导演选中的第一位成员 must，后续成员不重复发图', async () => {
  const state = makeState();
  const group = withUser(makeGroup({ settings: { memberImageMode: 'auto', memberImageCooldownTurns: 0 } }), '发张照片看看');
  const imgBlock = '```img\n{"title":"测试画面","characters":["甲"],"prompt":"a test scene"}\n```';
  const client = createMockClient(({ index }) => ({ content: index === 0 ? '好呀，等我一下' : `我也想发\n${imgBlock}` }));
  const deps = makeDeps({ plans: [{ order: ['m1', 'm2', 'm3'], end: true }] });
  const { result } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });
  assert.equal(deps.buildCalls.length, 3);
  const policies = deps.buildCalls.map((call) => call.imagePolicy);
  assert.equal(policies[0].explicitScope, 'any');
  assert.equal(policies[0].allow, true);
  assert.equal(policies[0].must, true);
  assert.equal(policies[0].reason, 'explicit');
  assert.equal(policies[1].reason, 'explicit-claimed');
  assert.equal(policies[1].allow, false);
  assert.equal(policies[1].must, false);
  assert.equal(policies[2].reason, 'explicit-claimed');
  const bots = botMessages(result.group);
  assert.equal(bots.length, 3);
  assert.equal(bots[0].meta.imageRequests.length, 1);
  assert.equal(bots[0].meta.imageFallback, true);
  assert.equal(bots[0].meta.imageRequests[0].source, 'fallback');
  assert.equal(bots[1].meta.imageRequests, undefined);
  assert.equal(bots[2].meta.imageRequests, undefined);
  // 未 @ 的明确要图最多一位成员发图。
  assert.equal(bots.filter((bot) => Array.isArray(bot.meta.imageRequests) && bot.meta.imageRequests.length).length, 1);
});

await test('T42 @全体成员 明确要图：允许多位成员各自 must=true', async () => {
  const state = makeState();
  const group = withUser(makeGroup({
    settings: { memberImageMode: 'auto' },
    messages: [],
  }), '@全体成员 发张自拍看看');
  const trigger = {
    ...group.messages[0],
    mentions: ['all'],
  };
  group.messages[0] = trigger;
  const imgBlock = '```img\n{"title":"测试画面","characters":["甲"],"prompt":"a test scene"}\n```';
  const client = createMockClient(() => ({ content: `好\n${imgBlock}` }));
  const deps = makeDeps({ plans: [{ order: ['m1', 'm2'], end: true }] });
  const { result } = await executeBurst({ group, state, client, deps, trigger });
  assert.equal(deps.buildCalls.length, 2);
  assert.equal(deps.buildCalls[0].imagePolicy.explicitScope, 'all');
  assert.equal(deps.buildCalls[0].imagePolicy.must, true);
  assert.equal(deps.buildCalls[1].imagePolicy.explicitScope, 'all');
  assert.equal(deps.buildCalls[1].imagePolicy.must, true);
  assert.equal(botMessages(result.group).every((bot) => bot.meta.imageRequests.length === 1), true);
});

await test('T42 让 TA 发张图：按钮 meta 直接指定目标成员，只有目标成员 must（正文不靠关键词猜测）', async () => {
  const state = makeState();
  const base = makeGroup({ settings: { memberImageMode: 'asked' } });
  const trigger = {
    ...userMessage('@乙 来一张', 'user-ask'),
    mentions: ['m2'],
    meta: { explicitImageRequest: true, askImage: true, imageTargetMemberId: 'm2', source: 'ask-image-button' },
  };
  const group = { ...base, messages: [trigger] };
  const imgBlock = '```img\n{"title":"测试画面","characters":["甲"],"prompt":"a test scene"}\n```';
  const client = createMockClient(({ index }) => ({ content: index === 0 ? `不该发\n${imgBlock}` : `好\n${imgBlock}` }));
  const deps = makeDeps({ plans: [{ order: ['m1', 'm2'], end: true }] });
  const { result } = await executeBurst({ group, state, client, deps, trigger });
  const policies = deps.buildCalls.map((call) => call.imagePolicy);
  assert.equal(policies[0].explicit, false);
  assert.equal(policies[0].allow, false);
  assert.equal(policies[0].must, false);
  assert.equal(policies[1].explicit, true);
  assert.equal(policies[1].explicitScope, 'targeted');
  assert.equal(policies[1].allow, true);
  assert.equal(policies[1].must, true);
  const bots = botMessages(result.group);
  assert.equal(bots[0].meta.imageRequests, undefined, '非目标成员不应发图');
  assert.equal(bots[1].meta.imageRequests.length, 1, '目标成员正常发图');
  assert.equal(result.group.messages.find((message) => message.id === 'user-ask').meta.imageTargetMemberId, 'm2');
});

await test('T42 每群主轮次最多 1 张主动图：同一轮已有成员发图后其余成员不再主动发', async () => {
  const state = makeState();
  const group = withUser(makeGroup({
    settings: { memberImageMode: 'auto', memberImageCooldownTurns: 0 },
  }), '随便聊聊');
  const originalRandom = Math.random;
  Math.random = () => 0;
  try {
    const client = createMockClient(() => ({ content: '今天挺开心的' }));
    const deps = makeDeps({ plans: [{ order: ['m1', 'm2'], end: true }] });
    const { result } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });
    assert.equal(deps.buildCalls.length, 2);
    assert.equal(deps.buildCalls[0].imagePolicy.reason, 'auto-roll');
    assert.equal(deps.buildCalls[0].imagePolicy.allow, true);
    assert.equal(deps.buildCalls[1].imagePolicy.reason, 'turn-image-limit');
    assert.equal(deps.buildCalls[1].imagePolicy.allow, false);
    const bots = botMessages(result.group);
    assert.equal(bots[0].meta.imageRequests.length, 1);
    assert.equal(bots[0].meta.imageFallback, true);
    assert.equal(bots[1].meta.imageRequests, undefined);
  } finally {
    Math.random = originalRandom;
  }
});

await test('runPrivateMessage：模型偶发 PASS 不再原样展示', async () => {
  const state = makeState();
  const group = withUser(makeGroup());
  const member = group.members[0];
  const thread = makePrivateThread([privateUserMessage('在吗')]);
  const client = createMockClient(() => ({ content: 'PASS' }));
  const updates = [];
  const result = await runPrivateMessage({
    group,
    member,
    state,
    thread,
    chatClient: client,
    onUpdate: (updatedThread, event) => updates.push({ thread: updatedThread, event }),
  });
  assert.equal(result.outcome, 'done');
  assert.notEqual(result.content, 'PASS');
  assert.equal(result.content, '……');
  const doneEvent = updates.find((item) => item.event.type === 'private-done');
  assert.ok(doneEvent);
  assert.equal(doneEvent.event.content, '……');
  const assistant = result.thread.messages.find((item) => item.senderType === 'bot');
  assert.equal(assistant.status, 'done');
  assert.notEqual(assistant.content, 'PASS');
  assert.equal(assistant.content, '……');
});

await test('T39 costTracking=false：不累计新的轮次/token/成本，但仍正常生成', async () => {
  const state = makeState();
  const group = withUser(makeGroup({ settings: { costTracking: false } }));
  const client = createMockClient(() => ({ content: '你好' }));
  const deps = makeDeps({ plans: [{ order: ['m1'], end: true }] });
  const { result } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });
  assert.equal(result.replies, 1);
  assert.equal(result.turns, 1);
  assert.equal(result.group.usage.turns, 0);
  assert.equal(result.group.usage.promptTokens, 0);
  assert.equal(result.group.usage.completionTokens, 0);
  assert.equal(result.group.usage.estimatedCost, 0);
  assert.deepEqual(result.group.usage.byMember, {});
});

await test('T39 预算硬停：达到上限后停止后续成员调用并写预算停止系统消息', async () => {
  const state = makeState();
  const group = withUser(makeGroup({
    settings: {
      budgetEnabled: true,
      budgetLimit: 0.000001,
      budgetHardStop: true,
      promptPricePerMillion: 1000000,
      completionPricePerMillion: 1000000,
    },
  }));
  const client = createMockClient(() => ({ content: '第一句回复' }));
  const deps = makeDeps({ plans: [{ order: ['m1', 'm2'], end: true }] });
  const { result } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });
  assert.equal(client.starts.length, 1, '预算硬停后不应继续调用第二位成员');
  assert.equal(result.stopReason, 'budget');
  assert.equal(result.turns, 1);
  assert.equal(result.group.messages.some((message) => message.senderType === 'bot' && message.senderId === 'm2'), false);
  const system = systemMessages(result.group);
  assert.match(system.at(-1)?.content || '', /预算上限/);
  assert.ok(result.group.usage.promptTokens > 0);
});

await test('T39 预算硬停：软限制（budgetHardStop=false）不阻止后续成员调用', async () => {
  const state = makeState();
  const group = withUser(makeGroup({
    settings: {
      budgetEnabled: true,
      budgetLimit: 0.000001,
      budgetHardStop: false,
      promptPricePerMillion: 1000000,
      completionPricePerMillion: 1000000,
    },
  }));
  const client = createMockClient(() => ({ content: '继续回复' }));
  const deps = makeDeps({ plans: [{ order: ['m1', 'm2'], end: true }] });
  const { result } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });
  assert.equal(client.starts.length, 2);
  assert.equal(result.stopReason, 'director-end');
});

await test('T39 私聊 usageEstimate：promptTokens 基于 buildPrivateMessages 完整提示词估算并标记估算来源', async () => {
  const state = makeState();
  const group = withUser(makeGroup());
  const member = group.members[0];
  const thread = makePrivateThread([privateUserMessage('只问一句')]);
  const client = createMockClient(() => ({ content: '私聊回复内容' }));
  const updates = [];
  const result = await runPrivateMessage({
    group,
    member,
    state,
    thread,
    chatClient: client,
    onUpdate: (updatedThread, event) => updates.push({ thread: updatedThread, event }),
  });
  assert.equal(result.outcome, 'done');
  const fullMessages = client.starts[0].messages;
  const expectedPrompt = estimateMessagesTokens(fullMessages);
  assert.ok(result.usageEstimate);
  assert.equal(result.usageEstimate.promptTokens, expectedPrompt);
  assert.equal(result.usageEstimate.promptTokensEstimated, true);
  assert.equal(result.usageEstimate.completionTokens, estimateTokens('私聊回复内容'));
  assert.equal(result.usageEstimate.completionTokensEstimated, true);
  assert.equal(result.usageEstimate.estimatedPromptChars, fullMessages.reduce((sum, item) => sum + String(item.content || '').length, 0));
  assert.ok(result.usageEstimate.promptTokens > estimateTokens('只问一句'), '应包含系统/角色/世界书/上下文，而非仅用户文本');
  const done = updates.find((item) => item.event.type === 'private-done');
  assert.ok(done);
  assert.equal(done.event.usageEstimate.promptTokens, expectedPrompt);
});

await test('T39 私聊预算硬停：群用量已达硬停条件时私聊不再发起请求', async () => {
  const state = makeState();
  const group = withUser(makeGroup({
    settings: {
      budgetEnabled: true,
      budgetLimit: 0.000001,
      budgetHardStop: true,
      promptPricePerMillion: 1000000,
      completionPricePerMillion: 1000000,
    },
    usage: {
      turns: 1, promptTokens: 100, completionTokens: 10, estimatedCost: 0, byMember: {},
    },
  }));
  const member = group.members[0];
  const thread = makePrivateThread([privateUserMessage('还能聊吗')]);
  const client = createMockClient(() => ({ content: '不应调用' }));
  const result = await runPrivateMessage({ group, member, state, thread, chatClient: client });
  assert.equal(result.outcome, 'error');
  assert.match(result.error, /预算上限/);
  assert.equal(client.starts.length, 0);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
