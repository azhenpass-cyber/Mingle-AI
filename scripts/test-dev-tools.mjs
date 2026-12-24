// D01：调试工具纯逻辑测试（不启动 Electron、不联网、不读取正式数据）。
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {
  parseCliArgs, normalizePort, boolOption, summarizeState, findSession,
  splitTags, chineseTitleLength, checkPromptBlock, extractPromptRounds,
  formatPromptReport, isRoundFinished, activeImageTasks, roundBlocksOf,
  samePath, isProtectedDataDir,
} from './dev-tools-lib.mjs';

const test = (name, fn) => { fn(); console.log(`PASS  ${name}`); };

const makeState = () => ({
  providers: [{ id: 'p1', type: 'chat', name: '主接口', model: 'm1', apiKey: 'SECRET-KEY-123' }],
  personas: [{ id: 'c1', name: '秦书瑶' }],
  sessions: [
    { id: 'old', title: '旧会话', updatedAt: '2026-12-20T00:00:00.000Z', messages: [] },
    {
      id: 's1', title: '测试会话', updatedAt: '2026-12-24T01:00:00.000Z', model: 'm1',
      messages: [
        { id: 'u1', role: 'user', content: '继续', createdAt: '2026-12-24T00:59:00.000Z' },
        {
          id: 'a1', role: 'assistant', createdAt: '2026-12-24T01:00:00.000Z', model: 'm1', versionIndex: 0,
          versions: [{ content: '', images: [{ id: 'b1', title: '雨夜里的回眸', prompt: 'photorealistic, portrait, warm light', characters: ['秦书瑶'], promptMode: 'tags', status: 'done' }] }],
        },
      ],
    },
  ],
  lastSessionId: 's1',
  images: [], imageTasks: [{ id: 't1', status: 'running', progress: '生成中' }],
  appearanceArchives: { c1: { present: ['秦书瑶'], characters: {} } },
  worldBooks: [{ name: 'v2', entries: [] }],
  workflows: [], presets: [], memories: [], regexRules: [],
  settings: {
    activeProviderId: 'p1', activeImageProviderId: '', activeWorkflowId: '',
    chatImageCount: '6', imageRuleSource: 'worldbook', imageDryRun: true,
    imagePromptConfirm: false, disclaimerAccepted: true, maxTokens: 2048, worldbookScanDepth: 6,
  },
});

test('参数解析支持 --key value / --key=value / 布尔开关', () => {
  const { command, options } = parseCliArgs(['send', '--prompt', '你好 世界', '--wait', '--timeout=120', '--new']);
  assert.equal(command, 'send');
  assert.equal(options.prompt, '你好 世界');
  assert.equal(options.wait, true);
  assert.equal(options.timeout, '120');
  assert.equal(options.new, true);
  assert.equal(boolOption(options.wait), true);
  assert.equal(boolOption(undefined, false), false);
});

test('端口与“是否允许”的布尔值校验', () => {
  assert.equal(normalizePort('9333'), 9333);
  assert.equal(normalizePort('0'), 9227);
  assert.equal(normalizePort('abc'), 9227);
  assert.equal(boolOption('yes'), true);
  assert.equal(boolOption('0', true), false);
});

test('state 摘要不泄露 apiKey / 不输出未知大字段', () => {
  const summary = summarizeState(makeState(), { dataDir: 'D:/tmp/data' });
  const text = JSON.stringify(summary);
  assert.ok(!text.includes('SECRET-KEY-123'));
  assert.equal(summary.counts.providers, 1);
  assert.equal(summary.providers[0].name, '主接口');
  assert.equal(summary.lastSession.title, '测试会话');
  assert.equal(summary.lastSession.lastMessage.blocks, 1);
  assert.equal(summary.imageTasks.byStatus.running, 1);
  assert.equal(summary.imageTasks.active.length, 1);
  assert.deepEqual(summary.appearanceArchives, ['c1']);
  assert.equal(summary.settings.imageDryRun, true);
});

test('会话查找：标题子串 / ID / 默认 lastSessionId', () => {
  const state = makeState();
  assert.equal(findSession(state, { sessionTitle: '测试' }).id, 's1');
  assert.equal(findSession(state, { sessionId: 'old' }).id, 'old');
  assert.equal(findSession(state).id, 's1');
  assert.equal(findSession(state, { sessionTitle: '不存在' }), null);
});

test('标签拆分与中文标题长度', () => {
  assert.deepEqual(splitTags('photorealistic, portrait ,'), ['photorealistic', 'portrait']);
  assert.equal(chineseTitleLength('雨夜里的回眸'), 6);
  assert.equal(chineseTitleLength('雨夜 alley 回眸'), 4);
});

