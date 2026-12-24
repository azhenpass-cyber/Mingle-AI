/**
 * G08 群聊设置/成本/备用统计测试（可并行部分）。
 * 纯逻辑 + 面板源码静态检查；不启动 Electron、不调用真实 API、不写用户数据。
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  COST_LIMITS,
  COST_SETTING_KEYS,
  DEFAULT_COST_SETTINGS,
  USAGE_CHARS_PER_TOKEN,
  accumulateUsage,
  clearGroupUsage,
  clearUsage,
  createDefaultCostSettings,
  createEmptyUsage,
  createFailureStats,
  estimateUsageCost,
  estimateUsageFromMessages,
  evaluateBudget,
  formatTokenCount,
  formatUsageCost,
  isDefaultCostSettings,
  mergeFailureStats,
  mergeGroupUsage,
  mergeUsage,
  normalizeCostSettings,
  normalizeFailureStats,
  normalizeGroupUsage,
  normalizeUsage,
  recordError,
  recordFailureEvent,
  recordFallback,
  recordMemberUsage,
  recordRetry,
  resolveUsageTokens,
  summarizeFailureStats,
  summarizeGroupUsage,
  summarizeMemberUsage,
  summarizeUsage,
  updateCostSettings,
} from '../src/groupUsage.js';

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

const MEMBER_A = Object.freeze({ id: 'gm-a', name: '秦书瑶', personaName: '秦书瑶', color: '#337f74', enabled: true, muted: false });
const MEMBER_B = Object.freeze({ id: 'gm-b', name: '林晚', personaName: '林晚', color: '#ca7158', enabled: true, muted: true });

function makeGroup(overrides = {}) {
  return {
    id: 'group-test',
    name: '测试群',
    members: [MEMBER_A, MEMBER_B],
    settings: { replyMode: 'smart', costTracking: true },
    usage: {
      turns: 3,
      promptTokens: 1000,
      completionTokens: 500,
      estimatedCost: 0,
      byMember: {
        'gm-a': { turns: 2, promptTokens: 700, completionTokens: 300, cost: 0 },
        'gm-b': { turns: 1, promptTokens: 300, completionTokens: 200, cost: 0 },
      },
    },
    ...overrides,
  };
}

const near = (actual, expected, epsilon = 1e-9) => {
  assert.ok(Math.abs(actual - expected) < epsilon, `expected ${expected}, got ${actual}`);
};

// ---------------------------------------------------------------------------
// 用量归一 / 合并 / 累计 / 清空
// ---------------------------------------------------------------------------

test('createEmptyUsage 返回独立空用量，byMember 不共享引用', () => {
  const first = createEmptyUsage();
  const second = createEmptyUsage();
  assert.deepEqual(first, {
    turns: 0,
    promptTokens: 0,
    completionTokens: 0,
    estimatedCost: 0,
    estimatedPromptChars: 0,
    estimatedCompletionChars: 0,
    privateTurns: 0,
    privatePromptTokens: 0,
    privateCompletionTokens: 0,
    privateEstimatedCost: 0,
    byMember: {},
  });
  first.byMember['gm-a'] = { turns: 1 };
  first.turns = 9;
  assert.deepEqual(second.byMember, {});
  assert.equal(second.turns, 0);
});

test('normalizeUsage：null/字符串/数组/数字等非法输入返回零用量', () => {
  for (const raw of [null, undefined, 'abc', 42, true, [], [1, 2]]) {
    assert.deepEqual(normalizeUsage(raw), createEmptyUsage());
  }
});

test('normalizeUsage：负数/小数/字符串/危险成员键都被安全归一', () => {
  const dirty = normalizeUsage({
    turns: 'bad',
    promptTokens: -5,
    completionTokens: 1.9,
    estimatedCost: 'NaN',
    byMember: {
      ' gm-a ': { turns: -2, promptTokens: '8', completionTokens: 'x', cost: 'x' },
      __proto__: { turns: 9 },
      constructor: { turns: 9 },
      prototype: { turns: 9 },
      gmBad: 'not-an-object',
    },
  });
  assert.equal(dirty.turns, 0);
  assert.equal(dirty.promptTokens, 0);
  assert.equal(dirty.completionTokens, 1);
  assert.equal(dirty.estimatedCost, 0);
  assert.deepEqual(Object.keys(dirty.byMember), ['gm-a']);
  assert.deepEqual(dirty.byMember['gm-a'], {
    turns: 0,
    promptTokens: 8,
    completionTokens: 0,
    cost: 0,
    estimatedPromptChars: 0,
    estimatedCompletionChars: 0,
    privateTurns: 0,
    privatePromptTokens: 0,
    privateCompletionTokens: 0,
    privateCost: 0,
  });
  assert.equal(dirty.privateTurns, 0);
  assert.equal(dirty.privatePromptTokens, 0);
  assert.equal(dirty.privateCompletionTokens, 0);
  assert.equal(dirty.privateEstimatedCost, 0);
  assert.equal(Object.prototype.polluted, undefined);
});

test('normalizeUsage：兼容 G01 字段与 G04 的字符字段，且不共享引用', () => {
  const raw = {
    turns: 2,
    promptTokens: 10,
    completionTokens: 20,
    estimatedCost: 0.5,
    estimatedPromptChars: 40,
    estimatedCompletionChars: 80,
    byMember: {
      'gm-a': {
        turns: 2,
        promptTokens: 10,
        completionTokens: 20,
        cost: 0.5,
        estimatedPromptChars: 40,
        estimatedCompletionChars: 80,
      },
    },
  };
  const frozen = deepFreeze(raw);
  const normalized = normalizeUsage(frozen);
  assert.deepEqual(normalized, {
    turns: 2,
    promptTokens: 10,
    completionTokens: 20,
    estimatedCost: 0.5,
    estimatedPromptChars: 40,
    estimatedCompletionChars: 80,
    privateTurns: 0,
    privatePromptTokens: 0,
    privateCompletionTokens: 0,
    privateEstimatedCost: 0,
    byMember: {
      'gm-a': {
        turns: 2,
        promptTokens: 10,
        completionTokens: 20,
        cost: 0.5,
        estimatedPromptChars: 40,
        estimatedCompletionChars: 80,
        privateTurns: 0,
        privatePromptTokens: 0,
        privateCompletionTokens: 0,
        privateCost: 0,
      },
    },
  });
  assert.notEqual(normalized.byMember, raw.byMember);
  assert.notEqual(normalized.byMember['gm-a'], raw.byMember['gm-a']);
  assert.deepEqual(normalizeUsage(normalized), normalized);
});

test('normalizeUsage：接受群对象并读取 group.usage；别名（snake_case/input/output）可识别', () => {
  const group = deepFreeze({
    id: 'g1',
    usage: {
      turnCount: '3',
      prompt_tokens: '100',
      inputTokens: 999,
      completion_tokens: 50,
      outputTokens: 999,
      total_cost: '0.25',
      promptChars: '40',
      byMember: {
        'gm-a': { turnCount: 2, input_tokens: 60, output_tokens: 20, estimatedCost: '0.1' },
      },
    },
  });
  const normalized = normalizeGroupUsage(group);
  assert.equal(normalized.turns, 3);
  assert.equal(normalized.promptTokens, 100);
  assert.equal(normalized.completionTokens, 50);
  assert.equal(normalized.estimatedCost, 0.25);
  assert.equal(normalized.estimatedPromptChars, 40);
  assert.equal(normalized.byMember['gm-a'].turns, 2);
  assert.equal(normalized.byMember['gm-a'].promptTokens, 60);
  assert.equal(normalized.byMember['gm-a'].completionTokens, 20);
  assert.equal(normalized.byMember['gm-a'].cost, 0.1);
});

test('mergeUsage/mergeGroupUsage：合计与成员都相加，支持数组，不修改冻结入参', () => {
  const left = deepFreeze({
    turns: 1,
    promptTokens: 100,
    completionTokens: 10,
    estimatedCost: 0.1,
    estimatedPromptChars: 40,
    estimatedCompletionChars: 8,
    byMember: {
      'gm-a': { turns: 1, promptTokens: 100, completionTokens: 10, cost: 0.1, estimatedPromptChars: 40, estimatedCompletionChars: 8 },
    },
  });
  const right = deepFreeze({
    turns: 2,
    promptTokens: 200,
    completionTokens: 20,
    estimatedCost: 0.2,
    estimatedPromptChars: 80,
    estimatedCompletionChars: 16,
    byMember: {
      'gm-a': { turns: 1, promptTokens: 50, completionTokens: 5, cost: 0.05, estimatedPromptChars: 20, estimatedCompletionChars: 4 },
      'gm-b': { turns: 1, promptTokens: 150, completionTokens: 15, cost: 0.15, estimatedPromptChars: 60, estimatedCompletionChars: 12 },
    },
  });
  const merged = mergeUsage(left, right);
  assert.equal(merged.turns, 3);
  assert.equal(merged.promptTokens, 300);
  assert.equal(merged.completionTokens, 30);
  assert.equal(merged.estimatedCost, 0.3);
  assert.equal(merged.estimatedPromptChars, 120);
  assert.equal(merged.estimatedCompletionChars, 24);
  assert.equal(merged.byMember['gm-a'].turns, 2);
  assert.equal(merged.byMember['gm-a'].promptTokens, 150);
  assert.equal(merged.byMember['gm-a'].cost, 0.15);
  assert.equal(merged.byMember['gm-b'].turns, 1);
  assert.equal(merged.byMember['gm-b'].cost, 0.15);
  assert.deepEqual(mergeUsage([left, right]), merged);
  assert.deepEqual(mergeGroupUsage(left, right), merged);
  assert.deepEqual(mergeUsage(), createEmptyUsage());
  assert.equal(left.turns, 1);
  assert.equal(right.byMember['gm-a'].turns, 1);
});

test('accumulateUsage 累计本轮；recordMemberUsage 同时累计合计与成员', () => {
  const base = deepFreeze({
    turns: 1,
    promptTokens: 10,
    completionTokens: 5,
    estimatedCost: 0,
    byMember: { 'gm-a': { turns: 1, promptTokens: 10, completionTokens: 5, cost: 0 } },
  });
  const accumulated = accumulateUsage(base, { turns: 1, promptTokens: 100, completionTokens: 20, estimatedCost: 0.3 });
  assert.equal(accumulated.turns, 2);
  assert.equal(accumulated.promptTokens, 110);
  assert.equal(accumulated.completionTokens, 25);
  assert.equal(accumulated.estimatedCost, 0.3);
  assert.equal(accumulated.byMember['gm-a'].turns, 1);

  const withMember = recordMemberUsage(base, 'gm-b', {
    turns: 1,
    promptTokens: 30,
    completionTokens: 7,
    cost: 0.02,
    estimatedPromptChars: 120,
    estimatedCompletionChars: 28,
  });
  assert.equal(withMember.turns, 2);
  assert.equal(withMember.promptTokens, 40);
  assert.equal(withMember.completionTokens, 12);
  assert.equal(withMember.estimatedCost, 0.02);
  assert.equal(withMember.estimatedPromptChars, 120);
  assert.equal(withMember.estimatedCompletionChars, 28);
  assert.deepEqual(withMember.byMember['gm-b'], {
    turns: 1,
    promptTokens: 30,
    completionTokens: 7,
    cost: 0.02,
    estimatedPromptChars: 120,
    estimatedCompletionChars: 28,
    privateTurns: 0,
    privatePromptTokens: 0,
    privateCompletionTokens: 0,
    privateCost: 0,
  });
  assert.equal(withMember.byMember['gm-a'].turns, 1);
  assert.equal(base.turns, 1);
});

test('recordMemberUsage：危险/非法 memberId 不写成员行，非法 delta 不崩', () => {
  const base = deepFreeze({
    turns: 1,
    promptTokens: 10,
    completionTokens: 5,
    estimatedCost: 0,
    byMember: { 'gm-a': { turns: 1, promptTokens: 10, completionTokens: 5, cost: 0 } },
  });
  const invalid = recordMemberUsage(base, '__proto__', { turns: 1, promptTokens: 10 });
  assert.equal(invalid.turns, 2);
  assert.equal(invalid.promptTokens, 20);
  assert.deepEqual(Object.keys(invalid.byMember), ['gm-a']);
  assert.equal(Object.prototype.polluted, undefined);

  const badDelta = recordMemberUsage(null, 'gm-x', null);
  assert.deepEqual(badDelta, createEmptyUsage());
  const noMember = recordMemberUsage(base, '', { turns: 1, promptTokens: 5, cost: 'x' });
  assert.equal(noMember.turns, 2);
  assert.equal(noMember.promptTokens, 15);
  assert.equal(noMember.estimatedCost, 0);
  assert.deepEqual(Object.keys(noMember.byMember), ['gm-a']);
});

test('clearUsage/clearGroupUsage：清空用量且不改入参、保留群其它字段', () => {
  const group = deepFreeze(makeGroup());
  const cleared = clearGroupUsage(group);
  assert.notEqual(cleared, group);
  assert.deepEqual(cleared.usage, createEmptyUsage());
  assert.equal(cleared.name, group.name);
  assert.equal(cleared.settings.replyMode, 'smart');
  assert.equal(group.usage.turns, 3);
  assert.equal(group.usage.byMember['gm-a'].turns, 2);
  assert.deepEqual(clearUsage(group), createEmptyUsage());
  assert.equal(clearGroupUsage(null), null);
});

// ---------------------------------------------------------------------------
// token 解析与成本估算
// ---------------------------------------------------------------------------

test('resolveUsageTokens：已有 token 优先，否则按字符/比例向上取整；支持每成员', () => {
  const usage = {
    promptTokens: 0,
    completionTokens: 0,
    estimatedPromptChars: 100,
    estimatedCompletionChars: 20,
    byMember: {
      'gm-a': { promptTokens: 30, completionTokens: 0, cost: 0, estimatedPromptChars: 100, estimatedCompletionChars: 20 },
      'gm-b': { promptTokens: 0, completionTokens: 0, cost: 0, estimatedPromptChars: 0, estimatedCompletionChars: 20 },
    },
  };
  const resolved = resolveUsageTokens(usage);
  // T39：只有字符数时的兜底口径统一为中文/混合保守值 1.6（旧口径 4 会低估中文 2.5 倍）。
  assert.equal(USAGE_CHARS_PER_TOKEN, 1.6);
  assert.equal(resolved.charsPerToken, USAGE_CHARS_PER_TOKEN);
  assert.equal(resolved.promptTokens, 63); // 100 / 1.6
  assert.equal(resolved.completionTokens, 13); // 20 / 1.6
  assert.equal(resolved.totalTokens, 76);
  assert.equal(resolved.promptTokensEstimated, true);
  assert.equal(resolved.completionTokensEstimated, true);
  assert.equal(resolved.byMember['gm-a'].promptTokens, 30);
  assert.equal(resolved.byMember['gm-a'].promptTokensEstimated, false);
  assert.equal(resolved.byMember['gm-a'].completionTokens, 13);
  assert.equal(resolved.byMember['gm-a'].completionTokensEstimated, true);
  assert.equal(resolved.byMember['gm-b'].promptTokens, 0);
  assert.equal(resolved.byMember['gm-b'].completionTokens, 13);

  const real = resolveUsageTokens({ promptTokens: 123, completionTokens: 7, estimatedPromptChars: 9999, estimatedCompletionChars: 9999 });
  assert.equal(real.promptTokens, 123);
  assert.equal(real.completionTokens, 7);
  assert.equal(real.promptTokensEstimated, false);
  assert.equal(real.completionTokensEstimated, false);

  const custom = resolveUsageTokens({ estimatedPromptChars: 100, estimatedCompletionChars: 20 }, { charsPerToken: 10 });
  assert.equal(custom.promptTokens, 10);
  assert.equal(custom.completionTokens, 2);

  // T39：执行器用统一估算直接写入 token 并带 estimated 标记时，即使 promptTokens > 0 也标为估算。
  const flagged = resolveUsageTokens({
    promptTokens: 100,
    completionTokens: 20,
    promptTokensEstimated: true,
    completionTokensEstimated: true,
  });
  assert.equal(flagged.promptTokensEstimated, true);
  assert.equal(flagged.completionTokensEstimated, true);
  const realOnly = resolveUsageTokens({ promptTokens: 100, completionTokens: 20 });
  assert.equal(realOnly.promptTokensEstimated, false);
  assert.equal(realOnly.completionTokensEstimated, false);
});

test('estimateUsageCost：默认单价 0；配置单价后按每百万 token 计算合计与成员成本', () => {
  const usage = {
    turns: 1,
    promptTokens: 1000000,
    completionTokens: 2000000,
    estimatedCost: 0,
    byMember: {
      'gm-a': { turns: 1, promptTokens: 500000, completionTokens: 1000000, cost: 0 },
    },
  };
  const free = estimateUsageCost(usage);
  assert.equal(free.estimatedCost, 0);
  assert.equal(free.priceBasedCost, 0);
  assert.equal(free.costSource, 'none');

  const priced = estimateUsageCost(usage, { promptPricePerMillion: 2, completionPricePerMillion: 3 });
  assert.equal(priced.estimatedCost, 8);
  assert.equal(priced.priceBasedCost, 8);
  assert.equal(priced.recordedCost, 0);
  assert.equal(priced.costSource, 'configured');
  assert.equal(priced.promptPricePerMillion, 2);
  assert.equal(priced.completionPricePerMillion, 3);
  assert.equal(priced.byMember['gm-a'].cost, 4);
  assert.equal(priced.byMember['gm-a'].priceBasedCost, 4);
  assert.equal(priced.byMember['gm-a'].costSource, 'configured');

  const nested = estimateUsageCost(usage, { costSettings: { promptPricePerMillion: 2, completionPricePerMillion: 3 }, charsPerToken: 5 });
  assert.equal(nested.estimatedCost, 8);
});

test('estimateUsageCost：接口记录的成本优先于单价估算；成员成本缺失时用成员记录值兜底', () => {
  const recorded = {
    turns: 1,
    promptTokens: 1000000,
    completionTokens: 1000000,
    estimatedCost: 0.75,
    byMember: {
      'gm-a': { turns: 1, promptTokens: 1000000, completionTokens: 1000000, cost: 0.5 },
    },
  };
  const cost = estimateUsageCost(recorded, { promptPricePerMillion: 100, completionPricePerMillion: 100 });
  assert.equal(cost.recordedCost, 0.75);
  assert.equal(cost.priceBasedCost, 200);
  assert.equal(cost.estimatedCost, 0.75);
  assert.equal(cost.costSource, 'recorded');
  assert.equal(cost.byMember['gm-a'].recordedCost, 0.5);
  assert.equal(cost.byMember['gm-a'].priceBasedCost, 200);
  assert.equal(cost.byMember['gm-a'].cost, 0.5);
  assert.equal(cost.byMember['gm-a'].costSource, 'recorded');

  const memberOnly = {
    turns: 1,
    promptTokens: 0,
    completionTokens: 0,
    estimatedCost: 0,
    byMember: { 'gm-a': { turns: 1, promptTokens: 1000000, completionTokens: 0, cost: 0.25 } },
  };
  const fallback = estimateUsageCost(memberOnly, { promptPricePerMillion: 100, completionPricePerMillion: 0 });
  assert.equal(fallback.recordedCost, 0.25);
  assert.equal(fallback.estimatedCost, 0.25);
  assert.equal(fallback.costSource, 'recorded');
  assert.equal(fallback.promptTokens, 1000000);
  assert.equal(fallback.priceBasedCost, 100);
  assert.equal(fallback.byMember['gm-a'].cost, 0.25);
});

test('estimateUsageFromMessages：复用 G01 字符口径估算 token，再按配置单价算成本', () => {
  const messages = [
    { senderType: 'user', senderId: 'user', content: '12345678' },
    { senderType: 'bot', senderId: 'gm-a', content: 'abcd' },
  ];
  const usage = estimateUsageFromMessages(messages, {
    costSettings: { promptPricePerMillion: 1000000, completionPricePerMillion: 500000 },
  });
  assert.equal(usage.turns, 1);
  assert.equal(usage.promptTokens, 2);
  assert.equal(usage.completionTokens, 1);
  assert.equal(usage.estimatedPromptChars, 8);
  assert.equal(usage.estimatedCompletionChars, 4);
  assert.equal(usage.estimatedCost, 2.5);
  assert.equal(usage.byMember['gm-a'].cost, 2.5);
  assert.equal(usage.byMember['gm-a'].promptTokens, 2);
  assert.equal(usage.byMember['gm-a'].completionTokens, 1);

  const free = estimateUsageFromMessages(messages);
  assert.equal(free.turns, 1);
  assert.equal(free.estimatedCost, 0);
  assert.deepEqual(estimateUsageFromMessages([]), createEmptyUsage());
});

// ---------------------------------------------------------------------------
// 汇总（每群 / 每成员）
// ---------------------------------------------------------------------------

test('summarizeUsage：空群给出空状态、成员行与默认预算状态', () => {
  const group = deepFreeze({
    id: 'g-empty',
    name: '空群',
    members: [MEMBER_A, MEMBER_B],
    usage: createEmptyUsage(),
    settings: { costTracking: true },
  });
  const summary = summarizeUsage(group);
  assert.equal(summary.groupId, 'g-empty');
  assert.equal(summary.groupName, '空群');
  assert.equal(summary.hasUsage, false);
  assert.equal(summary.turns, 0);
  assert.equal(summary.promptTokens, 0);
  assert.equal(summary.completionTokens, 0);
  assert.equal(summary.estimatedCost, 0);
  assert.equal(summary.costSource, 'none');
  assert.equal(summary.members.length, 2);
  assert.equal(summary.members[0].name, '秦书瑶');
  assert.equal(summary.members[0].hasUsage, false);
  assert.equal(summary.members[1].name, '林晚');
  assert.equal(summary.members[1].muted, true);
  assert.equal(summary.budget.status, 'disabled');
  assert.equal(summary.costSettings.costTracking, true);
  assert.deepEqual(summarizeGroupUsage(group), summary);
});

test('summarizeUsage：按群成员顺序汇总轮次/token/成本，并按设置判断预算', () => {
  const group = deepFreeze(makeGroup({
    settings: {
      replyMode: 'smart',
      costTracking: true,
      promptPricePerMillion: 1,
      completionPricePerMillion: 2,
      budgetEnabled: true,
      budgetLimit: 0.01,
      budgetWarnRatio: 0.8,
      budgetHardStop: false,
    },
  }));
  const summary = summarizeUsage(group);
  assert.equal(summary.hasUsage, true);
  assert.equal(summary.turns, 3);
  assert.equal(summary.promptTokens, 1000);
  assert.equal(summary.completionTokens, 500);
  assert.equal(summary.totalTokens, 1500);
  assert.equal(summary.recordedCost, 0);
  near(summary.priceBasedCost, 0.002, 1e-12);
  near(summary.estimatedCost, 0.002, 1e-12);
  assert.equal(summary.costSource, 'configured');
  assert.equal(summary.members.length, 2);
  assert.equal(summary.members[0].name, '秦书瑶');
  assert.equal(summary.members[0].turns, 2);
  near(summary.members[0].cost, 0.0013, 1e-12);
  assert.equal(summary.members[0].costSource, 'configured');
  assert.equal(summary.members[1].name, '林晚');
  assert.equal(summary.members[1].turns, 1);
  near(summary.members[1].cost, 0.0007, 1e-12);
  assert.equal(summary.budget.enabled, true);
  assert.equal(summary.budget.status, 'ok');
  assert.equal(summary.budget.shouldWarn, false);
  assert.equal(summary.budget.shouldBlock, false);
  near(summary.budget.remaining, 0.008, 1e-12);
});

test('summarizeUsage：未知成员追加在群成员之后；旧数据只有合计数时补“未归属成员”行', () => {
  const withUnknown = deepFreeze(makeGroup({
    usage: {
      turns: 4,
      promptTokens: 1500,
      completionTokens: 700,
      estimatedCost: 0,
      byMember: {
        'gm-a': { turns: 2, promptTokens: 700, completionTokens: 300, cost: 0 },
        'gm-z': { turns: 1, promptTokens: 500, completionTokens: 200, cost: 0 },
        'gm-b': { turns: 1, promptTokens: 300, completionTokens: 200, cost: 0 },
      },
    },
  }));
  const summary = summarizeUsage(withUnknown);
  assert.deepEqual(summary.members.map((row) => row.memberId), ['gm-a', 'gm-b', 'gm-z']);
  assert.equal(summary.members[2].name, 'gm-z');
  assert.equal(summary.members[2].unknown, true);
  assert.equal(summary.members[2].turns, 1);

  const legacy = deepFreeze(makeGroup({
    usage: { turns: 2, promptTokens: 100, completionTokens: 50, estimatedCost: 0.4, byMember: {} },
  }));
  const legacySummary = summarizeUsage(legacy);
  assert.equal(legacySummary.hasUsage, true);
  assert.equal(legacySummary.members.length, 3);
  const unassigned = legacySummary.members[2];
  assert.equal(unassigned.memberId, '');
  assert.equal(unassigned.name, '未归属成员');
  assert.equal(unassigned.hasUsage, true);
  assert.equal(unassigned.turns, 2);
  assert.equal(unassigned.totalTokens, 150);
  assert.equal(unassigned.cost, 0.4);
  assert.equal(unassigned.costSource, 'recorded');
});

test('summarizeMemberUsage：取单成员摘要；不存在或非法 id 返回 null', () => {
  const group = deepFreeze(makeGroup());
  const row = summarizeMemberUsage(group, 'gm-b');
  assert.equal(row.memberId, 'gm-b');
  assert.equal(row.name, '林晚');
  assert.equal(row.turns, 1);
  assert.equal(row.promptTokens, 300);
  assert.equal(row.completionTokens, 200);
  assert.equal(summarizeMemberUsage(group, 'gm-missing'), null);
  assert.equal(summarizeMemberUsage(group, ''), null);
  assert.equal(summarizeMemberUsage(group, null), null);
});

test('summarizeUsage：群级成本设置覆盖通用 settings 的同类字段，并保留 costTracking', () => {
  const group = deepFreeze(makeGroup({
    settings: { replyMode: 'smart', costTracking: false, promptPricePerMillion: 1 },
    costSettings: { promptPricePerMillion: 5, budgetEnabled: true, budgetLimit: 100 },
  }));
  const summary = summarizeUsage(group);
  assert.equal(summary.costSettings.costTracking, false);
  assert.equal(summary.costSettings.promptPricePerMillion, 5);
  assert.equal(summary.costSettings.budgetEnabled, true);
  assert.equal(summary.costSettings.budgetLimit, 100);
  near(summary.estimatedCost, 1000 / 1000000 * 5, 1e-12);

  const overridden = summarizeUsage(group, { costSettings: { promptPricePerMillion: 10, budgetEnabled: false } });
  assert.equal(overridden.costSettings.promptPricePerMillion, 10);
  assert.equal(overridden.costSettings.budgetEnabled, false);
  assert.equal(overridden.costSettings.costTracking, true);
  near(overridden.estimatedCost, 0.01, 1e-12);
  assert.equal(summary.estimatedCost < overridden.estimatedCost, true);
});

// ---------------------------------------------------------------------------
// 成本设置 / 预算
// ---------------------------------------------------------------------------

test('normalizeCostSettings：默认值、别名、嵌套 budget、布尔兼容与范围夹紧', () => {
  assert.deepEqual(normalizeCostSettings(null), DEFAULT_COST_SETTINGS);
  assert.deepEqual(normalizeCostSettings('bad'), DEFAULT_COST_SETTINGS);
  assert.deepEqual(createDefaultCostSettings(), DEFAULT_COST_SETTINGS);
  assert.deepEqual(normalizeCostSettings({}), DEFAULT_COST_SETTINGS);
  for (const key of COST_SETTING_KEYS) assert.ok(Object.prototype.hasOwnProperty.call(DEFAULT_COST_SETTINGS, key));
  assert.equal(COST_LIMITS.budgetWarnRatio.defaultValue, 0.8);

  const parsed = normalizeCostSettings({
    promptPrice: '1.5',
    completionPerMillion: 2,
    costTracking: 'false',
    budget: { enabled: true, limit: '10', hardStop: 'true', warnRatio: 0.5 },
    unknown: 'dropped',
  });
  assert.equal(parsed.costTracking, false);
  assert.equal(parsed.promptPricePerMillion, 1.5);
  assert.equal(parsed.completionPricePerMillion, 2);
  assert.equal(parsed.budgetEnabled, true);
  assert.equal(parsed.budgetLimit, 10);
  assert.equal(parsed.budgetHardStop, true);
  assert.equal(parsed.budgetWarnRatio, 0.5);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed, 'unknown'), false);

  const clamped = normalizeCostSettings({
    promptPricePerMillion: -5,
    completionPricePerMillion: 999999999999,
    budgetLimit: -1,
    budgetWarnRatio: 5,
    budgetEnabled: 'yes',
  });
  assert.equal(clamped.promptPricePerMillion, 0);
  assert.equal(clamped.completionPricePerMillion, 1000000);
  assert.equal(clamped.budgetLimit, 0);
  assert.equal(clamped.budgetWarnRatio, 1);
  assert.equal(clamped.budgetEnabled, false);
  assert.equal(clamped.costTracking, true);
});

test('updateCostSettings：保留非成本字段且不改入参；isDefaultCostSettings 正确识别默认值', () => {
  const settings = deepFreeze({ replyMode: 'smart', allowBotToBot: true });
  const updated = updateCostSettings(settings, { promptPricePerMillion: 2, budgetEnabled: true, budgetLimit: 5 });
  assert.equal(updated.replyMode, 'smart');
  assert.equal(updated.allowBotToBot, true);
  assert.equal(updated.promptPricePerMillion, 2);
  assert.equal(updated.budgetEnabled, true);
  assert.equal(updated.budgetLimit, 5);
  assert.equal(updated.completionPricePerMillion, 0);
  assert.equal(settings.promptPricePerMillion, undefined);
  assert.equal(updateCostSettings(null, { budgetLimit: 3 }).budgetLimit, 3);
  assert.equal(isDefaultCostSettings({}), true);
  assert.equal(isDefaultCostSettings({ replyMode: 'all' }), true);
  assert.equal(isDefaultCostSettings({ promptPricePerMillion: 0 }), true);
  assert.equal(isDefaultCostSettings({ promptPricePerMillion: 0.001 }), false);
  assert.equal(isDefaultCostSettings({ costTracking: false }), false);
  assert.equal(isDefaultCostSettings({ budgetEnabled: true, budgetLimit: 5 }), false);
});

test('evaluateBudget：关闭/上限 0 为 disabled；80% 提醒、超上限、剩余/百分比正确', () => {
  const usageAt = (cost) => ({ turns: 1, promptTokens: 0, completionTokens: 0, estimatedCost: cost, byMember: {} });
  const settings = { budgetEnabled: true, budgetLimit: 10, budgetWarnRatio: 0.8, budgetHardStop: false };

  let budget = evaluateBudget(usageAt(0), settings);
  assert.equal(budget.status, 'ok');
  assert.equal(budget.enabled, true);
  assert.equal(budget.configured, true);
  assert.equal(budget.remaining, 10);
  assert.equal(budget.percent, 0);
  assert.equal(budget.shouldWarn, false);
  assert.equal(budget.shouldBlock, false);

  budget = evaluateBudget(usageAt(7.99), settings);
  assert.equal(budget.status, 'ok');

  budget = evaluateBudget(usageAt(8), settings);
  assert.equal(budget.status, 'warning');
  assert.equal(budget.shouldWarn, true);
  assert.equal(budget.shouldBlock, false);
  assert.equal(budget.atLimit, false);
  near(budget.remaining, 2, 1e-9);

  budget = evaluateBudget(usageAt(10), settings);
  assert.equal(budget.status, 'warning');
  assert.equal(budget.atLimit, true);
  assert.equal(budget.remaining, 0);
  assert.equal(budget.shouldWarn, true);
  assert.equal(budget.shouldBlock, false);

  budget = evaluateBudget(usageAt(10.5), settings);
  assert.equal(budget.status, 'exceeded');
  assert.equal(budget.exceeded, true);
  assert.equal(budget.remaining, 0);
  assert.equal(budget.shouldWarn, true);
  assert.equal(budget.shouldBlock, false);
  assert.ok(budget.message.includes('超出'));

  budget = evaluateBudget(usageAt(1), { budgetEnabled: false, budgetLimit: 10 });
  assert.equal(budget.status, 'disabled');
  assert.equal(budget.enabled, false);
  assert.equal(budget.configured, false);
  assert.equal(budget.shouldWarn, false);
  assert.equal(budget.shouldBlock, false);

  budget = evaluateBudget(usageAt(1), { budgetEnabled: true, budgetLimit: 0 });
  assert.equal(budget.status, 'disabled');
  assert.equal(budget.configured, true);
  assert.equal(budget.enabled, false);
  assert.ok(budget.message.includes('上限为 0'));
});

test('evaluateBudget：硬停只在到达/超过上限时 shouldBlock；群对象会读取群设置与 usage', () => {
  const usageAt = (cost) => ({ turns: 1, promptTokens: 0, completionTokens: 0, estimatedCost: cost, byMember: {} });
  const hard = { budgetEnabled: true, budgetLimit: 10, budgetWarnRatio: 0.8, budgetHardStop: true };
  assert.equal(evaluateBudget(usageAt(7), hard).shouldBlock, false);
  const atLimit = evaluateBudget(usageAt(10), hard);
  assert.equal(atLimit.status, 'warning');
  assert.equal(atLimit.shouldBlock, true);
  const over = evaluateBudget(usageAt(11), hard);
  assert.equal(over.status, 'exceeded');
  assert.equal(over.shouldBlock, true);

  const group = deepFreeze(makeGroup({
    settings: {
      costTracking: true,
      promptPricePerMillion: 1,
      completionPricePerMillion: 2,
      budgetEnabled: true,
      budgetLimit: 0.002,
      budgetWarnRatio: 0.8,
      budgetHardStop: true,
    },
  }));
  const fromGroup = evaluateBudget(group);
  assert.equal(fromGroup.enabled, true);
  assert.equal(fromGroup.status, 'warning');
  assert.equal(fromGroup.atLimit, true);
  near(fromGroup.spent, 0.002, 1e-12);
  assert.equal(fromGroup.shouldBlock, true);
  assert.equal(group.usage.turns, 3);
});

// ---------------------------------------------------------------------------
// 备用接口 / 失败统计
// ---------------------------------------------------------------------------

test('recordFallback/recordError/recordRetry：累计合计与成员，支持通用事件与空成员', () => {
  const zero = createFailureStats();
  assert.deepEqual(zero, { fallbacks: 0, errors: 0, retries: 0, byMember: {} });

  const first = recordFallback(zero, 'gm-a');
  assert.deepEqual(zero, { fallbacks: 0, errors: 0, retries: 0, byMember: {} });
  assert.equal(first.fallbacks, 1);
  assert.equal(first.byMember['gm-a'].fallbacks, 1);

  let stats = recordFallback(first, 'gm-a', 2);
  stats = recordError(stats, 'gm-b');
  stats = recordRetry(stats, 'gm-a', 3);
  stats = recordFailureEvent(stats, 'error', '', 2);
  assert.equal(stats.fallbacks, 3);
  assert.equal(stats.errors, 3);
  assert.equal(stats.retries, 3);
  assert.deepEqual(stats.byMember['gm-a'], { fallbacks: 3, errors: 0, retries: 3 });
  assert.deepEqual(stats.byMember['gm-b'], { fallbacks: 0, errors: 1, retries: 0 });
  assert.equal(Object.keys(stats.byMember).length, 2);

  const unchanged = recordFailureEvent(stats, 'unknown', 'gm-a', 5);
  assert.deepEqual(unchanged, stats);
  const zeroCount = recordFailureEvent(stats, 'error', 'gm-a', 0);
  assert.deepEqual(zeroCount, stats);
  const fromNull = recordFallback(null);
  assert.deepEqual(fromNull, { fallbacks: 1, errors: 0, retries: 0, byMember: {} });
  const protoAttempt = recordFailureEvent(stats, 'error', '__proto__', 1);
  assert.equal(Object.prototype.hasOwnProperty.call(protoAttempt.byMember, '__proto__'), false);
  assert.equal(Object.keys(protoAttempt.byMember).length, 2);
  assert.equal(protoAttempt.errors, 4);
});

test('normalizeFailureStats/mergeFailureStats：识别别名、过滤危险/非法项，不修改冻结入参', () => {
  const raw = deepFreeze({
    fallback: 2,
    failures: 3,
    retry: 4,
    byMember: {
      ' gm-a ': { fallbackCount: 1, errorCount: 2, retryCount: 3 },
      constructor: { errors: 99 },
      gmBad: 'nope',
    },
  });
  const normalized = normalizeFailureStats(raw);
  assert.equal(normalized.fallbacks, 2);
  assert.equal(normalized.errors, 3);
  assert.equal(normalized.retries, 4);
  assert.deepEqual(Object.keys(normalized.byMember), ['gm-a']);
  assert.deepEqual(normalized.byMember['gm-a'], { fallbacks: 1, errors: 2, retries: 3 });

  const left = deepFreeze({ fallbacks: 1, byMember: { 'gm-a': { fallbacks: 1, errors: 1 } } });
  const right = deepFreeze({ errors: 2, retries: 1, byMember: { 'gm-a': { fallbacks: 2 }, 'gm-b': { errors: 1 } } });
  const merged = mergeFailureStats(left, right);
  assert.equal(merged.fallbacks, 3);
  assert.equal(merged.errors, 3);
  assert.equal(merged.retries, 1);
  assert.deepEqual(merged.byMember['gm-a'], { fallbacks: 3, errors: 1, retries: 0 });
  assert.deepEqual(merged.byMember['gm-b'], { fallbacks: 0, errors: 1, retries: 0 });
  assert.deepEqual(mergeFailureStats([left, right]), merged);
  assert.deepEqual(mergeFailureStats(), createFailureStats());
  assert.deepEqual(normalizeFailureStats(null), createFailureStats());
  assert.equal(left.byMember['gm-a'].fallbacks, 1);
});

test('summarizeFailureStats：群对象读 failureStats 并带成员名；空统计不报失败', () => {
  const group = deepFreeze({
    id: 'g-fail',
    name: '失败群',
    members: [MEMBER_A, MEMBER_B],
    failureStats: {
      fallbacks: 2,
      errors: 5,
      byMember: {
        'gm-a': { fallbacks: 2, errors: 1 },
        'gm-z': { errors: 4 },
      },
    },
  });
  const summary = summarizeFailureStats(group);
  assert.equal(summary.hasFailures, true);
  assert.equal(summary.fallbacks, 2);
  assert.equal(summary.errors, 5);
  assert.equal(summary.retries, 0);
  assert.equal(summary.total, 7);
  assert.deepEqual(summary.members.map((row) => row.memberId), ['gm-a', 'gm-b', 'gm-z']);
  assert.equal(summary.members[0].name, '秦书瑶');
  assert.equal(summary.members[0].total, 3);
  assert.equal(summary.members[1].total, 0);
  assert.equal(summary.members[2].name, 'gm-z');
  assert.equal(summary.members[2].errors, 4);
  assert.equal(summary.members[2].total, 4);

  const empty = summarizeFailureStats({ members: [MEMBER_A] });
  assert.equal(empty.hasFailures, false);
  assert.equal(empty.total, 0);
  assert.equal(empty.members[0].name, '秦书瑶');
  assert.equal(empty.members[0].total, 0);
  const fromGroupWithoutStats = summarizeFailureStats({ id: 'g', members: [MEMBER_A, MEMBER_B], usage: createEmptyUsage() });
  assert.equal(fromGroupWithoutStats.hasFailures, false);
});

// ---------------------------------------------------------------------------
// 显示辅助与源码检查
// ---------------------------------------------------------------------------

test('formatUsageCost/formatTokenCount：显示占位安全、去尾零、千分位', () => {
  assert.equal(formatUsageCost(0), '0');
  assert.equal(formatUsageCost(0.000014), '0.000014');
  assert.equal(formatUsageCost(0.01), '0.01');
  assert.equal(formatUsageCost(1.23456789), '1.234568');
  assert.equal(formatUsageCost(-3), '0');
  assert.equal(formatUsageCost('bad'), '0');
  assert.equal(formatTokenCount(0), '0');
  assert.equal(formatTokenCount(1234), '1,234');
  assert.equal(formatTokenCount('1000000'), '1,000,000');
  assert.equal(formatTokenCount(-5), '0');
  assert.equal(formatTokenCount(12.6), '13');
});

test('源码检查：groupUsage.js 纯 ESM，不碰 React/Electron/网络/密钥/存储', () => {
  const source = readProjectFile('src/groupUsage.js');
  assert.ok(!/from ['"](react|react-dom|electron)['"]/.test(source));
  assert.ok(!/from ['"]\.\.?\/(App|main|GroupChat)/.test(source));
  assert.ok(!/fetch\s*\(|window\.mingle|localStorage|startChat\s*\(|document\.|navigator\.|XMLHttpRequest/.test(source));
  assert.ok(!/apiKey|api_key|secretKey|secret_key|accessToken|access_token/.test(source));
  assert.ok(/from '\.\/groupChatCore\.js'/.test(source));
  assert.ok(/export function normalizeUsage/.test(source));
  assert.ok(/export function summarizeUsage/.test(source));
  assert.ok(/export function evaluateBudget/.test(source));
  assert.ok(/export function normalizeCostSettings/.test(source));
  assert.ok(/export function recordFailureEvent/.test(source));
});

test('源码检查：GroupCostPanel.jsx 与 groupCost.css 独立可挂载、只用主题变量、无网络/密钥访问', () => {
  assert.ok(existsSync(resolve(ROOT, 'src/GroupCostPanel.jsx')));
  assert.ok(existsSync(resolve(ROOT, 'src/groupCost.css')));
  const panel = readProjectFile('src/GroupCostPanel.jsx');
  const css = readProjectFile('src/groupCost.css');

  assert.ok(/export default function GroupCostPanel/.test(panel));
  assert.ok(/from '\.\/groupUsage\.js'/.test(panel));
  assert.ok(/import '\.\/groupCost\.css'/.test(panel));
  for (const prop of ['group', 'usage', 'settings', 'costSettings', 'onReset', 'onChange', 'onToast', 'disabled']) {
    assert.ok(panel.includes(prop), `panel should accept prop ${prop}`);
  }
  assert.ok(/summary\.members/.test(panel));
  assert.ok(/hasUsage/.test(panel));
  assert.ok(/暂无用量记录/.test(panel));
  assert.ok(/清空用量/.test(panel));
  assert.ok(/成本估算设置/.test(panel));
  assert.ok(!/window\.mingle|localStorage|fetch\s*\(|startChat\s*\(|from ['"]electron['"]/.test(panel));
  assert.ok(!/apiKey|api_key|secretKey|secret_key|accessToken|access_token/.test(panel));
  assert.ok(!/window\.mingle|https?:\/\//.test(css));
  assert.ok(/\.gcp-panel/.test(css));
  assert.ok(/var\(--t-/.test(css));
  const variables = [...css.matchAll(/var\((--[a-z0-9-]+)/g)].map((match) => match[1]);
  assert.ok(variables.length > 0);
  assert.ok(variables.every((name) => name.startsWith('--t-')), `non theme variables: ${variables.filter((name) => !name.startsWith('--t-')).join(',')}`);
});

console.log(`\n${passed} group settings/cost tests passed.`);
