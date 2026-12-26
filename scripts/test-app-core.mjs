import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILTIN_PRESETS, DEFAULT_PRESET_ID } from '../src/library.js';
import {
  DEFAULT_QUICK_PROMPTS,
  SESSION_DRAFTS_KEY,
  buildSession,
  chatErrorText,
  chatImagePolicyOption,
  defaults,
  id,
  kindLabels,
  loadStoredDrafts,
  memoryMessagesOf,
  memoryStatsOf,
  resolveChatProvider,
  resolveImageProvider,
  resolvePersona,
  MEMBER_NOTE_STORAGE_PREFIX,
  collectLegacyMemberNotes,
  clearLegacyMemberNotes,
  normalizeGroupMemberNotes,
  updateGroupMemberNote,
  mergeGroupMemberNotes,
  MAX_MEMBER_NOTE_CHARS,
  stamp,
  timeLabel,
  worldbookOptionsOf,
} from '../src/appCore.js';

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

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

test('appCore: chatErrorText 429 限流提示与普通错误透传', () => {
  assert.equal(chatErrorText(''), '');
  assert.equal(chatErrorText(null), '');
  assert.equal(chatErrorText(undefined), '');
  assert.equal(chatErrorText('网络连接失败'), '网络连接失败');
  assert.equal(chatErrorText('请求过于频繁，请稍后再试'), '请求过于频繁，请稍后再试');

  const limited = chatErrorText('HTTP 429 Too Many Requests');
  assert.match(limited, /^请求过于频繁（429 限流）：/);
  assert.match(limited, /（上游信息：HTTP 429 Too Many Requests）$/);
  assert.match(chatErrorText('rate limit exceeded'), /^请求过于频繁（429 限流）：/);
  assert.match(chatErrorText('too many requests'), /^请求过于频繁（429 限流）：/);
  assert.match(chatErrorText('429'), /^请求过于频繁（429 限流）：/);
  assert.equal(chatErrorText('错误码 4290'), '错误码 4290');

  const withUpstream = chatErrorText('429 上游信息：已给出');
  assert.match(withUpstream, /^请求过于频繁（429 限流）：/);
  assert.ok(!withUpstream.includes('（上游信息：'), '上游信息已存在时不重复附加');

  const longOut = chatErrorText('429' + 'x'.repeat(200));
  assert.ok(longOut.includes(`（上游信息：429${'x'.repeat(157)}）`), '上游信息截断到 160 字符');
  assert.ok(!longOut.includes('x'.repeat(158)));
});

test('appCore: timeLabel 今天显示时分，历史日期显示月/日', () => {
  const today = new Date();
  assert.equal(timeLabel(today), today.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }));
  assert.match(timeLabel(today), /^\d{2}:\d{2}$/);

  const past = new Date('2020-01-02T03:04:05');
  assert.equal(timeLabel(past), '1/2');
  assert.equal(timeLabel(past.toISOString()), '1/2');
  assert.equal(timeLabel('2020-01-02T03:04:05'), '1/2');
  assert.match(timeLabel(past), /^\d{1,2}\/\d{1,2}$/);
});

test('appCore: worldbookOptionsOf 世界书参数归一化', () => {
  assert.deepEqual(worldbookOptionsOf(undefined), { scanDepth: 6, recursiveScanning: false, tokenBudget: 0 });
  assert.deepEqual(worldbookOptionsOf({}), { scanDepth: 6, recursiveScanning: false, tokenBudget: 0 });
  assert.deepEqual(
    worldbookOptionsOf({ settings: { worldbookScanDepth: '100', worldbookRecursive: true, worldbookTokenBudget: '1234.6' } }),
    { scanDepth: 50, recursiveScanning: true, tokenBudget: 1235 },
  );
  assert.deepEqual(
    worldbookOptionsOf({ settings: { worldbookScanDepth: -5, worldbookRecursive: 'true', worldbookTokenBudget: -10 } }),
    { scanDepth: 1, recursiveScanning: false, tokenBudget: 0 },
  );
  assert.deepEqual(
    worldbookOptionsOf({ settings: { worldbookScanDepth: 0, worldbookTokenBudget: 0 } }),
    { scanDepth: 6, recursiveScanning: false, tokenBudget: 0 },
  );
  assert.deepEqual(
    worldbookOptionsOf({ settings: { worldbookScanDepth: 2.4 } }),
    { scanDepth: 2, recursiveScanning: false, tokenBudget: 0 },
  );
});

