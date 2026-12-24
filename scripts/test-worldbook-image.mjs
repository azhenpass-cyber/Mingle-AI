import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildImageFillInstruction,
  buildImageInstruction,
  buildImageRulePreview,
  buildWorldbookImageFillInstruction,
  buildWorldbookImageInstruction,
  parseImageBlocks,
  parseImageCountPolicy,
} from '../src/chatImages.js';
import { buildChatMessagesWithMeta, normalizePersona } from '../src/characters.js';
import { DEFAULT_IMAGE_RULE } from '../src/imageRule.js';
import { IMAGE_RULE_SOURCES, defaults, normalizeImageRuleSource } from '../src/appCore.js';
import { enforceNudityInPrompt } from '../src/appearanceArchive.js';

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

const userArchive = {
  characters: {
    '秦书瑶': {
      name: '秦书瑶', isUser: false, eyes: 'brown eyes', face: 'oval face', hair: 'long dark hair',
      body: 'slender', clothing: 'nude', accessories: '', marks: '', gender: 'female', aliases: [],
    },
    '阿振': {
      name: '阿振', isUser: true, eyes: 'dark eyes', face: 'sharp face', hair: 'short black hair',
      body: 'tall', clothing: 'school uniform', accessories: '', marks: '', gender: 'male', aliases: ['你'],
    },
  },
  present: ['秦书瑶'],
};
const clothedArchive = {
  characters: {
    '秦书瑶': {
      name: '秦书瑶', isUser: false, eyes: 'brown eyes', face: 'oval face', hair: 'long dark hair',
      body: 'slender', clothing: 'white shirt', accessories: 'glasses', marks: '', gender: 'female', aliases: [],
    },
  },
  present: ['秦书瑶'],
};
const appearances = [{ name: '秦书瑶' }, { name: '林兰馨' }];
const userAppearances = [{ name: '阿振', isUser: true }, { name: '秦书瑶' }, { name: '林兰馨' }];
const customRule = {
  ...DEFAULT_IMAGE_RULE,
  minWords: 12,
  maxWords: 34,
  customInstruction: 'CUSTOM_RULE_MARKER_不能出现',
  forbidFixedAppearance: false,
  styleConsistency: true,
  allowOptionalFields: true,
  forbidStacking: true,
};
const WB = { imageRuleSource: 'worldbook' };
const mustNotContain = (text, tokens, label) => {
  for (const token of tokens) assert.equal(text.includes(token), false, `${label} 不应包含 ${token}`);
};

test('T35 appCore：默认 imageRuleSource=worldbook，normalize 保留 software/worldbook、非法回退 worldbook', () => {
  assert.equal(defaults.settings.imageRuleSource, 'worldbook');
  assert.deepEqual([...IMAGE_RULE_SOURCES], ['worldbook', 'software']);
  assert.equal(normalizeImageRuleSource('worldbook'), 'worldbook');
  assert.equal(normalizeImageRuleSource('software'), 'software');
  for (const invalid of [undefined, null, '', 'WORLDBOOK', 'legacy', 'soft', 0, 1, false, true, {}, []]) {
    assert.equal(normalizeImageRuleSource(invalid), 'worldbook', `非法值 ${String(invalid)} 应回退 worldbook`);
  }
  // 旧 state 没有该字段：与 defaults 合并后默认 worldbook；非法旧值回退；显式 software 保留。
  const oldMerged = { ...defaults.settings, ...{ chatImageCount: '6' } };
  assert.equal(oldMerged.imageRuleSource, 'worldbook');
  assert.equal(normalizeImageRuleSource(oldMerged.imageRuleSource), 'worldbook');
  const invalidSaved = { ...defaults.settings, imageRuleSource: 'legacy' };
  assert.equal(normalizeImageRuleSource(invalidSaved.imageRuleSource), 'worldbook');
  const softwareSaved = { ...defaults.settings, imageRuleSource: 'software' };
  assert.equal(normalizeImageRuleSource(softwareSaved.imageRuleSource), 'software');
});

