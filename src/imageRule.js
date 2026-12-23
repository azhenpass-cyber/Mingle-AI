/** 聊天配图的全局 AI 出图规则（只影响正文配图/补图提示词，不影响图片工作室）。 */

export const DEFAULT_IMAGE_RULE = Object.freeze({
  version: 1,
  minWords: 25,
  maxWords: 60,
  forbidStacking: true,
  styleConsistency: true,
  forbidFixedAppearance: true,
  allowOptionalFields: true,
  customInstruction: '',
});

const MIN_WORDS = 5;
const MAX_WORDS = 200;
const MAX_CUSTOM_LENGTH = 600;

function numberOr(value, fallback) {
  if (value === null || value === undefined || typeof value === 'boolean') return fallback;
  if (typeof value === 'string' && !value.trim()) return fallback;
  if (typeof value !== 'number' && typeof value !== 'string') return fallback;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(MAX_WORDS, Math.max(MIN_WORDS, Math.round(numeric)));
}

function booleanOr(value, fallback) {
  if (typeof value === 'boolean') return value;
  if (value === 0 || value === 1) return value === 1;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'true' || text === '1' || text === 'on' || text === 'yes') return true;
    if (text === 'false' || text === '0' || text === 'off' || text === 'no') return false;
  }
  return fallback;
}

/** 归一化全局出图规则：非法/缺失值回退默认，返回全新对象。 */
export function normalizeImageRule(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  let minWords = numberOr(source.minWords, DEFAULT_IMAGE_RULE.minWords);
  let maxWords = numberOr(source.maxWords, DEFAULT_IMAGE_RULE.maxWords);
  if (minWords > maxWords) [minWords, maxWords] = [maxWords, minWords];
  return {
    version: 1,
    minWords,
    maxWords,
    forbidStacking: booleanOr(source.forbidStacking, DEFAULT_IMAGE_RULE.forbidStacking),
    styleConsistency: booleanOr(source.styleConsistency, DEFAULT_IMAGE_RULE.styleConsistency),
    forbidFixedAppearance: booleanOr(source.forbidFixedAppearance, DEFAULT_IMAGE_RULE.forbidFixedAppearance),
    allowOptionalFields: booleanOr(source.allowOptionalFields, DEFAULT_IMAGE_RULE.allowOptionalFields),
    customInstruction: typeof source.customInstruction === 'string' ? source.customInstruction.trim().slice(0, MAX_CUSTOM_LENGTH) : '',
  };
}
