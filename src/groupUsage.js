/**
 * G08 群聊用量 / 成本 / 预算 / 备用失败统计（纯逻辑）。
 *
 * 约束：
 * - 纯 ESM：不依赖 React / Electron / 浏览器本地存储，不调用模型，不访问网络；
 * - 不读写任何密钥；成员只按 id 记录数字，不保存接口配置；
 * - 所有导出函数不修改入参，返回新对象/新数组；
 * - 兼容 G01 `group.usage` 与 G04 执行器写入的字段：
 *   { turns, promptTokens, completionTokens, estimatedCost, byMember: { [id]: { turns, promptTokens, completionTokens, cost } } }
 *   G04 还会写 estimatedPromptChars / estimatedCompletionChars；这里一并保留。
 *
 * 口径：
 * - 已有 token 数（G04 写入的真实 usage 或它按字符算出的 token）优先；
 * - 某个方向 token 为 0 但记录了字符数时，按 charsPerToken（默认 1.6，中文/混合保守口径）
 *   向上取整估算；显式传入 charsPerToken 时按传入值兼容旧口径；
 * - 服务商/执行器已记录的成本（顶层 estimatedCost、成员 cost）优先；
 *   没有记录时按配置的每百万 token 单价估算；单价默认 0；
 * - 预算判断只看成本：默认关闭；开启后按 warnRatio 软提醒；hardStop 时 shouldBlock
 *   由群聊执行器（groupRunner）真正读取并停止后续调用；
 * - 估算结果仅作参考，不是接口账单（TOKEN_ESTIMATE_NOTE）。
 *
 * 主要导出：
 * - 常量：USAGE_CHARS_PER_TOKEN、COST_LIMITS、COST_SETTING_KEYS、DEFAULT_COST_SETTINGS、
 *   BUDGET_STATUSES、FAILURE_KINDS；
 * - 用量：createEmptyUsage、normalizeUsage、normalizeGroupUsage、mergeUsage、mergeGroupUsage、
 *   accumulateUsage、recordMemberUsage、clearUsage、clearGroupUsage；
 * - 成本/预算：resolveUsageTokens、estimateUsageCost、estimateUsageFromMessages、
 *   summarizeUsage、summarizeGroupUsage、summarizeMemberUsage、evaluateBudget；
 * - 成本设置：normalizeCostSettings、createDefaultCostSettings、updateCostSettings、
 *   isDefaultCostSettings；
 * - 备用/失败统计：createFailureStats、normalizeFailureStats、recordFailureEvent、
 *   recordFallback、recordError、recordRetry、mergeFailureStats、summarizeFailureStats；
 * - 显示辅助：formatUsageCost、formatTokenCount。
 */

import { estimateGroupUsage as coreEstimateGroupUsage } from './groupChatCore.js';
import { LEGACY_CHARS_PER_TOKEN, TOKEN_ESTIMATE_NOTE } from './tokenEstimate.js';

/**
 * 只有字符数、没有原文时的兜底比例（旧字段 estimatedPromptChars 等）。
 * 统一到中文/混合场景的保守值 1.6（旧实现是 4，会低估中文 2.5 倍）；
 * 新数据优先直接按原文用 tokenEstimate.estimateTokens 估算。
 */
export const USAGE_CHARS_PER_TOKEN = LEGACY_CHARS_PER_TOKEN;

/** 成本/预算设置范围；非法值会被夹到范围内或回退默认。 */
export const COST_LIMITS = Object.freeze({
  promptPricePerMillion: Object.freeze({ min: 0, max: 1000000, defaultValue: 0 }),
  completionPricePerMillion: Object.freeze({ min: 0, max: 1000000, defaultValue: 0 }),
  budgetLimit: Object.freeze({ min: 0, max: 1000000000, defaultValue: 0 }),
  budgetWarnRatio: Object.freeze({ min: 0.01, max: 1, defaultValue: 0.8 }),
});

/** 成本相关设置字段（全部平铺存放；budget 也可作为输入别名，输出始终平铺）。 */
export const COST_SETTING_KEYS = Object.freeze([
  'costTracking',
  'promptPricePerMillion',
  'completionPricePerMillion',
  'budgetEnabled',
  'budgetLimit',
  'budgetHardStop',
  'budgetWarnRatio',
]);

export const DEFAULT_COST_SETTINGS = Object.freeze({
  costTracking: true,
  promptPricePerMillion: 0,
  completionPricePerMillion: 0,
  budgetEnabled: false,
  budgetLimit: 0,
  budgetHardStop: false,
  budgetWarnRatio: 0.8,
});

export const BUDGET_STATUSES = Object.freeze(['disabled', 'ok', 'warning', 'exceeded']);
export const FAILURE_KINDS = Object.freeze(['fallback', 'error', 'retry']);

const MEMBER_ID_MAX_CHARS = 160;
const MEMBER_ROW_DEFAULT = Object.freeze({
  turns: 0,
  promptTokens: 0,
  completionTokens: 0,
  cost: 0,
  estimatedPromptChars: 0,
  estimatedCompletionChars: 0,
  privateTurns: 0,
  privatePromptTokens: 0,
  privateCompletionTokens: 0,
  privateCost: 0,
});
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function toFiniteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function nonNegNumber(value) {
  const parsed = toFiniteNumber(value);
  return parsed === null ? 0 : Math.max(0, parsed);
}

function nonNegInt(value) {
  const parsed = toFiniteNumber(value);
  return parsed === null ? 0 : Math.max(0, Math.floor(parsed));
}

function boolOr(value, fallback) {
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === 1 || value === '1') return true;
  if (value === 'false' || value === 0 || value === '0') return false;
  return fallback;
}

function firstDefined(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}

/** 从对象里按候选字段名找第一个有限数字；找不到返回 null。 */
function readNumber(source, keys) {
  if (!isObject(source)) return null;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
    const parsed = toFiniteNumber(source[key]);
    if (parsed !== null) return parsed;
  }
  return null;
}

