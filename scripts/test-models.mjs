import assert from 'node:assert/strict';
import {
  activeWorkflowLoras,
  chatImageParamsOf,
  defaultWorkflowLoras,
  findCachedImage,
  imageCacheKeyOf,
  imageSrc,
  isCloudStandardImageSize,
  nearestStandardImageSize,
  normalizeDenoiseValue,
  normalizeImageSizeForProvider,
  normalizeSeedValue,
  parseFixedImageCount,
  parseStudioSizeValue,
  removePromptFragment,
  studioParamsFromWorkflow,
  trimImageTasks,
} from '../src/imageModel.js';
import {
  compactRequestSnapshot,
  normalizeMessage,
  normalizeSession,
  personaAuthorFields,
  sessionPreviewOf,
  sortSessionsByList,
  stripEmotionTagsForDisplay,
} from '../src/sessionModel.js';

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

test('imageModel: 尺寸解析与吸附', () => {
  assert.deepEqual(parseStudioSizeValue('1024x1536'), { width: 1024, height: 1536 });
  assert.deepEqual(parseStudioSizeValue('bad', { width: 512, height: 512 }), { width: 512, height: 512 });
  assert.deepEqual(parseStudioSizeValue('1001x999'), { width: 1000, height: 1000 });
});

test('imageModel: seed / denoise 边界归一', () => {
  assert.equal(normalizeSeedValue(''), null);
  assert.equal(normalizeSeedValue(null), null);
  assert.equal(normalizeSeedValue(-5), 0);
  assert.equal(normalizeSeedValue(4294967296), 4294967295);
  assert.equal(normalizeSeedValue('42.6'), 43);
  assert.equal(normalizeSeedValue('abc'), null);
  assert.equal(normalizeDenoiseValue(''), null);
  assert.equal(normalizeDenoiseValue(-0.2), 0);
  assert.equal(normalizeDenoiseValue(1.8), 1);
  assert.equal(normalizeDenoiseValue(0.65), 0.65);
});

test('imageModel: 云端尺寸归一，自建接口保留自定义尺寸', () => {
  assert.equal(normalizeImageSizeForProvider({ kind: 'comfyui' }, '832x1218'), '832x1216');
  assert.equal(normalizeImageSizeForProvider({ kind: 'sd-webui' }, '900x1200'), '904x1200');
  assert.equal(normalizeImageSizeForProvider({ kind: 'openai-image' }, '1024x1536'), '1024x1536');
  assert.equal(normalizeImageSizeForProvider({ kind: 'openai-image' }, '832x1216'), '1024x1536');
  assert.equal(normalizeImageSizeForProvider({ kind: 'gemini-image' }, '1200x900'), '1536x1024');
  assert.equal(normalizeImageSizeForProvider({ kind: 'comfyui' }, '768x1360'), '768x1360');
  assert.equal(normalizeImageSizeForProvider({ kind: 'openai-image' }, '768x1360'), '1024x1792');
  assert.equal(isCloudStandardImageSize('768x1360'), false);
  assert.equal(isCloudStandardImageSize('1024x1792'), true);
  const nearest = nearestStandardImageSize(1200, 900);
  assert.equal(`${nearest.width}x${nearest.height}`, '1536x1024');
  const nearest916 = nearestStandardImageSize(768, 1360);
  assert.equal(`${nearest916.width}x${nearest916.height}`, '1024x1792');
});

test('imageModel: LoRA 默认列表保留 enabled:false，映射回退时启用', () => {
  const withEmpty = { defaults: { loras: [] }, mapping: { loras: [{ nodeId: '6', name: 'a', weight: 1 }] } };
  assert.deepEqual(defaultWorkflowLoras(withEmpty), []);
  const withDisabled = { defaults: { loras: [{ nodeId: '6', name: 'a', weight: 0.7, enabled: false }] } };
  const result = defaultWorkflowLoras(withDisabled);
  assert.equal(result.length, 1);
  assert.equal(result[0].enabled, false);
  assert.equal(result[0].weight, 0.7);
  const mappingOnly = { mapping: { loras: [{ nodeId: '7', name: 'b', weight: 0.5 }] } };
  const fallback = activeWorkflowLoras(mappingOnly);
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].enabled, true);
});

test('imageModel: 工作流默认参数 / 上次使用 / 忽略上次', () => {
  const wf = { defaults: { width: 832, height: 1216, steps: 28, cfg: 6, sampler: 'euler', scheduler: 'karras', negativePrompt: 'bad hands', denoise: 0.65, loras: [] } };
  const last = { width: 1024, height: 1536, steps: 20, negativePrompt: '' };
  const merged = studioParamsFromWorkflow(wf, last);
  assert.equal(merged.width, 1024);
  assert.equal(merged.height, 1536);
  assert.equal(merged.steps, 20);
  assert.equal(merged.cfg, 6);
  assert.equal(merged.negativePrompt, '');
  assert.equal(merged.denoise, 0.65);
  const reset = studioParamsFromWorkflow(wf, last, { ignoreLastUsed: true });
  assert.equal(reset.width, 832);
  assert.equal(reset.height, 1216);
  assert.equal(reset.steps, 28);
  assert.equal(reset.negativePrompt, 'bad hands');
});

