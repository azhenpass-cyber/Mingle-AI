/**
 * 全提示词上下文预算（统一 token 估算见 tokenEstimate.js；不依赖 tokenizer）。
 * 估算只是参考，不是接口账单。
 */

import { CJK_CHARS_PER_TOKEN, estimateTokens } from './tokenEstimate.js';

/** 旧常量保留兼容（中文/混合场景的保守比例）；新代码请用 tokenEstimate.estimateTokens。 */
export const PROMPT_CHARS_PER_TOKEN = CJK_CHARS_PER_TOKEN;

export function estimatePromptTokens(text) {
  return estimateTokens(text);
}

export function estimateMessagesTokens(messages) {
  return (Array.isArray(messages) ? messages : []).reduce((sum, message) => {
    const content = typeof message === 'string' ? message : message?.content;
    const value = typeof content === 'string' ? content : content == null ? '' : String(content);
    // 每条消息额外预留少量角色/分隔开销，避免低估。
    return sum + estimatePromptTokens(value) + 4;
  }, 0);
}

/**
 * 在固定块（system/示例/作者注/Post-History/平台锁）之外裁剪历史消息。
 * - 始终保留消息的原有顺序；
 * - 从最旧的历史消息开始丢弃，至少保留最新一条历史消息；
 * - 不优先裁剪系统提示词、世界书、平台身份锁等固定内容。
 *
 * 返回值除旧字段外，额外给出固定块/历史块的 token 明细与固定块是否超预算，
 * 供发送前预检（summarizePreSendBudget）与界面展示使用。
 */
export function trimChatHistoryToBudget({
  fixedMessages = [],
  historyMessages = [],
  tailMessages = [],
  contextTokenBudget = 0,
  maxOutputTokens = 0,
} = {}) {
  const budget = Math.max(0, Math.round(Number(contextTokenBudget) || 0));
  const history = Array.isArray(historyMessages) ? historyMessages.slice() : [];
  const fixed = Array.isArray(fixedMessages) ? fixedMessages : [];
  const tail = Array.isArray(tailMessages) ? tailMessages : [];
  const outputTokens = Math.max(0, Math.round(Number(maxOutputTokens) || 0));
  const inputBudget = budget > 0 ? Math.max(0, budget - outputTokens) : 0;
  const fixedOnlyTokens = estimateMessagesTokens(fixed);
  const tailOnlyTokens = estimateMessagesTokens(tail);
  const fixedBlockTokens = fixedOnlyTokens + tailOnlyTokens;
  const originalHistoryCount = history.length;
  const historyTokens = estimateMessagesTokens(history);
  const projectedInputTokens = fixedBlockTokens + historyTokens;
  let inputTokens = projectedInputTokens;
  let dropped = 0;
  if (budget > 0) {
    while (history.length > 1 && inputTokens > inputBudget) {
      const removed = history.shift();
      inputTokens -= estimatePromptTokens(removed?.content) + 4;
      dropped += 1;
    }
  }
  const keptHistoryTokens = estimateMessagesTokens(history);
  const fixedOverBudget = budget > 0 && fixedBlockTokens > inputBudget;
  const projectedOverBudget = budget > 0 && projectedInputTokens > inputBudget;
  const overBudget = budget > 0 && inputTokens > inputBudget;
  return {
    messages: [...fixed, ...history, ...tail],
    budgetTokens: budget,
    inputBudgetTokens: inputBudget,
    outputReserveTokens: outputTokens,
    estimatedInputTokens: Math.max(0, inputTokens),
    // 固定块（system/角色/预设/世界书/后置/平台锁）不会被裁剪；单独标出便于预检解释。
    fixedTokens: fixedOnlyTokens,
    tailTokens: tailOnlyTokens,
    fixedBlockTokens,
    historyTokens,
    keptHistoryTokens,
    projectedInputTokens,
    projectedOverBudget,
    fixedOverBudget,
    overBudget,
    historyCount: originalHistoryCount,
    droppedHistoryCount: dropped,
    keptHistoryCount: history.length,
  };
}

/**
 * 发送前 Token 预检摘要（纯函数）：把 buildChatMessagesWithMeta / trimChatHistoryToBudget
 * 返回的 budget 转成界面可直接展示的状态、文案与可执行动作。
 *
 * 约定：
 * - budgetTokens <= 0 视为不限制（status = 'unlimited'，不阻止）；
 * - blocked 仅在“即使自动裁剪历史后仍然超预算”时为 true；固定块超预算也属于 blocked；
 * - fixedOverBudget 为 true 时明确提示“裁剪历史无法降低固定块”，canTrimHistory 为 false；
 * - status = 'unlimited' | 'ok' | 'near' | 'trimmed' | 'over' | 'fixed-over'；
 * - 所有数值仍是估算，不是账单。
 */
