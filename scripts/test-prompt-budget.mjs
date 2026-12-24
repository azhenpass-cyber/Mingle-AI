import assert from 'node:assert/strict';
import { buildChatMessagesWithMeta, normalizePersona } from '../src/characters.js';
import {
  estimateMessagesTokens,
  estimatePromptTokens,
  summarizePreSendBudget,
  trimChatHistoryToBudget,
} from '../src/promptBudget.js';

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

test('预算：统一估算口径（中文约 1.6 字/token、英文约 4 字符/token）向上取整', () => {
  assert.equal(estimatePromptTokens(''), 0);
  // 英文 16 字符 → 4 tokens；中文 16 字 → 10 tokens；混合 8 中 + 8 英 → ceil(5 + 2) = 7。
  assert.equal(estimatePromptTokens('a'.repeat(16)), 4);
  assert.equal(estimatePromptTokens('你'.repeat(16)), 10);
  assert.equal(estimatePromptTokens(`${'你'.repeat(8)}${'a'.repeat(8)}`), 7);
  // 每条消息额外预留 4 tokens 开销。
  assert.equal(estimateMessagesTokens([{ content: 'a'.repeat(16) }]), 8);
  assert.equal(estimateMessagesTokens([{ content: '你'.repeat(16) }]), 14);
});

test('预算：只从最旧历史开始裁剪，固定块和尾部保护不丢', () => {
  const fixed = [{ role: 'system', content: 'SYSTEM' }];
  const history = [
    { role: 'user', content: 'OLD_1'.repeat(50) },
    { role: 'assistant', content: 'OLD_2'.repeat(50) },
    { role: 'user', content: 'NEW' },
  ];
  const tail = [{ role: 'system', content: 'POLICY_LOCK' }];
  const result = trimChatHistoryToBudget({
    fixedMessages: fixed,
    historyMessages: history,
    tailMessages: tail,
    contextTokenBudget: 100,
    maxOutputTokens: 50,
  });
  assert.equal(result.droppedHistoryCount, 2);
  assert.equal(result.keptHistoryCount, 1);
  assert.deepEqual(result.messages, [...fixed, { role: 'user', content: 'NEW' }, ...tail]);
  assert.equal(result.messages.at(-1).content, 'POLICY_LOCK');
  assert.equal(result.estimatedInputTokens <= result.inputBudgetTokens, true);
  assert.equal(result.fixedBlockTokens > 0, true);
  assert.equal(result.fixedOverBudget, false);
});

test('预算：0 表示不限制，不裁剪任何历史', () => {
  const history = Array.from({ length: 8 }, (_, index) => ({ role: 'user', content: `MESSAGE_${index}`.repeat(20) }));
  const result = trimChatHistoryToBudget({
    fixedMessages: [{ role: 'system', content: 'SYSTEM' }],
    historyMessages: history,
    tailMessages: [{ role: 'system', content: 'GUARD' }],
    contextTokenBudget: 0,
    maxOutputTokens: 1000,
  });
  assert.equal(result.droppedHistoryCount, 0);
  assert.equal(result.keptHistoryCount, 8);
  assert.equal(result.budgetTokens, 0);
  assert.equal(result.messages.length, 10);
});

test('预算：最小预算仍保留最新一条历史且标记 overBudget', () => {
  const result = trimChatHistoryToBudget({
    fixedMessages: [{ role: 'system', content: 'SYSTEM'.repeat(100) }],
    historyMessages: [{ role: 'assistant', content: 'OLDER'.repeat(20) }, { role: 'user', content: 'NEWEST' }],
    tailMessages: [{ role: 'system', content: 'GUARD' }],
    contextTokenBudget: 100,
    maxOutputTokens: 80,
  });
  assert.equal(result.keptHistoryCount, 1);
  assert.equal(result.messages.some((item) => item.content === 'NEWEST'), true);
  assert.equal(result.overBudget, true);
  assert.equal(result.messages.at(-1).content, 'GUARD');
});

