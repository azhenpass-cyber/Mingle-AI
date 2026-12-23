import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { DEFAULT_IMAGE_RULE, normalizeImageRule } from '../src/imageRule.js';
import { buildImageFillInstruction, buildImageInstruction } from '../src/chatImages.js';
import { defaults } from '../src/appCore.js';

// T32：统一 tags 后重新生成的新基线（16 组：auto/story/soft:4/固定 3 × 写实/非写实 × 无角色/两角色）。
const BASELINE_INSTRUCTION_HASHES = {
  "auto|tags|non|nochars": "ebe329877dcec6087b8639a5cae25ee95d2f5eaaa17d9cbb48a6d99da498ca24",
  "auto|tags|non|twochars": "705cea9f05f462e89058f6d22eebb57a61b4d44667e0891f551635cd3cbbe26d",
  "auto|tags|real|nochars": "742313f83b189db9961633529d0ac796df7c35f07d52115f7df61ce6238c4b36",
  "auto|tags|real|twochars": "bd95843d5a76e5a533cd635a01be5c890070c10c949f1a8036c34d91a3a5c349",
  "story|tags|non|nochars": "67105fe5a5c5bd747ba12b0ae6835594ac38a2c422abdb2bea87711083684358",
  "story|tags|non|twochars": "8d812750c566e184f23fc14d03d267bc100645e2815f65f378798f3c16d2676e",
  "story|tags|real|nochars": "71913e2ff006f22dcc0b51e176f18217396aa9b5ec7f5f0ace9cebe859fc4923",
  "story|tags|real|twochars": "b0f9b32b8099d278ad5811cea249098553402107fe8e38c0038df9d7bce45b69",
  "soft:4|tags|non|nochars": "813c8e7fadcd854df7ed53fd002efc7a36f20a72d0797b544c61fc7b884f1ca4",
  "soft:4|tags|non|twochars": "02fa003db03c6e6c306dd7a37e7e6969e5769041ffa8733c089d6523c2bd8ef5",
  "soft:4|tags|real|nochars": "0f65ff2f81b6dd9a396d5810f177d91db5b877ebac563f25d2c472596dc5a46c",
  "soft:4|tags|real|twochars": "5d8f216143ddb8166e8fa8ef363ac725590214653489717223cf5e99ef53cd9d",
  "3|tags|non|nochars": "edae7c4018986045e4fb377eb06379f049b99c1d104474154356cc9dd38d0d4e",
  "3|tags|non|twochars": "924b71ad65c35d2c74d4ec0b6096dde2a68c9b24fb52a2ae9f0b8d00e51d1f05",
  "3|tags|real|nochars": "f191130c036ce6c32faf954d15ea324e4164b0850a337e8eedb4b7a6ae824da6",
  "3|tags|real|twochars": "6993e10310f92924c94eb1f43291253f11102814e785987234473a7da8b3fc37"
};
const BASELINE_FILL_HASHES = {
  "auto|tags|non|nochars": "511198e45c2c93e673d55d55b2de206b876f29b05fbd6a80d0d72312cacf5a71",
  "auto|tags|non|twochars": "4e14971c9489a97372e1828473405785715e95cbceb2af4481f1c3823ce3f963",
  "auto|tags|real|nochars": "98f3223f0ec56232263422ec60257da7e063c21a854691f4ca836492bd0f7a04",
  "auto|tags|real|twochars": "4795ca8aa9039728c2c2395309b6c2f317440a813b075d8918b1997484f020d0",
  "story|tags|non|nochars": "511198e45c2c93e673d55d55b2de206b876f29b05fbd6a80d0d72312cacf5a71",
  "story|tags|non|twochars": "4e14971c9489a97372e1828473405785715e95cbceb2af4481f1c3823ce3f963",
  "story|tags|real|nochars": "98f3223f0ec56232263422ec60257da7e063c21a854691f4ca836492bd0f7a04",
  "story|tags|real|twochars": "4795ca8aa9039728c2c2395309b6c2f317440a813b075d8918b1997484f020d0",
  "soft:4|tags|non|nochars": "511198e45c2c93e673d55d55b2de206b876f29b05fbd6a80d0d72312cacf5a71",
  "soft:4|tags|non|twochars": "4e14971c9489a97372e1828473405785715e95cbceb2af4481f1c3823ce3f963",
  "soft:4|tags|real|nochars": "98f3223f0ec56232263422ec60257da7e063c21a854691f4ca836492bd0f7a04",
  "soft:4|tags|real|twochars": "4795ca8aa9039728c2c2395309b6c2f317440a813b075d8918b1997484f020d0",
  "3|tags|non|nochars": "511198e45c2c93e673d55d55b2de206b876f29b05fbd6a80d0d72312cacf5a71",
  "3|tags|non|twochars": "4e14971c9489a97372e1828473405785715e95cbceb2af4481f1c3823ce3f963",
  "3|tags|real|nochars": "98f3223f0ec56232263422ec60257da7e063c21a854691f4ca836492bd0f7a04",
  "3|tags|real|twochars": "4795ca8aa9039728c2c2395309b6c2f317440a813b075d8918b1997484f020d0"
};

