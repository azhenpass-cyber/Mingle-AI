import assert from 'node:assert/strict';
import {
  analyzeWorkflow,
  defaultsFromAnalysis,
  extractWorkflowName,
  inspectWorkflowFormat,
  normalizeWorkflow,
  workflowSupportsReference,
} from '../src/workflows.js';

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

const SIMPLE_API_JSON = {
  '1': { class_type: 'CLIPTextEncode', inputs: { text: 'pos' }, _meta: { title: 'Positive' } },
  '2': { class_type: 'CLIPTextEncode', inputs: { text: 'neg' }, _meta: { title: 'Negative' } },
  '3': {
    class_type: 'KSampler',
    inputs: {
      seed: 123, steps: 24, cfg: 7, sampler_name: 'euler', scheduler: 'normal',
      denoise: 1, positive: ['1', 0], negative: ['2', 0], latent_image: ['4', 0],
    },
  },
  '4': { class_type: 'EmptyLatentImage', inputs: { width: 1024, height: 1024 } },
};

test('workflows: inspectWorkflowFormat 区分 invalid / canvas / api / unsupported', () => {
  const invalid = inspectWorkflowFormat('{bad json');
  assert.equal(invalid.format, 'invalid');
  assert.equal(invalid.message, 'Invalid JSON.');

  const canvas = inspectWorkflowFormat({ nodes: [{ id: 1 }, { id: 2 }], links: [] });
  assert.equal(canvas.format, 'canvas');
  assert.equal(canvas.nodeCount, 2);
  assert.match(canvas.message, /Save \(API Format\)/);
  assert.equal(inspectWorkflowFormat(JSON.stringify({ nodes: [], links: [] })).format, 'canvas');

  const api = {
    '1': { class_type: 'A', inputs: {} },
    '2': { type: 'B', inputs: { x: 1 } },
    '3': { class_type: 'C' },
    '4': { class_type: 'D', inputs: 'bad' },
    '5': { type: 5, inputs: {} },
  };
  assert.deepEqual(inspectWorkflowFormat(api), { format: 'api', nodeCount: 2 });
  assert.deepEqual(inspectWorkflowFormat(JSON.stringify(api)), { format: 'api', nodeCount: 2 });

  for (const input of [null, undefined, 42, [], {}, { nodes: [] }, 'null', '[]']) {
    assert.equal(inspectWorkflowFormat(input).format, 'unsupported', `input=${JSON.stringify(input)}`);
  }
  assert.match(inspectWorkflowFormat({}).message, /No ComfyUI API nodes/);
});

test('workflows: normalizeWorkflow 空输入生成完整默认结构', () => {
  const workflow = normalizeWorkflow(null);
  assert.equal(typeof workflow.id, 'string');
  assert.ok(workflow.id.length > 0);
  assert.equal(workflow.name, '未命名工作流');
  assert.equal(workflow.category, '通用');
  assert.equal(workflow.json, '{}');
  assert.deepEqual(workflow.mapping, {
    positive: '', negative: '', promptInput: '', negativePromptInput: '', noNegative: false,
    width: '', height: '', steps: '', cfg: '',
    sampler: '', scheduler: '', seed: '', denoise: '', batchSize: '', image: '', loras: [],
  });
  assert.equal(workflow.mappingManual, false);
  assert.deepEqual(workflow.defaults, {
    width: null, height: null, steps: null, cfg: null, sampler: '', scheduler: '',
    negativePrompt: '', denoise: null, seedMode: 'random', seed: null, loras: [],
  });
  assert.equal(workflow.pinned, false);
  assert.match(workflow.createdAt, ISO_RE);
  assert.match(workflow.updatedAt, ISO_RE);
});

