import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildChatMessages, buildChatMessagesWithMeta, normalizePersona } from '../src/characters.js';
import { seedAppearanceArchive } from '../src/appearanceArchive.js';
import {
  applyCharacterAppearanceToPrompt,
  buildAppearancePrefix,
  collectCharacterAppearances,
  enrichImageBlocksWithAppearances,
  IMAGE_PROMPT_MODES,
  normalizeImagePromptMode,
} from '../src/imageAppearance.js';
import { buildImageFillInstruction, buildImageInstruction } from '../src/chatImages.js';
import { defaults } from '../src/appCore.js';
import { normalizeWorldBook } from '../src/library.js';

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

const book = normalizeWorldBook({
  id: 'book-t32',
  name: 'T32 测试世界书',
  enabled: true,
  entries: [
    {
      id: 'e-aili', name: '秋月爱莉', keywords: ['爱莉', '秋月爱莉'],
      appearanceMoss: 'petite girl with long golden twin tails, blue eyes, red bow tie and beige cardigan',
      appearanceTags: '1girl, golden twin tails, blue eyes, red bow tie, beige cardigan',
    },
    {
      id: 'e-lanxin', name: '林兰馨', keywords: ['兰馨', '林兰馨'],
      appearanceTags: '1girl, black ponytail, glasses, white shirt, dark pleated skirt',
    },
    {
      id: 'e-old', name: '旧角色', keywords: ['旧角色'],
      appearanceMoss: 'old natural language only, long hair, red coat',
    },
  ],
});
const userSettings = {
  userName: '阿振',
  userAppearanceTags: '1boy, male, 20-year-old, short black hair, dark hoodie',
};
const USER_TAGS = '1boy, male, 20-year-old, short black hair, dark hoodie';

test('appCore: 用户描述/用户外观标签默认为空，提示词模式默认为 tags', () => {
  assert.equal(defaults.settings.userDescription, '');
  assert.equal(defaults.settings.userAppearanceTags, '');
  assert.equal(defaults.settings.imagePromptMode, 'tags');
});

test('userDescription 始终注入：位置在角色锁之后、角色卡/预设/世界书之前', () => {
  const persona = normalizePersona({ name: '星澄学园', systemPrompt: 'ROLE_CARD' });
  const messages = buildChatMessages(persona, [{ role: 'user', content: '今天天气怎么样？' }], {
    preset: { systemPrompt: 'PRESET_RULES' },
    worldInfo: 'WORLD_INFO',
    userName: '阿振',
    userDescription: '阿振，男，20 岁，大学生；黑色短发，常穿深色连帽外套；性格沉稳。',
  });
  const sys = messages[0].content;
  assert.equal(sys.startsWith('【最高优先级 · 当前角色与规则锁定】'), true);
  assert.match(sys, /【用户身份（最高优先级）】/);
  assert.match(sys, /阿振，男，20 岁，大学生/);
  assert.match(sys, /所有回复必须遵守本块/);
  assert.match(sys, /不得更改用户性别、年龄、身份/);
  assert.match(sys, /如与预设、世界书、角色卡冲突，以本块为准/);
  const lockIndex = sys.indexOf('【最高优先级 · 当前角色与规则锁定】');
  const userIndex = sys.indexOf('【用户身份（最高优先级）】');
  const cardIndex = sys.indexOf('ROLE_CARD');
  const presetIndex = sys.indexOf('PRESET_RULES');
  const worldIndex = sys.indexOf('WORLD_INFO');
  assert.equal(lockIndex >= 0 && lockIndex < userIndex, true);
  assert.equal(userIndex < cardIndex && cardIndex < presetIndex && presetIndex < worldIndex, true);
  // 不靠关键词触发：普通闲聊也始终注入
  const chitChat = buildChatMessages(normalizePersona({ name: '甲' }), [{ role: 'user', content: '嗯' }], {
    userName: '阿振', userDescription: 'USER_DESC_ALWAYS',
  });
  assert.match(chitChat[0].content, /【用户身份（最高优先级）】/);
  assert.match(chitChat[0].content, /USER_DESC_ALWAYS/);
});