export function summarizePreSendBudget(budget = {}) {
  const src = budget && typeof budget === 'object' ? budget : {};
  const budgetTokens = Math.max(0, Math.round(Number(src.budgetTokens) || 0));
  const outputReserveTokens = Math.max(0, Math.round(Number(src.outputReserveTokens) || 0));
  const inputBudgetTokens = budgetTokens > 0
    ? Math.max(0, Number.isFinite(Number(src.inputBudgetTokens))
      ? Math.round(Number(src.inputBudgetTokens))
      : Math.max(0, budgetTokens - outputReserveTokens))
    : 0;
  const fixedBlockTokens = Math.max(0, Math.round(
    Number.isFinite(Number(src.fixedBlockTokens))
      ? Number(src.fixedBlockTokens)
      : (Number(src.fixedTokens) || 0) + (Number(src.tailTokens) || 0),
  ));
  const estimatedInputTokens = Math.max(0, Math.round(Number(src.estimatedInputTokens) || 0));
  const projectedInputTokens = Math.max(
    estimatedInputTokens,
    Math.round(Number(src.projectedInputTokens) || estimatedInputTokens),
  );
  const historyTokens = Math.max(0, Math.round(Number(src.historyTokens) || 0));
  const keptHistoryTokens = Math.max(0, Math.round(
    Number.isFinite(Number(src.keptHistoryTokens)) ? Number(src.keptHistoryTokens) : historyTokens,
  ));
  const droppedHistoryCount = Math.max(0, Math.round(Number(src.droppedHistoryCount) || 0));
  const keptHistoryCount = Math.max(0, Math.round(Number(src.keptHistoryCount) || 0));
  const historyCount = Math.max(keptHistoryCount, Math.round(Number(src.historyCount) || 0));
  const enabled = budgetTokens > 0;
  const fixedOverBudget = enabled && (
    src.fixedOverBudget === true
    || fixedBlockTokens > inputBudgetTokens
  );
  const overBudget = enabled && (
    src.overBudget === true
    || estimatedInputTokens > inputBudgetTokens
  );
  const projectedOverBudget = enabled && (
    src.projectedOverBudget === true
    || projectedInputTokens > inputBudgetTokens
  );
  const canTrimHistory = enabled && !fixedOverBudget && historyCount > 1;
  const autoTrimmed = !overBudget && projectedOverBudget && droppedHistoryCount > 0;
  const near = enabled && !overBudget && !autoTrimmed && inputBudgetTokens > 0
    && estimatedInputTokens >= inputBudgetTokens * 0.8;
  let status = 'unlimited';
  if (enabled) {
    if (fixedOverBudget) status = 'fixed-over';
    else if (overBudget) status = 'over';
    else if (autoTrimmed) status = 'trimmed';
    else if (near) status = 'near';
    else status = 'ok';
  }
  const blocked = overBudget;
  let message;
  if (!enabled) {
    message = `未设置上下文预算；当前发送约 ${estimatedInputTokens} tokens（估算，不是账单）。`;
  } else if (fixedOverBudget) {
    message = `固定块（系统/预设/世界书/后置）约 ${fixedBlockTokens} tokens，已超过输入预算 ${inputBudgetTokens} tokens；裁剪历史无法降低固定块，请换轻量预设、精简世界书/角色卡，或调大上下文预算。`;
  } else if (overBudget) {
    message = `即使裁剪历史，发送仍超出输入预算：约 ${estimatedInputTokens}/${inputBudgetTokens} tokens（固定块 ${fixedBlockTokens}）。请换轻量预设、缩短输入或调大上下文预算。`;
  } else if (autoTrimmed) {
    message = `当前历史+输入约 ${projectedInputTokens} tokens，发送时会自动裁剪最旧的 ${droppedHistoryCount} 条历史，裁剪后约 ${estimatedInputTokens}/${inputBudgetTokens} tokens。`;
  } else if (near) {
    message = `接近上下文预算：约 ${estimatedInputTokens}/${inputBudgetTokens} tokens，建议留意预设/世界书体积。`;
  } else {
    message = `预算内：约 ${estimatedInputTokens}/${inputBudgetTokens} tokens（已预留输出 ${outputReserveTokens} tokens）。`;
  }
  return {
    enabled,
    budgetTokens,
    inputBudgetTokens,
    outputReserveTokens,
    fixedBlockTokens,
    fixedTokens: Math.max(0, Math.round(Number(src.fixedTokens) || 0)),
    tailTokens: Math.max(0, Math.round(Number(src.tailTokens) || 0)),
    estimatedInputTokens,
    projectedInputTokens,
    historyTokens,
    keptHistoryTokens,
    droppedHistoryCount,
    keptHistoryCount,
    historyCount,
    remainingTokens: enabled ? Math.max(0, inputBudgetTokens - estimatedInputTokens) : 0,
    ratio: enabled && inputBudgetTokens > 0 ? estimatedInputTokens / inputBudgetTokens : 0,
    status,
    blocked,
    fixedOverBudget,
    canTrimHistory,
    autoTrimmed,
    overBudget,
    message,
    note: '估算，不是账单',
  };
}
