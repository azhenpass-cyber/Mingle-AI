import assert from 'node:assert/strict';
import {
  STORY_STAGES,
  STORY_STAGE_BOUNDARIES,
  STORY_STAGE_MAP,
  STORY_STATE_THRESHOLDS,
  buildStoryStageConstraint,
  buildStoryStageRulebook,
  detectStoryState,
  normalizeStoryStage,
  resolveStoryState,
  storyStageMetaOf,
} from '../src/storyState.js';
import {
  buildImageFillInstruction,
  buildImageInstruction,
  parseImageBlocks,
  parseImageFillBlocks,
  sanitizeImageFillBlock,
  splitImageContent,
  storyContextTextOf,
} from '../src/chatImages.js';
import { enrichImageBlocksWithAppearances } from '../src/imageAppearance.js';
import { buildChatMessagesWithMeta, normalizePersona } from '../src/characters.js';
import { DEFAULT_IMAGE_RULE } from '../src/imageRule.js';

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

const STAGE_LABELS = {
  daily: '日常',
  ambiguous: '暧昧',
  intimate: '亲密接触',
  explicit: '进行中',
  aftercare: '事后',
  conflict: '冲突/战斗',
};

const SAMPLES = {
  daily: [
    '早上在教室门口和兰馨打招呼，聊了聊今天的课程。',
    'We had breakfast in the cafeteria and walked to class together.',
    '周末在图书馆看书，偶尔抬头看看窗外的阳光。',
  ],
  ambiguous: [
    '她微微脸红，靠近他，气氛变得暧昧起来。',
    'She blushed and leaned in close, her heart racing.',
    '两人对视片刻，他轻声说了一句暧昧的话。',
  ],
  intimate: [
    '他轻轻抱住她，低头吻了吻她的额头，两人依偎在一起。',
    'They hugged and kissed under the tree, holding hands.',
    '她坐在他怀里，手指轻轻抚过他的脸颊。',
  ],
  explicit: [
    '两人正在做爱，她忍不住呻吟出声，他压在她身上挺动。',
    'They were having sex, moaning and thrusting on the bed.',
    '衣服被脱光，他插入她的身体，喘息越来越急促。',
  ],
  aftercare: [
    '事后，她靠在他怀里，余韵未散，房间里只剩轻轻的呼吸声。',
    'Afterglow filled the room as they cuddled in bed, wrapped in sheets.',
    '事后清晨，她洗完澡换上睡衣，轻轻抱着他睡着了。',
  ],
  conflict: [
    '两人在走廊对峙，对方突然拔剑攻击，他侧身格挡后反击。',
    'They fought fiercely in the rain, swords clashing, blood on the ground.',
    '争吵升级成打斗，他挥拳打向对方，被一脚踢倒在地。',
  ],
};

test('剧情阶段：6 个阶段定义、中英文关键词、成年边界、必须/禁止方向不矛盾', () => {
  assert.deepEqual(STORY_STAGES.map((stage) => stage.id), ['daily', 'ambiguous', 'intimate', 'explicit', 'aftercare', 'conflict']);
  for (const stage of STORY_STAGES) {
    assert.equal(stage.label, STAGE_LABELS[stage.id]);
    assert.equal(STORY_STAGE_MAP[stage.id], stage);
    assert.equal(stage.keywords.length >= 10, true, `${stage.id} keywords`);
    assert.equal(stage.keywords.some((item) => /[\u4e00-\u9fff]/.test(item.term)), true, `${stage.id} 中文关键词`);
    assert.equal(stage.keywords.some((item) => /^[a-z]/.test(item.term)), true, `${stage.id} 英文关键词`);
    assert.equal(stage.requiredGroups.length > 0, true, `${stage.id} requiredGroups`);
    assert.equal(stage.forbiddenGroups.length > 0, true, `${stage.id} forbiddenGroups`);
    assert.deepEqual(
      stage.requiredGroups.filter((group) => stage.forbiddenGroups.includes(group)),
      [],
      `${stage.id} 必须与禁止方向不重叠`,
    );
    assert.equal(stage.boundaries.some((text) => text.includes('成年')), true, `${stage.id} 成年边界`);
    assert.equal(stage.boundaries.some((text) => text.includes('prompt 只写英文逗号标签')), true, `${stage.id} 标签边界`);
    assert.equal(stage.boundaries.some((text) => text.includes('角色名只进 characters')), true, `${stage.id} 角色名边界`);
    assert.equal(stage.boundaries.some((text) => text.includes('固定外貌由系统前缀提供')), true, `${stage.id} 固定外貌边界`);
    assert.equal(stage.forbiddenGroups.includes('纯风景'), true, `${stage.id} 禁止纯风景`);
    assert.equal(stage.forbiddenGroups.includes('大头照'), true, `${stage.id} 禁止大头照`);
  }
  assert.deepEqual(STORY_STAGE_MAP.explicit.requiredGroups, ['动作与体位', '结构锁死', '衣物状态', '视角模式']);
  assert.deepEqual(STORY_STAGE_MAP.explicit.forbiddenGroups, ['衣着整齐', '纯风景', '大头照', '纯暧昧']);
  assert.equal(STORY_STAGE_BOUNDARIES.length, 4);
});