test('workflows: normalizeWorkflow 归一化名称、JSON、mapping 与 LoRA', () => {
  const workflow = normalizeWorkflow({
    id: 'w1',
    name: ' 名称 ',
    category: ' 分类 ',
    json: '{"raw":1}',
    mapping: {
      positive: 1,
      negative: 2,
      width: 3,
      height: 4,
      steps: 5,
      cfg: 6,
      sampler: 'euler',
      scheduler: 'normal',
      seed: 7,
      denoise: 0.5,
      batchSize: 8,
      image: 9,
      extra: 'drop',
      loras: [
        { nodeId: 'n', key: 'k', weight: '0.5', enabled: false },
        { nodeId: '' },
        { nodeId: 'm', enabled: true },
      ],
    },
    mappingManual: 1,
    pinned: 'yes',
    createdAt: 'c',
    updatedAt: 'u',
  });
  assert.equal(workflow.id, 'w1');
  assert.equal(workflow.name, '名称');
  assert.equal(workflow.category, '分类');
  assert.equal(workflow.json, '{"raw":1}');
  assert.deepEqual(workflow.mapping, {
    positive: '1',
    negative: '2',
    promptInput: '',
    negativePromptInput: '',
    noNegative: false,
    width: '3',
    height: '4',
    steps: '5',
    cfg: '6',
    sampler: 'euler',
    scheduler: 'normal',
    seed: '7',
    denoise: '0.5',
    batchSize: '8',
    image: '9',
    loras: [
      { nodeId: 'n', key: 'k', weight: 0.5, enabled: false },
      { nodeId: 'm', weight: 1, enabled: true },
    ],
    extra: 'drop',
  });
  assert.equal(workflow.mappingManual, true);
  assert.equal(workflow.pinned, true);
  assert.equal(workflow.createdAt, 'c');
  assert.equal(workflow.updatedAt, 'u');
  assert.equal(workflow.mapping.extra, 'drop');

  const generated = normalizeWorkflow({ id: '', name: '  ', category: '  ', json: { a: 1 } });
  assert.ok(generated.id.length > 0);
  assert.equal(generated.name, '未命名工作流');
  assert.equal(generated.category, '通用');
  assert.equal(generated.json, '{\n  "a": 1\n}');
  assert.deepEqual(generated.mapping.loras, []);
  assert.equal(generated.mapping.positive, '');
});

test('workflows: normalizeWorkflow 归一化默认参数、钳制与显式 null', () => {
  const workflow = normalizeWorkflow({
    defaults: {
      width: '100',
      height: 64,
      steps: '20',
      cfg: '7.5',
      sampler: 'euler',
      scheduler: 'normal',
      negativePrompt: 'bad',
      denoise: '0.5',
      seedMode: 'fixed',
      seed: '42',
      loras: [
        { nodeId: 'n', weight: '0.5' },
        { nodeId: '' },
        { nodeId: 'm', weight: 'bad', enabled: false },
      ],
    },
  });
  assert.deepEqual(workflow.defaults, {
    width: 100,
    height: 64,
    steps: 20,
    cfg: 7.5,
    sampler: 'euler',
    scheduler: 'normal',
    negativePrompt: 'bad',
    denoise: 0.5,
    seedMode: 'fixed',
    seed: 42,
    loras: [
      { nodeId: 'n', weight: 0.5, enabled: true },
      { nodeId: 'm', weight: 1, enabled: false },
    ],
  });

  const clamped = normalizeWorkflow({
    defaults: {
      width: 10,
      height: 100.6,
      steps: 0,
      cfg: 100,
      denoise: 2,
      seed: 4294967296,
      seedMode: 'bad',
      sampler: 5,
      negativePrompt: null,
    },
  });
  assert.equal(clamped.defaults.width, 64);
  assert.equal(clamped.defaults.height, 101);
  assert.equal(clamped.defaults.steps, 1);
  assert.equal(clamped.defaults.cfg, 30);
  assert.equal(clamped.defaults.denoise, 1);
  assert.equal(clamped.defaults.seed, 4294967295);
  assert.equal(clamped.defaults.seedMode, 'random');
  assert.equal(clamped.defaults.sampler, '5');
  assert.equal(clamped.defaults.negativePrompt, '');

  // defaults 中显式写 null 时不会被 JSON / analysis 推导覆盖。
  const explicitNull = normalizeWorkflow({
    defaults: { width: null, steps: null, cfg: null, seedMode: 'last', seed: null },
  });
  assert.equal(explicitNull.defaults.width, null);
  assert.equal(explicitNull.defaults.height, null);
  assert.equal(explicitNull.defaults.steps, null);
  assert.equal(explicitNull.defaults.cfg, null);
  assert.equal(explicitNull.defaults.denoise, null);
  assert.equal(explicitNull.defaults.seedMode, 'last');
  assert.equal(explicitNull.defaults.seed, null);
  assert.equal(explicitNull.defaults.negativePrompt, '');
});

