import assert from 'node:assert/strict';
import {
  buildAvatarPromptMessages,
  buildFallbackGroupImageRequest,
  buildGroupImageInstruction,
  collectMemberImages,
  collectMemberMoments,
  deriveMemberProfile,
  describeGroupImageSettings,
  fallbackAvatarPrompt,
  getImageAutoFrequencyProfile,
  isDirectImageRequest,
  isExplicitImageRequest,
  normalizeAvatarPromptResult,
  normalizeGroupImageItem,
  parseGroupImageBlocks,
  resolveAutoImageProbability,
  resolveGroupImagePolicy,
  stripGroupImageBlocks,
} from '../src/groupMedia.js';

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

const clone = (value) => JSON.parse(JSON.stringify(value));
const freeze = (value) => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) freeze(item);
  }
  return value;
};

function createFixtures() {
  const book = {
    id: 'wb-xc',
    name: '星澄学园世界书',
    enabled: true,
    entries: [
      {
        id: 'su-core', name: 'NPC｜苏惜妍｜核心卡（完整）', keywords: ['苏惜妍', '苏老师', '惜妍'],
        enabled: true, appearanceTags: '1woman, teacher, dark low ponytail, glasses, white blouse',
        content: 'SU_CORE_MARKER：苏惜妍是班主任，温和负责。',
      },
      {
        id: 'qin-core', name: 'NPC｜秦书瑶｜核心卡（完整）', keywords: ['秦书瑶', '书瑶'],
        enabled: true, appearanceTags: '1girl, long dark hair, blue eyes',
        content: 'QIN_CORE_MARKER：秦书瑶温柔细腻，喜欢文学。',
      },
      {
        id: 'lin-core', name: 'NPC｜林兰馨｜核心卡（完整）', keywords: ['林兰馨', '会长'],
        enabled: true, appearanceTags: '1girl, black high ponytail, violet eyes',
        content: 'LIN_CORE_MARKER：林兰馨是学生会会长。',
      },
      {
        id: 'su-secret', name: 'NPC｜苏惜妍｜隐藏身世', keywords: ['身世'],
        enabled: true, content: 'SU_SECRET_MARKER：隐藏身世内容。',
      },
    ],
  };
  const state = {
    personas: [
      {
        id: 'persona-gm', name: '星澄学园',
        description: 'GM_SHARED_DESC：共享 GM 卡简介，不属于单个成员。',
        systemPrompt: 'GM_SYSTEM_MARKER', personality: ['温柔'],
      },
    ],
    worldBooks: [book],
    appearanceArchives: {
      'persona-gm': {
        characters: {
          苏惜妍: {
            name: '苏惜妍', eyes: 'brown eyes', face: 'oval face', hair: 'low ponytail',
            body: 'slender', clothing: 'white blouse', accessories: 'glasses', aliases: ['苏老师'],
          },
          林兰馨: { name: '林兰馨', eyes: 'violet eyes', hair: 'high ponytail', clothing: 'blue jacket' },
          阿振: { name: '阿振', eyes: 'dark eyes', hair: 'short black hair', clothing: 'dark hoodie', isUser: true },
        },
        present: ['苏惜妍', '林兰馨', '阿振'],
      },
    },
    settings: {
      userName: '阿振',
      userAppearanceTags: '1boy, short black hair, dark hoodie',
      apiKey: 'sk-state-secret',
    },
  };
  const messages = [
    {
      id: 'msg-1', senderType: 'bot', senderId: 'gm-su', senderName: '苏惜妍',
      content: '今天天气真好，我们去食堂看看吧。', status: 'done',
      createdAt: '2026-12-24T10:00:00.000Z', images: [],
    },
    {
      id: 'msg-2', senderType: 'bot', senderId: 'gm-lin', senderName: '林兰馨',
      content: '', status: 'done', createdAt: '2026-12-24T10:01:00.000Z',
      images: [{
        imageId: 'img-lin', file: 'lin.png', title: '林兰馨的画面', prompt: '1girl, classroom',
        width: 512, height: 512, source: 'ai',
      }],
    },
    {
      id: 'msg-3', senderType: 'bot', senderId: 'gm-su', senderName: '苏惜妍',
      content: '傍晚的教室里，她把书本轻轻合上，望向窗外的操场，安静地等着那个约定好的人出现，心里有些期待。',
      status: 'done', createdAt: '2026-12-24T10:02:00.000Z',
      images: [
        {
          imageId: 'img-su-1', file: 'su1.png', title: '窗边', prompt: 'teacher, window',
          width: 768, height: 1024, source: 'ai', createdAt: '2026-12-24T10:02:00.000Z',
        },
        'img-su-2',
      ],
    },
    {
      id: 'msg-4', senderType: 'bot', senderId: 'gm-su', senderName: '苏惜妍',
      content: '短', status: 'done', createdAt: '2026-12-24T10:03:00.000Z',
      images: [], meta: { title: '带标题的短消息' },
    },
    {
      id: 'msg-5', senderType: 'bot', senderId: 'gm-su', senderName: '苏惜妍',
      content: '这条被跳过', status: 'skipped', createdAt: '2026-12-24T10:04:00.000Z',
      images: ['img-skip'],
    },
    {
      id: 'msg-6', senderType: 'bot', senderId: 'gm-su', senderName: '苏惜妍',
      content: '流式中', status: 'streaming', createdAt: '2026-12-24T10:05:00.000Z',
      images: ['img-stream'],
    },
    {
      id: 'msg-7', senderType: 'user', senderId: 'user', senderName: '阿振',
      content: '用户消息', status: 'done', createdAt: '2026-12-24T10:06:00.000Z',
      images: ['img-user'],
    },
    {
      id: 'msg-8', senderType: 'bot', senderId: 'gm-su', senderName: '苏惜妍',
      content: '正文\n```img\n{"title":"标题","prompt":"teacher, smile"}\n```\n结尾',
      status: 'done', createdAt: '2026-12-24T10:07:00.000Z', images: [],
    },
    {
      id: 'msg-9', senderType: 'bot', senderId: 'gm-su', senderName: '苏惜妍',
      content: '隐藏私密消息', status: 'done', createdAt: '2026-12-24T10:08:00.000Z',
      images: ['img-private'], meta: { private: true },
    },
    {
      id: 'msg-10', senderType: 'bot', senderId: 'gm-su', senderName: '苏惜妍',
      content: '这是一条没有图片但内容比较长的普通发言，用来测试动态筛选会不会把较长文字当作成员动态显示出来。',
      status: 'done', createdAt: '2026-12-24T10:09:00.000Z', images: [],
    },
  ];
  const group = {
    id: 'group-media',
    name: '星澄学园群',
    owner: 'user',
    personaId: 'persona-gm',
    settings: { singleRoleCard: true },
    members: [
      {
        id: 'gm-su', name: '苏惜妍', aliases: ['苏老师', '惜妍'], personaId: 'persona-gm',
        source: 'worldbook', autoDetected: true, worldBookIds: ['wb-xc'], model: 'model-su',
        identity: '班主任', relation: '老师', joinedAt: '2026-12-01T00:00:00.000Z',
      },
      {
        id: 'gm-qin', name: '秦书瑶', aliases: ['书瑶'], personaId: 'persona-gm',
        source: 'worldbook', autoDetected: true, worldBookIds: ['wb-xc'], model: 'model-qin',
      },
      {
        id: 'gm-lin', name: '林兰馨', aliases: ['会长'], personaId: 'persona-gm',
        source: 'worldbook', autoDetected: true, worldBookIds: ['wb-xc'], model: 'model-lin',
      },
    ],
    messages,
  };
  return { book, state, group, messages };
}

/* ------------------------------------------------------------------ */
/* deriveMemberProfile                                                 */
/* ------------------------------------------------------------------ */

