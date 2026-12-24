/**
 * T39 统一 Token 估算 / 预设与世界书体积提示 / 群成本口径 纯逻辑测试。
 * 不启动 Electron、不调用真实接口、不写用户数据。
 *
 * 建议接入（由集成者更新 package.json）：
 *   "test:token": "node scripts/test-token-estimate.mjs"
 * 并加入 npm test 链。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  CJK_CHARS_PER_TOKEN,
  LEGACY_CHARS_PER_TOKEN,
  LATIN_CHARS_PER_TOKEN,
  SIZE_TOKEN_DANGER_THRESHOLD,
  SIZE_TOKEN_WARN_THRESHOLD,
  TOKEN_ESTIMATE_NOTE,
  countTextClasses,
  estimateTokens,
  estimateTokensFromChars,
  formatPresetSizeText,
  formatWorldBookSizeText,
  summarizePresetSize,
  summarizeWorldBookSize,
} from '../src/tokenEstimate.js';
import {
  USAGE_CHARS_PER_TOKEN,
  createEmptyUsage,
  normalizeUsage,
  recordPrivateUsage,
  resolveUsageTokens,
  summarizeUsage,
} from '../src/groupUsage.js';
import {
  createDefaultGroupSettings,
  normalizeGroupChat,
  normalizeGroupSettings,
} from '../src/groupChatCore.js';

const read = (relativePath) => fs.readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8');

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

const near = (actual, expected, epsilon = 1e-9) => {
  assert.ok(Math.abs(actual - expected) < epsilon, `expected ${expected}, got ${actual}`);
};

// ---------------------------------------------------------------------------
// 统一估算 helper
// ---------------------------------------------------------------------------

test('常量与标注：统一为中文 1.6 字/token、英文 4 字符/token，标注「估算，不是账单」', () => {
  assert.equal(CJK_CHARS_PER_TOKEN, 1.6);
  assert.equal(LATIN_CHARS_PER_TOKEN, 4);
  assert.equal(LEGACY_CHARS_PER_TOKEN, 1.6);
  assert.equal(USAGE_CHARS_PER_TOKEN, 1.6);
  assert.equal(TOKEN_ESTIMATE_NOTE, '估算，不是账单');
  assert.equal(SIZE_TOKEN_WARN_THRESHOLD, 20000);
  assert.equal(SIZE_TOKEN_DANGER_THRESHOLD, 40000);
});

test('estimateTokens：空值 0，中文/英文/混合文本按统一口径向上取整', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens(null), 0);
  assert.equal(estimateTokens(undefined), 0);
  assert.equal(estimateTokens('a'.repeat(8)), 2);
  assert.equal(estimateTokens('a'.repeat(16)), 4);
  assert.equal(estimateTokens('你'.repeat(8)), 5); // ceil(8 / 1.6)
  assert.equal(estimateTokens('你'.repeat(16)), 10);
  assert.equal(estimateTokens(`${'你'.repeat(8)}${'a'.repeat(8)}`), 7); // ceil(5 + 2)
  assert.equal(estimateTokens('你好，世界！'), Math.ceil(6 / 1.6));
  // 混合：中文标点也按 CJK 字符计
  assert.equal(estimateTokens('你好，hello'), Math.ceil(3 / 1.6 + 5 / 4));
  // 不修改入参、超长文本按块扫描结果稳定
  assert.equal(estimateTokens('a'.repeat(5000)), Math.ceil(5000 / 4));
});

test('countTextClasses：正确区分 CJK 与其它字符', () => {
  assert.deepEqual(countTextClasses('你a好b'), { cjk: 2, other: 2, total: 4 });
  assert.deepEqual(countTextClasses(''), { cjk: 0, other: 0, total: 0 });
  assert.deepEqual(countTextClasses('，。！？'), { cjk: 4, other: 0, total: 4 });
});

test('estimateTokensFromChars：旧字段兜底默认 1.6，显式 charsPerToken 兼容旧口径', () => {
  assert.equal(estimateTokensFromChars(0), 0);
  assert.equal(estimateTokensFromChars(-10), 0);
  assert.equal(estimateTokensFromChars(100), 63); // ceil(100 / 1.6)
  assert.equal(estimateTokensFromChars(100, 4), 25);
  assert.equal(estimateTokensFromChars(100, 10), 10);
  assert.equal(estimateTokensFromChars(100, 0), 63); // 非法按默认
});

// ---------------------------------------------------------------------------
// 预设 / 世界书体积摘要
// ---------------------------------------------------------------------------

const makePreset = (entries) => ({ name: '测试预设', entries });

test('summarizePresetSize：只统计启用条目进入 token 估算，字符/条目数完整', () => {
  const preset = makePreset([
    { id: 'a', name: '系统', content: '你'.repeat(16), enabled: true, role: 'system', position: 'system' },
    { id: 'b', name: '停用', content: 'a'.repeat(100), enabled: false, role: 'system', position: 'system' },
    { id: 'c', name: '示例', content: 'hello', enabled: true, role: 'user', position: 'system' },
  ]);
  const summary = summarizePresetSize(preset);
  assert.equal(summary.kind, 'preset');
  assert.equal(summary.totalEntries, 3);
  assert.equal(summary.enabledEntries, 2);
  assert.equal(summary.enabledChars, 16 + 5);
  assert.equal(summary.totalChars, 16 + 100 + 5);
  assert.equal(summary.estimatedTokens, estimateTokens(`${'你'.repeat(16)}\n\nhello`));
  assert.equal(summary.status, 'ok');
  assert.equal(summary.note, '估算，不是账单');
  assert.match(formatPresetSizeText(summary), /启用 2\/3 条/);
  assert.match(formatPresetSizeText(summary), /估算，不是账单/);
});

test('summarizePresetSize：旧预设仅有 systemPrompt 时按 1 条统计', () => {
  const summary = summarizePresetSize({ name: '旧预设', systemPrompt: '旧系统提示词'.repeat(4) });
  assert.equal(summary.totalEntries, 1);
  assert.equal(summary.enabledEntries, 1);
  assert.equal(summary.enabledChars, '旧系统提示词'.repeat(4).length);
  assert.equal(summary.estimatedTokens, estimateTokens('旧系统提示词'.repeat(4)));
});

test('summarizePresetSize：20k/40k token 阈值标黄/标红（可传自定义阈值）', () => {
  // 用 1.6 字/token 构造恰好超过阈值的文本（中文 32001 字 ≈ 20001 tokens）。
  const warnText = '字'.repeat(Math.ceil(20000 * 1.6) + 1);
  const warn = summarizePresetSize(makePreset([{ content: warnText, enabled: true }]));
  assert.equal(warn.overWarn, true);
  assert.equal(warn.overDanger, false);
  assert.equal(warn.status, 'warn');
  assert.equal(warn.statusLabel, '体积偏大');

  const dangerText = '字'.repeat(Math.ceil(40000 * 1.6) + 1);
  const danger = summarizePresetSize(makePreset([{ content: dangerText, enabled: true }]));
  assert.equal(danger.overWarn, true);
  assert.equal(danger.overDanger, true);
  assert.equal(danger.status, 'danger');
  assert.equal(danger.statusLabel, '体积过大');

  const custom = summarizePresetSize(
    makePreset([{ content: '你'.repeat(80), enabled: true }]),
    { warnThreshold: 50, dangerThreshold: 200 },
  );
  assert.equal(custom.status, 'warn');
  const customDanger = summarizePresetSize(
    makePreset([{ content: '你'.repeat(400), enabled: true }]),
    { warnThreshold: 50, dangerThreshold: 200 },
  );
  assert.equal(customDanger.status, 'danger');
});

test('summarizePresetSize：停用的大条目不计入估算，不会误报', () => {
  const preset = makePreset([
    { content: '你'.repeat(10), enabled: true },
    { content: '你'.repeat(100000), enabled: false },
  ]);
  const summary = summarizePresetSize(preset);
  assert.equal(summary.estimatedTokens, estimateTokens('你'.repeat(10)));
  assert.equal(summary.status, 'ok');
  assert.equal(summary.totalChars, 10 + 100000);
});

test('summarizeWorldBookSize：启用条目、启用常驻条目、字符与估算 token', () => {
  const book = {
    name: '测试世界书',
    entries: [
      { id: '1', name: '常驻', content: '世界观设定'.repeat(10), constant: true, enabled: true },
      { id: '2', name: '关键词', content: '人物设定'.repeat(5), constant: false, enabled: true },
      { id: '3', name: '停用常驻', content: '不会生效'.repeat(20), constant: true, enabled: false },
      { id: '4', name: '停用', content: 'a'.repeat(50), constant: false, enabled: false },
    ],
  };
  const summary = summarizeWorldBookSize(book);
  assert.equal(summary.kind, 'worldbook');
  assert.equal(summary.totalEntries, 4);
  assert.equal(summary.enabledEntries, 2);
  assert.equal(summary.constantEntries, 1);
  assert.equal(summary.totalConstantEntries, 2);
  assert.equal(summary.enabledChars, '世界观设定'.repeat(10).length + '人物设定'.repeat(5).length);
  assert.equal(summary.totalChars, '世界观设定'.repeat(10).length + '人物设定'.repeat(5).length + '不会生效'.repeat(20).length + 50);
  assert.equal(summary.estimatedTokens, estimateTokens(`${'世界观设定'.repeat(10)}\n\n${'人物设定'.repeat(5)}`));
  assert.equal(summary.status, 'ok');
  assert.equal(summary.note, '估算，不是账单');
  assert.match(formatWorldBookSizeText(summary), /启用 2\/4 条/);
  assert.match(formatWorldBookSizeText(summary), /常驻 1 条/);
});

test('summarizeWorldBookSize：空世界书/异常输入安全，超大启用内容标红', () => {
  const empty = summarizeWorldBookSize(null);
  assert.equal(empty.totalEntries, 0);
  assert.equal(empty.enabledEntries, 0);
  assert.equal(empty.constantEntries, 0);
  assert.equal(empty.estimatedTokens, 0);
  assert.equal(empty.status, 'ok');

  const huge = summarizeWorldBookSize({
    entries: [{ content: '字'.repeat(Math.ceil(40000 * 1.6) + 1), enabled: true, constant: true }],
  });
  assert.equal(huge.status, 'danger');
  assert.equal(huge.overDanger, true);
});

// ---------------------------------------------------------------------------
// 群设置 / 用量口径与来源标记
// ---------------------------------------------------------------------------

test('groupChatCore：成本/预算设置仅在显式存在时保留并归一化；旧群默认 settings 形状不变', () => {
  const oldShape = createDefaultGroupSettings();
  assert.equal('budgetEnabled' in oldShape, false);
  assert.equal('promptPricePerMillion' in oldShape, false);
  assert.equal(oldShape.costTracking, true);

  const saved = normalizeGroupSettings({
    costTracking: true,
    promptPricePerMillion: 2,
    completionPricePerMillion: 3,
    budgetEnabled: true,
    budgetLimit: 5,
    budgetHardStop: true,
    budgetWarnRatio: 0.5,
    apiKey: 'sk-should-drop',
  });
  assert.equal(saved.promptPricePerMillion, 2);
  assert.equal(saved.completionPricePerMillion, 3);
  assert.equal(saved.budgetEnabled, true);
  assert.equal(saved.budgetLimit, 5);
  assert.equal(saved.budgetHardStop, true);
  assert.equal(saved.budgetWarnRatio, 0.5);
  assert.equal('apiKey' in saved, false);

  const clamped = normalizeGroupSettings({
    promptPricePerMillion: -5,
    completionPricePerMillion: 'bad',
    budgetLimit: 999999999999,
    budgetWarnRatio: 99,
  });
  assert.equal(clamped.promptPricePerMillion, 0);
  assert.equal(clamped.completionPricePerMillion, 0);
  assert.equal(clamped.budgetLimit, 1000000000);
  assert.equal(clamped.budgetWarnRatio, 1);

  // 经 normalizeGroupChat 保存/加载后仍保留成本字段
  const group = normalizeGroupChat({
    id: 'g-cost', name: '成本群', members: [{ id: 'm1', name: '甲' }],
    settings: { budgetEnabled: true, budgetLimit: 1, budgetHardStop: true, promptPricePerMillion: 2 },
  });
  assert.equal(group.settings.budgetEnabled, true);
  assert.equal(group.settings.budgetLimit, 1);
  assert.equal(group.settings.promptPricePerMillion, 2);
});

test('groupChatCore/groupUsage：重载后保留估算标记与 estimatedPromptChars/CompletionChars 旧字段', () => {
  const group = normalizeGroupChat({
    id: 'g-usage', name: '用量群', members: [{ id: 'm1', name: '甲' }],
    usage: {
      turns: 2, promptTokens: 120, completionTokens: 30, estimatedCost: 0,
      estimatedPromptChars: 200, estimatedCompletionChars: 50,
      promptTokensEstimated: true, completionTokensEstimated: true,
      byMember: {
        m1: {
          turns: 2, promptTokens: 120, completionTokens: 30, cost: 0,
          estimatedPromptChars: 200, estimatedCompletionChars: 50,
          promptTokensEstimated: true, completionTokensEstimated: true,
        },
      },
    },
  });
  assert.equal(group.usage.estimatedPromptChars, 200);
  assert.equal(group.usage.estimatedCompletionChars, 50);
  assert.equal(group.usage.promptTokensEstimated, true);
  assert.equal(group.usage.completionTokensEstimated, true);
  assert.equal(group.usage.byMember.m1.estimatedPromptChars, 200);
  assert.equal(group.usage.byMember.m1.promptTokensEstimated, true);
  assert.equal(group.usage.byMember.m1.completionTokensEstimated, true);

  // 旧数据（没有这些字段）归一化后形状不变
  const legacy = normalizeUsage({
    turns: 1, promptTokens: 10, completionTokens: 5, estimatedCost: 0,
    byMember: { m1: { turns: 1, promptTokens: 10, completionTokens: 5, cost: 0 } },
  });
  assert.equal('promptTokensEstimated' in legacy, false);
  assert.equal('promptTokensEstimated' in legacy.byMember.m1, false);
});

test('resolveUsageTokens/summarizeUsage：显式估算标记与字符兜底都能在面板标注按字符估算', () => {
  const usage = normalizeUsage({
    turns: 1, promptTokens: 100, completionTokens: 20, estimatedCost: 0,
    promptTokensEstimated: true,
    byMember: { m1: { turns: 1, promptTokens: 100, completionTokens: 20, cost: 0, promptTokensEstimated: true } },
  });
  const summary = summarizeUsage({ id: 'g', name: '群', members: [{ id: 'm1', name: '甲' }], usage });
  assert.equal(summary.promptTokensEstimated, true);
  assert.equal(summary.members[0].promptTokensEstimated, true);
  assert.equal(summary.members[0].completionTokensEstimated, false);

  const charsOnly = resolveUsageTokens({ estimatedPromptChars: 32, estimatedCompletionChars: 8 });
  assert.equal(charsOnly.promptTokens, 20); // 32 / 1.6
  assert.equal(charsOnly.completionTokens, 5); // 8 / 1.6
  assert.equal(charsOnly.promptTokensEstimated, true);
  assert.equal(charsOnly.completionTokensEstimated, true);
});

test('recordPrivateUsage：保留估算来源标记与字符数，并把私聊计入总计/private 单列', () => {
  const base = createEmptyUsage();
  const next = recordPrivateUsage(base, 'm1', {
    turns: 1,
    promptTokens: 250,
    completionTokens: 40,
    promptTokensEstimated: true,
    completionTokensEstimated: true,
    estimatedPromptChars: 400,
    estimatedCompletionChars: 64,
  });
  assert.equal(next.turns, 1);
  assert.equal(next.promptTokens, 250);
  assert.equal(next.completionTokens, 40);
  assert.equal(next.privateTurns, 1);
  assert.equal(next.privatePromptTokens, 250);
  assert.equal(next.privateCompletionTokens, 40);
  assert.equal(next.promptTokensEstimated, true);
  assert.equal(next.completionTokensEstimated, true);
  assert.equal(next.estimatedPromptChars, 400);
  assert.equal(next.estimatedCompletionChars, 64);
  assert.equal(next.byMember.m1.privatePromptTokens, 250);
  assert.equal(next.byMember.m1.promptTokensEstimated, true);
  assert.equal(next.byMember.m1.estimatedPromptChars, 400);
  // 不修改入参
  assert.equal(base.turns, 0);
  assert.deepEqual(base.byMember, {});
});

// ---------------------------------------------------------------------------
// 源码检查：统一口径/挂载/透传接线（构建期也能发现回退）
// ---------------------------------------------------------------------------

test('源码检查：统一估算已接入 promptBudget/worldinfo/groupChatCore/groupUsage', () => {
  const promptBudget = read('src/promptBudget.js');
  const worldinfo = read('src/worldinfo.js');
  const core = read('src/groupChatCore.js');
  const usage = read('src/groupUsage.js');
  assert.ok(promptBudget.includes("from './tokenEstimate.js'"));
  assert.ok(promptBudget.includes('summarizePreSendBudget'));
  assert.ok(worldinfo.includes("from './tokenEstimate.js'"));
  assert.ok(worldinfo.includes('estimateTokens(chunk)'));
  assert.equal(worldinfo.includes('CHARS_PER_TOKEN = 1.6'), false);
  assert.ok(core.includes("from './tokenEstimate.js'"));
  assert.ok(core.includes('estimateTokens(content)'));
  assert.ok(usage.includes("from './tokenEstimate.js'"));
  assert.ok(usage.includes('LEGACY_CHARS_PER_TOKEN'));
});

test('源码检查：预设/世界书体积提示与发送前预检 UI 接入', () => {
  const library = read('src/library.jsx');
  const app = read('src/App.jsx');
  const settings = read('src/settings.jsx');
  assert.ok(library.includes('summarizePresetSize(item)'));
  assert.ok(library.includes('summarizeWorldBookSize(item)'));
  assert.ok(library.includes('itemSize.statusLabel'));
  assert.ok(library.includes('draftSizeText'));
  assert.ok(app.includes('summarizePresetSize(imported)'));
  assert.ok(app.includes('summarizeWorldBookSize(imported)'));
  assert.ok(app.includes('已导入预设') && app.includes('体积'));
  assert.ok(app.includes('token-precheck'));
  assert.ok(app.includes('换轻量预设'));
  assert.ok(app.includes('裁剪历史并发送'));
  assert.ok(app.includes('仍然发送'));
  assert.ok(app.includes('裁剪历史无法降低固定块'));
  assert.ok(settings.includes('统一估算') || settings.includes('统一估算'));
  assert.ok(settings.includes('.token-precheck') || read('src/settings.css').includes('.token-precheck'));
});

test('源码检查：GroupCostPanel 挂载 + main.cjs usage 透传 + runner 预算读取', () => {
  const groupChat = read('src/GroupChat.jsx');
  const costPanel = read('src/GroupCostPanel.jsx');
  const main = read('main.cjs');
  const runner = read('src/groupRunner.js');
  assert.ok(groupChat.includes('GroupCostPanel'));
  assert.ok(groupChat.includes("label: '成本'"));
  assert.ok(groupChat.includes('onResetUsage'));
  assert.ok(costPanel.includes('总计含私聊'));
  assert.ok(costPanel.includes('其中：私聊'));
  assert.ok(costPanel.includes('估算，不是账单'));
  assert.equal(costPanel.includes('需执行器接入后才会真正中止'), false);
  assert.ok(main.includes('readProviderUsage'));
  assert.ok(main.includes('usage: result.usage || null'));
  assert.ok(main.includes('usage: providerUsage'));
  assert.ok(runner.includes('evaluateBudget'));
  assert.ok(runner.includes('normalizeCostSettings'));
  assert.ok(runner.includes('costTrackingEnabled'));
  assert.ok(runner.includes('usageEstimate'));
});

console.log(`\n${passed} token estimate / cost guard tests passed.`);
