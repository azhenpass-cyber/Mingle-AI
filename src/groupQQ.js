/**
 * G07 QQ 基础互动与群管理纯逻辑。
 *
 * 约束：
 * - 纯 ESM：不依赖 React / Electron / localStorage，不调用模型，不访问网络；
 * - 所有导出函数都不修改入参；成功的管理操作通过 groupChatCore 的 helper 返回新群对象；
 * - 只做基础互动数据与规则，不读写 API Key；系统消息与摘要只保留展示所需字段；
 * - 群主固定为本地用户（'user'），AI 成员不能删除他人消息、置顶、禁言、踢人或改公告；
 * - 未读/已读游标不写进群对象（G01 的 normalizeGroupChat 不保留额外字段），
 *   由调用方把 readMarker/readState 保存在 group 之外；
 * - 拍一拍只生成触发数据与系统消息，不直接调用模型或启动一轮 AI 互聊。
 *
 * 结果约定（变更类操作）：
 *   { ok, code, group, changed, systemMessage, error?, warning?, ... }
 * - 操作被拒绝/参数非法/找不到目标时 ok=false，group 原样返回且不修改；
 * - 状态本来已满足时 ok=true、code='no-change'、changed=false；
 * - 成功变更时 group 为新对象，systemMessage 为追加的系统消息（如有）。
 */

import {
  MAX_ANNOUNCEMENT_CHARS,
  MAX_PINNED_MESSAGES,
  appendMessage,
  createGroupMessage,
  deleteMessage as coreDeleteMessage,
  parseMentions,
  removeMember as coreRemoveMember,
  setAnnouncement,
  setMemberMuted,
  setPinned,
} from './groupChatCore.js';

/** G07 默认上限/窗口；公告与置顶上限直接复用 G01。 */
export const QQ_LIMITS = Object.freeze({
  announcementChars: MAX_ANNOUNCEMENT_CHARS,
  pinnedMessages: MAX_PINNED_MESSAGES,
  systemMessageChars: 2000,
  patSuffixChars: 40,
  replyPreviewChars: 80,
  recallWindowMs: 2 * 60 * 1000,
});

export const DEFAULT_RECALL_WINDOW_MS = QQ_LIMITS.recallWindowMs;
export const QQ_MESSAGE_ACTIONS = Object.freeze(['reply', 'delete', 'recall', 'pin']);
export const QQ_SYSTEM_EVENTS = Object.freeze([
  'announcement-updated',
  'announcement-cleared',
  'member-muted',
  'member-unmuted',
  'member-kicked',
  'message-deleted',
  'message-recalled',
  'pat',
]);

const HARD_PINNED_LIMIT = 100;
const SUMMARY_PLACEHOLDER_TEXT = '原消息已删除';
const DEFAULT_OWNER_NAME = '群主';
const SYSTEM_SENDER_NAME = '系统';
const MAX_ACTOR_ID_LENGTH = 160;
const MAX_MESSAGE_ID_LENGTH = 160;
const MAX_MEMBER_NAME_LENGTH = 40;
const MAX_ANNOUNCEMENT_PREVIEW_CHARS = 60;

const ACTION_ERRORS = Object.freeze({
  ok: '',
  'no-change': '',
  'invalid-group': '群数据无效。',
  forbidden: '只有群主可以执行这个操作。',
  'member-not-found': '成员不存在或已被移除。',
  'message-not-found': '消息不存在或已被删除。',
  'invalid-message': '这条消息不支持该操作。',
  'invalid-text': '群公告必须是文本。',
  'too-long': '内容超过长度限制。',
  'invalid-actor': '操作者不在群内。',
  limit: '已达到数量上限。',
});

// ---------------------------------------------------------------------------
// 基础 helper
// ---------------------------------------------------------------------------

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const asText = (value) => (typeof value === 'string' ? value : '');

function clip(value, max) {
  return asText(value).trim().slice(0, max);
}

function nowIso() {
  return new Date().toISOString();
}

function toIso(value, fallback = nowIso()) {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? fallback : value.toISOString();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  const raw = asText(value).trim();
  if (!raw) return fallback;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : fallback;
}

function toMillis(value) {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.getTime();
  }
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const raw = asText(value).trim();
  if (!raw) return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function nonNegNumber(value, fallback) {
  const parsed = typeof value === 'number' ? value : (typeof value === 'string' && value.trim() ? Number(value) : NaN);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return parsed;
}

function boolOr(value, fallback) {
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === 1 || value === '1') return true;
  if (value === 'false' || value === 0 || value === '0') return false;
  return fallback;
}

let idSerial = 0;
function newId(prefix) {
  const uuid = globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${(++idSerial).toString(16)}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}-${uuid}`;
}

function normalizeActorId(value) {
  return clip(value, MAX_ACTOR_ID_LENGTH) || 'user';
}

function normalizeMessageId(value) {
  return clip(value, MAX_MESSAGE_ID_LENGTH);
}

function membersOf(group) {
  return Array.isArray(group?.members) ? group.members.filter(isObject) : [];
}

function messagesOf(group) {
  return Array.isArray(group?.messages) ? group.messages : [];
}

function findMember(group, memberId) {
  const id = clip(memberId, MAX_ACTOR_ID_LENGTH);
  if (!id) return null;
  return membersOf(group).find((member) => member.id === id) || null;
}

function findMessage(group, messageId) {
  const id = normalizeMessageId(messageId);
  if (!id) return null;
  return messagesOf(group).find((message) => isObject(message) && message.id === id) || null;
}

function isSummaryPlaceholder(message) {
  return message?.meta?.summaryPlaceholder === true;
}

function resolvePreviewChars(value) {
  const parsed = typeof value === 'number' ? value : (typeof value === 'string' && value.trim() ? Number(value) : NaN);
  if (!Number.isFinite(parsed)) return QQ_LIMITS.replyPreviewChars;
  return Math.min(400, Math.max(8, Math.round(parsed)));
}

function previewText(value, maxChars = QQ_LIMITS.replyPreviewChars) {
  const limit = resolvePreviewChars(maxChars);
  const raw = asText(value)
    .replace(/```img[\s\S]*?```/g, ' [图片] ')
    .replace(/```[\s\S]*?```/g, ' [代码] ')
    .replace(/[#>*`_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return '';
  return raw.length > limit ? `${raw.slice(0, limit)}…` : raw;
}

