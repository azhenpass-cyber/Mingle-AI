export const WORKFLOW_CATEGORIES = ['写实人像', '二次元角色', '商品图', '通用', '自定义'];

const IMAGE_NODE_PATTERN = /loadimage|load image|vhs_loadimage|loadimagepath/i;
const SEED_MODES = ['random', 'fixed', 'last'];

const stamp = () => new Date().toISOString();
const newId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `wf-${Date.now()}-${Math.random().toString(16).slice(2)}`);
const hasOwn = (target, key) => Boolean(target) && Object.prototype.hasOwnProperty.call(target, key);

export function inspectWorkflowFormat(input) {
  let value = input;
  if (typeof input === 'string') {
    try { value = JSON.parse(input); }
    catch { return { format: 'invalid', message: 'Invalid JSON.' }; }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { format: 'unsupported', message: 'JSON top level must be an object.' };
  if (Array.isArray(value.nodes) && Array.isArray(value.links)) return { format: 'canvas', nodeCount: value.nodes.length, message: 'ComfyUI canvas workflow detected. Export with Save (API Format), then import that JSON.' };
  const nodes = Object.entries(value).filter(([, node]) => node && typeof node === 'object' && !Array.isArray(node) && node.inputs && typeof node.inputs === 'object' && typeof (node.class_type || node.type) === 'string');
  if (nodes.length) return { format: 'api', nodeCount: nodes.length };
  return { format: 'unsupported', message: 'No ComfyUI API nodes were found. Export API Format JSON and confirm it contains executable nodes.' };
}

function toFiniteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

function clampNumber(value, min, max, integer = false) {
  const num = toFiniteNumber(value);
  if (num === null) return null;
  const rounded = integer ? Math.round(num) : num;
  return Math.min(max, Math.max(min, rounded));
}

function normalizeText(value) {
  return value === undefined || value === null ? '' : String(value);
}

/** 规范化 LoRA 数组：默认要求 nodeId；defaults 中始终补齐 enabled 布尔值，mapping 中仅保留已有 enabled。 */
function normalizeLoraList(rawList, { requireNode = true, alwaysEnabled = false } = {}) {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .filter((item) => item && typeof item === 'object' && (!requireNode || String(item.nodeId ?? '').trim() !== ''))
    .map((item) => {
      const weight = toFiniteNumber(item.weight);
      const lora = { nodeId: String(item.nodeId ?? '') };
      if (item.key !== undefined && item.key !== null && String(item.key) !== '') lora.key = String(item.key);
      if (item.name !== undefined && item.name !== null && String(item.name) !== '') lora.name = String(item.name);
      lora.weight = weight === null ? 1 : weight;
      if (alwaysEnabled) lora.enabled = item.enabled !== false;
      else if (item.enabled !== undefined) lora.enabled = item.enabled !== false;
      return lora;
    });
}

export function normalizeMapping(raw) {
  const m = raw && typeof raw === 'object' ? raw : {};
  const str = (value) => (value === undefined || value === null ? '' : String(value));
  const mapping = {
    positive: str(m.positive),
    negative: str(m.negative),
    promptInput: str(m.promptInput),
    negativePromptInput: str(m.negativePromptInput),
    noNegative: m.noNegative === true,
    width: str(m.width),
    height: str(m.height),
    steps: str(m.steps),
    cfg: str(m.cfg),
    sampler: str(m.sampler),
    scheduler: str(m.scheduler),
    seed: str(m.seed),
    denoise: str(m.denoise),
    batchSize: str(m.batchSize),
    image: str(m.image),
    loras: normalizeLoraList(m.loras, { requireNode: true }),
  };
  // 保留调用方写入的未知/手动字段（例如节点输入字段覆盖），避免归一化后丢失。
  for (const key of Object.keys(m)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (!hasOwn(mapping, key)) mapping[key] = m[key];
  }
  return mapping;
}

/**
 * 校验提示词节点映射是否完整。
 * 自动识别成功但映射被清空、或自定义工作流没有映射时，都会返回明确提示。
 */
export function promptMappingIssues(mapping) {
  const m = mapping && typeof mapping === 'object' ? mapping : {};
  const positive = String(m.positive ?? '').trim();
  const negative = String(m.negative ?? '').trim();
  const issues = [];
  if (!positive) issues.push('请先在工作流中心指定正向提示词节点');
  if (m.noNegative !== true && !negative) issues.push('请指定负向提示词节点，或确认此工作流没有负向节点');
  return issues;
}

function pickValue(defs, others, field) {
  // defaults 中只要显式存在（包括 null / ''）就以它为准，避免用户清空默认值后被再次推导覆盖。
  if (defs && typeof defs === 'object' && hasOwn(defs, field) && defs[field] !== undefined) {
    return { found: true, value: defs[field] };
  }
  for (const source of others) {
    if (source && typeof source === 'object' && hasOwn(source, field) && source[field] !== undefined && source[field] !== null && source[field] !== '') {
      return { found: true, value: source[field] };
    }
  }
  return { found: false, value: undefined };
}

/** 规范化工作流默认生成参数；缺失时依次从 raw.defaults、raw.analysis.values、旧字段及工作流 JSON 推导。 */
function normalizeDefaults(raw) {
  const w = raw && typeof raw === 'object' ? raw : {};
  const defs = w.defaults && typeof w.defaults === 'object' && !Array.isArray(w.defaults) ? w.defaults : null;
  const analysisValues = w.analysis && typeof w.analysis === 'object' && w.analysis.values && typeof w.analysis.values === 'object' ? w.analysis.values : null;
  let jsonCache;
  const readJsonAnalysis = () => {
    if (jsonCache !== undefined) return jsonCache;
    jsonCache = null;
    try {
      const text = typeof w.json === 'string' ? w.json : (w.json && typeof w.json === 'object' ? JSON.stringify(w.json) : '');
      if (text) {
        const analysis = analyzeWorkflow(text);
        if (analysis) jsonCache = analysis;
      }
    } catch { /* ignore */ }
    return jsonCache;
  };
  const pick = (field) => {
    const direct = pickValue(defs, [analysisValues, w], field);
    if (direct.found) return direct.value;
    const values = readJsonAnalysis()?.values;
    if (values && hasOwn(values, field) && values[field] !== undefined && values[field] !== null && values[field] !== '') return values[field];
    return undefined;
  };

  let lorasSource = [];
  if (defs && hasOwn(defs, 'loras') && Array.isArray(defs.loras)) lorasSource = defs.loras;
  else if (Array.isArray(w.analysis?.loras)) lorasSource = w.analysis.loras;
  else if (Array.isArray(analysisValues?.loras)) lorasSource = analysisValues.loras;
  else if (Array.isArray(w.loras)) lorasSource = w.loras;
  else lorasSource = readJsonAnalysis()?.loras || [];

  const seedModeRaw = pick('seedMode');
  const negativePromptRaw = pick('negativePrompt');

  return {
    width: clampNumber(pick('width'), 64, 8192, true),
    height: clampNumber(pick('height'), 64, 8192, true),
    steps: clampNumber(pick('steps'), 1, 200, true),
    cfg: clampNumber(pick('cfg'), 0, 30),
    sampler: normalizeText(pick('sampler')),
    scheduler: normalizeText(pick('scheduler')),
    negativePrompt: negativePromptRaw === undefined || negativePromptRaw === null ? '' : String(negativePromptRaw),
    denoise: clampNumber(pick('denoise'), 0, 1),
    seedMode: SEED_MODES.includes(seedModeRaw) ? seedModeRaw : 'random',
    seed: clampNumber(pick('seed'), 0, 4294967295, true),
    loras: normalizeLoraList(lorasSource, { requireNode: true, alwaysEnabled: true }),
  };
}

export function normalizeWorkflow(raw) {
  const w = raw && typeof raw === 'object' ? raw : {};
  return {
    id: typeof w.id === 'string' && w.id ? w.id : newId(),
    name: String(w.name || '').trim() || '未命名工作流',
    category: String(w.category || '').trim() || '通用',
    json: typeof w.json === 'string' ? w.json : JSON.stringify(w.json || {}, null, 2),
    mapping: normalizeMapping(w.mapping),
    mappingManual: Boolean(w.mappingManual),
    defaults: normalizeDefaults(w),
    pinned: Boolean(w.pinned),
    createdAt: typeof w.createdAt === 'string' && w.createdAt ? w.createdAt : stamp(),
    updatedAt: typeof w.updatedAt === 'string' && w.updatedAt ? w.updatedAt : stamp(),
  };
}

/** 由 analyzeWorkflow 的结果生成工作流默认生成参数（种子模式固定为 random，seed 为 null）。 */
export function defaultsFromAnalysis(analysis) {
  const values = analysis && typeof analysis === 'object' && analysis.values && typeof analysis.values === 'object' ? analysis.values : {};
  const lorasSource = Array.isArray(analysis?.loras) ? analysis.loras : (Array.isArray(values.loras) ? values.loras : []);
  return normalizeDefaults({
    defaults: {
      width: values.width,
      height: values.height,
      steps: values.steps,
      cfg: values.cfg,
      sampler: values.sampler,
      scheduler: values.scheduler,
      negativePrompt: values.negativePrompt ?? analysis?.negativePrompt ?? '',
      denoise: values.denoise,
      seedMode: 'random',
      seed: null,
      loras: lorasSource,
    },
  });
}

/** 判断工作流是否支持参考图（显式映射了参考图节点，或 JSON 中存在 LoadImage 类节点）。 */
export function workflowSupportsReference(workflow) {
  if (!workflow || typeof workflow !== 'object') return false;
  const mapped = workflow.mapping?.image;
  if (mapped !== undefined && mapped !== null && String(mapped).trim() !== '') return true;
  try {
    const wf = typeof workflow.json === 'string' ? JSON.parse(workflow.json) : workflow.json;
    if (!wf || typeof wf !== 'object' || Array.isArray(wf)) return false;
    return Object.values(wf).some((node) => node && typeof node === 'object' && IMAGE_NODE_PATTERN.test(String(node.class_type || node.type || '')));
  } catch { return false; }
}

/** 解析 ComfyUI API 格式工作流，自动识别提示词 / 宽高 / 采样参数 / LoRA / 参考图等节点。 */
export function analyzeWorkflow(jsonText) {
  let wf;
  try { wf = typeof jsonText === 'string' ? JSON.parse(jsonText) : jsonText; } catch { return null; }
  if (!wf || typeof wf !== 'object' || Array.isArray(wf)) return null;
  if (inspectWorkflowFormat(wf).format !== 'api') return null;
  const entries = Object.entries(wf).filter(([, node]) => node && typeof node === 'object' && node.inputs && typeof node.inputs === 'object');
  if (!entries.length) return null;
  const cls = (node) => String(node.class_type || node.type || '');
  const label = (node) => String(node.title || node._meta?.title || '');
  const hasInput = (node, key) => Boolean(node && node.inputs && typeof node.inputs === 'object' && hasOwn(node.inputs, key));
  const scalar = (value) => (value === undefined || value === null || typeof value === 'object' ? '' : value);
  const refId = (ref) => (Array.isArray(ref) && ref.length ? String(ref[0]) : '');
  const promptText = (node) => {
    if (!node || !node.inputs || typeof node.inputs !== 'object') return '';
    if (typeof node.inputs.text === 'string') return node.inputs.text;
    if (typeof node.inputs.text_g === 'string') return node.inputs.text_g;
    if (typeof node.inputs.text_l === 'string') return node.inputs.text_l;
    return '';
  };

  const encoders = entries.filter(([, node]) => /cliptextencode/i.test(cls(node)));
  const isNegative = ([, node]) => /negative|uncond|负/i.test(`${label(node)} ${promptText(node)}`);

  const sampler = entries.find(([, node]) => /ksampler/i.test(cls(node)) && !/advanced/i.test(cls(node))) || entries.find(([, node]) => /ksampler/i.test(cls(node)));
  const samplerId = sampler?.[0] || '';
  const samplerNode = sampler?.[1] || null;
  const samplerInputs = samplerNode?.inputs || {};
  // API 格式里 KSampler 的 positive / negative / latent_image 直接引用上游节点 ID，优先按连线识别
  const positiveRef = refId(samplerInputs.positive);
  const negativeRef = refId(samplerInputs.negative);
  const latentRef = refId(samplerInputs.latent_image);
  const encoderById = (nodeId) => encoders.find(([id]) => id === nodeId);
  const negative = (negativeRef && encoderById(negativeRef)) || encoders.find((entry) => isNegative(entry));
  const positive = (positiveRef && encoderById(positiveRef)) || encoders.find(([nodeId]) => nodeId !== negative?.[0]);
  const latent = (latentRef && entries.find(([nodeId]) => nodeId === latentRef))
    || entries.find(([, node]) => /emptylatentimage|emptysd3latentimage|emptylatent/i.test(cls(node)));
  const latentNode = latent?.[1] || null;
  const latentInputs = latentNode?.inputs || {};

  // 调度器：优先取 KSampler 的 scheduler 输入，否则找独立的 scheduler 节点
  let schedulerId = '';
  let schedulerValue = '';
  if (hasInput(samplerNode, 'scheduler')) {
    schedulerId = samplerId;
    schedulerValue = scalar(samplerInputs.scheduler);
  } else {
    const schedulerNode = entries.find(([, node]) => /scheduler/i.test(cls(node)) && !/ksampler/i.test(cls(node)));
    if (schedulerNode) {
      schedulerId = schedulerNode[0];
      const si = schedulerNode[1].inputs || {};
      schedulerValue = scalar(si.scheduler ?? si.scheduler_name ?? si.name);
    }
  }

  // 种子：KSampler 的 seed / noise_seed；否则找 RandomNoise 等噪声节点
  let seedId = '';
  let seedValue = '';
  if (hasInput(samplerNode, 'seed')) {
    seedId = samplerId;
    seedValue = scalar(samplerInputs.seed);
  } else if (hasInput(samplerNode, 'noise_seed')) {
    seedId = samplerId;
    seedValue = scalar(samplerInputs.noise_seed);
  } else {
    const noiseNode = entries.find(([, node]) => /randomnoise|noise/i.test(cls(node)) && (hasInput(node, 'noise_seed') || hasInput(node, 'seed')))
      || entries.find(([, node]) => hasInput(node, 'noise_seed'));
    if (noiseNode) {
      seedId = noiseNode[0];
      const ni = noiseNode[1].inputs || {};
      seedValue = scalar(hasInput(noiseNode[1], 'noise_seed') ? ni.noise_seed : ni.seed);
    }
  }

  // 降噪：KSampler 的 denoise；否则找其它带 denoise 的采样器节点
  let denoiseId = '';
  let denoiseValue = '';
  if (hasInput(samplerNode, 'denoise')) {
    denoiseId = samplerId;
    denoiseValue = scalar(samplerInputs.denoise);
  } else {
    const denoiseNode = entries.find(([, node]) => /sampler/i.test(cls(node)) && hasInput(node, 'denoise'));
    if (denoiseNode) {
      denoiseId = denoiseNode[0];
      denoiseValue = scalar(denoiseNode[1].inputs.denoise);
    }
  }

  // 宽高 / 批量大小：来自 latent 节点
  const widthValue = scalar(latentInputs.width);
  const heightValue = scalar(latentInputs.height);
  const batchNode = latentNode && hasInput(latentNode, 'batch_size')
    ? latent
    : (entries.find(([, node]) => /emptylatent|latent/i.test(cls(node)) && hasInput(node, 'batch_size')) || null);
  const batchSizeValue = batchNode ? scalar(batchNode[1].inputs.batch_size) : '';

  // 参考图：LoadImage 类节点，优先存在 inputs.image 的节点
  const imageCandidates = entries.filter(([, node]) => IMAGE_NODE_PATTERN.test(cls(node)));
  const imageNode = imageCandidates.find(([, node]) => hasInput(node, 'image'))
    || imageCandidates.find(([, node]) => Object.keys(node.inputs || {}).some((key) => /image/i.test(key)))
    || imageCandidates[0]
    || null;

  const loras = entries.flatMap(([nodeId, node]) => {
    const kind = cls(node);
    const inputs = node.inputs || {};
    if (/power\s*lora\s*loader/i.test(kind)) {
      return Object.entries(inputs)
        .filter(([key, value]) => /^lora_\d+$/i.test(key) && value && typeof value === 'object' && value.lora)
        .map(([key, value]) => {
          const strength = toFiniteNumber(value.strength);
          return {
            nodeId,
            key,
            name: String(value.lora || ''),
            weight: strength === null ? 1 : strength,
            enabled: value.on !== false,
          };
        });
    }
    if (/loraloader/i.test(kind)) {
      const strength = toFiniteNumber(inputs.strength_model);
      return [{
        nodeId,
        name: String(inputs.lora_name || ''),
        weight: strength === null ? 1 : strength,
        enabled: inputs.enabled !== false && inputs.on !== false,
      }];
    }
    return [];
  });

  const stepsValue = scalar(samplerInputs.steps);
  const cfgValue = scalar(samplerInputs.cfg);
  const samplerValue = scalar(samplerInputs.sampler_name);

  const nodes = entries.map(([nodeId, node]) => ({
    id: nodeId,
    classType: cls(node),
    title: label(node),
    inputs: Object.keys(node.inputs || {}),
  }));

  const mapping = {
    positive: positive?.[0] || '',
    negative: negative?.[0] || '',
    width: latent?.[0] || '',
    height: latent?.[0] || '',
    steps: samplerId,
    cfg: samplerId,
    sampler: samplerId,
    scheduler: schedulerId,
    seed: seedId,
    denoise: denoiseId,
    batchSize: batchNode?.[0] || '',
    image: imageNode?.[0] || '',
    loras: loras.map((item) => ({
      nodeId: item.nodeId,
      ...(item.key ? { key: item.key } : {}),
      name: item.name,
      weight: item.weight,
      enabled: item.enabled !== false,
    })),
  };

  const values = {
    steps: stepsValue,
    cfg: cfgValue,
    sampler: samplerValue,
    width: widthValue,
    height: heightValue,
    scheduler: schedulerValue,
    seed: seedValue,
    denoise: denoiseValue,
    batchSize: batchSizeValue,
    negativePrompt: negative ? promptText(negative[1]) : '',
    loras,
  };

  const detected = {
    positive: Boolean(positive),
    negative: Boolean(negative),
    width: widthValue !== '',
    height: heightValue !== '',
    steps: stepsValue !== '',
    cfg: cfgValue !== '',
    sampler: samplerValue !== '',
    scheduler: schedulerValue !== '',
    seed: seedValue !== '',
    denoise: denoiseValue !== '',
    loras: loras.length,
    image: Boolean(imageNode),
  };

  const missing = [];
  const warnings = [];
  if (!detected.positive) missing.push('未找到正向提示词节点（CLIPTextEncode），请在工作流中心手动指定');
  if (!detected.negative) missing.push('未找到负向提示词节点（CLIPTextEncode），请在工作流中心手动指定或确认此工作流没有负向节点');
  if (!detected.width && !detected.height) missing.push('未找到宽高节点，将使用工作室尺寸');
  else {
    if (!detected.width) missing.push('未找到宽度节点，将使用工作室尺寸');
    if (!detected.height) missing.push('未找到高度节点，将使用工作室尺寸');
  }
  if (!detected.steps) missing.push('未找到采样步数（steps），将沿用工作流默认值');
  if (!detected.cfg) missing.push('未找到 CFG 参数（cfg），将沿用工作流默认值');
  if (!detected.sampler) missing.push('未找到采样器（sampler_name），将沿用工作流默认值');
  if (!detected.scheduler) missing.push('未找到调度器（scheduler），将沿用工作流默认值');
  if (!detected.denoise) missing.push('未找到降噪参数（denoise），图生图将沿用工作流默认值');
  if (!detected.image) missing.push('未找到参考图 LoadImage 节点，图生图不可用');

  if (!detected.seed) warnings.push('未找到种子参数（seed / noise_seed），每次生成将使用随机种子');
  if (!detected.loras) warnings.push('未检测到 LoRA 节点；如果工作流不需要 LoRA 可以忽略');
  if (!sampler) warnings.push('未找到 KSampler 节点，采样参数可能无法自动映射');
  if (imageNode && !hasInput(imageNode[1], 'image')) warnings.push('LoadImage 节点缺少 image 输入字段，请检查参考图映射');
  if (detected.width && detected.height) {
    const widthNum = Number(widthValue);
    const heightNum = Number(heightValue);
    if (Number.isFinite(widthNum) && Number.isFinite(heightNum) && (widthNum % 8 !== 0 || heightNum % 8 !== 0)) {
      warnings.push(`工作流尺寸 ${widthNum}×${heightNum} 不是 8 的倍数，ComfyUI 可能会自动取整`);
    }
  }

  const promptMappingRequired = !detected.positive || !detected.negative;
  const report = { detected, missing, warnings, promptMappingRequired };

  return { nodes, loras, mapping, values, report };
}

export function extractWorkflowName(filename, fallback = '导入的工作流') {
  const base = String(filename || '').replace(/\.json$/i, '').trim();
  return base || fallback;
}
