import assert from 'node:assert/strict';
import {
  analyzeWorkflow,
  inspectWorkflowFormat,
  normalizeMapping,
  normalizeWorkflow,
  promptMappingIssues,
} from '../src/workflows.js';
import workflowPrompt from '../workflowPrompt.cjs';

const { applyPromptMapping, resolvePromptFields, resolvePromptNode } = workflowPrompt;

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

const CLIP_POS = { class_type: 'CLIPTextEncode', inputs: { text: 'positive' }, _meta: { title: 'Positive' } };
const CLIP_NEG = { class_type: 'CLIPTextEncode', inputs: { text: 'negative' }, _meta: { title: 'Negative' } };
const KSAMPLER = {
  class_type: 'KSampler',
  inputs: {
    seed: 1, steps: 20, cfg: 7, sampler_name: 'euler', scheduler: 'normal', denoise: 1,
    positive: ['pos', 0], negative: ['neg', 0], latent_image: ['latent', 0],
  },
};
const LATENT = { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512, batch_size: 1 } };

function largeWorkflow() {
  const wf = {
    pos: CLIP_POS,
    neg: CLIP_NEG,
    sampler: KSAMPLER,
    latent: LATENT,
  };
  for (let i = 0; i < 60; i += 1) {
    wf[`custom-${i}`] = {
      class_type: `MyUnknownNode${i}`,
      inputs: { prompt: `unknown-${i}`, model: ['sampler', 0], custom_setting: i },
      _meta: { title: `自定义节点 ${i}` },
    };
  }
  return wf;
}

test('workflow-open: 50+ 未知节点与标准节点一起导入，未知节点不丢失', () => {
  const wf = largeWorkflow();
  const inspection = inspectWorkflowFormat(wf);
  assert.equal(inspection.format, 'api');
  assert.equal(inspection.nodeCount, 64);

  const analysis = analyzeWorkflow(wf);
  assert.ok(analysis);
  assert.equal(analysis.nodes.length, 64);
  for (let i = 0; i < 60; i += 1) {
    const node = analysis.nodes.find((item) => item.id === `custom-${i}`);
    assert.ok(node, `custom-${i} should be kept`);
    assert.equal(node.classType, `MyUnknownNode${i}`);
    assert.ok(node.inputs.includes('prompt'));
  }
  assert.equal(analysis.mapping.positive, 'pos');
  assert.equal(analysis.mapping.negative, 'neg');
  assert.equal(analysis.report.promptMappingRequired, false);
});

test('workflow-open: 画布格式仍拒绝并保留 Save (API Format) 提示', () => {
  const canvas = inspectWorkflowFormat({ nodes: [{ id: 1, type: 'CLIPTextEncode' }], links: [] });
  assert.equal(canvas.format, 'canvas');
  assert.match(canvas.message, /Save \(API Format\)/);
  assert.equal(inspectWorkflowFormat('{bad json').format, 'invalid');

  const analysis = analyzeWorkflow({ nodes: [{ id: 1 }], links: [] });
  assert.equal(analysis, null);
});

test('workflow-open: 全自定义编码器/采样器可导入，promptMappingRequired 为 true 且不抛异常', () => {
  const custom = {
    compose: { class_type: 'PromptComposerUltra', inputs: { prompt: 'pos', text: 'also pos' } },
    sampler: { class_type: 'MegaSamplerX', inputs: { prompt: 'neg', steps: 30, cfg: 4 } },
    latent: { class_type: 'EmptyLatentImageX', inputs: { width: 768, height: 1024 } },
  };
  assert.equal(inspectWorkflowFormat(custom).format, 'api');
  const analysis = analyzeWorkflow(custom);
  assert.ok(analysis);
  assert.equal(analysis.mapping.positive, '');
  assert.equal(analysis.mapping.negative, '');
  assert.equal(analysis.report.promptMappingRequired, true);
  assert.ok(analysis.report.missing.some((item) => /正向提示词节点/.test(item)));
  assert.ok(analysis.report.missing.some((item) => /负向提示词节点/.test(item)));
  assert.equal(analysis.nodes.length, 3);

  const workflow = normalizeWorkflow({ name: '自定义工作流', json: JSON.stringify(custom) });
  assert.equal(workflow.json, JSON.stringify(custom));
  assert.equal(workflow.mapping.positive, '');
  assert.equal(workflow.mapping.noNegative, false);
});