test('workflows: normalizeWorkflow 默认参数按 defaults > analysis.values > 旧字段 > 工作流 JSON 回退', () => {
  const fromAnalysisValues = normalizeWorkflow({
    analysis: {
      values: {
        width: 768, height: 1024, steps: 28, cfg: 6, sampler: 'dpmpp',
        scheduler: 'karras', negativePrompt: 'neg', denoise: 0.7, seedMode: 'fixed', seed: 99,
      },
    },
    loras: [{ nodeId: 'L', weight: '0.3' }],
  });
  assert.deepEqual(fromAnalysisValues.defaults, {
    width: 768,
    height: 1024,
    steps: 28,
    cfg: 6,
    sampler: 'dpmpp',
    scheduler: 'karras',
    negativePrompt: 'neg',
    denoise: 0.7,
    seedMode: 'fixed',
    seed: 99,
    loras: [{ nodeId: 'L', weight: 0.3, enabled: true }],
  });

  const fromOldFields = normalizeWorkflow({
    width: 800,
    steps: '15',
    seedMode: 'last',
    negativePrompt: 'old',
    loras: [{ nodeId: 'o', weight: 0.2 }],
  });
  assert.equal(fromOldFields.defaults.width, 800);
  assert.equal(fromOldFields.defaults.height, null);
  assert.equal(fromOldFields.defaults.steps, 15);
  assert.equal(fromOldFields.defaults.cfg, null);
  assert.equal(fromOldFields.defaults.seedMode, 'last');
  assert.equal(fromOldFields.defaults.negativePrompt, 'old');
  assert.deepEqual(fromOldFields.defaults.loras, [{ nodeId: 'o', weight: 0.2, enabled: true }]);

  const fromJson = normalizeWorkflow({ json: JSON.stringify(SIMPLE_API_JSON) });
  assert.deepEqual(fromJson.defaults, {
    width: 1024,
    height: 1024,
    steps: 24,
    cfg: 7,
    sampler: 'euler',
    scheduler: 'normal',
    negativePrompt: 'neg',
    denoise: 1,
    seedMode: 'random',
    seed: 123,
    loras: [],
  });

  const precedence = normalizeWorkflow({
    json: JSON.stringify(SIMPLE_API_JSON),
    analysis: { values: { width: 700, steps: 10 } },
    defaults: { width: 900 },
  });
  assert.equal(precedence.defaults.width, 900);
  assert.equal(precedence.defaults.steps, 10);
  assert.equal(precedence.defaults.height, 1024);
  assert.equal(precedence.defaults.cfg, 7);
});

