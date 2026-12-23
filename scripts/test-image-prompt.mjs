import assert from 'node:assert/strict';
import {
  applyCharacterAppearanceToPrompt,
  buildAppearancePrefix,
  collectCharacterAppearances,
  enrichImageBlocksWithAppearances,
  normalizeImagePromptMode,
  resolveImagePromptMacros,
} from '../src/imageAppearance.js';
import { buildImageFillInstruction, buildImageInstruction, mergeBlocksIntoStory, parseImageBlocks, parseImageFillBlocks, repairImageBlockPlacement, sanitizeImageFillBlock } from '../src/chatImages.js';
import { applyRealismLock, isRealisticWorkflow } from '../src/imageRealism.js';
import { buildWorldInfoDetailed, normalizeWorldBook } from '../src/library.js';
import { buildChatMessages, normalizePersona } from '../src/characters.js';
import { aiPromptInstruction, builtInPromptSnippets, PROMPT_SNIPPET_GROUPS } from '../src/imagePromptTools.js';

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
  id: 'book-test',
  name: '星澄学园测试',
  enabled: true,
  entries: [
    {
      id: 'e-aili', name: '秋月爱莉', keywords: ['爱莉', '秋月爱莉'],
      appearanceMoss: 'petite girl with long golden twin tails, blue eyes, red bow tie and beige cardigan',
      appearanceTags: '1girl, golden twin tails, blue eyes, red bow tie, beige cardigan',
    },
    {
      id: 'e-lanxin', name: '林兰馨', keywords: ['兰馨', '林兰馨'],
      appearanceMoss: 'tall slender girl with a high black ponytail, violet eyes, thin glasses, white shirt and dark pleated skirt',
      appearanceTags: '1girl, black high ponytail, violet eyes, glasses, white shirt, dark pleated skirt',
    },
    {
      id: 'e-shuyao', name: '秦书瑶', keywords: ['书瑶'], enabled: false,
      appearanceMoss: 'gentle girl with long dark hair and a cream cardigan',
      appearanceTags: '1girl, long dark hair, cream cardigan',
    },
  ],
});

test('世界书条目保留外观字段', () => {
  assert.equal(book.entries[0].appearanceMoss.includes('golden twin tails'), true);
  assert.equal(book.entries[0].appearanceTags.includes('blue eyes'), true);
});

test('只收集已启用世界书里带外观的角色', () => {
  const list = collectCharacterAppearances([book]);
  assert.deepEqual(list.map((item) => item.name), ['秋月爱莉', '林兰馨']);
  assert.deepEqual(list[0].aliases.includes('爱莉'), true);
});

test('角色外观统一按通用标签、按左到右确定性放在提示词最前面（旧 moss 设置也归一为 tags）', () => {
  const list = collectCharacterAppearances([book]);
  const [item] = enrichImageBlocksWithAppearances([{
    title: '图书馆', characters: ['兰馨', '爱莉'],
    prompt: 'holding books and talking by the window',
  }], [book], { imagePromptMode: 'moss' });
  assert.equal(item.prompt.startsWith('left to right: 1girl, black high ponytail, violet eyes, glasses, white shirt, dark pleated skirt; 1girl, golden twin tails'), true);
  assert.equal(item.prompt.includes('golden twin tails, blue eyes, red bow tie, beige cardigan'), true);
  assert.equal(item.prompt.indexOf('black high ponytail') < item.prompt.indexOf('golden twin tails'), true);
  assert.equal(item.prompt.endsWith('holding books and talking by the window'), true);
  assert.deepEqual(item.characters, ['林兰馨', '秋月爱莉']);
  assert.equal(item.promptMode, 'tags');
  assert.equal(list.length, 2);
});

