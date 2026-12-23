/** 生图相关的纯函数 / 常量：不依赖 React，不读写全局状态。 */
import { IMAGE_SIZE_PRESETS, normalizeImageLoras, snapImageDimension } from './imageOptions.js';

export const IMAGE_SIZE_LABELS = {
  '1024x1024': '正方形 · 1:1',
  '1024x1536': '竖幅 · 2:3',
  '1536x1024': '横幅 · 3:2',
  '768x1360': '竖屏 · 9:16',
  '1024x1792': '竖屏大图 · 1024×1792',
  '1792x1024': '宽屏 · 16:9',
};

/** 云端接口（OpenAI 兼容/Gemini 等）支持的标准尺寸；768×1360 等自定义尺寸只用于 ComfyUI/SD/自定义接口。 */
export const CLOUD_IMAGE_SIZE_KEYS = ['1024x1024', '1024x1536', '1536x1024', '1024x1792', '1792x1024'];
const CLOUD_IMAGE_SIZE_SET = new Set(CLOUD_IMAGE_SIZE_KEYS);
export const isCloudStandardImageSize = (value) => CLOUD_IMAGE_SIZE_SET.has(String(value || ''));

export const parseStudioSizeValue = (value, fallback = { width: 1024, height: 1024 }) => {
  const match = String(value || '').match(/^(\d+)x(\d+)$/i);
  if (!match) return { ...fallback };
  return { width: snapImageDimension(Number(match[1])), height: snapImageDimension(Number(match[2])) };
};

export const defaultWorkflowLoras = (workflow) => {
  const defaults = workflow?.defaults?.loras;
  if (Array.isArray(defaults)) return normalizeImageLoras(defaults);
  const mapping = workflow?.mapping?.loras;
  return normalizeImageLoras((Array.isArray(mapping) ? mapping : []).map((item) => ({ ...item, enabled: true })));
};

/** 保留完整 LoRA 列表（含 enabled:false），由主进程决定禁用/权重；不在 App 侧过滤掉禁用项。 */
export const activeWorkflowLoras = (workflow) => defaultWorkflowLoras(workflow);

export const normalizeSeedValue = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return null;
  return Math.min(4294967295, Math.max(0, Math.round(numeric)));
};

export const normalizeDenoiseValue = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return null;
  return Math.min(1, Math.max(0, numeric));
};

export const chatImageParamsOf = (item, fallbackWidth = 1024, fallbackHeight = 1024) => {
  const width = snapImageDimension(Number(item?.width) || fallbackWidth || 1024);
  const height = snapImageDimension(Number(item?.height) || fallbackHeight || 1024);
  const seed = normalizeSeedValue(item?.seed);
  return {
    width, height,
    negativePrompt: item?.negativePrompt || undefined,
    ...(seed !== null ? { seed, seedMode: 'fixed' } : {}),
  };
};

export const nearestStandardImageSize = (width, height) => {
  const standards = IMAGE_SIZE_PRESETS.filter((item) => CLOUD_IMAGE_SIZE_SET.has(`${item.width}x${item.height}`));
  if (!standards.length) return { width: 1024, height: 1024 };
  const ratio = Number(width) / Math.max(1, Number(height));
  return standards.reduce((best, item) => {
    const bestDiff = Math.abs(Math.log((best.width / best.height) / ratio));
    const diff = Math.abs(Math.log((item.width / item.height) / ratio));
    return diff < bestDiff ? item : best;
  }, standards[0]);
};

export const normalizeImageSizeForProvider = (provider, sizeValue = '1024x1024') => {
  const parsed = parseStudioSizeValue(sizeValue || '1024x1024');
  const customAllowed = ['comfyui', 'sd-webui', 'custom-image'].includes(provider?.kind || '');
  if (customAllowed) return `${parsed.width}x${parsed.height}`;
  if (CLOUD_IMAGE_SIZE_SET.has(`${parsed.width}x${parsed.height}`)) return `${parsed.width}x${parsed.height}`;
  const target = nearestStandardImageSize(parsed.width, parsed.height);
  return `${target.width}x${target.height}`;
};