function clampNumber(value, fallback, min, max) {
  const parsed = toFiniteNumber(value);
  if (parsed === null) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function cleanMemberId(value) {
  if (typeof value !== 'string') return '';
  const cleaned = value.trim().slice(0, MEMBER_ID_MAX_CHARS);
  return cleaned && !DANGEROUS_KEYS.has(cleaned) ? cleaned : '';
}

function roundCost(value) {
  const parsed = nonNegNumber(value);
  return Math.round(parsed * 1e8) / 1e8;
}

function positiveCharsPerTokenRaw(value) {
  const parsed = toFiniteNumber(value);
  return parsed && parsed > 0 ? parsed : 0;
}

function positiveCharsPerToken(value) {
  const parsed = positiveCharsPerTokenRaw(value);
  return parsed || USAGE_CHARS_PER_TOKEN;
}

function isGroupLike(input) {
  return isObject(input) && (
    isObject(input.usage)
    || Array.isArray(input.members)
    || isObject(input.settings)
    || isObject(input.costSettings)
  );
}

function hasCostSettingKeys(value) {
  if (!isObject(value)) return false;
  return COST_SETTING_KEYS.some((key) => Object.prototype.hasOwnProperty.call(value, key))
    || Object.prototype.hasOwnProperty.call(value, 'budget');
}

// ---------------------------------------------------------------------------
// 成本设置归一
// ---------------------------------------------------------------------------

/**
 * 归一成本/预算设置。
 * 兼容平铺字段与嵌套 budget { enabled, limit, hardStop, warnRatio }；未知字段丢弃。
 * - promptPricePerMillion / completionPricePerMillion：每百万 token 单价，默认 0；
 * - budgetEnabled：是否开启预算提醒，默认 false；
 * - budgetLimit：预算上限（成本单位与单价一致），默认 0（0 表示不生效）；
 * - budgetHardStop：达到/超过上限时是否硬停，默认 false（软限制）；
 * - budgetWarnRatio：花费达到上限的比例时提醒，默认 0.8（80%）；
 * - costTracking：是否记录用量，默认 true（与 G01 一致）。
 */
export function normalizeCostSettings(raw) {
  const src = isObject(raw) ? raw : {};
  const budget = isObject(src.budget) ? src.budget : {};
  const promptPrice = clampNumber(
    firstDefined(
      src.promptPricePerMillion,
      src.promptPrice,
      src.promptPerMillion,
      src.inputPricePerMillion,
      budget.promptPricePerMillion,
    ),
    COST_LIMITS.promptPricePerMillion.defaultValue,
    COST_LIMITS.promptPricePerMillion.min,
    COST_LIMITS.promptPricePerMillion.max,
  );
  const completionPrice = clampNumber(
    firstDefined(
      src.completionPricePerMillion,
      src.completionPrice,
      src.completionPerMillion,
      src.outputPricePerMillion,
      budget.completionPricePerMillion,
    ),
    COST_LIMITS.completionPricePerMillion.defaultValue,
    COST_LIMITS.completionPricePerMillion.min,
    COST_LIMITS.completionPricePerMillion.max,
  );
  const budgetLimit = clampNumber(
    firstDefined(src.budgetLimit, src.budgetMax, budget.limit, budget.max),
    COST_LIMITS.budgetLimit.defaultValue,
    COST_LIMITS.budgetLimit.min,
    COST_LIMITS.budgetLimit.max,
  );
  const budgetWarnRatio = clampNumber(
    firstDefined(src.budgetWarnRatio, budget.warnRatio),
    COST_LIMITS.budgetWarnRatio.defaultValue,
    COST_LIMITS.budgetWarnRatio.min,
    COST_LIMITS.budgetWarnRatio.max,
  );
  return {
    costTracking: boolOr(firstDefined(src.costTracking, budget.costTracking), true),
    promptPricePerMillion: promptPrice,
    completionPricePerMillion: completionPrice,
    budgetEnabled: boolOr(firstDefined(src.budgetEnabled, budget.enabled), false),
    budgetLimit,
    budgetHardStop: boolOr(firstDefined(src.budgetHardStop, budget.hardStop), false),
    budgetWarnRatio,
  };
}

/** 创建默认成本设置，可部分覆盖（结果仍是完整归一对象）。 */
export function createDefaultCostSettings(overrides = {}) {
  return normalizeCostSettings(overrides);
}

/**
 * 在已有设置上改成本字段，保留其它字段（如 replyMode）。
 * 返回完整新对象，不修改入参；写入时建议交给 G01 normalizeGroupSettings 或自建存储。
 */
export function updateCostSettings(settings, patch = {}) {
  const base = isObject(settings) ? settings : {};
  const changes = isObject(patch) ? patch : {};
  const merged = { ...base, ...changes };
  return { ...merged, ...normalizeCostSettings(merged) };
}

/** 当前设置是否全是成本默认值。 */
export function isDefaultCostSettings(settings) {
  const normalized = normalizeCostSettings(settings);
  return COST_SETTING_KEYS.every((key) => normalized[key] === DEFAULT_COST_SETTINGS[key]);
}

function resolveCostSettings(input, options) {
  const opts = isObject(options) ? options : {};
  let source;
  if (opts.costSettings !== undefined) source = opts.costSettings;
  else if (hasCostSettingKeys(opts)) source = opts;
  else if (isGroupLike(input)) {
    // 群上的成本字段优先于通用设置，通用设置里的 costTracking 仍然保留。
    source = {
      ...(isObject(input.settings) ? input.settings : {}),
      ...(isObject(input.costSettings) ? input.costSettings : {}),
    };
  }
  return normalizeCostSettings(source);
}

// ---------------------------------------------------------------------------
// 用量归一 / 合并 / 累计 / 清空
// ---------------------------------------------------------------------------

/** 空用量：每次调用都是新对象，byMember 不共享引用。 */
export function createEmptyUsage() {
  return {
    turns: 0,
    promptTokens: 0,
    completionTokens: 0,
    estimatedCost: 0,
    estimatedPromptChars: 0,
    estimatedCompletionChars: 0,
    // 私聊/密语用量单列（同时已计入上面的合计，便于成本面板单独展示）。
    privateTurns: 0,
    privatePromptTokens: 0,
    privateCompletionTokens: 0,
    privateEstimatedCost: 0,
    byMember: {},
  };
}

function normalizeMemberUsageRow(raw) {
  const src = isObject(raw) ? raw : {};
  return {
    turns: nonNegInt(readNumber(src, ['turns', 'turnCount', 'calls'])),
    promptTokens: nonNegInt(readNumber(src, ['promptTokens', 'prompt_tokens', 'inputTokens', 'input_tokens'])),
    completionTokens: nonNegInt(readNumber(src, ['completionTokens', 'completion_tokens', 'outputTokens', 'output_tokens'])),
    cost: nonNegNumber(readNumber(src, ['cost', 'estimatedCost', 'totalCost', 'total_cost'])),
    estimatedPromptChars: nonNegNumber(readNumber(src, ['estimatedPromptChars', 'promptChars', 'inputChars'])),
    estimatedCompletionChars: nonNegNumber(readNumber(src, ['estimatedCompletionChars', 'completionChars', 'outputChars'])),
    privateTurns: nonNegInt(readNumber(src, ['privateTurns', 'private_turns'])),
    privatePromptTokens: nonNegInt(readNumber(src, ['privatePromptTokens', 'private_prompt_tokens'])),
    privateCompletionTokens: nonNegInt(readNumber(src, ['privateCompletionTokens', 'private_completion_tokens'])),
    privateCost: nonNegNumber(readNumber(src, ['privateCost', 'privateEstimatedCost', 'private_cost'])),
    ...(src.promptTokensEstimated === true ? { promptTokensEstimated: true } : {}),
    ...(src.completionTokensEstimated === true ? { completionTokensEstimated: true } : {}),
  };
}

function addMemberUsageRow(target, row) {
  target.turns += row.turns;
  target.promptTokens += row.promptTokens;
  target.completionTokens += row.completionTokens;
  target.cost = roundCost(target.cost + row.cost);
  target.estimatedPromptChars += row.estimatedPromptChars;
  target.estimatedCompletionChars += row.estimatedCompletionChars;
  target.privateTurns += row.privateTurns;
  target.privatePromptTokens += row.privatePromptTokens;
  target.privateCompletionTokens += row.privateCompletionTokens;
  target.privateCost = roundCost(target.privateCost + row.privateCost);
  if (row.promptTokensEstimated === true) target.promptTokensEstimated = true;
  if (row.completionTokensEstimated === true) target.completionTokensEstimated = true;
}

/**
 * 归一用量。可传用量对象、群对象（取 group.usage）或含 usage 的对象。
 * - 兼容 G01/G04 字段与常见别名（prompt_tokens / inputTokens / total_cost 等）；
 * - 非法值按 0 处理；负数/小数轮次取整；未知成员 id 去空白，危险键丢弃；
 * - 不修改入参。
 */
export function normalizeUsage(raw) {
  const src = isObject(raw) && isObject(raw.usage) ? raw.usage : (isObject(raw) ? raw : {});
  const out = {
    turns: nonNegInt(readNumber(src, ['turns', 'turnCount', 'calls'])),
    promptTokens: nonNegInt(readNumber(src, ['promptTokens', 'prompt_tokens', 'inputTokens', 'input_tokens'])),
    completionTokens: nonNegInt(readNumber(src, ['completionTokens', 'completion_tokens', 'outputTokens', 'output_tokens'])),
    estimatedCost: nonNegNumber(readNumber(src, ['estimatedCost', 'totalCost', 'total_cost', 'cost'])),
    estimatedPromptChars: nonNegNumber(readNumber(src, ['estimatedPromptChars', 'promptChars', 'inputChars'])),
    estimatedCompletionChars: nonNegNumber(readNumber(src, ['estimatedCompletionChars', 'completionChars', 'outputChars'])),
    privateTurns: nonNegInt(readNumber(src, ['privateTurns', 'private_turns'])),
    privatePromptTokens: nonNegInt(readNumber(src, ['privatePromptTokens', 'private_prompt_tokens'])),
    privateCompletionTokens: nonNegInt(readNumber(src, ['privateCompletionTokens', 'private_completion_tokens'])),
    privateEstimatedCost: nonNegNumber(readNumber(src, ['privateEstimatedCost', 'privateCost', 'private_cost'])),
    byMember: {},
  };
  // T39：只有显式标记为估算时才写入 true 字段，保持旧用量对象形状兼容。
  if (src.promptTokensEstimated === true) out.promptTokensEstimated = true;
  if (src.completionTokensEstimated === true) out.completionTokensEstimated = true;
  if (isObject(src.byMember)) {
    for (const [rawKey, rawRow] of Object.entries(src.byMember)) {
      const memberId = cleanMemberId(rawKey);
      if (!memberId || !isObject(rawRow)) continue;
      const row = normalizeMemberUsageRow(rawRow);
      const existing = out.byMember[memberId];
      if (existing) addMemberUsageRow(existing, row);
      else out.byMember[memberId] = row;
    }
  }
  return out;
}

/** normalizeUsage 的别名，语义更明确：可以传群对象。 */
export function normalizeGroupUsage(raw) {
  return normalizeUsage(raw);
}

function mergeUsageInto(out, usage) {
  out.turns += usage.turns;
  out.promptTokens += usage.promptTokens;
  out.completionTokens += usage.completionTokens;
  out.estimatedCost = roundCost(out.estimatedCost + usage.estimatedCost);
  out.estimatedPromptChars += usage.estimatedPromptChars;
  out.estimatedCompletionChars += usage.estimatedCompletionChars;
  out.privateTurns += usage.privateTurns;
  out.privatePromptTokens += usage.privatePromptTokens;
  out.privateCompletionTokens += usage.privateCompletionTokens;
  out.privateEstimatedCost = roundCost(out.privateEstimatedCost + usage.privateEstimatedCost);
  if (usage.promptTokensEstimated === true) out.promptTokensEstimated = true;
  if (usage.completionTokensEstimated === true) out.completionTokensEstimated = true;
  for (const [memberId, row] of Object.entries(usage.byMember)) {
    const target = out.byMember[memberId];
    if (target) addMemberUsageRow(target, row);
    else out.byMember[memberId] = { ...row };
  }
}

/**
 * 合并多份用量（合计与 byMember 都相加）。
 * 支持 mergeUsage(a, b, c) 或 mergeUsage([a, b, c])；自动过滤 null/非法项。
 */
export function mergeUsage(...items) {
  const list = items.length === 1 && Array.isArray(items[0]) ? items[0] : items;
  const out = createEmptyUsage();
  for (const item of list) mergeUsageInto(out, normalizeUsage(item));
  return out;
}

export function mergeGroupUsage(...items) {
  return mergeUsage(...items);
}

/** 把一次/本轮的增量累计到已有用量（等价于 mergeUsage(current, addition)）。 */
export function accumulateUsage(current, addition) {
  return mergeUsage(current, addition);
}

/**
 * 记录某位成员的一次用量增量：同时加到合计与 byMember。
 * delta 可含 turns/promptTokens/completionTokens/cost（或 estimatedCost）、字符数等；
 * memberId 无效时不写成员行，只合计（仍返回新对象）。
 */
export function recordMemberUsage(usage, memberId, delta = {}) {
  const current = normalizeUsage(usage);
  const id = cleanMemberId(memberId);
  const change = normalizeUsage(isObject(delta) ? { ...delta, byMember: {} } : {});
  const addition = {
    turns: change.turns,
    promptTokens: change.promptTokens,
    completionTokens: change.completionTokens,
    estimatedCost: change.estimatedCost,
    estimatedPromptChars: change.estimatedPromptChars,
    estimatedCompletionChars: change.estimatedCompletionChars,
    ...(change.promptTokensEstimated === true ? { promptTokensEstimated: true } : {}),
    ...(change.completionTokensEstimated === true ? { completionTokensEstimated: true } : {}),
    byMember: {},
  };
  const hasChange = change.turns > 0
    || change.promptTokens > 0
    || change.completionTokens > 0
    || change.estimatedCost > 0
    || change.estimatedPromptChars > 0
    || change.estimatedCompletionChars > 0;
  if (id && hasChange) {
    addition.byMember[id] = {
      turns: change.turns,
      promptTokens: change.promptTokens,
      completionTokens: change.completionTokens,
      cost: change.estimatedCost,
      estimatedPromptChars: change.estimatedPromptChars,
      estimatedCompletionChars: change.estimatedCompletionChars,
      ...(change.promptTokensEstimated === true ? { promptTokensEstimated: true } : {}),
      ...(change.completionTokensEstimated === true ? { completionTokensEstimated: true } : {}),
    };
  }
  return mergeUsage(current, addition);
}

/**
 * 记录一次私聊/密语用量：同时累加 private* 单列字段与总计（群成本/用量包含私聊消耗）。
 * - turns 缺省 1；
 * - 顶层：privateTurns/privatePromptTokens/privateCompletionTokens/privateEstimatedCost
 *   与 turns/promptTokens/completionTokens/estimatedCost 同步累加；
 * - byMember[id]：privateTurns/privatePromptTokens/privateCompletionTokens/privateCost
 *   与 turns/promptTokens/completionTokens/cost 同步累加；
 * - memberId 非法时只累加顶层合计；不修改入参。
 */
export function recordPrivateUsage(usage, memberId, delta = {}) {
  const current = normalizeUsage(usage);
  const id = cleanMemberId(memberId);
  const src = isObject(delta) ? delta : {};
  const turnsRaw = src.turns;
  const turns = turnsRaw === undefined || turnsRaw === null || turnsRaw === '' ? 1 : nonNegInt(turnsRaw);
  const promptTokens = nonNegInt(firstDefined(src.promptTokens, src.prompt_tokens, src.inputTokens, src.input_tokens));
  const completionTokens = nonNegInt(firstDefined(src.completionTokens, src.completion_tokens, src.outputTokens, src.output_tokens));
  const cost = roundCost(firstDefined(src.cost, src.estimatedCost, src.totalCost, src.total_cost));
  const estimatedPromptChars = nonNegNumber(firstDefined(src.estimatedPromptChars, src.promptChars));
  const estimatedCompletionChars = nonNegNumber(firstDefined(src.estimatedCompletionChars, src.completionChars));
  const promptTokensEstimated = src.promptTokensEstimated === true || src.prompt_tokens_estimated === true;
  const completionTokensEstimated = src.completionTokensEstimated === true || src.completion_tokens_estimated === true;
  const addition = normalizeUsage({
    turns,
    promptTokens,
    completionTokens,
    estimatedCost: cost,
    estimatedPromptChars,
    estimatedCompletionChars,
    ...(promptTokensEstimated ? { promptTokensEstimated: true } : {}),
    ...(completionTokensEstimated ? { completionTokensEstimated: true } : {}),
    privateTurns: turns,
    privatePromptTokens: promptTokens,
    privateCompletionTokens: completionTokens,
    privateEstimatedCost: cost,
  });
  if (id) {
    addition.byMember[id] = {
      turns,
      promptTokens,
      completionTokens,
      cost,
      estimatedPromptChars,
      estimatedCompletionChars,
      privateTurns: turns,
      privatePromptTokens: promptTokens,
      privateCompletionTokens: completionTokens,
      privateCost: cost,
      ...(promptTokensEstimated ? { promptTokensEstimated: true } : {}),
      ...(completionTokensEstimated ? { completionTokensEstimated: true } : {}),
    };
  }
  return mergeUsage(current, addition);
}

/** 清空用量：返回一份全新的空用量；可传旧用量/群对象（会被忽略）。 */
export function clearUsage(usage = undefined) {
  void usage;
  return createEmptyUsage();
}

/** 清空某个群的用量，返回新群；其它字段浅拷贝保留，不修改入参。 */
export function clearGroupUsage(group) {
  if (!isObject(group)) return null;
  return { ...group, usage: createEmptyUsage() };
}

// ---------------------------------------------------------------------------
// token 解析与成本估算
// ---------------------------------------------------------------------------

function resolvePair(source, charsPerToken) {
  const promptRaw = nonNegNumber(readNumber(source, ['promptTokens', 'prompt_tokens', 'inputTokens', 'input_tokens']));
  const completionRaw = nonNegNumber(readNumber(source, ['completionTokens', 'completion_tokens', 'outputTokens', 'output_tokens']));
  const promptChars = nonNegNumber(readNumber(source, ['estimatedPromptChars', 'promptChars', 'inputChars']));
  const completionChars = nonNegNumber(readNumber(source, ['estimatedCompletionChars', 'completionChars', 'outputChars']));
  // 显式估算标记（执行器用统一估算写入 promptTokens 时会带上）优先于“是否由字符数换算”。
  const promptTokensEstimated = source?.promptTokensEstimated === true || (promptRaw <= 0 && promptChars > 0);
  const completionTokensEstimated = source?.completionTokensEstimated === true || (completionRaw <= 0 && completionChars > 0);
  const promptTokens = promptRaw > 0 ? promptRaw : (promptChars > 0 ? (charsPerToken ? Math.ceil(promptChars / charsPerToken) : 0) : 0);
  const completionTokens = completionRaw > 0 ? completionRaw : (completionChars > 0 ? (charsPerToken ? Math.ceil(completionChars / charsPerToken) : 0) : 0);
  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    promptTokensEstimated,
    completionTokensEstimated,
    promptChars,
    completionChars,
  };
}

