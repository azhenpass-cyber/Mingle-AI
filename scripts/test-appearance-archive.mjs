import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  APPEARANCE_FIELD_DEFS, APPEARANCE_FIELDS, APPEARANCE_NUDE, APPEARANCE_NUDE_LABEL,
  appearanceSummary, buildAppearanceImageConstraint, buildAppearancePromptBlock,
  enforceNudityInPrompt, mergeAppearanceUpdate, normalizeAppearanceArchive, normalizeClothing,
  parseAppearanceBlock, parseAppearanceTags, resolveAppearanceNames, seedAppearanceArchive, stripAppearanceBlock,
} from '../src/appearanceArchive.js';
import { buildChatMessages, buildChatMessagesWithMeta, normalizePersona } from '../src/characters.js';
import { buildImageFillInstruction, buildImageInstruction, parseImageBlocks } from '../src/chatImages.js';
import { defaults, normalizeAppearanceArchives } from '../src/appCore.js';
import { normalizeWorldBook } from '../src/library.js';
import { collectCharacterAppearances } from '../src/imageAppearance.js';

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
  id: 'book-t34',
  name: '星澄学园',
  enabled: true,
  entries: [
    {
      id: 'e-aili', name: '秋月爱莉', keywords: ['爱莉', '秋月爱莉'],
      appearanceTags: '1girl, golden twin tails, blue eyes, red bow tie, beige cardigan',
      appearanceMoss: 'petite girl with long golden twin tails, blue eyes, red bow tie and beige cardigan',
    },
    {
      id: 'e-lanxin', name: '林兰馨', keywords: ['兰馨', '林兰馨'],
      appearanceTags: '1girl, black high ponytail, violet eyes, glasses, white shirt, dark pleated skirt',
      appearanceMoss: 'tall slender girl with a high black ponytail, violet eyes, thin glasses, white shirt and dark pleated skirt',
    },
    {
      id: 'e-shuyao', name: '秦书瑶', keywords: ['书瑶', '秦书瑶'],
      appearanceTags: '1girl, long dark hair, cream cardigan',
      appearanceMoss: 'gentle girl with long dark hair, soft oval face, fair skin and a cream cardigan',
    },
    {
      id: 'e-old', name: '旧角色', keywords: ['旧角色'],
      appearanceMoss: 'old natural language only, long hair, red coat',
    },
    {
      id: 'e-disabled', name: '停用角色', keywords: ['停用'], enabled: false,
      appearanceTags: '1girl, green eyes, pink dress',
    },
    {
      id: 'e-empty', name: '无外观角色', keywords: ['无外观'], appearanceTags: '   ',
    },
  ],
});
const settings = {
  userName: '阿振',
  userAppearanceTags: '1boy, male, 20-year-old, short black hair, dark hoodie',
};
const seed = (existing) => seedAppearanceArchive({ worldBooks: [book], settings, existing });

test('字段定义：7 个固定字段、中文标签与稳定/可变分类', () => {
  assert.deepEqual(APPEARANCE_FIELDS, ['eyes', 'face', 'hair', 'body', 'clothing', 'accessories', 'marks']);
  assert.deepEqual(APPEARANCE_FIELD_DEFS.map((item) => item.label), ['眼睛', '脸型', '头发', '体型', '衣服', '配饰', '特征']);
  assert.deepEqual(APPEARANCE_FIELD_DEFS.filter((item) => item.stable).map((item) => item.key), ['eyes', 'face', 'hair', 'body', 'marks']);
  assert.deepEqual(APPEARANCE_FIELD_DEFS.filter((item) => !item.stable).map((item) => item.key), ['clothing', 'accessories']);
});

test('normalizeClothing：无/没有/none/nude/裸体/未穿/不穿/光着 等统一为 nude，显示用“无衣物”', () => {
  for (const value of ['无', '没有', 'none', 'NONE', 'nude', 'Nude', '裸体', '未穿', '不穿', '光着', '无衣物', '没有衣服', '没穿衣服', '未穿衣服', '不穿衣服', 'naked', 'no clothes', '无（当前裸体）']) {
    assert.equal(normalizeClothing(value), APPEARANCE_NUDE, value);
  }
  assert.equal(APPEARANCE_NUDE_LABEL, '无衣物');
  assert.equal(normalizeClothing(''), '');
  assert.equal(normalizeClothing('   '), '');
  assert.equal(normalizeClothing('无袖上衣'), '无袖上衣', '“无袖”不是无衣物');
  assert.equal(normalizeClothing('white shirt'), 'white shirt');
  assert.equal(normalizeClothing('白色衬衫'), '白色衬衫');
});

test('parseAppearanceTags：从 appearanceTags 解析眼睛/头发/衣服/配饰/性别', () => {
  const aili = parseAppearanceTags('1girl, golden twin tails, blue eyes, red bow tie, beige cardigan');
  assert.equal(aili.eyes, 'blue eyes');
  assert.equal(aili.hair, 'golden twin tails');
  assert.equal(aili.clothing, 'red bow tie, beige cardigan');
  assert.equal(aili.gender, 'female');
  const lanxin = parseAppearanceTags('1girl, black high ponytail, violet eyes, glasses, white shirt, dark pleated skirt');
  assert.equal(lanxin.eyes, 'violet eyes');
  assert.equal(lanxin.hair, 'black high ponytail');
  assert.equal(lanxin.accessories, 'glasses');
  assert.equal(lanxin.clothing, 'white shirt, dark pleated skirt');
  const user = parseAppearanceTags('1boy, male, 20-year-old, short black hair, dark hoodie');
  assert.equal(user.hair, 'short black hair');
  assert.equal(user.clothing, 'dark hoodie');
  assert.equal(user.gender, 'male');
  assert.equal(user.eyes, '');
  assert.equal(user.face, '');
});

test('parseAppearanceTags：旧 Moss 自然语言可解析体型/脸型，空 tags 返回全空', () => {
  const ailiMoss = parseAppearanceTags('petite girl with long golden twin tails, blue eyes, red bow tie and beige cardigan');
  assert.equal(ailiMoss.body, 'petite');
  assert.equal(ailiMoss.hair, 'long golden twin tails');
  assert.equal(ailiMoss.eyes, 'blue eyes');
  const lanxinMoss = parseAppearanceTags('tall slender girl with a high black ponytail, violet eyes, thin glasses, white shirt and dark pleated skirt');
  assert.equal(lanxinMoss.body, 'tall slender');
  assert.equal(lanxinMoss.hair, 'high black ponytail');
  assert.match(lanxinMoss.accessories, /glasses/);
  const face = parseAppearanceTags('1girl, soft oval face, fair skin, mole under eye, small tattoo');
  assert.equal(face.face, 'soft oval face, fair skin');
  assert.match(face.marks, /mole under eye/);
  assert.match(face.marks, /small tattoo/);
  const empty = parseAppearanceTags('');
  for (const field of APPEARANCE_FIELDS) assert.equal(empty[field], '', field);
  assert.equal(empty.gender, '');
});