let passed = 0;
const test = (name, fn) => {
  try {
    fn();
    passed += 1;
    console.log('PASS  ' + name);
  } catch (error) {
    console.error('FAIL  ' + name);
    throw error;
  }
};
const hashOf = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const appearancesSets = [[], [{ name: '角色甲', aliases: ['甲'] }, { name: '角色乙', aliases: ['乙'] }]];
const baselineCases = [];
for (const count of ['auto', 'story', 'soft:4', '3']) {
  for (const realism of [false, true]) {
    for (const [index, appearances] of appearancesSets.entries()) {
      baselineCases.push({
        key: count + '|tags|' + (realism ? 'real' : 'non') + '|' + (index === 0 ? 'nochars' : 'twochars'),
        count, promptMode: 'tags', realism, appearances,
      });
    }
  }
}

test('imageRule: DEFAULT_IMAGE_RULE 字段与默认值', () => {
  assert.deepEqual(DEFAULT_IMAGE_RULE, {
    version: 1,
    minWords: 25,
    maxWords: 60,
    forbidStacking: true,
    styleConsistency: true,
    forbidFixedAppearance: true,
    allowOptionalFields: true,
    customInstruction: '',
  });
  assert.equal(Object.isFrozen(DEFAULT_IMAGE_RULE), true);
});

test('imageRule: normalize 缺失/非法值回退默认且不共享引用', () => {
  for (const raw of [undefined, null, 'text', 42, [], {}]) {
    assert.deepEqual(normalizeImageRule(raw), { ...DEFAULT_IMAGE_RULE });
  }
  const normalized = normalizeImageRule(undefined);
  assert.notEqual(normalized, DEFAULT_IMAGE_RULE);
  normalized.customInstruction = 'changed';
  assert.equal(DEFAULT_IMAGE_RULE.customInstruction, '');
});

test('imageRule: 标签数边界（minWords/maxWords 字段名保留）、非法输入与 min>max 交换', () => {
  assert.equal(normalizeImageRule({ minWords: 1, maxWords: 999 }).minWords, 5);
  assert.equal(normalizeImageRule({ minWords: 1, maxWords: 999 }).maxWords, 200);
  assert.deepEqual([normalizeImageRule({ minWords: 80, maxWords: 20 }).minWords, normalizeImageRule({ minWords: 80, maxWords: 20 }).maxWords], [20, 80]);
  assert.equal(normalizeImageRule({ minWords: 'abc', maxWords: 60 }).minWords, 25);
  assert.equal(normalizeImageRule({ minWords: '', maxWords: null }).maxWords, 60);
  assert.deepEqual([normalizeImageRule({ minWords: 20, maxWords: 20 }).minWords, normalizeImageRule({ minWords: 20, maxWords: 20 }).maxWords], [20, 20]);
});

test('imageRule: 开关归一化、字符串限制与 trim', () => {
  const rule = normalizeImageRule({
    forbidStacking: false, styleConsistency: 0, forbidFixedAppearance: 'false', allowOptionalFields: 'true',
    customInstruction: '  ' + 'x'.repeat(700) + '  ',
  });
  assert.equal(rule.forbidStacking, false);
  assert.equal(rule.styleConsistency, false);
  assert.equal(rule.forbidFixedAppearance, false);
  assert.equal(rule.allowOptionalFields, true);
  assert.equal(rule.customInstruction.length, 600);
  assert.equal(normalizeImageRule({ customInstruction: '  柔和光线  ' }).customInstruction, '柔和光线');
});

