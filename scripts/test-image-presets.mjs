import assert from 'node:assert/strict';
import {
  applyImagePreset,
  createImagePresetFromStudio,
  mergeImagePresets,
  normalizeImagePreset,
  presetSummary,
  sortImagePresets,
} from '../src/imagePresets.js';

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

test('imagePresets: normalizeImagePreset 空输入与非对象输入回退默认方案', () => {
  for (const input of [null, undefined, 'text', 42, []]) {
    const preset = normalizeImagePreset(input);
    assert.equal(typeof preset.id, 'string');
    assert.ok(preset.id.length > 0);
    assert.deepEqual(preset, {
      id: preset.id,
      name: '未命名生图方案',
      pinned: false,
      providerId: '',
      workflowId: '',
      width: 1024,
      height: 1024,
      qualityMode: 'standard',
      steps: null,
      cfg: null,
      sampler: '',
      scheduler: '',
      seedMode: 'random',
      seed: null,
      denoise: null,
      negativePrompt: '',
      loras: [],
      promptSuffix: '',
      createdAt: preset.createdAt,
      updatedAt: preset.updatedAt,
    });
    assert.match(preset.createdAt, ISO_RE);
    assert.equal(preset.updatedAt, preset.createdAt);
  }
});

test('imagePresets: normalizeImagePreset 归一化文本、布尔、尺寸与参数', () => {
  const preset = normalizeImagePreset({
    id: ' x ',
    name: '  ',
    pinned: ' no ',
    providerId: ' pv ',
    workflowId: ' wf ',
    width: ' 512 ',
    height: 10,
    qualityMode: ' HIGH ',
    steps: '24',
    cfg: 'abc',
    sampler: ' euler ',
    scheduler: ' normal ',
    seedMode: ' FIXED ',
    seed: 0,
    denoise: '0.5',
    negativePrompt: 5,
    promptSuffix: '  suffix ',
    createdAt: ' t1 ',
    updatedAt: ' t2 ',
  });
  assert.equal(preset.id, 'x');
  assert.equal(preset.name, '未命名生图方案');
  assert.equal(preset.pinned, false);
  assert.equal(preset.providerId, 'pv');
  assert.equal(preset.workflowId, 'wf');
  assert.equal(preset.width, 512);
  assert.equal(preset.height, 64);
  assert.equal(preset.qualityMode, 'high');
  assert.equal(preset.steps, 24);
  assert.equal(preset.cfg, null);
  assert.equal(preset.sampler, 'euler');
  assert.equal(preset.scheduler, 'normal');
  assert.equal(preset.seedMode, 'fixed');
  assert.equal(preset.seed, 0);
  assert.equal(preset.denoise, 0.5);
  assert.equal(preset.negativePrompt, '5');
  assert.equal(preset.promptSuffix, '  suffix ');
  assert.equal(preset.createdAt, 't1');
  assert.equal(preset.updatedAt, 't2');

  const pinnedCases = [
    ['true', true], ['1', true], ['on', true], ['yes', true], [' TRUE ', true],
    ['false', false], ['0', false], ['off', false], ['no', false], ['', false],
    ['other', true], [1, true], [0, false], [undefined, false], [null, false],
  ];
  for (const [input, expected] of pinnedCases) {
    assert.equal(normalizeImagePreset({ pinned: input }).pinned, expected, `pinned=${JSON.stringify(input)}`);
  }

  assert.equal(normalizeImagePreset({ width: 99999, height: 8192.6 }).width, 8192);
  assert.equal(normalizeImagePreset({ width: 99999, height: 8192.6 }).height, 8192);
  assert.equal(normalizeImagePreset({ width: 'abc', height: true }).width, 1024);
  assert.equal(normalizeImagePreset({ width: 'abc', height: true }).height, 1024);
  assert.equal(normalizeImagePreset({ width: 1024.6, height: 64.4 }).width, 1025);
  assert.equal(normalizeImagePreset({ width: 1024.6, height: 64.4 }).height, 64);
  assert.equal(normalizeImagePreset({ width: Infinity, height: NaN }).width, 1024);
  assert.equal(normalizeImagePreset({ width: null, height: '' }).height, 1024);

  // 非数字/非有限数值回退默认；质量档位与种子模式大小写不敏感、非法值回退默认。
  assert.equal(normalizeImagePreset({ steps: 0, cfg: 0 }).steps, 0);
  assert.equal(normalizeImagePreset({ steps: 0, cfg: 0 }).cfg, 0);
  assert.equal(normalizeImagePreset({ seedMode: 'LAST' }).seedMode, 'last');
  assert.equal(normalizeImagePreset({ seedMode: 'bad' }).seedMode, 'random');
  assert.equal(normalizeImagePreset({ qualityMode: 'bad' }).qualityMode, 'standard');
  assert.equal(normalizeImagePreset({ negativePrompt: { x: 1 } }).negativePrompt, '');
  assert.equal(normalizeImagePreset({ promptSuffix: null }).promptSuffix, '');
});