test('appCore: chatImagePolicyOption 配图策略映射', () => {
  const cases = [
    [undefined, { value: 'story', label: '仅剧情' }],
    [null, { value: 'story', label: '仅剧情' }],
    ['story', { value: 'story', label: '仅剧情' }],
    ['', { value: 'story', label: '仅剧情' }],
    ['off', { value: 'off', label: '关闭配图' }],
    ['0', { value: 'off', label: '关闭配图' }],
    [0, { value: 'off', label: '关闭配图' }],
    ['auto', { value: 'auto', label: '自动配图' }],
    [' auto ', { value: 'auto', label: '自动配图' }],
    ['AUTO', { value: 'story', label: '仅剧情' }],
    ['OFF', { value: 'story', label: '仅剧情' }],
    ['soft:3', { value: 'soft:3', label: '最多 3 张' }],
    ['SOFT:12', { value: 'soft:12', label: '最多 12 张' }],
    ['5', { value: '5', label: '固定 5 张' }],
    [2, { value: '2', label: '固定 2 张' }],
    ['soft:', { value: 'story', label: '仅剧情' }],
    ['soft:abc', { value: 'story', label: '仅剧情' }],
    ['weird', { value: 'story', label: '仅剧情' }],
  ];
  for (const [input, expected] of cases) {
    assert.deepEqual(chatImagePolicyOption(input), expected, `input=${JSON.stringify(input)}`);
  }
});

test('appCore: memoryMessagesOf 过滤问候/隐藏/错误/空消息并去配图块', () => {
  const imageOnly = '```img\n{"title":"图","prompt":"x"}\n```';
  const session = {
    messages: [
      { id: 'g', role: 'assistant', content: '问候', greeting: true },
      { id: 'h', role: 'assistant', content: '隐藏', hidden: true },
      { id: 'e', role: 'error', content: '429' },
      { id: 'empty', role: 'user', content: '   ' },
      { id: 'u1', role: 'user', content: '  你好  ' },
      { id: 'a1', role: 'assistant', content: '前文\n```img\n{"title":"图","prompt":"x"}\n```\n后文' },
      { id: 'a2', role: 'assistant', content: imageOnly },
      { id: 'u2', role: 'user', content: '带图\n```img\n{"title":"图","prompt":"x"}\n```' },
    ],
  };
  const list = memoryMessagesOf(session);
  assert.deepEqual(list.map((m) => m.id), ['u1', 'a1', 'a2', 'u2']);
  assert.deepEqual(list.map((m) => m.role), ['user', 'assistant', 'assistant', 'user']);
  assert.deepEqual(list.map((m) => m.content), ['你好', '前文\n\n后文', imageOnly, '带图']);
  assert.deepEqual(memoryMessagesOf(null), []);
  assert.deepEqual(memoryMessagesOf({}), []);
  assert.deepEqual(memoryMessagesOf({ messages: [] }), []);
});

test('appCore: memoryStatsOf 短记忆窗口与可总结消息', () => {
  const msg = (n) => ({ id: `m${n}`, role: n % 2 ? 'user' : 'assistant', content: `消息 ${n}` });
  const session = (messages, summarizedUntilId = '') => ({ messages, memory: { summarizedUntilId } });
  const six = [1, 2, 3, 4, 5, 6].map(msg);

  const a = memoryStatsOf(session(six, 'm1'), { shortMemoryCount: 4 });
  assert.equal(a.total, 6);
  assert.equal(a.shortCount, 4);
  assert.equal(a.cutoff, 2);
  assert.equal(a.summarizedIndex, 0);
  assert.deepEqual(a.list.map((m) => m.id), ['m1', 'm2', 'm3', 'm4', 'm5', 'm6']);
  assert.deepEqual(a.eligible.map((m) => m.id), ['m2']);

  const b = memoryStatsOf(session(six), { shortMemoryCount: 4 });
  assert.equal(b.summarizedIndex, -1);
  assert.deepEqual(b.eligible.map((m) => m.id), ['m1', 'm2']);

  const c = memoryStatsOf(session(six, 'm4'), { shortMemoryCount: 4 });
  assert.equal(c.summarizedIndex, 3);
  assert.deepEqual(c.eligible, []);

  const d = memoryStatsOf(session(six, 'nope'), { shortMemoryCount: 4 });
  assert.equal(d.summarizedIndex, -1);
  assert.deepEqual(d.eligible.map((m) => m.id), ['m1', 'm2']);

  const low = memoryStatsOf(session(six), { shortMemoryCount: 1 });
  assert.equal(low.shortCount, 4);
  assert.equal(low.cutoff, 2);
  assert.equal(memoryStatsOf(session(six), null).shortCount, 50);
  assert.equal(memoryStatsOf(session(six), { shortMemoryCount: 0 }).shortCount, 50);
  assert.equal(memoryStatsOf(session(six), { shortMemoryCount: '10' }).shortCount, 10);

  const many = Array.from({ length: 210 }, (_, i) => msg(i + 1));
  const high = memoryStatsOf(session(many), { shortMemoryCount: 999 });
  assert.equal(high.shortCount, 200);
  assert.equal(high.cutoff, 10);
  assert.equal(high.total, 210);
  assert.equal(high.eligible.length, 10);
  assert.equal(high.eligible[0].id, 'm1');
  assert.equal(high.eligible[9].id, 'm10');

  // 与 memoryMessagesOf 一致：问候/隐藏/错误/空消息不参与统计
  const mixed = memoryStatsOf(session([
    { id: 'g', role: 'assistant', content: '问候', greeting: true },
    { id: 'h', role: 'user', content: '隐藏', hidden: true },
    { id: 'e', role: 'error', content: '429' },
    { id: 'x', role: 'user', content: ' ' },
    ...six,
  ], 'm1'), { shortMemoryCount: 4 });
  assert.equal(mixed.total, 6);
  assert.equal(mixed.summarizedIndex, 0);
  assert.deepEqual(mixed.eligible.map((m) => m.id), ['m2']);
});