for (const stage of Object.keys(SAMPLES)) {
  test(`剧情阶段检测：${STAGE_LABELS[stage]}（中英文样例）`, () => {
    for (const text of SAMPLES[stage]) {
      const result = detectStoryState(text);
      assert.equal(result.stage, stage, `${text} -> ${result.stage}`);
      assert.equal(result.label, STAGE_LABELS[stage]);
      assert.equal(result.confidence >= STORY_STATE_THRESHOLDS.high, true, `${text} 置信 ${result.confidence}`);
      assert.equal(result.matched.length > 0, true, `${text} matched`);
      assert.equal(result.matched.some((item) => item.stage === stage), true, `${text} matched stage`);
      assert.equal(result.reasons.some((reason) => reason.includes('命中')), true, `${text} reasons`);
      assert.equal(typeof result.scores[stage], 'number');
    }
  });
}

test('剧情阶段检测：无关键词/极短/纯对话回退 daily 低置信，不误判 explicit', () => {
  for (const text of ['', '嗯。', '你好，今天怎么样？', '今天天气很好。', '谢谢。', '好的，我知道了。', '……']) {
    const result = detectStoryState(text);
    assert.equal(result.stage, 'daily', JSON.stringify(text));
    assert.equal(result.confidence <= STORY_STATE_THRESHOLDS.low, true, `${JSON.stringify(text)} 置信 ${result.confidence}`);
    assert.equal(result.scores.explicit, 0, `${JSON.stringify(text)} explicit 分数`);
    assert.equal(result.matched.some((item) => item.stage === 'explicit'), false);
    assert.equal(result.reasons.some((reason) => reason.includes('低置信')), true);
  }
});

test('剧情阶段检测：单个多义/弱关键词不单独判定阶段（插入话题/骑乘马/目光等不误判 NSFW）', () => {
  const cases = [
    '他插入话题，讲了个笑话。',
    '他骑乘马匹穿过树林。',
    '她分开双腿坐在草地上。',
    '他揉着眼睛打了个哈欠。',
    'She was taking a shower after work.',
    'He straddled a chair and opened the book.',
    'He aroused suspicion among the guards.',
    'He thrust the door open and ran in.',
    'The explorers penetrated the forest.',
  ];
  for (const text of cases) {
    const result = detectStoryState(text);
    assert.equal(result.stage, 'daily', `${text} -> ${result.stage}`);
    assert.equal(result.confidence <= STORY_STATE_THRESHOLDS.low, true, `${text} 置信 ${result.confidence}`);
    assert.equal(
      result.reasons.some((reason) => reason.includes('弱关键词') || reason.includes('未命中明确阶段关键词')),
      true,
      `${text} 应说明弱关键词或未命中`,
    );
  }
});