test('T35 worldbook 主指令：新 img JSON 格式、fixed 6 硬性数量与用户优先', () => {
  const text = buildWorldbookImageInstruction('6', { ...WB, appearances, appearanceArchive: userArchive });
  assert.equal(text.includes('```img'), true, '应包含 ```img 围栏');
  assert.equal(text.includes('"title":"5-12字中文画面标题"'), true);
  assert.equal(text.includes('"characters":["角色名A","角色名B"]'), true);
  assert.equal(text.includes('"prompt":"英文逗号标签"'), true);
  assert.equal(text.includes('块内是一行 JSON'), true);
  assert.match(text, /硬性要求：本轮回复正文中必须插入 6 个 ```img 代码块，一个都不能少/);
  assert.match(text, /如果用户在本轮消息里明确说了要几张图或说了不要配图，以用户说的为准/);
  assert.equal(text.includes('"stage"'), false, '不要求 stage');
  assert.equal(parseImageCountPolicy('6').mode, 'fixed');
  assert.equal(parseImageCountPolicy('6').count, 6);
});

test('T35 worldbook 主指令：不含 T29 标签数/风格/可选字段/customInstruction/forbidFixedAppearance', () => {
  const text = buildWorldbookImageInstruction('6', {
    ...WB, appearances, appearanceArchive: userArchive, rule: customRule, storyState: '进行中', realism: true,
  });
  mustNotContain(text, [
    'CUSTOM_RULE_MARKER_不能出现',
    '约 12~34 个英文标签', '个英文标签', '约 25~60', '25~60', '30~50',
    '风格一致', '风格/风格', 'negativePrompt', '可选字段', '"width"', '"height"', '"seed"',
    'providerId', 'workflowId', '全局补充规则',
    '旧固定外观前缀', '固定外貌由后台自动放在 prompt 最前面', '后台不再拼接旧固定外观前缀',
  ], 'worldbook 主指令');
  assert.equal(text.includes('英文逗号'), true, '只保留英文逗号标签格式');
});

test('T35 worldbook 主指令：不含 T33 阶段规则/stage、旧 <image>/image###、旧外观前缀与用户强制', () => {
  const text = buildWorldbookImageInstruction('6', {
    ...WB, appearances: userAppearances, appearanceArchive: userArchive, rule: customRule, storyState: '进行中', storyStagesEnabled: true,
  });
  mustNotContain(text, [
    '剧情阶段', '【剧情阶段与用词约束】', '阶段规则', 'stage', 'stage 必填',
    '<image>', 'image###', '旧版', '旧格式',
    '固定外貌由系统前缀提供', '固定外貌由后台', '后台自动拼接', '后台会按这个顺序', '后台按此顺序',
    '用户/主角', '如入画', 'characters 必须包含', '必须包含「',
    '当前世界书没有配置固定角色外观', '世界书没有',
  ], 'worldbook 主指令');
  assert.equal(text.includes('characters：按本图人物从左到右列出实际出场的角色名'), true);
});

test('T35 worldbook 主指令：忽略 rule/customInstruction/forbidFixedAppearance/realism/userName/storyState 等旧入参', () => {
  const base = buildWorldbookImageInstruction('6', { ...WB, appearances });
  const withAll = buildWorldbookImageInstruction('6', {
    ...WB,
    appearances,
    rule: customRule,
    forbidFixedAppearance: false,
    styleExamples: ['STYLE_MARKER'],
    userName: '阿振',
    storyState: '进行中',
    storyStagesEnabled: true,
    realism: true,
  });
  assert.equal(withAll, base, 'worldbook 模式输出不应受 T29/T33/realism/userName 入参影响');
  assert.equal(base.includes('阿振'), false, '未提供用户外观时不应强制或提及用户');
  assert.equal(base.includes('STYLE_MARKER'), false);
});

test('T35 worldbook 主指令：auto/story/soft 数量文案自然，fixed 才有硬性要求', () => {
  const fixed = buildWorldbookImageInstruction('6', { ...WB, appearances });
  const auto = buildWorldbookImageInstruction('auto', { ...WB, appearances });
  const story = buildWorldbookImageInstruction('story', { ...WB, appearances });
  const soft = buildWorldbookImageInstruction('soft:4', { ...WB, appearances });
  assert.equal(fixed.includes('硬性要求'), true);
  assert.equal(fixed.includes('必须插入 6 个'), true);
  assert.equal(auto.includes('根据篇幅和剧情自行决定'), true);
  assert.equal(auto.includes('最多 6 张'), true);
  assert.equal(auto.includes('硬性要求'), false);
  assert.equal(story.includes('仅剧情画面配图'), true);
  assert.equal(story.includes('0 个 img 块'), true);
  assert.equal(story.includes('硬性要求'), false);
  assert.equal(soft.includes('本轮最多配 4 张图'), true);
  assert.equal(soft.includes('可以少配甚至 0 张'), true);
  assert.equal(soft.includes('硬性要求'), false);
  for (const text of [fixed, auto, story, soft]) {
    assert.match(text, /以用户说的为准/);
    assert.equal(text.includes('```img'), true);
  }
});