/**
 * 解析用量里的 token：已有 token 优先；没有时用字符数 / charsPerToken 向上取整。
 * 返回合计与每个成员的解析结果，以及每个方向是否来自字符估算。
 */
export function resolveUsageTokens(usageInput, options = {}) {
  const opts = isObject(options) ? options : {};
  const charsPerToken = positiveCharsPerToken(opts.charsPerToken);
  const usage = normalizeUsage(usageInput);
  const total = resolvePair(usage, charsPerToken);
  const byMember = {};
  for (const [memberId, row] of Object.entries(usage.byMember)) {
    const pair = resolvePair(row, charsPerToken);
    byMember[memberId] = {
      promptTokens: pair.promptTokens,
      completionTokens: pair.completionTokens,
      totalTokens: pair.totalTokens,
      promptTokensEstimated: pair.promptTokensEstimated,
      completionTokensEstimated: pair.completionTokensEstimated,
    };
  }
  return {
    promptTokens: total.promptTokens,
    completionTokens: total.completionTokens,
    totalTokens: total.totalTokens,
    promptTokensEstimated: total.promptTokensEstimated,
    completionTokensEstimated: total.completionTokensEstimated,
    charsPerToken,
    byMember,
  };
}

function costSourceOf(recordedCost, priceBasedCost) {
  if (recordedCost > 0) return 'recorded';
  if (priceBasedCost > 0) return 'configured';
  return 'none';
}