test('appCore: resolveChatProvider 会话绑定优先，其次全局激活', () => {
  const state = {
    providers: [
      { id: 'chat-a', type: 'chat', name: 'A' },
      { id: 'img-a', type: 'image', name: 'IMG' },
      { id: 'chat-b', type: 'chat', name: 'B' },
      { id: 'img-b', type: 'image', name: 'IMG2' },
    ],
    settings: { activeProviderId: 'chat-b', activeImageProviderId: 'img-b' },
  };
  assert.equal(resolveChatProvider(state, { providerId: 'chat-a' }).id, 'chat-a');
  assert.equal(resolveChatProvider(state, { providerId: 'img-a' }).id, 'chat-b');
  assert.equal(resolveChatProvider(state, { providerId: 'missing' }).id, 'chat-b');
  assert.equal(resolveChatProvider(state, null).id, 'chat-b');
  assert.equal(resolveChatProvider(state, {}).id, 'chat-b');
  assert.equal(resolveChatProvider(state, { providerId: 'chat-b' }).id, 'chat-b');

  const noChat = { providers: [{ id: 'img-a', type: 'image' }], settings: { activeProviderId: 'chat-b', activeImageProviderId: 'img-a' } };
  assert.equal(resolveChatProvider(noChat, null), null);
  assert.equal(resolveChatProvider({ providers: [], settings: {} }, null), null);
});

test('appCore: resolveImageProvider 激活优先并回退首个生图接口', () => {
  const state = {
    providers: [
      { id: 'chat-a', type: 'chat' },
      { id: 'img-a', type: 'image' },
      { id: 'img-b', type: 'image' },
    ],
    settings: { activeProviderId: 'chat-a', activeImageProviderId: 'img-b' },
  };
  assert.equal(resolveImageProvider(state).id, 'img-b');
  assert.equal(resolveImageProvider({ ...state, settings: { ...state.settings, activeImageProviderId: 'missing' } }).id, 'img-a');
  assert.equal(resolveImageProvider({ ...state, settings: { ...state.settings, activeImageProviderId: 'chat-a' } }).id, 'img-a');
  assert.equal(resolveImageProvider({ providers: [{ id: 'chat-a', type: 'chat' }], settings: { activeImageProviderId: 'img-b' } }), null);
  assert.equal(resolveImageProvider({ providers: [], settings: {} }), null);
});

test('appCore: resolvePersona 会话角色优先并回退首个角色', () => {
  const p1 = { id: 'p1', name: '一' };
  const p2 = { id: 'p2', name: '二' };
  const state = { personas: [p1, p2] };
  assert.equal(resolvePersona(state, { personaId: 'p2' }), p2);
  assert.equal(resolvePersona(state, { personaId: 'missing' }), p1);
  assert.equal(resolvePersona(state, null), p1);
  assert.equal(resolvePersona(state, {}), p1);
  assert.equal(resolvePersona({ personas: [] }, { personaId: 'p1' }), null);
  assert.equal(resolvePersona({ personas: [] }, null), null);
});