test('imageRule: 默认 rule 下 16 组 tags instruction/fill 输出哈希与新基线一致', () => {
  for (const item of baselineCases) {
    const instruction = buildImageInstruction(item.count, { promptMode: item.promptMode, realism: item.realism, appearances: item.appearances });
    const fill = buildImageFillInstruction({ missing: 1, expected: 0, actual: 0, promptMode: item.promptMode, realism: item.realism, appearances: item.appearances, styleExamples: [] });
    assert.equal(hashOf(instruction), BASELINE_INSTRUCTION_HASHES[item.key], 'instruction ' + item.key);
    assert.equal(hashOf(fill), BASELINE_FILL_HASHES[item.key], 'fill ' + item.key);
  }
});

test('imageRule: 旧 promptMode=moss 一律按 tags 输出，不再出现 Moss 自然语言', () => {
  for (const count of ['auto', 'story', 'soft:4', '3']) {
    const mossInput = buildImageInstruction(count, { promptMode: 'moss', realism: false, appearances: [] });
    const tagsInput = buildImageInstruction(count, { promptMode: 'tags', realism: false, appearances: [] });
    assert.equal(mossInput, tagsInput, 'instruction ' + count);
    assert.equal(mossInput.includes('Moss 自然语言'), false);
    assert.equal(mossInput.includes('英文词'), false);
    assert.match(mossInput, /个英文标签/);
    const mossFill = buildImageFillInstruction({ missing: 1, expected: 0, actual: 0, promptMode: 'moss', realism: false, appearances: [], styleExamples: [] });
    const tagsFill = buildImageFillInstruction({ missing: 1, expected: 0, actual: 0, promptMode: 'tags', realism: false, appearances: [], styleExamples: [] });
    assert.equal(mossFill, tagsFill, 'fill ' + count);
    assert.equal(mossFill.includes('Moss 自然语言'), false);
    assert.equal(mossFill.includes('英文词'), false);
    assert.match(mossFill, /个英文标签/);
  }
});

test('imageRule: 默认文案保留旧约束与可选字段，并改用标签数表述', () => {
  const text = buildImageInstruction('story', { promptMode: 'moss' });
  for (const expected of [
    '约 25~60 个英文标签', '禁止两个以上 img 块连续堆在一起', '位置自查', '风格一致：必须按照之前图片',
    '不要重复固定角色外貌', '"negativePrompt"', '不要指定 providerId 或 workflowId',
    '角色固定外貌由后台自动放在 prompt 最前面',
  ]) assert.equal(text.includes(expected), true, expected);
  assert.equal(text.includes('英文词'), false);
  assert.equal(text.includes('Moss 自然语言'), false);
  const fill = buildImageFillInstruction({ missing: 1, expected: 0, actual: 0 });
  assert.equal(fill.includes('约 25~60 个英文标签'), true);
  assert.equal(fill.includes('英文词'), false);
  assert.equal(fill.includes('不要重复角色固定外貌'), true);
  assert.equal(fill.includes('角色固定外观由系统自动拼在 prompt 最前面'), true);
});

test('imageRule: forbidStacking false 去掉堆叠强约束但保留段落定位', () => {
  const rule = normalizeImageRule({ forbidStacking: false });
  const story = buildImageInstruction('story', { rule });
  assert.equal(story.includes('禁止两个以上 img 块连续堆在一起'), false);
  assert.equal(story.includes('位置自查'), false);
  assert.equal(story.includes('每个 img 块放在它所描写的剧情段落之后'), true);
  const soft = buildImageInstruction('soft:4', { rule });
  assert.equal(soft.includes('把所有图堆在一起'), false);
  const enabled = buildImageInstruction('story', { rule: { ...DEFAULT_IMAGE_RULE, forbidStacking: true } });
  assert.equal(enabled.includes('禁止两个以上 img 块连续堆在一起'), true);
  assert.equal(enabled.includes('位置自查'), true);
});

test('imageRule: styleConsistency false 省略风格一致条目', () => {
  const off = buildImageInstruction('story', { rule: { ...DEFAULT_IMAGE_RULE, styleConsistency: false } });
  assert.equal(off.includes('风格一致：必须按照之前图片'), false);
  const on = buildImageInstruction('story', { rule: { ...DEFAULT_IMAGE_RULE, styleConsistency: true } });
  assert.equal(on.includes('风格一致：必须按照之前图片'), true);
});