/**
 * 根据 token 和单价估算成本。
 * options 可直接传成本设置字段，也可传 { costSettings, charsPerToken }。
 * - 已记录的顶层/成员成本优先（recordedCost）；
 * - 否则按 promptTokens / completionTokens × 每百万 token 单价（priceBasedCost）；
 * - 返回合计与每个成员的 { promptTokens, completionTokens, cost, ... }。
 */
export function estimateUsageCost(usageInput, options = {}) {
  const opts = isObject(options) ? options : {};
  const usage = normalizeUsage(usageInput);
  const costSettings = resolveCostSettings(usage, opts);
  const charsPerToken = positiveCharsPerToken(opts.charsPerToken);
  const promptPrice = costSettings.promptPricePerMillion;
  const completionPrice = costSettings.completionPricePerMillion;
  const computePrice = (promptTokens, completionTokens) => roundCost(
    (promptTokens / 1000000) * promptPrice + (completionTokens / 1000000) * completionPrice,
  );

  const byMember = {};
  let memberPromptTokens = 0;
  let memberCompletionTokens = 0;
  let memberRecordedCost = 0;
  let anyPromptEstimated = false;
  let anyCompletionEstimated = false;

  for (const [memberId, row] of Object.entries(usage.byMember)) {
    const pair = resolvePair(row, charsPerToken);
    const priceBasedCost = computePrice(pair.promptTokens, pair.completionTokens);
    const recordedCost = nonNegNumber(row.cost);
    const cost = recordedCost > 0 ? recordedCost : priceBasedCost;
    byMember[memberId] = {
      turns: row.turns,
      promptTokens: pair.promptTokens,
      completionTokens: pair.completionTokens,
      totalTokens: pair.totalTokens,
      promptTokensEstimated: pair.promptTokensEstimated,
      completionTokensEstimated: pair.completionTokensEstimated,
      estimatedPromptChars: row.estimatedPromptChars,
      estimatedCompletionChars: row.estimatedCompletionChars,
      recordedCost,
      priceBasedCost,
      cost,
      costSource: costSourceOf(recordedCost, priceBasedCost),
    };
    memberPromptTokens += pair.promptTokens;
    memberCompletionTokens += pair.completionTokens;
    memberRecordedCost = roundCost(memberRecordedCost + recordedCost);
    anyPromptEstimated = anyPromptEstimated || pair.promptTokensEstimated;
    anyCompletionEstimated = anyCompletionEstimated || pair.completionTokensEstimated;
  }

  const totalPair = resolvePair(usage, charsPerToken);
  // 顶层 token 缺失（老数据/手写数据）时，用成员明细兜底。
  const promptTokens = totalPair.promptTokens > 0 ? totalPair.promptTokens : memberPromptTokens;
  const completionTokens = totalPair.completionTokens > 0 ? totalPair.completionTokens : memberCompletionTokens;
  const promptTokensEstimated = totalPair.promptTokens > 0 ? totalPair.promptTokensEstimated : anyPromptEstimated;
  const completionTokensEstimated = totalPair.completionTokens > 0 ? totalPair.completionTokensEstimated : anyCompletionEstimated;
  const priceBasedCost = computePrice(promptTokens, completionTokens);
  const recordedCost = usage.estimatedCost > 0 ? usage.estimatedCost : memberRecordedCost;
  const estimatedCost = recordedCost > 0 ? recordedCost : priceBasedCost;

  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    promptTokensEstimated,
    completionTokensEstimated,
    recordedCost,
    priceBasedCost,
    estimatedCost,
    costSource: costSourceOf(recordedCost, priceBasedCost),
    promptPricePerMillion: promptPrice,
    completionPricePerMillion: completionPrice,
    byMember,
  };
}

