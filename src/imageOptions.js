/** 生图尺寸 / 质量 / 种子等纯函数工具，无任何依赖，可被 App、工作流中心与测试直接引用。 */

export const SIZE_SNAP_MULTIPLE = 8;
export const MIN_IMAGE_DIMENSION = 64;
export const MAX_IMAGE_DIMENSION = 8192;

/** 尺寸预设（扁平数组，按 group 分组；group 可为「常用」「SDXL 推荐」「SD1.5 推荐」）。 */
export const IMAGE_SIZE_PRESETS = [
  { id: 'common-square-1024', label: '正方形 1024×1024', width: 1024, height: 1024, group: '常用' },
  { id: 'common-portrait-1024x1536', label: '竖幅 1024×1536', width: 1024, height: 1536, group: '常用' },
  { id: 'common-landscape-1536x1024', label: '横幅 1536×1024', width: 1536, height: 1024, group: '常用' },
  { id: 'common-916-768x1360', label: '竖屏 9:16 · 768×1360（默认）', width: 768, height: 1360, group: '常用' },
  { id: 'common-tall-1024x1792', label: '竖屏大图 1024×1792', width: 1024, height: 1792, group: '常用' },
  { id: 'common-wide-1792x1024', label: '宽屏 1792×1024', width: 1792, height: 1024, group: '常用' },

  { id: 'sdxl-portrait-832x1216', label: 'SDXL 832×1216', width: 832, height: 1216, group: 'SDXL 推荐' },
  { id: 'sdxl-landscape-1216x832', label: 'SDXL 1216×832', width: 1216, height: 832, group: 'SDXL 推荐' },
  { id: 'sdxl-portrait-896x1152', label: 'SDXL 896×1152', width: 896, height: 1152, group: 'SDXL 推荐' },
  { id: 'sdxl-landscape-1152x896', label: 'SDXL 1152×896', width: 1152, height: 896, group: 'SDXL 推荐' },
  { id: 'sdxl-tall-768x1344', label: 'SDXL 768×1344', width: 768, height: 1344, group: 'SDXL 推荐' },

  { id: 'sd15-portrait-512x768', label: 'SD1.5 512×768', width: 512, height: 768, group: 'SD1.5 推荐' },
  { id: 'sd15-landscape-768x512', label: 'SD1.5 768×512', width: 768, height: 512, group: 'SD1.5 推荐' },
  { id: 'sd15-square-512x512', label: 'SD1.5 512×512', width: 512, height: 512, group: 'SD1.5 推荐' },
  { id: 'sd15-square-768x768', label: 'SD1.5 768×768', width: 768, height: 768, group: 'SD1.5 推荐' },
];

export const QUALITY_PRESETS = [
  { id: 'fast', label: '快速', description: '约 0.6× 步数，适合试稿' },
  { id: 'standard', label: '标准', description: '保持工作流默认步数，平衡速度与质量' },
  { id: 'high', label: '高质量', description: '约 1.5× 步数' },
];

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/** 把尺寸吸附到 multiple 的倍数，并 clamp 到 [min, max] 范围内（结果同样对齐到 multiple）。 */
export function snapImageDimension(value, { multiple = SIZE_SNAP_MULTIPLE, min = MIN_IMAGE_DIMENSION, max = MAX_IMAGE_DIMENSION } = {}) {
  const unitCandidate = Math.round(Number(multiple));
  const unit = Number.isFinite(unitCandidate) && unitCandidate > 0 ? unitCandidate : SIZE_SNAP_MULTIPLE;
  const minCandidate = Number(min);
  const maxCandidate = Number(max);
  const minValue = Number.isFinite(minCandidate) ? minCandidate : MIN_IMAGE_DIMENSION;
  const maxValue = Number.isFinite(maxCandidate) ? maxCandidate : MAX_IMAGE_DIMENSION;
  const low = Math.ceil(Math.max(0, minValue) / unit) * unit;
  const high = Math.floor(Math.max(low, maxValue) / unit) * unit;
  const n = Number(value);
  if (!Number.isFinite(n)) return clamp(low, low, high);
  return clamp(Math.round(n / unit) * unit, low, high);
}