test('workflow-open: normalizeMapping 保留节点 ID、提示词字段、noNegative 与未知字段', () => {
  const mapping = normalizeMapping({
    positive: 'node-pos',
    negative: 'node-neg',
    promptInput: 'prompt',
    negativePromptInput: 'negative_text',
    noNegative: true,
    width: '42',
    steps: '28',
    loras: [{ nodeId: 'lora-1', weight: '0.6', enabled: false }],
    customField: { a: 1 },
    extra: 'keep',
  });
  assert.equal(mapping.positive, 'node-pos');
  assert.equal(mapping.negative, 'node-neg');
  assert.equal(mapping.promptInput, 'prompt');
  assert.equal(mapping.negativePromptInput, 'negative_text');
  assert.equal(mapping.noNegative, true);
  assert.equal(mapping.width, '42');
  assert.equal(mapping.steps, '28');
  assert.deepEqual(mapping.loras, [{ nodeId: 'lora-1', weight: 0.6, enabled: false }]);
  assert.deepEqual(mapping.customField, { a: 1 });
  assert.equal(mapping.extra, 'keep');
  assert.equal(normalizeMapping({ noNegative: 'true' }).noNegative, false);

  const workflow = normalizeWorkflow({
    json: '{}',
    mapping: {
      positive: 'node-pos', negative: 'node-neg', promptInput: 'prompt',
      negativePromptInput: 'negative_text', noNegative: true, extra: 'keep',
    },
  });
  assert.equal(workflow.mapping.positive, 'node-pos');
  assert.equal(workflow.mapping.negative, 'node-neg');
  assert.equal(workflow.mapping.promptInput, 'prompt');
  assert.equal(workflow.mapping.negativePromptInput, 'negative_text');
  assert.equal(workflow.mapping.noNegative, true);
  assert.equal(workflow.mapping.extra, 'keep');
});

test('workflow-open: 手动映射任意节点可保存与归一化，节点 ID 不要求 CLIPTextEncode', () => {
  const workflow = normalizeWorkflow({
    name: '手动映射',
    json: JSON.stringify({
      'prompt-node': { class_type: 'MyPromptNode', inputs: { prompt: 'old' } },
      'negative-node': { class_type: 'MyNegativeNode', inputs: { negative: 'old' } },
    }),
    mappingManual: true,
    mapping: {
      positive: 'prompt-node',
      negative: 'negative-node',
      promptInput: 'prompt',
      negativePromptInput: 'negative',
      noNegative: false,
    },
  });
  assert.equal(workflow.mapping.positive, 'prompt-node');
  assert.equal(workflow.mapping.negative, 'negative-node');
  assert.equal(workflow.mapping.promptInput, 'prompt');
  assert.equal(workflow.mapping.negativePromptInput, 'negative');
  assert.equal(workflow.mapping.noNegative, false);
});

test('workflow-open: 提示词输入字段自动判断 text / prompt / text_g / text_l / positive / negative', () => {
  assert.deepEqual(resolvePromptFields({ text: 'x' }, 'positive'), { fields: ['text'], error: '' });
  assert.deepEqual(resolvePromptFields({ prompt: 'x' }, 'positive'), { fields: ['prompt'], error: '' });
  assert.deepEqual(resolvePromptFields({ text_g: 'g', text_l: 'l' }, 'positive'), { fields: ['text_g', 'text_l'], error: '' });
  assert.deepEqual(resolvePromptFields({ positive: 'x' }, 'positive'), { fields: ['positive'], error: '' });
  assert.deepEqual(resolvePromptFields({ negative: 'x' }, 'negative'), { fields: ['negative'], error: '' });
  assert.deepEqual(resolvePromptFields({ text: 't', prompt: 'p' }, 'positive'), { fields: ['text'], error: '' });
  assert.deepEqual(resolvePromptFields({ prompt: 'p', text_g: 'g' }, 'negative'), { fields: ['prompt'], error: '' });
});

