/**
 * G06 回复模式与 AI 互聊控制（纯逻辑）。
 *
 * 约束：
 * - 纯 ESM：不依赖 React / Electron / localStorage，不调用模型，不访问网络；
 * - 不修改任何入参；所有返回值都是新对象/新数组；
 * - 复用 groupChatCore.js 的 isPassText / nextTurnBudget / normalizeGroupSettings，
 *   不重复实现 PASS 判定、轮次预算与设置白名单；
 * - 回复模式、互聊开关、上限、PASS、重复内容、结束原因与文案集中在这里，
 *   供 G02 导演、G04 执行器、G05/G06 界面共用。
 *
 * 主要导出：
 * - 模式：REPLY_MODES、REPLY_MODE_LABELS、REPLY_MODE_DESCRIPTIONS、REPLY_MODE_OPTIONS、
 *   normalizeReplyMode、getReplyModeLabel、getReplyModeDescription；
 * - 设置：MODE_LIMITS、MODE_SETTING_KEYS、DEFAULT_MODE_SETTINGS、normalizeModeSettings、
 *   normalizeBotToBot、normalizeMaxConsecutiveBotTurns、normalizeMaxTurnsPerBurst、
 *   normalizeCooldownMs、updateModeSettings、isDefaultModeSettings、
 *   effectiveBotTurnLimit、getRemainingBotTurns、getModeSummaryText；
 * - 回复判定：isPassText（转导出自 groupChatCore）、normalizeComparableContent、
 *   isDuplicateContent、findDuplicateMessage、evaluateBotReply；
 * - 轮次/冷却辅助：createBurstTracker、canMemberSpeak、recordBotTurn、canBotContinue；
 * - 结束原因/状态：BURST_END_REASONS、describeBurstEnd、getBurstEndMessage、getBurstStatusText。
 */

import {
  GROUP_REPLY_MODES,
  nextTurnBudget as coreNextTurnBudget,
  normalizeGroupSettings,
  isPassText as coreIsPassText,
} from './groupChatCore.js';

export { isPassText } from './groupChatCore.js';

// ---------------------------------------------------------------------------
// 常量与显示文案
// ---------------------------------------------------------------------------

/** 四种回复模式；与 G01 的 GROUP_REPLY_MODES 保持一致。 */
export const REPLY_MODES = GROUP_REPLY_MODES;

export const REPLY_MODE_LABELS = Object.freeze({
  mention: '仅 @ 回复',
  smart: '智能讨论',
  all: '全员回复',
  free: '自由讨论',
});

export const REPLY_MODE_DESCRIPTIONS = Object.freeze({
  mention: '只有被 @ 到的成员会回复；没有人被 @ 时，本轮没有 AI 发言。',
  smart: '默认模式：结合 @、被回复、最近发言和调度权重，挑 1~2 位成员回复。',
  all: '所有已启用且未静音的成员依次回复，但不会超过本轮实际上限（取“最大连续 AI 发言”和“单轮发言总上限”的较小值）。',
  free: '在连续发言上限内，AI 可以继续接话、互相讨论。',
});

/** 给面板/下拉框直接使用的选项列表（冻结，不随主题变化）。 */
export const REPLY_MODE_OPTIONS = Object.freeze(
  GROUP_REPLY_MODES.map((id) => Object.freeze({
    id,
    label: REPLY_MODE_LABELS[id],
    description: REPLY_MODE_DESCRIPTIONS[id],
  })),
);

const MODE_ALIAS_SOURCE = Object.freeze({
  mention: ['mention', '仅@回复', '仅@', 'at', '提及', '@回复'],
  smart: ['smart', '智能讨论', '智能', '智能回复', 'smartreply'],
  all: ['all', '全员回复', '全员', '全体', '全体回复', '全体成员', '全部', '全部回复'],
  free: ['free', '自由讨论', '自由', '自由回复', 'freediscussion'],
});

const normalizeAliasKey = (value) => (
  typeof value === 'string'
    ? value.trim().toLowerCase().replace(/[\s\u3000_-]+/g, '')
    : ''
);

const REPLY_MODE_ALIASES = new Map();
for (const mode of GROUP_REPLY_MODES) {
  for (const alias of MODE_ALIAS_SOURCE[mode] || []) {
    REPLY_MODE_ALIASES.set(normalizeAliasKey(alias), mode);
  }
}