function errorForCode(code) {
  return ACTION_ERRORS[code] ?? '操作失败。';
}

function failResult(group, code, extra = {}) {
  const { error = errorForCode(code), ...rest } = extra;
  return {
    ok: false,
    code,
    group: isObject(group) ? group : null,
    changed: false,
    systemMessage: null,
    error,
    ...rest,
  };
}

function okResult(group, extra = {}) {
  const { code = 'ok', changed = true, systemMessage = null, ...rest } = extra;
  return {
    ok: true,
    code,
    group,
    changed,
    systemMessage,
    ...rest,
  };
}

function isSystemMessage(message) {
  return Boolean(isObject(message) && (message.senderType === 'system' || message.senderId === 'system'));
}

function isOwnMessage(message, readerId) {
  if (!isObject(message)) return false;
  if (readerId === 'user') {
    return message.senderType === 'user' || message.senderId === 'user';
  }
  return message.senderId === readerId;
}

function actorLabel(group, actorId) {
  if (actorId === 'user') return DEFAULT_OWNER_NAME;
  return findMember(group, actorId)?.name || '成员';
}

// ---------------------------------------------------------------------------
// 群主/成员角色与消息权限
// ---------------------------------------------------------------------------

/**
 * 0.4 的角色约定：用户是唯一群主；群成员只有 AI；AI 成员不能管理群。
 * 返回 'owner' | 'member' | null。
 */
export function getGroupActorRole(group, actorId = 'user') {
  if (!isObject(group)) return null;
  const id = normalizeActorId(actorId);
  if (id === 'user') return 'owner';
  if (findMember(group, id)) return 'member';
  return null;
}

export function isGroupOwner(group, actorId = 'user') {
  return getGroupActorRole(group, actorId) === 'owner';
}

export function canManageGroup(group, actorId = 'user') {
  return isGroupOwner(group, actorId);
}

function recallWindowOf(options) {
  return nonNegNumber(options?.recallWindowMs, DEFAULT_RECALL_WINDOW_MS);
}

function withinRecallWindow(message, nowValue, windowMs) {
  const createdMs = toMillis(message?.createdAt);
  if (createdMs === null) return false;
  const nowMs = toMillis(nowValue);
  const current = nowMs === null ? Date.now() : nowMs;
  return current - createdMs <= windowMs;
}

/**
 * 某条消息对某个操作者的权限。
 * - 群主可删除任意消息、置顶/取消置顶；
 * - 撤回只允许发送者本人：用户撤回自己的消息无时限，AI 成员撤回自己的消息受撤回窗口限制；
 * - 任何有效群成员都能回复非占位消息；AI 成员仍不能删除/置顶/管理群。
 */
export function getMessagePermissions(group, messageOrId, actorId = 'user', options = {}) {
  const actor = normalizeActorId(actorId);
  const base = {
    messageId: '',
    role: null,
    isOwner: false,
    isOwn: false,
    isSystem: false,
    isPlaceholder: false,
    canReply: false,
    canDelete: false,
    canRecall: false,
    canPin: false,
    reasons: {
      reply: 'message-not-found',
      delete: 'message-not-found',
      recall: 'message-not-found',
      pin: 'message-not-found',
    },
    reason: '',
  };
  if (!isObject(group)) return { ...base, reason: 'invalid-group' };
  const targetId = isObject(messageOrId) ? normalizeMessageId(messageOrId.id) : normalizeMessageId(messageOrId);
  const message = findMessage(group, targetId);
  if (!message) return { ...base, messageId: targetId, role: getGroupActorRole(group, actor), reason: 'message-not-found' };

  const role = getGroupActorRole(group, actor);
  const isOwner = role === 'owner';
  const isOwn = isOwnMessage(message, actor);
  const systemMessage = isSystemMessage(message);
  const placeholder = isSummaryPlaceholder(message);
  const nowValue = options?.now;

  let canReply = false;
  let canDelete = false;
  let canRecall = false;
  let canPin = false;
  const reasons = { reply: '', delete: '', recall: '', pin: '' };

  if (!role) {
    reasons.reply = 'invalid-actor';
    reasons.delete = 'invalid-actor';
    reasons.recall = 'invalid-actor';
    reasons.pin = 'invalid-actor';
  } else {
    canReply = !placeholder;
    if (!canReply) reasons.reply = 'summary-placeholder';

    canDelete = isOwner;
    if (!canDelete) reasons.delete = 'not-owner';

    canRecall = Boolean(
      !systemMessage
      && role
      && isOwn
      && (isOwner || withinRecallWindow(message, nowValue, recallWindowOf(options))),
    );
    if (!canRecall) {
      if (systemMessage) reasons.recall = 'system-message';
      else if (!isOwn) reasons.recall = 'not-sender';
      else reasons.recall = 'recall-expired';
    }

    canPin = isOwner;
    if (!canPin) reasons.pin = 'not-owner';
  }

  return {
    messageId: message.id,
    role,
    isOwner,
    isOwn,
    isSystem: systemMessage,
    isPlaceholder: placeholder,
    canReply,
    canDelete,
    canRecall,
    canPin,
    reasons,
    reason: '',
  };
}