/**
 * 从群消息按 G01 estimateGroupUsage 的口径估算用量（没有记录 usage 时的兜底）。
 * 复用 groupChatCore.estimateGroupUsage 的字符/token 口径，再按成本设置补成本；
 * 不修改入参，不调用模型。
 */
export function estimateUsageFromMessages(input, options = {}) {
  const opts = isObject(options) ? options : {};
  const costSettings = resolveCostSettings(input, opts);
  const hasExplicitCharsPerToken = positiveCharsPerTokenRaw(opts.charsPerToken) > 0;
  const charsPerToken = positiveCharsPerToken(opts.charsPerToken);
  const raw = coreEstimateGroupUsage(input, {
    ...(hasExplicitCharsPerToken ? { charsPerToken } : {}),
    promptPricePerMillion: 0,
    completionPricePerMillion: 0,
  });
  const usage = normalizeUsage(raw);
  if (isObject(raw.chars)) {
    usage.estimatedPromptChars = nonNegNumber(raw.chars.prompt);
    usage.estimatedCompletionChars = nonNegNumber(raw.chars.completion);
  }
  // 从消息字符/文本估算出来的 token 都是估算值（不是接口 usage）。
  if (usage.promptTokens > 0) usage.promptTokensEstimated = true;
  if (usage.completionTokens > 0) usage.completionTokensEstimated = true;
  const cost = estimateUsageCost(usage, { costSettings, charsPerToken });
  usage.estimatedCost = cost.estimatedCost;
  for (const [memberId, row] of Object.entries(cost.byMember)) {
    if (usage.byMember[memberId]) usage.byMember[memberId].cost = row.cost;
  }
  return usage;
}