test('通用标签：单人不串、多人按左到右分组；normalize 恒为 tags', () => {
  const list = collectCharacterAppearances([book]);
  const single = applyCharacterAppearanceToPrompt('sitting in a classroom', {
    characters: ['秋月爱莉'],
  }, list, 'tags');
  assert.equal(single.prompt.startsWith('1girl, golden twin tails, blue eyes'), true);
  assert.equal(single.prompt.endsWith('sitting in a classroom'), true);
  const duo = applyCharacterAppearanceToPrompt('sitting in a classroom', {
    characters: ['秋月爱莉', '林兰馨'],
  }, list, 'tags');
  assert.equal(duo.prompt.startsWith('left to right: 1girl, golden twin tails, blue eyes'), true);
  assert.equal(duo.prompt.includes('; 1girl, black high ponytail'), true);
  assert.equal(duo.prompt.includes('golden twin tails, blue eyes, red bow tie, beige cardigan; 1girl'), true);
  assert.equal(duo.prompt.endsWith('sitting in a classroom'), true);
  assert.equal(normalizeImagePromptMode('tags'), 'tags');
  assert.equal(normalizeImagePromptMode('moss'), 'tags');
  assert.equal(normalizeImagePromptMode(''), 'tags');
  assert.equal(normalizeImagePromptMode(undefined), 'tags');
});

test('宏 {{appearance:别名}} / {{user}} 可解析（标签外观）', () => {
  const list = collectCharacterAppearances([book]);
  const resolved = resolveImagePromptMacros('{{appearance:兰馨}} hands a book to {{user}}', {
    appearances: list, mode: 'moss', userName: '阿振',
  });
  assert.equal(resolved.includes('{{'), false);
  assert.equal(resolved.includes('1girl, black high ponytail, violet eyes, glasses'), true);
  assert.equal(resolved.includes('hands a book to 阿振'), true);
});

test('没有 characters 时按标题/提示词里的角色名兜底', () => {
  const { prompt, characters } = applyCharacterAppearanceToPrompt('秋月爱莉在舞台上唱歌', {}, collectCharacterAppearances([book]), 'moss');
  assert.deepEqual(characters, ['秋月爱莉']);
  assert.equal(prompt.startsWith('1girl, golden twin tails, blue eyes, red bow tie, beige cardigan'), true);
  assert.equal(prompt.endsWith('秋月爱莉在舞台上唱歌'), true);
});

test('已有完整外观时不重复拼接', () => {
  const list = collectCharacterAppearances([book]);
  const base = '1girl, golden twin tails, blue eyes, red bow tie, beige cardigan, singing on stage';
  const { prompt } = applyCharacterAppearanceToPrompt(base, { characters: ['秋月爱莉'] }, list, 'moss');
  assert.equal(prompt, base);
});

test('img 块解析 characters 并规范去重', () => {
  const content = '```img\n{"title":"舞台","characters":["秋月爱莉"," 秋月爱莉 ","林兰馨"],"prompt":"singing on stage"}\n```';
  const blocks = parseImageBlocks(content);
  assert.equal(blocks.length, 1);
  assert.deepEqual(blocks[0].characters, ['秋月爱莉', '林兰馨']);
});

