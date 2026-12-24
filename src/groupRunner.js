/**
 * G04 群聊多 API 顺序执行器（纯逻辑，不依赖 React / Electron）。
 *
 * 通过现有聊天 IPC（startChat / onChatEvent / cancelChat / offChatEvent）逐个成员生成群消息；
 * 群消息只写在本地的 workingGroup 副本上，并通过 onUpdate(nextGroup, event) 回传，绝不写单聊 sessions。
 *
 * 约定：
 * - runGroupBurst({ group, triggerMessage, onUpdate, signal, chatClient, state, ... })
 *   - group：当前群（含已由 UI 追加的 triggerMessage；若 triggerMessage 不在 messages 里，本函数会补入一份副本）。
 *   - triggerMessage：本轮触发消息；支持消息对象或字符串；不传则用群内最后一条非系统消息作为触发。
 *   - onUpdate(nextGroup, event)：每次内容/状态变化都回传新的 group；event.type 见下方事件协议。
 *   - signal：AbortSignal；中止时取消当前请求、保留已生成内容、把当前消息标 stopped、停止后续成员。
 *   - chatClient：默认取 window.mingle；测试可注入 { startChat, onChatEvent, offChatEvent, cancelChat }。
 *   - state：用于解析成员接口、角色卡/预设/世界书（只读，不修改）。
 *   - onlyMemberId / failedMessageId：可选，供 UI 的“重试该成员”使用。onlyMemberId 时只执行该成员，不
 *     调用导演、不续聊、不重置整轮；failedMessageId 若仍在群里会先移除旧失败消息再生成一条新消息。
 *   - planTurns / buildMessages / isPassText / nextTurnBudget / parseMentions：可注入 G02/G03/G01 的对应函数；
 *     默认在文件顶部接入 src/groupDirector.js、src/groupPrompt.js、src/groupChatCore.js。
 * - 导演续聊：初始批次用用户触发消息规划；之后若 plan.end === false 且 allowBotToBot 允许，则把刚生成的
 *   bot 消息作为新 trigger 再次规划，直到 end、预算用完或没有新成员。
 * - 事件协议：
 *   { type:'burst-start', groupId, triggerId }
 *   { type:'member-start', groupId, memberId, memberName, messageId, requestId, providerId, model, attempt, fallback, retry }
 *   { type:'delta', groupId, memberId, memberName, messageId, requestId, delta, reasoningDelta, content, attempt, fallback }
 *   { type:'member-done', groupId, memberId, memberName, messageId, requestId, content, usage, attempt, fallback }
 *   { type:'member-skipped', groupId, memberId, memberName, messageId, requestId, attempt, fallback }
 *   { type:'member-stopped', groupId, memberId, memberName, messageId, requestId, content, attempt, fallback }
 *   { type:'member-error', groupId, memberId, memberName, messageId, requestId, error, attempt, fallback, willRetry, final }
 *   { type:'system', groupId, messageId, content, stopReason }
 *   { type:'burst-end', groupId, reason, stopped, turns, replies, skipped, failed, startedAt, endedAt }
 * - 结果：{ group, stopReason, stopped, turns, replies, skipped, failed, usage, startedAt, endedAt }。
 *   stopReason：'user' | 'limit' | 'director-end' | 'empty' | 'bot-to-bot-disabled' | 'no-members' |
 *               'client-unavailable' | 'director-error' | 'retry' | 'budget'。
 *   'budget'：成本预算硬停（group.settings 里 budgetEnabled + budgetLimit > 0 + budgetHardStop 且
 *   evaluateBudget(...).shouldBlock 为真），本轮后续成员调用不再发起。
 *
 * 说明（避免与单聊全局监听冲突）：
 * - 每个请求使用唯一 requestId（前缀 grp-），事件处理只认自己的 requestId；退出时一定 offChatEvent。
 * - chat:event 的 done 事件可能带 provider 返回的 usage（main.cjs 在能拿到时透传）；真实 usage
 *   优先用于累计，拿不到时按统一 token 估算（中文/混合文本逐条估算，不是简单字符 / 4），
 *   并在用量对象上标记 promptTokensEstimated / completionTokensEstimated 供成本面板标注“按字符估算”。
 * - costTracking=false 时不累计新的轮次/token/成本（已有记录不变）；预算硬停仍按已有用量判断。
 */

import { isPassText as coreIsPassText, nextTurnBudget as coreNextTurnBudget, parseMentions as coreParseMentions } from './groupChatCore.js';
import { planGroupTurns as directorPlanGroupTurns } from './groupDirector.js';
import { buildGroupMemberMessages as promptBuildGroupMemberMessages, cleanGroupMemberOutput } from './groupPrompt.js';
import {
  parseGroupImageBlocks,
  resolveGroupImagePolicy,
  buildFallbackGroupImageRequest,
} from './groupMedia.js';
import { resolveGroupMemberPreset } from './groupPreset.js';
import { estimateMessagesTokens } from './promptBudget.js';
import { estimateTokens } from './tokenEstimate.js';
import { evaluateBudget, normalizeCostSettings } from './groupUsage.js';
import {
  parseWhisperBlocks,
  buildPrivateMessages as privateBuildMessages,
  normalizePrivateThread,
  appendPrivateMessage,
  updatePrivateMessage,
} from './groupPrivate.js';

const DEFAULT_SETTINGS = Object.freeze({
  allowBotToBot: true,
  maxConsecutiveBotTurns: 4,
  maxTurnsPerBurst: 6,
  directorMode: 'rules',
});

