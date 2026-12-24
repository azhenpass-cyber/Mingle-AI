import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  DEFAULT_IMAGE_RULE,
  IMAGE_RULE_SOURCES,
  detectWorldbookImageRuleConflicts,
  imageRuleSourceLabel,
  normalizeImageRule,
  normalizeImageRuleSource,
} from '../src/imageRule.js';
import { buildImageFillInstruction, buildImageInstruction } from '../src/chatImages.js';
import { defaults } from '../src/appCore.js';

// T33：默认开启剧情阶段规则（buildStoryStageRulebook + stage 字段说明），instruction/fill 输出因此变化，重新生成 16 组基线。
const BASELINE_INSTRUCTION_HASHES = {
  "auto|tags|non|nochars": "d7800c021bb85eadd60bcb3b910daa7bbcb74b53fdfbdc77c2f25e7187095b2d",
  "auto|tags|non|twochars": "d87a9d4c3773323f7ec8be213adc02dd49e3dbd3e02ed21ddcb9d14ac259bf90",
  "auto|tags|real|nochars": "b3a3e07d4a454094fcf6b6e8fd95a390df5dd652ffc7c6102c3bcd6b322397a5",
  "auto|tags|real|twochars": "05072e1f9ac3f9cf778b1897446e87fb151102801b28406127bce355209b7400",
  "story|tags|non|nochars": "327c2b5075d70768bd885207263f571b5785c2caeb4f0843d5437fa2469f3119",
  "story|tags|non|twochars": "03d4886b3cec3f0be5f6a536817c22700710c528dc26c85123e15e370fa1ec45",
  "story|tags|real|nochars": "524ba093e78cab6d8401346d20a3ed53a9cceb4d56d3bbef2a7ca811da9dd87b",
  "story|tags|real|twochars": "a9f8f0ba879be89db1e34872c772a49736da0009deed83f195b5744dec4ff260",
  "soft:4|tags|non|nochars": "b8c506b42a194b6f959848a0c9c8d07c94ac6dbf9e9030696f84775d413c067d",
  "soft:4|tags|non|twochars": "3fb334ef616c358c512bd307853980904d41c1c3f2bafd44ffb2533d8b756a69",
  "soft:4|tags|real|nochars": "811faf3d8fc6e85aee4e02489be283bea46a9f4e9b6d3f84d8ee635c9e2d440c",
  "soft:4|tags|real|twochars": "fd847d1d15c93349ec33754a9c7d44e438347d532478a3fa8049572334d69a8a",
  "3|tags|non|nochars": "1014d96a764febf06a6b6461d0e07362ee085250d656a71fd801fda70e665690",
  "3|tags|non|twochars": "d6bd861a5474b016cd962f092181ef0b1af0343d85cbd62560e84e3eaae71c5e",
  "3|tags|real|nochars": "909a4dcaa4ee403280e90577882abf22af047b5796a4476dc2fcac4f58332315",
  "3|tags|real|twochars": "eb636cf22674291297cd80366e57226e0506cc249bd3c235784ce336c8f4e19c"
};
const BASELINE_FILL_HASHES = {
  "auto|tags|non|nochars": "a4e90d6fe4733bcd1ef1bb996035fd356ef7d52de34e8c96fdc6fba66531c42e",
  "auto|tags|non|twochars": "06febcdcfae3300a3933ab88d14fa518dc41da1083d9b6f44d2e3f86f1a2f2f0",
  "auto|tags|real|nochars": "d49f4777b696d96af02862315966d71a2d5dd39d1f9b7cade377ad795383f5c2",
  "auto|tags|real|twochars": "055bec39dd7a20686f7756f8bf0ac82bb4caadc3b8a5a37d3d4876fc40d5ba27",
  "story|tags|non|nochars": "a4e90d6fe4733bcd1ef1bb996035fd356ef7d52de34e8c96fdc6fba66531c42e",
  "story|tags|non|twochars": "06febcdcfae3300a3933ab88d14fa518dc41da1083d9b6f44d2e3f86f1a2f2f0",
  "story|tags|real|nochars": "d49f4777b696d96af02862315966d71a2d5dd39d1f9b7cade377ad795383f5c2",
  "story|tags|real|twochars": "055bec39dd7a20686f7756f8bf0ac82bb4caadc3b8a5a37d3d4876fc40d5ba27",
  "soft:4|tags|non|nochars": "a4e90d6fe4733bcd1ef1bb996035fd356ef7d52de34e8c96fdc6fba66531c42e",
  "soft:4|tags|non|twochars": "06febcdcfae3300a3933ab88d14fa518dc41da1083d9b6f44d2e3f86f1a2f2f0",
  "soft:4|tags|real|nochars": "d49f4777b696d96af02862315966d71a2d5dd39d1f9b7cade377ad795383f5c2",
  "soft:4|tags|real|twochars": "055bec39dd7a20686f7756f8bf0ac82bb4caadc3b8a5a37d3d4876fc40d5ba27",
  "3|tags|non|nochars": "a4e90d6fe4733bcd1ef1bb996035fd356ef7d52de34e8c96fdc6fba66531c42e",
  "3|tags|non|twochars": "06febcdcfae3300a3933ab88d14fa518dc41da1083d9b6f44d2e3f86f1a2f2f0",
  "3|tags|real|nochars": "d49f4777b696d96af02862315966d71a2d5dd39d1f9b7cade377ad795383f5c2",
  "3|tags|real|twochars": "055bec39dd7a20686f7756f8bf0ac82bb4caadc3b8a5a37d3d4876fc40d5ba27"
};
// T32 历史基线（storyStagesEnabled:false 时输出必须与 T32 完全一致，证明关闭剧情阶段规则后向后兼容）。
const LEGACY_INSTRUCTION_HASHES = {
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
const LEGACY_FILL_HASHES = {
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

test('imageRule: storyStagesEnabled:false 时 16 组输出与 T32 旧哈希完全一致（关闭阶段规则向后兼容）', () => {
  for (const item of baselineCases) {
    const instruction = buildImageInstruction(item.count, { promptMode: item.promptMode, realism: item.realism, appearances: item.appearances, storyStagesEnabled: false });
    const fill = buildImageFillInstruction({ missing: 1, expected: 0, actual: 0, promptMode: item.promptMode, realism: item.realism, appearances: item.appearances, styleExamples: [], storyStagesEnabled: false });
    assert.equal(hashOf(instruction), LEGACY_INSTRUCTION_HASHES[item.key], 'legacy instruction ' + item.key);
    assert.equal(hashOf(fill), LEGACY_FILL_HASHES[item.key], 'legacy fill ' + item.key);
    assert.equal(instruction.includes('剧情阶段'), false, 'legacy instruction no stage ' + item.key);
    assert.equal(fill.includes('剧情阶段'), false, 'legacy fill no stage ' + item.key);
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

test('T40 imageRule: 来源归一化/标签与默认世界书优先兼容', () => {
  assert.deepEqual([...IMAGE_RULE_SOURCES], ['worldbook', 'software']);
  assert.equal(normalizeImageRuleSource('worldbook'), 'worldbook');
  assert.equal(normalizeImageRuleSource('software'), 'software');
  for (const invalid of [undefined, null, '', 'WORLDBOOK', 'SOFTWARE', 'legacy', 'soft', 0, 1, false, true, {}, []]) {
    assert.equal(normalizeImageRuleSource(invalid), 'worldbook', `非法来源 ${String(invalid)} 应回退 worldbook`);
  }
  assert.equal(imageRuleSourceLabel('worldbook'), '世界书优先');
  assert.equal(imageRuleSourceLabel('software'), '软件规则');
  assert.equal(imageRuleSourceLabel('bogus'), '世界书优先');
  assert.equal(defaults.settings.imageRuleSource, 'worldbook');
});

test('T40 冲突检测：旧 <image> 格式/旧张数/旧提示词规则在 worldbook 模式报告并给出建议', () => {
  const books = [
    {
      id: 'b1', name: '旧世界书', enabled: true,
      entries: [
        { id: 'e1', name: '旧格式', enabled: true, content: '每轮必须生成 3 张图，配图格式：<image>【标题】\nimage###prompt###</image>' },
        { id: 'e2', name: '旧词规则', enabled: true, content: '提示词规则：至少 10 个英文标签，必须填 stage 字段' },
      ],
    },
  ];
  const report = detectWorldbookImageRuleConflicts(books, { imageRuleSource: 'worldbook' });
  assert.equal(report.hasConflict, true);
  assert.equal(report.source, 'worldbook');
  assert.deepEqual(report.kinds, ['format', 'count', 'prompt']);
  assert.deepEqual(report.labels, ['旧 <image> 格式', '旧张数规则', '旧提示词规则']);
  assert.equal(report.issues.length, 3);
  assert.equal(report.issues.every((issue) => issue.bookName === '旧世界书'), true);
  const formatIssue = report.issues.find((issue) => issue.entryName === '旧格式' && issue.kind === 'format');
  assert.match(formatIssue.excerpt, /<image>/);
  const countIssue = report.issues.find((issue) => issue.entryName === '旧格式' && issue.kind === 'count');
  assert.match(countIssue.excerpt, /3 张图/);
  const promptIssue = report.issues.find((issue) => issue.entryName === '旧词规则' && issue.kind === 'prompt');
  assert.match(promptIssue.excerpt, /至少 10 个英文标签/);
  assert.equal(report.suggestion, '当前世界书可能使用旧格式，建议切换到软件规则或适配世界书');
  assert.match(report.message, /^当前世界书可能使用旧格式，建议切换到软件规则或适配世界书/);
  assert.match(report.message, /检测到 3 处疑似旧规则/);
});

test('T40 冲突检测：新格式世界书不误报；停用项/software 模式/异常输入安全', () => {
  const v2Book = [{
    name: '适配 v2', enabled: true,
    entries: [{
      name: '生图规则', enabled: true,
      content: '在剧情段落之间输出 ```img JSON：{"title":"5-12字中文画面标题","characters":["角色名"],"prompt":"英文逗号标签"}；每个 img 块紧跟对应剧情段落，禁止堆叠；无脸图一轮最多 1 张。',
    }],
  }];
  const clean = detectWorldbookImageRuleConflicts(v2Book, { imageRuleSource: 'worldbook' });
  assert.equal(clean.hasConflict, false);
  assert.deepEqual(clean.issues, []);
  assert.deepEqual(clean.kinds, []);
  assert.equal(clean.message, '');
  assert.equal(clean.suggestion, '');

  const disabled = detectWorldbookImageRuleConflicts([
    { name: '停用书', enabled: false, entries: [{ enabled: true, content: '<image>旧</image>' }] },
    {
      name: '启用书', enabled: true,
      entries: [
        { name: '停用条目', enabled: false, content: '每轮必须生成 3 张图 <image>' },
        { name: '禁用条目', disable: true, content: '至少 10 个英文标签' },
        { name: '空条目', enabled: true, content: '   ' },
      ],
    },
    { name: '对象映射条目', enabled: true, entries: { 0: { name: '映射旧规则', content: '每轮固定 6 张图' } } },
  ], { imageRuleSource: 'worldbook' });
  assert.equal(disabled.hasConflict, true, '对象形式的条目映射也应被扫描');
  assert.equal(disabled.issues.length, 1);
  assert.equal(disabled.issues[0].entryName, '映射旧规则');
  assert.equal(disabled.issues[0].kind, 'count');

  const software = detectWorldbookImageRuleConflicts([
    { name: '旧世界书', enabled: true, entries: [{ name: '旧', enabled: true, content: '<image>image###每轮 3 张图###</image>' }] },
  ], { imageRuleSource: 'software' });
  assert.equal(software.source, 'software');
  assert.equal(software.hasConflict, false);
  assert.deepEqual(software.issues, []);

  assert.equal(detectWorldbookImageRuleConflicts(null).hasConflict, false);
  assert.equal(detectWorldbookImageRuleConflicts({}).hasConflict, false);
  assert.equal(detectWorldbookImageRuleConflicts([null, 1, 'x', { name: '坏书', entries: null }]).hasConflict, false);
});

console.log('\n' + passed + ' image rule tests passed.');