test('剧情阶段检测：否定句不被误判为进行中/亲密（没有/不要/未/没/别）', () => {
  const cases = [
    '没有发生任何事，不要成人内容，未进入亲密阶段。',
    '他们没有做爱，也没有亲吻，只是聊了聊天。',
    '不要写 NSFW 内容。',
    '别做爱了，我们聊聊天。',
    '她没有拒绝他的亲吻。',
    '未进入身体，也没有发生关系。',
    'Do not write any sex or naked content.',
  ];
  for (const text of cases) {
    const result = detectStoryState(text);
    assert.equal(result.scores.explicit, 0, `${text} explicit 分数 ${result.scores.explicit}`);
    assert.notEqual(result.stage, 'explicit', text);
    assert.equal(result.reasons.some((reason) => reason.includes('否定忽略')), true, `${text} 应记录否定忽略`);
  }
  // “不要成人内容/未进入亲密阶段”整体应回退低置信日常，而不是暧昧或进行中
  const neutral = detectStoryState('没有发生任何事，不要成人内容，未进入亲密阶段。');
  assert.equal(neutral.stage, 'daily');
  assert.equal(neutral.confidence <= STORY_STATE_THRESHOLDS.low, true);
});

test('剧情阶段检测：忍不住/不禁/情不自禁等正例不被当成否定', () => {
  const explicit = detectStoryState('她忍不住呻吟了一声。');
  assert.equal(explicit.stage, 'explicit');
  assert.equal(explicit.scores.explicit > 0, true);
  const ambiguous = detectStoryState('她不禁脸红起来。');
  assert.equal(ambiguous.stage, 'ambiguous');
  assert.equal(ambiguous.scores.ambiguous > 0, true);
  const english = detectStoryState("She couldn't help moaning.");
  assert.equal(english.stage, 'explicit');
});

test('normalizeStoryStage：接受 id/中文 label/别名，未知返回空串', () => {
  assert.equal(normalizeStoryStage('daily'), 'daily');
  assert.equal(normalizeStoryStage('日常'), 'daily');
  assert.equal(normalizeStoryStage('ambiguous'), 'ambiguous');
  assert.equal(normalizeStoryStage('暧昧'), 'ambiguous');
  assert.equal(normalizeStoryStage('亲密接触'), 'intimate');
  assert.equal(normalizeStoryStage('intimate'), 'intimate');
  assert.equal(normalizeStoryStage('进行中'), 'explicit');
  assert.equal(normalizeStoryStage('EXPLICIT'), 'explicit');
  assert.equal(normalizeStoryStage(' 事后 '), 'aftercare');
  assert.equal(normalizeStoryStage('冲突/战斗'), 'conflict');
  assert.equal(normalizeStoryStage('冲突 / 战斗'), 'conflict');
  assert.equal(normalizeStoryStage('战斗'), 'conflict');
  assert.equal(normalizeStoryStage({ stage: 'aftercare' }), 'aftercare');
  assert.equal(normalizeStoryStage({ id: 'explicit' }), 'explicit');
  for (const value of ['', '  ', '未知', 'nsfw', null, undefined, 123, [], {}]) {
    assert.equal(normalizeStoryStage(value), '', String(value));
  }
});

test('resolveStoryState：AI 合法且本地低置信 → 用 AI；本地高置信冲突 → 用本地；一致 → 用 AI', () => {
  const aiLow = resolveStoryState({ aiStage: 'explicit', text: '今天天气很好。' });
  assert.equal(aiLow.stage, 'explicit');
  assert.equal(aiLow.label, '进行中');
  assert.equal(aiLow.source, 'ai');
  assert.equal(aiLow.confidence < STORY_STATE_THRESHOLDS.high, true);
  assert.equal(Array.isArray(aiLow.reasons), true);
  assert.equal(aiLow.reasons.some((reason) => reason.includes('采用 AI')), true);

  const localWins = resolveStoryState({ aiStage: 'daily', text: '两人正在做爱，她忍不住呻吟出声，他压在她身上挺动。' });
  assert.equal(localWins.stage, 'explicit');
  assert.equal(localWins.source, 'local');
  assert.equal(localWins.confidence >= STORY_STATE_THRESHOLDS.high, true);
  assert.equal(localWins.reasons.some((reason) => reason.includes('冲突')), true);

  const agree = resolveStoryState({ aiStage: '进行中', text: '两人正在做爱，她忍不住呻吟出声，他压在她身上挺动。' });
  assert.equal(agree.stage, 'explicit');
  assert.equal(agree.source, 'ai');
  assert.equal(agree.confidence >= STORY_STATE_THRESHOLDS.high, true);

  // 本地只有中等置信（单弱关键词）时，AI 仍可覆盖本地
  const medium = resolveStoryState({ aiStage: 'daily', text: '她不禁脸红起来。' });
  assert.equal(medium.source, 'ai');
  assert.equal(medium.stage, 'daily');
});