test('imageRule: forbidFixedAppearance false 去掉不重复外貌约束，保留 characters 与后台外观前缀', () => {
  const off = buildImageInstruction('story', { rule: { ...DEFAULT_IMAGE_RULE, forbidFixedAppearance: false } });
  assert.equal(off.includes('不要重复固定角色外貌'), false);
  assert.equal(off.includes('不要重复固定外貌'), false);
  assert.equal(off.includes('characters：按本图人物从左到右'), true);
  assert.equal(off.includes('后台会按这个顺序自动拼接对应固定外观'), true);
  assert.equal(off.includes('角色固定外貌由后台自动放在 prompt 最前面'), true);
  const fillOff = buildImageFillInstruction({ missing: 1, expected: 0, actual: 0, rule: { ...DEFAULT_IMAGE_RULE, forbidFixedAppearance: false } });
  assert.equal(fillOff.includes('不要重复角色固定外貌'), false);
  assert.equal(fillOff.includes('角色固定外观由系统自动拼在 prompt 最前面'), true);
});

test('imageRule: allowOptionalFields false 省略可选字段但保留 providerId/workflowId 禁令', () => {
  const off = buildImageInstruction('story', { rule: { ...DEFAULT_IMAGE_RULE, allowOptionalFields: false } });
  assert.equal(off.includes('"negativePrompt"'), false);
  assert.equal(off.includes('"width"/"height"'), false);
  assert.equal(off.includes('"seed"'), false);
  assert.equal(off.includes('不要指定 providerId 或 workflowId'), true);
  const on = buildImageInstruction('story', { rule: { ...DEFAULT_IMAGE_RULE, allowOptionalFields: true } });
  assert.equal(on.includes('"negativePrompt"'), true);
});

test('imageRule: minWords/maxWords 作为标签数生效，customInstruction 追加', () => {
  const rule = normalizeImageRule({ minWords: 12, maxWords: 34, customInstruction: '  光线柔和，不要文字  ' });
  const text = buildImageInstruction('story', { rule });
  assert.equal(text.includes('约 12~34 个英文标签'), true);
  assert.equal(text.includes('约 25~60 个英文标签'), false);
  assert.equal(text.includes('英文词'), false);
  assert.equal(text.endsWith('\n- 全局补充规则（不得违反上面的格式、数量和角色规则）：光线柔和，不要文字'), true);
  const fill = buildImageFillInstruction({ missing: 1, expected: 0, actual: 0, rule });
  assert.equal(fill.includes('约 12~34 个英文标签'), true);
  assert.equal(fill.includes('英文词'), false);
  assert.equal(fill.endsWith('\n- 全局补充规则（不得违反上面的格式、数量和角色规则）：光线柔和，不要文字'), true);
});

test('imageRule: 补图保留 styleExamples 并支持 rule；不传 rule 仍按默认', () => {
  const base = buildImageFillInstruction({ missing: 1, expected: 2, actual: 1, styleExamples: ['EXAMPLE_STYLE_1'] });
  assert.equal(base.includes('EXAMPLE_STYLE_1'), true);
  const off = buildImageFillInstruction({ missing: 1, expected: 2, actual: 1, styleExamples: ['EXAMPLE_STYLE_1'], rule: { ...DEFAULT_IMAGE_RULE, styleConsistency: false } });
  assert.equal(off.includes('EXAMPLE_STYLE_1'), true);
  const noRuleDefault = buildImageInstruction('auto', { promptMode: 'moss', realism: false, appearances: [] });
  assert.equal(hashOf(noRuleDefault), BASELINE_INSTRUCTION_HASHES['auto|tags|non|nochars']);
});

test('imageRule: 旧设置无 imageRule 时 normalize/defaults 回退默认', () => {
  assert.deepEqual(normalizeImageRule(undefined), { ...DEFAULT_IMAGE_RULE });
  assert.deepEqual(defaults.settings.imageRule, { ...DEFAULT_IMAGE_RULE });
  assert.notEqual(defaults.settings.imageRule, DEFAULT_IMAGE_RULE);
});

console.log('\n' + passed + ' image rule tests passed.');