// ---------------------------------------------------------------------------
// 预算判断
// ---------------------------------------------------------------------------

function computeBudget(spentInput, costSettings) {
  const spent = roundCost(spentInput);
  const limit = costSettings.budgetLimit;
  const hardStop = costSettings.budgetHardStop === true;
  const warnRatio = costSettings.budgetWarnRatio;
  const configured = costSettings.budgetEnabled === true;
  const enabled = configured && limit > 0;
  const base = {
    enabled,
    configured,
    hardStop,
    warnRatio,
    limit,
    spent,
    remaining: limit > 0 ? roundCost(Math.max(0, limit - spent)) : 0,
    ratio: 0,
    percent: 0,
    atLimit: false,
    exceeded: false,
    shouldWarn: false,
    shouldBlock: false,
    message: '未开启预算上限。',
  };
  if (!enabled) {
    return {
      ...base,
      status: 'disabled',
      message: configured ? '已开启预算提醒，但预算上限为 0，暂不生效。' : '未开启预算上限。',
    };
  }

  const ratio = spent / limit;
  const percent = Math.round(ratio * 10000) / 100;
  const exceeded = spent > limit;
  const atLimit = spent >= limit;
  const status = exceeded ? 'exceeded' : (spent >= limit * warnRatio ? 'warning' : 'ok');
  const remaining = roundCost(Math.max(0, limit - spent));
  const shouldBlock = hardStop && atLimit;
  let message;
  if (exceeded) {
    message = `已超出预算上限：预计 ${formatUsageCost(spent)} / 上限 ${formatUsageCost(limit)}。`;
  } else if (atLimit) {
    message = `已达到预算上限：预计 ${formatUsageCost(spent)} / 上限 ${formatUsageCost(limit)}，剩余 0。`;
  } else if (status === 'warning') {
    message = `接近预算上限：已用 ${Math.round(ratio * 100)}%，预计 ${formatUsageCost(spent)} / 上限 ${formatUsageCost(limit)}，剩余 ${formatUsageCost(remaining)}。`;
  } else {
    message = `预算内：预计 ${formatUsageCost(spent)} / 上限 ${formatUsageCost(limit)}，剩余 ${formatUsageCost(remaining)}。`;
  }
  return {
    ...base,
    status,
    remaining,
    ratio,
    percent,
    atLimit,
    exceeded,
    shouldWarn: status === 'warning' || status === 'exceeded',
    shouldBlock,
    message,
  };
}

/**
 * 预算/软限制判断。
 * - 输入可传群对象（用 group.usage）或用量对象；
 * - 第二个参数可传成本设置字段，或 { costSettings, charsPerToken }；
 * - 不传成本设置时，群对象会依次取 group.costSettings / group.settings；
 * - status: disabled | ok | warning | exceeded；
 * - shouldBlock 仅在 hardStop 且已到/超上限时为 true；软限制只 shouldWarn。
 */
export function evaluateBudget(input, options = {}) {
  const costSettings = resolveCostSettings(input, options);
  const charsPerToken = positiveCharsPerToken(isObject(options) ? options.charsPerToken : undefined);
  const usage = normalizeUsage(input);
  const cost = estimateUsageCost(usage, { costSettings, charsPerToken });
  return computeBudget(cost.estimatedCost, costSettings);
}

// ---------------------------------------------------------------------------
// 汇总（每群 / 每成员）
// ---------------------------------------------------------------------------

function emptySummaryRow(memberId, member) {
  return {
    memberId,
    name: (isObject(member) && typeof member.name === 'string' && member.name.trim())
      || (isObject(member) && typeof member.personaName === 'string' && member.personaName.trim())
      || memberId
      || '未归属成员',
    personaName: isObject(member) && typeof member.personaName === 'string' ? member.personaName : '',
    color: isObject(member) && typeof member.color === 'string' ? member.color : '',
    enabled: !isObject(member) || member.enabled !== false,
    muted: isObject(member) && member.muted === true,
    unknown: !isObject(member),
    turns: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    promptTokensEstimated: false,
    completionTokensEstimated: false,
    estimatedPromptChars: 0,
    estimatedCompletionChars: 0,
    recordedCost: 0,
    priceBasedCost: 0,
    cost: 0,
    costSource: 'none',
    privateTurns: 0,
    privatePromptTokens: 0,
    privateCompletionTokens: 0,
    privateCost: 0,
    hasUsage: false,
  };
}