test('userDescription 为空/空白时不注入，旧数据行为不回归', () => {
  const persona = normalizePersona({ name: '旧数据角色', systemPrompt: 'ROLE_CARD' });
  for (const value of ['', '   ', undefined, null]) {
    const messages = buildChatMessages(persona, [], { userName: '阿振', userDescription: value });
    assert.equal(messages[0].content.includes('【用户身份（最高优先级）】'), false, String(value));
    assert.equal(messages.length, 2); // 系统提示 + 平台身份锁，未新增消息槽位
    assert.equal(messages[0].content.startsWith('【最高优先级 · 当前角色与规则锁定】'), true);
    assert.match(messages.at(-1).content, /平台级 · 角色身份锁/);
  }
  // 完全旧调用（不传 userDescription）
  const legacy = buildChatMessages(persona, [{ role: 'user', content: '你好' }], { userName: '阿振' });
  assert.equal(legacy[0].content.includes('【用户身份（最高优先级）】'), false);
});

test('预算裁剪保护用户身份固定块与平台锁，只裁最旧历史', () => {
  const persona = normalizePersona({ name: '预算角色', systemPrompt: 'ROLE_CARD' });
  const history = [];
  for (let i = 0; i < 12; i += 1) {
    history.push({ role: i % 2 === 0 ? 'user' : 'assistant', content: `OLD_${i}_` + 'x'.repeat(240) });
  }
  history.push({ role: 'user', content: 'LATEST_QUESTION' });
  const result = buildChatMessagesWithMeta(persona, history, {
    preset: { systemPrompt: 'PRESET_RULES' },
    worldInfo: 'WORLD_INFO',
    userName: '阿振',
    userDescription: 'USER_DESC_KEEP，男，20 岁，大学生。',
    contextTokenBudget: 300,
    maxOutputTokens: 100,
  });
  assert.equal(result.budget.droppedHistoryCount > 0, true);
  assert.equal(result.budget.overBudget, true);
  assert.match(result.messages[0].content, /【用户身份（最高优先级）】/);
  assert.match(result.messages[0].content, /USER_DESC_KEEP/);
  assert.match(result.messages[0].content, /ROLE_CARD/);
  assert.match(result.messages.at(-1).content, /平台级 · 角色身份锁/);
  assert.equal(result.messages.some((item) => item.content === 'LATEST_QUESTION'), true);
  assert.equal(result.messages.some((item) => item.content.includes('OLD_0_')), false);
});

test('synthetic user：放在最前，含 aliases/tags/moss/isUser；旧调用不传 settings 行为不变', () => {
  const list = collectCharacterAppearances([book], userSettings);
  assert.deepEqual(list[0], {
    id: 'user',
    name: '阿振',
    aliases: ['阿振', '你', '用户', '主角'],
    tags: USER_TAGS,
    moss: USER_TAGS,
    isUser: true,
  });
  assert.deepEqual(list.map((item) => item.name), ['阿振', '秋月爱莉', '林兰馨', '旧角色']);

  const legacy = collectCharacterAppearances([book]);
  assert.deepEqual(legacy.map((item) => item.name), ['秋月爱莉', '林兰馨', '旧角色']);
  assert.equal(legacy.some((item) => item.isUser), false);

  const empty = collectCharacterAppearances([book], { userName: '阿振', userAppearanceTags: '   ' });
  assert.equal(empty.some((item) => item.isUser), false);
  assert.deepEqual(empty.map((item) => item.name), ['秋月爱莉', '林兰馨', '旧角色']);

  const anonymous = collectCharacterAppearances([], { userAppearanceTags: '1boy, male' });
  assert.equal(anonymous[0].name, '你');
  assert.deepEqual(anonymous[0].aliases, ['你', '用户', '主角']);
});