test('imageModel: 严格固定数量解析', () => {
  assert.equal(parseFixedImageCount('6'), 6);
  assert.equal(parseFixedImageCount('soft:4'), 0);
  assert.equal(parseFixedImageCount('story'), 0);
  assert.equal(parseFixedImageCount('auto'), 0);
  assert.equal(parseFixedImageCount('off'), 0);
});

test('imageModel: 聊天块参数解析', () => {
  const p = chatImageParamsOf({ width: 831, height: 1217, seed: 123, negativePrompt: 'blurry' }, 1024, 1024);
  assert.equal(p.width, 832);
  assert.equal(p.height, 1216);
  assert.equal(p.seed, 123);
  assert.equal(p.seedMode, 'fixed');
  assert.equal(p.negativePrompt, 'blurry');
  const fallback = chatImageParamsOf({}, 1024, 1536);
  assert.equal(fallback.width, 1024);
  assert.equal(fallback.height, 1536);
  assert.equal(fallback.seed, undefined);
});

test('imageModel: 缓存键区分种子/denoise/cacheScope/LoRA，同输入命中缓存', () => {
  const base = { prompt: 'cat', width: 1024, height: 1024, providerId: 'p', workflowId: 'w', workflowStamp: 'v1', steps: 20, cfg: 7, sampler: 'euler', scheduler: 'normal', seed: 1, denoise: 0.65, loras: [], cacheScope: 's:m:b1' };
  const same = { ...base };
  assert.equal(imageCacheKeyOf(base), imageCacheKeyOf(same));
  assert.notEqual(imageCacheKeyOf(base), imageCacheKeyOf({ ...base, seed: 2 }));
  assert.notEqual(imageCacheKeyOf(base), imageCacheKeyOf({ ...base, denoise: 0.7 }));
  assert.notEqual(imageCacheKeyOf(base), imageCacheKeyOf({ ...base, cacheScope: 's:m:b2' }));
  assert.notEqual(imageCacheKeyOf(base), imageCacheKeyOf({ ...base, loras: [{ name: 'x', strength: 1 }] }));
  assert.notEqual(imageCacheKeyOf(base), imageCacheKeyOf({ ...base, usedReference: true }));
  assert.equal(imageCacheKeyOf({ ...base, prompt: '   ' }), '');
  const hit = findCachedImage(base, [{ ...same, id: 'img1' }]);
  assert.equal(hit.id, 'img1');
  assert.equal(findCachedImage({ ...base, seed: 9 }, [{ ...same, id: 'img1' }]), null);
  // 工作流 2× 放大后，图片实际宽高记录为输出尺寸，但缓存键应使用请求尺寸匹配。
  const upscaled = { ...same, id: 'img2', width: 2048, height: 2048, requestWidth: 1024, requestHeight: 1024 };
  assert.equal(imageCacheKeyOf(upscaled), imageCacheKeyOf(base));
  assert.equal(findCachedImage(base, [upscaled])?.id, 'img2');
});

test('imageModel: 任务裁剪保留排队/运行中 + 最近 60 个已完成', () => {
  const tasks = [];
  for (let i = 0; i < 80; i += 1) tasks.push({ id: `done-${i}`, status: 'done' });
  tasks.unshift({ id: 'old-running', status: 'running' });
  tasks.unshift({ id: 'old-queued', status: 'queued' });
  const trimmed = trimImageTasks(tasks);
  const ids = new Set(trimmed.map((task) => task.id));
  assert.equal(ids.has('old-running'), true);
  assert.equal(ids.has('old-queued'), true);
  assert.equal(ids.has('done-0'), false);
  assert.equal(ids.has('done-19'), false);
  assert.equal(ids.has('done-20'), true);
  assert.equal(ids.has('done-79'), true);
  assert.equal(trimmed.filter((task) => task.status === 'done').length, 60);
});

test('imageModel: 提示词后缀移除与图片地址', () => {
  assert.equal(removePromptFragment('a cat, masterpiece, 8k', 'masterpiece'), 'a cat, 8k');
  assert.equal(removePromptFragment('no suffix', 'masterpiece'), 'no suffix');
  assert.equal(removePromptFragment('a cat, cinematic  lighting, soft light', 'cinematic lighting'), 'a cat, soft light');
  assert.equal(removePromptFragment('a cat, CINEMATIC\nlighting', 'cinematic lighting'), 'a cat');
  assert.equal(removePromptFragment('texture only', 'text'), 'texture only');
  assert.equal(imageSrc({ dataUrl: 'data:image/png;base64,x', file: 'a.png' }), 'data:image/png;base64,x');
  assert.equal(imageSrc({ file: 'a b.png' }), 'mingle-image://images/a%20b.png?v=3');
  assert.equal(imageSrc(null), '');
});