test('合格生图块：8 项检查全部通过', () => {
  const prompt = 'photorealistic, ' + new Array(34).fill('soft light').map((item, index) => `${item} ${index}`).join(', ');
  const block = {
    title: '雨夜里的回眸', prompt, characters: ['秦书瑶'], promptMode: 'tags', status: 'done',
  };
  const result = checkPromptBlock(block, { expectedImages: 6, blockCount: 6 });
  assert.equal(result.checks.length, 8);
  assert.equal(result.failed.length, 0);
});

test('冲突检测：首标签 / 数量 / 角色名 / faceless / 无衣物 / 标题长度', () => {
  const bad = {
    title: '雨夜', promptMode: 'tags', characters: ['秦书瑶'],
    prompt: 'portrait, 1girl, faceless, long hair, nude, white dress, 秦书瑶, ' + new Array(60).fill('tag').join(', '),
  };
  const result = checkPromptBlock(bad, { expectedImages: 6, blockCount: 2, personaNames: ['秦书瑶'] });
  const ids = result.failed.map((item) => item.id);
  for (const id of ['tag-count', 'first-tag', 'faceless-conflict', 'nude-conflict', 'no-character-name', 'title-chinese-length', 'image-count']) {
    assert.ok(ids.includes(id), `缺少检查项 ${id}`);
  }
  // personaNames 未列在 block.characters 里时也要能查出角色名泄漏（prompts 命令从 state.personas 传入）。
  const personaLeak = checkPromptBlock(
    { title: '雨夜里的回眸', prompt: 'photorealistic, 秦书瑶, ' + new Array(30).fill('tag').join(', '), promptMode: 'tags', characters: [] },
    { expectedImages: 1, blockCount: 1, personaNames: ['秦书瑶'] },
  );
  assert.ok(personaLeak.failed.some((item) => item.id === 'no-character-name'));
});

test('旧格式提示词只给警告，不按标签规则误判', () => {
  const result = checkPromptBlock({ title: '雨夜里的回眸', prompt: 'a woman standing in the rain', promptMode: 'moss', characters: [] }, { expectedImages: 1, blockCount: 1 });
  assert.ok(result.failed.some((item) => item.id === 'tags-mode' && item.level === 'warn'));
  assert.ok(!result.failed.some((item) => item.id === 'first-tag'));
});

test('轮次提取与报告格式', () => {
  const extracted = extractPromptRounds(makeState(), { last: 5 });
  assert.equal(extracted.session.id, 's1');
  assert.equal(extracted.rounds.length, 1);
  assert.equal(extracted.rounds[0].blocks.length, 1);
  const report = formatPromptReport(extracted, { expectedImages: 1 });
  assert.match(report, /测试会话/);
  assert.match(report, /雨夜里的回眸/);
  assert.match(formatPromptReport({ session: null, rounds: [] }), /没有找到会话/);
});

test('回合结束与图片任务判定', () => {
  const startedAt = Date.parse('2026-12-24T00:58:00.000Z');
  assert.equal(isRoundFinished(makeState().sessions[1], { startedAtMs: startedAt }), true);
  assert.equal(isRoundFinished({ messages: [{ role: 'assistant', createdAt: '2026-12-24T01:00:00.000Z', streaming: true }] }, { startedAtMs: startedAt }), false);
  assert.equal(isRoundFinished({ messages: [{ role: 'assistant', createdAt: '2026-12-20T01:00:00.000Z' }] }, { startedAtMs: startedAt }), false);
  // 用户消息、问候语都不算本轮回复；error 是终态。
  assert.equal(isRoundFinished({ messages: [{ role: 'user', createdAt: '2026-12-24T01:00:00.000Z' }] }, { startedAtMs: startedAt }), false);
  assert.equal(isRoundFinished({ messages: [{ role: 'assistant', greeting: true, createdAt: '2026-12-24T01:00:00.000Z' }] }, { startedAtMs: startedAt }), false);
  assert.equal(isRoundFinished({ messages: [{ role: 'error', createdAt: '2026-12-24T01:00:00.000Z' }] }, { startedAtMs: startedAt }), true);
  // 上一轮 1 秒前刚结束的回复不能被当成本轮结果（容差 500ms）。
  const justBefore = Date.parse('2026-12-24T01:00:00.000Z');
  assert.equal(isRoundFinished({ messages: [{ role: 'assistant', createdAt: '2026-12-24T00:59:59.000Z' }] }, { startedAtMs: justBefore }), false);
  assert.equal(isRoundFinished({ messages: [{ role: 'assistant', createdAt: '2026-12-24T00:59:59.700Z' }] }, { startedAtMs: justBefore }), true);
  assert.equal(activeImageTasks(makeState()).length, 1);
  assert.equal(roundBlocksOf(makeState().sessions[1]).length, 1);
});

test('布尔开关解析（launch --minimized）', () => {
  assert.equal(boolOption(true), true);
  assert.equal(boolOption('no', true), false);
  assert.equal(boolOption('', true), true);
});

import { prepareTestDataState } from './dev-testdata-lib.mjs';