export function canDeleteMessage(group, messageOrId, actorId = 'user', options = {}) {
  return getMessagePermissions(group, messageOrId, actorId, options).canDelete;
}

export function canRecallMessage(group, messageOrId, actorId = 'user', options = {}) {
  return getMessagePermissions(group, messageOrId, actorId, options).canRecall;
}

export function canPinMessage(group, messageOrId, actorId = 'user', options = {}) {
  return getMessagePermissions(group, messageOrId, actorId, options).canPin;
}

export function canReplyToMessage(group, messageOrId, actorId = 'user', options = {}) {
  return getMessagePermissions(group, messageOrId, actorId, options).canReply;
}

// ---------------------------------------------------------------------------
// 系统消息
// ---------------------------------------------------------------------------

/**
 * 构造一条系统消息（已归一化，自动生成 id/时间，meta 中的密钥类字段会被 G01 过滤）。
 * content 为空/非字符串时返回 null。
 */
export function createSystemMessage(content, options = {}) {
  if (typeof content !== 'string') return null;
  const text = content.trim().slice(0, QQ_LIMITS.systemMessageChars);
  if (!text) return null;
  const opts = isObject(options) ? options : {};
  const sourceMeta = isObject(opts.meta) ? opts.meta : {};
  const meta = { ...sourceMeta };
  const event = clip(opts.qqEvent, 80);
  if (event) meta.qqEvent = event;
  return createGroupMessage({
    id: opts.id,
    senderType: 'system',
    senderId: 'system',
    senderName: SYSTEM_SENDER_NAME,
    content: text,
    mentions: [],
    replyTo: '',
    images: [],
    status: 'done',
    error: '',
    turnIndex: 0,
    requestId: '',
    meta,
    createdAt: opts.createdAt,
  });
}

/** 把系统消息追加到群（不改入参）；空内容时原样返回。 */
export function appendSystemMessage(group, content, options = {}) {
  if (!isObject(group)) return null;
  const message = createSystemMessage(content, options);
  if (!message) return group;
  return appendMessage(group, message);
}

function appendNotice(group, content, meta, options = {}) {
  const message = createSystemMessage(content, {
    createdAt: options.createdAt,
    meta,
  });
  if (!message) return { group, message: null };
  return { group: appendMessage(group, message), message };
}

// ---------------------------------------------------------------------------
// 消息摘要与引用
// ---------------------------------------------------------------------------

/**
 * 消息的安全摘要：只展示 ID/发送者/短文本/图片数量等，不复制 images 原数据、meta 或任何密钥。
 */
export function summarizeMessage(message, options = {}) {
  if (!isObject(message)) return null;
  const images = Array.isArray(message.images) ? message.images : [];
  let contentPreview = previewText(message.content, options?.previewChars);
  if (!contentPreview && images.length) contentPreview = '[图片]';
  else if (!contentPreview && message.status === 'error') contentPreview = '[回复失败]';
  return {
    id: asText(message.id),
    senderType: asText(message.senderType),
    senderId: asText(message.senderId),
    senderName: asText(message.senderName),
    contentPreview,
    mentions: Array.isArray(message.mentions) ? message.mentions.slice() : [],
    replyTo: asText(message.replyTo),
    hasImages: images.length > 0,
    imageCount: images.length,
    status: asText(message.status) || 'done',
    createdAt: asText(message.createdAt),
    isSystem: isSystemMessage(message),
    isPlaceholder: isSummaryPlaceholder(message),
  };
}

/**
 * 解析 replyTo：接受消息对象（读取其 replyTo）或 id 字符串。
 * 空白/非法返回 ''。
 */
export function parseReplyTo(input) {
  if (typeof input === 'string') return normalizeMessageId(input);
  if (isObject(input) && typeof input.replyTo === 'string') return normalizeMessageId(input.replyTo);
  return '';
}

/** 按 replyTo/消息 id 找到被引用的原始消息；找不到返回 null。 */
export function getReplyTargetMessage(group, input) {
  const targetId = parseReplyTo(input);
  if (!targetId) return null;
  return findMessage(group, targetId);
}

/**
 * 引用摘要：
 * - 被引用消息还在：返回安全摘要（found=true, deleted=false）；
 * - 已被删除/找不到：返回 found=false, deleted=true, contentPreview='原消息已删除'；
 * - 没有 replyTo：返回 null。
 * 摘要永远不复制图片数据。
 */
export function getReplyPreview(group, input, options = {}) {
  if (!isObject(group)) return null;
  const targetId = parseReplyTo(input);
  if (!targetId) return null;
  const target = getReplyTargetMessage(group, targetId);
  if (!target) {
    return {
      messageId: targetId,
      found: false,
      deleted: true,
      senderType: '',
      senderId: '',
      senderName: '',
      contentPreview: SUMMARY_PLACEHOLDER_TEXT,
      mentions: [],
      replyTo: '',
      hasImages: false,
      imageCount: 0,
      status: 'deleted',
      createdAt: '',
      isSystem: false,
      isPlaceholder: false,
    };
  }
  return {
    ...summarizeMessage(target, options),
    messageId: targetId,
    found: true,
    deleted: false,
  };
}

// ---------------------------------------------------------------------------
// @ 提及
// ---------------------------------------------------------------------------