test('T35 worldbook 主指令：位置、characters、可用角色（来自档案/世界书），无强制用户', () => {
  const withArchive = buildWorldbookImageInstruction('6', { ...WB, appearances: userAppearances, appearanceArchive: userArchive });
  assert.equal(withArchive.includes('位置：每个 img 块必须紧跟'), true);
  assert.equal(withArchive.includes('剧情段落 → img 块 → 下一段剧情'), true);
  assert.equal(withArchive.includes('禁止把两个以上 img 块连续堆在一起'), true);
  assert.equal(withArchive.includes('选项列表之后'), true);
  assert.equal(withArchive.includes('没有人物写 []'), true);
  assert.equal(withArchive.includes('可用角色（按角色外观档案）'), true);
  assert.equal(withArchive.includes('秦书瑶'), true);
  assert.equal(withArchive.includes('阿振'), true, '用户作为档案角色可出现在可用名单，但不强制入画');
  mustNotContain(withArchive, ['用户/主角', '如入画', 'characters 必须包含', '必须包含「'], '含用户档案的 worldbook 主指令');

  const worldbookOnly = buildWorldbookImageInstruction('6', { ...WB, appearances });
  assert.equal(worldbookOnly.includes('可用角色（按世界书/角色卡/用户外观）'), true);
  assert.equal(worldbookOnly.includes('秦书瑶'), true);
  assert.equal(worldbookOnly.includes('林兰馨'), true);
  assert.equal(worldbookOnly.includes('【角色外观档案约束'), false, '没有档案时不应出现档案约束');
  assert.equal(worldbookOnly.includes('用户/主角'), false);
  assert.equal(worldbookOnly.includes('如入画'), false);
});

test('T35 worldbook 主指令：T34 外观档案约束（无衣物硬规则/稳定特征/当前衣服），不影响数量与格式', () => {
  const nudeText = buildWorldbookImageInstruction('6', { ...WB, appearances, appearanceArchive: userArchive });
  assert.equal(nudeText.includes('【角色外观档案约束（生图必须遵守）】'), true);
  assert.equal(nudeText.includes('眼睛 brown eyes'), true);
  assert.equal(nudeText.includes('脸型 oval face'), true);
  assert.equal(nudeText.includes('头发 long dark hair'), true);
  assert.equal(nudeText.includes('体型 slender'), true);
  assert.equal(nudeText.includes('无衣物（禁止任何衣物/鞋袜/内衣标签）'), true);
  assert.equal(nudeText.includes('当前无衣物角色：秦书瑶'), true);
  assert.equal(nudeText.includes('禁止给这些角色添加任何衣物、鞋袜、内衣标签'), true);
  assert.equal(nudeText.includes('硬性要求：本轮回复正文中必须插入 6 个'), true, '档案不改变张数要求');
  assert.equal(nudeText.includes('5-12字中文画面标题'), true, '档案不改变输出格式');

  const clothedText = buildWorldbookImageInstruction('auto', { ...WB, appearances, appearanceArchive: clothedArchive });
  assert.equal(clothedText.includes('衣服 white shirt'), true);
  assert.equal(clothedText.includes('配饰 glasses'), true);
  assert.equal(clothedText.includes('当前无衣物角色'), false);
  assert.equal(clothedText.includes('衣服按剧情更新，不强制与档案一致'), true);
  assert.equal(clothedText.includes('根据篇幅和剧情自行决定'), true, '档案不改变 auto 数量语义');
});