test('deriveMemberProfile: 从外观档案/世界书/角色卡派生成员资料', () => {
  const { group, state } = createFixtures();
  const before = JSON.stringify({ group, state });
  const member = group.members.find((item) => item.id === 'gm-su');
  const profile = deriveMemberProfile({ group, member, state });
  assert.equal(JSON.stringify({ group, state }), before, '不得修改入参');

  assert.equal(profile.name, '苏惜妍');
  assert.equal(profile.cardName, '星澄学园');
  assert.equal(profile.personaName, '星澄学园');
  assert.deepEqual(profile.roleTags, ['班主任', '老师', '温柔']);
  assert.deepEqual(profile.tags, ['班主任', '老师', '温柔']);
  assert.equal(profile.signature, '');
  assert.match(profile.bio, /SU_CORE_MARKER：苏惜妍是班主任/);
  assert.equal(profile.bio.includes('GM_SHARED_DESC'), false, '共享 GM 卡简介不应冒充成员简介');
  assert.equal(profile.stats.messageCount, 5);
  assert.equal(profile.stats.joinedAt, '2026-12-01T00:00:00.000Z');
  assert.equal(profile.modelLabel, 'model-su');

  const appearanceMap = Object.fromEntries(profile.appearance.map((item) => [item.label, item.value]));
  assert.equal(appearanceMap['眼睛'], 'brown eyes');
  assert.equal(appearanceMap['脸型'], 'oval face');
  assert.equal(appearanceMap['头发'], 'low ponytail');
  assert.equal(appearanceMap['体型'], 'slender');
  assert.equal(appearanceMap['衣服'], 'white blouse');
  assert.equal(appearanceMap['配饰'], 'glasses');

  const json = JSON.stringify(profile);
  for (const secret of ['violet eyes', 'dark eyes', 'sk-state-secret', 'SU_SECRET_MARKER', 'LIN_CORE_MARKER']) {
    assert.equal(json.includes(secret), false, `不应泄露：${secret}`);
  }
});

test('deriveMemberProfile: member.profile 覆盖签名/简介/标签，未覆盖项仍从档案派生', () => {
  const { group, state } = createFixtures();
  const member = group.members.find((item) => item.id === 'gm-su');
  const override = {
    ...member,
    profile: {
      signature: ' 今天也要认真生活 ',
      bio: ' 自定义成员简介 ',
      tags: ['标签A', '标签A', '标签B'],
      coverImageId: 'img-cover-1',
      updatedAt: '2026-12-24T00:00:00.000Z',
    },
  };
  const profile = deriveMemberProfile({ group, member: override, state });
  assert.equal(profile.signature, '今天也要认真生活');
  assert.equal(profile.bio, '自定义成员简介');
  assert.deepEqual(profile.tags, ['标签A', '标签B']);
  assert.deepEqual(profile.roleTags, ['班主任', '老师', '温柔']);
  assert.ok(profile.appearance.some((item) => item.value === 'brown eyes'));
  assert.equal(profile.stats.messageCount, 5);
});

test('deriveMemberProfile: 无档案条目时从世界书角色标签派生，且不串用他人外观', () => {
  const { group, state } = createFixtures();
  const qin = group.members.find((item) => item.id === 'gm-qin');
  const qinProfile = deriveMemberProfile({ group, member: qin, state });
  assert.equal(qinProfile.name, '秦书瑶');
  assert.match(qinProfile.bio, /QIN_CORE_MARKER/);
  const map = Object.fromEntries(qinProfile.appearance.map((item) => [item.label, item.value]));
  assert.equal(map['眼睛'], 'blue eyes');
  assert.equal(map['头发'], 'long dark hair');
  assert.equal(qinProfile.appearance.some((item) => item.value === 'brown eyes'), false);
  assert.equal(qinProfile.appearance.some((item) => item.value === 'violet eyes'), false);
  assert.equal(JSON.stringify(qinProfile).includes('dark eyes'), false, '不串用群主外观');
});

test('deriveMemberProfile: 空输入安全返回默认结构', () => {
  const profile = deriveMemberProfile({});
  assert.equal(profile.name, '成员');
  assert.equal(profile.cardName, '');
  assert.deepEqual(profile.roleTags, []);
  assert.deepEqual(profile.tags, []);
  assert.deepEqual(profile.appearance, []);
  assert.deepEqual(profile.stats, { messageCount: 0, joinedAt: '' });
  assert.equal(profile.modelLabel, '');
  assert.equal(deriveMemberProfile().name, '成员');
});

/* ------------------------------------------------------------------ */
/* collectMemberImages / Moments                                       */
/* ------------------------------------------------------------------ */

test('collectMemberImages: 只收目标成员图片，兼容字符串/对象字段并按时间倒序', () => {
  const { group } = createFixtures();
  const before = JSON.stringify(group);
  const images = collectMemberImages(group, 'gm-su');
  assert.equal(JSON.stringify(group), before, '不得修改入参');
  assert.equal(images.length, 2);

  const first = images[0];
  const second = images[1];
  assert.equal(first.messageId, 'msg-3');
  assert.equal(first.createdAt, '2026-12-24T10:02:00.000Z');
  assert.equal(first.source, 'ai');

  const byId = Object.fromEntries(images.map((item) => [item.imageId, item]));
  assert.deepEqual(byId['img-su-1'], {
    imageId: 'img-su-1',
    file: 'su1.png',
    title: '窗边',
    prompt: 'teacher, window',
    width: 768,
    height: 1024,
    createdAt: '2026-12-24T10:02:00.000Z',
    messageId: 'msg-3',
    source: 'ai',
  });
  assert.deepEqual(byId['img-su-2'], {
    imageId: 'img-su-2',
    file: 'img-su-2',
    title: '',
    prompt: '',
    width: 0,
    height: 0,
    createdAt: '2026-12-24T10:02:00.000Z',
    messageId: 'msg-3',
    source: 'ai',
  });

  // 其他成员、用户、skipped、streaming、hidden 消息的图片都不收集。
  const allIds = images.map((item) => item.imageId);
  for (const hidden of ['img-lin', 'img-skip', 'img-stream', 'img-user', 'img-private']) {
    assert.equal(allIds.includes(hidden), false, `不应收集：${hidden}`);
  }
  assert.equal(collectMemberImages(group, 'gm-lin').length, 1);
  assert.deepEqual(collectMemberImages(group, 'missing'), []);
  assert.deepEqual(collectMemberImages(null, 'gm-su'), []);
});

test('collectMemberImages: 按 createdAt 倒序排列，兼容不同图片字段', () => {
  const group = {
    messages: [
      {
        id: 'm1', senderType: 'bot', senderId: 'gm-1', content: '', status: 'done',
        createdAt: '2026-01-01T00:00:00.000Z',
        images: [{ id: 'old-id', path: 'old.png', prompt: 'old', source: 'user' }],
      },
      {
        id: 'm2', senderType: 'bot', senderId: 'gm-1', content: '', status: 'done',
        createdAt: '2026-01-02T00:00:00.000Z',
        images: [{ imageId: 'new-id', file: 'new.png', caption: '新图', width: '256', height: '128' }],
      },
    ],
  };
  const images = collectMemberImages(group, 'gm-1');
  assert.deepEqual(images.map((item) => item.imageId), ['new-id', 'old-id']);
  assert.equal(images[0].title, '新图');
  assert.equal(images[0].width, 256);
  assert.equal(images[0].height, 128);
  assert.equal(images[1].file, 'old.png');
  assert.equal(images[1].source, 'user');
  assert.equal(images[1].title, '');
});