// 说明（T34）：以下两段仍验证 imageAppearance 的旧前缀“兼容函数”本身可用；
// 但 App 已不再调用它们（见文件末尾 T34 测试），聊天生图外观改由角色外观档案提供。
test('用户固定外观（兼容函数）：tags 前缀、characters 包含用户、顺序按 characters/首次出现', () => {
  const list = collectCharacterAppearances([book], userSettings);
  const [userFirst] = enrichImageBlocksWithAppearances([{
    title: '教室', characters: ['阿振', '林兰馨'],
    prompt: 'standing side by side in the classroom',
  }], [book], userSettings);
  assert.equal(userFirst.prompt.startsWith(`left to right: ${USER_TAGS}; 1girl, black ponytail, glasses, white shirt, dark pleated skirt`), true);
  assert.equal(userFirst.prompt.endsWith('standing side by side in the classroom'), true);
  assert.deepEqual(userFirst.characters, ['阿振', '林兰馨']);
  assert.equal(userFirst.promptMode, 'tags');
  assert.equal(userFirst.appearancePrefix.startsWith(`left to right: ${USER_TAGS}`), true);

  const [npcFirst] = enrichImageBlocksWithAppearances([{
    title: '教室', characters: ['林兰馨', '阿振'],
    prompt: 'talking by the window',
  }], [book], userSettings);
  assert.equal(npcFirst.prompt.startsWith('left to right: 1girl, black ponytail, glasses, white shirt, dark pleated skirt; 1boy, male, 20-year-old'), true);
  assert.deepEqual(npcFirst.characters, ['林兰馨', '阿振']);

  // 没有 characters 字段时，按标题/提示词里首次出现的名字或别名扫描
  const [byName] = enrichImageBlocksWithAppearances([{
    title: '窗边', prompt: '阿振站在窗边，林兰馨递给他一本书',
  }], [book], userSettings);
  assert.deepEqual(byName.characters, ['阿振', '林兰馨']);
  assert.equal(byName.prompt.startsWith(`left to right: ${USER_TAGS}; 1girl, black ponytail`), true);

  const [byAlias] = enrichImageBlocksWithAppearances([{
    title: '主角', prompt: '主角站在走廊尽头，看着你',
  }], [book], userSettings);
  assert.deepEqual(byAlias.characters, ['阿振']);
  assert.equal(byAlias.prompt.startsWith(`${USER_TAGS}, 主角站在走廊尽头`), true);
  assert.equal(list[0].isUser, true);
});

test('用户外观与旧 Moss 兼容：tags 优先，tags 为空时才回退 appearanceMoss', () => {
  const list = collectCharacterAppearances([book], userSettings);
  const aili = list.find((item) => item.name === '秋月爱莉');
  assert.equal(aili.tags, '1girl, golden twin tails, blue eyes, red bow tie, beige cardigan');
  assert.equal(aili.moss, 'petite girl with long golden twin tails, blue eyes, red bow tie and beige cardigan');
  const ailiResult = applyCharacterAppearanceToPrompt('singing on stage', { characters: ['秋月爱莉'] }, list);
  assert.equal(ailiResult.prompt.startsWith('1girl, golden twin tails, blue eyes, red bow tie, beige cardigan'), true);
  assert.equal(ailiResult.prompt.includes('petite girl'), false);

  const oldOnly = list.find((item) => item.name === '旧角色');
  assert.equal(oldOnly.tags, 'old natural language only, long hair, red coat');
  assert.equal(oldOnly.moss, 'old natural language only, long hair, red coat');
  const oldResult = applyCharacterAppearanceToPrompt('walking in the rain', { characters: ['旧角色'] }, list);
  assert.equal(oldResult.prompt.startsWith('old natural language only, long hair, red coat'), true);
  assert.equal(buildAppearancePrefix([oldOnly]), 'old natural language only, long hair, red coat');
});

test('生图指令：用户入画规则、可用角色包含用户；无用户外观不出现用户规则', () => {
  const list = collectCharacterAppearances([book], userSettings);
  const text = buildImageInstruction('story', { appearances: list });
  assert.match(text, /用户\/主角「阿振」如入画，characters 必须包含「阿振」，并按实际左右位置排列；其固定外观由后台自动拼接。/);
  assert.match(text, /可用角色（按世界书\/角色卡\/用户外观）：阿振、秋月爱莉、林兰馨、旧角色/);
  assert.equal(text.includes('Moss 自然语言'), false);
  assert.equal(text.includes('英文词'), false);
  assert.match(text, /约 25~60 个英文标签/);

  const fill = buildImageFillInstruction({ missing: 1, expected: 2, actual: 1, appearances: list, styleExamples: ['1girl, standing by the window, medium shot'] });
  assert.match(fill, /用户\/主角「阿振」如入画，characters 必须包含「阿振」，并按实际左右位置排列；其固定外观由后台自动拼接。/);
  assert.match(fill, /可用角色：阿振、秋月爱莉、林兰馨、旧角色/);
  assert.equal(fill.includes('Moss 自然语言'), false);
  assert.equal(fill.includes('英文词'), false);
  assert.match(fill, /约 25~60 个英文标签/);

  // 兼容：只传 userName（没有 synthetic user / 用户外观）时也给出用户入画规则
  const byName = buildImageInstruction('story', { userName: '阿振' });
  assert.match(byName, /用户\/主角「阿振」如入画/);
  assert.equal(byName.includes('可用角色'), false);
  const fillByName = buildImageFillInstruction({ missing: 1, expected: 0, actual: 0, userName: '阿振' });
  assert.match(fillByName, /用户\/主角「阿振」如入画/);

  // 旧用户没有用户外观：不出现用户规则
  const plainList = collectCharacterAppearances([book]);
  const plain = buildImageInstruction('story', { appearances: plainList });
  assert.equal(plain.includes('用户/主角'), false);
  assert.equal(plain.includes('阿振'), false);
  const plainFill = buildImageFillInstruction({ missing: 1, expected: 0, actual: 0, appearances: plainList });
  assert.equal(plainFill.includes('用户/主角'), false);
});