const stamp = () => new Date().toISOString();
let serial = 0;
const uid = (prefix) => `${prefix}-${Date.now().toString(36)}-${(++serial).toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const ACTIVE_BURSTS = new Map();
const finiteNumber = (value) => {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
};
const clampInt = (value, min, max, fallback) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
};
const errorText = (error) => {
  const raw = typeof error === 'string' ? error : (error?.message || '');
  return String(raw || '').trim() || '请求失败。';
};

/** 无注入或注入函数异常时的 PASS 兜底识别。 */
function fallbackIsPassText(text) {
  const value = String(text ?? '').trim();
  if (!value) return false;
  return /^(?:pass|\[pass\]|（不发言）|\(不发言\)|跳过|沉默)$/i.test(value);
}

/** 无 G01 时的保守剩余轮次估算：数最后一条用户消息之后的机器人消息。 */
function fallbackNextTurnBudget(group, trigger) {
  const settings = group?.settings && typeof group.settings === 'object' ? group.settings : {};
  const maxConsecutive = clampInt(settings.maxConsecutiveBotTurns, 1, 10, 4);
  const maxPerBurst = clampInt(settings.maxTurnsPerBurst, 1, 50, 6);
  const cap = Math.min(maxConsecutive, maxPerBurst);
  const messages = Array.isArray(group?.messages) ? group.messages : [];
  let count = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (!message) continue;
    if (message.senderType === 'user' || message.senderId === 'user') break;
    if (message.senderType === 'bot') count += 1;
  }
  return Math.max(0, cap - count);
}

/** 无 G01 时的简化 @ 解析（只用于给群消息回填 mentions，G02 仍会自行判断）。 */
function fallbackParseMentions(text, members) {
  const value = String(text ?? '');
  const memberIds = [];
  for (const member of Array.isArray(members) ? members : []) {
    if (!member || !member.id || !member.name) continue;
    if (value.includes(`@${member.name}`)) memberIds.push(member.id);
  }
  return { memberIds, all: /@全体成员|@all(?![A-Za-z0-9_])/i.test(value), text: value };
}

function resolveChatClient(candidate) {
  const client = candidate
    || (typeof globalThis !== 'undefined' && globalThis.window?.mingle)
    || (typeof globalThis !== 'undefined' && globalThis.mingle)
    || null;
  if (!client || typeof client.startChat !== 'function' || typeof client.onChatEvent !== 'function'
    || typeof client.offChatEvent !== 'function') return null;
  return client;
}

function cloneUsage(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const rawMembers = source.byMember && typeof source.byMember === 'object' && !Array.isArray(source.byMember) ? source.byMember : {};
  const byMember = {};
  for (const [memberId, value] of Object.entries(rawMembers)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) byMember[memberId] = { ...value };
  }
  return {
    ...source,
    turns: finiteNumber(source.turns),
    promptTokens: finiteNumber(source.promptTokens),
    completionTokens: finiteNumber(source.completionTokens),
    estimatedCost: finiteNumber(source.estimatedCost),
    byMember,
  };
}

function ensureMemberUsage(usage, memberId) {
  const base = usage.byMember[memberId] && typeof usage.byMember[memberId] === 'object' ? usage.byMember[memberId] : {};
  const entry = {
    turns: finiteNumber(base.turns),
    promptTokens: finiteNumber(base.promptTokens),
    completionTokens: finiteNumber(base.completionTokens),
    cost: finiteNumber(base.cost),
    estimatedPromptChars: finiteNumber(base.estimatedPromptChars),
    estimatedCompletionChars: finiteNumber(base.estimatedCompletionChars),
    ...base,
  };
  entry.turns = finiteNumber(entry.turns);
  entry.promptTokens = finiteNumber(entry.promptTokens);
  entry.completionTokens = finiteNumber(entry.completionTokens);
  entry.cost = finiteNumber(entry.cost);
  entry.estimatedPromptChars = finiteNumber(entry.estimatedPromptChars);
  entry.estimatedCompletionChars = finiteNumber(entry.estimatedCompletionChars);
  usage.byMember[memberId] = entry;
  return entry;
}

function extractUsage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const usage = raw.usage && typeof raw.usage === 'object' ? raw.usage : raw;
  const pick = (...keys) => {
    for (const key of keys) {
      if (usage[key] === undefined || usage[key] === null || usage[key] === '') continue;
      const num = Number(usage[key]);
      if (Number.isFinite(num)) return num;
    }
    return null;
  };
  const promptTokens = pick('prompt_tokens', 'promptTokens', 'input_tokens', 'inputTokens');
  const completionTokens = pick('completion_tokens', 'completionTokens', 'output_tokens', 'outputTokens');
  const cost = pick('total_cost', 'totalCost', 'estimatedCost', 'cost');
  if (promptTokens === null && completionTokens === null && cost === null) return null;
  return { promptTokens, completionTokens, cost };
}

function messagesCharCount(messages) {
  let total = 0;
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message) continue;
    total += String(message.content ?? '').length;
  }
  return total;
}

function readRemainingBudget(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.floor(value));
  if (value && typeof value === 'object') {
    for (const key of ['remaining', 'remainingTurns', 'left', 'budget']) {
      const num = Number(value[key]);
      if (Number.isFinite(num)) return Math.max(0, Math.floor(num));
    }
  }
  return null;
}

function normalizePlanResult(plan) {
  if (!plan) return { order: [], end: true, reason: '', eventCard: null };
  if (Array.isArray(plan)) {
    const order = plan.map((item) => (typeof item === 'string' ? item : (item?.memberId || item?.id || ''))).filter(Boolean);
    return { order, end: order.length === 0, reason: '', eventCard: null };
  }
  const order = (Array.isArray(plan.order) ? plan.order : [])
    .map((item) => (typeof item === 'string' ? item : (item?.memberId || item?.id || '')))
    .filter(Boolean);
  return {
    order,
    end: plan.end === true,
    reason: typeof plan.reason === 'string' ? plan.reason : '',
    eventCard: plan.eventCard || null,
  };
}

function isAvailableMember(member) {
  return Boolean(member) && member.enabled !== false && member.muted !== true;
}

/** 把密语目标（群名片 / 别名 / 成员 id）解析为群成员；不能匹配自己或用户。 */
function resolveWhisperTarget(to, members, selfMember) {
  const raw = String(to ?? '').trim();
  if (!raw) return null;
  const key = raw.toLowerCase();
  const selfId = String(selfMember?.id || '');
  const selfName = String(selfMember?.name || '').toLowerCase();
  if (key === selfId.toLowerCase() || (selfName && key === selfName)) return null;
  if (key === 'user' || key === '群主' || key === '系统' || key === 'system') return null;
  for (const member of Array.isArray(members) ? members : []) {
    if (!member || typeof member !== 'object' || !member.id) continue;
    if (member.isUser === true || member.id === 'user') continue;
    if (member.id === selfId) continue;
    const tokens = [member.id, member.name, member.personaName, member.characterName, ...(Array.isArray(member.aliases) ? member.aliases : [])]
      .filter((item) => typeof item === 'string' && item.trim())
      .map((item) => item.trim().toLowerCase());
    if (tokens.includes(key)) return member;
  }
  return null;
}

function lastMessageExcludingTrigger(messages, trigger) {
  const list = Array.isArray(messages) ? messages : [];
  if (!trigger || !trigger.id) {
    for (let i = list.length - 1; i >= 0; i -= 1) if (list[i] && list[i].senderType !== 'system') return list[i];
    return list[list.length - 1] || null;
  }
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const message = list[i];
    if (message && message.id !== trigger.id && message.senderType !== 'system') return message;
  }
  return null;
}

function normalizeTriggerCopy(message, state, groupId, fallbackName) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return null;
  return {
    senderType: 'user',
    senderId: 'user',
    senderName: fallbackName || String(state?.settings?.userName || '群主'),
    content: '',
    mentions: [],
    replyTo: '',
    images: [],
    status: 'done',
    error: '',
    turnIndex: 0,
    requestId: '',
    meta: { groupId },
    createdAt: stamp(),
    ...message,
    id: message.id || uid('gmsg-trigger'),
  };
}

function stringTrigger(content, state, groupId) {
  const text = String(content || '').trim();
  if (!text) return null;
  return {
    id: uid('gmsg-trigger'),
    senderType: 'user',
    senderId: 'user',
    senderName: String(state?.settings?.userName || '群主'),
    content: text,
    mentions: [],
    replyTo: '',
    images: [],
    status: 'done',
    error: '',
    turnIndex: 0,
    requestId: '',
    meta: { groupId, autoTrigger: true },
    createdAt: stamp(),
  };
}

/**
 * 解析成员的聊天接口与备用接口。
 * 返回 { provider, providerId, model, usedFallback, fallbackProvider, fallbackProviderId, fallbackModel,
 *        hasFallback, error }；无可用接口时不抛错，provider 为 null 且给出中文 error。
 */
export function resolveMemberProvider(member, state) {
  const providers = Array.isArray(state?.providers) ? state.providers.filter((item) => item && item.type === 'chat') : [];
  const find = (id) => (id ? providers.find((item) => item.id === id) || null : null);
  const primaryProvider = find(member?.providerId);
  const fallbackProvider = find(member?.fallbackProviderId);
  const primaryModel = primaryProvider ? String(member?.model || primaryProvider.model || '') : '';
  const fallbackModel = fallbackProvider ? String(member?.fallbackModel || fallbackProvider.model || '') : '';
  if (primaryProvider) {
    return {
      provider: primaryProvider,
      providerId: primaryProvider.id,
      model: primaryModel,
      usedFallback: false,
      fallbackProvider,
      fallbackProviderId: fallbackProvider ? fallbackProvider.id : '',
      fallbackModel,
      hasFallback: Boolean(fallbackProvider),
      error: '',
    };
  }
  if (fallbackProvider) {
    return {
      provider: fallbackProvider,
      providerId: fallbackProvider.id,
      model: fallbackModel,
      usedFallback: true,
      fallbackProvider: null,
      fallbackProviderId: '',
      fallbackModel: '',
      hasFallback: false,
      error: '',
    };
  }
  const memberName = member?.name || member?.id || '未知成员';
  return {
    provider: null,
    providerId: '',
    model: '',
    usedFallback: false,
    fallbackProvider: null,
    fallbackProviderId: '',
    fallbackModel: '',
    hasFallback: false,
    error: member?.providerId
      ? `成员「${memberName}」配置的聊天接口不存在或不可用。`
      : `成员「${memberName}」未配置聊天接口。`,
  };
}

/** 取消指定群正在进行的本轮（signal 中止，当前请求会调用 cancelChat）。 */
export function cancelGroupBurst(groupId) {
  const key = typeof groupId === 'string' || typeof groupId === 'number' ? String(groupId) : String(groupId?.id || '');
  const entry = ACTIVE_BURSTS.get(key);
  if (!entry) return false;
  try {
    entry.controller.abort();
  } catch {
    return false;
  }
  return true;
}

/** cancelGroupBurst 的别名。 */
export function stopGroup(groupId) {
  return cancelGroupBurst(groupId);
}

/**
 * 启动一轮群聊顺序生成。
 * 不会抛“无 provider/无成员/无客户端”这类运行期错误，而是返回明确结果并写系统消息。
 */
export async function runGroupBurst(options = {}) {
  const input = options && typeof options === 'object' ? options : {};
  const groupInput = input.group;
  if (!groupInput || typeof groupInput !== 'object' || Array.isArray(groupInput)) {
    throw new TypeError('runGroupBurst 需要一个群对象。');
  }
  const groupId = String(groupInput.id || '');
  const state = input.state || null;
  const onUpdate = typeof input.onUpdate === 'function' ? input.onUpdate : () => {};
  const client = resolveChatClient(input.chatClient);
  const eventTimeoutMs = Number.isFinite(Number(input.eventTimeoutMs)) ? Math.max(0, Number(input.eventTimeoutMs)) : 1000;
  const deps = {
    planTurns: input.planTurns || directorPlanGroupTurns,
    buildMessages: input.buildMessages || promptBuildGroupMemberMessages,
    isPassText: input.isPassText || coreIsPassText || fallbackIsPassText,
    nextTurnBudget: input.nextTurnBudget || coreNextTurnBudget || fallbackNextTurnBudget,
    parseMentions: input.parseMentions || coreParseMentions || fallbackParseMentions,
    // 群成员输出后置清理：模型偶发输出 GM/旁白/推进/选项/状态栏时兜底（默认复用 groupPrompt 的纯函数）。
    sanitizeOutput: input.sanitizeOutput || cleanGroupMemberOutput,
  };

  const rawSettings = groupInput.settings && typeof groupInput.settings === 'object' ? { ...groupInput.settings } : {};
  const settings = { ...DEFAULT_SETTINGS, ...rawSettings };
  const maxConsecutive = clampInt(settings.maxConsecutiveBotTurns, 1, 10, 4);
  const maxTurnsPerBurst = clampInt(settings.maxTurnsPerBurst, 1, 50, 6);
  const allowBotToBot = settings.allowBotToBot !== false;
  const retryOnlyMemberId = input.onlyMemberId ? String(input.onlyMemberId) : '';
  const retryFailedMessageId = input.failedMessageId ? String(input.failedMessageId) : '';
  // T39 成本护栏：执行器真正读取 costTracking 与预算硬停（evaluateBudget.shouldBlock）。
  const costSettings = normalizeCostSettings(rawSettings);
  const costTrackingEnabled = costSettings.costTracking !== false;
  const startedAt = stamp();

  let workingGroup = {
    ...groupInput,
    members: Array.isArray(groupInput.members) ? groupInput.members.slice() : [],
    messages: Array.isArray(groupInput.messages) ? groupInput.messages.slice() : [],
    settings: rawSettings,
    usage: cloneUsage(groupInput.usage),
  };

  // 同一群同时只保留一轮；新的一轮会中止旧的一轮，避免重复生成和监听串台。
  const controller = new AbortController();
  const entry = { groupId, controller, currentRequestId: '', startedAt };
  const previous = ACTIVE_BURSTS.get(groupId);
  if (previous && previous !== entry) {
    try { previous.controller.abort(); } catch { /* ignore */ }
  }
  ACTIVE_BURSTS.set(groupId, entry);
  const externalSignal = input.signal && typeof input.signal.addEventListener === 'function' ? input.signal : null;
  let externalAbortHandler = null;
  if (externalSignal) {
    if (externalSignal.aborted) {
      try { controller.abort(); } catch { /* ignore */ }
    } else {
      externalAbortHandler = () => {
        try { controller.abort(); } catch { /* ignore */ }
      };
      externalSignal.addEventListener('abort', externalAbortHandler, { once: true });
    }
  }
  const burstSignal = controller.signal;

  const publish = (event = {}) => {
    onUpdate(workingGroup, { groupId, at: stamp(), ...event });
  };

  const replaceMessage = (messageId, updater) => {
    let changed = false;
    const messages = workingGroup.messages.map((message) => {
      if (!message || message.id !== messageId) return message;
      const next = updater(message);
      if (next !== message) changed = true;
      return next;
    });
    if (changed) workingGroup = { ...workingGroup, messages, updatedAt: stamp() };
    return changed;
  };

  const appendMessage = (message) => {
    workingGroup = { ...workingGroup, messages: [...workingGroup.messages, message], updatedAt: stamp() };
  };

  const appendSystemMessage = (content, meta = {}) => {
    const message = {
      id: uid('gmsg-sys'),
      senderType: 'system',
      senderId: 'system',
      senderName: '系统',
      content,
      mentions: [],
      replyTo: '',
      images: [],
      status: 'done',
      error: '',
      turnIndex: 0,
      requestId: '',
      meta: { ...meta },
      createdAt: stamp(),
    };
    appendMessage(message);
    publish({ type: 'system', messageId: message.id, content, stopReason: meta.stopReason || '' });
    return message;
  };

  const recordTurnStart = (memberId) => {
    if (!costTrackingEnabled) return;
    const next = cloneUsage(workingGroup.usage);
    next.turns += 1;
    const memberUsage = ensureMemberUsage(next, memberId);
    memberUsage.turns += 1;
    workingGroup = { ...workingGroup, usage: next, updatedAt: stamp() };
  };

  const recordAttemptUsage = ({
    memberId, promptChars, completionChars, estimatedPromptTokens, estimatedCompletionTokens, realUsage,
  }) => {
    if (!costTrackingEnabled) return;
    const real = extractUsage(realUsage);
    const next = cloneUsage(workingGroup.usage);
    const memberUsage = ensureMemberUsage(next, memberId);
    const safePromptChars = Math.max(0, Number(promptChars) || 0);
    const safeCompletionChars = Math.max(0, Number(completionChars) || 0);
    const fallbackPrompt = estimatedPromptTokens !== undefined
      ? Math.max(0, Math.round(Number(estimatedPromptTokens) || 0))
      : Math.ceil(safePromptChars / 1.6);
    const fallbackCompletion = estimatedCompletionTokens !== undefined
      ? Math.max(0, Math.round(Number(estimatedCompletionTokens) || 0))
      : Math.ceil(safeCompletionChars / 1.6);
    const realPrompt = real && real.promptTokens !== null ? real.promptTokens : null;
    const realCompletion = real && real.completionTokens !== null ? real.completionTokens : null;
    const promptTokens = realPrompt !== null ? realPrompt : fallbackPrompt;
    const completionTokens = realCompletion !== null ? realCompletion : fallbackCompletion;
    const cost = real && real.cost !== null ? real.cost : 0;
    const promptEstimated = realPrompt === null;
    const completionEstimated = realCompletion === null;
    next.promptTokens += promptTokens;
    next.completionTokens += completionTokens;
    next.estimatedCost = Number((next.estimatedCost + cost).toFixed(8));
    next.estimatedPromptChars = finiteNumber(next.estimatedPromptChars) + safePromptChars;
    next.estimatedCompletionChars = finiteNumber(next.estimatedCompletionChars) + safeCompletionChars;
    if (promptEstimated) next.promptTokensEstimated = true;
    if (completionEstimated) next.completionTokensEstimated = true;
    memberUsage.promptTokens += promptTokens;
    memberUsage.completionTokens += completionTokens;
    memberUsage.cost = Number((memberUsage.cost + cost).toFixed(8));
    memberUsage.estimatedPromptChars += safePromptChars;
    memberUsage.estimatedCompletionChars += safeCompletionChars;
    if (promptEstimated) memberUsage.promptTokensEstimated = true;
    if (completionEstimated) memberUsage.completionTokensEstimated = true;
    workingGroup = { ...workingGroup, usage: next, updatedAt: stamp() };
  };

  /** 预算硬停：只有 budgetEnabled + budgetLimit > 0 + budgetHardStop 才阻止后续调用。 */
  const budgetBlockedNow = () => {
    if (!costSettings.budgetEnabled || costSettings.budgetLimit <= 0 || !costSettings.budgetHardStop) return false;
    try {
      return evaluateBudget(workingGroup.usage, { costSettings }).shouldBlock === true;
    } catch {
      return false;
    }
  };

  // 重试某成员时先移除旧的失败消息（若调用方还没移除），避免同一条失败消息残留。
  let retryTriggerCandidate = null;
  if (retryOnlyMemberId && retryFailedMessageId) {
    const failedIndex = workingGroup.messages.findIndex((message) => message && message.id === retryFailedMessageId);
    if (failedIndex > 0) {
      for (let i = failedIndex - 1; i >= 0; i -= 1) {
        const candidate = workingGroup.messages[i];
        if (candidate && candidate.senderType !== 'system') { retryTriggerCandidate = candidate; break; }
      }
    }
    const exists = failedIndex >= 0;
    if (exists) {
      workingGroup = {
        ...workingGroup,
        messages: workingGroup.messages.filter((message) => !message || message.id !== retryFailedMessageId),
        updatedAt: stamp(),
      };
    }
  }

  // 触发消息：UI 已经 append 的消息不重复追加（按 id 去重）。
  let trigger = null;
  if (typeof input.triggerMessage === 'string') trigger = stringTrigger(input.triggerMessage, state, groupId);
  else if (input.triggerMessage && typeof input.triggerMessage === 'object' && !Array.isArray(input.triggerMessage)) {
    trigger = normalizeTriggerCopy(input.triggerMessage, state, groupId);
  }
  if (trigger && trigger.id) {
    const existing = workingGroup.messages.find((message) => message && message.id === trigger.id);
    if (existing) trigger = existing;
    else if (!retryOnlyMemberId) appendMessage(trigger);
    // 重试时不追加新的用户消息；trigger 仅作为提示词的“当前触发”。
  } else if (retryOnlyMemberId) {
    // 重试时优先用失败消息的前一条非系统消息作为触发；没有则退回最后一条用户消息。
    trigger = retryTriggerCandidate;
    if (!trigger) {
      const messages = workingGroup.messages;
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i] && (messages[i].senderType === 'user' || messages[i].senderId === 'user')) { trigger = messages[i]; break; }
      }
      if (!trigger) trigger = lastMessageExcludingTrigger(messages, null);
    }
  } else {
    trigger = lastMessageExcludingTrigger(workingGroup.messages, null);
  }

  const lastMessageBeforeTurn = (triggerForPlan) => lastMessageExcludingTrigger(workingGroup.messages, triggerForPlan);

  const callDirector = async (remaining, triggerForPlan = trigger) => {
    if (typeof deps.planTurns !== 'function') throw new Error('尚未接入群聊导演模块（planGroupTurns）。');
    const plan = await deps.planTurns({
      group: workingGroup,
      trigger: triggerForPlan,
      triggerMessage: triggerForPlan,
      userMentions: Array.isArray(triggerForPlan?.mentions) ? triggerForPlan.mentions.slice() : [],
      lastMessage: lastMessageBeforeTurn(triggerForPlan),
      remainingBudget: remaining,
      directorMode: settings.directorMode || 'rules',
      allowBotToBot,
      state,
    });
    return normalizePlanResult(plan);
  };

  const buildMessagesFor = async (member, directorNote, triggerForPrompt = trigger, imagePolicy = null) => {
    if (typeof deps.buildMessages !== 'function') throw new Error('尚未接入群聊提示词模块（buildGroupMemberMessages）。');
    const personas = Array.isArray(state?.personas) ? state.personas : [];
    const persona = personas.find((item) => item && item.id === member.personaId) || null;
    // 群聊预设解析：成员显式 presetId 优先，否则群聊专用轻量预设；绝不回退全局 defaultPresetId。
    const preset = resolveGroupMemberPreset({ group: workingGroup, member, state });
    const appearanceArchive = member.personaId && state?.appearanceArchives && typeof state.appearanceArchives === 'object'
      ? state.appearanceArchives[member.personaId] || null
      : null;
    const built = await deps.buildMessages({
      group: workingGroup,
      member,
      trigger: triggerForPrompt,
      triggerMessage: triggerForPrompt,
      transcript: workingGroup.messages,
      summary: workingGroup.summary || '',
      announcement: workingGroup.announcement || '',
      userDescription: state?.settings?.userDescription || '',
      userName: state?.settings?.userName || '你',
      persona,
      preset,
      worldBooks: Array.isArray(state?.worldBooks) ? state.worldBooks : [],
      appearanceArchive,
      directorNote: directorNote || '',
      contextMessages: settings.contextMessages,
      maxOutputTokens: buildOptionsFor(member, state, null, workingGroup).maxTokens,
      imagePolicy,
      state,
    });
    const messages = Array.isArray(built) ? built : (Array.isArray(built?.messages) ? built.messages : null);
    if (!messages || !messages.length) throw new Error('群成员提示词为空。');
    return messages;
  };

  let stopReason = '';
  let turnsThisBurst = 0;
  let replies = 0;
  let skipped = 0;
  let failed = 0;
  let turnBudget = 0;
  let lastDirectorNote = '';
  const seen = new Set();
  // T42：未 @ 的群发明确要图只让本轮第一位/一位成员进入 must；已有人回应后其余成员不再重复发图。
  let explicitImageClaimed = false;

  const executeMemberTurn = async ({ member, turnIndex, directorNote, triggerForPrompt = trigger }) => {
    if (burstSignal.aborted) return { outcome: 'aborted', started: false };
    // 预算硬停：在发起下一位成员调用前检查（不创建占位消息、不计 turn）。
    if (budgetBlockedNow()) return { outcome: 'budget', started: false };
    const resolved = resolveMemberProvider(member, state);
    const messageId = uid('gmsg');
    const baseMeta = {
      providerId: resolved.providerId,
      model: resolved.model,
      attempt: 0,
      fallback: Boolean(resolved.usedFallback),
    };
    const makeMessage = (patch = {}) => ({
      id: messageId,
      senderType: 'bot',
      senderId: member.id,
      senderName: member.name || '',
      content: '',
      mentions: [],
      replyTo: '',
      images: [],
      status: 'streaming',
      error: '',
      turnIndex,
      requestId: '',
      meta: { ...baseMeta },
      createdAt: stamp(),
      ...patch,
    });

    if (!resolved.provider) {
      appendMessage(makeMessage({ status: 'error', error: resolved.error, meta: { ...baseMeta, error: resolved.error } }));
      recordTurnStart(member.id);
      publish({
        type: 'member-error', memberId: member.id, memberName: member.name || '', messageId, requestId: '', providerId: '', model: '',
        error: resolved.error, attempt: 0, fallback: false, willRetry: false, final: true, start: true,
      });
      return { outcome: 'error', started: true, error: resolved.error };
    }

    // 每轮计算一次发图策略（权限/冷却/明确要图/兜底），并传给提示词与后续解析阶段。
    let imagePolicy = null;
    try {
      imagePolicy = resolveGroupImagePolicy({
        group: workingGroup,
        member,
        settings: workingGroup.settings,
        trigger: triggerForPrompt || trigger,
        canTakeExplicitImage: !explicitImageClaimed,
      });
      if (imagePolicy && imagePolicy.reason === 'explicit' && imagePolicy.explicitScope === 'any') {
        explicitImageClaimed = true;
      }
    } catch {
      imagePolicy = null;
    }

    const buildFallbackRequests = (policy) => {
      if (!policy || policy.fallback !== true) return [];
      try {
        const request = buildFallbackGroupImageRequest({
          group: workingGroup,
          member,
          state,
          trigger: triggerForPrompt || trigger,
        });
        if (!request || !String(request.prompt || '').trim()) return [];
        const limit = Math.max(1, Math.min(4, Number(policy.maxPerTurn) || 1));
        return [request].slice(0, limit);
      } catch {
        return [];
      }
    };

    // 先构建提示词再创建流式消息：本成员自己的空占位消息不会进入 transcript。
    let apiMessages;
    try {
      apiMessages = await buildMessagesFor(member, directorNote, triggerForPrompt, imagePolicy);
    } catch (error) {
      const message = `构建群聊请求失败：${errorText(error)}`;
      appendMessage(makeMessage({ status: 'error', error: message, meta: { ...baseMeta, error: message } }));
      recordTurnStart(member.id);
      publish({ type: 'member-error', memberId: member.id, memberName: member.name || '', messageId, requestId: '', error: message, attempt: 0, fallback: false, willRetry: false, final: true, start: true });
      return { outcome: 'error', started: true, error: message };
    }
    if (burstSignal.aborted) return { outcome: 'aborted', started: false };

    appendMessage(makeMessage());
    recordTurnStart(member.id);

    const attempts = [];
    if (resolved.usedFallback) {
      attempts.push({ provider: resolved.provider, providerId: resolved.providerId, model: resolved.model, fallback: true });
    } else {
      attempts.push({ provider: resolved.provider, providerId: resolved.providerId, model: resolved.model, fallback: false });
      if (resolved.fallbackProvider) {
        attempts.push({ provider: resolved.fallbackProvider, providerId: resolved.fallbackProviderId, model: resolved.fallbackModel, fallback: true });
      }
    }
    const promptChars = messagesCharCount(apiMessages);
    // 统一 token 估算（中文/混合场景；估算，不是账单）；真实 provider usage 优先。
    const estimatedPromptTokens = estimateMessagesTokens(apiMessages);

    for (let attemptIndex = 0; attemptIndex < attempts.length; attemptIndex += 1) {
      if (burstSignal.aborted) {
        replaceMessage(messageId, (old) => ({ ...old, status: 'stopped', requestId: '', meta: { ...old.meta, stopped: true } }));
        publish({ type: 'member-stopped', memberId: member.id, memberName: member.name || '', messageId, requestId: '', content: workingGroup.messages.find((m) => m?.id === messageId)?.content || '', attempt: attemptIndex, fallback: Boolean(attempts[attemptIndex]?.fallback) });
        return { outcome: 'aborted', started: true };
      }
      // 上一轮尝试已把用量推到硬停条件时，不再尝试备用接口。
      if (attemptIndex > 0 && budgetBlockedNow()) {
        const budgetMessage = '已达到群聊成本预算上限，未继续尝试备用接口。';
        replaceMessage(messageId, (old) => ({
          ...old,
          status: 'error',
          content: old.content || '',
          error: budgetMessage,
          requestId: '',
          meta: { ...old.meta, error: budgetMessage, willRetry: false, budgetStopped: true },
        }));
        publish({
          type: 'member-error', memberId: member.id, memberName: member.name || '', messageId, requestId: entry.currentRequestId || '',
          error: budgetMessage, attempt: attemptIndex, fallback: false, willRetry: false, final: true,
        });
        return { outcome: 'budget', started: true };
      }
      const attempt = attempts[attemptIndex];
      const requestId = `grp-${groupId || 'group'}-${member.id || 'member'}-${Date.now().toString(36)}-${(++serial).toString(36)}`;
      entry.currentRequestId = requestId;
      replaceMessage(messageId, (old) => ({
        ...old,
        status: 'streaming',
        content: '',
        error: '',
        requestId,
        meta: {
          ...old.meta,
          requestId,
          providerId: attempt.providerId,
          model: attempt.model,
          attempt: attemptIndex + 1,
          fallback: Boolean(attempt.fallback),
          ...(attemptIndex > 0 ? { retriedFrom: old.meta?.providerId || '' } : {}),
        },
      }));
      publish({
        type: 'member-start', memberId: member.id, memberName: member.name || '', messageId, requestId, providerId: attempt.providerId,
        model: attempt.model, attempt: attemptIndex + 1, fallback: Boolean(attempt.fallback), retry: attemptIndex > 0,
      });

      const optionsForCall = buildOptionsFor(member, state, attempt, workingGroup);
      const result = await runChatAttempt({
        client,
        requestId,
        provider: attempt.provider,
        messages: apiMessages,
        options: optionsForCall,
        signal: burstSignal,
        eventTimeoutMs,
        onDelta: ({ delta, reasoningDelta, content }) => {
          if (burstSignal.aborted) return;
          replaceMessage(messageId, (old) => ({
            ...old,
            content,
            meta: {
              ...old.meta,
              ...(reasoningDelta ? { reasoning: String(old.meta?.reasoning || '') + reasoningDelta } : {}),
            },
          }));
          publish({
            type: 'delta', memberId: member.id, memberName: member.name || '', messageId, requestId, delta, reasoningDelta,
            content, attempt: attemptIndex + 1, fallback: Boolean(attempt.fallback),
          });
        },
      });
      if (entry.currentRequestId === requestId) entry.currentRequestId = '';

      const completion = String(result.content ?? '');
      recordAttemptUsage({
        memberId: member.id,
        promptChars,
        completionChars: completion.length,
        estimatedPromptTokens,
        estimatedCompletionTokens: estimateTokens(completion),
        realUsage: result.usage || null,
      });

      if (result.outcome === 'aborted') {
        replaceMessage(messageId, (old) => ({
          ...old, status: 'stopped', content: completion || old.content || '', error: '', requestId: '',
          meta: { ...old.meta, stopped: true, stoppedByUser: Boolean(result.fromSignal), lastRequestId: requestId },
        }));
        publish({ type: 'member-stopped', memberId: member.id, memberName: member.name || '', messageId, requestId, content: completion, attempt: attemptIndex + 1, fallback: Boolean(attempt.fallback) });
        return { outcome: 'aborted', started: true };
      }

      let attemptError = '';
      if (result.outcome === 'error') attemptError = result.message || '请求失败。';
      else if (!completion.trim()) attemptError = '服务商没有返回正文内容。';
      else {
        let pass = false;
        try { pass = Boolean(deps.isPassText(completion)); } catch { pass = fallbackIsPassText(completion); }
        if (pass) {
          // 用户这轮明确要图（must）时，模型回 PASS 不能静默吞掉；改走兜底图片消息。
          if (imagePolicy && imagePolicy.must === true) {
            const fallbackRequests = buildFallbackRequests(imagePolicy);
            if (fallbackRequests.length) {
              replaceMessage(messageId, (old) => ({
                ...old, status: 'done', content: '', error: '', requestId: '', mentions: [],
                meta: {
                  ...old.meta,
                  imageRequests: fallbackRequests,
                  mustImageFallback: true,
                  imageFallback: true,
                  lastRequestId: requestId,
                  attempt: attemptIndex + 1,
                  fallback: Boolean(attempt.fallback),
                },
              }));
              publish({
                type: 'member-done', memberId: member.id, memberName: member.name || '', messageId, requestId,
                content: '', usage: result.usage || null, attempt: attemptIndex + 1, fallback: Boolean(attempt.fallback),
                imageRequests: fallbackRequests, whispers: [],
              });
              return {
                outcome: 'done', started: true, content: '', imageRequests: fallbackRequests, whispers: [],
              };
            }
          }
          replaceMessage(messageId, (old) => ({
            ...old, status: 'skipped', content: '', error: '', requestId: '', mentions: [],
            meta: { ...old.meta, pass: true, lastRequestId: requestId, attempt: attemptIndex + 1, fallback: Boolean(attempt.fallback) },
          }));
          publish({ type: 'member-skipped', memberId: member.id, memberName: member.name || '', messageId, requestId, attempt: attemptIndex + 1, fallback: Boolean(attempt.fallback) });
          return { outcome: 'skipped', started: true };
        }
        // 清理流水线：先剥离生图 img 块（groupMedia），再剥离密语块（groupPrivate），
        // 最后去掉 GM / 旁白 / 推进 / 选项 / 状态栏等越界结构，只保留角色自己的公开发言。
        let noImgContent = completion;
        let imageRequests = [];
        try {
          const parsedImages = parseGroupImageBlocks(completion);
          if (parsedImages && typeof parsedImages === 'object') {
            if (typeof parsedImages.content === 'string') noImgContent = parsedImages.content;
            if (Array.isArray(parsedImages.blocks)) imageRequests = parsedImages.blocks;
          }
        } catch { noImgContent = completion; imageRequests = []; }

        // 严格执行本轮发图策略：未获许可（off / asked 普通消息 / 冷却 / 非法策略）时清空模型 img 块，
        // 正文仍按剥离后的内容继续；获许可时按 maxPerTurn 截断模型输出与兜底请求。
        const imageAllowed = Boolean(imagePolicy && imagePolicy.mode !== 'off' && imagePolicy.allow === true);
        if (!imageAllowed) {
          imageRequests = [];
        } else {
          const limit = Math.max(1, Math.min(4, Number(imagePolicy.maxPerTurn) || 1));
          if (imageRequests.length > limit) imageRequests = imageRequests.slice(0, limit);
        }

        let noWhisperContent = noImgContent;
        let rawWhispers = [];
        try {
          const parsedWhispers = parseWhisperBlocks(noImgContent);
          if (typeof parsedWhispers?.content === 'string') noWhisperContent = parsedWhispers.content;
          if (Array.isArray(parsedWhispers?.whispers)) rawWhispers = parsedWhispers.whispers;
        } catch { noWhisperContent = noImgContent; rawWhispers = []; }

        const beforeSanitize = String(noWhisperContent ?? '').trim();
        let finalCompletion = noWhisperContent;
        try {
          finalCompletion = deps.sanitizeOutput(noWhisperContent, {
            memberName: member.name || '',
            names: [member.name, ...(Array.isArray(member.aliases) ? member.aliases : [])].filter(Boolean),
          });
        } catch { finalCompletion = noWhisperContent; }
        finalCompletion = String(finalCompletion ?? '').trim();
        const sanitizeChanged = finalCompletion !== beforeSanitize;

        // 密语目标解析：只保留能匹配到其他群成员（非自己、非用户）的密语。
        const whispers = [];
        const whisperSeen = new Set();
        for (const item of rawWhispers) {
          const target = resolveWhisperTarget(item?.to, workingGroup.members, member);
          if (!target) continue;
          const content = String(item?.content ?? '').trim();
          if (!content) continue;
          const key = `${target.id}\u0000${content}`;
          if (whisperSeen.has(key)) continue;
          whisperSeen.add(key);
          whispers.push({ toMemberId: target.id, toName: target.name || target.id, content });
        }
        // 模型漏图兜底：本轮策略允许主动发图或用户明确要图时，补 1 条基于成员自身外观的请求。
        // 普通主动发图只在本轮确实有可发布的正文时兜底，避免把纯 GM/空内容变成图片消息。
        const canFallback = imagePolicy && imagePolicy.fallback === true
          && (imagePolicy.must === true || Boolean(finalCompletion));
        let usedImageFallback = false;
        if (imageRequests.length === 0 && canFallback) {
          const fallbackRequests = buildFallbackRequests(imagePolicy);
          if (fallbackRequests.length) {
            imageRequests = fallbackRequests;
            usedImageFallback = true;
          }
        }
        const hasImages = imageRequests.length > 0;
        const hasWhispers = whispers.length > 0;

        let publicContent = finalCompletion;
        if (!publicContent && hasWhispers) {
          const names = [...new Set(whispers.map((item) => item.toName).filter(Boolean))];
          publicContent = `（对 ${names.join('、')} 说了悄悄话）`;
        }
        // 没有正文、没有图片、没有密语：按跳过（GM 清理）处理。
        if (!publicContent && !hasImages) {
          replaceMessage(messageId, (old) => ({
            ...old, status: 'skipped', content: '', error: '', requestId: '', mentions: [],
            meta: { ...old.meta, pass: true, gmFiltered: true, lastRequestId: requestId, attempt: attemptIndex + 1, fallback: Boolean(attempt.fallback) },
          }));
          publish({ type: 'member-skipped', memberId: member.id, memberName: member.name || '', messageId, requestId, attempt: attemptIndex + 1, fallback: Boolean(attempt.fallback) });
          return { outcome: 'skipped', started: true };
        }

        let mentions = [];
        try {
          // mentions 只基于剥离 img/whisper 后的公开正文解析。
          const parsed = deps.parseMentions(finalCompletion, workingGroup.members);
          mentions = Array.isArray(parsed?.memberIds) ? parsed.memberIds.filter((id) => id && id !== member.id) : [];
        } catch { mentions = []; }
        replaceMessage(messageId, (old) => ({
          ...old,
          status: 'done',
          content: publicContent,
          error: '',
          requestId: '',
          mentions,
          meta: {
            ...old.meta,
            finishReason: result.finishReason ?? null,
            ...(result.reasoning ? { reasoning: result.reasoning } : {}),
            ...(hasImages ? { imageRequests } : {}),
            ...(usedImageFallback ? { imageFallback: true } : {}),
            ...(hasWhispers ? { whispers } : {}),
            lastRequestId: requestId,
            attempt: attemptIndex + 1,
            fallback: Boolean(attempt.fallback),
            ...(sanitizeChanged ? { gmFiltered: true } : {}),
          },
        }));
        publish({
          type: 'member-done', memberId: member.id, memberName: member.name || '', messageId, requestId, content: publicContent,
          usage: result.usage || null, attempt: attemptIndex + 1, fallback: Boolean(attempt.fallback),
          imageRequests, whispers,
        });
        return { outcome: 'done', started: true, content: publicContent, imageRequests, whispers };
      }

      // 失败（含空回复）：有备用接口则重试一次，否则标记 error 并跳过。
      const willRetry = attemptIndex < attempts.length - 1;
      replaceMessage(messageId, (old) => ({
        ...old,
        status: 'error',
        content: completion,
        error: willRetry ? `${attemptError}（正在尝试备用接口）` : attemptError,
        requestId: '',
        meta: {
          ...old.meta,
          error: attemptError,
          lastRequestId: requestId,
          attempt: attemptIndex + 1,
          fallback: Boolean(attempt.fallback),
          ...(willRetry ? { willRetry: true } : { willRetry: false }),
        },
      }));
      publish({
        type: 'member-error', memberId: member.id, memberName: member.name || '', messageId, requestId, error: attemptError,
        attempt: attemptIndex + 1, fallback: Boolean(attempt.fallback), willRetry, final: !willRetry,
      });
      if (!willRetry) return { outcome: 'error', started: true, error: attemptError };
    }
    return { outcome: 'error', started: true, error: '请求失败。' };
  };

  let finalText = '';
  let finalStopReason = '';
  try {
    publish({ type: 'burst-start', startedAt, triggerId: trigger?.id || '' });

    if (retryOnlyMemberId) {
      // 单成员重试：只执行该成员，不调用导演、不续聊、不追加“本轮结束”系统消息（原轮已经有）。
      if (burstSignal.aborted) finalStopReason = 'user';
      else if (!client) finalStopReason = 'client-unavailable';
      else {
        const member = workingGroup.members.find((item) => item && item.id === retryOnlyMemberId);
        if (!isAvailableMember(member)) finalStopReason = 'no-members';
        else {
          const turnNumber = turnsThisBurst + 1;
          const outcome = await executeMemberTurn({ member, turnIndex: turnNumber, directorNote: '' });
          if (outcome.started) {
            turnsThisBurst = turnNumber;
            if (outcome.outcome === 'done') replies += 1;
            else if (outcome.outcome === 'skipped') skipped += 1;
            else if (outcome.outcome === 'error') failed += 1;
          }
          if (outcome.outcome === 'aborted' || burstSignal.aborted) finalStopReason = 'user';
          else if (outcome.outcome === 'budget') finalStopReason = 'budget';
          else finalStopReason = 'retry';
        }
      }
    } else if (burstSignal.aborted) finalStopReason = 'user';
    else if (!workingGroup.members.some(isAvailableMember)) finalStopReason = 'no-members';
    else if (!client) finalStopReason = 'client-unavailable';
    else {
      let remainingForBudget = null;
      try {
        remainingForBudget = readRemainingBudget(deps.nextTurnBudget(workingGroup, trigger));
      } catch { remainingForBudget = null; }
      if (remainingForBudget === null) remainingForBudget = fallbackNextTurnBudget(workingGroup, trigger);
      turnBudget = Math.max(0, Math.min(remainingForBudget, maxTurnsPerBurst, maxConsecutive));

      if (turnBudget <= 0) finalStopReason = 'limit';
      else {
        let planEnd = false;
        let plannedOnce = false;
        let queue = [];
        let continuationTrigger = trigger;
        let lastBotMessage = null;
        let activePlanTrigger = trigger;
        while (!finalStopReason) {
          if (burstSignal.aborted) { finalStopReason = 'user'; break; }
          if (turnsThisBurst >= maxTurnsPerBurst || turnsThisBurst >= turnBudget) { finalStopReason = 'limit'; break; }
          if (!queue.length) {
            if (plannedOnce) {
              if (planEnd) { finalStopReason = 'director-end'; break; }
              if (!allowBotToBot) { finalStopReason = 'bot-to-bot-disabled'; break; }
            }
            const remaining = Math.max(0, Math.min(turnBudget, maxTurnsPerBurst) - turnsThisBurst);
            const isContinuation = plannedOnce;
            let plan;
            const directorTrigger = isContinuation ? (lastBotMessage || continuationTrigger) : trigger;
            try {
              // G02 约定：初始批次用用户触发消息；续聊时把刚生成的 bot 消息作为新 trigger。
              plan = await callDirector(remaining, directorTrigger);
            } catch (error) {
              finalStopReason = 'director-error';
              lastDirectorNote = `导演调度失败：${errorText(error)}`;
              break;
            }
            activePlanTrigger = directorTrigger;
            plannedOnce = true;
            planEnd = plan.end;
            lastDirectorNote = plan.reason || '';
            let order = plan.order;
            // 第一份计划完全信任导演顺序（允许用户重复 @ 同一成员）；后续续聊过滤已发过言的成员，防止循环。
            if (isContinuation) order = order.filter((id) => !seen.has(id));
            order = order.filter((id) => isAvailableMember(workingGroup.members.find((item) => item && item.id === id)));
            queue = order;
            if (!queue.length) { finalStopReason = 'empty'; break; }
          }
          const memberId = queue.shift();
          const member = workingGroup.members.find((item) => item && item.id === memberId);
          if (!isAvailableMember(member)) continue;
          if (burstSignal.aborted) { finalStopReason = 'user'; break; }
          if (turnsThisBurst >= maxTurnsPerBurst || turnsThisBurst >= turnBudget) { finalStopReason = 'limit'; break; }
          const turnNumber = turnsThisBurst + 1;
          const outcome = await executeMemberTurn({ member, turnIndex: turnNumber, directorNote: lastDirectorNote, triggerForPrompt: activePlanTrigger });
          if (outcome.started) {
            turnsThisBurst = turnNumber;
            seen.add(memberId);
            if (outcome.outcome === 'done') replies += 1;
            else if (outcome.outcome === 'skipped') skipped += 1;
            else if (outcome.outcome === 'error') failed += 1;
            for (let i = workingGroup.messages.length - 1; i >= 0; i -= 1) {
              if (workingGroup.messages[i] && workingGroup.messages[i].senderType === 'bot') { lastBotMessage = workingGroup.messages[i]; break; }
            }
          }
          if (outcome.outcome === 'aborted' || burstSignal.aborted) { finalStopReason = 'user'; break; }
          if (outcome.outcome === 'budget') { finalStopReason = 'budget'; break; }
        }
      }
    }

    // T42：正常结束（导演判断结束/互聊关闭/单成员重试）不再追加例行系统消息；
    // 仅异常或需要用户注意的情况（用户停止、达到发言上限、无成员、空计划、接口/导演错误、预算硬停）提示。
    if (finalStopReason === 'retry' || finalStopReason === 'director-end' || finalStopReason === 'bot-to-bot-disabled') finalText = '';
    else if (finalStopReason === 'user') finalText = '群主停止了本轮 AI 讨论';
    else if (finalStopReason === 'no-members') finalText = '没有可发言的群成员。';
    else if (finalStopReason === 'empty') finalText = '本轮没有可发言的内容。';
    else if (finalStopReason === 'limit') finalText = `本轮已达到发言上限（已发言 ${turnsThisBurst} 条），再发一条消息可开始新一轮。`;
    else if (finalStopReason === 'client-unavailable') finalText = '聊天接口不可用，无法生成群回复。';
    else if (finalStopReason === 'director-error') finalText = lastDirectorNote || '导演调度失败，本轮结束。';
    else if (finalStopReason === 'budget') finalText = '本轮已停止：群聊预计成本已达到预算上限，未继续调用模型。';
    else finalText = '';
    if (finalText) appendSystemMessage(finalText, { stopReason: finalStopReason });

    stopReason = finalStopReason;
  } finally {
    if (entry.currentRequestId) {
      try { if (typeof client?.cancelChat === 'function') client.cancelChat(entry.currentRequestId); } catch { /* ignore */ }
      entry.currentRequestId = '';
    }
    if (externalAbortHandler && externalSignal) {
      try { externalSignal.removeEventListener('abort', externalAbortHandler); } catch { /* ignore */ }
    }
    if (ACTIVE_BURSTS.get(groupId) === entry) ACTIVE_BURSTS.delete(groupId);
  }

  const endedAt = stamp();
  const result = {
    group: workingGroup,
    stopReason,
    stopped: stopReason === 'user',
    turns: turnsThisBurst,
    replies,
    skipped,
    failed,
    usage: workingGroup.usage,
    startedAt,
    endedAt,
  };
  publish({
    type: 'burst-end', reason: stopReason, stopped: stopReason === 'user',
    turns: turnsThisBurst, replies, skipped, failed, startedAt, endedAt,
  });
  return result;
}

function buildOptionsFor(member, state, attempt, group = null) {
  const memberSettings = state?.settings || {};
  // 与提示词一致：成员显式 presetId 优先，否则使用群聊专用轻量预设，不回退全局 defaultPresetId。
  const preset = resolveGroupMemberPreset({ group, member, state });
  const temperature = member?.temperature ?? preset?.temperature ?? memberSettings.temperature ?? 0.7;
  const maxTokens = member?.maxTokens ?? preset?.maxTokens ?? memberSettings.maxTokens ?? 2048;
  return {
    model: attempt?.model || member?.model || '',
    temperature,
    maxTokens,
  };
}

/**
 * 调用一次 startChat 并等待该 requestId 的事件结束；只处理自己的 requestId。
 * 返回 { outcome: 'done'|'error'|'aborted', content, reasoning, finishReason, usage, message }。
 */
function runChatAttempt({ client, requestId, provider, messages, options, signal, onDelta, eventTimeoutMs }) {
  return new Promise((resolve) => {
    let settled = false;
    let buffer = '';
    let reasoning = '';
    let timer = null;
    let handler = null;
    let onAbort = null;
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      if (timer) { clearTimeout(timer); timer = null; }
      try { if (handler) client.offChatEvent(handler); } catch { /* ignore */ }
      try { if (onAbort && signal) signal.removeEventListener('abort', onAbort); } catch { /* ignore */ }
    };
    const finish = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };
    const fromResult = (result) => {
      if (settled) return;
      if (!result) {
        // 某些实现/测试桩只通过事件返回；等事件，超时后用已缓冲内容收尾。
        timer = setTimeout(() => finish({ outcome: 'done', content: buffer, reasoning, finishReason: null, usage: null, startResult: null, eventMissing: true }), eventTimeoutMs);
        return;
      }
      if (result.cancelled || result.ok === false) {
        finish({
          outcome: result.cancelled ? 'aborted' : 'error',
          message: result.cancelled ? '' : (errorText(result.error) || '请求失败。'),
          content: buffer,
          reasoning,
          usage: result.usage || null,
          startResult: result,
        });
        return;
      }
      if (typeof result.content === 'string' || result.usage) {
        finish({
          outcome: 'done',
          content: typeof result.content === 'string' ? result.content : buffer,
          reasoning: typeof result.reasoning === 'string' ? result.reasoning : reasoning,
          finishReason: result.finishReason ?? null,
          usage: result.usage || null,
          startResult: result,
        });
        return;
      }
      timer = setTimeout(() => finish({ outcome: 'done', content: buffer, reasoning, finishReason: null, usage: null, startResult: result, eventMissing: true }), eventTimeoutMs);
    };
    handler = (payload) => {
      if (!payload || payload.requestId !== requestId) return;
      if (payload.type === 'delta') {
        const delta = typeof payload.delta === 'string' ? payload.delta : '';
        const reasoningDelta = typeof payload.reasoningDelta === 'string' ? payload.reasoningDelta : '';
        if (delta) buffer += delta;
        if (reasoningDelta) reasoning += reasoningDelta;
        if (delta || reasoningDelta) {
          try { onDelta?.({ delta, reasoningDelta, content: buffer }); } catch { /* onUpdate 异常不应中断当前请求 */ }
        }
      } else if (payload.type === 'done') {
        finish({
          outcome: 'done',
          content: typeof payload.content === 'string' ? payload.content : buffer,
          reasoning: typeof payload.reasoning === 'string' ? payload.reasoning : reasoning,
          finishReason: payload.finishReason ?? null,
          usage: payload.usage || null,
          raw: payload,
        });
      } else if (payload.type === 'error') {
        finish({
          outcome: 'error',
          message: errorText(payload.message || payload.error),
          content: buffer,
          reasoning,
          usage: payload.usage || null,
          raw: payload,
        });
      } else if (payload.type === 'aborted') {
        finish({ outcome: 'aborted', content: buffer, reasoning, raw: payload });
      }
    };
    onAbort = () => {
      finish({ outcome: 'aborted', content: buffer, reasoning, fromSignal: true });
      try { if (typeof client.cancelChat === 'function') client.cancelChat(requestId); } catch { /* ignore */ }
    };

    try { client.onChatEvent(handler); } catch (error) {
      finish({ outcome: 'error', message: errorText(error), content: buffer, reasoning });
      return;
    }
    if (signal) {
      if (signal.aborted) onAbort();
      else {
        try { signal.addEventListener('abort', onAbort, { once: true }); } catch { /* ignore */ }
      }
    }
    if (settled) return;

    let startPromise = null;
    try {
      startPromise = Promise.resolve(client.startChat(requestId, provider, messages, options));
    } catch (error) {
      finish({ outcome: 'error', message: errorText(error), content: buffer, reasoning });
      return;
    }
    startPromise.then(
      (result) => { fromResult(result); },
      (error) => { finish({ outcome: 'error', message: errorText(error), content: buffer, reasoning }); },
    );
    // 若事件已先到并 settle，后续 startChat 的 rejection 仍需被吞掉。
    startPromise.catch(() => {});
  });
}

/**
 * 私聊/密语单次生成（G11 小手机）。
 *
 * options: { group, member, state, thread, chatClient, onUpdate, signal, eventTimeoutMs = 1000,
 *            assistantMessageId?, userName? }
 * - 不修改入参 group/member/state/thread，不写群公开 messages，不触发导演/其他成员；
 * - 调用方通常在 thread.messages 里放好用户消息；assistantMessageId 可指向已有的 assistant 占位消息，
 *   未传（或找不到）时函数自己追加一条 assistant 占位消息；
 * - 支持 fallbackProviderId/fallbackModel 重试一次，支持 signal abort（cancelChat + 标 stopped，保留已输出内容）；
 * - 最终输出经过 cleanGroupMemberOutput 清理群 GM 结构，并剥离生图 img 块（imageRequests 随结果返回）。
 * - 事件协议（onUpdate(updatedThread, event)）：
 *   { type:'private-start', threadId, messageId, requestId, attempt, fallback, retry, groupId, memberId }
 *   { type:'private-delta', threadId, messageId, requestId, delta, reasoningDelta, content, attempt, fallback }
 *   { type:'private-done', threadId, messageId, requestId, content, usage, attempt, fallback, failure?, imageRequests? }
 *   { type:'private-error', threadId, messageId, requestId, error, attempt, fallback, willRetry, final }
 *   { type:'private-aborted', threadId, messageId, requestId, content, attempt, fallback }
 * - 返回 { thread, outcome: 'done'|'error'|'aborted', error, content, imageRequests? }。
 */
export async function runPrivateMessage(options = {}) {
  const input = options && typeof options === 'object' ? options : {};
  const group = input.group && typeof input.group === 'object' ? input.group : null;
  const member = input.member && typeof input.member === 'object' ? input.member : null;
  const state = input.state || null;
  const onUpdate = typeof input.onUpdate === 'function' ? input.onUpdate : () => {};
  const client = resolveChatClient(input.chatClient);
  const eventTimeoutMs = Number.isFinite(Number(input.eventTimeoutMs)) ? Math.max(0, Number(input.eventTimeoutMs)) : 1000;
  const externalSignal = input.signal && typeof input.signal.addEventListener === 'function' ? input.signal : null;

  let workingThread = normalizePrivateThread(input.thread);
  if (!workingThread) throw new TypeError('runPrivateMessage 需要一个有效的私聊线程。');
  if (!member) throw new TypeError('runPrivateMessage 需要成员对象。');

  const threadId = workingThread.id;
  const groupId = group?.id || workingThread.groupId || '';
  const memberId = String(member.id || workingThread.memberId || '');
  const memberName = member.name || '';
  const resolved = resolveMemberProvider(member, state);
  const placeholderId = input.assistantMessageId ? String(input.assistantMessageId) : uid('pmsg');
  const existingPlaceholder = workingThread.messages.find((message) => message && message.id === placeholderId);

  const publish = (event = {}) => {
    onUpdate(workingThread, {
      threadId,
      groupId,
      memberId,
      at: stamp(),
      ...event,
    });
  };
  const currentPlaceholder = () => workingThread.messages.find((message) => message && message.id === placeholderId) || null;

  if (!existingPlaceholder) {
    const placeholder = {
      id: placeholderId,
      senderType: 'bot',
      senderId: memberId,
      senderName: memberName,
      content: '',
      mentions: [],
      replyTo: '',
      images: [],
      status: 'streaming',
      error: '',
      turnIndex: 0,
      requestId: '',
      meta: {
        private: true,
        providerId: resolved.providerId,
        model: resolved.model,
        attempt: 0,
        fallback: Boolean(resolved.usedFallback),
      },
      createdAt: stamp(),
    };
    const appended = appendPrivateMessage(workingThread, placeholder);
    if (appended) workingThread = appended;
  }

  const finishError = (errorMessage, { attempt = 0, fallback = false, requestId = '' } = {}) => {
    workingThread = updatePrivateMessage(workingThread, placeholderId, {
      status: 'error',
      content: currentPlaceholder()?.content || '',
      error: errorMessage,
      requestId: '',
      meta: { error: errorMessage, attempt, fallback },
    }) || workingThread;
    publish({
      type: 'private-error', messageId: placeholderId, requestId, error: errorMessage,
      attempt, fallback, willRetry: false, final: true,
    });
    return { thread: workingThread, outcome: 'error', error: errorMessage, content: currentPlaceholder()?.content || '' };
  };

  if (!resolved.provider) return finishError(resolved.error);
  if (!client) return finishError('聊天接口不可用，无法生成私聊回复。');
  // 预算硬停：群聊成本达到预算上限后，私聊调用同样停止（与群聊共用同一份用量与设置）。
  const privateCostSettings = normalizeCostSettings(group?.settings && typeof group.settings === 'object' ? group.settings : {});
  if (privateCostSettings.budgetEnabled && privateCostSettings.budgetLimit > 0 && privateCostSettings.budgetHardStop) {
    try {
      if (evaluateBudget(group?.usage || {}, { costSettings: privateCostSettings }).shouldBlock === true) {
        return finishError('已达到群聊成本预算上限，已停止私聊调用。');
      }
    } catch { /* 预算判断异常不阻塞私聊 */ }
  }

  // 构建私聊提示词时排除当前 assistant 占位消息，只带用户与该成员的历史。
  const historyThread = {
    ...workingThread,
    messages: workingThread.messages.filter((message) => message && message.id !== placeholderId),
  };
  let apiMessages;
  try {
    apiMessages = privateBuildMessages({
      group,
      member,
      state,
      thread: historyThread,
      userName: input.userName,
    });
  } catch (error) {
    return finishError(`构建私聊请求失败：${errorText(error)}`);
  }
  if (!Array.isArray(apiMessages) || !apiMessages.length) {
    return finishError('私聊提示词为空。');
  }
  // 私聊 promptTokens 基于 buildPrivateMessages 的完整提示词（含系统/角色/世界书/上下文）估算，
  // 不再只按用户输入文本估算；估算，不是账单（provider 真实 usage 优先）。
  const privatePromptChars = messagesCharCount(apiMessages);
  const privateEstimatedPromptTokens = estimateMessagesTokens(apiMessages);

  const markAborted = ({ requestId = '', attempt = 0, fallback = false, content = '' } = {}) => {
    const finalContent = content || currentPlaceholder()?.content || '';
    workingThread = updatePrivateMessage(workingThread, placeholderId, {
      status: 'stopped',
      content: finalContent,
      error: '',
      requestId: '',
      meta: { stopped: true, stoppedByUser: true, ...(requestId ? { lastRequestId: requestId } : {}) },
    }) || workingThread;
    publish({
      type: 'private-aborted', messageId: placeholderId, requestId, content: finalContent, attempt, fallback,
    });
    return { thread: workingThread, outcome: 'aborted', error: '', content: finalContent };
  };

  const attempts = [];
  if (resolved.usedFallback) {
    attempts.push({ provider: resolved.provider, providerId: resolved.providerId, model: resolved.model, fallback: true });
  } else {
    attempts.push({ provider: resolved.provider, providerId: resolved.providerId, model: resolved.model, fallback: false });
    if (resolved.fallbackProvider) {
      attempts.push({ provider: resolved.fallbackProvider, providerId: resolved.fallbackProviderId, model: resolved.fallbackModel, fallback: true });
    }
  }

  if (externalSignal?.aborted) return markAborted();

  let lastFailure = '';
  for (let attemptIndex = 0; attemptIndex < attempts.length; attemptIndex += 1) {
    if (externalSignal?.aborted) return markAborted({ attempt: attemptIndex, fallback: Boolean(attempts[attemptIndex]?.fallback) });
    const attempt = attempts[attemptIndex];
    const requestId = `prv-${groupId || 'group'}-${memberId || 'member'}-${Date.now().toString(36)}-${(++serial).toString(36)}`;
    workingThread = updatePrivateMessage(workingThread, placeholderId, {
      status: 'streaming',
      content: '',
      error: '',
      requestId,
      meta: {
        private: true,
        requestId,
        providerId: attempt.providerId,
        model: attempt.model,
        attempt: attemptIndex + 1,
        fallback: Boolean(attempt.fallback),
        ...(attemptIndex > 0 ? { retriedFrom: lastFailure } : {}),
      },
    }) || workingThread;
    publish({
      type: 'private-start', messageId: placeholderId, requestId, attempt: attemptIndex + 1,
      fallback: Boolean(attempt.fallback), retry: attemptIndex > 0,
    });

    const optionsForCall = buildOptionsFor(member, state, attempt, group);
    let reasoning = '';
    const result = await runChatAttempt({
      client,
      requestId,
      provider: attempt.provider,
      messages: apiMessages,
      options: optionsForCall,
      signal: externalSignal,
      eventTimeoutMs,
      onDelta: ({ delta, reasoningDelta, content }) => {
        if (externalSignal?.aborted) return;
        if (reasoningDelta) reasoning += reasoningDelta;
        workingThread = updatePrivateMessage(workingThread, placeholderId, {
          status: 'streaming',
          content,
          meta: reasoning ? { reasoning } : {},
        }) || workingThread;
        publish({
          type: 'private-delta', messageId: placeholderId, requestId, delta, reasoningDelta, content,
          attempt: attemptIndex + 1, fallback: Boolean(attempt.fallback),
        });
      },
    });

    const completion = String(result.content ?? '');

    if (result.outcome === 'aborted') {
      return markAborted({
        requestId,
        attempt: attemptIndex + 1,
        fallback: Boolean(attempt.fallback),
        content: completion,
      });
    }

    let attemptError = '';
    if (result.outcome === 'error') {
      attemptError = result.message || '请求失败。';
    } else if (!completion.trim()) {
      attemptError = '服务商没有返回正文内容。';
    } else {
      let noImgContent = completion;
      let imageRequests = [];
      try {
        const parsedImages = parseGroupImageBlocks(completion);
        if (parsedImages && typeof parsedImages === 'object') {
          if (typeof parsedImages.content === 'string') noImgContent = parsedImages.content;
          if (Array.isArray(parsedImages.blocks)) imageRequests = parsedImages.blocks;
        }
      } catch { noImgContent = completion; imageRequests = []; }
      let finalContent = noImgContent;
      try {
        finalContent = cleanGroupMemberOutput(noImgContent, {
          memberName,
          names: [memberName, ...(Array.isArray(member.aliases) ? member.aliases : [])].filter(Boolean),
        });
      } catch { finalContent = noImgContent; }
      finalContent = String(finalContent ?? '').trim();
      // 私聊不处理 PASS 跳过语义：模型偶发回 PASS 时不原样展示，改成省略号（有图时只留图）。
      let privatePassReply = false;
      try { privatePassReply = Boolean(coreIsPassText(finalContent)); } catch { privatePassReply = fallbackIsPassText(finalContent); }
      if (privatePassReply) finalContent = imageRequests.length ? '' : '……';
      if (!finalContent && !imageRequests.length) {
        attemptError = '服务商没有返回有效内容。';
      } else {
        const finalReasoning = result.reasoning || reasoning;
        const realUsage = extractUsage(result.usage);
        const realPrompt = realUsage && realUsage.promptTokens !== null ? realUsage.promptTokens : null;
        const realCompletion = realUsage && realUsage.completionTokens !== null ? realUsage.completionTokens : null;
        const usageEstimate = {
          promptTokens: realPrompt !== null ? realPrompt : privateEstimatedPromptTokens,
          completionTokens: realCompletion !== null ? realCompletion : estimateTokens(completion),
          promptTokensEstimated: realPrompt === null,
          completionTokensEstimated: realCompletion === null,
          estimatedPromptChars: privatePromptChars,
          estimatedCompletionChars: completion.length,
          cost: realUsage && realUsage.cost !== null ? realUsage.cost : null,
        };
        workingThread = updatePrivateMessage(workingThread, placeholderId, {
          status: 'done',
          content: finalContent,
          error: '',
          requestId: '',
          meta: {
            private: true,
            finishReason: result.finishReason ?? null,
            ...(finalReasoning ? { reasoning: finalReasoning } : {}),
            lastRequestId: requestId,
            attempt: attemptIndex + 1,
            fallback: Boolean(attempt.fallback),
            ...(imageRequests.length ? { imageRequests } : {}),
          },
        }) || workingThread;
        publish({
          type: 'private-done', messageId: placeholderId, requestId, content: finalContent,
          usage: result.usage || null, usageEstimate, attempt: attemptIndex + 1, fallback: Boolean(attempt.fallback),
          ...(lastFailure ? { failure: lastFailure } : {}),
          ...(imageRequests.length ? { imageRequests } : {}),
        });
        return {
          thread: workingThread,
          outcome: 'done',
          error: '',
          content: finalContent,
          usageEstimate,
          ...(imageRequests.length ? { imageRequests } : {}),
        };
      }
    }

    const willRetry = attemptIndex < attempts.length - 1;
    workingThread = updatePrivateMessage(workingThread, placeholderId, {
      status: 'error',
      content: completion,
      error: willRetry ? `${attemptError}（正在尝试备用接口）` : attemptError,
      requestId: '',
      meta: {
        error: attemptError,
        lastRequestId: requestId,
        attempt: attemptIndex + 1,
        fallback: Boolean(attempt.fallback),
        willRetry,
      },
    }) || workingThread;
    publish({
      type: 'private-error', messageId: placeholderId, requestId, error: attemptError,
      attempt: attemptIndex + 1, fallback: Boolean(attempt.fallback), willRetry, final: !willRetry,
    });
    if (!willRetry) {
      return { thread: workingThread, outcome: 'error', error: attemptError, content: completion };
    }
    lastFailure = attemptError;
  }
  return { thread: workingThread, outcome: 'error', error: '请求失败。', content: '' };
}