test('appCore: buildSession 新会话结构与开场白', () => {
  const persona = {
    id: 'p1', name: '林夏', color: '#337f74', avatar: 'data:image/png;base64,small',
    greetings: ['你好 {{user}}，我是 {{char}}。', '第二开场白'],
  };
  const session = buildSession([persona], 'p1', 0, '小明', 'preset-custom');
  assert.equal(typeof session.id, 'string');
  assert.ok(session.id.length > 0);
  assert.equal(session.title, '新对话');
  assert.equal(session.personaId, 'p1');
  assert.equal(session.providerId, '');
  assert.equal(session.model, '');
  assert.equal(session.presetId, 'preset-custom');
  assert.equal(session.temperature, null);
  assert.equal(session.maxTokens, null);
  assert.equal(session.pinned, false);
  assert.equal(session.favorite, false);
  assert.equal(session.folder, '');
  assert.deepEqual(session.tags, []);
  assert.deepEqual(session.memory, { summary: '', summarizedUntilId: '', summarizedAt: '', enabled: true, facts: [] });
  assert.equal(session.background, null);
  assert.match(session.createdAt, ISO_RE);
  assert.match(session.updatedAt, ISO_RE);
  assert.equal(session.messages.length, 1);

  const [greeting] = session.messages;
  assert.equal(typeof greeting.id, 'string');
  assert.ok(greeting.id.length > 0);
  assert.equal(greeting.role, 'assistant');
  assert.equal(greeting.greeting, true);
  assert.equal(greeting.content, '你好 小明，我是 林夏。');
  assert.equal(greeting.personaId, 'p1');
  assert.equal(greeting.personaName, '林夏');
  assert.equal(greeting.personaAvatar, 'data:image/png;base64,small');
  assert.equal(greeting.personaColor, '#337f74');
  assert.match(greeting.createdAt, ISO_RE);
});

test('appCore: buildSession 默认参数、角色回退与无开场白', () => {
  const persona = { id: 'p1', name: '林夏', greetings: ['第一条 {{user}}', '第二条'] };

  const fallback = buildSession([persona], 'not-exist');
  assert.equal(fallback.personaId, 'p1');
  assert.equal(fallback.presetId, DEFAULT_PRESET_ID);
  assert.equal(fallback.messages[0].content, '第一条 你');
  assert.equal(buildSession([persona], 'p1', 0, '小明').messages[0].content, '第一条 小明');

  assert.equal(buildSession([persona], 'p1', 1).messages[0].content, '第二条');
  assert.equal(buildSession([persona], 'p1', 99).messages[0].content, '第一条 你');
  assert.equal(buildSession([persona], 'p1', 0, '小明', '').presetId, DEFAULT_PRESET_ID);
  assert.equal(buildSession([persona], 'p1', 0, '小明', 'preset-x').presetId, 'preset-x');

  const noGreeting = buildSession([{ id: 'p2', name: '无开场' }], 'p2');
  assert.deepEqual(noGreeting.messages, []);
  assert.equal(noGreeting.personaId, 'p2');

  const bigAvatar = 'data:image/png;base64,' + 'a'.repeat(50001);
  const bigSession = buildSession([{ id: 'p3', name: '大头像', avatar: bigAvatar, greetings: ['嗨'] }], 'p3');
  assert.equal(bigSession.messages.length, 1);
  assert.equal('personaAvatar' in bigSession.messages[0], false, '过大的 dataURL 头像不写入消息快照');

  const empty = buildSession([], 'x');
  assert.equal(empty.personaId, '');
  assert.deepEqual(empty.messages, []);
});