test('collectMemberMoments: 图片/长文/带标题发言成为动态，过滤 skipped/streaming/隐藏', () => {
  const { group } = createFixtures();
  const before = JSON.stringify(group);
  const moments = collectMemberMoments(group, 'gm-su');
  assert.equal(JSON.stringify(group), before, '不得修改入参');

  // msg-10(长文) → msg-4(带标题) → msg-3(长文+图片)；msg-5/6 被过滤，msg-9 隐藏。
  assert.deepEqual(moments.map((item) => item.messageId), ['msg-10', 'msg-4', 'msg-3']);
  assert.equal(moments[0].text.includes('较长文字'), true);
  assert.equal(moments[1].text, '短');
  assert.equal(moments[1].id, 'moment-msg-4');
  assert.equal(moments[2].images.length, 2);
  assert.equal(moments[2].images[0].imageId, 'img-su-1');
  assert.equal(moments[2].text.includes('```img'), false);
  assert.equal(moments.some((item) => item.messageId === 'msg-5'), false);
  assert.equal(moments.some((item) => item.messageId === 'msg-6'), false);
  assert.equal(moments.some((item) => item.messageId === 'msg-9'), false);
  assert.equal(moments.some((item) => item.messageId === 'msg-2'), false, '不包含其他成员动态');

  // 纯短消息不产生动态。
  const shortGroup = {
    messages: [
      { id: 's1', senderType: 'bot', senderId: 'gm-1', content: '短消息', status: 'done', createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 's2', senderType: 'bot', senderId: 'gm-1', content: '图片消息', status: 'done', createdAt: '2026-01-02T00:00:00.000Z', images: ['img-1'] },
    ],
  };
  assert.deepEqual(collectMemberMoments(shortGroup, 'gm-1').map((item) => item.messageId), ['s2']);
  assert.deepEqual(collectMemberMoments(null, 'gm-1'), []);
  assert.deepEqual(collectMemberMoments(group, 'missing'), []);
});

/* ------------------------------------------------------------------ */
/* 头像提示词                                                          */
/* ------------------------------------------------------------------ */

test('buildAvatarPromptMessages: 生成 system+user，包含角色资料与风格，不泄露他人/密钥', () => {
  const { group, state } = createFixtures();
  const member = group.members.find((item) => item.id === 'gm-su');
  const before = JSON.stringify({ group, state });
  const messages = buildAvatarPromptMessages({ group, member, state, styleHint: 'anime style, soft colors' });
  assert.equal(JSON.stringify({ group, state }), before, '不得修改入参');
  assert.equal(Array.isArray(messages), true);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, 'system');
  assert.equal(messages[1].role, 'user');
  assert.match(messages[0].content, /只输出一条英文/);
  assert.match(messages[0].content, /单人\/半身|单人、半身/);
  assert.match(messages[0].content, /干净简洁背景/);
  assert.match(messages[0].content, /不要文字、水印|水印/);

  const user = messages[1].content;
  assert.match(user, /苏惜妍/);
  assert.match(user, /brown eyes/);
  assert.match(user, /low ponytail/);
  assert.match(user, /white blouse/);
  assert.match(user, /anime style, soft colors/);
  const all = `${messages[0].content}\n${user}`;
  for (const secret of ['violet eyes', 'dark eyes', 'sk-state-secret', '林兰馨', 'SU_SECRET_MARKER', 'GM_SYSTEM_MARKER']) {
    assert.equal(all.includes(secret), false, `不应包含：${secret}`);
  }
});

test('fallbackAvatarPrompt: 英文头像提示词兜底，含单人/半身/干净背景/无文字与外观', () => {
  const { group, state } = createFixtures();
  const member = group.members.find((item) => item.id === 'gm-su');
  const prompt = fallbackAvatarPrompt({ group, member, state });
  assert.equal(typeof prompt, 'string');
  assert.ok(prompt.length > 30);
  assert.equal(/[\u3400-\u9fff]/.test(prompt), false, '兜底提示词应为英文');
  for (const part of ['portrait', 'single person', 'upper body', 'front view', 'clean simple background', 'no text', 'brown eyes', 'white blouse']) {
    assert.ok(prompt.toLowerCase().includes(part.toLowerCase()), `缺少：${part}`);
  }
  assert.equal(prompt.includes('violet eyes'), false);
  assert.equal(prompt.includes('dark eyes'), false);
  assert.equal(fallbackAvatarPrompt({}).length > 0, true);
  assert.match(fallbackAvatarPrompt({}), /portrait/i);
});

test('normalizeAvatarPromptResult: 清理 Markdown/代码块/引号/前缀，取首段并截断 800 字', () => {
  assert.equal(
    normalizeAvatarPromptResult('```\n提示词： "photorealistic, portrait, brown eyes"\n```'),
    'photorealistic, portrait, brown eyes',
  );
  assert.equal(
    normalizeAvatarPromptResult('Prompt: **photorealistic, portrait, soft lighting**'),
    'photorealistic, portrait, soft lighting',
  );
  assert.equal(
    normalizeAvatarPromptResult('Here is the prompt:\n\nphotorealistic, upper body, clean background\n\nsecond paragraph'),
    'photorealistic, upper body, clean background',
  );
  assert.equal(
    normalizeAvatarPromptResult('“photorealistic, portrait”'),
    'photorealistic, portrait',
  );
  assert.equal(normalizeAvatarPromptResult('英文提示词： 1girl, brown eyes, white blouse'), '1girl, brown eyes, white blouse');
  assert.equal(normalizeAvatarPromptResult(''), '');
  assert.equal(normalizeAvatarPromptResult('   \n\n  '), '');
  assert.equal(normalizeAvatarPromptResult(null), '');
  assert.equal(normalizeAvatarPromptResult(123), '');
  assert.equal(normalizeAvatarPromptResult('```\n```'), '');
  const long = normalizeAvatarPromptResult(`Prompt: ${'a'.repeat(1000)}`);
  assert.equal(long.length, 800);
});

/* ------------------------------------------------------------------ */
/* 发图规则                                                            */
/* ------------------------------------------------------------------ */