function buildSummaryRow(memberId, member, usageRow, costRow) {
  const base = emptySummaryRow(memberId, member);
  if (!usageRow && !costRow) return base;
  const turns = usageRow ? nonNegInt(usageRow.turns) : 0;
  const cost = costRow || {};
  const row = {
    ...base,
    turns,
    promptTokens: nonNegInt(cost.promptTokens),
    completionTokens: nonNegInt(cost.completionTokens),
    totalTokens: nonNegInt(cost.totalTokens),
    promptTokensEstimated: cost.promptTokensEstimated === true,
    completionTokensEstimated: cost.completionTokensEstimated === true,
    estimatedPromptChars: usageRow ? nonNegNumber(usageRow.estimatedPromptChars) : 0,
    estimatedCompletionChars: usageRow ? nonNegNumber(usageRow.estimatedCompletionChars) : 0,
    recordedCost: nonNegNumber(cost.recordedCost),
    priceBasedCost: nonNegNumber(cost.priceBasedCost),
    cost: nonNegNumber(cost.cost !== undefined ? cost.cost : cost.estimatedCost),
    costSource: typeof cost.costSource === 'string' ? cost.costSource : 'none',
    privateTurns: usageRow ? nonNegInt(usageRow.privateTurns) : 0,
    privatePromptTokens: usageRow ? nonNegInt(usageRow.privatePromptTokens) : 0,
    privateCompletionTokens: usageRow ? nonNegInt(usageRow.privateCompletionTokens) : 0,
    privateCost: usageRow ? nonNegNumber(usageRow.privateCost) : 0,
  };
  row.hasUsage = row.turns > 0 || row.totalTokens > 0 || row.recordedCost > 0;
  return row;
}

/**
 * 汇总一个群的用量/成本，输出面板与设置页直接可用的结构：
 * - totals 与顶层同名数字（turns/promptTokens/completionTokens/totalTokens/estimatedCost/...）；
 * - members：按群成员顺序排列（未使用的成员也在，hasUsage=false），
 *   再接 byMember 里多出来的未知 id；旧数据只有顶层数字时追加“未归属成员”行；
 * - budget：预算判断结果；costSettings：归一后的成本设置；usage：归一后的原始用量。
 * - options 支持 { usage, costSettings, charsPerToken, members }。
 */
export function summarizeUsage(input, options = {}) {
  const opts = isObject(options) ? options : {};
  const groupLike = isGroupLike(input);
  const rawUsage = opts.usage !== undefined ? opts.usage : (isObject(input) ? input : {});
  const usage = normalizeUsage(rawUsage);
  const costSettings = resolveCostSettings(input, opts);
  const charsPerToken = positiveCharsPerToken(opts.charsPerToken);
  const cost = estimateUsageCost(usage, { costSettings, charsPerToken });

  const memberSource = Array.isArray(opts.members)
    ? opts.members
    : (groupLike && Array.isArray(input.members) ? input.members : []);
  const membersById = new Map();
  for (const member of memberSource) {
    if (!isObject(member)) continue;
    const id = cleanMemberId(member.id);
    if (id && !membersById.has(id)) membersById.set(id, member);
  }

  const rows = [];
  const seen = new Set();
  for (const [memberId, member] of membersById) {
    seen.add(memberId);
    rows.push(buildSummaryRow(memberId, member, usage.byMember[memberId], cost.byMember[memberId]));
  }
  for (const [memberId, usageRow] of Object.entries(usage.byMember)) {
    if (seen.has(memberId)) continue;
    seen.add(memberId);
    rows.push(buildSummaryRow(memberId, null, usageRow, cost.byMember[memberId]));
  }
  if (Object.keys(usage.byMember).length === 0
    && (usage.turns > 0 || cost.totalTokens > 0 || cost.recordedCost > 0)) {
    rows.push(buildSummaryRow('', null, usage, cost));
    rows[rows.length - 1].name = '未归属成员';
  }

  const memberTurns = Object.values(usage.byMember).reduce((sum, row) => sum + row.turns, 0);
  const totals = {
    turns: usage.turns > 0 ? usage.turns : memberTurns,
    promptTokens: cost.promptTokens,
    completionTokens: cost.completionTokens,
    totalTokens: cost.totalTokens,
    recordedCost: cost.recordedCost,
    priceBasedCost: cost.priceBasedCost,
    estimatedCost: cost.estimatedCost,
    costSource: cost.costSource,
    estimatedPromptChars: usage.estimatedPromptChars,
    estimatedCompletionChars: usage.estimatedCompletionChars,
    privateTurns: usage.privateTurns,
    privatePromptTokens: usage.privatePromptTokens,
    privateCompletionTokens: usage.privateCompletionTokens,
    privateEstimatedCost: usage.privateEstimatedCost,
  };
  const hasUsage = totals.turns > 0
    || totals.totalTokens > 0
    || totals.recordedCost > 0
    || rows.some((row) => row.hasUsage === true);

  return {
    groupId: isObject(input) && typeof input.id === 'string' ? input.id : '',
    groupName: isObject(input) && typeof input.name === 'string' ? input.name : '',
    usage,
    costSettings,
    charsPerToken,
    totals,
    ...totals,
    promptTokensEstimated: cost.promptTokensEstimated,
    completionTokensEstimated: cost.completionTokensEstimated,
    members: rows,
    hasUsage,
    budget: computeBudget(totals.estimatedCost, costSettings),
  };
}

export function summarizeGroupUsage(input, options = {}) {
  return summarizeUsage(input, options);
}

/** 取单个成员的摘要行；找不到返回 null。 */
export function summarizeMemberUsage(input, memberId, options = {}) {
  const id = cleanMemberId(memberId);
  if (!id) return null;
  const summary = summarizeUsage(input, options);
  return summary.members.find((row) => row.memberId === id) || null;
}

// ---------------------------------------------------------------------------
// 备用接口 / 失败统计（只记数字，不调用接口）
// ---------------------------------------------------------------------------

export function createFailureStats() {
  return { fallbacks: 0, errors: 0, retries: 0, byMember: {} };
}

function normalizeFailureRow(raw) {
  const src = isObject(raw) ? raw : {};
  return {
    fallbacks: nonNegInt(readNumber(src, ['fallbacks', 'fallback', 'fallbackCount', 'fallbackAttempts'])),
    errors: nonNegInt(readNumber(src, ['errors', 'error', 'errorCount', 'failures'])),
    retries: nonNegInt(readNumber(src, ['retries', 'retry', 'retryCount'])),
  };
}

function addFailureRow(target, row) {
  target.fallbacks += row.fallbacks;
  target.errors += row.errors;
  target.retries += row.retries;
}