test('appCore: defaults 与 DEFAULT_QUICK_PROMPTS 默认状态', () => {
  assert.deepEqual(DEFAULT_QUICK_PROMPTS, ['继续推进剧情', '回顾一下前情', '切换到一个新场景', '写一段角色的内心独白', '总结当前章节']);
  assert.equal(defaults.settings.quickPrompts, DEFAULT_QUICK_PROMPTS);
  assert.deepEqual(defaults.settings.quickPrompts, DEFAULT_QUICK_PROMPTS);
  assert.equal(defaults.settings.defaultPresetId, DEFAULT_PRESET_ID);
  assert.equal(defaults.presets.length, BUILTIN_PRESETS.length);
  assert.equal(defaults.presets[0].id, DEFAULT_PRESET_ID);

  for (const key of ['providers', 'personas', 'sessions', 'groupChats', 'groupPrivateChats', 'images', 'workflows', 'imageTasks', 'imagePresets', 'worldBooks', 'memories', 'regexRules']) {
    assert.deepEqual(defaults[key], [], `${key} 默认为空数组`);
  }
  // T34：角色外观档案按 personaId 保存，默认空对象
  assert.deepEqual(defaults.appearanceArchives, {});
  assert.deepEqual(defaults.groupChats, []);
  // 群聊小手机：私聊/密语线程默认空数组
  assert.deepEqual(defaults.groupPrivateChats, []);
  assert.deepEqual(defaults.groupMemberNotes, {});
  assert.equal(defaults.lastSessionId, '');

  assert.equal(defaults.settings.activeProviderId, '');
  assert.equal(defaults.settings.activeImageProviderId, '');
  assert.equal(defaults.settings.activeWorkflowId, '');
  assert.equal(defaults.settings.temperature, 0.7);
  assert.equal(defaults.settings.maxTokens, 2048);
  assert.equal(defaults.settings.ttsRate, 1);
  assert.equal(defaults.settings.autoSpeak, false);
  assert.equal(defaults.settings.zoom, 1.15);
  assert.equal(defaults.settings.userName, '你');
  assert.equal(defaults.settings.userColor, '#c8795b');
  assert.equal(defaults.settings.userDescription, '');
  assert.equal(defaults.settings.userAppearanceTags, '');
  assert.equal(defaults.settings.defaultImageSize, '768x1360');
  assert.equal(defaults.settings.chatImageCount, 'story');
  assert.equal(defaults.settings.memoryEnabled, true);
  assert.equal(defaults.settings.shortMemoryCount, 50);
  assert.equal(defaults.settings.memoryInterval, 20);
  assert.equal(defaults.settings.memoryProviderId, '');
  assert.equal(defaults.settings.theme, 'paper');
  assert.equal(defaults.settings.disclaimerAccepted, false);
  assert.equal(defaults.settings.imagePromptConfirm, false);
  assert.equal(defaults.settings.imagePromptMode, 'tags');
  assert.equal(defaults.settings.imageRuleSource, 'worldbook');
  assert.equal(defaults.settings.imageUpscaleEnabled, true);
  assert.equal(defaults.settings.worldbookScanDepth, 6);
  assert.equal(defaults.settings.worldbookRecursive, false);
  assert.equal(defaults.settings.worldbookTokenBudget, 0);
  assert.equal(defaults.settings.imageStudioSize, '768x1360');
  assert.equal(defaults.settings.imageStudioKeepSize, false);
  assert.equal(defaults.settings.renderHtmlBlocks, true);
  assert.deepEqual(defaults.settings.workflowLastUsed, {});
  assert.deepEqual(defaults.settings.recentImagePresets, []);
  assert.deepEqual(defaults.settings.recentPrompts, []);
  assert.deepEqual(defaults.settings.promptSnippets, []);
  assert.equal(defaults.settings.lastImageSeed, 0);
});

test('appCore: kindLabels 接口类型文案', () => {
  assert.deepEqual(kindLabels, {
    openai: 'OpenAI 兼容',
    anthropic: 'Anthropic',
    gemini: 'Google Gemini',
    ollama: 'Ollama 本地',
    'openai-image': 'OpenAI 兼容生图',
    'gemini-image': 'Gemini 生图',
    nai: 'NovelAI (NAI)',
    comfyui: 'ComfyUI',
    'sd-webui': 'SD WebUI',
    'custom-image': '自定义生图',
  });
});

test('appCore: id / stamp 生成可用标识与 ISO 时间', () => {
  const a = id();
  const b = id();
  assert.equal(typeof a, 'string');
  assert.ok(a.length > 0);
  assert.notEqual(a, b);

  const value = stamp();
  assert.match(value, ISO_RE);
  assert.equal(new Date(value).toISOString(), value);
});