test('buildGroupImageInstruction: off 返回空串，asked/auto 输出对应规则与最大张数', () => {
  assert.equal(buildGroupImageInstruction({ memberName: '苏惜妍', settings: { memberImageMode: 'off' } }), '');

  const asked = buildGroupImageInstruction({
    memberName: '苏惜妍',
    settings: { memberImageMode: 'asked', memberImageMaxPerTurn: 2, memberImageCooldownTurns: 4, apiKey: 'sk-x' },
  });
  assert.match(asked, /【群聊发图规则/);
  assert.match(asked, /```img/);
  assert.match(asked, /"title":"5-12字中文画面标题","characters":\["角色名"\],"prompt":"英文逗号标签"/);
  assert.match(asked, /最多 2 张/);
  assert.match(asked, /只有用户在这轮明确要求你发图、要照片\/自拍\/表情包时才可以发图/);
  assert.equal(asked.includes('可以主动发图'), false);
  assert.equal(asked.includes('<image'), false, '不应出现旧 <image> 格式');
  assert.match(asked, /每个 img 代码块必须紧跟/);
  assert.match(asked, /角色名只写进 characters，不要写进 prompt/);
  assert.match(asked, /无衣物角色禁止添加任何衣物/);
  assert.match(asked, /不要提到“提示词”“生成”“标签”“代码块”等机制/);
  assert.equal(asked.includes('sk-x'), false);

  const auto = buildGroupImageInstruction({
    memberName: '林兰馨',
    settings: { memberImageMode: 'auto', memberImageMaxPerTurn: 3, memberImageCooldownTurns: 2 },
  });
  assert.match(auto, /最多 3 张/);
  assert.match(auto, /可以主动发图/);
  assert.match(auto, /不要每轮都发/);
  assert.match(auto, /间隔约 2 轮/);

  // 非法值回退 auto / 张数 1~4。
  const fallback = buildGroupImageInstruction({
    memberName: '林兰馨',
    settings: { memberImageMode: 'bad', memberImageMaxPerTurn: 99, memberImageCooldownTurns: 99 },
  });
  assert.match(fallback, /最多 4 张/);
  assert.match(fallback, /可以主动发图/);
  assert.match(fallback, /间隔约 20 轮/);
  assert.equal(buildGroupImageInstruction({}).includes('最多 1 张'), true);
});

test('buildGroupImageInstruction: 外观档案约束与无衣物/角色名清单', () => {
  const nudeArchive = {
    characters: {
      苏惜妍: { name: '苏惜妍', eyes: 'brown eyes', hair: 'low ponytail', clothing: '无衣物' },
      林兰馨: { name: '林兰馨', eyes: 'violet eyes', clothing: '白衬衫' },
    },
    present: ['苏惜妍', '林兰馨'],
  };
  const instruction = buildGroupImageInstruction({
    memberName: '苏惜妍',
    settings: { memberImageMode: 'auto' },
    appearanceArchive: nudeArchive,
    appearances: [{ name: '阿振' }],
    members: [
      { id: 'gm-su', name: '苏惜妍', enabled: true },
      { id: 'gm-lin', name: '林兰馨', enabled: true },
      { id: 'gm-off', name: '已停用成员', enabled: false },
    ],
  });
  assert.match(instruction, /【角色外观档案约束（生图必须遵守）】/);
  assert.match(instruction, /苏惜妍.*brown eyes/);
  assert.match(instruction, /当前无衣物角色：苏惜妍/);
  assert.match(instruction, /禁止给这些角色添加任何衣物、鞋袜、内衣标签/);
  assert.match(instruction, /可用角色（characters 只能使用这些名字或角色别名）：/);
  assert.match(instruction, /苏惜妍/);
  assert.match(instruction, /阿振/);
  assert.equal(instruction.includes('已停用成员'), false);
});

/* ------------------------------------------------------------------ */
/* img 代码块解析                                                      */
/* ------------------------------------------------------------------ */

test('parseGroupImageBlocks: 解析完整 img 块，content 去掉块并保留其他正文', () => {
  const text = [
    '第一段剧情。',
    '',
    '```img',
    '{"title":"窗边少女","characters":["苏惜妍"],"prompt":"1girl, window, soft light","negativePrompt":"blurry","width":512,"height":768,"seed":42}',
    '```',
    '',
    '第二段剧情。',
    '',
    '```img',
    '{"title":"","characters":"苏惜妍，林兰馨","prompt":"teacher, smile"}',
    '```',
    '',
    '结尾。',
  ].join('\n');
  const before = text;
  const parsed = parseGroupImageBlocks(text);
  assert.equal(text, before, '不得修改入参');
  assert.equal(parsed.blocks.length, 2);
  assert.equal(parsed.blocks[0].title, '窗边少女');
  assert.deepEqual(parsed.blocks[0].characters, ['苏惜妍']);
  assert.equal(parsed.blocks[0].prompt, '1girl, window, soft light');
  assert.equal(parsed.blocks[0].negativePrompt, 'blurry');
  assert.equal(parsed.blocks[0].width, 512);
  assert.equal(parsed.blocks[0].height, 768);
  assert.equal(parsed.blocks[0].seed, 42);
  assert.equal(parsed.blocks[1].title, '图片');
  assert.deepEqual(parsed.blocks[1].characters, ['苏惜妍', '林兰馨']);
  assert.equal(parsed.blocks[1].prompt, 'teacher, smile');
  assert.equal(parsed.content, '第一段剧情。\n\n第二段剧情。\n\n结尾。');
  assert.equal(parsed.content.includes('```img'), false);
});