test('resolveStoryState：未知/缺失 AI 阶段、本地无命中回退 fallback', () => {
  const high = resolveStoryState({ aiStage: '乱写', text: '两人正在做爱，她忍不住呻吟出声，他压在她身上挺动。' });
  assert.equal(high.stage, 'explicit');
  assert.equal(high.source, 'local');
  assert.equal(high.confidence >= STORY_STATE_THRESHOLDS.high, true);

  const weak = resolveStoryState({ aiStage: '', text: '她微微脸红。' });
  assert.equal(weak.stage, 'ambiguous');
  assert.equal(weak.source, 'local');

  const fallback = resolveStoryState({ aiStage: '不存在', text: '今天天气很好。' });
  assert.equal(fallback.stage, 'daily');
  assert.equal(fallback.label, '日常');
  assert.equal(fallback.source, 'fallback');
  assert.equal(fallback.confidence <= STORY_STATE_THRESHOLDS.low, true);
  assert.equal(fallback.reasons.some((reason) => reason.includes('回退日常')), true);

  const empty = resolveStoryState({});
  assert.equal(empty.stage, 'daily');
  assert.equal(empty.source, 'fallback');
  assert.equal(empty.confidence <= STORY_STATE_THRESHOLDS.low, true);
});

test('storyStageMetaOf：写入图片块/任务/图片的紧凑元数据（id 与 stage 同值，含 label/source/confidence）', () => {
  const resolved = resolveStoryState({ aiStage: 'daily', text: '两人正在做爱，她忍不住呻吟出声，他压在她身上挺动。' });
  assert.deepEqual(storyStageMetaOf(resolved), {
    id: 'explicit', stage: 'explicit', label: '进行中', source: 'local', confidence: resolved.confidence,
  });
  assert.deepEqual(storyStageMetaOf({ stage: '进行中', label: '进行中', source: 'ai', confidence: 0.7 }), {
    id: 'explicit', stage: 'explicit', label: '进行中', source: 'ai', confidence: 0.7,
  });
  assert.deepEqual(storyStageMetaOf(detectStoryState('今天天气很好。')), {
    id: 'daily', stage: 'daily', label: '日常', source: 'local', confidence: 0.15,
  });
  assert.equal(storyStageMetaOf(null), null);
  assert.equal(storyStageMetaOf({ stage: '未知' }), null);
});

test('storyContextTextOf：只取最近 N 条正文、去掉 img 块（避免提示词标签污染）、按字数截断', () => {
  const history = [
    { role: 'user', content: 'OLD_MESSAGE ' + 'x'.repeat(50) },
    { role: 'assistant', content: '正文A\n```img\n{"title":"T","stage":"进行中","prompt":"nsfw explicit tags"}\n```\n正文B' },
    { role: 'user', content: '<image>【标题：旧】\nimage###explicit old prompt###\n</image>旧块外正文' },
    { role: 'assistant', content: '最新正文' },
  ];
  const text = storyContextTextOf(history, 3, 200);
  assert.equal(text.includes('OLD_MESSAGE'), false);
  assert.equal(text.includes('nsfw explicit tags'), false);
  assert.equal(text.includes('explicit old prompt'), false);
  assert.equal(text.includes('正文A'), true);
  assert.equal(text.includes('正文B'), true);
  assert.equal(text.includes('旧块外正文'), true);
  assert.equal(text.includes('最新正文'), true);
  assert.equal(storyContextTextOf(history, 3, 2), '正文');
  assert.equal(storyContextTextOf(null), '');
  assert.equal(storyContextTextOf(history, 6, 0), '');
  // 去掉 img 块后，提示词里的 explicit 标签不会污染阶段判断
  assert.equal(detectStoryState(storyContextTextOf(history, 3, 2400)).stage, 'daily');
});