test('T35 worldbook 补图指令：只补 missing 个、新格式、数量、位置、characters、档案约束', () => {
  const fill = buildWorldbookImageFillInstruction({
    ...WB,
    missing: 2, expected: 6, actual: 4,
    appearances, appearanceArchive: userArchive,
  });
  assert.equal(fill.includes('上一轮要求配 6 张图，目前只有 4 张'), true);
  assert.equal(fill.includes('只补输出 2 个独立的 ```img 代码块'), true);
  assert.equal(fill.includes('只补 2 个 img 块，不要多补或少补'), true);
  assert.equal(fill.includes('"title":"5-12字中文画面标题"'), true);
  assert.equal(fill.includes('"characters":["角色名A","角色名B"]'), true);
  assert.equal(fill.includes('"prompt":"英文逗号标签"'), true);
  assert.equal(fill.includes('位置：按剧情先后顺序输出'), true);
  assert.equal(fill.includes('每个 img 块对应一个剧情段落'), true);
  assert.equal(fill.includes('后台会把块紧跟对应剧情段落插入'), true);
  assert.equal(fill.includes('不要堆叠、不要堆在末尾或选项之后'), true);
  assert.equal(fill.includes('characters：按本图人物从左到右列出实际出场的角色名'), true);
  assert.equal(fill.includes('没有人物写 []'), true);
  assert.equal(fill.includes('可用角色（按角色外观档案）'), true);
  assert.equal(fill.includes('【角色外观档案约束（生图必须遵守）】'), true);
  assert.equal(fill.includes('当前无衣物角色：秦书瑶'), true);
  assert.equal(fill.includes('如果用户在本轮消息里明确说了要几张图或说了不要配图，以用户说的为准'), true);
  assert.equal(fill.includes('只输出代码块，不要解释'), true);
});

test('T35 worldbook 补图指令：不含 T29/T33/custom/styleExamples/旧格式/用户强制', () => {
  const fill = buildWorldbookImageFillInstruction({
    ...WB,
    missing: 2, expected: 6, actual: 4,
    appearances: userAppearances, appearanceArchive: userArchive,
    rule: customRule, storyState: '进行中', storyStagesEnabled: true, styleExamples: ['STYLE_MARKER'], realism: true,
  });
  mustNotContain(fill, [
    'CUSTOM_RULE_MARKER_不能出现', 'STYLE_MARKER',
    '约 12~34 个英文标签', '个英文标签', '约 25~60', '25~60', '30~50',
    '风格一致', '风格/风格', 'negativePrompt', '可选字段', 'providerId', 'workflowId', '全局补充规则',
    '剧情阶段', '【剧情阶段与用词约束】', 'stage', 'stage 必填',
    '<image>', 'image###', '旧版', '旧格式',
    '固定外貌由系统前缀提供', '固定外貌由后台', '后台自动拼接', '后台会按这个顺序', '后台按此顺序',
    '用户/主角', '如入画', 'characters 必须包含', '必须包含「',
    '当前世界书没有配置固定角色外观', '世界书没有',
  ], 'worldbook 补图指令');
});