test('workflows: defaultsFromAnalysis 生成默认参数并固定随机种子', () => {
  const derived = defaultsFromAnalysis({
    values: {
      width: '768', height: 1024, steps: '20.4', cfg: '5.5', sampler: 'euler',
      scheduler: 'normal', negativePrompt: 'neg', denoise: '0.5',
    },
    loras: [{ nodeId: 'n', weight: '0.8', enabled: false }],
    negativePrompt: 'top-level',
  });
  assert.deepEqual(derived, {
    width: 768,
    height: 1024,
    steps: 20,
    cfg: 5.5,
    sampler: 'euler',
    scheduler: 'normal',
    negativePrompt: 'neg',
    denoise: 0.5,
    seedMode: 'random',
    seed: null,
    loras: [{ nodeId: 'n', weight: 0.8, enabled: false }],
  });

  const fallback = defaultsFromAnalysis({
    negativePrompt: 'only',
    values: { steps: 10 },
    loras: null,
  });
  assert.deepEqual(fallback, {
    width: null,
    height: null,
    steps: 10,
    cfg: null,
    sampler: '',
    scheduler: '',
    negativePrompt: 'only',
    denoise: null,
    seedMode: 'random',
    seed: null,
    loras: [],
  });

  assert.deepEqual(defaultsFromAnalysis({ values: { loras: [{ nodeId: 'v' }] } }).loras, [
    { nodeId: 'v', weight: 1, enabled: true },
  ]);

  assert.deepEqual(defaultsFromAnalysis(null), {
    width: null,
    height: null,
    steps: null,
    cfg: null,
    sampler: '',
    scheduler: '',
    negativePrompt: '',
    denoise: null,
    seedMode: 'random',
    seed: null,
    loras: [],
  });
});

test('workflows: workflowSupportsReference 依据映射或 LoadImage 节点判断', () => {
  assert.equal(workflowSupportsReference(null), false);
  assert.equal(workflowSupportsReference(undefined), false);
  assert.equal(workflowSupportsReference('x'), false);
  assert.equal(workflowSupportsReference(42), false);
  assert.equal(workflowSupportsReference({}), false);
  assert.equal(workflowSupportsReference({ mapping: {} }), false);
  assert.equal(workflowSupportsReference({ mapping: { image: '  ' } }), false);
  assert.equal(workflowSupportsReference({ mapping: { image: '5' } }), true);
  assert.equal(workflowSupportsReference({ mapping: { image: 12 } }), true);

  assert.equal(workflowSupportsReference({
    json: JSON.stringify({ '1': { class_type: 'LoadImage', inputs: { image: 'x' } } }),
  }), true);
  assert.equal(workflowSupportsReference({
    json: { '1': { class_type: 'Load Image', inputs: {} } },
  }), true);
  assert.equal(workflowSupportsReference({
    json: { '1': { class_type: 'VHS_LoadImagePath', inputs: {} } },
  }), true);
  assert.equal(workflowSupportsReference({
    json: { '1': { class_type: 'LoraLoader', inputs: {} } },
  }), false);
  assert.equal(workflowSupportsReference({
    mapping: { image: '  ' },
    json: JSON.stringify({ '1': { class_type: 'LoadImage' } }),
  }), true);

  assert.equal(workflowSupportsReference({ json: 'not json' }), false);
  assert.equal(workflowSupportsReference({ json: '[]' }), false);
  assert.equal(workflowSupportsReference({ json: 'null' }), false);
  assert.equal(workflowSupportsReference({ json: { nodes: [] } }), false);
});

test('workflows: extractWorkflowName 去扩展名、去空白与回退', () => {
  assert.equal(extractWorkflowName('workflow.json'), 'workflow');
  assert.equal(extractWorkflowName('a/b.JSON'), 'a/b');
  assert.equal(extractWorkflowName('my.workflow.json'), 'my.workflow');
  assert.equal(extractWorkflowName('name'), 'name');
  assert.equal(extractWorkflowName('  trimmed  '), 'trimmed');
  assert.equal(extractWorkflowName(123), '123');
  assert.equal(extractWorkflowName(''), '导入的工作流');
  assert.equal(extractWorkflowName(null), '导入的工作流');
  assert.equal(extractWorkflowName(undefined, '备用名'), '备用名');
  assert.equal(extractWorkflowName('.json', '备用名'), '备用名');
});