/**
 * 归一备用/失败统计：
 * { fallbacks, errors, retries, byMember: { [id]: { fallbacks, errors, retries } } }。
 * 别名：fallback/fallbackCount、error/errorCount/failures、retry/retryCount。
 */
export function normalizeFailureStats(raw) {
  const src = isObject(raw) ? raw : {};
  const out = createFailureStats();
  out.fallbacks = nonNegInt(readNumber(src, ['fallbacks', 'fallback', 'fallbackCount', 'fallbackAttempts']));
  out.errors = nonNegInt(readNumber(src, ['errors', 'error', 'errorCount', 'failures']));
  out.retries = nonNegInt(readNumber(src, ['retries', 'retry', 'retryCount']));
  if (isObject(src.byMember)) {
    for (const [rawKey, rawRow] of Object.entries(src.byMember)) {
      const memberId = cleanMemberId(rawKey);
      if (!memberId || !isObject(rawRow)) continue;
      const row = normalizeFailureRow(rawRow);
      const existing = out.byMember[memberId];
      if (existing) addFailureRow(existing, row);
      else out.byMember[memberId] = row;
    }
  }
  // 旧数据/手写数据可能只写了成员行没写合计；合计至少不少于成员行之和。
  let memberFallbacks = 0;
  let memberErrors = 0;
  let memberRetries = 0;
  for (const row of Object.values(out.byMember)) {
    memberFallbacks += row.fallbacks;
    memberErrors += row.errors;
    memberRetries += row.retries;
  }
  out.fallbacks = Math.max(out.fallbacks, memberFallbacks);
  out.errors = Math.max(out.errors, memberErrors);
  out.retries = Math.max(out.retries, memberRetries);
  return out;
}

const FAILURE_KIND_FIELDS = Object.freeze({
  fallback: 'fallbacks',
  fallbacks: 'fallbacks',
  error: 'errors',
  errors: 'errors',
  retry: 'retries',
  retries: 'retries',
});

/**
 * 记录一次备用/失败/重试事件。memberId 可空（只记合计）；count 默认 1。
 * 不调用任何接口，只返回新的统计对象。
 */
export function recordFailureEvent(stats, kind, memberId = '', count = 1) {
  const out = normalizeFailureStats(stats);
  const field = FAILURE_KIND_FIELDS[String(kind || '').trim().toLowerCase()];
  const amount = nonNegInt(count);
  if (!field || amount <= 0) return out;
  out[field] += amount;
  const id = cleanMemberId(memberId);
  if (id) {
    const row = out.byMember[id] || { fallbacks: 0, errors: 0, retries: 0 };
    row[field] += amount;
    out.byMember[id] = row;
  }
  return out;
}

export function recordFallback(stats, memberId = '', count = 1) {
  return recordFailureEvent(stats, 'fallback', memberId, count);
}

export function recordError(stats, memberId = '', count = 1) {
  return recordFailureEvent(stats, 'error', memberId, count);
}

export function recordRetry(stats, memberId = '', count = 1) {
  return recordFailureEvent(stats, 'retry', memberId, count);
}

/** 合并多份失败统计；支持变参或单个数组。 */
export function mergeFailureStats(...items) {
  const list = items.length === 1 && Array.isArray(items[0]) ? items[0] : items;
  const out = createFailureStats();
  for (const item of list) {
    const stats = normalizeFailureStats(item);
    out.fallbacks += stats.fallbacks;
    out.errors += stats.errors;
    out.retries += stats.retries;
    for (const [memberId, row] of Object.entries(stats.byMember)) {
      const target = out.byMember[memberId];
      if (target) addFailureRow(target, row);
      else out.byMember[memberId] = { ...row };
    }
  }
  return out;
}

/**
 * 汇总失败统计：接受群对象（读 group.failureStats）或统计对象，附带成员名。
 * 返回 { stats, fallbacks, errors, retries, total, members, hasFailures }。
 */
export function summarizeFailureStats(input, options = {}) {
  const opts = isObject(options) ? options : {};
  const groupLike = isGroupLike(input);
  let raw;
  if (opts.stats !== undefined) raw = opts.stats;
  else if (groupLike) raw = isObject(input.failureStats) ? input.failureStats : undefined;
  else raw = input;
  const stats = normalizeFailureStats(raw);
  const memberSource = Array.isArray(opts.members)
    ? opts.members
    : (groupLike && Array.isArray(input.members) ? input.members : []);
  const membersById = new Map();
  for (const member of memberSource) {
    if (!isObject(member)) continue;
    const id = cleanMemberId(member.id);
    if (id && !membersById.has(id)) membersById.set(id, member);
  }
  const rows = [];
  const seen = new Set();
  for (const [memberId, member] of membersById) {
    seen.add(memberId);
    const row = stats.byMember[memberId] || { fallbacks: 0, errors: 0, retries: 0 };
    rows.push({
      memberId,
      name: (typeof member.name === 'string' && member.name.trim()) || memberId,
      fallbacks: row.fallbacks,
      errors: row.errors,
      retries: row.retries,
      total: row.fallbacks + row.errors + row.retries,
    });
  }
  for (const [memberId, row] of Object.entries(stats.byMember)) {
    if (seen.has(memberId)) continue;
    rows.push({
      memberId,
      name: memberId,
      fallbacks: row.fallbacks,
      errors: row.errors,
      retries: row.retries,
      total: row.fallbacks + row.errors + row.retries,
    });
  }
  const total = stats.fallbacks + stats.errors + stats.retries;
  return {
    stats,
    fallbacks: stats.fallbacks,
    errors: stats.errors,
    retries: stats.retries,
    total,
    members: rows,
    hasFailures: total > 0,
  };
}

// ---------------------------------------------------------------------------
// 显示辅助
// ---------------------------------------------------------------------------

/** 成本显示：最多 6 位小数，去掉末尾 0；非法/负数按 0。 */
export function formatUsageCost(value) {
  const rounded = Math.round(nonNegNumber(value) * 1e6) / 1e6;
  if (rounded === 0) return '0';
  return rounded.toFixed(6).replace(/\.?0+$/, '');
}

/** token 数字显示：千分位，非负整数。 */
export function formatTokenCount(value) {
  const count = Math.max(0, Math.round(nonNegNumber(value)));
  return String(count).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