test('parseGroupImageBlocks: 容错残缺 JSON、纯文本块、内联闭合与最多 4 块', () => {
  const broken = [
    '```img',
    '{"title":"坏了","prompt":"broken, json"',
    '```',
    '```img',
    'photorealistic, portrait, soft light',
    '```',
    '```img {"title":"内联","prompt":"inline, prompt"}```',
  ].join('\n');
  const parsed = parseGroupImageBlocks(broken);
  assert.equal(parsed.blocks.length, 3);
  assert.equal(parsed.blocks[0].title, '坏了');
  assert.equal(parsed.blocks[0].prompt, 'broken, json');
  assert.equal(parsed.blocks[1].title, '图片');
  assert.equal(parsed.blocks[1].prompt, 'photorealistic, portrait, soft light');
  assert.equal(parsed.blocks[2].title, '内联');
  assert.equal(parsed.blocks[2].prompt, 'inline, prompt');
  assert.equal(parsed.content, '');

  const many = Array.from({ length: 6 }, (_, index) => `段落${index + 1}\n\`\`\`img\n{"title":"T${index + 1}","prompt":"p${index + 1}"}\n\`\`\``).join('\n\n');
  const limited = parseGroupImageBlocks(many);
  assert.equal(limited.blocks.length, 4);
  assert.deepEqual(limited.blocks.map((block) => block.title), ['T1', 'T2', 'T3', 'T4']);
  assert.equal(limited.content.includes('```img'), false);
  assert.match(limited.content, /段落6/);

  // 未闭合的 img 块不解析、不删除。
  const incomplete = '前文\n```img\n{"prompt":"x"}';
  const incompleteParsed = parseGroupImageBlocks(incomplete);
  assert.equal(incompleteParsed.blocks.length, 0);
  assert.match(incompleteParsed.content, /```img/);

  // 旧 <image> 标签不解析、不删除。
  const legacy = '前文<image>旧格式###prompt###</image>后文';
  const legacyParsed = parseGroupImageBlocks(legacy);
  assert.equal(legacyParsed.blocks.length, 0);
  assert.equal(legacyParsed.content, legacy);
  assert.equal(parseGroupImageBlocks('').blocks.length, 0);
  assert.equal(parseGroupImageBlocks(null).content, '');
});

test('stripGroupImageBlocks: 去掉所有完整 img 代码块，保留其他文本', () => {
  const text = '开头\n\n```img\n{"title":"图","prompt":"p"}\n```\n\n结尾';
  assert.equal(stripGroupImageBlocks(text), '开头\n\n结尾');
  assert.equal(stripGroupImageBlocks('没有图片'), '没有图片');
  assert.equal(stripGroupImageBlocks(null), '');
});

/* ------------------------------------------------------------------ */
/* normalizeGroupImageItem                                             */
/* ------------------------------------------------------------------ */

test('normalizeGroupImageItem: 归一字段、限制数值范围并去除密钥', () => {
  const raw = freeze({
    id: 'item-1',
    imageId: 'img-1',
    file: 'C:/images/x.png',
    title: ' 标题 ',
    prompt: ' 1girl, classroom ',
    negativePrompt: ' blurry ',
    characters: '苏惜妍, 林兰馨, 苏惜妍',
    width: 500,
    height: '9999',
    seed: '42',
    providerId: 'prov-1',
    providerName: '接口一',
    workflowId: 'wf-1',
    workflowName: '流程一',
    model: 'model-1',
    source: 'user',
    status: 'done',
    error: '',
    taskId: 'task-1',
    createdAt: '2026-12-24T10:00:00.000Z',
    apiKey: 'sk-secret',
  });
  const item = normalizeGroupImageItem(raw);
  assert.equal(item.id, 'item-1');
  assert.equal(item.imageId, 'img-1');
  assert.equal(item.file, 'C:/images/x.png');
  assert.equal(item.title, '标题');
  assert.equal(item.prompt, '1girl, classroom');
  assert.equal(item.negativePrompt, 'blurry');
  assert.deepEqual(item.characters, ['苏惜妍', '林兰馨']);
  assert.equal(item.width, 504);
  assert.equal(item.height, 4096);
  assert.equal(item.seed, 42);
  assert.equal(item.providerId, 'prov-1');
  assert.equal(item.providerName, '接口一');
  assert.equal(item.workflowId, 'wf-1');
  assert.equal(item.workflowName, '流程一');
  assert.equal(item.model, 'model-1');
  assert.equal(item.source, 'user');
  assert.equal(item.status, 'done');
  assert.equal(item.error, '');
  assert.equal(item.taskId, 'task-1');
  assert.equal(item.createdAt, '2026-12-24T10:00:00.000Z');
  assert.equal('apiKey' in item, false);
  assert.ok(!JSON.stringify(item).includes('sk-secret'));
});

test('normalizeGroupImageItem: 缺省与非法值安全回退', () => {
  const empty = normalizeGroupImageItem();
  assert.deepEqual(empty, {
    id: '',
    imageId: '',
    file: '',
    title: '图片',
    prompt: '',
    negativePrompt: '',
    characters: [],
    width: 0,
    height: 0,
    seed: null,
    providerId: '',
    providerName: '',
    workflowId: '',
    workflowName: '',
    model: '',
    source: 'ai',
    status: 'queued',
    error: '',
    taskId: '',
    createdAt: '',
  });
  const invalid = normalizeGroupImageItem(freeze({
    title: '   ',
    prompt: null,
    characters: ['  ', 'A', 'a', 1],
    width: -10,
    height: 'abc',
    seed: -1,
    status: 'success',
    source: 'unknown',
    createdAt: 'not-a-date',
    error: ' 失败 ',
  }));
  assert.equal(invalid.title, '图片');
  assert.equal(invalid.prompt, '');
  assert.deepEqual(invalid.characters, ['A', '1']);
  assert.equal(invalid.width, 0);
  assert.equal(invalid.height, 0);
  assert.equal(invalid.seed, null);
  assert.equal(invalid.status, 'queued');
  assert.equal(invalid.source, 'ai');
  assert.equal(invalid.createdAt, '');
  assert.equal(invalid.error, '失败');
  assert.equal(normalizeGroupImageItem({ id: 'only-id' }).imageId, 'only-id');
  assert.equal(normalizeGroupImageItem({ imageId: 'only-img' }).id, 'only-img');
  assert.equal(normalizeGroupImageItem({ width: 64, height: 64 }).width, 64);
  assert.equal(normalizeGroupImageItem({ width: 1000, height: 1000 }).width, 1000);
});

/* ------------------------------------------------------------------ */
/* 每轮发图策略 / 兜底请求                                              */
/* ------------------------------------------------------------------ */

test('isExplicitImageRequest：识别明确要图，避免普通聊天误判', () => {
  const positives = [
    '发图', '发张图', '发个图', '来张图', '给张图', '发张照片', '发张自拍',
    '看看你', '长什么样', '长啥样', '真人照', '拍一张', '爆照', '想看你的照片',
    '让我看看你的样子', '来张自拍吧', '你的自拍呢', '发我看看你的照片',
    // T42：补充常见要图说法
    '发几张你的照片', '来点照片', '看看你今天的穿搭', '给我发一张你现在的样子',
    '发点你的照片', '看看你现在什么样', '发张你现在的照片', '来几张自拍',
    { content: '发张照片给我' }, { text: '发图看看' },
    { content: [{ type: 'text', text: '发张自拍' }] },
    { content: '发张自拍', senderType: 'user', senderId: 'user' },
    'send me a photo', 'show me your selfie', 'can I see your photo',
  ];
  for (const sample of positives) {
    assert.equal(isExplicitImageRequest(sample), true, `应识别为明确要图：${JSON.stringify(sample)}`);
  }
  const negatives = [
    '', null, undefined, '你好', '今天天气不错', '今晚吃什么', '图片里那是什么', '照片里的人在干嘛',
    '这张图怎么画', '我在看图', '发消息了吗', '能帮我写作业吗', '这个方案给我看看', '我在图书馆看书',
    '这是谁的照片？', '照片里是谁', '可以聊聊吗',
    // 裸词/普通讨论/不是对角色自拍的请求不应误判
    '照片', '自拍', '相片', '写真', '这张照片拍得真好', '我昨天整理照片', '自拍杆坏了',
    '我想学写真摄影', '你的照片真好看', '帮我拍一张合照', '帮我拍张合影', '拍张风景照',
    '给我发张风景照', '别发照片', '不要发图', '别发点照片',
    // T42 新增反例：普通讨论/夸赞/非向角色要图
    '看看你的作业', '给我看看这个方案', '今天穿搭不错', '我买了个新自拍杆',
    '照片发朋友圈了', '帮我选几张风景照', '看看你写的报告',
  ];
  for (const sample of negatives) {
    assert.equal(isExplicitImageRequest(sample), false, `不应误判为要图：${JSON.stringify(sample)}`);
  }
});

test('isExplicitImageRequest：bot/system 触发不算；mentions 非空只对目标成员生效', () => {
  for (const sample of [
    { content: '发张自拍', senderType: 'bot', senderId: 'gm-1' },
    { content: '发张照片', senderType: 'assistant', senderId: 'gm-1' },
    { content: '发张自拍', sender_type: 'bot', sender_id: 'gm-1' },
    { content: '发张自拍', role: 'system', senderId: 'system' },
    { content: '发张自拍', senderId: 'gm-1' },
    { content: '发张自拍', senderType: 'user', senderId: 'gm-1' },
  ]) {
    assert.equal(isExplicitImageRequest(sample, { member: { id: 'm1', name: '甲' } }), false, `bot/system 触发不应 explicit：${JSON.stringify(sample)}`);
  }

  const memberA = { id: 'm1', name: '甲', aliases: ['小甲'] };
  const memberB = { id: 'm2', name: '乙', aliases: ['小乙'] };
  const byId = { id: 'u1', senderType: 'user', senderId: 'user', content: '@甲 发张自拍看看', mentions: ['m1'] };
  assert.equal(isExplicitImageRequest(byId, { member: memberA }), true);
  assert.equal(isExplicitImageRequest(byId, { member: memberB }), false);
  const byAtName = { id: 'u2', senderType: 'user', senderId: 'user', content: '@乙 发张自拍', mentions: ['乙'] };
  assert.equal(isExplicitImageRequest(byAtName, { member: memberB }), true);
  assert.equal(isExplicitImageRequest(byAtName, { member: memberA }), false);
  const byMentionsOnly = { id: 'u3', senderType: 'user', senderId: 'user', content: '发张自拍', mentions: ['m2'] };
  assert.equal(isExplicitImageRequest(byMentionsOnly, { member: memberB }), true);
  assert.equal(isExplicitImageRequest(byMentionsOnly, { member: memberA }), false);
  const all = { id: 'u4', senderType: 'user', senderId: 'user', content: '@全体成员 发张自拍', mentions: ['all'] };
  assert.equal(isExplicitImageRequest(all, { member: memberA }), true);
  assert.equal(isExplicitImageRequest(all, { member: memberB }), true);

  // 策略层：两人群聊，只对 @ 目标成员 must
  const settings = { memberImageMode: 'asked' };
  const group = { id: 'g', messages: [], settings };
  const trigger = { id: 'u5', senderType: 'user', senderId: 'user', content: '@乙 发张自拍', mentions: ['m2'] };
  const policyA = resolveGroupImagePolicy({ group, member: memberA, settings, trigger, random: 1 });
  const policyB = resolveGroupImagePolicy({ group, member: memberB, settings, trigger, random: 1 });
  assert.equal(policyA.explicit, false);
  assert.equal(policyA.allow, false);
  assert.equal(policyB.explicit, true);
  assert.equal(policyB.must, true);

  // bot 触发含“照片”不算 explicit，不产生 must 级联
  const botTrigger = { id: 'b1', senderType: 'bot', senderId: 'gm-1', content: '我刚拍了张照片' };
  const policyBot = resolveGroupImagePolicy({
    group, member: memberA, settings: { memberImageMode: 'auto' }, trigger: botTrigger, random: 1,
  });
  assert.equal(policyBot.explicit, false);
  assert.equal(policyBot.must, false);
  assert.equal(policyBot.allow, false);
});

test('resolveGroupImagePolicy：off / asked / auto 明确要图与冷却/随机策略', () => {
  const member = { id: 'gm-su', name: '苏惜妍' };
  const baseGroup = { id: 'g', messages: [], settings: {} };
  const explicit = { id: 'u1', senderType: 'user', content: '发张自拍看看' };
  const plain = { id: 'u2', senderType: 'user', content: '随便聊聊' };

  const off = resolveGroupImagePolicy({
    group: baseGroup, member, settings: { memberImageMode: 'off' }, trigger: explicit, random: 0,
  });
  assert.equal(off.mode, 'off');
  assert.equal(off.allow, false);
  assert.equal(off.must, false);
  assert.equal(off.fallback, false);
  assert.equal(off.reason, 'off');
  assert.equal(off.maxPerTurn, 1);
  assert.equal(off.cooldown, 3);

  const askedPlain = resolveGroupImagePolicy({
    group: baseGroup, member, settings: { memberImageMode: 'asked' }, trigger: plain, random: 0,
  });
  assert.equal(askedPlain.allow, false);
  assert.equal(askedPlain.fallback, false);
  assert.equal(askedPlain.reason, 'asked');

  const askedExplicit = resolveGroupImagePolicy({
    group: baseGroup, member, settings: { memberImageMode: 'asked' }, trigger: explicit, random: 0.99,
  });
  assert.equal(askedExplicit.allow, true);
  assert.equal(askedExplicit.must, true);
  assert.equal(askedExplicit.fallback, true);
  assert.equal(askedExplicit.reason, 'explicit');

  // auto：无历史图片视为冷却结束；随机低于 0.35 才主动发图
  const autoAllow = resolveGroupImagePolicy({
    group: baseGroup, member, settings: {}, trigger: plain, random: 0.1,
  });
  assert.equal(autoAllow.mode, 'auto');
  assert.equal(autoAllow.cooldownElapsed, true);
  assert.equal(autoAllow.allow, true);
  assert.equal(autoAllow.must, false);
  assert.equal(autoAllow.fallback, true);
  assert.equal(autoAllow.reason, 'auto-roll');

  const autoSkip = resolveGroupImagePolicy({
    group: baseGroup, member, settings: {}, trigger: plain, random: 0.5,
  });
  assert.equal(autoSkip.allow, false);
  assert.equal(autoSkip.fallback, false);
  assert.equal(autoSkip.reason, 'skip');

  // 场景关键词提高概率：0.5 在 0.65 下命中
  const sceneAllow = resolveGroupImagePolicy({
    group: baseGroup, member, settings: {}, trigger: { content: '今天天气真好，想出门' }, random: 0.5,
  });
  assert.equal(sceneAllow.allow, true);
  assert.equal(sceneAllow.reason, 'auto-roll');

  const lastImage = { id: 'b1', senderType: 'bot', content: '图', images: ['img-1'], status: 'done' };
  const botMsg = (id, extra = {}) => ({ id, senderType: 'bot', content: '说话', status: 'done', ...extra });
  const userMsg = (id) => ({ id, senderType: 'user', senderId: 'user', content: '聊天', status: 'done' });
  // T42：冷却按群主发言轮次计算；AI 消息条数/系统/流式/失败/跳过都不计入冷却轮次。
  const cooldownGroup = {
    ...baseGroup,
    messages: [
      lastImage,
      botMsg('b2'),
      botMsg('sys1', { senderType: 'system', content: '系统' }),
      botMsg('b3', { status: 'streaming' }),
      botMsg('b4', { status: 'error' }),
      botMsg('b5', { status: 'skipped' }),
      botMsg('b6'),
      userMsg('u1'),
      botMsg('b7'),
    ],
  };
  const inCooldown = resolveGroupImagePolicy({
    group: cooldownGroup, member, settings: { memberImageCooldownTurns: 3 }, trigger: plain, random: 0,
  });
  assert.equal(inCooldown.cooldownElapsed, false);
  assert.equal(inCooldown.allow, false);
  assert.equal(inCooldown.fallback, false);
  assert.equal(inCooldown.reason, 'cooldown');
  assert.equal(inCooldown.turnsSince, 1);

  const readyGroup = {
    ...baseGroup,
    messages: [lastImage, userMsg('u1'), botMsg('b2'), userMsg('u2'), botMsg('b3'), userMsg('u3')],
  };
  const ready = resolveGroupImagePolicy({
    group: readyGroup, member, settings: { memberImageCooldownTurns: 3 }, trigger: plain, random: 0.1,
  });
  assert.equal(ready.cooldownElapsed, true);
  assert.equal(ready.turnsSince, 3);
  assert.equal(ready.allow, true);
  assert.equal(ready.reason, 'auto-roll');

  // 同一群主轮次已有图片：主动发图不再触发（每群主轮次最多 1 位成员主动发图）。
  const sameTurnGroup = { ...baseGroup, messages: [userMsg('u0'), lastImage] };
  const sameTurn = resolveGroupImagePolicy({
    group: sameTurnGroup, member, settings: { memberImageCooldownTurns: 0 }, trigger: plain, random: 0,
  });
  assert.equal(sameTurn.turnImageUsed, true);
  assert.equal(sameTurn.cooldownElapsed, true);
  assert.equal(sameTurn.allow, false);
  assert.equal(sameTurn.reason, 'turn-image-limit');

  // 明确要图不受冷却阻止
  const explicitCooldown = resolveGroupImagePolicy({
    group: cooldownGroup, member, settings: { memberImageCooldownTurns: 3 }, trigger: explicit, random: 0.99,
  });
  assert.equal(explicitCooldown.allow, true);
  assert.equal(explicitCooldown.must, true);
  assert.equal(explicitCooldown.reason, 'explicit');

  // meta.imageRequests 也算历史图片；random 支持函数
  const metaImageGroup = {
    ...baseGroup,
    messages: [
      { id: 'x1', senderType: 'bot', content: 'x', status: 'done', meta: { imageRequests: [{ prompt: 'p' }] } },
      botMsg('x2'),
    ],
  };
  const metaCooldown = resolveGroupImagePolicy({
    group: metaImageGroup, member, settings: { memberImageCooldownTurns: 2 }, trigger: plain, random: () => 0,
  });
  assert.equal(metaCooldown.cooldownElapsed, false);
  assert.equal(metaCooldown.reason, 'cooldown');

  // random:null 不应触发随机（确定性不主动发图）
  const nullRandom = resolveGroupImagePolicy({
    group: baseGroup, member, settings: {}, trigger: plain, random: null,
  });
  assert.equal(nullRandom.allow, false);
  assert.equal(nullRandom.reason, 'skip');
});

test('buildFallbackGroupImageRequest：只用当前成员外观生成英文标签兜底，不泄露他人/密钥', () => {
  const { group, state } = createFixtures();
  const member = group.members.find((item) => item.id === 'gm-su');
  const before = JSON.stringify({ group, state, member });
  const request = buildFallbackGroupImageRequest({ group, member, state, trigger: '发张自拍看看' });
  assert.equal(JSON.stringify({ group, state, member }), before, '不得修改入参');
  assert.equal(request.fallback, true);
  assert.equal(request.reason, 'fallback');
  assert.deepEqual(request.characters, ['苏惜妍']);
  assert.ok(/^[\u4e00-\u9fff]{5,12}$/.test(request.title), `title 应为 5-12 字中文：${request.title}`);
  assert.equal(/[\u3400-\u9fff]/.test(request.prompt), false, 'prompt 不应包含中文');
  for (const part of ['photorealistic', 'selfie', 'upper body', 'looking at viewer', 'natural light', 'casual', 'brown eyes', 'white blouse']) {
    assert.ok(request.prompt.toLowerCase().includes(part.toLowerCase()), `缺少标签：${part}`);
  }
  const all = JSON.stringify(request);
  for (const secret of ['violet eyes', 'dark eyes', 'sk-state-secret', '林兰馨', 'GM_SHARED_DESC', 'SU_SECRET_MARKER']) {
    assert.equal(all.includes(secret), false, `不应泄露：${secret}`);
  }
  const eating = buildFallbackGroupImageRequest({ group, member, state, trigger: '在食堂吃饭' });
  assert.match(eating.prompt, /eating/);
  assert.equal(/[\u3400-\u9fff]/.test(eating.prompt), false);
  const bare = buildFallbackGroupImageRequest({});
  assert.ok(bare.prompt.length > 0);
  assert.equal(/[\u3400-\u9fff]/.test(bare.prompt), false);
  assert.equal(bare.fallback, true);
  assert.deepEqual(bare.characters, ['成员']);
  assert.ok(/^[\u4e00-\u9fff]{5,12}$/.test(bare.title));
});

test('buildGroupImageInstruction：传入 policy 时 off 为空、允许/禁止本轮许可与代码块不算正文说明', () => {
  const baseSettings = { memberImageMode: 'auto', memberImageMaxPerTurn: 2 };
  assert.equal(buildGroupImageInstruction({
    memberName: '苏惜妍', settings: baseSettings, policy: { mode: 'off' },
  }), '');

  const denied = buildGroupImageInstruction({
    memberName: '苏惜妍',
    settings: baseSettings,
    policy: { mode: 'auto', allow: false, must: false, fallback: false, reason: 'cooldown', maxPerTurn: 2 },
  });
  assert.match(denied, /【群聊发图规则/);
  assert.match(denied, /```img/);
  assert.match(denied, /本轮不发图/);
  assert.match(denied, /冷却/);
  assert.match(denied, /本轮不要输出 ```img 代码块/);
  assert.match(denied, /代码块不算正文/);
  assert.match(denied, /最多 2 张/);
  assert.equal(denied.includes('可以主动发图'), false, '本轮被拒时不应再说可以主动发图');

  const allowed = buildGroupImageInstruction({
    memberName: '苏惜妍',
    settings: baseSettings,
    policy: { mode: 'auto', allow: true, must: false, fallback: true, reason: 'auto-roll', maxPerTurn: 2 },
  });
  assert.match(allowed, /本轮已获准主动发图（最多 2 张）/);
  assert.match(allowed, /兜底图/);
  assert.match(allowed, /代码块不算正文/);
  assert.equal(allowed.includes('本轮不要输出'), false);
  assert.equal(allowed.includes('可以主动发图'), false);
  assert.equal(/可选|若决定|不想发/.test(allowed), false, '获许可时不应写成可选');

  const must = buildGroupImageInstruction({
    memberName: '苏惜妍',
    settings: { ...baseSettings, memberImageMode: 'asked' },
    policy: { mode: 'asked', allow: true, must: true, fallback: true, reason: 'explicit', maxPerTurn: 2 },
  });
  assert.match(must, /用户这轮明确要图/);
  assert.match(must, /不要只口头答应/);
  assert.match(must, /不要只回 PASS/);
  assert.match(must, /代码块不算正文/);

  // 形状不完整的 policy（{}）不应被当成禁止；按 settings 解析并保留格式说明。
  const incomplete = buildGroupImageInstruction({
    memberName: '苏惜妍', settings: baseSettings, policy: {},
  });
  assert.match(incomplete, /【群聊发图规则/);
  assert.match(incomplete, /```img/);
  assert.ok(incomplete.includes('可以主动发图'));
  assert.equal(incomplete.includes('本轮限制'), false);
});

