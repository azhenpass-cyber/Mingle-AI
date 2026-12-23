import assert from 'node:assert/strict';
import { buildChatMessagesWithMeta, normalizePersona } from '../src/characters.js';
import { normalizeSession } from '../src/sessionModel.js';
import { buildMemoryInfo } from '../src/texttools.js';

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

test('结构化记忆：会话重要事实归一化并保留 ID', () => {
  const session = normalizeSession({
    memory: {
      summary: '摘要',
      facts: ['  重要事实一  ', { id: 'f2', text: ' 重要事实二 ', enabled: false }, { content: '  ' }, null],
    },
  });
  assert.equal(session.memory.facts.length, 2);
  assert.equal(session.memory.facts[0].text, '重要事实一');
  assert.equal(session.memory.facts[1].id, 'f2');
  assert.equal(session.memory.facts[1].enabled, false);
});

test('结构化记忆：会话重要事实注入在摘要之前，平台锁仍在最后', () => {
  const messages = buildChatMessagesWithMeta(
    normalizePersona({ name: '角色' }),
    [{ role: 'user', content: '问好' }],
    {
      memoryFacts: ['主角知道钥匙在钟楼', '不能忘记约定的日期'],
      longMemory: '更早摘要',
      memories: '全局记忆',
    },
  ).messages;
  const system = messages[0].content;
  assert.match(system, /【重要事实（固定保留）】/);
  assert.equal(system.indexOf('主角知道钥匙在钟楼') < system.indexOf('更早摘要'), true);
  assert.equal(system.indexOf('更早摘要') < system.indexOf('全局记忆'), true);
  assert.match(messages.at(-1).content, /平台级 · 角色身份锁/);
});

test('结构化记忆：全局重要记忆优先注入并受预算约束', () => {
  const memories = [
    { name: '普通', content: 'A'.repeat(300), enabled: true },
    { name: '关系', content: 'KEY_FACT', enabled: true, pinned: true, category: '人物关系' },
  ];
  const text = buildMemoryInfo(memories, { tokenBudget: 40 });
  assert.equal(text.includes('KEY_FACT'), true);
  assert.equal(text.includes('A'.repeat(300)), false);
  assert.match(text, /【重要｜人物关系｜关系】/);
});

console.log(`\n${passed} structured memory tests passed.`);