test('imagePresets: normalizeImagePreset 时间戳回退与不修改入参', () => {
  const onlyCreated = normalizeImagePreset({ createdAt: ' c ' });
  assert.equal(onlyCreated.createdAt, 'c');
  assert.equal(onlyCreated.updatedAt, 'c');

  const onlyUpdated = normalizeImagePreset({ updatedAt: ' u ' });
  assert.equal(onlyUpdated.createdAt, 'u');
  assert.equal(onlyUpdated.updatedAt, 'u');

  const numeric = normalizeImagePreset({ createdAt: 123, updatedAt: 456 });
  assert.match(numeric.createdAt, ISO_RE);
  assert.match(numeric.updatedAt, ISO_RE);
  assert.equal(numeric.createdAt, numeric.updatedAt);

  const raw = Object.freeze({
    id: 'raw', name: '原名', width: 512, height: 512,
    loras: Object.freeze([Object.freeze({ nodeId: 'n', weight: 0.5 })]),
  });
  const normalized = normalizeImagePreset(raw);
  assert.equal(raw.name, '原名');
  assert.equal(raw.width, 512);
  assert.notEqual(normalized, raw);
  assert.equal(normalized.loras[0].nodeId, 'n');
  assert.equal(normalized.loras[0].weight, 0.5);
});

test('imagePresets: normalizeImagePreset 规范化 LoRA 列表并去重', () => {
  const rawLoras = [
    { nodeId: 'n1', key: 'k1', name: 'A', weight: '0.8', enabled: true },
    { nodeId: 'n1', key: 'k1', weight: 2 },
    { nodeId: ' n1 ', key: 'k2' },
    { nodeId: '' },
    null,
    'x',
    { nodeId: 'n2', key: '', name: 'B', weight: 'bad', enabled: false },
    { nodeId: 'n2' },
    { nodeId: 'n3', name: '', key: '', weight: Infinity },
  ];
  const preset = normalizeImagePreset({ loras: rawLoras });
  assert.deepEqual(preset.loras, [
    { nodeId: 'n1', key: 'k1', name: 'A', weight: 0.8, enabled: true },
    { nodeId: 'n1', key: 'k2', weight: 1, enabled: true },
    { nodeId: 'n2', name: 'B', weight: 1, enabled: false },
    { nodeId: 'n3', weight: 1, enabled: true },
  ]);
  assert.equal(rawLoras.length, 9);
  assert.equal(rawLoras[0].weight, '0.8');
  assert.deepEqual(normalizeImagePreset({ loras: 'not-array' }).loras, []);
});