test('sessionModel: normalizeMessage 版本/头像/图片块', () => {
  const bigAvatar = `data:image/png;base64,${'a'.repeat(60000)}`;
  const smallAvatar = 'data:image/png;base64,abc';
  const msg = normalizeMessage({
    id: 'm1', role: 'assistant', content: 'old', streaming: true, personaAvatar: bigAvatar,
    versions: [
      { content: 'v1', createdAt: 't1', model: 'm', requestSnapshot: { model: 'old' }, images: [{ id: 'b1', prompt: 'p', imageId: 'i1' }, null] },
      'v2',
    ],
    versionIndex: 5,
  });
  assert.equal(msg.streaming, undefined);
  assert.equal(msg.personaAvatar, undefined);
  assert.equal(msg.versions.length, 2);
  assert.equal(msg.versionIndex, 1);
  assert.equal(msg.content, 'v2');
  assert.equal(msg.versions[0].images.length, 1);
  assert.equal(msg.versions[0].images[0].imageId, 'i1');
  assert.deepEqual(msg.versions[0].requestSnapshot, { model: 'old' });
  const kept = normalizeMessage({ id: 'm2', role: 'user', content: 'hi', personaAvatar: smallAvatar });
  assert.equal(kept.personaAvatar, smallAvatar);
  const assistant = normalizeMessage({ id: 'm3', role: 'assistant', content: 'hello', reasoning: 'think' });
  assert.equal(assistant.versions.length, 1);
  assert.equal(assistant.versions[0].reasoning, 'think');
  assert.equal(assistant.versionIndex, 0);
});

test('sessionModel: normalizeSession 默认值与嵌套字段', () => {
  const session = normalizeSession({
    id: 's1', title: '', tags: ['a', '', 'b'],
    memory: { summary: 'sum', enabled: false },
    messages: [{ id: 'm1', role: 'user', content: 'hi' }],
    background: { imageId: 'i1', opacity: 0.4 },
  });
  assert.equal(session.title, '新对话');
  assert.deepEqual(session.tags, ['a', 'b']);
  assert.equal(session.memory.summary, 'sum');
  assert.equal(session.memory.enabled, false);
  assert.equal(session.memory.summarizedUntilId, '');
  assert.equal(session.messages.length, 1);
  assert.deepEqual(session.background, { imageId: 'i1', opacity: 0.4 });
  const defaultMem = normalizeSession({});
  assert.equal(defaultMem.memory.enabled, true);
  assert.deepEqual(defaultMem.messages, []);
});

test('sessionModel: 请求快照截断与作者字段', () => {
  const longText = 'x'.repeat(13000);
  const snap = compactRequestSnapshot({ worldInfo: longText, memories: 'm', messages: [{ role: 'user', content: longText }], extra: 1 });
  assert.equal(snap.persisted, true);
  assert.equal(snap.extra, 1);
  assert.match(snap.worldInfo, /已截断/);
  assert.match(snap.messages[0].content, /已截断/);
  assert.equal(compactRequestSnapshot(null), null);
  const big = personaAuthorFields({ id: 'p1', name: '角色', color: '#fff', avatar: `data:image/png;base64,${'a'.repeat(60000)}` });
  assert.equal(big.personaId, 'p1');
  assert.equal(big.personaAvatar, undefined);
  const small = personaAuthorFields({ id: 'p1', name: '角色', avatar: 'data:image/png;base64,abc' });
  assert.equal(small.personaAvatar, 'data:image/png;base64,abc');
});

test('sessionModel: 表情标签清理 / 会话排序 / 搜索预览', () => {
  assert.equal(stripEmotionTagsForDisplay('你好 {{emotion::happy}} 世界 [emotion: sad] <emotion>angry</emotion> @@emo joy'), '你好  世界   ');
  const list = sortSessionsByList([
    { id: 'a', updatedAt: '2026-01-01', pinned: false },
    { id: 'b', updatedAt: '2026-01-02', pinned: false },
    { id: 'c', updatedAt: '2025-01-01', pinned: true },
  ]);
  assert.deepEqual(list.map((item) => item.id), ['c', 'b', 'a']);
  const session = { messages: [{ role: 'user', content: 'hello world' }, { role: 'assistant', content: 'the quick brown fox jumps' }] };
  const preview = sessionPreviewOf(session, 'brown');
  assert.equal(preview.hit, true);
  assert.equal(preview.match, 'brown');
  assert.equal(sessionPreviewOf(session, 'zzz').hit, false);
  const errorHit = sessionPreviewOf({ messages: [{ role: 'assistant', content: '正常' }, { role: 'error', content: 'timeout-XYZ' }] }, 'timeout-xyz');
  assert.equal(errorHit.hit, true);
  assert.equal(errorHit.match, 'timeout-XYZ');
  assert.match(sessionPreviewOf({ messages: [] }).text, /开始一段新对话/);
});

console.log(`\n${passed} model tests passed.`);