test('seedAppearanceArchive：4 个 NPC + 用户，眼睛/头发/衣服/体型/配饰/脸型与性别', () => {
  const archive = seed();
  assert.deepEqual(Object.keys(archive.characters), ['阿振', '秋月爱莉', '林兰馨', '秦书瑶', '旧角色']);
  assert.equal(archive.present.length, 0);
  assert.equal(typeof archive.updatedAt, 'string');
  const user = archive.characters['阿振'];
  assert.equal(user.isUser, true);
  assert.equal(user.hair, 'short black hair');
  assert.equal(user.clothing, 'dark hoodie');
  assert.equal(user.gender, 'male');
  assert.equal(user.source, 'worldbook');
  const aili = archive.characters['秋月爱莉'];
  assert.equal(aili.eyes, 'blue eyes');
  assert.equal(aili.hair, 'golden twin tails');
  assert.equal(aili.body, 'petite');
  assert.equal(aili.clothing, 'red bow tie, beige cardigan');
  const lanxin = archive.characters['林兰馨'];
  assert.equal(lanxin.eyes, 'violet eyes');
  assert.equal(lanxin.hair, 'black high ponytail');
  assert.equal(lanxin.body, 'tall slender');
  assert.equal(lanxin.accessories, 'glasses');
  assert.equal(lanxin.clothing, 'white shirt, dark pleated skirt');
  const shuyao = archive.characters['秦书瑶'];
  assert.equal(shuyao.face, 'soft oval face, fair skin');
  assert.equal(shuyao.hair, 'long dark hair');
  assert.equal(shuyao.clothing, 'cream cardigan');
  const old = archive.characters['旧角色'];
  assert.equal(old.hair, 'long hair');
  assert.equal(old.clothing, 'red coat');
  assert.equal('停用角色' in archive.characters, false);
  assert.equal('无外观角色' in archive.characters, false);
});

test('seedAppearanceArchive：用户外观为空时不生成用户；空世界书/空设置不报错', () => {
  const archive = seedAppearanceArchive({ worldBooks: [book], settings: { userName: '阿振', userAppearanceTags: '  ' } });
  assert.equal('阿振' in archive.characters, false);
  assert.deepEqual(Object.keys(archive.characters), ['秋月爱莉', '林兰馨', '秦书瑶', '旧角色']);
  const empty = seedAppearanceArchive({ worldBooks: [], settings: {} });
  assert.deepEqual(empty.characters, {});
  assert.deepEqual(empty.present, []);
  assert.deepEqual(seedAppearanceArchive().characters, {});
});