function membersForMentionParse(value) {
  if (Array.isArray(value)) return value.filter(isObject);
  if (isObject(value) && Array.isArray(value.members)) return value.members.filter(isObject);
  return [];
}

/**
 * 用 G01 的 parseMentions 生成消息写入用的提及数据。
 * 返回 { memberIds, all, mentions, cleanText, originalText }；
 * mentions 中 @全体 用字符串 'all' 表示，顺序为“成员 ids + all”。
 */
export function resolveMentionData(text, groupOrMembers) {
  const members = membersForMentionParse(groupOrMembers);
  const parsed = parseMentions(text, members);
  return {
    memberIds: parsed.memberIds,
    all: parsed.all,
    mentions: [...parsed.memberIds, ...(parsed.all ? ['all'] : [])],
    cleanText: parsed.text,
    originalText: typeof text === 'string' ? text : '',
  };
}

function normalizeTargetNames(value, fallback) {
  const source = Array.isArray(value) ? value : (typeof value === 'string' ? [value] : []);
  const names = [];
  const seen = new Set();
  const add = (item) => {
    const name = clip(item, MAX_MEMBER_NAME_LENGTH);
    const key = name.toLowerCase();
    if (!name || seen.has(key)) return;
    seen.add(key);
    names.push(name);
  };
  for (const item of fallback) add(item);
  for (const item of source) add(item);
  return names;
}

function mentionParseMembers(group, options, targetId) {
  const members = Array.isArray(options?.members)
    ? options.members.filter(isObject)
    : membersOf(options?.group || group);
  const exists = members.some((member) => member.id === targetId);
  if (exists) return members;
  if (targetId === 'user') {
    const names = normalizeTargetNames(options?.targetNames, ['群主', 'user']);
    return [
      ...members,
      { id: 'user', name: names[0], personaName: '', aliases: names.slice(1) },
    ];
  }
  const names = normalizeTargetNames(options?.targetNames, [targetId]);
  return [
    ...members,
    { id: targetId, name: names[0], personaName: '', aliases: names.slice(1) },
  ];
}

/** 消息是否 @全体成员（元数据或正文中的 @全体成员/@all）。 */
export function isMentionAll(message, options = {}) {
  if (!isObject(message) || isSystemMessage(message)) return false;
  if (Array.isArray(message.mentions) && message.mentions.includes('all')) return true;
  if (options.checkContent === false) return false;
  const content = asText(message.content);
  if (!content.includes('@')) return false;
  return parseMentions(content, Array.isArray(options.members) ? options.members : membersOf(options.group)).all;
}

/**
 * 某条消息是否 @ 到 targetId（默认群主 'user'）。
 * 同时检查 mentions 元数据与正文（G04 当前未回填 AI 消息的 mentions）；自己发的消息默认不高亮。
 */
export function isMessageMentioning(message, targetId = 'user', options = {}) {
  if (!isObject(message) || isSystemMessage(message)) return false;
  const target = normalizeActorId(targetId);
  if (options.includeOwn !== true && isOwnMessage(message, target)) return false;
  const mentions = Array.isArray(message.mentions) ? message.mentions : [];
  if (mentions.includes(target) || mentions.includes('all')) return true;
  if (options.checkContent === false) return false;
  const content = asText(message.content);
  if (!content.includes('@')) return false;
  const members = mentionParseMembers(options.group, options, target);
  const parsed = parseMentions(content, members);
  return parsed.all || parsed.memberIds.includes(target);
}

// ---------------------------------------------------------------------------
// 群成员管理：禁言/解除/踢出
// ---------------------------------------------------------------------------

function setMutedWithNotice(group, memberId, muted, options, content) {
  if (!isObject(group)) return failResult(null, 'invalid-group');
  const actorId = normalizeActorId(options?.actorId);
  if (!isGroupOwner(group, actorId)) return failResult(group, 'forbidden');
  const member = findMember(group, memberId);
  if (!member) return failResult(group, 'member-not-found');
  if ((member.muted === true) === muted) {
    return okResult(group, {
      code: 'no-change',
      changed: false,
      systemMessage: null,
      memberId: member.id,
      memberName: member.name,
      muted,
    });
  }
  let next = setMemberMuted(group, member.id, muted, {});
  if (!next) return failResult(group, 'invalid-group');
  const notice = appendNotice(next, content, {
    qqEvent: muted ? 'member-muted' : 'member-unmuted',
    memberId: member.id,
    memberName: member.name,
  }, options);
  next = notice.group;
  return okResult(next, {
    systemMessage: notice.message,
    memberId: member.id,
    memberName: member.name,
    muted,
  });
}

/** 群主禁言某 AI 成员；已禁言时 code='no-change'。禁言后成员 muted=true，由 G02 调度跳过。 */
export function muteMember(group, memberId, options = {}) {
  if (!isObject(group)) return failResult(null, 'invalid-group');
  const member = findMember(group, memberId);
  if (!member) {
    if (!isGroupOwner(group, normalizeActorId(options?.actorId))) return failResult(group, 'forbidden');
    return failResult(group, 'member-not-found');
  }
  return setMutedWithNotice(group, member.id, true, options, `群主已禁言 ${member.name || '成员'}`);
}

/** 群主解除 AI 成员禁言；未禁言时 code='no-change'。 */
export function unmuteMember(group, memberId, options = {}) {
  if (!isObject(group)) return failResult(null, 'invalid-group');
  const member = findMember(group, memberId);
  if (!member) {
    if (!isGroupOwner(group, normalizeActorId(options?.actorId))) return failResult(group, 'forbidden');
    return failResult(group, 'member-not-found');
  }
  return setMutedWithNotice(group, member.id, false, options, `群主已解除 ${member.name || '成员'} 的禁言`);
}