/** 把宽高换算为百万像素，例如 1024×1024 → "1.0 MP"，512×768 → "0.39 MP"。 */
export function formatMegapixels(width, height) {
  const w = Number(width);
  const h = Number(height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return '';
  const mp = (w * h) / 1000000;
  if (mp >= 1) return `${mp.toFixed(1)} MP`;
  return `${mp.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')} MP`;
}

/** 校验并吸附图片尺寸；warnings 说明过大 / 过小 / 非 8 倍数等调整，ok 表示原尺寸无需任何调整。 */
export function validateImageSize(width, height) {
  const warnings = [];
  const rawW = width === '' || width === null || width === undefined ? NaN : Number(width);
  const rawH = height === '' || height === null || height === undefined ? NaN : Number(height);

  const check = (value, label) => {
    const snapped = snapImageDimension(Number.isFinite(value) ? value : NaN);
    if (!Number.isFinite(value)) {
      warnings.push(`${label}无效，已使用 ${snapped}px`);
      return;
    }
    const rounded = Math.round(value);
    if (rounded < MIN_IMAGE_DIMENSION) {
      warnings.push(`${label} ${rounded}px 小于最小值 ${MIN_IMAGE_DIMENSION}px，已调整为 ${snapped}px`);
    } else if (rounded > MAX_IMAGE_DIMENSION) {
      warnings.push(`${label} ${rounded}px 超过最大值 ${MAX_IMAGE_DIMENSION}px，已调整为 ${snapped}px`);
    } else if (rounded % SIZE_SNAP_MULTIPLE !== 0) {
      warnings.push(`${label} ${rounded}px 不是 ${SIZE_SNAP_MULTIPLE} 的倍数，已吸附为 ${snapped}px`);
    }
  };

  check(rawW, '宽度');
  check(rawH, '高度');

  const snappedWidth = snapImageDimension(Number.isFinite(rawW) ? rawW : NaN);
  const snappedHeight = snapImageDimension(Number.isFinite(rawH) ? rawH : NaN);
  return {
    ok: warnings.length === 0,
    width: snappedWidth,
    height: snappedHeight,
    warnings,
  };
}

/** 根据质量档位换算步数；未知档位按 standard 处理。 */
export function qualityStepsFor(quality, baseSteps) {
  const numericBase = Number(baseSteps);
  const base = Number.isFinite(numericBase) && numericBase > 0 ? Math.round(numericBase) : 24;
  const key = String(quality || 'standard').toLowerCase();
  if (key === 'fast') return clamp(Math.round(base * 0.6), 8, 80);
  if (key === 'high') return clamp(Math.round(base * 1.5), 12, 120);
  return base;
}

function validSeed(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const num = Number(value);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0 || num > 4294967295) return null;
  return num;
}

function randomSeed() {
  return Math.floor(Math.random() * 2147483647);
}

/** fixed 用当前有效种子，last 用上次有效种子，random 或无效值时生成随机种子。 */
export function seedForMode(mode, currentSeed, lastSeed) {
  if (mode === 'fixed') {
    const fixed = validSeed(currentSeed);
    return fixed === null ? randomSeed() : fixed;
  }
  if (mode === 'last') {
    const last = validSeed(lastSeed);
    return last === null ? randomSeed() : last;
  }
  return randomSeed();
}

/** 规范化 preset / task 中的 LoRA 列表：保留 nodeId/key/name/weight/enabled，weight 为数值，enabled 默认 true。 */
export function normalizeImageLoras(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((item) => item && typeof item === 'object' && String(item.nodeId ?? '').trim() !== '')
    .map((item) => {
      const rawWeight = item.weight;
      const weight = rawWeight === undefined || rawWeight === null || rawWeight === '' ? NaN : Number(rawWeight);
      const lora = { nodeId: String(item.nodeId) };
      if (item.key !== undefined && item.key !== null && String(item.key) !== '') lora.key = String(item.key);
      if (item.name !== undefined && item.name !== null && String(item.name) !== '') lora.name = String(item.name);
      lora.weight = Number.isFinite(weight) ? weight : 1;
      lora.enabled = item.enabled !== false;
      return lora;
    });
}