test('seedAppearanceArchive：已有档案保留已有字段，只补缺失；保留额外角色与 present', () => {
  const existing = {
    characters: {
      秋月爱莉: { name: '秋月爱莉', isUser: false, eyes: 'golden eyes', face: '', hair: '', body: '', clothing: 'nude', accessories: '', marks: '', source: 'ai', updatedAt: '2026-01-01T00:00:00.000Z' },
      额外角色: { name: '额外角色', isUser: false, eyes: 'red eyes', face: '', hair: '', body: '', clothing: 'black dress', accessories: '', marks: '', source: 'ai', updatedAt: '2026-01-01T00:00:00.000Z' },
    },
    present: ['秋月爱莉', '额外角色'],
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const archive = seed(existing);
  const aili = archive.characters['秋月爱莉'];
  assert.equal(aili.eyes, 'golden eyes', '已有字段不被世界书覆盖');
  assert.equal(aili.clothing, 'nude', '已有 nude 不被世界书旧衣服覆盖');
  assert.equal(aili.hair, 'golden twin tails', '缺失字段由种子补全');
  assert.equal(aili.body, 'petite');
  assert.equal(aili.source, 'ai', '已有 source 保留');
  assert.equal(aili.updatedAt !== '2026-01-01T00:00:00.000Z', true, '补了缺失字段的条目更新时间刷新');
  assert.equal(archive.characters['额外角色'].clothing, 'black dress');
  assert.equal(archive.characters['额外角色'].updatedAt, '2026-01-01T00:00:00.000Z', '未被种子触及的额外角色保留原更新时间');
  assert.deepEqual(archive.present, ['秋月爱莉', '额外角色']);
  // 原对象不被修改
  assert.equal(existing.characters['秋月爱莉'].hair, '');
});

test('seedAppearanceArchive：用户改名时迁移旧用户档案，不产生两个主角', () => {
  const first = seed();
  const renamed = seedAppearanceArchive({ worldBooks: [book], settings: { ...settings, userName: '小林' }, existing: { ...first, present: ['阿振', '秦书瑶'] } });
  assert.equal('阿振' in renamed.characters, false);
  assert.equal(renamed.characters['小林'].isUser, true);
  assert.equal(renamed.characters['小林'].hair, 'short black hair');
  assert.equal(renamed.characters['小林'].clothing, 'dark hoodie');
  assert.deepEqual(renamed.present, ['小林', '秦书瑶']);
});

test('parseAppearanceBlock：标准中文冒号块，解析字段并去掉块', () => {
  const text = '她轻轻笑了笑。\n\n<appearance>\n【秦书瑶】\n眼睛：brown eyes\n脸型：soft oval face, fair skin\n头发：long dark hair\n体型：curvy, soft body\n衣服：无\n配饰：\n特征：\n</appearance>';
  const parsed = parseAppearanceBlock(text);
  assert.deepEqual(parsed.entries, [{
    name: '秦书瑶', eyes: 'brown eyes', face: 'soft oval face, fair skin', hair: 'long dark hair',
    body: 'curvy, soft body', clothing: 'nude',
  }]);
  assert.deepEqual(parsed.present, ['秦书瑶']);
  assert.match(parsed.raw, /【秦书瑶】/);
  assert.equal(parsed.rest, '她轻轻笑了笑。');
  assert.equal(stripAppearanceBlock(text), '她轻轻笑了笑。');
});

test('parseAppearanceBlock：英文冒号/等号、省略字段、空值不覆盖', () => {
  const parsed = parseAppearanceBlock('<appearance>\n【林兰馨】\nEyes: violet eyes\nHair = black high ponytail\nclothing: 无\n配饰:\n</appearance>');
  assert.equal(parsed.entries.length, 1);
  const entry = parsed.entries[0];
  assert.equal(entry.eyes, 'violet eyes');
  assert.equal(entry.hair, 'black high ponytail');
  assert.equal(entry.clothing, 'nude');
  assert.equal('face' in entry, false);
  assert.equal('body' in entry, false);
  assert.equal('accessories' in entry, false, '空值字段不写入');
});

test('parseAppearanceBlock：多角色、【名字】/名字：/单行格式、未知字段忽略', () => {
  const multi = parseAppearanceBlock([
    '<appearance>',
    '【秦书瑶】',
    '眼睛：brown eyes',
    '年龄：18',
    '未知字段：忽略我',
    '林兰馨：',
    '头发：black high ponytail',
    '衣服：white shirt',
    '</appearance>',
  ].join('\n'));
  assert.deepEqual(multi.present, ['秦书瑶', '林兰馨']);
  assert.equal(multi.entries[0].eyes, 'brown eyes');
  assert.equal('年龄' in multi.entries[0], false);
  assert.equal('未知字段' in multi.entries[0], false);
  assert.equal(multi.entries[1].hair, 'black high ponytail');
  assert.equal(multi.entries[1].clothing, 'white shirt');

  const pipe = parseAppearanceBlock('<appearance>秦书瑶 | 眼睛=blue eyes | 衣服=无 | 配饰=glasses</appearance>');
  assert.equal(pipe.entries.length, 1);
  assert.equal(pipe.entries[0].eyes, 'blue eyes');
  assert.equal(pipe.entries[0].clothing, 'nude');
  assert.equal(pipe.entries[0].accessories, 'glasses');

  const inline = parseAppearanceBlock('<appearance>秦书瑶：眼睛=blue eyes，脸型=soft oval face, fair skin，衣服=无</appearance>');
  assert.equal(inline.entries[0].eyes, 'blue eyes');
  assert.equal(inline.entries[0].face, 'soft oval face, fair skin', '逗号后不是字段名时保留为字段值');
  assert.equal(inline.entries[0].clothing, 'nude');

  const nameLine = parseAppearanceBlock('<appearance>\n名字：秦书瑶\n眼睛：brown eyes\n</appearance>');
  assert.deepEqual(nameLine.present, ['秦书瑶']);
  assert.equal(nameLine.entries[0].eyes, 'brown eyes');

  // 同一行：标题后跟多个字段（逗号分隔，字段值里的逗号不拆）
  const sameLine = parseAppearanceBlock('<appearance>【林兰馨】眼睛：violet eyes，脸型：soft oval face, fair skin，衣服：无</appearance>');
  assert.equal(sameLine.entries[0].eyes, 'violet eyes');
  assert.equal(sameLine.entries[0].face, 'soft oval face, fair skin');
  assert.equal(sameLine.entries[0].clothing, 'nude');
});

test('parseAppearanceBlock：无块/未闭合返回空条目，strip 去掉未闭合块', () => {
  const none = parseAppearanceBlock('只有正文，没有外观块。');
  assert.deepEqual(none.entries, []);
  assert.deepEqual(none.present, []);
  assert.equal(none.raw, '');
  assert.equal(none.rest, '只有正文，没有外观块。');
  assert.equal(stripAppearanceBlock('只有正文。'), '只有正文。');

  const unclosed = parseAppearanceBlock('前文。\n<appearance>\n【秦书瑶】\n眼睛：brown eyes\n');
  assert.deepEqual(unclosed.entries, []);
  assert.deepEqual(unclosed.present, []);
  assert.equal(unclosed.rest, '前文。');
  assert.equal(stripAppearanceBlock('前文。\n<appearance>\n【秦书瑶】\n眼睛：brown eyes\n'), '前文。');
  assert.equal(stripAppearanceBlock('前文。<appearance>【甲】眼睛：blue eyes</appearance>后文'), '前文。 后文');
});

test('stripAppearanceBlock：多个块全部去掉；无块原样 trim', () => {
  const text = 'A<appearance>【甲】眼睛：blue eyes</appearance>B\n<appearance>【乙】衣服：无</appearance>C';
  const stripped = stripAppearanceBlock(text);
  assert.equal(stripped.includes('<appearance'), false);
  assert.equal(stripped.includes('blue eyes'), false);
  assert.match(stripped, /A/);
  assert.match(stripped, /B/);
  assert.match(stripped, /C/);
  assert.equal(stripAppearanceBlock('  hello  '), 'hello');
});

test('mergeAppearanceUpdate：只更新本轮在场/已知角色，不在场角色保留档案但不在 present', () => {
  const archive = seed();
  const parsed = parseAppearanceBlock('<appearance>\n【秦书瑶】\n眼睛：brown eyes\n衣服：无\n【林兰馨】\n头发：twin tails\n</appearance>');
  const merged = mergeAppearanceUpdate(archive, parsed, collectCharacterAppearances([book], settings));
  assert.deepEqual(merged.present, ['秦书瑶', '林兰馨']);
  assert.equal(merged.characters['秦书瑶'].eyes, 'brown eyes');
  assert.equal(merged.characters['秦书瑶'].clothing, 'nude');
  assert.equal(merged.characters['林兰馨'].hair, 'twin tails');
  assert.equal(merged.characters['林兰馨'].eyes, 'violet eyes', '未提供的稳定字段沿用');
  assert.equal(merged.characters['林兰馨'].clothing, 'white shirt, dark pleated skirt', '未提供的衣服沿用');
  assert.equal(merged.characters['秋月爱莉'].eyes, 'blue eyes', '不在场角色档案保留');
  assert.equal(merged.present.includes('秋月爱莉'), false);
  assert.equal(merged.characters['秦书瑶'].source, 'ai');
  // 不修改入参
  assert.equal(archive.present.length, 0);
  assert.equal(archive.characters['秦书瑶'].clothing, 'cream cardigan');
});

test('mergeAppearanceUpdate：衣服省略沿用、nude 覆盖旧衣服、nude 后省略不回退旧衣服', () => {
  const archive = seed();
  const clothed = archive.characters['秦书瑶'].clothing;
  assert.equal(clothed, 'cream cardigan');
  // 只更新头发：衣服沿用
  const hairOnly = mergeAppearanceUpdate(archive, parseAppearanceBlock('<appearance>【秦书瑶】\n头发：twin tails\n</appearance>'), []);
  assert.equal(hairOnly.characters['秦书瑶'].clothing, 'cream cardigan');
  // 衣服：无 覆盖旧衣服
  const nude = mergeAppearanceUpdate(hairOnly, parseAppearanceBlock('<appearance>【秦书瑶】\n衣服：无\n</appearance>'), []);
  assert.equal(nude.characters['秦书瑶'].clothing, 'nude');
  assert.equal(nude.characters['秦书瑶'].hair, 'twin tails');
  // 再下一轮省略衣服：保持 nude，不能回退到 cream cardigan
  const stillNude = mergeAppearanceUpdate(nude, parseAppearanceBlock('<appearance>【秦书瑶】\n眼睛：brown eyes\n</appearance>'), []);
  assert.equal(stillNude.characters['秦书瑶'].clothing, 'nude');
  assert.equal(stillNude.characters['秦书瑶'].eyes, 'brown eyes');
  // 空值（衣服：）也视为未提供，不能回退
  const emptyClothing = mergeAppearanceUpdate(nude, parseAppearanceBlock('<appearance>【秦书瑶】\n衣服：\n头发：long hair\n</appearance>'), []);
  assert.equal(emptyClothing.characters['秦书瑶'].clothing, 'nude');
  // 之后剧情穿衣：可以重新覆盖
  const dressedAgain = mergeAppearanceUpdate(nude, parseAppearanceBlock('<appearance>【秦书瑶】\n衣服：white blouse\n</appearance>'), []);
  assert.equal(dressedAgain.characters['秦书瑶'].clothing, 'white blouse');
});

test('mergeAppearanceUpdate：未知角色忽略；knownNames 支持别名与用户别名；重复名去重保序', () => {
  const archive = seed();
  const known = collectCharacterAppearances([book], settings);
  const parsed = parseAppearanceBlock('<appearance>\n【书瑶】\n眼睛：brown eyes\n【路人甲】\n眼睛：red eyes\n【秦书瑶】\n头发：twin tails\n【你】\n衣服：无\n</appearance>');
  const merged = mergeAppearanceUpdate(archive, parsed, [...known, { name: '阿振', isUser: true, aliases: ['你', '用户', '主角'] }]);
  assert.deepEqual(merged.present, ['秦书瑶', '阿振']);
  assert.equal('路人甲' in merged.characters, false);
  assert.equal(merged.characters['秦书瑶'].eyes, 'brown eyes');
  assert.equal(merged.characters['秦书瑶'].hair, 'twin tails');
  assert.equal(merged.characters['阿振'].clothing, 'nude');
  assert.equal(merged.characters['阿振'].isUser, true);
});

test('mergeAppearanceUpdate：空 parsed 清空 present 但保留档案；无档案/未知名安全', () => {
  const archive = seed();
  const cleared = mergeAppearanceUpdate(archive, parseAppearanceBlock('没有块'), []);
  assert.deepEqual(cleared.present, []);
  assert.equal(Object.keys(cleared.characters).length, 5);
  const fromEmpty = mergeAppearanceUpdate(null, parseAppearanceBlock('<appearance>【秦书瑶】\n眼睛：brown eyes\n</appearance>'), ['秦书瑶']);
  assert.equal(fromEmpty.characters['秦书瑶'].eyes, 'brown eyes');
  assert.deepEqual(fromEmpty.present, ['秦书瑶']);
  const unknownOnly = mergeAppearanceUpdate(null, parseAppearanceBlock('<appearance>【陌生人】\n眼睛：red eyes\n</appearance>'), []);
  assert.deepEqual(unknownOnly.characters, {});
  assert.deepEqual(unknownOnly.present, []);
});

test('buildAppearancePromptBlock：规则齐全、含档案摘要与“衣服：无”，长度约 500~1100', () => {
  const archive = seed();
  const block = buildAppearancePromptBlock(archive);
  assert.match(block, /【角色外观档案（每轮回复必须更新）】/);
  assert.match(block, /<appearance>/);
  assert.match(block, /<\/appearance>/);
  assert.match(block, /只写本轮真正在场的角色/);
  assert.match(block, /不在场角色不要写/);
  assert.match(block, /眼睛、脸型、头发、体型、衣服、配饰、特征/);
  assert.match(block, /不必每轮重复/);
  assert.match(block, /衣服按剧情变化，不强制每轮更新/);
  assert.match(block, /无衣物\/裸体剧情必须写「衣服：无」/);
  assert.match(block, /不得给角色加衣服/);
  assert.match(block, /配图 prompt 也不得出现任何衣物、鞋袜、内衣标签/);
  assert.match(block, /不要放进 ``` 代码围栏/);
  assert.match(block, /不要输出 HTML、脚本、界面或解释/);
  assert.match(block, /只填字段/);
  assert.match(block, /当前档案/);
  assert.match(block, /- 秦书瑶：脸型 soft oval face, fair skin；头发 long dark hair；衣服 cream cardigan/);
  assert.match(block, /- 阿振（用户\/主角）：头发 short black hair；衣服 dark hoodie/);
  assert.equal(block.length >= 500 && block.length <= 1100, true, `长度 ${block.length}`);
  // 无档案 / 空档案不注入
  assert.equal(buildAppearancePromptBlock(null), '');
  assert.equal(buildAppearancePromptBlock({ characters: {}, present: [] }), '');
});

test('buildAppearancePromptBlock：nude 显示“无衣物（禁止加衣物）”；presentNames 可限定摘要角色', () => {
  const archive = mergeAppearanceUpdate(seed(), parseAppearanceBlock('<appearance>【秦书瑶】\n衣服：无\n</appearance>'), []);
  const block = buildAppearancePromptBlock(archive);
  assert.match(block, /- 秦书瑶：.*衣服 无衣物（禁止加衣物）/);
  const only = buildAppearancePromptBlock(archive, { presentNames: ['秦书瑶'] });
  assert.match(only, /- 秦书瑶：/);
  assert.equal(only.includes('- 林兰馨：'), false);
  assert.equal(only.includes('- 阿振（用户/主角）：'), false);
});

test('buildAppearanceImageConstraint：只列在场/指定角色，nude 明确禁止衣物标签，稳定特征按档案', () => {
  const archive = mergeAppearanceUpdate(seed(), parseAppearanceBlock('<appearance>【秦书瑶】\n衣服：无\n</appearance>'), []);
  // present = ['秦书瑶']：只列在场角色
  const constraint = buildAppearanceImageConstraint(archive);
  assert.match(constraint, /【角色外观档案约束（生图必须遵守）】/);
  assert.match(constraint, /- 秦书瑶：.*衣服 无衣物（禁止任何衣物\/鞋袜\/内衣标签）/);
  assert.equal(constraint.includes('林兰馨'), false, '不在场角色不列');
  assert.equal(constraint.includes('秋月爱莉'), false);
  assert.match(constraint, /当前无衣物角色：秦书瑶/);
  assert.match(constraint, /禁止给这些角色添加任何衣物、鞋袜、内衣标签/);
  assert.match(constraint, /只保留 nude\/naked\/bare/);
  assert.match(constraint, /只写当前在场角色；角色名只进 characters/);
  assert.match(constraint, /prompt 必须写上述稳定特征/);
  // 指定角色
  const specified = buildAppearanceImageConstraint(archive, { presentNames: ['林兰馨'] });
  assert.match(specified, /- 林兰馨：.*眼睛 violet eyes/);
  assert.equal(specified.includes('秦书瑶'), false);
  assert.match(specified, /衣服按剧情更新，不强制与档案一致/);
  // 混合 nude / 穿衣：只禁止 nude 角色的衣物，不把所有人写成无衣物
  const mixed = buildAppearanceImageConstraint(archive, { presentNames: ['秦书瑶', '林兰馨'] });
  assert.match(mixed, /当前无衣物角色：秦书瑶/);
  assert.match(mixed, /其余穿衣角色按档案与剧情穿着/);
  // 无档案 / 无字段
  assert.equal(buildAppearanceImageConstraint(null), '');
  assert.equal(buildAppearanceImageConstraint({ characters: { 甲: { name: '甲', clothing: '' } }, present: ['甲'] }), '');
});

test('enforceNudityInPrompt：全部 nude 时删除衣物/鞋袜/内衣标签、保留裸体词并补 nude female', () => {
  const archive = mergeAppearanceUpdate(seed(), parseAppearanceBlock('<appearance>【秦书瑶】\n衣服：无\n</appearance>'), []);
  const input = '1girl, standing in the classroom, white shirt, dark pleated skirt, black stockings, brown shoes, long dark hair, medium shot';
  const result = enforceNudityInPrompt(input, ['秦书瑶'], archive);
  assert.equal(result.changed, true);
  assert.deepEqual(result.nudeNames, ['秦书瑶']);
  for (const word of ['shirt', 'skirt', 'stockings', 'shoes']) {
    assert.equal(new RegExp(`\\b${word}\\b`, 'i').test(result.prompt), false, `应删除 ${word}`);
  }
  assert.match(result.prompt, /nude female/);
  assert.match(result.prompt, /1girl/);
  assert.match(result.prompt, /long dark hair/);
  assert.match(result.prompt, /medium shot/);
  assert.equal(result.prompt.startsWith('nude female'), true, 'nude 标签放最前');
  // 已包含 nude female 时不重复添加
  const again = enforceNudityInPrompt('nude female, 1girl, long dark hair, medium shot', ['秦书瑶'], archive);
  assert.equal(again.changed, false);
  assert.equal(again.prompt, 'nude female, 1girl, long dark hair, medium shot');
});

test('enforceNudityInPrompt：按档案性别补 nude male（用户）；保留 gloves/眼镜/发饰等配饰与 short hair', () => {
  const archive = mergeAppearanceUpdate(seed(), parseAppearanceBlock('<appearance>【阿振】\n衣服：无\n</appearance>'), []);
  const result = enforceNudityInPrompt('1boy, standing, dark hoodie, jeans, white sneakers, short black hair, glasses, gloves, hair tie, medium shot', ['阿振'], archive);
  assert.equal(result.changed, true);
  assert.match(result.prompt, /nude male/);
  for (const word of ['hoodie', 'jeans', 'sneakers']) {
    assert.equal(new RegExp(`\\b${word}\\b`, 'i').test(result.prompt), false, `应删除 ${word}`);
  }
  assert.match(result.prompt, /short black hair/, 'short 不应被当成 shorts 删除');
  assert.match(result.prompt, /glasses/);
  assert.match(result.prompt, /gloves/, '保留 gloves');
  assert.match(result.prompt, /hair tie/, '保留 hair tie（配饰）');
});

test('enforceNudityInPrompt：nude 标签保留 nude/naked/bare；其他常见衣物词都能删', () => {
  const archive = mergeAppearanceUpdate(seed(), parseAppearanceBlock('<appearance>【秦书瑶】\n衣服：无\n</appearance>'), []);
  const input = 'naked, bare shoulders, 1girl, blouse, cardigan, trousers, shorts, underwear, bra, panties, pantyhose, socks, boots, school uniform, nightgown, camisole, bow tie, necktie, long sleeves, new outfit, slippers, leggings, medium shot';
  const result = enforceNudityInPrompt(input, ['秦书瑶'], archive);
  assert.match(result.prompt, /naked/);
  assert.match(result.prompt, /bare shoulders/);
  assert.match(result.prompt, /nude female/);
  for (const word of ['blouse', 'cardigan', 'trousers', 'shorts', 'underwear', 'bra', 'panties', 'pantyhose', 'socks', 'boots', 'uniform', 'nightgown', 'camisole', 'bow tie', 'necktie', 'sleeves', 'outfit', 'slippers', 'leggings']) {
    assert.equal(new RegExp(`\\b${word}\\b`, 'i').test(result.prompt), false, `应删除 ${word}`);
  }
  // shirtless / dress 等不误删裸体词
  const shirtless = enforceNudityInPrompt('1girl, shirtless, long dark hair, medium shot', ['秦书瑶'], archive);
  assert.match(shirtless.prompt, /shirtless/);
  assert.match(shirtless.prompt, /nude female/);
});

test('enforceNudityInPrompt：混合 nude/穿衣、未知角色、空 characters 回退 present、无 present 均不误删', () => {
  const archive = mergeAppearanceUpdate(seed(), parseAppearanceBlock('<appearance>【秦书瑶】\n衣服：无\n【林兰馨】\n头发：twin tails\n</appearance>'), []);
  // 混合：秦书瑶 nude + 林兰馨穿衣 → 不全局删衣
  const mixedPrompt = '1girl, white shirt, dark pleated skirt, standing, medium shot';
  const mixed = enforceNudityInPrompt(mixedPrompt, ['秦书瑶', '林兰馨'], archive);
  assert.equal(mixed.changed, false);
  assert.equal(mixed.prompt, mixedPrompt);
  assert.deepEqual(mixed.nudeNames, ['秦书瑶']);
  // 未知角色混入 → 保守不删
  const withUnknown = enforceNudityInPrompt(mixedPrompt, ['秦书瑶', '路人甲'], archive);
  assert.equal(withUnknown.changed, false);
  assert.equal(withUnknown.prompt, mixedPrompt);
  // 空 characters → 用 archive.present；本轮 present 是 [秦书瑶, 林兰馨]（混合）→ 不删
  const fallbackMixed = enforceNudityInPrompt(mixedPrompt, [], archive);
  assert.equal(fallbackMixed.changed, false);
  // present 只有秦书瑶（nude）时，空 characters 才清理
  const onlyNude = { ...archive, present: ['秦书瑶'] };
  const fallbackNude = enforceNudityInPrompt(mixedPrompt, [], onlyNude);
  assert.equal(fallbackNude.changed, true);
  assert.match(fallbackNude.prompt, /nude female/);
  assert.equal(/\b(?:shirt|skirt)\b/i.test(fallbackNude.prompt), false);
  // 无 present / 无档案 / 空 prompt 不处理
  const noPresent = { ...archive, present: [] };
  assert.deepEqual(enforceNudityInPrompt(mixedPrompt, [], noPresent), { prompt: mixedPrompt, changed: false, nudeNames: [] });
  assert.deepEqual(enforceNudityInPrompt(mixedPrompt, ['秦书瑶'], null), { prompt: mixedPrompt, changed: false, nudeNames: [] });
  assert.deepEqual(enforceNudityInPrompt('', ['秦书瑶'], archive), { prompt: '', changed: false, nudeNames: [] });
});

test('enforceNudityInPrompt：用户别名（你/主角）可解析到档案用户；未知性别回退 nude', () => {
  const archive = mergeAppearanceUpdate(seed(), parseAppearanceBlock('<appearance>【你】\n衣服：无\n</appearance>'), []);
  const result = enforceNudityInPrompt('1boy, standing, dark hoodie, medium shot', ['主角'], archive);
  assert.equal(result.changed, true);
  assert.deepEqual(result.nudeNames, ['阿振']);
  assert.match(result.prompt, /nude male/);
  assert.equal(/\bhoodie\b/i.test(result.prompt), false);
  // 未知性别角色：仅补 nude
  const noGender = { characters: { 神秘人: { name: '神秘人', isUser: false, clothing: 'nude', gender: '', eyes: '', face: '', hair: '', body: '', accessories: '', marks: '', source: 'ai', updatedAt: '' } }, present: ['神秘人'] };
  const unknownGender = enforceNudityInPrompt('standing, white shirt, medium shot', ['神秘人'], noGender);
  assert.equal(unknownGender.changed, true);
  assert.match(unknownGender.prompt, /\bnude\b/);
  assert.equal(/\bwhite shirt\b/i.test(unknownGender.prompt), false);
});

test('appearanceSummary：只显示在场角色、7 字段齐全、nude 显示“无衣物”、无在场返回 []', () => {
  const archive = mergeAppearanceUpdate(seed(), parseAppearanceBlock('<appearance>【秦书瑶】\n衣服：无\n</appearance>'), []);
  const summary = appearanceSummary(archive);
  assert.equal(summary.length, 1);
  assert.equal(summary[0].name, '秦书瑶');
  assert.equal(summary[0].nude, true);
  assert.deepEqual(summary[0].fields.map((field) => field.key), ['eyes', 'face', 'hair', 'body', 'clothing', 'accessories', 'marks']);
  assert.equal(summary[0].fields.find((field) => field.key === 'clothing').value, '无衣物');
  assert.equal(summary[0].fields.find((field) => field.key === 'face').value, 'soft oval face, fair skin');
  assert.equal(summary[0].fields.find((field) => field.key === 'eyes').value, '');
  assert.match(summary[0].text, /脸型 soft oval face, fair skin/);
  assert.match(summary[0].text, /衣服 无衣物/);
  assert.equal(appearanceSummary(archive, ['林兰馨'])[0].name, '林兰馨');
  assert.equal(appearanceSummary(archive, ['不存在']).length, 0);
  assert.deepEqual(appearanceSummary({ ...archive, present: [] }), []);
  assert.deepEqual(appearanceSummary(null), []);
});

test('resolveAppearanceNames：规范名/别名/用户别名解析；不修改入参', () => {
  const archive = seed();
  assert.deepEqual(resolveAppearanceNames(archive, ['书瑶', '你', '路人']), ['秦书瑶', '阿振']);
  assert.deepEqual(resolveAppearanceNames(archive, [], { fallbackPresent: true }), []);
  const withPresent = { ...archive, present: ['秦书瑶'] };
  assert.deepEqual(resolveAppearanceNames(withPresent, [], { fallbackPresent: true }), ['秦书瑶']);
});

test('buildChatMessagesWithMeta：传 archive 时系统提示含外观规则与档案摘要；旧调用不注入', () => {
  const archive = mergeAppearanceUpdate(seed(), parseAppearanceBlock('<appearance>【秦书瑶】\n衣服：无\n</appearance>'), []);
  const persona = normalizePersona({ name: '星澄学园', systemPrompt: 'ROLE_CARD' });
  const { messages } = buildChatMessagesWithMeta(persona, [{ role: 'user', content: '继续' }], {
    userName: '阿振',
    userDescription: '阿振，男，20 岁，大学生。',
    appearanceArchive: archive,
  });
  const sys = messages[0].content;
  assert.match(sys, /【角色外观档案（每轮回复必须更新）】/);
  assert.match(sys, /无衣物\/裸体剧情必须写「衣服：无」/);
  assert.match(sys, /- 秦书瑶：.*衣服 无衣物（禁止加衣物）/);
  assert.match(sys, /【用户身份（最高优先级）】/, 'T32 用户身份仍保留');
  const lockIndex = sys.indexOf('【最高优先级 · 当前角色与规则锁定】');
  const appearanceIndex = sys.indexOf('【角色外观档案（每轮回复必须更新）】');
  assert.equal(lockIndex >= 0 && lockIndex < appearanceIndex, true);
  // 旧调用不传 archive：不注入外观块
  const legacy = buildChatMessages(persona, [{ role: 'user', content: '继续' }], { userName: '阿振' });
  assert.equal(legacy[0].content.includes('【角色外观档案（每轮回复必须更新）】'), false);
  // 通过 imageGen.appearanceArchive 传入也生效
  const viaImageGen = buildChatMessagesWithMeta(persona, [], { imageGen: { count: 'story', appearances: [], appearanceArchive: archive } });
  assert.match(viaImageGen.messages[0].content, /【角色外观档案（每轮回复必须更新）】/);
});

test('buildImageInstruction / buildImageFillInstruction：档案模式加入约束并停用旧前缀文案，保留阶段规则与 T29 开关', () => {
  const archive = mergeAppearanceUpdate(seed(), parseAppearanceBlock('<appearance>【秦书瑶】\n衣服：无\n</appearance>'), []);
  const instruction = buildImageInstruction('story', {
    appearances: collectCharacterAppearances([book], settings),
    appearanceArchive: archive,
    storyState: 'explicit',
  });
  assert.match(instruction, /【角色外观档案约束（生图必须遵守）】/);
  assert.match(instruction, /- 秦书瑶：.*衣服 无衣物（禁止任何衣物\/鞋袜\/内衣标签）/);
  assert.match(instruction, /禁止给这些角色添加任何衣物、鞋袜、内衣标签/);
  assert.equal(instruction.includes('固定外貌由后台自动放在 prompt 最前面'), false, '旧前缀文案停用');
  assert.equal(instruction.includes('后台会按这个顺序自动拼接对应固定外观'), false);
  assert.equal(instruction.includes('后台不再拼接旧固定外观前缀'), true);
  assert.match(instruction, /【剧情阶段/);
  assert.match(instruction, /角色外观档案约束/);
  assert.equal(instruction.includes('固定外貌由系统前缀提供'), false, '档案模式下 T33 的旧外貌边界改为档案约束');
  assert.match(instruction, /约 25~60 个英文标签/);
  // 用户入画规则改为按档案
  assert.match(instruction, /用户\/主角「阿振」如入画.*其外观以【角色外观档案约束】为准/);

  const fill = buildImageFillInstruction({
    missing: 1, expected: 2, actual: 1,
    appearances: collectCharacterAppearances([book], settings),
    appearanceArchive: archive,
    storyState: 'explicit',
    styleExamples: ['1girl, standing by the window, medium shot'],
  });
  assert.match(fill, /【角色外观档案约束（生图必须遵守）】/);
  assert.match(fill, /当前无衣物角色：秦书瑶/);
  assert.equal(fill.includes('角色固定外观由系统自动拼在 prompt 最前面'), false);
  assert.match(fill, /后台不再拼接旧固定外观前缀/);
  assert.match(fill, /用户\/主角「阿振」如入画.*其外观以【角色外观档案约束】为准/);
  assert.match(fill, /本轮剧情阶段/);
  assert.equal(fill.includes('固定外貌由系统前缀提供'), false, '档案模式下 T33 的旧外貌边界改为档案约束');
  assert.match(fill, /角色外观以档案约束为准/);
  assert.match(fill, /必须按照之前已有图片的提示词格式\/风格来写/);
  assert.match(fill, /约 25~60 个英文标签/);
  // 档案 + T29 关闭固定外貌约束时，仍以档案为准（不会退回旧前缀）
  const noFixed = buildImageInstruction('story', { appearanceArchive: archive, rule: { forbidFixedAppearance: false } });
  assert.match(noFixed, /【角色外观档案约束（生图必须遵守）】/);
  assert.equal(noFixed.includes('固定外貌由后台自动放在 prompt 最前面'), false);
  // 空档案 / 不传：保持旧输出兼容
  const plain = buildImageInstruction('story', { appearances: collectCharacterAppearances([book], settings) });
  assert.equal(plain.includes('角色外观档案约束'), false);
  assert.match(plain, /角色固定外貌由后台自动放在 prompt 最前面/);
  assert.equal(buildImageInstruction('story', { appearanceArchive: null }), buildImageInstruction('story', {}));
  assert.equal(buildImageInstruction('story', { appearanceArchive: { characters: {}, present: [] } }), buildImageInstruction('story', {}));
  // 档案里已有角色但字段暂缺：仍走档案模式（不声称后台会拼旧固定外观）
  const emptyFields = buildImageInstruction('story', { appearanceArchive: { characters: { 秦书瑶: { name: '秦书瑶', clothing: '' } }, present: [] } });
  assert.equal(emptyFields.includes('固定外貌由后台自动放在 prompt 最前面'), false);
  assert.match(emptyFields, /以【角色外观档案约束】为准/);
  assert.equal(buildAppearanceImageConstraint({ characters: { 秦书瑶: { name: '秦书瑶', clothing: '' } }, present: [] }), '');
});

test('appCore：appearanceArchives 默认 {}，normalizeAppearanceArchives 归一/丢弃非法与空档案', () => {
  assert.deepEqual(defaults.appearanceArchives, {});
  assert.deepEqual(normalizeAppearanceArchives(undefined), {});
  assert.deepEqual(normalizeAppearanceArchives([]), {});
  assert.deepEqual(normalizeAppearanceArchives('bad'), {});
  const normalized = normalizeAppearanceArchives({
    p1: {
      characters: {
        秦书瑶: { name: '秦书瑶', eyes: 'brown eyes', clothing: '无', gender: 'female', source: 'ai', updatedAt: 't1' },
      },
      present: ['秦书瑶', '不存在'],
      updatedAt: 't2',
    },
    p2: { characters: {}, present: [] },
    p3: null,
  });
  assert.deepEqual(Object.keys(normalized), ['p1']);
  assert.equal(normalized.p1.characters['秦书瑶'].clothing, 'nude');
  assert.equal(normalized.p1.characters['秦书瑶'].gender, 'female');
  assert.deepEqual(normalized.p1.present, ['秦书瑶']);
});

test('normalizeAppearanceArchive：非法输入安全，字段裁剪与衣服归一', () => {
  assert.deepEqual(normalizeAppearanceArchive(null), { characters: {}, present: [], presentBySession: {}, updatedAt: '' });
  const normalized = normalizeAppearanceArchive({
    characters: {
      甲: { name: '甲', eyes: '  blue eyes  ', clothing: 'none', isUser: true, source: 'weird' },
      乙: 'bad',
      '': { name: '' },
    },
    present: ['甲', '乙', '丙'],
    updatedAt: 't',
  });
  assert.deepEqual(Object.keys(normalized.characters), ['甲']);
  assert.equal(normalized.characters['甲'].eyes, 'blue eyes');
  assert.equal(normalized.characters['甲'].clothing, 'nude');
  assert.equal(normalized.characters['甲'].isUser, true);
  assert.equal(normalized.characters['甲'].source, 'worldbook');
  assert.deepEqual(normalized.present, ['甲']);
  assert.equal(normalized.updatedAt, 't');
});

test('T36 faceless：世界书 faceless male 时用户标记无脸，约束不写脸/发/眼', () => {
  const facelessBook = normalizeWorldBook({
    id: 'book-faceless',
    name: 'faceless 测试',
    enabled: true,
    entries: [
      { id: 'f-rule', name: '生图规则', content: '有男方时使用 faceless male；不露脸。', constant: true },
      { id: 'f-user', name: '阿振', keywords: ['阿振'], appearanceTags: '1boy, male, 18-year-old, short black hair, clean-shaven, dark eyes, lean build, white shirt' },
    ],
  });
  const archive = seedAppearanceArchive({ worldBooks: [facelessBook], settings: { userName: '阿振', userAppearanceTags: '1boy, male, 18-year-old, short black hair, clean-shaven, dark eyes, lean build, white shirt' } });
  const user = archive.characters['阿振'];
  assert.equal(user.faceless, true);
  const constraint = buildAppearanceImageConstraint(archive, { presentNames: ['阿振'] });
  assert.match(constraint, /无脸角色：阿振/);
  assert.match(constraint, /faceless male|不露脸/);
  assert.equal(/dark eyes|clean-shaven|short black hair/i.test(constraint), false, 'faceless 约束不应写用户脸/发/眼');
  assert.match(constraint, /lean build|white shirt/i);
  const promptBlock = buildAppearancePromptBlock(archive);
  assert.match(promptBlock, /无脸\/faceless/);
  // 无 faceless 规则的普通世界书不应误标
  assert.equal(seed().characters['阿振'].faceless, false);
});

test('T36 presentBySession：按会话保存在场角色，不串场；清理 fallback 支持当前会话', () => {
  const base = seed();
  const s1 = mergeAppearanceUpdate(base, parseAppearanceBlock('<appearance>【秦书瑶】\n衣服：无\n</appearance>'), [], { sessionId: 's1' });
  assert.deepEqual(s1.present, ['秦书瑶']);
  assert.deepEqual(s1.presentBySession.s1, ['秦书瑶']);
  const s2 = mergeAppearanceUpdate(s1, parseAppearanceBlock('<appearance>【林兰馨】\n衣服：white shirt\n</appearance>'), [], { sessionId: 's2' });
  assert.deepEqual(s2.present, ['林兰馨']);
  assert.deepEqual(s2.presentBySession.s1, ['秦书瑶'], '旧会话 present 保留');
  assert.deepEqual(s2.presentBySession.s2, ['林兰馨']);
  assert.equal(appearanceSummary(s2, ['秦书瑶'])[0].name, '秦书瑶');
  assert.equal(appearanceSummary(s2, ['林兰馨'])[0].name, '林兰馨');
  // 当前会话 present 为空时，不拿全局 present 做清理
  const prompt = '1girl, white shirt, standing in classroom';
  assert.equal(enforceNudityInPrompt(prompt, [], s2, { presentNames: [] }).changed, false);
  // 指定当前会话 present 为 nude 的秦书瑶时才清理
  const cleaned = enforceNudityInPrompt('1girl, white shirt, standing in classroom', [], s2, { presentNames: ['秦书瑶'] });
  assert.equal(cleaned.changed, true);
  assert.match(cleaned.prompt, /nude female/);
});

test('T36 外观块位置：提示词要求放在开头（Slate 后、正文/首图前），不再要求末尾', () => {
  const block = buildAppearancePromptBlock(seed());
  assert.match(block, /开头/);
  assert.match(block, /<Slate>/);
  assert.equal(block.includes('最末尾'), false);
});

test('完整链路：seed → AI 回复块 → merge → 配图约束 → 无衣物清理 → 小条摘要', () => {
  let archive = seed();
  const reply = [
    '她把外套搭在椅背上，转过身来。',
    '',
    '```img',
    '{"title":"转身","characters":["秦书瑶"],"prompt":"1girl, white shirt, beige cardigan, standing in the classroom, medium shot, soft light"}',
    '```',
    '',
    '<appearance>',
    '【秦书瑶】',
    '眼睛：brown eyes',
    '脸型：soft oval face, fair skin',
    '头发：long dark hair',
    '体型：curvy, soft body',
    '衣服：无',
    '</appearance>',
  ].join('\n');
  const parsed = parseAppearanceBlock(reply);
  archive = mergeAppearanceUpdate(archive, parsed, collectCharacterAppearances([book], settings));
  assert.deepEqual(archive.present, ['秦书瑶']);
  const display = stripAppearanceBlock(reply);
  assert.equal(display.includes('<appearance>'), false);
  assert.equal(display.includes('brown eyes'), false);
  const blocks = parseImageBlocks(display);
  assert.equal(blocks.length, 1);
  const nudity = enforceNudityInPrompt(blocks[0].prompt, blocks[0].characters, archive);
  assert.equal(nudity.changed, true);
  assert.match(nudity.prompt, /nude female/);
  assert.equal(/\b(?:shirt|cardigan)\b/i.test(nudity.prompt), false);
  const constraint = buildAppearanceImageConstraint(archive);
  assert.match(constraint, /当前无衣物角色：秦书瑶/);
  const summary = appearanceSummary(archive);
  assert.equal(summary[0].nude, true);
  assert.equal(summary[0].fields.find((field) => field.key === 'clothing').value, '无衣物');
  assert.equal(summary[0].fields.find((field) => field.key === 'eyes').value, 'brown eyes');
  // 下一轮：只写林兰馨 → present 只剩林兰馨；秦书瑶档案与 nude 状态保留
  const next = mergeAppearanceUpdate(archive, parseAppearanceBlock('<appearance>【林兰馨】\n头发：twin tails\n</appearance>'), collectCharacterAppearances([book], settings));
  assert.deepEqual(next.present, ['林兰馨']);
  assert.equal(next.characters['秦书瑶'].clothing, 'nude');
  assert.equal(next.characters['林兰馨'].hair, 'twin tails');
  const nextConstraint = buildAppearanceImageConstraint(next);
  assert.match(nextConstraint, /- 林兰馨：/);
  assert.equal(nextConstraint.includes('秦书瑶'), false, '不在场角色不进入当前配图约束');
});

test('App 接线（源码检查）：旧外观前缀停用，档案链路与底部小条已接入', () => {
  const appSource = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.equal(appSource.includes('enrichImageBlocksWithAppearances'), false, 'App 不再调用旧外观前缀函数');
  assert.equal(appSource.includes('applyCharacterAppearanceToPrompt'), false, 'App 不再调用旧外观前缀函数');
  for (const token of [
    'seedAppearanceArchive(', 'parseAppearanceBlock(', 'stripAppearanceBlock(', 'mergeAppearanceUpdate(',
    'enforceNudityInPrompt(', 'appearanceSummary(', 'buildAppearanceImageConstraint(',
    'appearanceArchives', 'appearance-bar', 'setAppearanceBarOpen(false)',
    'presentBySession', 'appearanceStale', 'archiveWithSessionPresent(',
  ]) {
    assert.equal(appSource.includes(token), true, `App 应包含 ${token}`);
  }
  // 聊天消息与配图/补图指令都传档案
  assert.match(appSource, /buildChatMessagesWithMeta\([\s\S]*?appearanceArchive/);
  assert.match(appSource, /buildImageFillInstruction\(\{[\s\S]*?appearanceArchive/);
  // 显示与流式：assistant 正文会去掉外观块
  assert.match(appSource, /stripAppearanceBlock\((?:rawContent|displayRaw)\)/);
  // 图片详情有“角色外观”行
  const dialogsSource = readFileSync(new URL('../src/dialogs.jsx', import.meta.url), 'utf8');
  assert.match(dialogsSource, /角色外观/);
  assert.match(dialogsSource, /appearanceNames/);
  // 样式文件存在并已接入入口
  const mainSource = readFileSync(new URL('../src/main.jsx', import.meta.url), 'utf8');
  assert.match(mainSource, /appearance\.css/);
});

console.log(`\n${passed} appearance archive tests passed.`);
