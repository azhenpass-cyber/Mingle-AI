/**
 * 统一 Token 估算（纯函数，不依赖 tokenizer / React / Electron / 网络）。
 *
 * 口径（中文 / 混合场景）：
 * - CJK 字符（汉字、假名、全角标点等）：约 1.6 字符 ≈ 1 token（沿用旧上下文预算/世界书口径）；
 * - 其它字符（拉丁字母、数字、半角标点、空白、符号）：约 4 字符 ≈ 1 token；
 * - 混合文本按两类分别累加后向上取整；
 * - 旧数据里只有字符数（estimatedPromptChars）时，默认按保守的 1.6 字符/token 兜底；
 *   若能显式传入 charsPerToken，则按传入值做旧口径兼容。
 *
 * 重要：所有估算都只是参考，不是接口账单（见 TOKEN_ESTIMATE_NOTE）。
 */

export const CJK_CHARS_PER_TOKEN = 1.6;
export const LATIN_CHARS_PER_TOKEN = 4;
export const LEGACY_CHARS_PER_TOKEN = 1.6;
export const TOKEN_ESTIMATE_NOTE = '估算，不是账单';

/** 阈值：超过 warn 标黄、超过 danger 标红（按启用条目估算 token）。 */
export const SIZE_TOKEN_WARN_THRESHOLD = 20000;
export const SIZE_TOKEN_DANGER_THRESHOLD = 40000;

export const SIZE_STATUS_LABELS = Object.freeze({
  ok: '体积正常',
  warn: '体积偏大',
  danger: '体积过大',
});

const CJK_CHAR_PATTERN = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\u3040-\u30FF]/;
// 超长文本按块扫描，避免极端情况下逐字符调用正则带来的性能开销。
const SCAN_CHUNK_SIZE = 2048;

/** 统计文本里的 CJK 与其它字符数量（不修改入参）。 */
export function countTextClasses(text) {
  const value = typeof text === 'string' ? text : String(text ?? '');
  if (!value) return { cjk: 0, other: 0, total: 0 };
  let cjk = 0;
  let other = 0;
  for (let start = 0; start < value.length; start += SCAN_CHUNK_SIZE) {
    const chunk = value.slice(start, start + SCAN_CHUNK_SIZE);
    for (const char of chunk) {
      if (CJK_CHAR_PATTERN.test(char)) cjk += 1;
      else other += 1;
    }
  }
  return { cjk, other, total: cjk + other };
}

/**
 * 估算文本 token 数（向上取整；空值/非法值返回 0）。
 * 中文/混合场景统一口径；估算，不是账单。
 */
export function estimateTokens(text) {
  const value = typeof text === 'string' ? text : String(text ?? '');
  if (!value) return 0;
  const { cjk, other } = countTextClasses(value);
  if (!cjk) return Math.ceil(other / LATIN_CHARS_PER_TOKEN);
  if (!other) return Math.ceil(cjk / CJK_CHARS_PER_TOKEN);
  return Math.ceil(cjk / CJK_CHARS_PER_TOKEN + other / LATIN_CHARS_PER_TOKEN);
}

/**
 * 只有字符数、没有原文时的兼容估算（旧字段 estimatedPromptChars 等）。
 * - charsPerToken 传入有效正数时按它计算（旧口径兼容）；
 * - 未传入时按中文/混合保守值 1.6 估算，避免中文字符被 /4 严重低估。
 */
export function estimateTokensFromChars(chars, charsPerToken = LEGACY_CHARS_PER_TOKEN) {
  const count = Math.max(0, Number(chars) || 0);
  if (count <= 0) return 0;
  const divisor = Number(charsPerToken) > 0 ? Number(charsPerToken) : LEGACY_CHARS_PER_TOKEN;
  return Math.ceil(count / divisor);
}

function entriesOf(source) {
  if (!source || typeof source !== 'object') return [];
  return Array.isArray(source.entries) ? source.entries.filter((entry) => entry && typeof entry === 'object') : [];
}

function sizeStatusOf(tokens, warningThreshold, dangerThreshold) {
  const value = Math.max(0, Number(tokens) || 0);
  if (value >= dangerThreshold) return 'danger';
  if (value >= warningThreshold) return 'warn';
  return 'ok';
}

/**
 * 预设体积摘要（纯函数）：
 * - enabledEntries / totalEntries：启用条目数 / 总条目数；
 * - enabledChars / totalChars：启用内容字符数 / 全部内容字符数（不含拼接分隔符）；
 * - estimatedTokens：按启用内容拼接后统一估算的 token 数；
 * - status：ok | warn | danger（按启用 token 与 20k/40k 阈值）；
 * - legacy：没有 entries、仅有 systemPrompt 的旧预设按单条统计。
 */