test('buildStoryStageRulebook：约 300~500 中文字符，含 6 阶段必须/禁止方向、成年边界与 stage 字段', () => {
  const rulebook = buildStoryStageRulebook();
  const cjk = (rulebook.match(/[\u4e00-\u9fff]/g) || []).length;
  assert.equal(cjk >= 300 && cjk <= 500, true, `中文字符 ${cjk}`);
  assert.equal(rulebook.length <= 600, true, `总长度 ${rulebook.length}`);
  for (const stage of STORY_STAGES) {
    assert.equal(rulebook.includes(`${stage.label}：必须`), true, `${stage.label} 行`);
    for (const group of [...stage.requiredGroups, ...stage.forbiddenGroups]) {
      assert.equal(rulebook.includes(group), true, `规则缺少方向：${group}`);
    }
  }
  assert.match(rulebook, /所有角色必须成年/);
  assert.match(rulebook, /prompt 只写英文逗号标签/);
  assert.match(rulebook, /角色名只进 characters/);
  assert.match(rulebook, /固定外貌由系统前缀提供/);
  assert.match(rulebook, /"stage" 字段/);
  assert.match(rulebook, /纯风景、大头照/);
  assert.match(rulebook, /成人行为\/裸露结构/);
  assert.match(rulebook, /进行中动作\/插入/);
  assert.equal(rulebook.includes('做爱'), false);
  assert.equal(rulebook.includes('呻吟'), false);
});

test('buildStoryStageConstraint：进行中输出示例约束；接受对象/id/label；未知返回空串', () => {
  const expected = '本轮剧情阶段：进行中。必须：动作与体位、结构锁死、衣物状态、视角模式；禁止：衣着整齐、纯风景、大头照、纯暧昧。所有角色必须成年；prompt 只写英文逗号标签；角色名只进 characters 不进 prompt；固定外貌由系统前缀提供。';
  assert.equal(buildStoryStageConstraint('explicit'), expected);
  assert.equal(buildStoryStageConstraint('进行中'), expected);
  assert.equal(buildStoryStageConstraint({ stage: 'explicit', label: '进行中', source: 'ai', confidence: 0.9 }), expected);
  assert.equal(buildStoryStageConstraint(detectStoryState('两人正在做爱，她忍不住呻吟出声，他压在她身上挺动。')), expected);
  const daily = buildStoryStageConstraint('日常');
  assert.match(daily, /^本轮剧情阶段：日常。必须：日常活动\/场景、场景\/镜头\/表情、视角模式；禁止：纯风景、大头照、成人行为\/裸露结构、进行中动作\/插入/);
  assert.match(daily, /所有角色必须成年/);
  assert.equal(buildStoryStageConstraint('未知阶段'), '');
  assert.equal(buildStoryStageConstraint(null), '');
  assert.equal(buildStoryStageConstraint({}), '');
});

test('buildImageInstruction：含阶段规则、stage 字段说明、参考阶段，并保留 T29 标签数', () => {
  const ref = detectStoryState('两人正在做爱，她忍不住呻吟出声，他压在她身上挺动。');
  const text = buildImageInstruction('story', { storyState: ref });
  assert.equal(text.includes(buildStoryStageRulebook()), true);
  assert.match(text, /当前参考阶段：进行中（以本轮正文为准，可变化）/);
  assert.match(text, /先根据本轮正文判断阶段/);
  assert.match(text, /"stage" 字段/);
  assert.match(text, /stage 不影响 title\/characters\/prompt 解析，只用于选词约束/);
  assert.match(text, /"stage":"进行中"/);
  assert.match(text, /所有角色必须成年/);
  assert.match(text, /约 25~60 个英文标签/);
  // 规则块在“提示词”要求之前
  assert.equal(text.indexOf('【剧情阶段与用词约束】') < text.indexOf('- 提示词：'), true);

  const noRef = buildImageInstruction('story', {});
  assert.equal(noRef.includes(buildStoryStageRulebook()), true);
  assert.equal(noRef.includes('当前参考阶段：'), false);
  assert.match(noRef, /先根据本轮正文判断阶段/);
  assert.match(noRef, /"stage":"日常"/);

  const withLabel = buildImageInstruction('story', { storyState: '事后' });
  assert.match(withLabel, /当前参考阶段：事后（以本轮正文为准，可变化）/);

  // 非法/未知阶段不崩，也不输出参考阶段
  const unknown = buildImageInstruction('story', { storyState: '未知阶段' });
  assert.equal(unknown.includes('当前参考阶段：'), false);
  assert.equal(unknown.includes(buildStoryStageRulebook()), true);
});

