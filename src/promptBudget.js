/** 全提示词上下文预算（按约 1.6 字符 / token 粗略估算，不依赖 tokenizer）。 */

export const PROMPT_CHARS_PER_TOKEN = 1.6;

export function estimatePromptTokens(text) {
  const value = String(text ?? '');
  if (!value) return 0;
  return Math.ceil(value.length / PROMPT_CHARS_PER_TOKEN);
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
  const fixedTokens = estimateMessagesTokens(fixed) + estimateMessagesTokens(tail);
  const originalHistoryCount = history.length;
  let inputTokens = fixedTokens + estimateMessagesTokens(history);
  let dropped = 0;
  if (budget > 0) {
    while (history.length > 1 && inputTokens > inputBudget) {
      const removed = history.shift();
      inputTokens -= estimatePromptTokens(removed?.content) + 4;
      dropped += 1;
    }
  }
  return {
    messages: [...fixed, ...history, ...tail],
    budgetTokens: budget,
    inputBudgetTokens: inputBudget,
    outputReserveTokens: outputTokens,
    estimatedInputTokens: Math.max(0, inputTokens),
    overBudget: budget > 0 && inputTokens > inputBudget,
    historyCount: originalHistoryCount,
    droppedHistoryCount: dropped,
    keptHistoryCount: history.length,
  };
}