test('预算：buildChatMessagesWithMeta 裁剪历史并保留平台锁', () => {
  const persona = normalizePersona({ name: '预算角色', systemPrompt: 'ROLE' });
  const history = [
    { role: 'user', content: 'OLD_USER'.repeat(40) },
    { role: 'assistant', content: 'OLD_ASSISTANT'.repeat(40) },
    { role: 'user', content: 'LATEST_QUESTION' },
  ];
  const result = buildChatMessagesWithMeta(persona, history, {
    preset: { systemPrompt: 'PRESET' },
    worldInfo: 'WORLD',
    contextTokenBudget: 300,
    maxOutputTokens: 100,
  });
  assert.equal(result.budget.budgetTokens, 300);
  assert.equal(result.budget.droppedHistoryCount, 2);
  assert.equal(result.messages.some((item) => item.content === 'LATEST_QUESTION'), true);
  assert.equal(result.messages.some((item) => item.content.includes('OLD_USER')), false);
  assert.match(result.messages[0].content, /ROLE/);
  assert.match(result.messages.at(-1).content, /平台级 · 角色身份锁/);
  assert.equal(result.messages.at(-1).role, 'system');
});

test('预算：不限制时 buildChatMessages 仍保留全部历史与示例', () => {
  const persona = normalizePersona({ name: '无限制角色', exampleMessages: [{ role: 'user', content: 'EXAMPLE' }] });
  const history = [{ role: 'user', content: 'HISTORY_1' }, { role: 'assistant', content: 'HISTORY_2' }];
  const result = buildChatMessagesWithMeta(persona, history, { contextTokenBudget: 0 });
  assert.equal(result.budget.droppedHistoryCount, 0);
  assert.equal(result.messages.some((item) => item.content === 'EXAMPLE'), true);
  assert.equal(result.messages.some((item) => item.content === 'HISTORY_1'), true);
  assert.equal(result.messages.some((item) => item.content === 'HISTORY_2'), true);
});

test('预算：固定块超预算时标记 fixedOverBudget，预检提示裁剪历史无法降低固定块', () => {
  const result = trimChatHistoryToBudget({
    fixedMessages: [{ role: 'system', content: '你'.repeat(200) }],
    historyMessages: [{ role: 'user', content: '历史消息' }],
    tailMessages: [{ role: 'system', content: '平台锁' }],
    contextTokenBudget: 200,
    maxOutputTokens: 100,
  });
  assert.equal(result.fixedOverBudget, true);
  assert.equal(result.overBudget, true);
  const report = summarizePreSendBudget(result);
  assert.equal(report.status, 'fixed-over');
  assert.equal(report.blocked, true);
  assert.equal(report.fixedOverBudget, true);
  assert.equal(report.canTrimHistory, false);
  assert.match(report.message, /裁剪历史无法降低固定块/);
  assert.equal(report.note, '估算，不是账单');
});

test('预检：未设置预算不阻止；固定块可容纳而历史过大时提示自动裁剪', () => {
  const unlimited = summarizePreSendBudget(trimChatHistoryToBudget({
    fixedMessages: [{ role: 'system', content: '固定块' }],
    historyMessages: [{ role: 'user', content: '你好' }],
    contextTokenBudget: 0,
    maxOutputTokens: 0,
  }));
  assert.equal(unlimited.status, 'unlimited');
  assert.equal(unlimited.blocked, false);
  assert.equal(unlimited.canTrimHistory, false);

  const trimmed = summarizePreSendBudget(trimChatHistoryToBudget({
    fixedMessages: [{ role: 'system', content: '固定块' }],
    historyMessages: [
      { role: 'user', content: '很长的历史'.repeat(80) },
      { role: 'assistant', content: '也很长的历史'.repeat(80) },
      { role: 'user', content: '最新问题' },
    ],
    contextTokenBudget: 400,
    maxOutputTokens: 100,
  }));
  assert.equal(trimmed.status, 'trimmed');
  assert.equal(trimmed.blocked, false);
  assert.equal(trimmed.canTrimHistory, true);
  assert.ok(trimmed.droppedHistoryCount > 0);
  assert.match(trimmed.message, /自动裁剪/);
});

test('预检：固定块可容纳但最新输入本身超预算 → blocked 且可裁剪历史（降低输入）', () => {
  const result = trimChatHistoryToBudget({
    fixedMessages: [{ role: 'system', content: '短固定块' }],
    historyMessages: [
      { role: 'user', content: '较早历史'.repeat(20) },
      { role: 'user', content: '超长最新消息'.repeat(200) },
    ],
    contextTokenBudget: 120,
    maxOutputTokens: 40,
  });
  assert.equal(result.fixedOverBudget, false);
  assert.equal(result.overBudget, true);
  const report = summarizePreSendBudget(result);
  assert.equal(report.status, 'over');
  assert.equal(report.blocked, true);
  assert.equal(report.fixedOverBudget, false);
  assert.equal(report.canTrimHistory, true);
  assert.match(report.message, /超出输入预算/);
});

console.log(`\n${passed} prompt budget tests passed.`);