test('buildImageInstruction：关闭阶段规则时保持兼容，不输出阶段内容', () => {
  const ref = detectStoryState('两人正在做爱，她忍不住呻吟出声，他压在她身上挺动。');
  const off = buildImageInstruction('story', { storyStagesEnabled: false });
  const offWithState = buildImageInstruction('story', { storyState: ref, storyStagesEnabled: false });
  assert.equal(off, offWithState);
  assert.equal(off.includes('剧情阶段'), false);
  assert.equal(off.includes('当前参考阶段'), false);
  assert.equal(off.includes('"stage"'), false);
  assert.match(off, /约 25~60 个英文标签/);
});

test('buildImageInstruction：保留 T32 用户入画规则与 T29 开关', () => {
  const ref = detectStoryState('她微微脸红，靠近他，气氛变得暧昧起来。');
  const userText = buildImageInstruction('story', {
    storyState: ref,
    appearances: [{ name: '阿振', isUser: true, aliases: ['阿振', '你', '用户', '主角'], tags: '1boy, short black hair' }],
  });
  assert.match(userText, /用户\/主角「阿振」如入画，characters 必须包含「阿振」/);
  assert.match(userText, /当前参考阶段：暧昧（以本轮正文为准，可变化）/);
  const noStack = buildImageInstruction('story', {
    storyState: ref,
    rule: { ...DEFAULT_IMAGE_RULE, forbidStacking: false, customInstruction: '光线柔和' },
  });
  assert.equal(noStack.includes('禁止两个以上 img 块连续堆在一起'), false);
  assert.equal(noStack.endsWith('\n- 全局补充规则（不得违反上面的格式、数量和角色规则）：光线柔和'), true);
});

test('buildImageFillInstruction：有 storyState 时加入具体阶段约束并保留风格/用户/标签数', () => {
  const ref = detectStoryState('两人正在做爱，她忍不住呻吟出声，他压在她身上挺动。');
  const fill = buildImageFillInstruction({
    missing: 1, expected: 2, actual: 1,
    appearances: [{ name: '阿振', isUser: true, aliases: ['阿振', '你', '用户', '主角'], tags: '1boy, short black hair' }],
    styleExamples: ['1girl, standing by the window, medium shot'],
    storyState: ref,
  });
  assert.match(fill, /本轮剧情阶段：进行中。必须：动作与体位、结构锁死、衣物状态、视角模式；禁止：衣着整齐、纯风景、大头照、纯暧昧。/);
  assert.match(fill, /补图优先按上面的阶段约束选词/);
  assert.match(fill, /"stage":"进行中"/);
  assert.match(fill, /"stage" 为可选字段/);
  assert.match(fill, /1girl, standing by the window, medium shot/);
  assert.match(fill, /用户\/主角「阿振」如入画/);
  assert.match(fill, /约 25~60 个英文标签/);
  assert.equal(fill.includes('其他字段'), false);
});

test('buildImageFillInstruction：无 storyState 时让 AI 根据上下文选阶段；关闭时无阶段内容', () => {
  const fill = buildImageFillInstruction({ missing: 1, expected: 0, actual: 0 });
  assert.match(fill, /先根据上下文判断本轮剧情阶段/);
  assert.match(fill, /"stage" 字段/);
  assert.match(fill, /"stage":"日常"/);
  assert.equal(fill.includes('本轮剧情阶段：'), false);
  assert.match(fill, /约 25~60 个英文标签/);

  const ref = detectStoryState('两人正在做爱，她忍不住呻吟出声，他压在她身上挺动。');
  const off = buildImageFillInstruction({ missing: 1, expected: 0, actual: 0, storyStagesEnabled: false });
  const offWithState = buildImageFillInstruction({ missing: 1, expected: 0, actual: 0, storyState: ref, storyStagesEnabled: false });
  assert.equal(off, offWithState);
  assert.equal(off.includes('剧情阶段'), false);
  assert.equal(off.includes('"stage"'), false);
  assert.match(off, /每个代码块必须包含非空 title（短中文标题）和 prompt（至少 10 个英文标签）；禁止输出 HTML\/XML 标签、解释文字或其他字段。/);
});

