/** 聊天配图的全局 AI 出图规则（只影响正文配图/补图提示词，不影响图片工作室）。 */

/** T35/T40：生图指令来源；默认 worldbook，仅显式 'software' 使用旧软件规则。 */
export const IMAGE_RULE_SOURCES = Object.freeze(['worldbook', 'software']);
export function normalizeImageRuleSource(value) {
  return value === 'software' ? 'software' : 'worldbook';
}
export const IMAGE_RULE_SOURCE_LABELS = Object.freeze({
  worldbook: '世界书优先',
  software: '软件规则',
});
export function imageRuleSourceLabel(value) {
  return IMAGE_RULE_SOURCE_LABELS[normalizeImageRuleSource(value)];
}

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

// T40：旧世界书轻量冲突检测标记（只做文本启发式判断，不执行/解析世界书内容，不阻塞生成）。
const LEGACY_FORMAT_RE = /<\s*\/?\s*image\b|image###/i;
const LEGACY_PROMPT_RULE_RE = /(?:至少\s*\d+\s*个?\s*英文标签|\d+\s*[~～\-–—至到]\s*\d+\s*个?\s*英文标签|【剧情阶段与用词约束】|剧情阶段|stage\s*字段|["']stage["']|Moss\s*(?:自然语言|模式)|不要用\s*HTML\s*标签)/i;
// 旧张数规则通常一次要求 2 张以上；「最多 1 张」在新版世界书里常表示单块/单轮上限，避免误报。
const LEGACY_COUNT_RE = /(?:每轮|每次|固定|硬性|必须|严格|最多|至少|生成|配|插入|输出|画)[^。\n；;]{0,16}(?:[2-9]|[1-9]\d+)\s*张(?:图)?|\bsoft:\s*\d+\b|\bchatImageCount\b/i;
const CONFLICT_KIND_LABELS = Object.freeze({
  format: '旧 <image> 格式',
  count: '旧张数规则',
  prompt: '旧提示词规则',
});
const CONFLICT_KIND_PATTERNS = [
  ['format', LEGACY_FORMAT_RE],
  ['count', LEGACY_COUNT_RE],
  ['prompt', LEGACY_PROMPT_RULE_RE],
];

function conflictExcerpt(text, match) {
  const index = Number.isFinite(match?.index) ? match.index : 0;
  const start = Math.max(0, index - 18);
  const end = Math.min(text.length, index + String(match?.[0] || '').length + 30);
  return text.slice(start, end).replace(/\s+/g, ' ').trim().slice(0, 96);
}

/**
 * T40：扫描已启用世界书的条目内容，检测与「世界书优先」模式冲突的旧格式/旧数量/旧提示词规则。
 * 仅当前来源为 worldbook 时报告冲突（返回 hasConflict），便于设置页提示用户切换软件规则或适配世界书。
 * 返回结构：{ source, hasConflict, issues, kinds, labels, message, suggestion }。
 */
export function detectWorldbookImageRuleConflicts(worldBooks, options = {}) {
  const source = normalizeImageRuleSource(options?.imageRuleSource);
  const books = Array.isArray(worldBooks) ? worldBooks : [];
  const issues = [];
  if (source === 'worldbook') {
    for (const book of books) {
      if (!book || typeof book !== 'object' || book.enabled === false) continue;
      const bookName = String(book.name || '未命名世界书');
      const rawEntries = Array.isArray(book.entries)
        ? book.entries
        : (book.entries && typeof book.entries === 'object' ? Object.values(book.entries) : []);
      for (const entry of rawEntries) {
        if (!entry || typeof entry !== 'object') continue;
        if (entry.enabled === false || entry.disable === true || entry.disabled === true) continue;
        const content = String(entry.content ?? '');
        if (!content.trim()) continue;
        const entryName = String(entry.name || entry.comment || '未命名条目');
        for (const [kind, pattern] of CONFLICT_KIND_PATTERNS) {
          const match = content.match(pattern);
          if (!match) continue;
          issues.push({
            kind,
            label: CONFLICT_KIND_LABELS[kind],
            bookName,
            entryName,
            excerpt: conflictExcerpt(content, match),
          });
        }
      }
    }
  }
  const kinds = [...new Set(issues.map((issue) => issue.kind))];
  const labels = kinds.map((kind) => CONFLICT_KIND_LABELS[kind]);
  const suggestion = issues.length ? '当前世界书可能使用旧格式，建议切换到软件规则或适配世界书' : '';
  const message = issues.length
    ? `${suggestion}（检测到 ${issues.length} 处疑似旧规则：${labels.join('、')}）。`
    : '';
  return { source, hasConflict: issues.length > 0, issues, kinds, labels, message, suggestion };
}