test('T35 worldbook 补图指令：缺图数量文案与无档案兼容', () => {
  const one = buildWorldbookImageFillInstruction({ ...WB, missing: 1, expected: 0, actual: 0, appearances });
  assert.equal(one.includes('目前还缺 1 张图'), true);
  assert.equal(one.includes('只补输出 1 个独立的 ```img 代码块'), true);
  assert.equal(one.includes('【角色外观档案约束'), false);
  assert.equal(one.includes('可用角色（按世界书/角色卡/用户外观）'), true);
  assert.equal(one.includes('世界书没有'), false);
  assert.equal(one.includes('用户/主角'), false);

  const three = buildWorldbookImageFillInstruction({ ...WB, missing: 3, expected: 0, actual: 0 });
  assert.equal(three.includes('目前还缺 3 张图'), true);
  assert.equal(three.includes('只补输出 3 个独立的 ```img 代码块'), true);
  assert.equal(three.includes('按世界书/角色卡中实际出场的角色名填写'), true);
  assert.equal(three.includes('世界书没有'), false);

  const noExpected = buildWorldbookImageFillInstruction({ ...WB, missing: 2, expected: 6, actual: 4, appearances });
  assert.equal(noExpected.includes('上一轮要求配 6 张图，目前只有 4 张'), true);
});

test('T35 分发：imageRuleSource=worldbook 进入世界书分支；software 与默认保持旧 T29/T33 行为', () => {
  const wbOptions = { ...WB, appearances: userAppearances, appearanceArchive: userArchive, rule: customRule, storyState: '进行中' };
  assert.equal(
    buildImageInstruction('6', wbOptions),
    buildWorldbookImageInstruction('6', wbOptions),
    'instruction worldbook 分支应与专用函数一致',
  );
  assert.equal(
    buildImageFillInstruction({ ...wbOptions, missing: 2, expected: 6, actual: 4 }),
    buildWorldbookImageFillInstruction({ ...wbOptions, missing: 2, expected: 6, actual: 4 }),
    'fill worldbook 分支应与专用函数一致',
  );

  const softwareOptions = { imageRuleSource: 'software', appearances: userAppearances, appearanceArchive: userArchive, rule: customRule, storyState: '进行中' };
  const softwareInstruction = buildImageInstruction('6', softwareOptions);
  const defaultInstruction = buildImageInstruction('6', { appearances: userAppearances, appearanceArchive: userArchive, rule: customRule, storyState: '进行中' });
  assert.equal(defaultInstruction, softwareInstruction, '默认（不传 imageRuleSource）仍为 software 旧行为');
  for (const token of ['约 12~34 个英文标签', '风格一致', '剧情阶段', '【剧情阶段与用词约束】', 'CUSTOM_RULE_MARKER_不能出现', '用户/主角', '如入画', '"stage"']) {
    assert.equal(softwareInstruction.includes(token), true, `software instruction 应保留 ${token}`);
  }
  assert.equal(softwareInstruction.includes('5-12字中文画面标题'), false);

  const softwareFill = buildImageFillInstruction({ ...softwareOptions, missing: 2, expected: 6, actual: 4, styleExamples: ['STYLE_MARKER'] });
  const defaultFill = buildImageFillInstruction({ missing: 2, expected: 6, actual: 4, appearances: userAppearances, appearanceArchive: userArchive, rule: customRule, storyState: '进行中', styleExamples: ['STYLE_MARKER'] });
  assert.equal(defaultFill, softwareFill, '默认 fill 仍为 software 旧行为');
  for (const token of ['约 12~34 个英文标签', '剧情阶段', 'CUSTOM_RULE_MARKER_不能出现', 'STYLE_MARKER', '用户/主角', '如入画', '"stage"']) {
    assert.equal(softwareFill.includes(token), true, `software fill 应保留 ${token}`);
  }
});

test('T35 software 回退：显式 software 时 T29 customInstruction、T33 阶段规则、用户入画强制与档案约束都保留', () => {
  const text = buildImageInstruction('6', {
    imageRuleSource: 'software', appearances: userAppearances, appearanceArchive: userArchive, rule: customRule, storyState: '进行中',
  });
  for (const token of [
    'CUSTOM_RULE_MARKER_不能出现', '约 12~34 个英文标签', '风格一致', '剧情阶段',
    '用户/主角「阿振」如入画，characters 必须包含「阿振」', '【角色外观档案约束（生图必须遵守）】',
  ]) assert.equal(text.includes(token), true, `software 应保留 ${token}`);
  assert.equal(text.endsWith('\n- 全局补充规则（不得违反上面的格式、数量和角色规则）：CUSTOM_RULE_MARKER_不能出现'), true);

  const fill = buildImageFillInstruction({
    imageRuleSource: 'software', missing: 2, expected: 6, actual: 4,
    appearances: userAppearances, appearanceArchive: userArchive, rule: customRule, storyState: '进行中', styleExamples: ['STYLE_MARKER'],
  });
  for (const token of [
    'CUSTOM_RULE_MARKER_不能出现', 'STYLE_MARKER', '约 12~34 个英文标签', '剧情阶段',
    '用户/主角「阿振」如入画，characters 必须包含「阿振」', '【角色外观档案约束（生图必须遵守）】',
  ]) assert.equal(fill.includes(token), true, `software fill 应保留 ${token}`);
});

