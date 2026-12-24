import assert from 'node:assert/strict';
import { runGroupBurst, cancelGroupBurst, stopGroup, resolveMemberProvider } from '../src/groupRunner.js';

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

  const last = result.group.messages.at(-1);
  assert.equal(last.senderType, 'system');
  assert.equal(last.content, '本轮 AI 对话结束');

  const types = updates.map((update) => update.event.type);
  for (const type of ['burst-start', 'member-start', 'delta', 'member-done', 'system', 'burst-end']) {
    assert.ok(types.includes(type), `缺少事件 ${type}`);
  }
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
  assert.equal(result.group.messages.at(-1).content, '本轮 AI 对话结束');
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
  assert.equal(result.group.messages.at(-1).content, '本轮 AI 对话结束');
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
  assert.equal(result.group.messages.at(-1).content, '本轮 AI 对话结束');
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

await test('导演 end=true 且 order 非空：先执行完 order，再结束并写系统消息，不再续聊', async () => {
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
  const system = systemMessages(result.group);
  assert.equal(system.length, 1);
  assert.equal(system[0].content, '本轮 AI 对话结束');
});

await test('导演返回空 order 时写本轮结束系统消息，不调用任何接口', async () => {
  const state = makeState();
  const group = withUser(makeGroup());
  const client = createMockClient(() => ({ content: '不应调用' }));
  const deps = makeDeps({ plans: [] });
  const { result } = await executeBurst({ group, state, client, deps, trigger: group.messages[0] });

  assert.equal(deps.planCalls.length, 1);
  assert.equal(client.starts.length, 0);
  assert.equal(result.turns, 0);
  assert.equal(result.stopReason, 'empty');
  assert.equal(result.group.messages.at(-1).content, '本轮 AI 对话结束');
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
  assert.equal(usage.promptTokens, 102); // 100 真实 + 8 字符 / 4 = 2 估算
  assert.equal(usage.completionTokens, 23); // 20 真实 + 10 字符 / 4 = 3 估算
  assert.equal(usage.estimatedPromptChars, 16); // 8 * 2 次请求
  assert.equal(usage.estimatedCompletionChars, 30); // 20 + 10
  assert.equal(usage.estimatedCost, 0.01);
  assert.deepEqual(
    { turns: usage.byMember.m1.turns, promptTokens: usage.byMember.m1.promptTokens, completionTokens: usage.byMember.m1.completionTokens, cost: usage.byMember.m1.cost },
    { turns: 1, promptTokens: 100, completionTokens: 20, cost: 0.01 },
  );
  assert.deepEqual(
    { turns: usage.byMember.m2.turns, promptTokens: usage.byMember.m2.promptTokens, completionTokens: usage.byMember.m2.completionTokens },
    { turns: 1, promptTokens: 2, completionTokens: 3 },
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

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