test('computeImageCooldown：忽略非公开与失败占位图片；queued/done 才算有效历史图片', () => {
  const member = { id: 'm1', name: '甲' };
  const plain = { id: 'u1', senderType: 'user', senderId: 'user', content: '随便聊聊' };
  const normal = (id) => ({ id, senderType: 'bot', senderId: 'm2', content: '说话', status: 'done' });
  const base = { id: 'g', messages: [] };

  const ignored = {
    ...base,
    messages: [
      { id: 'h1', senderType: 'bot', content: '图', images: ['x.png'], status: 'done', deleted: true },
      { id: 'e1', senderType: 'bot', content: '图', images: [{ status: 'error', file: '' }], status: 'done' },
      {
        id: 'e2', senderType: 'bot', content: '图', images: [{ status: 'error', file: '' }],
        status: 'done', meta: { imageRequests: [{ prompt: 'p' }] },
      },
      { id: 'p1', senderType: 'bot', content: '图', images: ['x.png'], status: 'done', meta: { private: true } },
      { id: 's1', senderType: 'bot', content: '图', images: ['x.png'], status: 'streaming' },
      normal('n1'),
      normal('n2'),
    ],
  };
  const ignoredPolicy = resolveGroupImagePolicy({
    group: ignored, member, settings: { memberImageCooldownTurns: 3 }, trigger: plain, random: 0.9,
  });
  assert.equal(ignoredPolicy.cooldownElapsed, true, '非公开/失败占位不应算已发图');
  assert.equal(ignoredPolicy.reason, 'skip');

  const validQueued = { id: 'v1', senderType: 'bot', content: '图', images: [{ status: 'queued', file: '' }], status: 'done' };
  const userTurn = (id) => ({ id, senderType: 'user', senderId: 'user', content: '聊天', status: 'done' });
  const cooling = { ...base, messages: [validQueued, normal('n1'), userTurn('u1'), normal('n2')] };
  const coolingPolicy = resolveGroupImagePolicy({
    group: cooling, member, settings: { memberImageCooldownTurns: 3 }, trigger: plain, random: 0,
  });
  assert.equal(coolingPolicy.cooldownElapsed, false);
  assert.equal(coolingPolicy.reason, 'cooldown');

  const ready = { ...base, messages: [validQueued, userTurn('u1'), normal('n1'), userTurn('u2'), normal('n2'), userTurn('u3')] };
  const readyPolicy = resolveGroupImagePolicy({
    group: ready, member, settings: { memberImageCooldownTurns: 3 }, trigger: plain, random: 0.9,
  });
  assert.equal(readyPolicy.cooldownElapsed, true);
  assert.equal(readyPolicy.reason, 'skip');
});