test('imagePresets: createImagePresetFromStudio 从工作室值创建白名单字段', () => {
  const values = {
    id: 'old',
    pinned: true,
    providerId: '',
    activeImageProviderId: 'pv-fallback',
    dimensions: ' 832×1216 ',
    negative: 'neg',
    negativePrompt: '',
    qualityMode: 'fast',
    steps: '30',
    cfg: 7,
    sampler: ' euler ',
    scheduler: ' normal ',
    seedMode: 'fixed',
    seed: 123,
    denoise: 0.6,
    loras: [{ nodeId: 'n', key: 'k', weight: '0.5', enabled: false }],
    promptSuffix: ' suffix ',
    providerOptions: { ignored: true },
    workflowOptions: { ignored: true },
    createdAt: 'old-created',
    updatedAt: 'old-updated',
  };
  const created = createImagePresetFromStudio(' 方案 ', values);
  assert.equal(typeof created.id, 'string');
  assert.notEqual(created.id, 'old');
  assert.equal(created.name, '方案');
  assert.equal(created.pinned, false);
  assert.equal(created.providerId, 'pv-fallback');
  assert.equal(created.workflowId, '');
  assert.equal(created.width, 832);
  assert.equal(created.height, 1216);
  assert.equal(created.qualityMode, 'fast');
  assert.equal(created.steps, 30);
  assert.equal(created.cfg, 7);
  assert.equal(created.sampler, 'euler');
  assert.equal(created.scheduler, 'normal');
  assert.equal(created.seedMode, 'fixed');
  assert.equal(created.seed, 123);
  assert.equal(created.denoise, 0.6);
  assert.equal(created.negativePrompt, '');
  assert.deepEqual(created.loras, [{ nodeId: 'n', key: 'k', weight: 0.5, enabled: false }]);
  assert.equal(created.promptSuffix, ' suffix ');
  assert.match(created.createdAt, ISO_RE);
  assert.equal(created.updatedAt, created.createdAt);
  assert.equal('providerOptions' in created, false);
  assert.equal('workflowOptions' in created, false);

  // 直接尺寸优先于 dimensions；0 会被钳制到最小尺寸。
  const direct = createImagePresetFromStudio('直接', { dimensions: '832x1216', width: '0', height: 2048 });
  assert.equal(direct.width, 64);
  assert.equal(direct.height, 2048);

  for (const [dimensions, width, height] of [
    ['832×1216', 832, 1216],
    [' 768 x 1360 ', 768, 1360],
    ['1024*1536', 1024, 1536],
    ['800X600', 800, 600],
  ]) {
    const parsed = createImagePresetFromStudio('尺寸', { dimensions });
    assert.equal(parsed.width, width, `dimensions=${dimensions}`);
    assert.equal(parsed.height, height, `dimensions=${dimensions}`);
  }

  const fallback = createImagePresetFromStudio('', {
    dimensions: 'big', providerId: '', activeImageProviderId: 'ap', workflowId: '', activeWorkflowId: 'aw',
  });
  assert.equal(fallback.name, '未命名生图方案');
  assert.equal(fallback.providerId, 'ap');
  assert.equal(fallback.workflowId, 'aw');
  assert.equal(fallback.width, 1024);
  assert.equal(fallback.height, 1024);

  assert.equal(createImagePresetFromStudio('默认值').width, 1024);
  // 入参不被修改。
  assert.equal(values.id, 'old');
  assert.equal(values.providerId, '');
  assert.equal(values.dimensions, ' 832×1216 ');
  assert.equal(values.activeImageProviderId, 'pv-fallback');
  assert.equal(values.negativePrompt, '');
});