export function summarizePresetSize(preset, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const warnThreshold = Number.isFinite(Number(opts.warnThreshold)) ? Math.max(1, Number(opts.warnThreshold)) : SIZE_TOKEN_WARN_THRESHOLD;
  const dangerThreshold = Number.isFinite(Number(opts.dangerThreshold)) ? Math.max(warnThreshold, Number(opts.dangerThreshold)) : SIZE_TOKEN_DANGER_THRESHOLD;
  const source = preset && typeof preset === 'object' ? preset : {};
  const entries = entriesOf(source);
  const legacyPrompt = entries.length ? '' : String(source.systemPrompt || source.system_prompt || '');
  const legacyEnabled = Boolean(legacyPrompt.trim());
  const enabledEntries = entries.filter((entry) => entry.enabled !== false);
  const enabledContents = entries.length
    ? enabledEntries.map((entry) => String(entry.content ?? '')).filter((text) => text.trim())
    : (legacyEnabled ? [legacyPrompt] : []);
  const allContents = entries.length
    ? entries.map((entry) => String(entry.content ?? ''))
    : (legacyEnabled ? [legacyPrompt] : []);
  const enabledChars = enabledContents.reduce((sum, text) => sum + text.length, 0);
  const totalChars = allContents.reduce((sum, text) => sum + text.length, 0);
  const estimatedTokens = estimateTokens(enabledContents.join('\n\n'));
  const status = sizeStatusOf(estimatedTokens, warnThreshold, dangerThreshold);
  return {
    kind: 'preset',
    totalEntries: entries.length || (legacyEnabled ? 1 : 0),
    enabledEntries: entries.length ? enabledEntries.length : (legacyEnabled ? 1 : 0),
    enabledChars,
    totalChars,
    estimatedTokens,
    status,
    statusLabel: SIZE_STATUS_LABELS[status] || SIZE_STATUS_LABELS.ok,
    overWarn: status !== 'ok',
    overDanger: status === 'danger',
    warnThreshold,
    dangerThreshold,
    note: TOKEN_ESTIMATE_NOTE,
  };
}

/**
 * 世界书体积摘要（纯函数）：
 * - enabledEntries / totalEntries：启用条目数 / 总条目数；
 * - constantEntries：启用的常驻条目数（常驻条目始终注入）；totalConstantEntries：全部常驻条目数；
 * - enabledChars / totalChars：启用内容字符数 / 全部内容字符数；
 * - estimatedTokens：按启用内容拼接后统一估算的 token 数；
 * - status：ok | warn | danger。
 */
export function summarizeWorldBookSize(book, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const warnThreshold = Number.isFinite(Number(opts.warnThreshold)) ? Math.max(1, Number(opts.warnThreshold)) : SIZE_TOKEN_WARN_THRESHOLD;
  const dangerThreshold = Number.isFinite(Number(opts.dangerThreshold)) ? Math.max(warnThreshold, Number(opts.dangerThreshold)) : SIZE_TOKEN_DANGER_THRESHOLD;
  const source = book && typeof book === 'object' ? book : {};
  const entries = entriesOf(source);
  const enabledEntries = entries.filter((entry) => entry.enabled !== false);
  const constantEntries = enabledEntries.filter((entry) => entry.constant === true);
  const totalConstantEntries = entries.filter((entry) => entry.constant === true).length;
  const enabledContents = enabledEntries.map((entry) => String(entry.content ?? '')).filter((text) => text.trim());
  const allContents = entries.map((entry) => String(entry.content ?? ''));
  const enabledChars = enabledContents.reduce((sum, text) => sum + text.length, 0);
  const totalChars = allContents.reduce((sum, text) => sum + text.length, 0);
  const estimatedTokens = estimateTokens(enabledContents.join('\n\n'));
  const status = sizeStatusOf(estimatedTokens, warnThreshold, dangerThreshold);
  return {
    kind: 'worldbook',
    totalEntries: entries.length,
    enabledEntries: enabledEntries.length,
    constantEntries: constantEntries.length,
    totalConstantEntries,
    enabledChars,
    totalChars,
    estimatedTokens,
    status,
    statusLabel: SIZE_STATUS_LABELS[status] || SIZE_STATUS_LABELS.ok,
    overWarn: status !== 'ok',
    overDanger: status === 'danger',
    warnThreshold,
    dangerThreshold,
    note: TOKEN_ESTIMATE_NOTE,
  };
}

/** 生成列表/编辑页可直接显示的一行体积文案（纯函数，便于测试）。 */
export function formatPresetSizeText(summary) {
  if (!summary || typeof summary !== 'object') return '';
  return `启用 ${summary.enabledEntries}/${summary.totalEntries} 条 · 启用 ${summary.enabledChars} 字 / 共 ${summary.totalChars} 字 · 约 ${summary.estimatedTokens} tokens（${summary.note}）`;
}

export function formatWorldBookSizeText(summary) {
  if (!summary || typeof summary !== 'object') return '';
  return `启用 ${summary.enabledEntries}/${summary.totalEntries} 条 · 常驻 ${summary.constantEntries} 条 · 启用 ${summary.enabledChars} 字 / 共 ${summary.totalChars} 字 · 约 ${summary.estimatedTokens} tokens（${summary.note}）`;
}