test('appCore: loadStoredDrafts 草稿读取与容错', () => {
  const hadLocalStorage = Object.prototype.hasOwnProperty.call(globalThis, 'localStorage');
  const original = globalThis.localStorage;
  const withStorage = (getItem) => { globalThis.localStorage = { getItem }; };
  try {
    let seenKey = '';
    withStorage((key) => {
      seenKey = key;
      return JSON.stringify({
        s1: { text: '草稿一', attachments: [{ name: 'a.png' }] },
        s2: { text: '只有文字' },
        s3: { text: '', attachments: [{ name: 'b.png' }] },
        s4: { text: '', attachments: [] },
        s5: null,
        s6: { text: 123, attachments: 'bad' },
        s7: { attachments: [{ name: 'c.png' }] },
        '': { text: '空 key' },
      });
    });
    const map = loadStoredDrafts();
    assert.equal(seenKey, SESSION_DRAFTS_KEY);
    assert.deepEqual([...map.keys()], ['s1', 's2', 's3', 's7']);
    assert.deepEqual(map.get('s1'), { text: '草稿一', attachments: [{ name: 'a.png' }] });
    assert.deepEqual(map.get('s2'), { text: '只有文字', attachments: [] });
    assert.deepEqual(map.get('s3'), { text: '', attachments: [{ name: 'b.png' }] });
    assert.deepEqual(map.get('s7'), { text: '', attachments: [{ name: 'c.png' }] });

    withStorage(() => '');
    assert.equal(loadStoredDrafts().size, 0);
    withStorage(() => 'null');
    assert.equal(loadStoredDrafts().size, 0);
    withStorage(() => '[]');
    assert.equal(loadStoredDrafts().size, 0);
    withStorage(() => '{broken');
    assert.equal(loadStoredDrafts().size, 0);
    withStorage(() => { throw new Error('storage disabled'); });
    assert.equal(loadStoredDrafts().size, 0);
  } finally {
    if (hadLocalStorage) globalThis.localStorage = original;
    else delete globalThis.localStorage;
  }
});

test('appCore: 正则 HTML 开关与预设「设为默认」菜单接入检查', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const read = (relativePath) => fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
  const library = read('src/library.jsx');
  const settings = read('src/settings.jsx');
  const app = read('src/App.jsx');
  const markdown = read('src/markdown.jsx');
  const groupChat = read('src/GroupChat.jsx');
  const drawer = read('src/GroupMemberDrawer.jsx');

  // 预设列表每行「…」菜单新增「设为默认」，已是当前默认时禁用并显示「当前默认」。
  assert.ok(library.includes('isPresets &&'));
  assert.ok(library.includes('设为默认'));
  assert.ok(library.includes('当前默认'));
  assert.ok(library.includes('onSetActivePreset?.(menuItem.id)'));
  assert.ok(library.includes('disabled={activePresetId === menuItem.id}'));

  // 正则设置里提供可编辑的 HTML 渲染开关，默认开启，并直接写回 settings。
  assert.ok(settings.includes('renderHtmlBlocks'));
  assert.ok(settings.includes("onUpdateSettings?.({ renderHtmlBlocks: event.target.checked })"));
  assert.ok(settings.includes('渲染 html 代码块（默认开启）'));
  assert.ok(app.includes('next.settings.renderHtmlBlocks = next.settings.renderHtmlBlocks !== false'));
  assert.ok(app.includes('renderHtml={state.settings.renderHtmlBlocks !== false && !message.streaming}'));

  // 群聊/小手机私聊也遵循同一开关，流式期间仍按代码块显示。
  assert.ok(groupChat.includes('renderHtml={settings.renderHtmlBlocks !== false && !streaming}'));
  assert.ok(drawer.includes('renderHtml={state?.settings?.renderHtmlBlocks !== false && !streaming}'));

  // markdown 支持按 html 代码块渲染；内容/开关变化时从原始 HTML 重建 DOM。
  assert.ok(markdown.includes('export function Markdown({ content, renderHtml = true, htmlContext = null })'));
  assert.ok(markdown.includes('/^(html|htm)$/i.test(lang)'));
  assert.ok(markdown.includes('root.innerHTML = html;'));
});