/**
 * 群主把 AI 成员移出群聊：保留历史消息、置顶与 usage；
 * 允许移除最后一个成员（空群），结果中 empty=true 并附 warning。
 */
export function kickMember(group, memberId, options = {}) {
  if (!isObject(group)) return failResult(null, 'invalid-group');
  const actorId = normalizeActorId(options?.actorId);
  if (!isGroupOwner(group, actorId)) return failResult(group, 'forbidden');
  const member = findMember(group, memberId);
  if (!member) return failResult(group, 'member-not-found');
  const remainingCount = Math.max(0, membersOf(group).length - 1);
  let next = coreRemoveMember(group, member.id);
  if (!next) return failResult(group, 'invalid-group');
  const notice = appendNotice(next, `群主将 ${member.name || '成员'} 移出了群聊`, {
    qqEvent: 'member-kicked',
    memberId: member.id,
    memberName: member.name,
    remainingMembers: remainingCount,
  }, options);
  next = notice.group;
  const empty = remainingCount === 0;
  return okResult(next, {
    systemMessage: notice.message,
    memberId: member.id,
    memberName: member.name,
    remainingMembers: remainingCount,
    empty,
    warning: empty ? '移除后群里没有 AI 成员了，可以稍后重新添加。' : '',
  });
}

// ---------------------------------------------------------------------------
// 群公告
// ---------------------------------------------------------------------------

function announcementLimit() {
  return QQ_LIMITS.announcementChars;
}

/**
 * 校验群公告：去首尾空白，最多 QQ_LIMITS.announcementChars 字。
 * null/undefined 视为清空；非字符串返 ok=false。
 */
export function validateAnnouncement(text, options = {}) {
  const limit = announcementLimit();
  if (text === null || text === undefined) {
    return {
      ok: true, code: 'empty', tooLong: false, value: '', length: 0, limit, remaining: limit, error: '',
    };
  }
  if (typeof text !== 'string') {
    return {
      ok: false, code: 'invalid-text', tooLong: false, value: '', length: 0, limit, remaining: limit,
      error: ACTION_ERRORS['invalid-text'],
    };
  }
  const value = text.trim();
  const length = value.length;
  if (length > limit) {
    return {
      ok: false,
      code: 'too-long',
      tooLong: true,
      value,
      length,
      limit,
      remaining: 0,
      error: `群公告最多 ${limit} 字，当前 ${length} 字。`,
    };
  }
  return {
    ok: true,
    code: length ? 'ok' : 'empty',
    tooLong: false,
    value,
    length,
    limit,
    remaining: limit - length,
    error: '',
  };
}

/** 取公告短摘要用于系统消息（不会把 2000 字全文塞进聊天流）。 */
export function buildAnnouncementPreview(text, maxChars = MAX_ANNOUNCEMENT_PREVIEW_CHARS) {
  const limit = typeof maxChars === 'number' && Number.isFinite(maxChars)
    ? Math.min(200, Math.max(8, Math.round(maxChars)))
    : MAX_ANNOUNCEMENT_PREVIEW_CHARS;
  return previewText(text, limit);
}

/**
 * 群主更新/清空群公告：成功后追加系统消息；内容未变化时 no-change；超长/非文本不修改。
 */
export function updateGroupAnnouncement(group, text, options = {}) {
  if (!isObject(group)) return failResult(null, 'invalid-group');
  const actorId = normalizeActorId(options?.actorId);
  if (!isGroupOwner(group, actorId)) return failResult(group, 'forbidden');
  const validation = validateAnnouncement(text);
  if (!validation.ok) {
    return failResult(group, validation.code, {
      error: validation.error,
      tooLong: validation.tooLong,
      limit: validation.limit,
      length: validation.length,
    });
  }
  const previous = asText(group.announcement).trim();
  if (previous === validation.value) {
    return okResult(group, {
      code: 'no-change',
      changed: false,
      systemMessage: null,
      announcement: validation.value,
      cleared: validation.value === '',
    });
  }
  let next = setAnnouncement(group, validation.value);
  if (!next) return failResult(group, 'invalid-group');
  const cleared = validation.value === '';
  const content = cleared
    ? '群主清空了群公告'
    : `群主更新了群公告：${buildAnnouncementPreview(validation.value)}`;
  const notice = appendNotice(next, content, {
    qqEvent: cleared ? 'announcement-cleared' : 'announcement-updated',
    length: validation.length,
  }, options);
  next = notice.group;
  return okResult(next, {
    systemMessage: notice.message,
    announcement: validation.value,
    cleared,
    length: validation.length,
    limit: validation.limit,
  });
}

// ---------------------------------------------------------------------------
// 置顶消息
// ---------------------------------------------------------------------------

function pinnedLimitOf(options) {
  const raw = Number(options?.maxPinned);
  if (!Number.isFinite(raw)) return QQ_LIMITS.pinnedMessages;
  return Math.min(HARD_PINNED_LIMIT, Math.max(0, Math.round(raw)));
}

export function isPinnedMessage(group, messageId) {
  const id = normalizeMessageId(messageId);
  return Boolean(id && Array.isArray(group?.pinned) && group.pinned.includes(id));
}

/** 当前群置顶消息的安全摘要列表（按置顶顺序；跳过已不存在的消息）。 */
export function getPinnedMessages(group, options = {}) {
  const pinned = Array.isArray(group?.pinned) ? group.pinned : [];
  const out = [];
  for (const id of pinned) {
    const message = findMessage(group, id);
    if (!message || isSummaryPlaceholder(message)) continue;
    const summary = summarizeMessage(message, options);
    if (!summary) continue;
    out.push({ ...summary, pinned: true });
  }
  return out;
}