const pickReplyMode = (value) => REPLY_MODE_ALIASES.get(normalizeAliasKey(value)) || '';

/** 归一回复模式；支持英文 id、中文显示文案和常见别名，非法值回退 fallback（默认 smart）。 */
export function normalizeReplyMode(value, fallback = 'smart') {
  const direct = pickReplyMode(value);
  if (direct) return direct;
  const fallbackMode = pickReplyMode(fallback);
  return fallbackMode || 'smart';
}

/** 模式显示文案；非法模式按 smart 处理。 */
export function getReplyModeLabel(mode) {
  return REPLY_MODE_LABELS[normalizeReplyMode(mode)];
}

/** 模式说明文案；非法模式按 smart 处理。 */
export function getReplyModeDescription(mode) {
  return REPLY_MODE_DESCRIPTIONS[normalizeReplyMode(mode)];
}

// ---------------------------------------------------------------------------
// 互聊开关 / 上限归一
// ---------------------------------------------------------------------------

/**
 * 六项与回复模式/互聊/上下文有关的设置范围。
 * 与 groupChatCore.js 的 normalizeGroupSettings 保持一致，避免两套上限。
 */
export const MODE_LIMITS = Object.freeze({
  maxConsecutiveBotTurns: Object.freeze({ min: 1, max: 10, defaultValue: 4 }),
  maxTurnsPerBurst: Object.freeze({ min: 1, max: 20, defaultValue: 6 }),
  contextMessages: Object.freeze({ min: 1, max: 200, defaultValue: 30 }),
  maxMessageChars: Object.freeze({ min: 100, max: 10000, defaultValue: 1200 }),
});

export const MODE_SETTING_KEYS = Object.freeze([
  'replyMode',
  'allowBotToBot',
  'maxConsecutiveBotTurns',
  'maxTurnsPerBurst',
  'contextMessages',
  'maxMessageChars',
]);