test('聊天生图指令统一标签风格，包含 characters 规则与可用角色，且不硬编码 photorealistic', () => {
  const list = collectCharacterAppearances([book]);
  const text = buildImageInstruction('story', { appearances: list, promptMode: 'moss' });
  assert.match(text, /"characters":\[/);
  assert.match(text, /characters：按本图人物从左到右/);
  assert.match(text, /秋月爱莉、林兰馨/);
  assert.equal(text.includes('用英文，以 photorealistic 开头'), false);
  assert.equal(text.includes('Moss 自然语言'), false);
  assert.match(text, /英文逗号分隔的通用标签/);
  assert.match(text, /约 25~60 个英文标签/);
  assert.equal(text.includes('英文词'), false);
  const realismText = buildImageInstruction('story', { appearances: list, promptMode: 'moss', realism: true });
  assert.match(realismText, /写实固定/);
  assert.match(realismText, /photorealistic 开头/);
  const tagsText = buildImageInstruction('story', { appearances: list, promptMode: 'tags' });
  assert.match(tagsText, /通用标签/);
  assert.equal(tagsText, text);
  const fillText = buildImageFillInstruction({ missing: 1, expected: 2, actual: 1, appearances: list, promptMode: 'moss', styleExamples: ['photorealistic, a girl standing by the window, medium shot'] });
  assert.match(fillText, /"characters":\[/);
  assert.match(fillText, /秋月爱莉、林兰馨/);
  assert.equal(fillText.includes('photorealistic ...'), false);
  assert.equal(fillText.includes('Moss 自然语言'), false);
  assert.match(fillText, /英文逗号分隔标签/);
  assert.match(fillText, /约 25~60 个英文标签/);
  assert.equal(fillText.includes('英文词'), false);
  assert.match(fillText, /必须按照之前已有图片的提示词格式\/风格来写/);
  assert.match(fillText, /a girl standing by the window/);
  assert.match(text, /风格一致/);
});

test('写实工作流固定写实：补 photorealistic 并追加二次元负向词', () => {
  assert.equal(isRealisticWorkflow({ id: 'wf-moss-real', name: 'Moss 写实' }), true);
  assert.equal(isRealisticWorkflow({ id: 'wf-anime', name: '二次元通用' }), false);
  const locked = applyRealismLock('in the classroom, anime style, smiling', 'low quality', true);
  assert.equal(/photorealistic/.test(locked.prompt), true);
  assert.equal(/anime/i.test(locked.prompt), false);
  assert.equal(/anime/.test(locked.negativePrompt), true);
  assert.equal(/illustration/.test(locked.negativePrompt), true);
  const untouched = applyRealismLock('in the classroom', 'low quality', false);
  assert.equal(untouched.prompt, 'in the classroom');
});

test('img 块全部堆在选项后时自动插回剧情段落之间', () => {
  const content = [
    '场景标题',
    '',
    '秋月爱莉站在宿舍门口，微微扬起下巴。',
    '',
    '秦书瑶端着茶杯在旁边轻轻笑。',
    '',
    '你想怎么做？\n1) 回应爱莉\n2) (自定义行动)',
    '',
    '```img\n{"title":"别扭的邀请","characters":["秋月爱莉"],"prompt":"A girl inviting the user"}\n```',
    '',
    '```img\n{"title":"温柔的茶杯","characters":["秦书瑶"],"prompt":"A girl holding a cup"}\n```',
    '',
    '<details><summary>NPC状态栏</summary>\n```text\n状态\n```\n</details>',
  ].join('\n');
  const repaired = repairImageBlockPlacement(content);
  const blocks = parseImageBlocks(repaired);
  assert.equal(blocks.length, 2);
  const optionsPos = repaired.indexOf('你想怎么做？');
  const firstPos = repaired.indexOf('"title":"别扭的邀请"');
  const secondPos = repaired.indexOf('"title":"温柔的茶杯"');
  assert.equal(firstPos > 0 && firstPos < optionsPos, true);
  assert.equal(secondPos > 0 && secondPos < optionsPos, true);
  assert.equal(blocks[0].characters[0], '秋月爱莉');
  const between = repaired.slice(firstPos, secondPos);
  assert.equal(between.includes('秦书瑶端着茶杯'), true);
  assert.equal(repaired.indexOf('<details>') > secondPos, true);
});

test('世界书条目按列表从上到下发送，不受数字 priority 打乱', () => {
  const wb = normalizeWorldBook({
    name: '顺序测试', enabled: true, entries: [
      { id: 'a', name: '第一条', content: 'FIRST_SENT', constant: true, priority: 0 },
      { id: 'b', name: '第二条', content: 'SECOND_SENT', constant: true, priority: 999 },
    ],
  });
  const result = buildWorldInfoDetailed([wb], [], { userName: '阿振' }, { charName: '星澄学园', userName: '阿振' });
  assert.equal(result.text.indexOf('FIRST_SENT') >= 0, true);
  assert.equal(result.text.indexOf('FIRST_SENT') < result.text.indexOf('SECOND_SENT'), true);
});

test('系统提示词先锁定当前角色，再给角色卡/预设，末尾提醒选项处理', () => {
  const persona = normalizePersona({ name: '星澄学园', systemPrompt: 'ROLE_RULES_HERE' });
  const messages = buildChatMessages(persona, [], { preset: { systemPrompt: 'PRESET_RULES_HERE' }, userName: '阿振' });
  const sys = messages[0].content;
  assert.equal(sys.startsWith('【最高优先级 · 当前角色与规则锁定】'), true);
  assert.equal(sys.indexOf('ROLE_RULES_HERE') < sys.indexOf('PRESET_RULES_HERE'), true);
  assert.match(sys, /用户只回复数字/);
  assert.match(sys, /禁止回复“你在测试我吗”“456”/);
  assert.match(sys, /【本轮最高优先级提醒】/);
});

test('补图块会按角色/标题插入对应剧情段落，并返回图片顺序', () => {
  const existingBlock = '```img\n{"title":"爱莉的反应","characters":["秋月爱莉"],"prompt":"existing"}\n```';
  const content = [
    '场景标题',
    '',
    '秋月爱莉抱着胳膊，偏过头。',
    '',
    existingBlock,
    '',
    '秦书瑶端着茶杯轻轻笑了一下。',
    '',
    '你想怎么做？\n1) 回应爱莉\n2) 和书瑶聊天',
  ].join('\n');
  const newBlock = '```img\n{"title":"书瑶的茶杯","characters":["秦书瑶"],"prompt":"new"}\n```';
  const merged = mergeBlocksIntoStory(content, [newBlock]);
  const optionsPos = merged.content.indexOf('你想怎么做？');
  const existingPos = merged.content.indexOf('existing');
  const newPos = merged.content.indexOf('new"');
  assert.equal(existingPos > 0 && existingPos < optionsPos, true);
  assert.equal(newPos > 0 && newPos < optionsPos, true);
  assert.equal(newPos > existingPos, true);
  assert.equal(merged.content.indexOf('秦书瑶端着茶杯') < newPos, true);
  assert.deepEqual(merged.order, ['existing:0', 'new:0']);
});

test('补图宽松解析：支持 json 围栏/裸 JSON/解释文字里的 JSON', () => {
  const a = parseImageFillBlocks('好的，给你：\n```json\n[{"title":"A","characters":["秋月爱莉"],"prompt":"a girl smiling"}]\n```');
  assert.equal(a.length, 1);
  assert.equal(a[0].title, 'A');
  assert.equal(a[0].characters[0], '秋月爱莉');
  const b = parseImageFillBlocks('{"title":"B","prompt":"a room at night"}');
  assert.equal(b.length, 1);
  assert.equal(b[0].prompt, 'a room at night');
  const c = parseImageFillBlocks('说明文字 {"title":"C","characters":["秦书瑶"],"prompt":"cup of tea"} 结束');
  assert.equal(c.length, 1);
  assert.equal(c[0].title, 'C');
  const d = parseImageFillBlocks('**1.** {"title":"D","prompt":"sunset campus"}');
  assert.equal(d.length, 1);
});

test('补图校验：过滤 HTML/过短/只有风格词，补全空标题', () => {
  assert.equal(sanitizeImageFillBlock({ title: '', prompt: 'photorealistic, realistic photo, real person, natural skin texture, <div>' }), null);
  assert.equal(sanitizeImageFillBlock({ title: '大头照', prompt: 'photorealistic, realistic photo, natural skin texture, close-up portrait' }), null);
  const fixed = sanitizeImageFillBlock({
    title: '', characters: ['秦书瑶'],
    prompt: 'a gentle young woman in a cream cardigan holding a cup of tea, standing in a warm living room, medium shot, evening light',
  });
  assert.equal(Boolean(fixed), true);
  assert.equal(fixed.title, '秦书瑶的画面');
  assert.equal(/holding/.test(fixed.prompt), true);
});

test('buildAppearancePrefix 空列表返回空串', () => {
  assert.equal(buildAppearancePrefix([], 'moss'), '');
  assert.equal(buildAppearancePrefix([], 'tags'), '');
});

test('提示词辅助工具不再提供 Moss 自然语言片段，AI 改写统一标签风格', () => {
  assert.equal(PROMPT_SNIPPET_GROUPS.some((group) => group.id === 'moss' || /Moss 自然语言/.test(group.label)), false);
  assert.equal(builtInPromptSnippets.some((snippet) => /Moss 自然语言/.test(snippet.group || '')), false);
  const instruction = aiPromptInstruction('rewrite');
  assert.match(instruction, /英文标签提示词/);
  assert.match(instruction, /英文逗号分隔/);
  assert.equal(instruction.includes('保持自然语言'), false);
});

console.log(`\n${passed} tests passed.`);