test('workflows: analyzeWorkflow 对无效或非 API 输入返回 null', () => {
  assert.equal(analyzeWorkflow(null), null);
  assert.equal(analyzeWorkflow(undefined), null);
  assert.equal(analyzeWorkflow('not json'), null);
  assert.equal(analyzeWorkflow([]), null);
  assert.equal(analyzeWorkflow({ nodes: [], links: [] }), null);
  assert.equal(analyzeWorkflow({ '1': { class_type: 'A' } }), null);
  assert.equal(analyzeWorkflow({ '1': { class_type: 'A', inputs: 'bad' } }), null);
  assert.equal(analyzeWorkflow({ foo: { inputs: {} } }), null);
});

test('workflows: analyzeWorkflow 识别 KSamplerAdvanced / LoRA / 参考图等节点', () => {
  const analysis = analyzeWorkflow({
    '1': { class_type: 'CLIPTextEncode', inputs: { text_g: 'global', text_l: 'local' }, _meta: { title: 'Positive' } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: 'neg prompt' }, _meta: { title: 'Negative Prompt' } },
    '3': {
      class_type: 'KSamplerAdvanced',
      inputs: {
        noise_seed: 777, steps: 30, cfg: 6.5, sampler_name: 'dpmpp_2m', scheduler: 'karras',
        denoise: 0.55, positive: ['1', 0], negative: ['2', 0], latent_image: ['4', 0],
      },
    },
    '4': { class_type: 'EmptyLatentImage', inputs: { width: 832, height: 1216, batch_size: 2 } },
    '5': {
      class_type: 'Power Lora Loader (rgthree)',
      inputs: {
        lora_1: { lora: 'a.safetensors', strength: 0.7, on: true },
        lora_2: { lora: 'b.safetensors', strength: '0.4', on: false },
        model: ['6', 0],
      },
    },
    '6': { class_type: 'LoraLoader', inputs: { lora_name: 'c.safetensors', strength_model: 0.3, enabled: false } },
    '7': { class_type: 'LoadImage', inputs: { image: 'input.png' } },
    '8': { class_type: 'SaveImage', inputs: { images: ['3', 0] } },
  });

  assert.ok(analysis);
  const expectedLoras = [
    { nodeId: '5', key: 'lora_1', name: 'a.safetensors', weight: 0.7, enabled: true },
    { nodeId: '5', key: 'lora_2', name: 'b.safetensors', weight: 0.4, enabled: false },
    { nodeId: '6', name: 'c.safetensors', weight: 0.3, enabled: false },
  ];
  assert.deepEqual(analysis.mapping, {
    positive: '1',
    negative: '2',
    width: '4',
    height: '4',
    steps: '3',
    cfg: '3',
    sampler: '3',
    scheduler: '3',
    seed: '3',
    denoise: '3',
    batchSize: '4',
    image: '7',
    loras: expectedLoras,
  });
  assert.deepEqual(analysis.values, {
    steps: 30,
    cfg: 6.5,
    sampler: 'dpmpp_2m',
    width: 832,
    height: 1216,
    scheduler: 'karras',
    seed: 777,
    denoise: 0.55,
    batchSize: 2,
    negativePrompt: 'neg prompt',
    loras: expectedLoras,
  });
  assert.deepEqual(analysis.report, {
    detected: {
      positive: true,
      negative: true,
      width: true,
      height: true,
      steps: true,
      cfg: true,
      sampler: true,
      scheduler: true,
      seed: true,
      denoise: true,
      loras: 3,
      image: true,
    },
    missing: [],
    warnings: [],
    promptMappingRequired: false,
  });
  assert.equal(analysis.nodes.length, 8);
  assert.deepEqual(analysis.nodes[0], {
    id: '1', classType: 'CLIPTextEncode', title: 'Positive', inputs: ['text_g', 'text_l'],
  });
  assert.equal(analysis.nodes[7].classType, 'SaveImage');

  // 同时存在普通 KSampler 与 KSamplerAdvanced 时优先普通 KSampler。
  const prefersNormal = analyzeWorkflow({
    '1': { class_type: 'KSampler', inputs: { steps: 20 } },
    '2': { class_type: 'KSamplerAdvanced', inputs: { steps: 30 } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: 'x' } },
    '4': { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512 } },
  });
  assert.equal(prefersNormal.mapping.steps, '1');
  assert.equal(prefersNormal.mapping.sampler, '1');
  assert.equal(prefersNormal.values.steps, 20);
});