/**
 * 群主置顶/取消置顶。超出上限时沿用 G01 行为：挤掉最早的一条置顶，
 * 并在结果中返回 evictedMessageIds；消息不存在或为占位消息时不修改。
 */
export function setPinnedMessage(group, messageId, pinned = true, options = {}) {
  if (!isObject(group)) return failResult(null, 'invalid-group');
  const actorId = normalizeActorId(options?.actorId);
  if (!isGroupOwner(group, actorId)) return failResult(group, 'forbidden');
  const targetId = normalizeMessageId(messageId);
  if (!targetId) return failResult(group, 'message-not-found');
  const target = findMessage(group, targetId);
  if (!target) return failResult(group, 'message-not-found');
  if (isSummaryPlaceholder(target)) return failResult(group, 'invalid-message');
  const wantPinned = boolOr(pinned, true);
  const currentPinned = Array.isArray(group.pinned) ? group.pinned.slice() : [];
  const alreadyPinned = currentPinned.includes(targetId);
  const limit = pinnedLimitOf(options);
  if (wantPinned === alreadyPinned) {
    return okResult(group, {
      code: 'no-change',
      changed: false,
      systemMessage: null,
      pinned: alreadyPinned,
      limit,
      evictedMessageIds: [],
    });
  }
  if (wantPinned && limit <= 0) {
    return failResult(group, 'limit', { limit, error: '当前不允许置顶消息。' });
  }
  let next = setPinned(group, targetId, wantPinned, { maxPinned: limit });
  if (!next) return failResult(group, 'invalid-group');
  const nextPinned = Array.isArray(next.pinned) ? next.pinned : [];
  const stillPinned = nextPinned.includes(targetId);
  if (wantPinned && !stillPinned) return failResult(group, 'limit', { limit });
  if (!wantPinned && stillPinned) return failResult(group, 'invalid-message');
  const evictedMessageIds = currentPinned.filter((id) => id !== targetId && !nextPinned.includes(id));
  return okResult(next, {
    systemMessage: null,
    pinned: wantPinned,
    limit,
    evictedMessageIds,
  });
}

/** 切换置顶：已置顶则取消，未置顶则置顶。 */
export function togglePinnedMessage(group, messageId, options = {}) {
  if (!isObject(group)) return failResult(null, 'invalid-group');
  const targetId = normalizeMessageId(messageId);
  const target = findMessage(group, targetId);
  if (!target) {
    if (!isGroupOwner(group, normalizeActorId(options?.actorId))) return failResult(group, 'forbidden');
    return failResult(group, 'message-not-found');
  }
  const nextPinned = !isPinnedMessage(group, target.id);
  return setPinnedMessage(group, target.id, nextPinned, options);
}

// ---------------------------------------------------------------------------
// 删除/撤回消息
// ---------------------------------------------------------------------------

function removeMessageWithAction(group, messageId, options, action) {
  if (!isObject(group)) return failResult(null, 'invalid-group');
  const target = findMessage(group, messageId);
  if (!target) return failResult(group, 'message-not-found');
  const actorId = normalizeActorId(options?.actorId);
  const permissions = getMessagePermissions(group, target.id, actorId, options);
  const allowed = action === 'recall' ? permissions.canRecall : permissions.canDelete;
  if (!allowed) {
    const reason = action === 'recall' ? permissions.reasons.recall : permissions.reasons.delete;
    const error = reason === 'recall-expired'
      ? '已超过撤回时限，这条消息不能撤回了。'
      : (reason === 'not-sender' ? '只能撤回自己发送的消息。' : errorForCode('forbidden'));
    return failResult(group, 'forbidden', { permissions, reason, error });
  }
  const targetId = target.id;
  const targetSummary = summarizeMessage(target);
  const affectedReplyIds = messagesOf(group)
    .filter((message) => isObject(message) && message.id !== targetId && message.replyTo === targetId)
    .map((message) => message.id);
  const wasPinned = isPinnedMessage(group, targetId);
  let next = coreDeleteMessage(group, targetId);
  if (!next) return failResult(group, 'invalid-group');

  const targetIsSystem = isSystemMessage(target);
  const shouldNotify = options?.silent !== true && (action === 'recall' || !targetIsSystem);
  let notice = null;
  if (shouldNotify) {
    const text = action === 'recall'
      ? `${actorLabel(group, actorId)}撤回了一条消息`
      : '群主删除了一条消息';
    const result = appendNotice(next, text, {
      qqEvent: action === 'recall' ? 'message-recalled' : 'message-deleted',
      messageId: targetId,
      senderId: target.senderId,
      senderName: target.senderName,
      affectedReplies: affectedReplyIds.length,
    }, options);
    next = result.group;
    notice = result.message;
  }
  return okResult(next, {
    systemMessage: notice,
    action,
    removedMessageId: targetId,
    target: targetSummary,
    removedImageCount: targetSummary?.imageCount || 0,
    wasPinned,
    affectedReplyIds,
    silent: options?.silent === true,
    permissions,
  });
}

/**
 * 群主删除群内任意一条消息；删除后从群记录移除并清理置顶。
 * 普通非系统消息会追加“群主删除了一条消息”的系统提示（可用 silent:true 关闭）；
 * 删除系统消息本身不会追加额外提示。被其他消息引用的目标删除后，引用摘要会显示“原消息已删除”。
 */
