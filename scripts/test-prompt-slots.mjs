import assert from 'node:assert/strict';
import { buildChatMessages, normalizePersona } from '../src/characters.js';
import { normalizePreset, presetImportFromRaw, presetPromptOf } from '../src/library.js';
import { cardToPersona, isCharacterCardPayload } from '../src/cardimport.js';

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

test('预设：ST 导入保留 user/assistant 示例与 Post-History 位置', () => {
  const preset = presetImportFromRaw({
    name: 'ST 槽位测试',
    prompts: [
      { identifier: 'main', name: '主提示', role: 'system', content: 'SYS_MAIN' },
      { identifier: 'jailbreak', name: '历史后', role: 'system', content: 'SYS_POST' },
      { identifier: 'example-user', name: '用户示例', role: 'user', content: 'USER_EXAMPLE' },
      { identifier: 'example-assistant', name: '助手示例', role: 'assistant', content: 'ASSISTANT_EXAMPLE' },
    ],
    prompt_order: [{ character_id: 100001, order: [
      { identifier: 'main', enabled: true }, { identifier: 'jailbreak', enabled: true },
      { identifier: 'example-user', enabled: true }, { identifier: 'example-assistant', enabled: true },
    ] }],
  }, 'slots.json');
  assert.equal(preset.entries.length, 4);
  assert.equal(preset.entries.find((entry) => entry.name === '历史后').position, 'postHistory');
  assert.equal(preset.entries.find((entry) => entry.name === '用户示例').role, 'user');
  assert.equal(preset.entries.find((entry) => entry.name === '助手示例').role, 'assistant');
  assert.equal(presetPromptOf(preset), 'SYS_MAIN');
});

test('预设：文本补全 jailbreak_prompt 进入 Post-History 槽位', () => {
  const preset = presetImportFromRaw({ name: '文本预设', system_prompt: 'MAIN', jailbreak_prompt: 'POST' }, 'text.json');
  assert.equal(preset.entries.find((entry) => entry.name === 'Post-History 指令')?.position, 'postHistory');
  assert.equal(presetPromptOf(preset), 'MAIN');
});

test('提示词构建：顺序为 system → 示例 → 作者注 → 历史 → Post-History → 平台锁', () => {
  const persona = normalizePersona({
    name: '测试角色',
    systemPrompt: 'PERSONA_SYSTEM',
    exampleMessages: [{ role: 'user', content: 'PERSONA_EXAMPLE' }],
  });
  const preset = normalizePreset({
    name: '槽位预设',
    entries: [
      { id: 's1', name: '系统', content: 'PRESET_SYSTEM', enabled: true, role: 'system', position: 'system' },
      { id: 'u1', name: '用户示例', content: 'PRESET_USER_EXAMPLE', enabled: true, role: 'user', position: 'system' },
      { id: 'a1', name: '助手示例', content: 'PRESET_ASSISTANT_EXAMPLE', enabled: true, role: 'assistant', position: 'system' },
      { id: 'n1', name: '作者注', content: 'AUTHOR_NOTE', enabled: true, role: 'system', position: 'authorNote' },
      { id: 'p1', name: '历史后', content: 'POST_HISTORY', enabled: true, role: 'system', position: 'postHistory' },
    ],
  });
  const messages = buildChatMessages(persona, [{ role: 'user', content: 'HISTORY_USER' }], {
    preset,
    worldInfo: 'WORLD',
    userName: '用户',
  });
  const roles = messages.map((item) => item.role).join(',');
  const contents = messages.map((item) => item.content).join('\n');
  assert.equal(roles, 'system,user,user,assistant,system,user,system,system');
  assert.match(messages[0].content, /PERSONA_SYSTEM/);
  assert.match(messages[0].content, /PRESET_SYSTEM/);
  assert.equal(messages.find((item) => item.content === 'PERSONA_EXAMPLE')?.role, 'user');
  assert.equal(messages.find((item) => item.content === 'PRESET_USER_EXAMPLE')?.role, 'user');
  assert.equal(messages.find((item) => item.content === 'PRESET_ASSISTANT_EXAMPLE')?.role, 'assistant');
  assert.equal(messages.find((item) => item.content === 'AUTHOR_NOTE')?.role, 'system');
  assert.equal(messages.find((item) => item.content === 'HISTORY_USER')?.role, 'user');
  assert.equal(messages.find((item) => item.content === 'POST_HISTORY')?.role, 'system');
  assert.match(messages.at(-1).content, /平台级 · 角色身份锁/);
  assert.match(messages.at(-1).content, /平台级 · 角色身份锁/);
  assert.equal(contents.indexOf('AUTHOR_NOTE') < contents.indexOf('HISTORY_USER'), true);
  assert.equal(contents.indexOf('HISTORY_USER') < contents.indexOf('POST_HISTORY'), true);
  assert.equal(contents.indexOf('POST_HISTORY') < contents.indexOf('平台级 · 角色身份锁'), true);
});

test('提示词构建：角色卡 post_history_instructions 独立进入历史后插槽', () => {
  const rawCard = {
    name: '卡片角色', description: '角色描述', first_mes: '你好', post_history_instructions: 'CARD_POST_HISTORY',
    mes_example: '<START>\n{{user}}: 嗨\n{{char}}: 你好',
  };
  assert.equal(isCharacterCardPayload(rawCard), true);
  const persona = normalizePersona(cardToPersona(rawCard));
  assert.equal(persona.postHistoryInstructions, 'CARD_POST_HISTORY');
  assert.equal(persona.systemPrompt.includes('CARD_POST_HISTORY'), false);
  const messages = buildChatMessages(persona, [{ role: 'user', content: 'HISTORY_USER' }], {});
  const postIndex = messages.findIndex((item) => item.content === 'CARD_POST_HISTORY');
  const historyIndex = messages.findIndex((item) => item.content === 'HISTORY_USER');
  assert.equal(postIndex > historyIndex, true);
  assert.match(messages.at(-1).content, /平台级 · 角色身份锁/);
});

test('预设：旧 systemPrompt 兼容与禁用条目不参与插槽', () => {
  const legacy = { name: '旧预设', systemPrompt: 'LEGACY_SYSTEM' };
  const messages = buildChatMessages(normalizePersona({ name: '角色' }), [], { preset: legacy });
  assert.match(messages[0].content, /LEGACY_SYSTEM/);
  const preset = normalizePreset({
    name: '禁用条目',
    entries: [
      { id: 'a', content: 'DISABLED_NOTE', enabled: false, role: 'system', position: 'postHistory' },
      { id: 'b', content: 'DISABLED_EXAMPLE', enabled: false, role: 'user' },
    ],
  });
  const out = buildChatMessages(normalizePersona({ name: '角色' }), [], { preset });
  assert.equal(out.some((item) => item.content.includes('DISABLED_NOTE') || item.content.includes('DISABLED_EXAMPLE')), false);
});

console.log(`\n${passed} prompt slot tests passed.`);