test('T35 旧格式兼容：<image> 仍可解析；新 img JSON 与可选 stage 可解析；新指令不写旧格式', () => {
  const legacy = parseImageBlocks('旧格式：\n<image>【标题：旧画面】\nimage###photorealistic legacy scene###\n</image>');
  assert.equal(legacy.length, 1);
  assert.equal(legacy[0].title, '旧画面');
  assert.equal(legacy[0].prompt, 'photorealistic legacy scene');

  const instruction = buildWorldbookImageInstruction('6', { ...WB, appearances, appearanceArchive: userArchive });
  const parsedFromInstruction = parseImageBlocks(instruction);
  assert.equal(parsedFromInstruction.length, 1, '指令中的新 img JSON 示例应能被解析');
  assert.equal(parsedFromInstruction[0].title, '5-12字中文画面标题');
  assert.deepEqual(parsedFromInstruction[0].characters, ['角色名A', '角色名B']);
  assert.equal(parsedFromInstruction[0].prompt, '英文逗号标签');
  assert.equal(instruction.includes('<image>'), false);
  assert.equal(instruction.includes('image###'), false);

  const withStage = parseImageBlocks('```img\n{"title":"阶段画面","stage":"进行中","characters":["秦书瑶"],"prompt":"photorealistic scene"}\n```');
  assert.equal(withStage.length, 1);
  assert.equal(withStage[0].stage, '进行中', 'T33 可选 stage 仍被解析');
  assert.equal(withStage[0].characters[0], '秦书瑶');
});

test('T35 characters.js 转发：imageGen.imageRuleSource 生效；T32 用户身份与 T34 外观块保留', () => {
  const persona = normalizePersona({ name: '星澄学园' });
  const worldbookMessages = buildChatMessagesWithMeta(persona, [], {
    userName: '阿振',
    userDescription: '阿振，男，20 岁，大学生。',
    appearanceArchive: userArchive,
    imageGen: { count: '6', imageRuleSource: 'worldbook', appearances: userAppearances, appearanceArchive: userArchive, rule: customRule, storyState: '进行中' },
  }).messages[0].content;
  for (const token of [
    '【用户身份（最高优先级）】', '【角色外观档案（每轮回复必须更新）】',
    '【本轮配图要求（必须遵守）】', '5-12字中文画面标题',
    '硬性要求：本轮回复正文中必须插入 6 个', '【角色外观档案约束（生图必须遵守）】',
  ]) assert.equal(worldbookMessages.includes(token), true, `worldbook 聊天系统块应包含 ${token}`);
  mustNotContain(worldbookMessages, [
    'CUSTOM_RULE_MARKER_不能出现', '剧情阶段', '【剧情阶段与用词约束】', '约 12~34 个英文标签',
    '约 25~60 个英文标签', '如入画', 'characters 必须包含', '<image>', 'image###',
  ], 'worldbook 聊天系统块');

  const softwareMessages = buildChatMessagesWithMeta(persona, [], {
    userName: '阿振',
    userDescription: '阿振，男，20 岁，大学生。',
    appearanceArchive: userArchive,
    imageGen: { count: '6', imageRuleSource: 'software', appearances: userAppearances, appearanceArchive: userArchive, rule: customRule, storyState: '进行中' },
  }).messages[0].content;
  for (const token of ['【剧情阶段与用词约束】', '约 12~34 个英文标签', 'CUSTOM_RULE_MARKER_不能出现', '如入画']) {
    assert.equal(softwareMessages.includes(token), true, `software 聊天系统块应保留 ${token}`);
  }

  const defaultMessages = buildChatMessagesWithMeta(persona, [], {
    userName: '阿振',
    imageGen: { count: '6', appearances: userAppearances, appearanceArchive: userArchive },
  }).messages[0].content;
  assert.equal(defaultMessages.includes('【剧情阶段与用词约束】'), true, '未传 imageRuleSource 时仍按旧 software 行为');
});