test('parseImageBlocks：保留 stage；旧块无 stage 正常；非法 stage 不崩', () => {
  const content = [
    '```img',
    '{"title":"进行中画面","stage":"进行中","characters":["甲"],"prompt":"a scene in progress"}',
    '```',
    '```img',
    '{"title":"旧块","prompt":"legacy block without stage"}',
    '```',
    '```img',
    '{"title":"数字阶段","stage":123,"prompt":"numeric stage should be ignored"}',
    '```',
    '```img',
    '{"title":"未知阶段","stage":"未知阶段","prompt":"unknown stage is preserved"}',
    '```',
    '```img',
    '{"title":"英文阶段","stage":"aftercare","prompt":"english stage id"}',
    '```',
  ].join('\n');
  const blocks = parseImageBlocks(content);
  assert.equal(blocks.length, 5);
  assert.equal(blocks[0].stage, '进行中');
  assert.equal(blocks[1].stage, undefined);
  assert.equal('stage' in blocks[1], false);
  assert.equal(blocks[2].stage, undefined);
  assert.equal(blocks[3].stage, '未知阶段');
  assert.equal(blocks[4].stage, 'aftercare');
  assert.equal(blocks[0].characters[0], '甲');

  // 宽松解析（残缺 JSON）也能拿到 stage
  const loose = parseImageBlocks('```img\n{"title":"残缺","stage":"事后","prompt":"soft morning light",}\n```');
  assert.equal(loose.length, 1);
  assert.equal(loose[0].stage, '事后');
  assert.equal(loose[0].prompt, 'soft morning light');

  // 旧 <image> 块无 stage，仍正常解析
  const legacy = parseImageBlocks('旧格式：\n<image>【标题：旧画面】\nimage###legacy scene###\n</image>');
  assert.equal(legacy.length, 1);
  assert.equal(legacy[0].title, '旧画面');
  assert.equal('stage' in legacy[0], false);
});

test('补图宽松解析/sanitize/外观前缀/拆段都保留 stage', () => {
  const fill = parseImageFillBlocks('说明 {"title":"E","stage":"事后","prompt":"soft morning light in a warm bedroom"} 结束');
  assert.equal(fill.length, 1);
  assert.equal(fill[0].stage, '事后');

  const fallback = parseImageFillBlocks('随手写的 "stage":"进行中" "prompt":"a girl standing by the window"');
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].stage, '进行中');

  const sanitized = sanitizeImageFillBlock({
    title: 'F', stage: '事后',
    prompt: 'a gentle young woman in a cream cardigan holding a cup of tea, standing in a warm living room, medium shot, evening light',
  });
  assert.equal(sanitized.stage, '事后');

  const [enriched] = enrichImageBlocksWithAppearances(
    [{ title: '窗边', stage: '暧昧', characters: [], prompt: 'standing by the window' }],
    [],
    {},
  );
  assert.equal(enriched.stage, '暧昧');

  const segments = splitImageContent('正文\n```img\n{"title":"G","stage":"日常","prompt":"a walk in the park"}\n```');
  const imageSegment = segments.find((segment) => segment.type === 'image');
  assert.equal(imageSegment.block.stage, '日常');
});

