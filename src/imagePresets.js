/**
 * 我的生图方案（image presets）纯函数数据模型。
 *
 * 只做规范化、创建、合并、应用、排序与摘要，不依赖 React / DOM / localStorage。
 * 持久化与状态更新由 App 层负责；所有导出函数都不会修改传入对象。
 */

const DEFAULT_PRESET_NAME = '未命名生图方案';
const DEFAULT_WIDTH = 1024;
const DEFAULT_HEIGHT = 1024;
const MIN_DIMENSION = 64;
const MAX_DIMENSION = 8192;
const QUALITY_MODES = ['fast', 'standard', 'high'];
const SEED_MODES = ['random', 'fixed', 'last'];
const QUALITY_SHORT_LABELS = { fast: '快速', standard: '标准', high: '高质量' };

const stamp = () => new Date().toISOString();
const newId = () => (globalThis.crypto?.randomUUID
  ? globalThis.crypto.randomUUID()
  : `ip-${Date.now()}-${Math.random().toString(16).slice(2)}`);

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** 只接受字符串/有限数字，unknown、对象、布尔值等一律视为空文本。 */
function toText(value) {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

const trimmedText = (value) => toText(value).trim();

/** 转成有限数字；空串、空白、布尔值、NaN、Infinity 等返回 null。 */
function toFiniteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return null;
    const numeric = Number(text);
    return Number.isFinite(numeric) ? numeric : null;
  }
  return null;
}

function normalizeDimension(value, fallback) {
  const numeric = toFiniteNumber(value);
  if (numeric === null) return fallback;
  return Math.min(MAX_DIMENSION, Math.max(MIN_DIMENSION, Math.round(numeric)));
}

function normalizeQualityMode(value) {
  const text = trimmedText(value).toLowerCase();
  return QUALITY_MODES.includes(text) ? text : 'standard';
}

function normalizeSeedMode(value) {
  const text = trimmedText(value).toLowerCase();
  return SEED_MODES.includes(text) ? text : 'random';
}

function normalizePinned(value) {
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'true' || text === '1' || text === 'on' || text === 'yes') return true;
    if (text === 'false' || text === '0' || text === 'off' || text === 'no' || text === '') return false;
  }
  return Boolean(value);
}

function normalizeTimestamp(value, fallback) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text || fallback;
}

/**
 * LoRA 规范化：丢弃非对象 / 缺少 nodeId 的条目，按 nodeId + key 去重（保留首次出现），
 * weight 统一为数字（默认 1），enabled 仅在显式为 false 时停用。
 */