test('tags-only：模式只保留 tags，normalize 恒 tags，旧 moss 参数不产生 Moss 文案', () => {
  assert.deepEqual(IMAGE_PROMPT_MODES.map((item) => item.id), ['tags']);
  assert.deepEqual(IMAGE_PROMPT_MODES.map((item) => item.label), ['通用标签（逗号分隔）']);
  for (const value of ['moss', 'tags', '', null, undefined, 'MOSS', 'natural']) {
    assert.equal(normalizeImagePromptMode(value), 'tags', String(value));
  }
  for (const count of ['auto', 'story', 'soft:4', '3']) {
    const text = buildImageInstruction(count, { promptMode: 'moss', realism: false, appearances: [] });
    assert.equal(text.includes('Moss 自然语言'), false);
    assert.equal(text.includes('自然语言'), false);
    assert.equal(text.includes('英文词'), false);
    assert.match(text, /个英文标签/);
    const fill = buildImageFillInstruction({ missing: 1, expected: 0, actual: 0, promptMode: 'moss', realism: false, appearances: [], styleExamples: [] });
    assert.equal(fill.includes('Moss 自然语言'), false);
    assert.equal(fill.includes('自然语言'), false);
    assert.equal(fill.includes('英文词'), false);
    assert.match(fill, /个英文标签/);
  }
});

test('T34：档案模式下用户入画改按档案约束；旧外观前缀不再由 App 使用', () => {
  const archive = seedAppearanceArchive({ worldBooks: [book], settings: userSettings });
  assert.equal(archive.characters['阿振'].isUser, true);
  assert.equal(archive.characters['阿振'].clothing, 'dark hoodie');
  const appearances = collectCharacterAppearances([book], userSettings);
  const instruction = buildImageInstruction('story', { appearances, appearanceArchive: archive });
  assert.match(instruction, /用户\/主角「阿振」如入画.*其外观以【角色外观档案约束】为准/);
  assert.match(instruction, /【角色外观档案约束（生图必须遵守）】/);
  assert.equal(instruction.includes('其固定外观由后台自动拼接'), false);
  assert.equal(instruction.includes('固定外貌由后台自动放在 prompt 最前面'), false);
  const fill = buildImageFillInstruction({ missing: 1, expected: 2, actual: 1, appearances, appearanceArchive: archive });
  assert.match(fill, /用户\/主角「阿振」如入画.*其外观以【角色外观档案约束】为准/);
  assert.equal(fill.includes('其固定外观由后台自动拼接'), false);
  // 聊天系统块：T32 用户身份规则保留，同时注入 T34 外观档案块
  const { messages } = buildChatMessagesWithMeta(normalizePersona({ name: '星澄学园' }), [], {
    userName: '阿振', userDescription: '阿振，男，20 岁，大学生。', appearanceArchive: archive,
  });
  const sys = messages[0].content;
  assert.match(sys, /【用户身份（最高优先级）】/);
  assert.match(sys, /【角色外观档案（每轮回复必须更新）】/);
  assert.equal(sys.indexOf('【用户身份（最高优先级）】') < sys.indexOf('【角色外观档案（每轮回复必须更新）】'), true);
  // App 源码：不再调用旧前缀函数（旧 appearanceTags/Moss 只用于首次种子解析）
  const appSource = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.equal(appSource.includes('enrichImageBlocksWithAppearances'), false);
  assert.equal(appSource.includes('applyCharacterAppearanceToPrompt'), false);
  assert.equal(appSource.includes('seedAppearanceArchive'), true);
});

console.log(`\n${passed} user identity tests passed.`);