test('buildChatMessagesWithMeta：imageGen 传入 storyState 后系统提示含阶段规则与参考阶段', () => {
  const ref = detectStoryState('她微微脸红，靠近他，气氛变得暧昧起来。');
  const { messages } = buildChatMessagesWithMeta(normalizePersona({ name: '星澄学园' }), [], {
    imageGen: { count: 'story', appearances: [], promptMode: 'tags', realism: false, rule: DEFAULT_IMAGE_RULE, storyState: ref },
  });
  const sys = messages[0].content;
  assert.equal(sys.includes(buildStoryStageRulebook()), true);
  assert.match(sys, /当前参考阶段：暧昧（以本轮正文为准，可变化）/);
  assert.match(sys, /"stage" 字段/);

  // 旧调用不传 storyState 也不报错，仍有阶段规则但没有参考阶段
  const legacy = buildChatMessagesWithMeta(normalizePersona({ name: '星澄学园' }), [], {
    imageGen: { count: 'story', appearances: [] },
  });
  assert.equal(legacy.messages[0].content.includes(buildStoryStageRulebook()), true);
  assert.equal(legacy.messages[0].content.includes('当前参考阶段：'), false);
});

test('T34：角色外观档案与阶段规则并存，旧“固定外貌由系统前缀提供”边界改为档案约束', () => {
  const ref = detectStoryState('她微微脸红，靠近他，气氛变得暧昧起来。');
  const archive = {
    characters: {
      秦书瑶: { name: '秦书瑶', isUser: false, eyes: 'brown eyes', face: '', hair: 'long dark hair', body: '', clothing: 'nude', accessories: '', marks: '', gender: 'female', aliases: [], source: 'ai', updatedAt: '' },
      林兰馨: { name: '林兰馨', isUser: false, eyes: 'violet eyes', face: '', hair: 'black high ponytail', body: '', clothing: 'white shirt, dark pleated skirt', accessories: 'glasses', marks: '', gender: 'female', aliases: [], source: 'ai', updatedAt: '' },
    },
    present: ['秦书瑶', '林兰馨'],
    updatedAt: '',
  };
  const { messages } = buildChatMessagesWithMeta(normalizePersona({ name: '星澄学园' }), [], {
    imageGen: { count: 'story', appearances: [], promptMode: 'tags', realism: false, rule: DEFAULT_IMAGE_RULE, storyState: ref, appearanceArchive: archive },
    appearanceArchive: archive,
  });
  const sys = messages[0].content;
  assert.match(sys, /【剧情阶段与用词约束】/, '阶段规则仍保留');
  assert.equal(sys.includes('固定外貌由系统前缀提供'), false, '阶段规则里的旧外貌边界已替换');
  assert.match(sys, /角色外观以档案约束为准/);
  assert.match(sys, /当前参考阶段：暧昧/);
  assert.match(sys, /【角色外观档案（每轮回复必须更新）】/);
  assert.match(sys, /- 秦书瑶：.*衣服 无衣物（禁止加衣物）/);
  assert.match(sys, /- 林兰馨：.*衣服 white shirt, dark pleated skirt/);

  const instruction = buildImageInstruction('story', { storyState: ref, appearanceArchive: archive });
  assert.match(instruction, /【剧情阶段/);
  assert.match(instruction, /当前参考阶段：暧昧/);
  assert.match(instruction, /【角色外观档案约束（生图必须遵守）】/);
  assert.match(instruction, /当前无衣物角色：秦书瑶/);
  assert.equal(instruction.includes('固定外貌由系统前缀提供'), false, '档案模式下不再声称固定外貌由系统前缀提供');
  assert.equal(instruction.includes('prompt 不重复角色固定外貌'), false);

  const fill = buildImageFillInstruction({ missing: 1, expected: 2, actual: 1, storyState: ref, appearanceArchive: archive });
  assert.match(fill, /本轮剧情阶段：暧昧/);
  assert.match(fill, /【角色外观档案约束（生图必须遵守）】/);
  assert.match(fill, /当前无衣物角色：秦书瑶/);
  assert.equal(fill.includes('固定外貌由系统前缀提供'), false);
  assert.equal(fill.includes(buildStoryStageConstraint(ref)), false, '约束文本已把旧外貌边界改为档案约束');
  assert.match(fill, /角色外观以档案约束为准/);

  // 不传档案时 T33 输出保持原样（旧边界仍在，哈希基线见 test-image-rule）
  const legacy = buildImageInstruction('story', { storyState: ref });
  assert.equal(legacy.includes('固定外貌由系统前缀提供'), true);
  assert.equal(legacy.includes('角色外观档案约束'), false);
});

console.log(`\n${passed} story state tests passed.`);