function normalizeLoras(rawLoras) {
  if (!Array.isArray(rawLoras)) return [];
  const seen = new Set();
  const loras = [];
  for (const item of rawLoras) {
    if (!isPlainObject(item)) continue;
    const nodeId = trimmedText(item.nodeId);
    if (!nodeId) continue;
    const key = trimmedText(item.key);
    const dedupeKey = `${nodeId}\u0000${key}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    const name = trimmedText(item.name);
    const weight = toFiniteNumber(item.weight);
    loras.push({
      nodeId,
      ...(key ? { key } : {}),
      ...(name ? { name } : {}),
      weight: weight === null ? 1 : weight,
      enabled: item.enabled !== false,
    });
  }
  return loras;
}

/** 从 "1024x1536" / "1024×1536" 这类工作室字段中解析宽高（仅作为 create 的兼容回退）。 */
function parseDimensions(value) {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)$/i);
  if (!match) return null;
  return { width: Number(match[1]), height: Number(match[2]) };
}

export function normalizeImagePreset(raw) {
  const source = isPlainObject(raw) ? raw : {};
  const now = stamp();
  const createdAt = normalizeTimestamp(source.createdAt, normalizeTimestamp(source.updatedAt, now));
  const updatedAt = normalizeTimestamp(source.updatedAt, createdAt);
  return {
    id: trimmedText(source.id) || newId(),
    name: trimmedText(source.name) || DEFAULT_PRESET_NAME,
    pinned: normalizePinned(source.pinned),
    providerId: trimmedText(source.providerId),
    workflowId: trimmedText(source.workflowId),
    width: normalizeDimension(source.width, DEFAULT_WIDTH),
    height: normalizeDimension(source.height, DEFAULT_HEIGHT),
    qualityMode: normalizeQualityMode(source.qualityMode),
    steps: toFiniteNumber(source.steps),
    cfg: toFiniteNumber(source.cfg),
    sampler: trimmedText(source.sampler),
    scheduler: trimmedText(source.scheduler),
    seedMode: normalizeSeedMode(source.seedMode),
    seed: toFiniteNumber(source.seed),
    denoise: toFiniteNumber(source.denoise),
    negativePrompt: toText(source.negativePrompt),
    loras: normalizeLoras(source.loras),
    promptSuffix: toText(source.promptSuffix),
    createdAt,
    updatedAt,
  };
}

/**
 * 从工作室当前值创建新方案：只取白名单字段，生成新 id，不继承 values 里的 id / pinned / 时间戳。
 * values 可带 providerOptions / workflowOptions 等额外字段，会被忽略；
 * 兼容工作室的 dimensions（"宽x高"）、negative、activeImageProviderId / activeWorkflowId 别名。
 */
export function createImagePresetFromStudio(name, values = {}) {
  const source = isPlainObject(values) ? values : {};
  const parsedSize = parseDimensions(source.dimensions);
  const pickDimension = (field) => {
    const value = source[field];
    if (value !== undefined && value !== null && value !== '') return value;
    return parsedSize ? parsedSize[field] : undefined;
  };
  const negativePrompt = source.negativePrompt !== undefined && source.negativePrompt !== null
    ? source.negativePrompt
    : source.negative;
  const pickText = (primary, fallback) => (
    primary !== undefined && primary !== null && primary !== '' ? primary : fallback
  );
  const now = stamp();
  return normalizeImagePreset({
    id: newId(),
    name,
    pinned: false,
    providerId: pickText(source.providerId, source.activeImageProviderId),
    workflowId: pickText(source.workflowId, source.activeWorkflowId),
    width: pickDimension('width'),
    height: pickDimension('height'),
    qualityMode: source.qualityMode,
    steps: source.steps,
    cfg: source.cfg,
    sampler: source.sampler,
    scheduler: source.scheduler,
    seedMode: source.seedMode,
    seed: source.seed,
    denoise: source.denoise,
    negativePrompt,
    loras: source.loras,
    promptSuffix: source.promptSuffix,
    createdAt: now,
    updatedAt: now,
  });
}

/**
 * 合并旧方案：过滤非法条目、normalize、按 id 去重（保留首次出现），并让置顶方案排在前面。
 * 非数组输入返回 []。
 */
export function mergeImagePresets(saved) {
  const list = Array.isArray(saved)
    ? saved
    : (isPlainObject(saved) && Array.isArray(saved.presets) ? saved.presets : []);
  const seen = new Set();
  const merged = [];
  for (const item of list) {
    if (!isPlainObject(item)) continue;
    const preset = normalizeImagePreset(item);
    if (seen.has(preset.id)) continue;
    seen.add(preset.id);
    merged.push(preset);
  }
  return [...merged.filter((preset) => preset.pinned), ...merged.filter((preset) => !preset.pinned)];
}

/** 生成可直接 spread 到工作室状态的白名单字段（不含 id / name / pinned / 时间戳）。 */
export function applyImagePreset(preset) {
  const normalized = normalizeImagePreset(preset);
  return {
    providerId: normalized.providerId,
    workflowId: normalized.workflowId,
    width: normalized.width,
    height: normalized.height,
    qualityMode: normalized.qualityMode,
    steps: normalized.steps,
    cfg: normalized.cfg,
    sampler: normalized.sampler,
    scheduler: normalized.scheduler,
    seedMode: normalized.seedMode,
    seed: normalized.seed,
    denoise: normalized.denoise,
    negativePrompt: normalized.negativePrompt,
    loras: normalized.loras.map((lora) => ({ ...lora })),
    promptSuffix: normalized.promptSuffix,
  };
}

function timestampValue(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return 0;
  const time = Date.parse(text);
  return Number.isFinite(time) ? time : 0;
}

/**
 * 排序：置顶优先 → recentIds 顺序 → updatedAt 倒序（再按原顺序稳定兜底）。
 * 返回新数组（元素为 normalize 后的新对象）。
 */
export function sortImagePresets(presets, recentIds = []) {
  const recentRank = new Map();
  for (const rawId of Array.isArray(recentIds) ? recentIds : []) {
    const id = trimmedText(rawId);
    if (!id || recentRank.has(id)) continue;
    recentRank.set(id, recentRank.size);
  }
  const entries = (Array.isArray(presets) ? presets : [])
    .filter(isPlainObject)
    .map((item, index) => {
      const preset = normalizeImagePreset(item);
      return { preset, index, time: timestampValue(preset.updatedAt) };
    });
  entries.sort((a, b) => {
    if (a.preset.pinned !== b.preset.pinned) return a.preset.pinned ? -1 : 1;
    const aRank = recentRank.has(a.preset.id) ? recentRank.get(a.preset.id) : Infinity;
    const bRank = recentRank.has(b.preset.id) ? recentRank.get(b.preset.id) : Infinity;
    if (aRank !== bRank) return aRank - bRank;
    if (a.time !== b.time) return b.time - a.time;
    return a.index - b.index;
  });
  return entries.map((entry) => entry.preset);
}

function formatNumber(value) {
  if (!Number.isFinite(value)) return '';
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toFixed(2)));
}

/** 列表里的短摘要，例如 "Moss 写实 · 832×1216 · 24步/CFG 5"；缺失的项自动省略或回退到质量档位。 */
export function presetSummary(preset) {
  const normalized = normalizeImagePreset(preset);
  const parts = [normalized.name, `${normalized.width}×${normalized.height}`];
  const { steps, cfg } = normalized;
  if (steps !== null && cfg !== null) parts.push(`${formatNumber(steps)}步/CFG ${formatNumber(cfg)}`);
  else if (steps !== null) parts.push(`${formatNumber(steps)}步`);
  else if (cfg !== null) parts.push(`CFG ${formatNumber(cfg)}`);
  else parts.push(QUALITY_SHORT_LABELS[normalized.qualityMode] || QUALITY_SHORT_LABELS.standard);
  return parts.join(' · ');
}