test('T37 首启三步向导接入与 ComfyUI/数据目录移出首屏（源码检查）', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const read = (relativePath) => fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
  const setup = read('src/FirstRunSetup.jsx');
  const app = read('src/App.jsx');
  const css = read('src/firstRun.css');
  const start = read('src/CharacterStartScreen.jsx');

  // 首启三步：连接聊天模型（含无 API Key 帮助、真实极短测试、下一步：选角色）、选角色、第一句话入口
  assert.ok(setup.includes('三步开始聊天'));
  assert.ok(setup.includes('连接聊天模型'));
  assert.ok(setup.includes('没有 API Key？'));
  assert.ok(setup.includes('下一步：选角色'));
  assert.ok(setup.includes('completeChat'));
  assert.ok(setup.includes('friendlyProviderTestError'));
  assert.ok(setup.includes('用示例角色开始'));
  assert.ok(setup.includes('导入角色卡'));
  assert.ok(setup.includes('新建角色'));
  assert.ok(setup.includes('先看看 / 跳过'));
  assert.ok(setup.includes('只聊天不需要 ComfyUI'));

  // 首启首屏不再做数据目录 / ComfyUI 检测 / 导入工作流
  assert.equal(setup.includes('dataDirectoryInfo'), false);
  assert.equal(setup.includes('detectComfyUI'), false);
  assert.equal(setup.includes('ComfyUI 本地'), false);
  assert.equal(setup.includes('onOpenWorkflows'), false);
  // 旧右下角固定卡片不再遮挡输入区，改为全屏向导遮罩
  assert.equal(css.includes('.first-run-card'), false);
  assert.ok(css.includes('.first-run-backdrop'));
  assert.ok(css.includes('.first-run-wizard'));

  // App：免责声明之后显示；跳过/完成写 firstRunDone；第 3 步提示与成功卡片；打开设置后不残留
  assert.ok(app.includes('needsFirstRunSetup(next.settings, next.providers)'));
  assert.ok(app.includes('firstRunOpen && state.settings?.disclaimerAccepted === true'));
  assert.ok(app.includes('completeFirstRunChat();'));
  assert.ok(app.includes('firstRunChatActive'));
  assert.ok(app.includes('firstRunSuccess'));
  assert.ok(app.includes('试试图片创作') && app.includes('试试群聊') && app.includes('导入自己的角色'));
  assert.equal(app.includes('handleFirstRunComfyDetected'), false);
  assert.equal(app.includes('handleFirstRunCustomUrl'), false);

  // 起始页提供本地示例角色，跳过向导后不卡在空白
  assert.ok(start.includes('SAMPLE_CHARACTERS'));
  assert.ok(start.includes('先用示例角色开始'));
});

test('T41 appCore: 成员便签归一化/更新/合并再导出 + 旧 localStorage 一次性迁移', () => {
  assert.equal(MAX_MEMBER_NOTE_CHARS, 2000);
  assert.deepEqual(normalizeGroupMemberNotes({ 'g1': { 'm1': '备注' } }), { g1: { m1: '备注' } });
  assert.deepEqual(updateGroupMemberNote({}, 'g1', 'm1', '备注'), { g1: { m1: '备注' } });
  assert.deepEqual(mergeGroupMemberNotes({ g1: { m1: 'state' } }, { g1: { m1: 'old', m2: 'legacy' } }), { g1: { m1: 'state', m2: 'legacy' } });

  const store = new Map([
    [`${MEMBER_NOTE_STORAGE_PREFIX}:g1:m1`, '旧备注一'],
    [`${MEMBER_NOTE_STORAGE_PREFIX}:${encodeURIComponent('群 2')}:${encodeURIComponent('成员/2')}`, '旧备注二'],
    [`${MEMBER_NOTE_STORAGE_PREFIX}:g1:m2`, '   '],
    [`${MEMBER_NOTE_STORAGE_PREFIX}:g1:bad`, ''],
    [`${MEMBER_NOTE_STORAGE_PREFIX}:broken`, 'x'],
    ['mingle:other:key', 'keep'],
  ]);
  const storage = {
    get length() { return store.size; },
    key(index) { return [...store.keys()][index] ?? null; },
    getItem(key) { return store.has(key) ? store.get(key) : null; },
    removeItem(key) { store.delete(key); },
  };
  const collected = collectLegacyMemberNotes(storage);
  assert.deepEqual(collected.notes, {
    g1: { m1: '旧备注一' },
    '群 2': { '成员/2': '旧备注二' },
  });
  assert.equal(collected.keys.length, 2);
  assert.equal(collectLegacyMemberNotes(null).keys.length, 0);
  assert.equal(collectLegacyMemberNotes({ length: 0, key: () => null, getItem: () => null }).keys.length, 0);
  assert.equal(clearLegacyMemberNotes(storage, [...collected.keys, 'mingle:other:key']), 2);
  assert.equal(store.has('mingle:other:key'), true, '非便签 key 不被删除');
  assert.equal(store.size, 4, '旧便签 key 已清除，空白备注/非法 key 保留未动');
  // 迁移写入 state 后不会再从旧缓存回填；源检查 App 接入。
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const app = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');
  const groupChat = fs.readFileSync(path.join(repoRoot, 'src/GroupChat.jsx'), 'utf8');
  const drawer = fs.readFileSync(path.join(repoRoot, 'src/GroupMemberDrawer.jsx'), 'utf8');
  assert.ok(app.includes('next.groupMemberNotes = normalizeGroupMemberNotes(saved.groupMemberNotes)'));
  assert.ok(app.includes('collectLegacyMemberNotes(window.localStorage)'));
  assert.ok(app.includes('clearLegacyMemberNotes(window.localStorage, pendingLegacyNoteKeysRef.current)'));
  assert.ok(app.includes('handleSaveGroupMemberNote'));
  assert.ok(app.includes('onSaveMemberNote={handleSaveGroupMemberNote}'));
  assert.ok(groupChat.includes('onSaveMemberNote'));
  assert.ok(drawer.includes('onSaveMemberNote'));
  assert.ok(drawer.includes('gmd-note-error'));
  assert.ok(drawer.includes('不在备份/迁移中'));
});

