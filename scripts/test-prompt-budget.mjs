import assert from 'node:assert/strict';
import { buildChatMessagesWithMeta, normalizePersona } from '../src/characters.js';
import {
  estimateMessagesTokens,
  estimatePromptTokens,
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

test('预算：估算按 1.6 字符/token 向上取整', () => {
  assert.equal(estimatePromptTokens(''), 0);
  assert.equal(estimatePromptTokens('a'.repeat(16)), 10);
  assert.equal(estimateMessagesTokens([{ content: 'a'.repeat(16) }]), 14);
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
    contextTokenBudget: 200,
    maxOutputTokens: 50,
  });
  assert.equal(result.droppedHistoryCount, 2);
  assert.equal(result.keptHistoryCount, 1);
  assert.deepEqual(result.messages, [...fixed, { role: 'user', content: 'NEW' }, ...tail]);
  assert.equal(result.messages.at(-1).content, 'POLICY_LOCK');
  assert.equal(result.estimatedInputTokens <= result.inputBudgetTokens, true);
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

console.log(`\n${passed} prompt budget tests passed.`);