export function deleteGroupMessage(group, messageId, options = {}) {
  return removeMessageWithAction(group, messageId, options, 'delete');
}

/**
 * 撤回消息：群主可撤回自己的消息（无时限）；AI 成员只能撤回自己发出且在撤回窗口内的消息。
 * 撤回会删除消息并追加“XX撤回了一条消息”，不会把原文或图片数据写进系统消息。
 */
export function recallGroupMessage(group, messageId, options = {}) {
  return removeMessageWithAction(group, messageId, options, 'recall');
}

// ---------------------------------------------------------------------------
// 未读/已读与 @ 高亮
// ---------------------------------------------------------------------------

function normalizeReaderId(value) {
  return normalizeActorId(value);
}

function hasAnyKey(value, keys) {
  return keys.some((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function resolveReadOptions(group, options) {
  const opts = isObject(options) ? options : {};
  const readerId = normalizeReaderId(opts.readerId ?? opts.viewerId ?? opts.userId);
  let readState = null;
  let readMap = isObject(opts.readMap) ? opts.readMap : null;

  // 便捷兼容：getUnreadState(group, readMap) / countUnreadMessages(group, readMap)
  if (!readMap && group?.id && typeof opts[group.id] === 'string' && !hasAnyKey(opts, [
    'readMap', 'readState', 'marker', 'readerId', 'viewerId', 'userId',
    'lastReadAt', 'readMessageIds', 'targetNames', 'checkContent', 'includeOwn',
  ])) {
    readMap = opts;
  }

  if (typeof opts.readState === 'string') {
    readState = opts.readState;
  } else if (isObject(opts.readState)) {
    readState = opts.readState;
    if (typeof readState.groupId === 'string' && readState.groupId && group?.id && readState.groupId !== group.id) {
      readState = null;
    } else if (typeof readState.readerId === 'string' && readState.readerId && normalizeReaderId(readState.readerId) !== readerId) {
      readState = null;
    }
  }

  let marker = typeof opts.marker === 'string' ? clip(opts.marker, MAX_MESSAGE_ID_LENGTH) : '';
  if (!marker && typeof readState === 'string') marker = clip(readState, MAX_MESSAGE_ID_LENGTH);
  if (!marker && isObject(readState)) {
    marker = clip(readState.marker ?? readState.lastReadMessageId ?? '', MAX_MESSAGE_ID_LENGTH);
  }
  if (!marker && readMap && group?.id) {
    const mapped = readMap[group.id];
    if (typeof mapped === 'string') marker = clip(mapped, MAX_MESSAGE_ID_LENGTH);
  }

  let rawReadIds = null;
  if (Array.isArray(opts.readMessageIds)) rawReadIds = opts.readMessageIds;
  else if (isObject(readState) && Array.isArray(readState.readMessageIds)) rawReadIds = readState.readMessageIds;
  let readMessageIds = null;
  if (rawReadIds) {
    readMessageIds = new Set();
    for (const item of rawReadIds) {
      const id = normalizeMessageId(item);
      if (id) readMessageIds.add(id);
    }
  }

  let lastReadAt = typeof opts.lastReadAt === 'string' ? opts.lastReadAt : '';
  if (!lastReadAt && isObject(readState)) lastReadAt = asText(readState.readAt || readState.lastReadAt || '');
  const lastReadAtMs = toMillis(lastReadAt);

  return {
    readerId,
    marker,
    readMessageIds,
    lastReadAtMs,
    targetNames: opts.targetNames,
    checkContent: opts.checkContent,
  };
}

/**
 * 统计某群对某读者的未读与 @ 高亮。
 *
 * 读取位置（按优先级）：options.marker / readState / readMap[groupId] / lastReadAt / readMessageIds。
 * - marker：最后已读消息 id，之后的（非系统、非本人、非 skipped）消息算未读；找不到 marker 时全部按未读处理；
 * - readMessageIds：已读消息 id 集合（标记后新增的消息仍按未读/按 marker 判断）；
 * - lastReadAt：仅在没有 marker 且没有 readMessageIds 时作为兼容用的时间游标；
 * - 系统消息（含摘要占位）永远不计未读，但会被 isMessageMentioning 排除高亮；
 * - 被 @ 高亮优先看 mentions，其次兼容 G04 尚未回填 mentions 的正文 @ 写法；自己发的消息不算 @ 自己；
 * - 不修改群/入参，也不写 localStorage。
 *
 * 返回：
 * { count, mentionCount, hasMention, unreadMessageIds, mentionMessageIds, unreadMentionMessageIds,
 *   highlightedMessageIds, marker, readerId, total }
 */
export function getUnreadState(group, options = {}) {
  const resolved = resolveReadOptions(group, options);
  const messages = messagesOf(group);
  const markerIndex = resolved.marker
    ? messages.findIndex((message) => isObject(message) && message.id === resolved.marker)
    : -1;
  const markerFound = markerIndex >= 0;
  const hasReadIds = resolved.readMessageIds !== null;
  const useTime = !hasReadIds && !markerFound && resolved.lastReadAtMs !== null;

  const unreadMessageIds = [];
  const mentionMessageIds = [];
  const unreadMentionMessageIds = [];

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (!isObject(message) || isSystemMessage(message)) continue;
    if (message.status === 'skipped') continue;
    if (isOwnMessage(message, resolved.readerId)) continue;

    const read = (
      (hasReadIds && resolved.readMessageIds.has(message.id))
      || (markerFound && index <= markerIndex)
      || (useTime && toMillis(message.createdAt) !== null && toMillis(message.createdAt) <= resolved.lastReadAtMs)
    );
    const mentioned = isMessageMentioning(message, resolved.readerId, {
      group,
      targetNames: resolved.targetNames,
      checkContent: resolved.checkContent,
    });
    if (mentioned) mentionMessageIds.push(message.id);
    if (!read) {
      unreadMessageIds.push(message.id);
      if (mentioned) unreadMentionMessageIds.push(message.id);
    }
  }

  return {
    count: unreadMessageIds.length,
    mentionCount: unreadMentionMessageIds.length,
    hasMention: unreadMentionMessageIds.length > 0,
    unreadMessageIds,
    mentionMessageIds,
    unreadMentionMessageIds,
    highlightedMessageIds: mentionMessageIds.slice(),
    marker: resolved.marker,
    readerId: resolved.readerId,
    total: messages.filter((message) => isObject(message)).length,
  };
}

export function countUnreadMessages(group, options = {}) {
  return getUnreadState(group, options).count;
}

/**
 * 打开群/标为已读：返回新的读取游标（不修改群）。
 * - marker 为最后一条消息 id，readMessageIds 为当前全部消息 id，二者结合可让之后新增消息重新计未读；
 * - 空群的 marker 为空、readMessageIds=[]，之后第一条消息不会被时间游标误判为已读；
 * - 结果可直接存为 readState，也可把 marker 写入 G05 的 readMap[groupId]。
 */
export function markGroupOpened(group, options = {}) {
  if (!isObject(group)) return null;
  const opts = isObject(options) ? options : {};
  const readerId = normalizeReaderId(opts.readerId ?? opts.viewerId ?? opts.userId);
  const readAt = toIso(opts.now, nowIso());
  const messages = messagesOf(group).filter(isObject);
  const readMessageIds = messages.map((message) => normalizeMessageId(message.id)).filter(Boolean);
  const marker = readMessageIds.length ? readMessageIds[readMessageIds.length - 1] : '';
  return {
    groupId: asText(group.id),
    readerId,
    marker,
    lastReadMessageId: marker,
    readAt,
    openedAt: readAt,
    readMessageIds,
  };
}

/** 语义别名：打开群后清零未读。 */
export const markGroupRead = markGroupOpened;

// ---------------------------------------------------------------------------
// 拍一拍
// ---------------------------------------------------------------------------

function cleanPatSuffix(value) {
  return asText(value).replace(/\s+/g, ' ').trim().slice(0, QQ_LIMITS.patSuffixChars);
}

/**
 * 构造拍一拍的触发数据（不修改群、不发系统消息、不调用模型）。
 * 群主默认：text='群主拍了拍 群名片'，可用 suffix 追加 QQ 风格后缀（如“的肩膀”）。
 * 返回 null 当群/成员/操作者无效。
 */
export function buildPatEvent(group, memberId, options = {}) {
  if (!isObject(group)) return null;
  const target = findMember(group, memberId);
  if (!target) return null;
  const opts = isObject(options) ? options : {};
  const actorId = normalizeActorId(opts.actorId);
  const actorRole = getGroupActorRole(group, actorId);
  if (!actorRole) return null;
  const actorName = actorId === 'user'
    ? DEFAULT_OWNER_NAME
    : (findMember(group, actorId)?.name || '成员');
  const targetName = target.name || '成员';
  const suffix = cleanPatSuffix(opts.suffix ?? opts.patSuffix);
  const at = toIso(opts.at ?? opts.now, nowIso());
  const id = clip(opts.id, 160) || newId('pat');
  const text = `${actorName}拍了拍 ${targetName}${suffix}`;
  const replyAllowed = target.enabled !== false && target.muted !== true;
  const trigger = {
    type: 'pat',
    patId: id,
    groupId: asText(group.id),
    actorId,
    actorName,
    memberId: target.id,
    memberName: targetName,
    suffix,
    text,
    createdAt: at,
    replyAllowed,
    prompt: `（${text}）请用一句很短、自然的话回应；不要替其他人说话，不要写旁白。`,
  };
  return {
    id,
    groupId: asText(group.id),
    actorId,
    actorName,
    actorRole,
    targetId: target.id,
    targetName,
    memberId: target.id,
    memberName: targetName,
    suffix,
    text,
    at,
    createdAt: at,
    replyAllowed,
    trigger,
  };
}

/**
 * 基础拍一拍：仅群主可拍；追加系统消息“群主拍了拍 XX”，并返回触发数据。
 * 如果成员已静音/停用，仍记录拍一拍，但 replyAllowed=false 并附 warning，调用方不应擅自触发其模型回复。
 */
export function patMember(group, memberId, options = {}) {
  if (!isObject(group)) return failResult(null, 'invalid-group');
  const actorId = normalizeActorId(options?.actorId);
  if (!isGroupOwner(group, actorId)) return failResult(group, 'forbidden');
  const target = findMember(group, memberId);
  if (!target) return failResult(group, 'member-not-found');
  const event = buildPatEvent(group, target.id, options);
  if (!event) return failResult(group, 'invalid-group');
  const notice = createSystemMessage(event.text, {
    createdAt: event.at,
    meta: {
      qqEvent: 'pat',
      patId: event.id,
      memberId: target.id,
      actorId,
    },
  });
  let next = group;
  if (notice) {
    next = appendMessage(group, notice);
    if (!next) return failResult(group, 'invalid-group');
  }
  return okResult(next, {
    systemMessage: notice,
    event,
    patId: event.id,
    targetId: target.id,
    targetName: event.targetName,
    replyAllowed: event.replyAllowed,
    warning: event.replyAllowed ? '' : '对方已静音或停用，可能不会回应这次拍一拍。',
  });
}