test('imagePresets: mergeImagePresets 过滤非法项、按 id 去重并置顶优先', () => {
  assert.deepEqual(mergeImagePresets(null), []);
  assert.deepEqual(mergeImagePresets('x'), []);
  assert.deepEqual(mergeImagePresets({}), []);
  assert.deepEqual(mergeImagePresets({ presets: 'x' }), []);

  const merged = mergeImagePresets([
    { id: 'a', name: 'A', pinned: true },
    { id: 'a', name: '重复 A' },
    null,
    'x',
    [],
    { id: 'b', name: 'B' },
    { id: ' c ', name: 'C', pinned: 'true' },
    { name: '没有 id' },
  ]);
  assert.equal(merged.length, 4);
  assert.deepEqual(merged.slice(0, 2).map((preset) => [preset.id, preset.name, preset.pinned]), [
    ['a', 'A', true],
    ['c', 'C', true],
  ]);
  assert.equal(merged[2].id, 'b');
  assert.equal(merged[2].name, 'B');
  assert.equal(merged[2].pinned, false);
  assert.equal(typeof merged[3].id, 'string');
  assert.ok(merged[3].id.length > 0);
  assert.equal(merged[3].name, '没有 id');

  const wrapped = mergeImagePresets({ presets: [{ id: 'x', name: 'X' }, { id: 'x', name: 'Y' }] });
  assert.equal(wrapped.length, 1);
  assert.equal(wrapped[0].name, 'X');
});

test('imagePresets: applyImagePreset 只返回工作室白名单字段且复制 LoRA', () => {
  const preset = {
    id: 'pid',
    name: '方案名',
    pinned: true,
    providerId: 'p',
    workflowId: 'w',
    width: 832,
    height: 1216,
    qualityMode: 'high',
    steps: 24,
    cfg: 5,
    sampler: 'euler',
    scheduler: 'normal',
    seedMode: 'fixed',
    seed: 7,
    denoise: 0.6,
    negativePrompt: 'neg',
    loras: [{ nodeId: 'n', key: 'k', weight: 0.5, enabled: false }],
    promptSuffix: 'suffix',
    createdAt: 't1',
    updatedAt: 't2',
  };
  const applied = applyImagePreset(preset);
  assert.deepEqual(applied, {
    providerId: 'p',
    workflowId: 'w',
    width: 832,
    height: 1216,
    qualityMode: 'high',
    steps: 24,
    cfg: 5,
    sampler: 'euler',
    scheduler: 'normal',
    seedMode: 'fixed',
    seed: 7,
    denoise: 0.6,
    negativePrompt: 'neg',
    loras: [{ nodeId: 'n', key: 'k', weight: 0.5, enabled: false }],
    promptSuffix: 'suffix',
  });
  assert.deepEqual(Object.keys(applied).sort(), [
    'cfg', 'denoise', 'height', 'loras', 'negativePrompt', 'promptSuffix', 'providerId',
    'qualityMode', 'sampler', 'scheduler', 'seed', 'seedMode', 'steps', 'width', 'workflowId',
  ]);
  assert.notEqual(applied.loras, preset.loras);
  assert.notEqual(applied.loras[0], preset.loras[0]);
  assert.equal('id' in applied, false);
  assert.equal('name' in applied, false);
  assert.equal('pinned' in applied, false);
  assert.deepEqual(preset.loras, [{ nodeId: 'n', key: 'k', weight: 0.5, enabled: false }]);

  assert.deepEqual(applyImagePreset(null), {
    providerId: '',
    workflowId: '',
    width: 1024,
    height: 1024,
    qualityMode: 'standard',
    steps: null,
    cfg: null,
    sampler: '',
    scheduler: '',
    seedMode: 'random',
    seed: null,
    denoise: null,
    negativePrompt: '',
    loras: [],
    promptSuffix: '',
  });
});