test('buildFallbackGroupImageRequest：非共享且无自己档案时不串用用户/其他角色外观', () => {
  const state = {
    personas: [{ id: 'p1', name: '甲角色' }],
    appearanceArchives: {
      p1: {
        characters: {
          阿振: { name: '阿振', eyes: 'dark eyes', hair: 'short black hair', clothing: 'dark hoodie', isUser: true },
          乙角色: { name: '乙角色', eyes: 'violet eyes', hair: 'long purple hair', clothing: 'red dress' },
        },
        present: ['阿振', '乙角色'],
      },
    },
    settings: { userName: '阿振', userAppearanceTags: '1boy, short black hair' },
  };
  const group = {
    id: 'g', name: '测试群', members: [{ id: 'm1', name: '甲', personaId: 'p1' }], messages: [],
  };
  const member = group.members[0];
  const request = buildFallbackGroupImageRequest({ group, member, state, trigger: '发张自拍' });
  assert.deepEqual(request.characters, ['甲']);
  const all = JSON.stringify(request);
  for (const secret of ['dark eyes', 'violet eyes', 'short black hair', 'dark hoodie', 'red dress', 'long purple hair', '阿振', '乙角色']) {
    assert.equal(all.includes(secret), false, `不应串用他人外观：${secret}`);
  }
  assert.match(request.prompt, /photorealistic/, '无画风资料时回退写实');
});

