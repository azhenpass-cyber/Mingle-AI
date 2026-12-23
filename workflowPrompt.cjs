'use strict';

// ComfyUI 提示词映射纯逻辑（CJS，不依赖 Electron，便于 main.cjs 与无界面测试共用）。
// 只负责“把 AI 提示词写到哪个节点的哪个输入字段”；不识别/改写模型、LoRA、自定义加载器或采样器。

const POSITIVE_FIELDS = ['text', 'prompt', 'text_g', 'text_l', 'positive'];
const NEGATIVE_FIELDS = ['text', 'prompt', 'text_g', 'text_l', 'negative'];

const hasOwn = (target, key) => Boolean(target) && Object.prototype.hasOwnProperty.call(target, key);
const classTypeOf = (node) => String(node?.class_type || node?.type || '');
const titleOf = (node) => String(node?.title || node?._meta?.title || '');

function isNode(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isPromptField(inputs, key) {
  // 与旧实现一致：显式/自动选中的字段直接写入，即使原值是连线数组（用户手动映射即表示要覆盖）。
  return hasOwn(inputs, key);
}

/**
 * 解析节点应写入的提示词输入字段。
 * - preferred 非空：只写该字段；字段不存在时返回 error。
 * - preferred 为空：按 text/prompt/text_g/text_l/positive|negative 顺序自动判断；
 *   SDXL 同时存在 text_g + text_l 时保持旧行为，两个都写。
 */
function resolvePromptFields(inputs, kind = 'positive', preferred = '') {
  if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) {
    return { fields: [], error: '节点没有 inputs 对象，无法写入提示词。' };
  }
  const rawPreferred = preferred === undefined || preferred === null ? '' : String(preferred).trim();
  if (rawPreferred) {
    if (!hasOwn(inputs, rawPreferred)) return { fields: [], error: `节点 inputs 中不存在字段「${rawPreferred}」。` };
    return { fields: [rawPreferred], error: '' };
  }
  if (!isPromptField(inputs, 'text') && !isPromptField(inputs, 'prompt')) {
    const sdxlFields = ['text_g', 'text_l'].filter((key) => isPromptField(inputs, key));
    if (sdxlFields.length) return { fields: sdxlFields, error: '' };
  }
  const order = kind === 'negative' ? NEGATIVE_FIELDS : POSITIVE_FIELDS;
  for (const field of order) {
    if (isPromptField(inputs, field)) return { fields: [field], error: '' };
  }
  return {
    fields: [],
    error: '节点没有常见提示词输入字段（text / prompt / text_g / text_l / positive / negative），请在工作流中心填写输入字段。',
  };
}

/**
 * 找到提示词节点：优先显式映射；为空时兼容旧工作流，自动查找 CLIPTextEncode。
 * 返回 { nodeId, node, explicit, missing }，不抛出异常。
 */
function resolvePromptNode(workflow, mapping, kind) {
  const safeMapping = isNode(mapping) ? mapping : {};
  const key = kind === 'negative' ? 'negative' : 'positive';
  const explicitId = String(safeMapping[key] ?? '').trim();
  if (explicitId) {
    const node = isNode(workflow) && hasOwn(workflow, explicitId) ? workflow[explicitId] : null;
    return { nodeId: explicitId, node: isNode(node) ? node : null, explicit: true, missing: !isNode(node) };
  }
  if (!isNode(workflow)) return { nodeId: '', node: null, explicit: false, missing: true };
  const entries = Object.entries(workflow).filter(([, node]) => isNode(node) && isNode(node.inputs));
  const encoders = entries.filter(([, node]) => /cliptextencode/i.test(classTypeOf(node)));
  if (!encoders.length) return { nodeId: '', node: null, explicit: false, missing: true };
  const isNegativeLike = (node) => /negative|uncond|负/i.test(`${titleOf(node)} ${typeof node.inputs?.text === 'string' ? node.inputs.text : ''}`);
  const negative = encoders.find(([, node]) => isNegativeLike(node));
  if (kind === 'negative') {
    return negative
      ? { nodeId: negative[0], node: negative[1], explicit: false, missing: false }
      : { nodeId: '', node: null, explicit: false, missing: true };
  }
  const positive = encoders.find(([nodeId, node]) => nodeId !== negative?.[0] && !isNegativeLike(node))
    || encoders.find(([nodeId]) => nodeId !== negative?.[0]);
  return positive
    ? { nodeId: positive[0], node: positive[1], explicit: false, missing: false }
    : { nodeId: '', node: null, explicit: false, missing: true };
}

function writePrompt(binding, value, kind, preferred) {
  const label = kind === 'negative' ? '负向' : '正向';
  const result = resolvePromptFields(binding.node.inputs, kind, preferred);
  if (result.error) throw new Error(`节点 #${binding.nodeId} 无法写入${label}提示词：${result.error}`);
  for (const field of result.fields) binding.node.inputs[field] = value;
  return result.fields;
}

/**
 * 应用正向/负向提示词映射（原地修改 workflow 副本）。
 * - 正向节点必填；显式映射失效时报错，不静默回退。
 * - mapping.noNegative === true 时完全跳过负向注入。
 * - 负向未映射时兼容旧工作流回退 CLIPTextEncode；若传入了负向提示词却找不到节点，明确报错。
 * - promptInput / negativePromptInput 分别控制正/负向字段；字段不存在时报错，避免写错位置。
 */
function applyPromptMapping(workflow, input) {
  if (!isNode(workflow)) throw new Error('ComfyUI 工作流不是有效的 JSON。');
  const safeInput = isNode(input) ? input : {};
  const mapping = isNode(safeInput.mapping) ? safeInput.mapping : {};
  const positive = resolvePromptNode(workflow, mapping, 'positive');
  if (!positive.node) {
    if (positive.explicit) throw new Error(`工作流里没有找到映射的正向提示词节点 #${positive.nodeId}，请在工作流中心重新选择。`);
    throw new Error('请先在工作流中心选择正向提示词节点');
  }
  writePrompt(positive, safeInput.prompt, 'positive', mapping.promptInput);

  if (mapping.noNegative === true) return workflow;

  const negative = resolvePromptNode(workflow, mapping, 'negative');
  const negativeProvided = safeInput.negativePrompt !== undefined && safeInput.negativePrompt !== null;
  if (!negative.node) {
    // 兼容旧调用：没有负向节点时，未传或空字符串的负向提示词不视为“需要负向注入”，避免误报。
    if (negativeProvided && String(safeInput.negativePrompt).trim() !== '') {
      if (negative.explicit) throw new Error(`工作流里没有找到映射的负向提示词节点 #${negative.nodeId}，请选择负向提示词节点，或确认此工作流没有负向节点。`);
      throw new Error('请选择负向提示词节点，或确认此工作流没有负向节点');
    }
    return workflow;
  }
  if (negativeProvided) writePrompt(negative, String(safeInput.negativePrompt), 'negative', mapping.negativePromptInput);
  return workflow;
}

module.exports = {
  resolvePromptFields,
  resolvePromptNode,
  applyPromptMapping,
};