test('T40 生图规则单一真相：来源选择器/失效灰显/真实分支预览/冲突提示源码检查', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const read = (relativePath) => fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
  const settings = read('src/settings.jsx');
  const settingsCss = read('src/settings.css');
  const app = read('src/App.jsx');
  const imageRule = read('src/imageRule.js');
  const appCore = read('src/appCore.js');
  const chatImages = read('src/chatImages.js');

  // 1) 来源选择器 + 默认/保存/加载归一化兼容（worldbook 默认）
  assert.ok(settings.includes('聊天配图的出图规则来源'));
  assert.ok(settings.includes('世界书优先') && settings.includes('软件规则'));
  assert.ok(settings.includes('role="radiogroup"') && settings.includes('name="image-rule-source"'));
  assert.ok(settings.includes('value="worldbook"') && settings.includes('value="software"'));
  assert.ok(settings.includes('normalizeImageRuleSource(settings.imageRuleSource)'));
  assert.ok(settings.includes('const imageRuleSource = normalizeImageRuleSource(ruleSource)'));
  assert.ok(settings.includes('ruleSource !== savedImageRuleSource'));
  assert.ok(settings.includes('imageRuleSource,'));
  assert.ok(app.includes('next.settings.imageRuleSource = normalizeImageRuleSource(next.settings.imageRuleSource)'));
  assert.ok(imageRule.includes('export function normalizeImageRuleSource(value)'));
  assert.ok(appCore.includes('export { IMAGE_RULE_SOURCES, normalizeImageRuleSource };'));

  // 2) 当前模式说明 + 无效旧规则区灰显/折叠/禁用，切到 software 才可编辑
  assert.ok(settings.includes('当前生效：世界书优先（旧 AI 出图规则不生效）'));
  assert.ok(settings.includes('当前生效：软件规则（使用下方 AI 出图规则与剧情阶段规则）'));
  assert.ok(settings.includes('st-rule-inactive'));
  assert.ok(settings.includes('st-rule-off-badge'));
  assert.ok(settings.includes('disabled={ruleSourceIsWorldbook}'));
  assert.ok(settings.includes('open={!ruleSourceIsWorldbook}'));
  assert.ok(settings.includes('当前模式：{ruleSourceLabel}'));

  // 3) 预览按真实 imageRuleSource 分支生成主指令与补图指令，不再固定预览 software
  assert.ok(settings.includes('buildImageRulePreview(effectiveCount, rulePreviewOptions)'));
  assert.ok(settings.includes('imageRuleSource: ruleSource'));
  assert.ok(settings.includes('rulePreviewText') && settings.includes('rulePreviewFillText'));
  assert.ok(chatImages.includes('export function buildImageRulePreview'));
  assert.ok(chatImages.includes('buildImageFillInstruction({ missing: 1, expected: 0, actual: 0, styleExamples: [], ...shared })'));
  assert.equal(settings.includes('buildImageInstruction(effectiveCount, {'), false, '设置页旧预览入口已替换为统一分支 helper');

  // 4) 启用世界书冲突检测：调用、提示文案与一键切换软件规则
  assert.ok(settings.includes('detectWorldbookImageRuleConflicts(state?.worldBooks'));
  assert.ok(settings.includes('st-rule-conflict'));
  assert.ok(settings.includes('worldbookConflicts.suggestion'));
  assert.ok(settings.includes("setRuleSource('software')"));
  assert.ok(imageRule.includes('当前世界书可能使用旧格式，建议切换到软件规则或适配世界书'));

  // 5) 样式与 T39 预检保留
  for (const cls of ['.st-rule-source', '.st-rule-source-options', '.st-rule-source-option.on', '.st-rule-inactive', '.st-rule-conflict', '.st-rule-preview-panel', '.st-rule-off-badge']) {
    assert.ok(settingsCss.includes(cls), `settings.css 缺少 ${cls}`);
  }
  assert.ok(settingsCss.includes('.token-precheck'));
  assert.ok(settings.includes('renderHtmlBlocks'));
});

console.log(`\n${passed} app-core tests passed.`);