test('buildFallbackGroupImageRequest：复用 detectAvatarStyle，二次元角色不写实', () => {
  const state = {
    personas: [{
      id: 'p-anime', name: '小动漫', description: '二次元校园少女',
      appearanceTags: 'anime style, 1girl, blue eyes, twin tails',
    }],
    appearanceArchives: {},
    settings: { userName: '阿振' },
  };
  const group = { id: 'g', members: [{ id: 'm1', name: '小动漫', personaId: 'p-anime' }], messages: [] };
  const member = group.members[0];
  const request = buildFallbackGroupImageRequest({ group, member, state, trigger: '发张自拍' });
  const prompt = request.prompt.toLowerCase();
  assert.ok(prompt.includes('anime') || prompt.includes('illustration'), `应推导二次元画风：${request.prompt}`);
  assert.equal(prompt.includes('photorealistic'), false);
  assert.equal(/[\u3400-\u9fff]/.test(request.prompt), false);
});

test('isDirectImageRequest / resolveGroupImagePolicy：按钮显式要图只对目标成员 must，不连累其他成员', () => {
  const memberA = { id: 'm1', name: '甲' };
  const memberB = { id: 'm2', name: '乙' };
  const settings = { memberImageMode: 'asked' };
  const group = { id: 'g', members: [memberA, memberB], messages: [], settings };
  // 按钮生成的消息内容不含关键词，但 meta 明确标了目标成员。
  const trigger = {
    id: 'u-ask',
    senderType: 'user',
    senderId: 'user',
    content: '@乙 来一张',
    mentions: ['m2'],
    meta: { explicitImageRequest: true, askImage: true, imageTargetMemberId: 'm2' },
  };
  assert.equal(isDirectImageRequest(trigger, { member: memberB }), true);
  assert.equal(isDirectImageRequest(trigger, { member: memberA }), false);
  assert.equal(isDirectImageRequest('发张照片'), false, '纯文本不走显式标记');
  assert.equal(isExplicitImageRequest(trigger, { member: memberB }), true);
  assert.equal(isExplicitImageRequest(trigger, { member: memberA }), false);
  // 即使内容含关键词且没有 @，显式目标元数据也只对目标成员生效。
  const metaOnly = {
    id: 'u-ask-meta', senderType: 'user', senderId: 'user', content: '发张照片看看',
    meta: { explicitImageRequest: true, imageTargetMemberId: 'm2' },
  };
  assert.equal(isExplicitImageRequest(metaOnly, { member: memberB }), true);
  assert.equal(isExplicitImageRequest(metaOnly, { member: memberA }), false);
  const metaOnlyA = resolveGroupImagePolicy({ group, member: memberA, settings: { memberImageMode: 'auto' }, trigger: metaOnly, random: 0 });
  assert.equal(metaOnlyA.allow, false);
  assert.equal(metaOnlyA.reason, 'explicit-other');

  const policyA = resolveGroupImagePolicy({ group, member: memberA, settings, trigger, random: 1 });
  const policyB = resolveGroupImagePolicy({ group, member: memberB, settings, trigger, random: 1 });
  assert.equal(policyA.explicit, false);
  assert.equal(policyA.allow, false);
  assert.equal(policyA.must, false);
  assert.equal(policyA.reason, 'explicit-other');
  assert.equal(policyB.explicit, true);
  assert.equal(policyB.explicitScope, 'targeted');
  assert.equal(policyB.allow, true);
  assert.equal(policyB.must, true);
  assert.equal(policyB.reason, 'explicit');

  // auto 模式下用户只 @ 了乙：甲不应被随机主动发图连累。
  const autoPolicyA = resolveGroupImagePolicy({
    group, member: memberA, settings: { memberImageMode: 'auto' }, trigger, random: 0,
  });
  assert.equal(autoPolicyA.allow, false);
  assert.equal(autoPolicyA.reason, 'explicit-other');
  const autoPolicyB = resolveGroupImagePolicy({
    group, member: memberB, settings: { memberImageMode: 'auto' }, trigger, random: 1,
  });
  assert.equal(autoPolicyB.must, true);
  assert.equal(autoPolicyB.allow, true);

  // 未 @ 的明确要图：导演选中的第一位成员可 must；后续成员不再重复发图。
  const untargeted = { id: 'u-any', senderType: 'user', senderId: 'user', content: '发张照片' };
  const first = resolveGroupImagePolicy({ group, member: memberA, settings, trigger: untargeted, random: 1, canTakeExplicitImage: true });
  const later = resolveGroupImagePolicy({ group, member: memberB, settings, trigger: untargeted, random: 1, canTakeExplicitImage: false });
  assert.equal(first.explicitScope, 'any');
  assert.equal(first.allow, true);
  assert.equal(first.must, true);
  assert.equal(first.reason, 'explicit');
  assert.equal(later.allow, false);
  assert.equal(later.must, false);
  assert.equal(later.fallback, false);
  assert.equal(later.reason, 'explicit-claimed');

  // @全体成员仍允许多人 must。
  const allTrigger = { id: 'u-all', senderType: 'user', senderId: 'user', content: '@全体成员 发张照片', mentions: ['all'] };
  const allA = resolveGroupImagePolicy({ group, member: memberA, settings, trigger: allTrigger, random: 1, canTakeExplicitImage: false });
  const allB = resolveGroupImagePolicy({ group, member: memberB, settings, trigger: allTrigger, random: 1, canTakeExplicitImage: false });
  assert.equal(allA.explicitScope, 'all');
  assert.equal(allA.must, true);
  assert.equal(allB.must, true);
});

test('主动发图频率档位：少/正常/多映射实际概率，默认保持旧 0.35/0.65', () => {
  assert.equal(resolveAutoImageProbability({}, {}), 0.35);
  assert.equal(resolveAutoImageProbability({}, { scene: true }), 0.65);
  assert.equal(resolveAutoImageProbability({ memberImageAutoFrequency: 'low' }, {}), 0.15);
  assert.equal(resolveAutoImageProbability({ memberImageAutoFrequency: 'low' }, { scene: true }), 0.35);
  assert.equal(resolveAutoImageProbability({ memberImageAutoFrequency: 'high' }, {}), 0.6);
  assert.equal(resolveAutoImageProbability({ memberImageAutoFrequency: 'high' }, { scene: true }), 0.85);
  assert.equal(getImageAutoFrequencyProfile('bad').id, 'normal');

  const group = { id: 'g', messages: [] };
  const plain = { id: 'u1', senderType: 'user', content: '随便聊聊' };
  const member = { id: 'm1', name: '甲' };
  const lowSkip = resolveGroupImagePolicy({ group, member, settings: { memberImageAutoFrequency: 'low' }, trigger: plain, random: 0.2 });
  assert.equal(lowSkip.reason, 'skip');
  assert.equal(lowSkip.autoFrequency, 'low');
  const normalHit = resolveGroupImagePolicy({ group, member, settings: { memberImageAutoFrequency: 'normal' }, trigger: plain, random: 0.2 });
  assert.equal(normalHit.reason, 'auto-roll');
  const highScene = resolveGroupImagePolicy({ group, member, settings: { memberImageAutoFrequency: 'high' }, trigger: { content: '今天天气真好，想出门' }, random: 0.8 });
  assert.equal(highScene.reason, 'auto-roll');

  const summary = describeGroupImageSettings({ memberImageMode: 'auto', memberImageAutoFrequency: 'high', memberImageCooldownTurns: 5 });
  assert.equal(summary.modeLabel, '允许主动');
  assert.equal(summary.frequencyLabel, '多');
  assert.equal(summary.cooldown, 5);
  assert.match(summary.summary, /普通 60% \/ 场景 85%/);
  assert.equal(describeGroupImageSettings({ memberImageMode: 'off' }).summary, '发图：关闭');
  assert.equal(describeGroupImageSettings({ memberImageMode: 'asked' }).summary, '发图：仅被要求');
});

console.log(`\n${passed} 项群聊媒体/资料纯逻辑测试全部通过。`);