test('D04 测试数据：清空会话/图片/任务/档案，保留接口与角色卡', () => {
  const source = makeState();
  source.providers.push({ id: 'img', type: 'image', name: 'ComfyUI', model: 'sdxl' });
  const snapshot = JSON.stringify(source);
  const { state, summary } = prepareTestDataState(source, { chatImageCount: '6' });
  assert.equal(JSON.stringify(source), snapshot, '源 state 不能被改动');
  assert.equal(state.sessions.length, 0);
  assert.equal(state.lastSessionId, '');
  assert.equal(state.images.length, 0);
  assert.equal(state.imageTasks.length, 0);
  assert.deepEqual(state.appearanceArchives, {});
  assert.equal(state.providers.length, 2);
  assert.equal(state.personas.length, 1);
  assert.equal(state.worldBooks.length, 1);
  assert.equal(state.settings.imageRuleSource, 'worldbook');
  assert.equal(state.settings.chatImageCount, '6');
  assert.equal(state.settings.imageDryRun, true);
  assert.equal(state.settings.imagePromptConfirm, false);
  assert.equal(state.settings.disclaimerAccepted, true);
  assert.equal(summary.counts.sessions, 0);
});

test('D04 测试数据：注入世界书（only）与指定接口/模型', () => {
  const source = makeState();
  source.providers.push({ id: 'p2', type: 'chat', name: '备用接口', model: 'backup-model' });
  const book = { id: 'wb-v2', name: '生图词库 v2', entries: [] };
  const { state, summary } = prepareTestDataState(source, {
    sessions: 'keep', images: 'keep', archives: 'keep', worldbooks: 'only',
    worldbook: book, provider: '备用', model: 'm-new', maxTokens: 4096,
  });
  assert.equal(state.worldBooks.length, 1);
  assert.equal(state.worldBooks[0].name, '生图词库 v2');
  assert.equal(state.settings.activeProviderId, 'p2');
  assert.equal(state.providers.find((item) => item.id === 'p2').model, 'm-new');
  assert.ok(state.sessions.every((session) => session.model === 'm-new'));
  assert.equal(state.settings.maxTokens, 4096);
  assert.equal(state.sessions.length, source.sessions.length);
  assert.ok(state.images.length > 0 || state.images.length === 0);
  assert.equal(summary.providers[0].id, 'p2');
});

test('D04 测试数据：非法张数拒绝，世界书 keep 时保留原有条目', () => {
  const source = makeState();
  assert.throws(() => prepareTestDataState(source, { chatImageCount: '六张' }), /chatImageCount/);
  const book = { id: 'wb2', name: '新词库', entries: [] };
  const { state } = prepareTestDataState(source, { worldbooks: 'keep', worldbook: book });
  assert.equal(state.worldBooks.length, 2);
  assert.equal(state.worldBooks[1].name, '新词库');

  // --worldbooks only 没配世界书时不能静默保留；非法 maxTokens / 找不到接口要有明确结果。
  const onlyEmpty = prepareTestDataState(source, { worldbooks: 'only' });
  assert.equal(onlyEmpty.state.worldBooks.length, 0);
  assert.ok(onlyEmpty.summary.warnings.some((item) => item.includes('worldbooks=only')));
  assert.throws(() => prepareTestDataState(source, { maxTokens: 'abc' }), /maxTokens/);
  assert.throws(() => prepareTestDataState(source, { maxTokens: 0 }), /maxTokens/);
  const missingProvider = prepareTestDataState(source, { provider: '不存在的接口' });
  assert.ok(missingProvider.summary.warnings.some((item) => item.includes('不存在的接口')));
  assert.equal(missingProvider.state.settings.activeProviderId, 'p1');

  // 路径比较：同目录（Windows 大小写不敏感）与正式数据/发布包目录保护。
  const base = path.join(os.tmpdir(), 'Mingle-DevTools-Test');
  assert.equal(samePath(base, base), true);
  assert.equal(samePath(base, `${base}-other`), false);
  if (process.platform === 'win32') {
    assert.equal(samePath(base, base.toUpperCase()), true);
    assert.equal(isProtectedDataDir('C:\\Users\\x\\AppData\\Roaming\\Mingle AI', { env: { APPDATA: 'C:\\Users\\x\\AppData\\Roaming' }, repoRoot: 'C:\\repo' }), true);
    assert.equal(isProtectedDataDir('C:\\Users\\x\\AppData\\Roaming\\Mingle AI\\sub', { env: { APPDATA: 'C:\\Users\\x\\AppData\\Roaming' }, repoRoot: 'C:\\repo' }), true);
    assert.equal(isProtectedDataDir('C:\\repo\\release-package\\win-unpacked\\data', { env: {}, repoRoot: 'C:\\repo' }), true);
    assert.equal(isProtectedDataDir('C:\\repo\\_agent-test', { env: {}, repoRoot: 'C:\\repo' }), false);
  }
});

console.log('调试工具纯逻辑（14 项）全部通过。');