test('workflow-open: 找不到常见字段时保留用户指定字段，否则给出清晰错误', () => {
  const custom = { custom_prompt: 'x', keep: 1 };
  const fallback = resolvePromptFields(custom, 'positive');
  assert.deepEqual(fallback.fields, []);
  assert.match(fallback.error, /没有常见提示词输入字段/);

  assert.deepEqual(resolvePromptFields(custom, 'positive', 'custom_prompt'), { fields: ['custom_prompt'], error: '' });
  assert.match(resolvePromptFields({ text: 'x' }, 'positive', 'missing').error, /不存在字段「missing」/);
  // 已存在的字段（包括连线数组）按用户映射写入，与旧主进程行为一致。
  assert.deepEqual(resolvePromptFields({ text_g: ['linked', 0] }, 'positive'), { fields: ['text_g'], error: '' });
});

test('workflow-open: 自定义节点分别写入正向/负向字段，其余输入与未知节点保持不变', () => {
  const wf = {
    'p-node': { class_type: 'CustomPromptNode', inputs: { custom_text: 'old', keep: 'yes' } },
    'n-node': { class_type: 'CustomNegativeNode', inputs: { neg_text: 'oldneg', keep2: 1 } },
    unrelated: { class_type: 'WeirdNestedNode', inputs: { foo: ['p-node', 0], bar: { nested: true } } },
  };
  const unrelatedBefore = structuredClone(wf.unrelated);
  applyPromptMapping(wf, {
    prompt: 'hello',
    negativePrompt: 'bad',
    mapping: { positive: 'p-node', negative: 'n-node', promptInput: 'custom_text', negativePromptInput: 'neg_text' },
  });
  assert.equal(wf['p-node'].inputs.custom_text, 'hello');
  assert.equal(wf['p-node'].inputs.keep, 'yes');
  assert.equal(wf['n-node'].inputs.neg_text, 'bad');
  assert.equal(wf['n-node'].inputs.keep2, 1);
  assert.deepEqual(wf.unrelated, unrelatedBefore);

  // SDXL 自动字段：未指定字段时同时写 text_g / text_l；显式指定时只写指定字段。
  const sdxlAuto = { p: { class_type: 'CLIPTextEncodeSDXL', inputs: { text_g: 'g', text_l: 'l' } } };
  applyPromptMapping(sdxlAuto, { prompt: 'both', mapping: { positive: 'p' } });
  assert.equal(sdxlAuto.p.inputs.text_g, 'both');
  assert.equal(sdxlAuto.p.inputs.text_l, 'both');

  const sdxlExplicit = { p: { class_type: 'CLIPTextEncodeSDXL', inputs: { text_g: 'g', text_l: 'l' } } };
  applyPromptMapping(sdxlExplicit, { prompt: 'only-g', mapping: { positive: 'p', promptInput: 'text_g' } });
  assert.equal(sdxlExplicit.p.inputs.text_g, 'only-g');
  assert.equal(sdxlExplicit.p.inputs.text_l, 'l');
});