export const DEFAULT_MODE_SETTINGS = Object.freeze({
  replyMode: 'smart',
  allowBotToBot: true,
  maxConsecutiveBotTurns: 4,
  maxTurnsPerBurst: 6,
  contextMessages: 30,
  maxMessageChars: 1200,
});

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function toFinite(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function boundedInt(value, fallback, min, max) {
  const parsed = toFinite(value);
  if (parsed === null) {
    const fb = toFinite(fallback);
    if (fb === null) return min;
    return Math.min(max, Math.max(min, Math.round(fb)));
  }
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

/** 归一“允许 AI 互聊”开关；非法值回退 fallback（默认 true），规则与 core 一致。 */
export function normalizeBotToBot(value, fallback = true) {
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === 1 || value === '1') return true;
  if (value === 'false' || value === 0 || value === '0') return false;
  return fallback === false ? false : true;
}

/** 归一最大连续 AI 发言数（1~10，默认 4）。 */
export function normalizeMaxConsecutiveBotTurns(value, fallback = DEFAULT_MODE_SETTINGS.maxConsecutiveBotTurns) {
  const { min, max } = MODE_LIMITS.maxConsecutiveBotTurns;
  return boundedInt(value, fallback, min, max);
}

/** 归一单轮 AI 发言总上限（1~20，默认 6；与 G01 一致）。 */
export function normalizeMaxTurnsPerBurst(value, fallback = DEFAULT_MODE_SETTINGS.maxTurnsPerBurst) {
  const { min, max } = MODE_LIMITS.maxTurnsPerBurst;
  return boundedInt(value, fallback, min, max);
}

/** 归一单成员冷却毫秒数；负数/非法值回退 fallback（默认 0），不设额外上限。 */
export function normalizeCooldownMs(value, fallback = 0) {
  const parsed = toFinite(value);
  if (parsed === null) {
    const fb = toFinite(fallback);
    return fb === null ? 0 : Math.max(0, Math.round(fb));
  }
  return Math.max(0, Math.round(parsed));
}

function pickModeSettings(full) {
  return {
    replyMode: full.replyMode,
    allowBotToBot: full.allowBotToBot,
    maxConsecutiveBotTurns: full.maxConsecutiveBotTurns,
    maxTurnsPerBurst: full.maxTurnsPerBurst,
    contextMessages: full.contextMessages,
    maxMessageChars: full.maxMessageChars,
  };
}

/**
 * 只归一 G06 关心的六项设置；非法值回退默认，不修改入参。
 * 其余字段不返回（需要保留整份群设置时用 updateModeSettings）。
 */
export function normalizeModeSettings(raw = {}) {
  const src = isObject(raw) ? raw : {};
  const full = normalizeGroupSettings({
    ...src,
    replyMode: normalizeReplyMode(src.replyMode, 'smart'),
  });
  return pickModeSettings(full);
}

/**
 * 在现有群设置上修改回复模式/互聊相关字段，返回归一后的完整设置对象。
 * - 非模式字段由 core 的 normalizeGroupSettings 保留（并按其白名单归一）；
 * - 未知字段与 apiKey 等敏感字段会被丢弃；
 * - 不修改 current / patch。
 */
export function updateModeSettings(current = {}, patch = {}) {
  const base = isObject(current) ? current : {};
  const changes = isObject(patch) ? patch : {};
  const picked = {};
  for (const key of MODE_SETTING_KEYS) {
    if (changes[key] !== undefined) picked[key] = changes[key];
  }
  const merged = { ...base, ...picked };
  if (merged.replyMode !== undefined) merged.replyMode = normalizeReplyMode(merged.replyMode, 'smart');
  return normalizeGroupSettings(merged);
}

/** 六项设置是否全部等于默认值。 */
export function isDefaultModeSettings(settings = {}) {
  const mode = normalizeModeSettings(settings);
  return MODE_SETTING_KEYS.every((key) => mode[key] === DEFAULT_MODE_SETTINGS[key]);
}

/** 用户发一句后，AI 实际最多还能连续发几条（两个上限取较小值）。 */
export function effectiveBotTurnLimit(settings = {}) {
  const mode = normalizeModeSettings(settings);
  return Math.min(mode.maxConsecutiveBotTurns, mode.maxTurnsPerBurst);
}

/** 复用 G01 的 nextTurnBudget：返回本轮剩余可发言数（>=0）。 */
export function getRemainingBotTurns(group, trigger = undefined) {
  try {
    const remaining = coreNextTurnBudget(group, trigger);
    return Number.isFinite(remaining) ? Math.max(0, Math.floor(remaining)) : 0;
  } catch {
    return 0;
  }
}

/** 一行状态摘要，供顶部模式切换按钮/设置标题使用。 */
export function getModeSummaryText(settings = {}) {
  const mode = normalizeModeSettings(settings);
  const limit = Math.min(mode.maxConsecutiveBotTurns, mode.maxTurnsPerBurst);
  return `${getReplyModeLabel(mode.replyMode)} · ${mode.allowBotToBot ? 'AI 互聊开' : 'AI 互聊关'} · 每轮最多 ${limit} 条`;
}

// ---------------------------------------------------------------------------
// 重复内容检测 / PASS / 回复分类
// ---------------------------------------------------------------------------

/**
 * 生成用于“是否重复”比较的文本：
 * - 统一换行、去掉零宽字符、压缩空白、去首尾空白；
 * - 默认忽略英文大小写（中文不受影响）；options.caseSensitive 可关闭。
 * 不删除标点或 Markdown 符号，避免把不同内容误判为重复。
 */
export function normalizeComparableContent(text, options = {}) {
  const opts = isObject(options) ? options : {};
  let out = (typeof text === 'string' ? text : '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
    .replace(/[ \t\u3000]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (opts.caseSensitive !== true) out = out.toLowerCase();
  return out;
}

function contentOfMessage(message) {
  if (isObject(message)) {
    if (typeof message.content === 'string') return message.content;
    if (typeof message.text === 'string') return message.text;
    return '';
  }
  return typeof message === 'string' ? message : '';
}

/**
 * 判断 text 是否与上一条内容完全相同（按 normalizeComparableContent 比较）。
 * previous 可以是字符串，也可以是带 content 的消息对象。
 */
export function isDuplicateContent(text, previous, options = {}) {
  const normalized = normalizeComparableContent(text, options);
  if (!normalized) return false;
  const previousNormalized = normalizeComparableContent(contentOfMessage(previous), options);
  return Boolean(previousNormalized) && normalized === previousNormalized;
}

/**
 * 找“上一条有效消息”：默认跳过 system 消息、skipped 状态、空内容与 PASS。
 * 返回那条消息（若与 text 重复），否则返回 null（包括上一条不重复的情况）。
 * 也就是说只和真正相邻的上一条有效内容比较，不向更早消息回溯。
 *
 * options:
 * - ignoreSystem（默认 true）、ignorePass（默认 true）、ignoreEmpty（默认 true）
 * - ignoreStatuses（默认 ['skipped']）
 * - ignoreMessageId：跳过正在检查的消息自身
 * - senderTypes：只与指定 senderType 的消息比较（如 ['bot']）
 */
export function findDuplicateMessage(text, messages, options = {}) {
  if (!Array.isArray(messages)) return null;
  const opts = isObject(options) ? options : {};
  const normalized = normalizeComparableContent(text, opts);
  if (!normalized) return null;
  const ignoreSystem = opts.ignoreSystem !== false;
  const ignorePass = opts.ignorePass !== false;
  const ignoreEmpty = opts.ignoreEmpty !== false;
  const ignoreStatuses = Array.isArray(opts.ignoreStatuses) ? opts.ignoreStatuses : ['skipped'];
  const ignoreMessageId = typeof opts.ignoreMessageId === 'string' ? opts.ignoreMessageId : '';
  const senderTypes = Array.isArray(opts.senderTypes) ? opts.senderTypes : null;

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!isObject(message)) continue;
    if (ignoreMessageId && message.id === ignoreMessageId) continue;
    if (ignoreSystem && message.senderType === 'system') continue;
    if (senderTypes && !senderTypes.includes(message.senderType)) continue;
    if (ignoreStatuses.includes(message.status)) continue;
    const content = contentOfMessage(message);
    if (ignorePass && coreIsPassText(content)) continue;
    if (ignoreEmpty && !normalizeComparableContent(content, opts)) continue;
    // 找到第一条有效消息后即停止：只和“上一条”比较。
    return normalized === normalizeComparableContent(content, opts) ? message : null;
  }
  return null;
}

/**
 * 统一判定一条 AI 回复：PASS / 空回复 / 重复 / 正常。
 * 返回：
 * {
 *   action: 'pass' | 'empty' | 'duplicate' | 'speak',
 *   skip: boolean,            // true 表示不应进入正文/上下文
 *   reason: 'pass' | 'empty' | 'duplicate' | 'ok',
 *   pass: boolean, duplicate: boolean,
 *   text: string,             // 处理后的文本（PASS 保留原文；重复为截断后的文本）
 *   originalText: string,     // 原始去首尾空白文本
 *   truncated: boolean,       // 是否超过 maxMessageChars 被截断
 *   duplicateOf: string,      // 上一条重复消息的 id（拿不到 id 时为空串）
 * }
 *
 * options:
 * - settings：群设置（用于 maxMessageChars）
 * - maxMessageChars：单次覆盖，非法值回退默认
 * - previous：直接给“上一条有效内容”（字符串或消息对象）
 * - messages：未给 previous 时，用 findDuplicateMessage 从消息数组里找上一条
 * - 其余选项透传给重复比较。
 * 判定顺序：PASS → 空 → 截断 → 重复 → 正常。
 */
export function evaluateBotReply(text, options = {}) {
  const opts = isObject(options) ? options : {};
  const raw = typeof text === 'string' ? text.trim() : '';
  const mode = normalizeModeSettings(opts.settings || {});
  const maxChars = opts.maxMessageChars === undefined
    ? mode.maxMessageChars
    : normalizeModeSettings({ maxMessageChars: opts.maxMessageChars }).maxMessageChars;

  if (coreIsPassText(raw)) {
    return {
      action: 'pass', skip: true, reason: 'pass', pass: true, duplicate: false,
      text: raw, originalText: raw, truncated: false, duplicateOf: '',
    };
  }
  if (!normalizeComparableContent(raw, opts)) {
    return {
      action: 'empty', skip: true, reason: 'empty', pass: false, duplicate: false,
      text: '', originalText: raw, truncated: false, duplicateOf: '',
    };
  }

  const chars = Array.from(raw);
  const truncated = chars.length > maxChars;
  const finalText = truncated ? chars.slice(0, maxChars).join('') : raw;

  let duplicateMessage = null;
  if (opts.previous !== undefined && opts.previous !== null) {
    if (isDuplicateContent(finalText, opts.previous, opts)) {
      duplicateMessage = isObject(opts.previous) ? opts.previous : { content: contentOfMessage(opts.previous) };
    }
  } else if (Array.isArray(opts.messages)) {
    duplicateMessage = findDuplicateMessage(finalText, opts.messages, opts);
  }

  if (duplicateMessage) {
    return {
      action: 'duplicate', skip: true, reason: 'duplicate', pass: false, duplicate: true,
      text: finalText, originalText: raw, truncated,
      duplicateOf: typeof duplicateMessage.id === 'string' ? duplicateMessage.id : '',
    };
  }
  return {
    action: 'speak', skip: false, reason: 'ok', pass: false, duplicate: false,
    text: finalText, originalText: raw, truncated, duplicateOf: '',
  };
}

// ---------------------------------------------------------------------------
// 单成员冷却 / 已用轮次辅助
// ---------------------------------------------------------------------------

function parseTime(value) {
  const numeric = toFinite(value);
  if (numeric !== null) return numeric;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function copyMemberLastSpokeAt(raw) {
  const out = {};
  if (!isObject(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (!key) continue;
    const parsed = parseTime(value);
    if (parsed !== null) out[key] = parsed;
  }
  return out;
}

/**
 * 创建一轮的轻量跟踪器（不修改入参）。
 * usedTurns 请用 getRemainingBotTurns 换算后传入，例如 limit - remaining。
 * 返回的数据形如：
 * { replyMode, allowBotToBot, limit, usedTurns, remainingTurns,
 *   lastSpeakerId, lastBotMessageId, memberLastSpokeAt }
 */
export function createBurstTracker(settings = {}, options = {}) {
  const opts = isObject(options) ? options : {};
  const mode = normalizeModeSettings(settings);
  const limit = Math.min(mode.maxConsecutiveBotTurns, mode.maxTurnsPerBurst);
  const used = toFinite(opts.usedTurns);
  // 已用轮次最多记到上限，保持 remainingTurns 与 usedTurns 的区间一致。
  const usedTurns = used === null ? 0 : Math.min(limit, Math.max(0, Math.floor(used)));
  return {
    replyMode: mode.replyMode,
    allowBotToBot: mode.allowBotToBot,
    limit,
    usedTurns,
    remainingTurns: Math.max(0, limit - usedTurns),
    lastSpeakerId: typeof opts.lastSpeakerId === 'string' ? opts.lastSpeakerId : '',
    lastBotMessageId: typeof opts.lastBotMessageId === 'string' ? opts.lastBotMessageId : '',
    memberLastSpokeAt: copyMemberLastSpokeAt(opts.memberLastSpokeAt),
  };
}

/**
 * 判断某成员此刻能否发言（只做规则辅助，不代替导演）。
 * options:
 * - userMentioned（默认 false）：用户明确 @ 该成员时，跳过“同一人连续发言”和冷却；
 * - cooldownMs：单成员冷却毫秒数（>=0）；
 * - now：当前时间（毫秒数或可解析的时间字符串；缺省用 Date.now()）。
 * 返回 { allowed, reason, retryInMs? }，reason ∈ ok / limit / same-speaker / cooldown / invalid-*。
 */
export function canMemberSpeak(tracker, memberId, options = {}) {
  const opts = isObject(options) ? options : {};
  if (!isObject(tracker)) return { allowed: false, reason: 'invalid-tracker' };
  const id = typeof memberId === 'string' ? memberId.trim() : '';
  if (!id) return { allowed: false, reason: 'invalid-member' };

  const remaining = toFinite(tracker.remainingTurns);
  if (remaining === null || remaining <= 0) {
    return { allowed: false, reason: 'limit', remainingTurns: 0 };
  }
  const userMentioned = opts.userMentioned === true;
  if (!userMentioned && tracker.lastSpeakerId === id) {
    return { allowed: false, reason: 'same-speaker', remainingTurns: Math.floor(remaining) };
  }
  const cooldownMs = normalizeCooldownMs(opts.cooldownMs, 0);
  if (!userMentioned && cooldownMs > 0) {
    const last = isObject(tracker.memberLastSpokeAt) ? tracker.memberLastSpokeAt[id] : undefined;
    const lastAt = parseTime(last);
    if (lastAt !== null) {
      const parsedNow = parseTime(opts.now);
      const now = parsedNow === null ? Date.now() : parsedNow;
      const elapsed = now - lastAt;
      if (elapsed < cooldownMs) {
        return {
          allowed: false,
          reason: 'cooldown',
          retryInMs: Math.max(0, cooldownMs - elapsed),
          remainingTurns: Math.floor(remaining),
        };
      }
    }
  }
  return { allowed: true, reason: 'ok', remainingTurns: Math.floor(remaining) };
}

/** 记录一次机器人发言，返回新的跟踪器（不修改 tracker）。 */
export function recordBotTurn(tracker, memberId, options = {}) {
  const opts = isObject(options) ? options : {};
  const base = isObject(tracker) ? tracker : createBurstTracker(opts.settings || {}, opts);
  const id = typeof memberId === 'string' ? memberId.trim() : '';
  const parsedNow = parseTime(opts.now);
  const at = parsedNow === null ? Date.now() : parsedNow;

  const parsedLimit = toFinite(base.limit);
  const limit = parsedLimit === null
    ? effectiveBotTurnLimit(opts.settings || {})
    : Math.max(0, Math.floor(parsedLimit));
  const parsedUsed = toFinite(base.usedTurns);
  const usedTurns = Math.min(limit, Math.max(0, (parsedUsed === null ? 0 : Math.floor(parsedUsed)) + 1));
  const memberLastSpokeAt = copyMemberLastSpokeAt(base.memberLastSpokeAt);
  if (id) memberLastSpokeAt[id] = at;

  return {
    replyMode: normalizeReplyMode(base.replyMode, 'smart'),
    allowBotToBot: normalizeBotToBot(base.allowBotToBot, true),
    limit,
    usedTurns,
    remainingTurns: Math.max(0, limit - usedTurns),
    lastSpeakerId: id || (typeof base.lastSpeakerId === 'string' ? base.lastSpeakerId : ''),
    lastBotMessageId: typeof opts.messageId === 'string'
      ? opts.messageId
      : (typeof base.lastBotMessageId === 'string' ? base.lastBotMessageId : ''),
    memberLastSpokeAt,
  };
}

/**
 * 检查“AI 继续接话”是否被允许：互聊开关打开且仍有剩余轮次。
 * 返回 { allowed, reason }，reason ∈ ok / bot-to-bot-disabled / limit / invalid-tracker。
 */
export function canBotContinue(tracker) {
  if (!isObject(tracker)) return { allowed: false, reason: 'invalid-tracker' };
  if (normalizeBotToBot(tracker.allowBotToBot, true) !== true) {
    return { allowed: false, reason: 'bot-to-bot-disabled' };
  }
  const remaining = toFinite(tracker.remainingTurns);
  if (remaining === null || remaining <= 0) return { allowed: false, reason: 'limit' };
  return { allowed: true, reason: 'ok' };
}

// ---------------------------------------------------------------------------
// 本轮结束原因 / 状态提示
// ---------------------------------------------------------------------------

/**
 * 结束原因代码；与 groupRunner.js 的 stopReason 对齐，便于直接接入。
 * 其中 timeout / error-limit 供执行器实现时间上限/错误过多时使用。
 */
export const BURST_END_REASONS = Object.freeze({
  USER_STOPPED: 'user',
  TURN_LIMIT: 'limit',
  DIRECTOR_END: 'director-end',
  BOT_TO_BOT_DISABLED: 'bot-to-bot-disabled',
  NO_MEMBERS: 'no-members',
  EMPTY_PLAN: 'empty',
  TOO_MANY_ERRORS: 'error-limit',
  TIMEOUT: 'timeout',
  CLIENT_UNAVAILABLE: 'client-unavailable',
  DIRECTOR_ERROR: 'director-error',
  RETRY: 'retry',
});

const END_REASON_INFO = Object.freeze({
  user: Object.freeze({
    message: '群主停止了本轮 AI 讨论',
    hint: '已生成的内容会保留，本轮不会自动重新开始。',
    stopped: true, isError: false, systemMessage: true,
  }),
  limit: Object.freeze({
    message: '本轮已达到发言上限，再发一条消息可开始新一轮。',
    hint: '已达到连续发言上限，再发一条消息可开始新一轮。',
    stopped: false, isError: false, systemMessage: true,
  }),
  'director-end': Object.freeze({
    message: '',
    hint: '导演判断本轮讨论可以结束了。',
    stopped: false, isError: false, systemMessage: false,
  }),
  'bot-to-bot-disabled': Object.freeze({
    message: '',
    hint: 'AI 互聊已关闭，本轮不会继续互相接话。',
    stopped: false, isError: false, systemMessage: false,
  }),
  'no-members': Object.freeze({
    message: '没有可发言的群成员。',
    hint: '请先启用或解除静音至少一位成员。',
    stopped: false, isError: false, systemMessage: true,
  }),
  empty: Object.freeze({
    message: '本轮没有可发言的内容。',
    hint: '可能没有成员被选中，或大家都选择了不发言。',
    stopped: false, isError: false, systemMessage: true,
  }),
  'error-limit': Object.freeze({
    message: '连续失败次数过多，本轮 AI 讨论提前结束。',
    hint: '请检查接口或成员配置后重试。',
    stopped: false, isError: true, systemMessage: true,
  }),
  timeout: Object.freeze({
    message: '本轮讨论超时，已自动停止。',
    hint: '已生成的内容会保留。',
    stopped: false, isError: false, systemMessage: true,
  }),
  'client-unavailable': Object.freeze({
    message: '聊天接口不可用，无法生成群回复。',
    hint: '请检查接口或稍后再试。',
    stopped: false, isError: true, systemMessage: true,
  }),
  'director-error': Object.freeze({
    message: '导演调度失败，本轮结束。',
    hint: '请检查导演接口/模型配置，或改用规则导演。',
    stopped: false, isError: true, systemMessage: true,
  }),
  retry: Object.freeze({
    message: '',
    hint: '',
    stopped: false, isError: false, systemMessage: false,
  }),
});

const UNKNOWN_END_INFO = Object.freeze({
  message: '',
  hint: '',
  stopped: false, isError: false, systemMessage: false,
});

/**
 * 描述本轮结束原因，供系统消息与状态提示使用。
 * 返回 { reason, known, message, hint, stopped, isError, systemMessage }；
 * options.message 可覆盖默认系统消息（例如带具体错误信息）。
 */
export function describeBurstEnd(reason, options = {}) {
  const opts = isObject(options) ? options : {};
  const code = typeof reason === 'string' ? reason.trim() : '';
  const info = END_REASON_INFO[code] || null;
  const base = info || UNKNOWN_END_INFO;
  const message = typeof opts.message === 'string' ? opts.message : base.message;
  return {
    reason: code,
    known: Boolean(info),
    message,
    hint: base.hint,
    stopped: base.stopped,
    isError: base.isError,
    systemMessage: base.systemMessage && Boolean(message),
  };
}

/** 本轮结束时要追加的系统消息文本；不需要追加时返回空串（如 retry）。 */
export function getBurstEndMessage(reason, options = {}) {
  return describeBurstEnd(reason, options).message;
}

/**
 * “正在讨论…”/“X 正在输入…”状态文案。
 * 未开始（running=false）返回空串；用户已点停止但尚未停下时返回“正在停止…”。
 */
export function getBurstStatusText({ running = false, stopping = false, activeSpeakerName = '', remainingTurns = null } = {}) {
  if (stopping) return '正在停止…';
  if (!running) return '';
  const name = typeof activeSpeakerName === 'string' ? activeSpeakerName.trim() : '';
  const remainingValue = toFinite(remainingTurns);
  const remaining = remainingValue === null ? null : Math.max(0, Math.floor(remainingValue));
  const suffix = remaining === null ? '' : `（本轮还可发言 ${remaining} 条）`;
  if (name) return `${name} 正在输入…${suffix}`;
  return `正在讨论…${suffix}`;
}