test('imagePresets: sortImagePresets 置顶 → 最近使用 → 更新时间 → 原顺序', () => {
  const rawList = [
    { id: 'a', updatedAt: '2026-01-01T00:00:00Z' },
    { id: 'b', updatedAt: '2026-02-01T00:00:00Z' },
    { id: 'c', pinned: true, updatedAt: '2020-01-01T00:00:00Z' },
    { id: 'd', updatedAt: '2026-03-01T00:00:00Z' },
    { id: 'e', updatedAt: 'bad' },
    { id: 'f', updatedAt: '2026-01-01T00:00:00Z' },
    null,
    'x',
  ];
  const sorted = sortImagePresets(rawList, ['b', 'b', 'missing', ' a ']);
  assert.deepEqual(sorted.map((preset) => preset.id), ['c', 'b', 'a', 'd', 'f', 'e']);
  assert.equal(rawList.length, 8);
  assert.equal(rawList[0].id, 'a');
  assert.notEqual(sorted[0], rawList[2]);
  assert.equal(sorted[0].name, '未命名生图方案');

  assert.deepEqual(
    sortImagePresets([
      { id: 'old-pinned', pinned: true, updatedAt: '2020-01-01T00:00:00Z' },
      { id: 'new-pinned', pinned: true, updatedAt: '2026-01-01T00:00:00Z' },
    ]).map((preset) => preset.id),
    ['new-pinned', 'old-pinned'],
  );

  // recentIds 非数组时忽略；相同 updatedAt 保持原顺序。
  assert.deepEqual(
    sortImagePresets([
      { id: 'x', updatedAt: '2026-01-01T00:00:00Z' },
      { id: 'y', updatedAt: '2026-01-01T00:00:00Z' },
    ], null).map((preset) => preset.id),
    ['x', 'y'],
  );
  assert.deepEqual(sortImagePresets(null), []);
  assert.deepEqual(sortImagePresets('x'), []);
});

test('imagePresets: presetSummary 按参数组合生成短摘要', () => {
  assert.equal(presetSummary(null), '未命名生图方案 · 1024×1024 · 标准');
  assert.equal(
    presetSummary({ name: 'Moss 写实', width: 832, height: 1216, steps: 24, cfg: 5 }),
    'Moss 写实 · 832×1216 · 24步/CFG 5',
  );
  assert.equal(presetSummary({ name: 'A', steps: 24.456 }), 'A · 1024×1024 · 24.46步');
  assert.equal(presetSummary({ name: 'B', cfg: 5.555 }), 'B · 1024×1024 · CFG 5.55');
  assert.equal(presetSummary({ name: 'C', qualityMode: 'fast' }), 'C · 1024×1024 · 快速');
  assert.equal(presetSummary({ name: 'D', qualityMode: 'high' }), 'D · 1024×1024 · 高质量');
  assert.equal(presetSummary({ name: 'E', qualityMode: 'bogus' }), 'E · 1024×1024 · 标准');
  assert.equal(presetSummary({ name: 'F', steps: 0, cfg: 0 }), 'F · 1024×1024 · 0步/CFG 0');
  assert.equal(presetSummary({ name: 'G', width: ' 512 ', height: 99999 }), 'G · 512×8192 · 标准');
  assert.equal(presetSummary({ name: '   ' }), '未命名生图方案 · 1024×1024 · 标准');
});

test('imagePresets: createFromStudio → apply 往返字段一致', () => {
  const created = createImagePresetFromStudio('往返', {
    providerId: 'p',
    workflowId: 'w',
    width: 800,
    height: 1200,
    qualityMode: 'high',
    steps: 28,
    cfg: 6.5,
    sampler: 'dpmpp',
    scheduler: 'karras',
    seedMode: 'last',
    seed: 9,
    denoise: 0.5,
    negativePrompt: 'bad',
    loras: [{ nodeId: 'n', key: 'k', weight: 0.7, enabled: false }],
    promptSuffix: ' --x',
  });
  assert.deepEqual(applyImagePreset(created), {
    providerId: 'p',
    workflowId: 'w',
    width: 800,
    height: 1200,
    qualityMode: 'high',
    steps: 28,
    cfg: 6.5,
    sampler: 'dpmpp',
    scheduler: 'karras',
    seedMode: 'last',
    seed: 9,
    denoise: 0.5,
    negativePrompt: 'bad',
    loras: [{ nodeId: 'n', key: 'k', weight: 0.7, enabled: false }],
    promptSuffix: ' --x',
  });
});

console.log(`\n${passed} image-presets tests passed.`);