test('workflow-open: noNegative 跳过负向；传入负向但找不到负向节点时清晰报错', () => {
  const wf = {
    p: { class_type: 'CustomPrompt', inputs: { text: 'old-pos' } },
    n: { class_type: 'CustomNegative', inputs: { text: 'old-neg' } },
  };
  applyPromptMapping(wf, {
    prompt: 'new-pos',
    negativePrompt: 'new-neg',
    mapping: { positive: 'p', negative: 'n', noNegative: true },
  });
  assert.equal(wf.p.inputs.text, 'new-pos');
  assert.equal(wf.n.inputs.text, 'old-neg');

  const positiveOnly = { p: { class_type: 'CustomPrompt', inputs: { text: 'old-pos' } } };
  assert.throws(
    () => applyPromptMapping(positiveOnly, { prompt: 'new-pos', negativePrompt: 'new-neg', mapping: { positive: 'p' } }),
    /请选择负向提示词节点，或确认此工作流没有负向节点/,
  );
  assert.doesNotThrow(() => applyPromptMapping(
    { p: { class_type: 'CustomPrompt', inputs: { text: 'old-pos' } } },
    { prompt: 'new-pos', mapping: { positive: 'p' } },
  ));
  assert.doesNotThrow(() => applyPromptMapping(
    { p: { class_type: 'CustomPrompt', inputs: { text: 'old-pos' } } },
    { prompt: 'new-pos', negativePrompt: 'new-neg', mapping: { positive: 'p', noNegative: true } },
  ));
});

test('workflow-open: 正向缺失、显式映射失效与字段不存在时明确报错且不写错位置', () => {
  assert.throws(
    () => applyPromptMapping({ other: { class_type: 'Other', inputs: { text: 'x' } } }, { prompt: 'P', mapping: {} }),
    /请先在工作流中心选择正向提示词节点/,
  );
  assert.throws(
    () => applyPromptMapping({ other: { class_type: 'Other', inputs: { text: 'x' } } }, { prompt: 'P', mapping: { positive: 'missing-node' } }),
    /没有找到映射的正向提示词节点 #missing-node/,
  );

  const wf = { p: { class_type: 'CustomPrompt', inputs: { text: 'old', other: 'keep' } } };
  assert.throws(
    () => applyPromptMapping(wf, { prompt: 'P', mapping: { positive: 'p', promptInput: 'missing-field' } }),
    /不存在字段「missing-field」/,
  );
  assert.equal(wf.p.inputs.text, 'old');
  assert.equal(wf.p.inputs.other, 'keep');
});

test('workflow-open: 旧工作流无新字段时兼容，CLIPTextEncode 回退与显式映射优先', () => {
  const legacy = {
    '1': { class_type: 'CLIPTextEncode', inputs: { text: 'old-pos' }, _meta: { title: 'Positive' } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: 'old-neg' }, _meta: { title: 'Negative' } },
    '3': KSAMPLER,
  };
  const analysis = analyzeWorkflow(legacy);
  assert.ok(analysis);
  const oldMapping = { ...analysis.mapping };
  assert.equal('promptInput' in oldMapping, false);
  assert.equal('noNegative' in oldMapping, false);

  const normalized = normalizeWorkflow({ name: '旧工作流', json: JSON.stringify(legacy), mapping: oldMapping, mappingManual: true });
  assert.equal(normalized.mapping.positive, '1');
  assert.equal(normalized.mapping.negative, '2');
  assert.equal(normalized.mapping.promptInput, '');
  assert.equal(normalized.mapping.negativePromptInput, '');
  assert.equal(normalized.mapping.noNegative, false);
  assert.deepEqual(promptMappingIssues(normalized.mapping), []);

  const legacyClone = structuredClone(legacy);
  applyPromptMapping(legacyClone, { prompt: 'NEW-POS', negativePrompt: 'NEW-NEG', mapping: normalized.mapping });
  assert.equal(legacyClone['1'].inputs.text, 'NEW-POS');
  assert.equal(legacyClone['2'].inputs.text, 'NEW-NEG');

  // 完全没有新字段、mapping 为空时仍可回退旧 CLIPTextEncode。
  const fallback = structuredClone(legacy);
  applyPromptMapping(fallback, { prompt: 'P', negativePrompt: 'N', mapping: {} });
  assert.equal(fallback['1'].inputs.text, 'P');
  assert.equal(fallback['2'].inputs.text, 'N');

  // 显式映射到自定义节点时优先于 CLIPTextEncode。
  const withCustom = {
    '1': { class_type: 'CLIPTextEncode', inputs: { text: 'clip-old' }, _meta: { title: 'Positive' } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: 'clip-neg' }, _meta: { title: 'Negative' } },
    custom: { class_type: 'MyPromptNode', inputs: { prompt: 'custom-old' } },
  };
  applyPromptMapping(withCustom, { prompt: 'EXPLICIT', negativePrompt: 'NEG', mapping: { positive: 'custom', negative: '2', promptInput: 'prompt' } });
  assert.equal(withCustom.custom.inputs.prompt, 'EXPLICIT');
  assert.equal(withCustom['1'].inputs.text, 'clip-old');
  assert.equal(withCustom['2'].inputs.text, 'NEG');
});