test('workflows: analyzeWorkflow 报告缺失项、参考图缺失与尺寸告警', () => {
  const minimal = analyzeWorkflow({
    '1': { class_type: 'CLIPTextEncode', inputs: { text: 'only' } },
  });
  assert.deepEqual(minimal.mapping, {
    positive: '1', negative: '', width: '', height: '', steps: '', cfg: '',
    sampler: '', scheduler: '', seed: '', denoise: '', batchSize: '', image: '', loras: [],
  });
  assert.deepEqual(minimal.report.detected, {
    positive: true, negative: false, width: false, height: false, steps: false,
    cfg: false, sampler: false, scheduler: false, seed: false, denoise: false, loras: 0, image: false,
  });
  assert.equal(minimal.report.missing.length, 8);
  assert.ok(minimal.report.missing.some((item) => /负向提示词/.test(item)));
  assert.equal(minimal.report.warnings.length, 3);
  assert.ok(minimal.report.warnings.some((item) => /种子/.test(item)));
  assert.ok(minimal.report.warnings.some((item) => /LoRA/.test(item)));
  assert.ok(minimal.report.warnings.some((item) => /KSampler/.test(item)));

  const badDims = analyzeWorkflow({
    '1': { class_type: 'CLIPTextEncode', inputs: { text: 'pos' } },
    '2': {
      class_type: 'KSampler',
      inputs: { steps: 20, cfg: 7, sampler_name: 'euler', seed: 1, latent_image: ['3', 0] },
    },
    '3': { class_type: 'EmptyLatentImage', inputs: { width: 1000, height: 1001 } },
    '4': { class_type: 'LoadImage', inputs: { foo: 'bar' } },
  });
  assert.equal(badDims.mapping.image, '4');
  assert.equal(badDims.mapping.negative, '');
  assert.equal(badDims.report.detected.image, true);
  assert.ok(badDims.report.missing.some((item) => /负向提示词/.test(item)));
  assert.ok(badDims.report.missing.some((item) => /调度器/.test(item)));
  assert.ok(badDims.report.missing.some((item) => /降噪参数/.test(item)));
  assert.ok(badDims.report.warnings.some((item) => /LoadImage 节点缺少 image 输入字段/.test(item)));
  assert.ok(badDims.report.warnings.some((item) => /不是 8 的倍数/.test(item)));
});

test('workflows: analyzeWorkflow 通过标题与 text_g/text_l 识别正负提示词', () => {
  const labelNegative = analyzeWorkflow({
    '1': { class_type: 'CLIPTextEncode', inputs: { text_g: 'neg via g' }, title: 'Negative' },
    '2': { class_type: 'CLIPTextEncode', inputs: { text_l: 'pos via l' } },
    '3': { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512 } },
  });
  assert.equal(labelNegative.mapping.negative, '1');
  assert.equal(labelNegative.mapping.positive, '2');
  assert.equal(labelNegative.mapping.width, '3');
  assert.equal(labelNegative.values.negativePrompt, 'neg via g');
  assert.equal(labelNegative.report.detected.negative, true);
  assert.equal(labelNegative.report.detected.positive, true);

  const textNegative = analyzeWorkflow({
    '1': { class_type: 'CLIPTextEncode', inputs: { text_l: '负向描述' } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text_g: '正向描述' } },
    '3': { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512 } },
  });
  assert.equal(textNegative.mapping.negative, '1');
  assert.equal(textNegative.mapping.positive, '2');
  assert.equal(textNegative.values.negativePrompt, '负向描述');
});

console.log(`\n${passed} workflows-extra tests passed.`);