/** 从提示词中移除之前由方案追加的后缀（与 insertPromptFragment 一样忽略大小写/空白差异，并要求词边界）。 */
export const removePromptFragment = (current, fragment) => {
  const text = String(current || '');
  const value = String(fragment || '').trim();
  if (!text || !value) return text;
  const escapeRegExp = (part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tokens = value.split(/\s+/).filter(Boolean).map(escapeRegExp);
  if (!tokens.length) return text;
  const startIsWord = /^[\p{L}\p{N}_]/u.test(value);
  const endIsWord = /[\p{L}\p{N}_]$/u.test(value);
  const pattern = `${startIsWord ? '(?<![\\p{L}\\p{N}_])' : ''}${tokens.join('\\s+')}${endIsWord ? '(?![\\p{L}\\p{N}_])' : ''}`;
  const match = new RegExp(pattern, 'iu').exec(text);
  if (!match) return text;
  const index = match.index;
  const before = text.slice(0, index).replace(/[,\s]+$/g, '');
  const after = text.slice(index + match[0].length).replace(/^[,\s]+/g, '');
  return [before, after].filter(Boolean).join(', ').replace(/\s*,\s*,+\s*/g, ', ').trim();
};

/** 工作流默认参数 + 上次使用的尺寸/参数 → 工作室当前参数。ignoreLastUsed 用于“恢复工作流默认”。 */
export const studioParamsFromWorkflow = (workflow, lastUsed, options = {}) => {
  const last = !options.ignoreLastUsed && lastUsed && typeof lastUsed === 'object' && !Array.isArray(lastUsed) ? lastUsed : null;
  const defaults = workflow?.defaults && typeof workflow.defaults === 'object' ? workflow.defaults : {};
  const pick = (key, fallback) => {
    if (last && Object.prototype.hasOwnProperty.call(last, key) && last[key] !== undefined) return last[key];
    if (defaults[key] !== undefined && defaults[key] !== null && defaults[key] !== '') return defaults[key];
    return fallback;
  };
  return {
    width: pick('width', null),
    height: pick('height', null),
    qualityMode: pick('qualityMode', 'standard'),
    steps: pick('steps', null),
    cfg: pick('cfg', null),
    sampler: pick('sampler', ''),
    scheduler: pick('scheduler', ''),
    seedMode: pick('seedMode', 'random'),
    seed: pick('seed', null),
    denoise: pick('denoise', null),
    negativePrompt: last ? String(last.negativePrompt ?? '') : String(defaults.negativePrompt ?? ''),
    loras: Array.isArray(last?.loras) ? normalizeImageLoras(last.loras) : defaultWorkflowLoras(workflow),
  };
};

/** 仅“严格固定数量”模式需要补图校验；auto/story/soft:N 都允许自然少配或不配。 */
export const parseFixedImageCount = (value) => {
  if (String(value ?? 'auto').trim().startsWith('soft:')) return 0;
  const raw = String(value ?? 'auto');
  if (raw === 'off' || raw === 'auto' || raw === 'story') return 0;
  const numeric = Math.round(Number(raw));
  return Number.isFinite(numeric) && numeric >= 1 ? numeric : 0;
};

/** 图片显示地址：优先内存里的 dataUrl，其次本地文件协议。 */
export const imageSrc = (image) => {
  if (!image) return '';
  if (image.dataUrl) return image.dataUrl;
  if (image.file) return `mingle-image://images/${encodeURIComponent(image.file)}?v=3`;
  return image.url || '';
};

/** 生图缓存键：相同提示词/参数/接口/工作流版本/种子/cacheScope 才复用缓存。 */
export const imageCacheKeyOf = (item) => {
  if (!item) return '';
  const prompt = String(item.prompt || '').trim();
  if (!prompt) return '';
  const loras = Array.isArray(item.loras) ? item.loras : [];
  return [
    item.providerId || '', item.workflowId || '', item.workflowStamp || '', item.model || '',
    `${item.requestWidth || item.width || ''}x${item.requestHeight || item.height || ''}`, String(item.negativePrompt || '').trim(),
    String(item.steps ?? ''), String(item.cfg ?? ''), String(item.sampler ?? ''), String(item.scheduler ?? ''),
    String(item.seed ?? ''), String(item.denoise ?? ''),
    item.upscaleEnabled === false ? 'no-upscale' : 'upscale',
    String(item.cacheScope || ''),
    item.usedReference ? 'ref' : '', String(item.referenceName || ''), String(item.referenceStamp || ''),
    JSON.stringify(loras), prompt,
  ].join('|');
};

export const findCachedImage = (task, images) => {
  const key = imageCacheKeyOf(task);
  if (!key) return null;
  return (images || []).find((img) => imageCacheKeyOf(img) === key) || null;
};

/** 只裁剪较旧的已完成任务，排队中/生成中的任务绝不丢弃。 */
export const trimImageTasks = (tasks) => {
  const list = Array.isArray(tasks) ? tasks : [];
  const activeIds = new Set(list.filter((task) => task && (task.status === 'queued' || task.status === 'running')).map((task) => task.id));
  const finished = list.filter((task) => task && task.status !== 'queued' && task.status !== 'running');
  const keepFinished = new Set(finished.slice(-60).map((task) => task.id));
  return list.filter((task) => task && (activeIds.has(task.id) || keepFinished.has(task.id)));
};
