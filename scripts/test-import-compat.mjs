import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
  cardToPersona, cardToWorldBook, isCharacterCardPayload, parseCharxCharacterCard, unwrapCard,
} from '../src/cardimport.js';
import { normalizeWorldBook, presetImportFromRaw } from '../src/library.js';
import { normalizeRegexImport } from '../src/texttools.js';

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

function makeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const data = Buffer.from(file.data);
    const crc = zlib.crc32 ? zlib.crc32(data) : 0;
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    locals.push(local, data);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centrals.push(central);
    offset += local.length + data.length;
  }
  const centralSize = centrals.reduce((sum, item) => sum + item.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

test('角色卡：SillyTavern V1 / RisuAI 平铺字段与 character_book', () => {
  const raw = {
    char_name: '测试角色',
    char_persona: '冷静的图书管理员',
    world_scenario: '雨夜的图书馆',
    char_greeting: '你好，{{user}}。',
    example_dialogue: '<START>\n{{user}}: 晚上好\n{{char}}: 晚上好。',
    character_book: {
      name: '内置设定',
      entries: {
        one: { keys: ['图书馆', '书'], comment: '地点', content: '图书馆位于校园中央。', constant: true },
      },
    },
  };
  assert.equal(isCharacterCardPayload(raw), true);
  const card = unwrapCard(raw);
  assert.equal(card.name, '测试角色');
  assert.equal(card.first_mes, '你好，{{user}}。');
  const persona = cardToPersona(raw);
  assert.equal(persona.greetings[0], '你好，{{user}}。');
  assert.equal(persona.exampleMessages.length, 2);
  assert.match(persona.systemPrompt, /冷静的图书管理员/);
  const book = cardToWorldBook(raw, persona.name);
  assert.equal(book.entries.length, 1);
  assert.equal(book.entries[0].keywords[0], '图书馆');
  assert.equal(book.entries[0].constant, true);
});

test('世界书：character_book 包装、裸条目表/数组与字段别名', () => {
  const wrapped = normalizeWorldBook({
    data: { character_book: { name: '包装书', entries: { a: { key: ['魔法'], comment: '魔法', content: '魔法说明', disable: true } } } },
  });
  assert.equal(wrapped.entries.length, 1);
  assert.equal(wrapped.entries[0].enabled, false);
  const nonSelective = normalizeWorldBook({ name: '次要关键词测试', entries: [{ key: ['甲'], keysecondary: ['乙'], selective: false, content: '内容' }] });
  assert.deepEqual(nonSelective.entries[0].secondaryKeys, []);
  const bareMap = normalizeWorldBook({ 0: { key: '港口', comment: '港口', content: '港口设定' } });
  assert.equal(bareMap.entries.length, 1);
  const bareArray = normalizeWorldBook([{ key: ['学院'], comment: '学院', content: '学院设定' }]);
  assert.equal(bareArray.entries.length, 1);
});

test('预设：SillyTavern 聊天补全 prompt_order 与默认启用状态', () => {
  const raw = {
    name: 'ST 对话预设',
    temperature: 0.8,
    openai_max_tokens: 2048,
    prompts: [
      { identifier: 'main', name: '主提示', role: 'system', content: '主提示内容' },
      { identifier: 'disabled', name: '关闭提示', role: 'system', content: '不该启用' },
      { identifier: 'user-example', name: '示例', role: 'user', content: '用户示例' },
    ],
    prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }, { identifier: 'disabled', enabled: false }] }],
  };
  const preset = presetImportFromRaw(raw, 'st.json');
  assert.equal(preset.name, 'ST 对话预设');
  assert.equal(preset.entries.length, 3);
  assert.equal(preset.entries[0].enabled, true);
  assert.equal(preset.entries[1].enabled, false);
  const userExample = preset.entries.find((entry) => entry.role === 'user');
  assert.equal(userExample?.content, '用户示例');
  assert.equal(preset.temperature, 0.8);
  assert.equal(preset.maxTokens, 2048);
});

test('预设：SillyTavern 文本补全字段与 Mingle 预设', () => {
  const textPreset = presetImportFromRaw({
    name: '文本预设', system_prompt: '系统规则', new_chat_prompt: '新对话规则', jailbreak_prompt: '补充规则',
  }, 'text.json');
  assert.equal(textPreset.entries.length >= 3, true);
  assert.match(textPreset.systemPrompt, /系统规则/);
  const mingle = presetImportFromRaw({ name: '本地预设', entries: [{ name: '一', content: '内容一', enabled: false }, { name: '二', prompt: '内容二', enabled: true }] });
  assert.equal(mingle.entries.length, 2);
  assert.equal(mingle.entries[0].enabled, false);
  assert.equal(mingle.entries[1].content, '内容二');
});

test('正则：SillyTavern findRegex/disabled 与嵌套扩展', () => {
  const rules = normalizeRegexImport({
    regex_scripts: [
      { scriptName: '去括号', findRegex: '/（[^）]*）/g', replaceString: '', disabled: true },
      { name: '替换名字', findRegex: '/\\{\\{user\\}\\}/g', replaceString: '你', disabled: false },
    ],
  });
  assert.equal(rules.length, 2);
  assert.equal(rules[0].enabled, false);
  assert.equal(rules[0].pattern, '（[^）]*）');
  assert.equal(rules[1].enabled, true);
  const nested = normalizeRegexImport({ data: { extensions: { regex_scripts: [{ scriptName: '嵌套', findRegex: '/a/g', replaceString: 'b' }] } } });
  assert.equal(nested.length, 1);
  assert.equal(nested[0].name, '嵌套');
});

test('CHARX：ZIP 内 card.json 与内嵌资产解析', async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const card = {
    spec: 'chara_card_v3', spec_version: '3.0',
    data: { name: 'Charx 角色', first_mes: '你好', assets: [{ type: 'icon', uri: 'embeded://assets/icon.png', ext: 'png' }] },
  };
  const zip = makeZip([
    { name: 'card.json', data: Buffer.from(JSON.stringify(card)) },
    { name: 'assets/icon.png', data: png },
  ]);
  const parsed = await parseCharxCharacterCard(zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength));
  assert.equal(parsed.data.name, 'Charx 角色');
  assert.match(parsed.data.assets[0].uri, /^data:image\/png;base64,/);
});

let passed = 0;
for (const [name, fn] of tests) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    console.error(`FAIL  ${name}`);
    throw error;
  }
}
console.log(`\n${passed} tests passed.`);