test('workflow-open: 校验提示词映射完整性（正向必选、负向必须选择或显式无负向）', () => {
  assert.deepEqual(promptMappingIssues({ positive: 'p', negative: 'n' }), []);
  assert.deepEqual(promptMappingIssues({ positive: 'p', negative: '', noNegative: true }), []);
  assert.deepEqual(promptMappingIssues({ positive: 'p', negative: '' }), ['请指定负向提示词节点，或确认此工作流没有负向节点']);
  assert.deepEqual(promptMappingIssues({ positive: '', negative: 'n' }), ['请先在工作流中心指定正向提示词节点']);
  assert.deepEqual(promptMappingIssues({ positive: '', negative: '', noNegative: true }), ['请先在工作流中心指定正向提示词节点']);
});

test('workflow-open: resolvePromptNode 显式/回退解析结果与缺失标记', () => {
  const wf = {
    '1': { class_type: 'CLIPTextEncode', inputs: { text: 'pos' }, _meta: { title: 'Positive' } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: 'neg' }, _meta: { title: 'Negative' } },
    custom: { class_type: 'MyPromptNode', inputs: { prompt: 'x' } },
  };
  assert.equal(resolvePromptNode(wf, { positive: 'custom' }, 'positive').nodeId, 'custom');
  assert.equal(resolvePromptNode(wf, { positive: 'custom' }, 'positive').explicit, true);
  assert.equal(resolvePromptNode(wf, { positive: 'custom' }, 'positive').missing, false);

  const explicitMissing = resolvePromptNode(wf, { positive: 'nope' }, 'positive');
  assert.equal(explicitMissing.node, null);
  assert.equal(explicitMissing.explicit, true);
  assert.equal(explicitMissing.missing, true);

  const fallbackPositive = resolvePromptNode(wf, {}, 'positive');
  assert.equal(fallbackPositive.nodeId, '1');
  assert.equal(fallbackPositive.explicit, false);
  const fallbackNegative = resolvePromptNode(wf, {}, 'negative');
  assert.equal(fallbackNegative.nodeId, '2');
  assert.equal(fallbackNegative.explicit, false);
});

test('workflow-open: 大工作流手动映射只改提示词字段，其余 60 个未知节点原样保留', () => {
  const wf = largeWorkflow();
  wf['custom-0'] = { class_type: 'MyUnknownNode0', inputs: { text: 'prompt-field', extra: 'keep' } };
  const before = structuredClone(wf);
  applyPromptMapping(wf, {
    prompt: 'OPEN',
    negativePrompt: 'NEG',
    mapping: { positive: 'custom-0', negative: 'custom-1', promptInput: 'text', negativePromptInput: 'prompt' },
  });
  assert.equal(wf['custom-0'].inputs.text, 'OPEN');
  assert.equal(wf['custom-1'].inputs.prompt, 'NEG');
  for (let i = 2; i < 60; i += 1) {
    assert.deepEqual(wf[`custom-${i}`], before[`custom-${i}`], `custom-${i} should be untouched`);
  }
  assert.deepEqual(wf.pos, before.pos);
  assert.deepEqual(wf.neg, before.neg);
});

console.log(`\n${passed} workflow-open tests passed.`);