test('T35 App 源码接线：默认/归一、imageGen/fill 传 imageRuleSource、旧前缀停用、archive/nude/写实锁定仍调用', () => {
  const appSource = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.match(appSource, /normalizeImageRuleSource/);
  assert.match(appSource, /next\.settings\.imageRuleSource = normalizeImageRuleSource\(next\.settings\.imageRuleSource\)/);
  assert.match(appSource, /imageRuleSource: normalizeImageRuleSource\(stNow\.settings\.imageRuleSource\)/);
  assert.match(appSource, /buildImageFillInstruction\(\{[\s\S]*?imageRuleSource,[\s\S]*?appearanceArchive/);
  assert.match(appSource, /imageRuleSource === 'software'/, 'worldbook 模式不追加旧 T29/T33 补图文案');
  assert.match(appSource, /imageRuleSource: imageGen\.imageRuleSource/);
  assert.match(appSource, /buildChatMessagesWithMeta\([\s\S]*?appearanceArchive/);
  for (const token of [
    'applyRealismLock(', 'enforceNudityInPrompt(', 'buildAppearanceImageConstraint(',
    'seedAppearanceArchive(', 'mergeAppearanceUpdate(', 'parseAppearanceBlock(', 'stripAppearanceBlock(',
    'appearance-bar', 'setAppearanceBarOpen(false)',
  ]) assert.equal(appSource.includes(token), true, `App 应保留 ${token}`);
  assert.equal(appSource.includes('enrichImageBlocksWithAppearances'), false, '旧外观前缀仍停用');
  assert.equal(appSource.includes('applyCharacterAppearanceToPrompt'), false, '旧外观前缀仍停用');
  assert.equal(appSource.includes('buildImageInstruction('), false, 'App 通过 imageGen 让 characters.js 转发指令');
});

test('T35 保留 T34 无衣物后置清理：全 nude 角色仍删衣物并补 nude female', () => {
  const nudity = enforceNudityInPrompt('white shirt, pleated skirt, standing by the window, medium shot', ['秦书瑶'], userArchive);
  assert.equal(nudity.changed, true);
  assert.equal(/\b(?:shirt|skirt)\b/i.test(nudity.prompt), false, '无衣物角色不应残留衣物标签');
  assert.match(nudity.prompt, /nude female/);
  assert.deepEqual(nudity.nudeNames, ['秦书瑶']);
});

test('T35 边界：空档案/空角色名单不写“世界书没有”的规则，不出现旧前缀或强制用户', () => {
  const empty = buildWorldbookImageInstruction('story', { ...WB });
  assert.equal(empty.includes('【角色外观档案约束'), false);
  assert.equal(empty.includes('可用角色：按世界书/角色卡中实际出场的角色名填写'), true);
  assert.equal(empty.includes('世界书没有'), false);
  assert.equal(empty.includes('当前世界书没有配置固定角色外观'), false);
  assert.equal(empty.includes('固定外貌由系统前缀提供'), false);
  assert.equal(empty.includes('用户/主角'), false);
  assert.equal(empty.includes('如入画'), false);
  assert.equal(empty.includes('硬性要求'), false);
  assert.equal(empty.includes('仅剧情画面配图'), true);

  const emptyFill = buildWorldbookImageFillInstruction({ ...WB, missing: 1, expected: 0, actual: 0 });
  assert.equal(emptyFill.includes('【角色外观档案约束'), false);
  assert.equal(emptyFill.includes('世界书没有'), false);
  assert.equal(emptyFill.includes('用户/主角'), false);
  assert.equal(emptyFill.includes('如入画'), false);
  assert.equal(emptyFill.includes('按世界书/角色卡中实际出场的角色名填写'), true);
});

test('T40 规则预览：按真实 imageRuleSource 分支生成主图/补图指令，worldbook 不预览旧 software 文案', () => {
  const previewOpts = { appearances: userAppearances, appearanceArchive: userArchive, rule: customRule, storyState: '进行中' };

  const wbPreview = buildImageRulePreview('6', { ...previewOpts, imageRuleSource: 'worldbook' });
  assert.equal(wbPreview.imageRuleSource, 'worldbook');
  assert.equal(wbPreview.instruction, buildWorldbookImageInstruction('6', previewOpts));
  assert.equal(wbPreview.fillInstruction, buildWorldbookImageFillInstruction({
    missing: 1, expected: 0, actual: 0, styleExamples: [], ...previewOpts,
  }));
  for (const token of ['【本轮配图要求（必须遵守）】', '5-12字中文画面标题', '硬性要求：本轮回复正文中必须插入 6 个', '【角色外观档案约束（生图必须遵守）】']) {
    assert.equal(wbPreview.instruction.includes(token), true, `worldbook 预览主指令应包含 ${token}`);
  }
  for (const token of ['5-12字中文画面标题', '只补输出 1 个独立的 ```img 代码块', '【角色外观档案约束（生图必须遵守）】']) {
    assert.equal(wbPreview.fillInstruction.includes(token), true, `worldbook 预览补图指令应包含 ${token}`);
  }
  for (const token of ['CUSTOM_RULE_MARKER_不能出现', '约 12~34 个英文标签', '剧情阶段', '【剧情阶段与用词约束】', '如入画', '"stage"', '<image>', '旧固定外观前缀']) {
    assert.equal(wbPreview.instruction.includes(token), false, `worldbook 预览主指令不应包含 ${token}`);
    assert.equal(wbPreview.fillInstruction.includes(token), false, `worldbook 预览补图指令不应包含 ${token}`);
  }

  const swPreview = buildImageRulePreview('6', { ...previewOpts, imageRuleSource: 'software' });
  assert.equal(swPreview.imageRuleSource, 'software');
  assert.equal(swPreview.instruction, buildImageInstruction('6', { ...previewOpts, imageRuleSource: 'software' }));
  assert.equal(swPreview.fillInstruction, buildImageFillInstruction({
    missing: 1, expected: 0, actual: 0, styleExamples: [], ...previewOpts, imageRuleSource: 'software',
  }));
  for (const token of ['CUSTOM_RULE_MARKER_不能出现', '约 12~34 个英文标签', '剧情阶段', '【剧情阶段与用词约束】', '如入画', '【角色外观档案约束（生图必须遵守）】']) {
    assert.equal(swPreview.instruction.includes(token), true, `software 预览主指令应包含 ${token}`);
  }
  for (const token of ['CUSTOM_RULE_MARKER_不能出现', '约 12~34 个英文标签', '剧情阶段', '如入画', '【角色外观档案约束（生图必须遵守）】']) {
    assert.equal(swPreview.fillInstruction.includes(token), true, `software 预览补图指令应包含 ${token}`);
  }
  assert.equal(swPreview.instruction.includes('5-12字中文画面标题'), false);

  // 设置预览默认/非法来源按 App 默认 worldbook 归一，不落入旧 buildImageInstruction 的 software 默认行为。
  const defaultPreview = buildImageRulePreview('6', previewOpts);
  assert.equal(defaultPreview.imageRuleSource, 'worldbook');
  assert.equal(defaultPreview.instruction, buildWorldbookImageInstruction('6', previewOpts));
  const invalidPreview = buildImageRulePreview('6', { ...previewOpts, imageRuleSource: 'legacy' });
  assert.equal(invalidPreview.imageRuleSource, 'worldbook');
  assert.equal(invalidPreview.instruction.includes('5-12字中文画面标题'), true);
  assert.equal(invalidPreview.instruction.includes('【剧情阶段与用词约束】'), false);
});

console.log(`\n${passed} worldbook image tests passed.`);
