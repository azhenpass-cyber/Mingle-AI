/**
 * G01 群聊数据模型与纯逻辑。
 *
 * 约束：
 * - 纯 ESM：不依赖 React / Electron / localStorage，不调用模型，不访问网络；
 * - 所有导出函数不修改入参；状态变更返回新对象；
 * - 群成员只能是 AI；用户固定为群主（owner: 'user'）；
 * - 群数据不保存 API Key，只保存 providerId / model。
 *
 * 约定（G02/G03/G04/G05 使用）：
 * - 除 deleteGroup / normalizeGroupChats 外，变更函数都接收一个群对象并返回新的群对象；
 * - deleteGroup(groupChats, groupId) 返回过滤后的群数组；
 * - 找不到成员/消息时返回规范化后的原群（不视为异常）；
 * - 超出群数量/群消息上限时截断最旧数据；消息被截断时在最前面保留一条摘要占位系统消息。
 */

import { collectCharacterAppearances } from './imageAppearance.js';
import { estimateTokens } from './tokenEstimate.js';

export const MAX_GROUP_CHATS = 30;
export const MAX_GROUP_MEMBERS = 50;
export const MAX_GROUP_MESSAGES = 500;
export const MAX_PINNED_MESSAGES = 10;
export const MAX_GROUP_NAME_CHARS = 80;
export const MAX_MEMBER_NAME_CHARS = 40;
export const MAX_ALIASES_PER_MEMBER = 20;
export const MAX_ALIAS_CHARS = 40;
export const MAX_WORLDBOOKS_PER_MEMBER = 50;
export const MAX_ANNOUNCEMENT_CHARS = 2000;
export const MAX_SUMMARY_CHARS = 20000;
/** 成员来源：worldbook=由世界书角色自动识别；persona=绑定角色卡；manual=手动添加。 */
export const GROUP_MEMBER_SOURCES = Object.freeze(['worldbook', 'persona', 'manual']);
/** 建群/改群弹窗的成员来源模式：persona=从已有角色卡选择（默认）；worldbook=从世界书自动识别。 */
export const GROUP_MEMBER_SOURCE_MODES = Object.freeze(['persona', 'worldbook']);
export const GROUP_MEMBER_SOURCE_MODE_LABELS = Object.freeze({
  persona: '从已有角色卡选择',
  worldbook: '从世界书自动识别',
});
/** 自动识别时保留的外观标签最大长度。 */
export const MAX_APPEARANCE_TAGS_CHARS = 4000;
/** 成员资料（签名/简介/标签）与头像字段上限。 */
export const MAX_PROFILE_SIGNATURE_CHARS = 120;
export const MAX_PROFILE_BIO_CHARS = 2000;
export const MAX_PROFILE_TAGS = 20;
export const MAX_PROFILE_TAG_CHARS = 40;
export const MAX_AVATAR_PROMPT_CHARS = 2000;
export const MAX_AVATAR_FILE_CHARS = 2000;
/** 成员小手机便签（我的备注）上限；按群/成员保存在 state.groupMemberNotes。 */
export const MAX_MEMBER_NOTE_CHARS = 2000;

export const GROUP_LIMITS = Object.freeze({
  groups: MAX_GROUP_CHATS,
  messages: MAX_GROUP_MESSAGES,
  members: MAX_GROUP_MEMBERS,
  pinned: MAX_PINNED_MESSAGES,
  groupNameChars: MAX_GROUP_NAME_CHARS,
  memberNameChars: MAX_MEMBER_NAME_CHARS,
  aliasesPerMember: MAX_ALIASES_PER_MEMBER,
  aliasChars: MAX_ALIAS_CHARS,
  worldBooksPerMember: MAX_WORLDBOOKS_PER_MEMBER,
  announcementChars: MAX_ANNOUNCEMENT_CHARS,
  summaryChars: MAX_SUMMARY_CHARS,
  profileSignatureChars: MAX_PROFILE_SIGNATURE_CHARS,
  profileBioChars: MAX_PROFILE_BIO_CHARS,
  profileTags: MAX_PROFILE_TAGS,
  profileTagChars: MAX_PROFILE_TAG_CHARS,
  avatarPromptChars: MAX_AVATAR_PROMPT_CHARS,
  avatarFileChars: MAX_AVATAR_FILE_CHARS,
  memberNoteChars: MAX_MEMBER_NOTE_CHARS,
});

export const GROUP_REPLY_MODES = Object.freeze(['mention', 'smart', 'all', 'free']);
export const GROUP_DIRECTOR_MODES = Object.freeze(['rules', 'llm']);
export const GROUP_SENDER_TYPES = Object.freeze(['user', 'bot', 'system']);
export const GROUP_AVATAR_STATUSES = Object.freeze(['none', 'generating', 'ready', 'error']);
export const GROUP_MEMBER_IMAGE_MODES = Object.freeze(['off', 'asked', 'auto']);
/** T42：主动发图频率档位（少/正常/多），概率映射集中在 groupMedia.js。 */
export const GROUP_IMAGE_AUTO_FREQUENCIES = Object.freeze(['low', 'normal', 'high']);
/** skipped 供 G04 标记 PASS（不进入正文/上下文，但可计一次调用）。 */
export const GROUP_MESSAGE_STATUSES = Object.freeze(['done', 'streaming', 'error', 'stopped', 'skipped']);
export const GROUP_MEMBER_COLORS = Object.freeze(['#337f74', '#ca7158', '#5576ad', '#9368a4', '#a77a36', '#52616b']);

const DEFAULT_GROUP_NAME = '未命名群聊';
const DEFAULT_CREATE_NAME = '新群聊';
const DEFAULT_MEMBER_NAME = '成员';
const SUMMARY_PLACEHOLDER_ID = 'msg-summary-omitted';
const SUMMARY_PLACEHOLDER_PREFIX = '更早的 ';
const SECRET_KEY_RE = /^(api[-_]?key|apikey|secret[-_]?key|access[-_]?token)$/i;
const AVATAR_SECRET_KEY_RE = /^(api[-_]?key|apikey|secret[-_]?key|access[-_]?token|refresh[-_]?token|token|authorization|password|passwd|cookie|session[-_]?id)$/i;
const HARD_LIMITS = Object.freeze({
  groups: 500,
  members: 500,
  messages: 10000,
  pinned: 100,
});

const isoNow = () => new Date().toISOString();

function newId(prefix) {
  const uuid = globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}-${uuid}`;
}

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const asText = (value) => (typeof value === 'string' ? value : '');

function clip(value, max) {
  return asText(value).trim().slice(0, max);
}

function finiteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function boolOr(value, fallback) {
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === 1 || value === '1') return true;
  if (value === 'false' || value === 0 || value === '0') return false;
  return fallback;
}

function intInRange(value, fallback, min, max) {
  const parsed = finiteNumber(value);
  if (parsed === null) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

function numberInRange(value, fallback, min, max) {
  const parsed = finiteNumber(value);
  if (parsed === null) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function nonNegInt(value) {
  const parsed = finiteNumber(value);
  return parsed === null ? 0 : Math.max(0, Math.floor(parsed));
}

function nonNegNumber(value) {
  const parsed = finiteNumber(value);
  return parsed === null ? 0 : Math.max(0, parsed);
}

function resolveLimit(value, fallback, min, max) {
  return intInRange(value, fallback, min, max);
}

function timeOrNow(value, fallback) {
  const raw = clip(value, 40);
  if (raw && Number.isFinite(Date.parse(raw))) return raw;
  return fallback;
}

function definedEntries(value) {
  const out = {};
  if (!isObject(value)) return out;
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) out[key] = item;
  }
  return out;
}

/** 深拷贝 JSON 风格数据，同时去掉任意层级的 apiKey / secretKey / accessToken。 */
function cloneData(value, depth = 0, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') {
    return typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint' ? undefined : value;
  }
  if (depth > 12 || seen.has(value)) return undefined;
  seen.add(value);
  let out;
  if (Array.isArray(value)) {
    out = [];
    for (const item of value) {
      const copied = cloneData(item, depth + 1, seen);
      if (copied !== undefined) out.push(copied);
    }
  } else {
    out = {};
    for (const [key, item] of Object.entries(value)) {
      if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      if (SECRET_KEY_RE.test(key)) continue;
      const copied = cloneData(item, depth + 1, seen);
      if (copied !== undefined) out[key] = copied;
    }
  }
  seen.delete(value);
  return out;
}

function colorFor(seed) {
  const text = asText(seed) || DEFAULT_MEMBER_NAME;
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = ((hash * 31) + text.charCodeAt(index)) >>> 0;
  }
  return GROUP_MEMBER_COLORS[hash % GROUP_MEMBER_COLORS.length];
}

// ---------------------------------------------------------------------------
// 归一化
// ---------------------------------------------------------------------------

function stripSensitiveKeys(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 12) return value;
  if (Array.isArray(value)) {
    for (const item of value) stripSensitiveKeys(item, depth + 1);
    return value;
  }
  for (const key of Object.keys(value)) {
    if (AVATAR_SECRET_KEY_RE.test(key)) {
      delete value[key];
      continue;
    }
    stripSensitiveKeys(value[key], depth + 1);
  }
  return value;
}

function cloneSafeObject(value) {
  if (!isObject(value)) return {};
  const copied = cloneData(value);
  if (!isObject(copied)) return {};
  return stripSensitiveKeys(copied);
}

/** 归一化成员资料（个性签名、简介、标签、封面图、更新时间）；不修改入参。 */
export function normalizeGroupProfile(raw) {
  const src = isObject(raw) ? raw : {};
  const rawTags = Array.isArray(src.tags)
    ? src.tags
    : (typeof src.tags === 'string' ? src.tags.split(/[，,、;；\n]/) : []);
  const tags = [];
  const seen = new Set();
  for (const item of rawTags) {
    const tag = clip(item, MAX_PROFILE_TAG_CHARS);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
    if (tags.length >= MAX_PROFILE_TAGS) break;
  }
  return {
    signature: clip(src.signature, MAX_PROFILE_SIGNATURE_CHARS),
    bio: asText(src.bio).trim().slice(0, MAX_PROFILE_BIO_CHARS),
    tags,
    coverImageId: clip(src.coverImageId ?? src.coverImage, 160),
    updatedAt: timeOrNow(src.updatedAt, ''),
  };
}

function isDangerousObjectKey(key) {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

/**
 * 归一化成员小手机便签：{ [groupId]: { [memberId]: noteText } }。
 * - 只保留字符串内容，截断到 MAX_MEMBER_NOTE_CHARS；空/纯空白便签丢弃，不保留空群；
 * - 丢弃危险键与非法结构，不修改入参；旧 state 缺字段时返回 {}。
 */
export function normalizeGroupMemberNotes(raw) {
  const out = {};
  if (!isObject(raw)) return out;
  for (const [rawGroupId, memberMap] of Object.entries(raw)) {
    if (isDangerousObjectKey(rawGroupId)) continue;
    const groupId = clip(rawGroupId, 120);
    if (!groupId || !isObject(memberMap)) continue;
    const notes = {};
    for (const [rawMemberId, value] of Object.entries(memberMap)) {
      if (isDangerousObjectKey(rawMemberId)) continue;
      const memberId = clip(rawMemberId, 160);
      if (!memberId) continue;
      const text = asText(value).slice(0, MAX_MEMBER_NOTE_CHARS);
      if (!text.trim()) continue;
      notes[memberId] = text;
    }
    if (Object.keys(notes).length) out[groupId] = notes;
  }
  return out;
}

/**
 * 不可变更新某群某成员的便签；空/纯空白等同于删除该便签。
 * 返回归一化后的新对象；入参不修改。
 */
export function updateGroupMemberNote(notes, groupId, memberId, text) {
  const base = normalizeGroupMemberNotes(notes);
  const gid = clip(groupId, 120);
  const mid = clip(memberId, 160);
  if (!gid || !mid || isDangerousObjectKey(gid) || isDangerousObjectKey(mid)) return base;
  const clean = asText(text).slice(0, MAX_MEMBER_NOTE_CHARS);
  const hasCurrent = Boolean(base[gid] && Object.prototype.hasOwnProperty.call(base[gid], mid));
  const current = hasCurrent ? base[gid][mid] : '';
  const wantPresent = Boolean(clean.trim());
  if ((wantPresent && current === clean) || (!wantPresent && !hasCurrent)) return base;
  const groupMap = { ...(base[gid] || {}) };
  if (wantPresent) groupMap[mid] = clean;
  else delete groupMap[mid];
  const out = { ...base };
  if (Object.keys(groupMap).length) out[gid] = groupMap;
  else delete out[gid];
  return out;
}

/**
 * 合并两份便签表：primary（state 已有数据）优先，fallback（旧 localStorage 一次性迁移）补齐缺失项。
 * 返回归一化后的新对象；不修改入参。
 */
export function mergeGroupMemberNotes(primary, fallback) {
  const first = normalizeGroupMemberNotes(primary);
  const second = normalizeGroupMemberNotes(fallback);
  const out = {};
  for (const groupId of new Set([...Object.keys(second), ...Object.keys(first)])) {
    out[groupId] = { ...(second[groupId] || {}), ...(first[groupId] || {}) };
  }
  return normalizeGroupMemberNotes(out);
}

function floatInRange(value, fallback, min, max) {
  const parsed = finiteNumber(value);
  if (parsed === null) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

/**
 * 群的默认设置；只保留白名单字段，非法值回退默认，未知字段（含 apiKey）丢弃。
 * 成本/预算字段仅在显式存在时保留（旧群默认不带，避免改变既有 settings 形状）；
 * 一旦用户在成本面板保存就会带齐这些字段，预算硬停由 groupRunner 真正读取。
 */
export function normalizeGroupSettings(raw) {
  const src = isObject(raw) ? raw : {};
  const memberImageModeRaw = asText(src.memberImageMode).trim().toLowerCase();
  const base = {
    replyMode: GROUP_REPLY_MODES.includes(src.replyMode) ? src.replyMode : 'smart',
    allowBotToBot: boolOr(src.allowBotToBot, true),
    maxConsecutiveBotTurns: intInRange(src.maxConsecutiveBotTurns, 4, 1, 10),
    maxTurnsPerBurst: intInRange(src.maxTurnsPerBurst, 6, 1, 20),
    directorMode: GROUP_DIRECTOR_MODES.includes(src.directorMode) ? src.directorMode : 'rules',
    directorProviderId: clip(src.directorProviderId, 160),
    directorModel: clip(src.directorModel, 200),
    autoSummary: boolOr(src.autoSummary, false),
    summaryEvery: intInRange(src.summaryEvery, 20, 1, 500),
    contextMessages: intInRange(src.contextMessages, 30, 1, 200),
    maxMessageChars: intInRange(src.maxMessageChars, 1200, 100, 10000),
    eventCardsEnabled: boolOr(src.eventCardsEnabled, false),
    privateChatEnabled: boolOr(src.privateChatEnabled, true),
    costTracking: boolOr(src.costTracking, true),
    // 单张角色卡模式：新群默认 true；旧群缺失时由 normalizeGroupChat 按成员角色卡分布推断。
    singleRoleCard: boolOr(src.singleRoleCard, true),
    memberImageMode: GROUP_MEMBER_IMAGE_MODES.includes(memberImageModeRaw) ? memberImageModeRaw : 'auto',
    memberImageMaxPerTurn: intInRange(src.memberImageMaxPerTurn, 1, 1, 4),
    memberImageCooldownTurns: intInRange(src.memberImageCooldownTurns, 3, 0, 20),
    memberAvatarAuto: boolOr(src.memberAvatarAuto, false),
    momentsEnabled: boolOr(src.momentsEnabled, true),
    whisperEnabled: boolOr(src.whisperEnabled, true),
  };
  const costKeys = [
    'promptPricePerMillion', 'completionPricePerMillion',
    'budgetEnabled', 'budgetLimit', 'budgetHardStop', 'budgetWarnRatio',
  ];
  // T42：主动发图频率仅在显式存在时保留，避免改变旧群/旧测试的默认 settings 形状。
  if (Object.prototype.hasOwnProperty.call(src, 'memberImageAutoFrequency')) {
    const freqRaw = asText(src.memberImageAutoFrequency).trim().toLowerCase();
    base.memberImageAutoFrequency = GROUP_IMAGE_AUTO_FREQUENCIES.includes(freqRaw) ? freqRaw : 'normal';
  }
  if (costKeys.some((key) => Object.prototype.hasOwnProperty.call(src, key))) {
    base.promptPricePerMillion = floatInRange(src.promptPricePerMillion, 0, 0, 1000000);
    base.completionPricePerMillion = floatInRange(src.completionPricePerMillion, 0, 0, 1000000);
    base.budgetEnabled = boolOr(src.budgetEnabled, false);
    base.budgetLimit = floatInRange(src.budgetLimit, 0, 0, 1000000000);
    base.budgetHardStop = boolOr(src.budgetHardStop, false);
    base.budgetWarnRatio = floatInRange(src.budgetWarnRatio, 0.8, 0.01, 1);
  }
  return base;
}

/** 创建一份默认群设置，可传入部分覆盖。 */
export function createDefaultGroupSettings(overrides = {}) {
  return normalizeGroupSettings(overrides);
}

/**
 * 归一化单个 AI 群成员。
 * - id 缺失时生成 gm-...；name 缺失时依次回退 personaName / 首个别名 / “成员”；
 * - 额外保存 personaName（角色卡名快照）与 aliases（额外别名，供 @ 解析）；
 * - 任何 apiKey 等未知字段都会被白名单丢弃。
 */
export function normalizeGroupMember(raw) {
  if (!isObject(raw)) return null;
  const id = clip(raw.id, 120) || newId('gm');
  const personaName = clip(raw.personaName ?? raw.characterName, MAX_MEMBER_NAME_CHARS);
  const personaId = clip(raw.personaId, 160);

  const candidateAliases = [];
  const aliasKeys = new Set([id.toLowerCase(), personaName.toLowerCase()]);
  const aliasSource = Array.isArray(raw.aliases)
    ? raw.aliases
    : (typeof raw.aliases === 'string' ? raw.aliases.split(/[，,、;；]/) : []);
  for (const item of aliasSource) {
    const alias = clip(item, MAX_ALIAS_CHARS);
    if (!alias) continue;
    const key = alias.toLowerCase();
    if (aliasKeys.has(key)) continue;
    aliasKeys.add(key);
    candidateAliases.push(alias);
    if (candidateAliases.length >= MAX_ALIASES_PER_MEMBER) break;
  }

  const explicitName = clip(raw.name, MAX_MEMBER_NAME_CHARS);
  const name = explicitName || personaName || candidateAliases[0] || DEFAULT_MEMBER_NAME;
  const aliases = candidateAliases.filter((alias) => alias.toLowerCase() !== name.toLowerCase()).slice(0, MAX_ALIASES_PER_MEMBER);

  const worldBookIds = [];
  const worldBookSeen = new Set();
  if (Array.isArray(raw.worldBookIds)) {
    for (const item of raw.worldBookIds) {
      const value = clip(item, 160);
      if (!value || worldBookSeen.has(value)) continue;
      worldBookSeen.add(value);
      worldBookIds.push(value);
      if (worldBookIds.length >= MAX_WORLDBOOKS_PER_MEMBER) break;
    }
  }

  const temperatureValue = finiteNumber(raw.temperature);
  const maxTokensValue = finiteNumber(raw.maxTokens);
  const rawColor = asText(raw.color).trim();
  // 自动识别成员：source=worldbook / autoDetected=true；旧成员缺省为 '' / false，行为不变。
  const autoDetected = boolOr(raw.autoDetected, false);
  const rawSource = asText(raw.source).trim().toLowerCase();
  const source = GROUP_MEMBER_SOURCES.includes(rawSource) ? rawSource : (autoDetected ? 'worldbook' : '');
  const avatar = asText(raw.avatar).trim();
  const rawAvatarStatus = asText(raw.avatarStatus).trim().toLowerCase();
  const avatarStatus = GROUP_AVATAR_STATUSES.includes(rawAvatarStatus)
    ? rawAvatarStatus
    : (avatar ? 'ready' : 'none');
  return {
    id,
    name,
    personaName,
    aliases,
    personaId,
    source,
    autoDetected,
    providerId: clip(raw.providerId, 160),
    model: clip(raw.model, 200),
    fallbackProviderId: clip(raw.fallbackProviderId, 160),
    fallbackModel: clip(raw.fallbackModel, 200),
    avatar,
    avatarFile: asText(raw.avatarFile).trim().slice(0, MAX_AVATAR_FILE_CHARS),
    avatarStatus,
    avatarPrompt: clip(raw.avatarPrompt, MAX_AVATAR_PROMPT_CHARS),
    avatarMeta: cloneSafeObject(raw.avatarMeta),
    profile: normalizeGroupProfile(raw.profile),
    color: /^#[0-9a-f]{3,8}$/i.test(rawColor) ? rawColor : colorFor(name),
    enabled: boolOr(raw.enabled, true),
    muted: boolOr(raw.muted, false),
    priority: numberInRange(raw.priority, 0, -100, 100),
    temperature: temperatureValue === null ? null : Math.min(2, Math.max(0, temperatureValue)),
    maxTokens: maxTokensValue === null || maxTokensValue <= 0 ? null : Math.min(200000, Math.max(1, Math.round(maxTokensValue))),
    presetId: clip(raw.presetId, 160),
    worldBookIds,
    joinedAt: timeOrNow(raw.joinedAt, isoNow()),
  };
}

/**
 * 归一化单条群消息。
 * - senderType 缺失时按 role / senderId 推断；
 * - meta / images 深拷贝并去掉 apiKey；
 * - 未知 status 回退 done（skipped 供 PASS 使用）；
 * - createdAt 缺失时保留空字符串（排序时视为最旧），创建/追加消息时会补当前时间。
 */
export function normalizeGroupMessage(raw, context = {}) {
  if (!isObject(raw)) return null;
  const members = Array.isArray(context?.members) ? context.members : [];
  const role = asText(raw.role).toLowerCase();
  let senderType = GROUP_SENDER_TYPES.includes(raw.senderType) ? raw.senderType : '';
  if (!senderType) {
    if (raw.senderId === 'user' || role === 'user' || role === 'human') senderType = 'user';
    else if (raw.senderId === 'system' || role === 'system' || raw.senderType === 'system') senderType = 'system';
    else senderType = 'bot';
  }
  const senderId = clip(raw.senderId, 160) || (senderType === 'user' ? 'user' : senderType === 'system' ? 'system' : '');
  const member = senderType === 'bot' && senderId ? members.find((item) => item?.id === senderId) : null;

  const mentions = [];
  const mentionSeen = new Set();
  if (Array.isArray(raw.mentions)) {
    for (const item of raw.mentions) {
      const mention = clip(item, 160);
      if (!mention || mentionSeen.has(mention)) continue;
      mentionSeen.add(mention);
      mentions.push(mention);
      if (mentions.length >= 200) break;
    }
  }

  return {
    id: clip(raw.id, 160) || newId('msg'),
    senderType,
    senderId,
    senderName: clip(raw.senderName, MAX_MEMBER_NAME_CHARS) || member?.name || (senderType === 'user' ? '群主' : senderType === 'system' ? '系统' : 'AI'),
    content: asText(raw.content),
    mentions,
    replyTo: clip(raw.replyTo, 160),
    images: Array.isArray(raw.images) ? cloneData(raw.images) : [],
    status: GROUP_MESSAGE_STATUSES.includes(raw.status) ? raw.status : 'done',
    error: asText(raw.error),
    turnIndex: nonNegInt(raw.turnIndex),
    requestId: clip(raw.requestId, 160),
    meta: isObject(raw.meta) ? cloneData(raw.meta) : {},
    createdAt: clip(raw.createdAt, 40),
  };
}

function normalizeUsage(raw) {
  const src = isObject(raw) ? raw : {};
  const out = {
    turns: nonNegInt(src.turns),
    promptTokens: nonNegInt(src.promptTokens),
    completionTokens: nonNegInt(src.completionTokens),
    estimatedCost: nonNegNumber(src.estimatedCost),
    byMember: {},
  };
  // 群聊小手机：私聊/密语用量细分字段（private*）原样保留；为 0 时不写入，兼容旧数据与测试。
  for (const key of ['privateTurns', 'privatePromptTokens', 'privateCompletionTokens', 'privateEstimatedCost']) {
    const value = nonNegNumber(src[key]);
    if (value > 0) out[key] = key === 'privateEstimatedCost' ? value : Math.floor(value);
  }
  // T39：保留估算字符数与“该方向 token 为估算”标记，重载后成本面板仍能标明来源。
  for (const key of ['estimatedPromptChars', 'estimatedCompletionChars']) {
    const value = nonNegNumber(src[key]);
    if (value > 0) out[key] = value;
  }
  if (src.promptTokensEstimated === true) out.promptTokensEstimated = true;
  if (src.completionTokensEstimated === true) out.completionTokensEstimated = true;
  if (isObject(src.byMember)) {
    for (const [key, row] of Object.entries(src.byMember)) {
      const memberId = clip(key, 160);
      if (!memberId || !isObject(row)) continue;
      const memberRow = {
        turns: nonNegInt(row.turns),
        promptTokens: nonNegInt(row.promptTokens),
        completionTokens: nonNegInt(row.completionTokens),
        cost: nonNegNumber(row.cost),
      };
      for (const subKey of ['privateTurns', 'privatePromptTokens', 'privateCompletionTokens', 'privateCost']) {
        const value = nonNegNumber(row[subKey]);
        if (value > 0) memberRow[subKey] = subKey === 'privateCost' ? value : Math.floor(value);
      }
      for (const subKey of ['estimatedPromptChars', 'estimatedCompletionChars']) {
        const value = nonNegNumber(row[subKey]);
        if (value > 0) memberRow[subKey] = value;
      }
      if (row.promptTokensEstimated === true) memberRow.promptTokensEstimated = true;
      if (row.completionTokensEstimated === true) memberRow.completionTokensEstimated = true;
      out.byMember[memberId] = memberRow;
    }
  }
  return out;
}

function isSummaryPlaceholder(message) {
  return message?.meta?.summaryPlaceholder === true;
}

function messageTime(message) {
  const parsed = Date.parse(asText(message?.createdAt));
  return Number.isFinite(parsed) ? parsed : 0;
}

function sortGroupMessages(messages) {
  return messages
    .map((message, index) => ({ message, index }))
    .sort((left, right) => messageTime(left.message) - messageTime(right.message) || left.index - right.index)
    .map((entry) => entry.message);
}

function createSummaryPlaceholder(omitted, createdAt, existingIds) {
  let placeholderId = SUMMARY_PLACEHOLDER_ID;
  if (existingIds.has(placeholderId)) placeholderId = newId('msg-summary');
  return normalizeGroupMessage({
    id: placeholderId,
    senderType: 'system',
    senderId: 'system',
    senderName: '系统',
    content: `${SUMMARY_PLACEHOLDER_PREFIX}${omitted} 条群消息已省略（摘要待补全）`,
    status: 'done',
    meta: { summaryPlaceholder: true, omitted },
    createdAt: asText(createdAt),
  });
}

/**
 * 截断最旧的群消息，并在最前面保留/合并一条摘要占位系统消息。
 * 占位消息也计入 maxMessages（即最终最多 1 条占位 + maxMessages-1 条真实消息）。
 */
export function trimGroupMessages(messages, maxMessages = MAX_GROUP_MESSAGES) {
  const limit = resolveLimit(maxMessages, MAX_GROUP_MESSAGES, 1, HARD_LIMITS.messages);
  const list = (Array.isArray(messages) ? messages : []).slice();
  if (list.length <= limit) return list;
  const keepCount = Math.max(0, limit - 1);
  let omitted = 0;
  let oldestCreatedAt = '';
  while (list.length > keepCount) {
    const dropped = list.shift();
    if (isSummaryPlaceholder(dropped)) {
      omitted += nonNegInt(dropped?.meta?.omitted);
    } else {
      omitted += 1;
    }
    if (!oldestCreatedAt) oldestCreatedAt = asText(dropped?.createdAt);
  }
  if (omitted <= 0) return list;
  const placeholder = createSummaryPlaceholder(omitted, oldestCreatedAt, new Set(list.map((item) => item?.id)));
  return [placeholder, ...list];
}

/** 成员共享同一张角色卡时返回该 personaId；成员各自绑定不同角色卡时返回 ''。 */
function inferSharedPersonaId(members) {
  const list = Array.isArray(members) ? members : [];
  // T38：从已有角色卡选择的成员（source=persona）各自独立，不推断为群共享角色卡。
  if (list.some((member) => member?.source === 'persona')) return '';
  const ids = new Set();
  for (const member of list) {
    const id = clip(member?.personaId, 160);
    if (id) ids.add(id);
  }
  return ids.size === 1 ? [...ids][0] : '';
}

/**
 * 解析 settings.singleRoleCard：
 * - 显式布尔值优先；
 * - 从已有角色卡选择的成员（source=persona）默认 false；
 * - 旧群缺失该字段时按成员角色卡分布推断：成员各自绑定不同角色卡 => false（保持旧多角色卡群可用）；
 *   共享同一张卡或没有角色卡 => true。
 */
function resolveSingleRoleCardFlag(rawSettings, members) {
  const src = isObject(rawSettings) ? rawSettings : {};
  if (Object.prototype.hasOwnProperty.call(src, 'singleRoleCard')
    && src.singleRoleCard !== undefined && src.singleRoleCard !== null && src.singleRoleCard !== '') {
    return boolOr(src.singleRoleCard, true);
  }
  const list = Array.isArray(members) ? members : [];
  if (list.some((member) => member?.source === 'persona')) return false;
  const ids = new Set();
  for (const member of list) {
    const id = clip(member?.personaId, 160);
    if (id) ids.add(id);
  }
  return ids.size <= 1;
}

/**
 * 归一化单个群。非法（非对象）输入返回 null。
 * 保留：id/name/avatar/owner='user'/personaId/members/messages/settings/summary/announcement/pinned/usage/时间。
 * 单张角色卡：群级 personaId 为全群共享角色卡 id；settings.singleRoleCard 新群默认 true，
 * 旧群缺失时按成员角色卡分布推断（成员各自不同角色卡 => false，保持旧多角色卡群兼容）。
 * 丢弃：未知字段、apiKey 等密钥、无 id 的旧成员/消息会补 id（不是丢弃）。
 */
export function normalizeGroupChat(raw, options = {}) {
  if (!isObject(raw)) return null;
  const opts = isObject(options) ? options : {};
  const maxMembers = resolveLimit(opts.maxMembers, MAX_GROUP_MEMBERS, 1, HARD_LIMITS.members);
  const maxMessages = resolveLimit(opts.maxMessages, MAX_GROUP_MESSAGES, 1, HARD_LIMITS.messages);
  const maxPinned = resolveLimit(opts.maxPinned, MAX_PINNED_MESSAGES, 0, HARD_LIMITS.pinned);
  const createdAt = timeOrNow(raw.createdAt, isoNow());

  const members = [];
  const memberSeen = new Set();
  if (Array.isArray(raw.members)) {
    for (const item of raw.members) {
      const member = normalizeGroupMember(item);
      if (!member || memberSeen.has(member.id)) continue;
      memberSeen.add(member.id);
      members.push(member);
      if (members.length >= maxMembers) break;
    }
  }

  const messages = [];
  const messageSeen = new Set();
  if (Array.isArray(raw.messages)) {
    for (const item of raw.messages) {
      const message = normalizeGroupMessage(item, { members });
      if (!message || messageSeen.has(message.id)) continue;
      messageSeen.add(message.id);
      messages.push(message);
    }
  }
  const sortedMessages = trimGroupMessages(sortGroupMessages(messages), maxMessages);

  const liveMessageIds = new Set(
    sortedMessages.filter((message) => !isSummaryPlaceholder(message)).map((message) => message.id),
  );
  const pinned = [];
  const pinnedSeen = new Set();
  if (Array.isArray(raw.pinned)) {
    for (const item of raw.pinned) {
      const messageId = clip(item, 160);
      if (!messageId || pinnedSeen.has(messageId) || !liveMessageIds.has(messageId)) continue;
      pinnedSeen.add(messageId);
      pinned.push(messageId);
    }
  }
  const finalPinned = maxPinned > 0 ? pinned.slice(-maxPinned) : [];

  const rawSettings = isObject(raw.settings) ? raw.settings : {};
  const settings = normalizeGroupSettings({
    ...rawSettings,
    singleRoleCard: resolveSingleRoleCardFlag(rawSettings, members),
  });
  // 旧单角色卡群可能只在成员上带 personaId：成员共享同一张卡时补到群级；多角色卡群保持 ''。
  const personaId = clip(raw.personaId, 160) || inferSharedPersonaId(members);

  return {
    id: clip(raw.id, 120) || newId('group'),
    name: clip(raw.name, MAX_GROUP_NAME_CHARS) || DEFAULT_GROUP_NAME,
    avatar: asText(raw.avatar).trim(),
    owner: 'user',
    personaId,
    members,
    messages: sortedMessages,
    settings,
    summary: asText(raw.summary).trim().slice(0, MAX_SUMMARY_CHARS),
    announcement: asText(raw.announcement).trim().slice(0, MAX_ANNOUNCEMENT_CHARS),
    pinned: finalPinned,
    usage: normalizeUsage(raw.usage),
    createdAt,
    updatedAt: timeOrNow(raw.updatedAt, createdAt),
  };
}

/**
 * 归一化群列表。旧 state 缺字段 / 非数组返回 []。
 * 丢弃非对象与重复 id（保留先出现者）；超过群数上限时保留数组末尾（较新）的群。
 */
export function normalizeGroupChats(raw, options = {}) {
  if (!Array.isArray(raw)) return [];
  const opts = isObject(options) ? options : {};
  const maxGroups = resolveLimit(opts.maxGroups, MAX_GROUP_CHATS, 1, HARD_LIMITS.groups);
  const groups = [];
  const seen = new Set();
  for (const item of raw) {
    const group = normalizeGroupChat(item, options);
    if (!group || seen.has(group.id)) continue;
    seen.add(group.id);
    groups.push(group);
  }
  return groups.length > maxGroups ? groups.slice(groups.length - maxGroups) : groups;
}

// ---------------------------------------------------------------------------
// 创建 helper
// ---------------------------------------------------------------------------

export function createGroupMember(input = {}) {
  return normalizeGroupMember(isObject(input) ? input : {});
}

export function createGroupMessage(input = {}) {
  const src = isObject(input) ? input : {};
  return normalizeGroupMessage({ ...src, createdAt: clip(src.createdAt, 40) || isoNow() });
}

export function createGroup(input = {}, options = {}) {
  const src = isObject(input) ? input : {};
  const now = isoNow();
  const createdAt = clip(src.createdAt, 40) || now;
  return normalizeGroupChat({
    id: clip(src.id, 120) || newId('group'),
    name: clip(src.name, MAX_GROUP_NAME_CHARS) || DEFAULT_CREATE_NAME,
    avatar: src.avatar,
    personaId: src.personaId,
    members: src.members,
    settings: src.settings,
    summary: src.summary,
    announcement: src.announcement,
    usage: src.usage,
    createdAt,
    updatedAt: clip(src.updatedAt, 40) || createdAt,
  }, options);
}

function touchGroup(group) {
  group.updatedAt = isoNow();
  return group;
}

// ---------------------------------------------------------------------------
// 自动识别世界书角色（单张角色卡建群）
// ---------------------------------------------------------------------------

const GENERIC_USER_ALIASES = Object.freeze(['你', '用户', '主角', 'user', 'you', 'player']);

function existingMemberTokens(existing) {
  const list = Array.isArray(existing)
    ? existing
    : (isObject(existing) && Array.isArray(existing.members) ? existing.members : (isObject(existing) ? [existing] : []));
  const tokens = new Set();
  for (const item of list) {
    if (typeof item === 'string') {
      const value = clip(item, MAX_MEMBER_NAME_CHARS);
      if (value) tokens.add(value.toLowerCase());
      continue;
    }
    if (!isObject(item)) continue;
    for (const value of [item.name, ...(Array.isArray(item.aliases) ? item.aliases : [])]) {
      const alias = clip(value, MAX_ALIAS_CHARS);
      if (alias) tokens.add(alias.toLowerCase());
    }
  }
  return tokens;
}

function detectedAliasesOf(appearance, name, { userName, personaName }) {
  const nameKey = name.toLowerCase();
  const userNameKey = userName ? userName.toLowerCase() : '';
  const personaKey = personaName ? personaName.toLowerCase() : '';
  const seen = new Set([nameKey]);
  const out = [];
  for (const raw of Array.isArray(appearance?.aliases) ? appearance.aliases : []) {
    const alias = clip(raw, MAX_ALIAS_CHARS);
    if (!alias) continue;
    const key = alias.toLowerCase();
    if (seen.has(key)) continue;
    // 「NPC｜角色名｜核心卡（完整）」这类长条目名不作为 @ 别名，只保留关键词里的称呼。
    if (/[｜|]/.test(alias)) continue;
    if (GENERIC_USER_ALIASES.includes(key)) continue;
    if (userNameKey && key === userNameKey) continue;
    if (personaKey && key === personaKey) continue;
    seen.add(key);
    out.push(alias);
    if (out.length >= MAX_ALIASES_PER_MEMBER) break;
  }
  return out;
}

/** 世界书条目展示名（与 imageAppearance 的角色名规则一致：NPC｜角色名｜… 取中间）。 */
function worldbookEntryCharacterName(entry) {
  const raw = asText(entry?.name).replace(/\s+/g, ' ').trim();
  const parts = raw.split(/[｜|]/).map((part) => part.trim()).filter(Boolean);
  if (parts.length >= 2) return parts[1];
  return raw || asText(Array.isArray(entry?.keywords) ? entry.keywords[0] : '').trim() || '角色';
}

function bookSourceOf(book) {
  return {
    id: clip(book?.id, 160),
    name: clip(book?.name, 120) || '未命名世界书',
  };
}

function personaExplicitBookIds(persona) {
  const ids = new Set();
  if (!isObject(persona)) return ids;
  for (const key of ['worldBookIds', 'worldbookIds', 'worldBooks', 'worldbooks']) {
    for (const item of Array.isArray(persona[key]) ? persona[key] : []) {
      const id = clip(item, 160);
      if (id) ids.add(id);
    }
  }
  for (const key of ['worldBookId', 'worldbookId']) {
    const id = clip(persona[key], 160);
    if (id) ids.add(id);
  }
  return ids;
}

/**
 * 找出与某张角色卡关联/自带的世界书（仅已启用）：
 * - 角色卡显式带有 worldBookId / worldBookIds 时按 id 关联；
 * - 世界书名称（如「角色名 · 世界书」）或描述（导入自角色卡「角色名」）包含角色名；
 * - 世界书条目名/角色名/关键词与角色卡同名（含普通世界书，不要求外观标签）。
 * 不修改入参；无关联返回 []。
 */
export function resolvePersonaWorldBooks(persona, worldBooks = []) {
  if (!isObject(persona)) return [];
  const books = (Array.isArray(worldBooks) ? worldBooks : []).filter((book) => book && book.enabled !== false);
  const explicitIds = personaExplicitBookIds(persona);
  const personaName = clip(persona.name, MAX_MEMBER_NAME_CHARS);
  const personaKey = personaName.toLowerCase();
  const compactPersona = personaKey.replace(/\s+/g, '');
  const out = [];
  for (const book of books) {
    const bookId = clip(book.id, 160);
    let linked = Boolean(bookId) && explicitIds.has(bookId);
    if (!linked && personaKey) {
      const bookName = asText(book.name).trim().toLowerCase();
      const compactBook = bookName.replace(/\s+/g, '');
      const bookDesc = asText(book.description).trim().toLowerCase();
      if (compactPersona && (
        compactBook === compactPersona
        || compactBook.startsWith(`${compactPersona}·`)
        || compactBook.endsWith(`·${compactPersona}`)
        || compactBook.includes(`${compactPersona}·世界书`)
      )) linked = true;
      if (!linked && bookDesc.includes(`角色卡「${personaKey}」`)) linked = true;
    }
    if (!linked && personaKey) {
      const entries = Array.isArray(book.entries) ? book.entries : [];
      linked = entries.some((entry) => {
        if (!entry || entry.enabled === false) return false;
        const entryName = worldbookEntryCharacterName(entry).toLowerCase();
        const rawName = asText(entry.name).trim().toLowerCase();
        if (entryName === personaKey || rawName === personaKey) return true;
        const keywords = Array.isArray(entry.keywords) ? entry.keywords : [];
        return keywords.some((keyword) => asText(keyword).trim().toLowerCase() === personaKey);
      });
    }
    if (linked) out.push(book);
  }
  return out;
}

/** 某张角色卡关联/自带世界书的 id 列表（仅已启用，按世界书顺序去重）。 */
export function resolvePersonaWorldBookIds(persona, worldBooks = []) {
  const ids = [];
  for (const book of resolvePersonaWorldBooks(persona, worldBooks)) {
    const id = clip(book.id, 160);
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * 解析自动识别扫描范围：
 * - scanAll=true 时返回全部已启用世界书；
 * - 否则只返回所选角色卡（personas 或 personaIds 对应角色卡）关联/自带的世界书；
 * - 没有选中角色卡或没有关联世界书时返回空数组（由界面提示用户选卡或显式勾选“扫描全部已启用世界书”）。
 */
export function resolveDetectionWorldBooks(input = {}) {
  const src = isObject(input) ? input : {};
  const enabledBooks = (Array.isArray(src.worldBooks) ? src.worldBooks : []).filter((book) => book && book.enabled !== false);
  if (boolOr(src.scanAll, false)) {
    return { books: enabledBooks, scanAll: true, totalEnabled: enabledBooks.length };
  }
  const allPersonas = Array.isArray(src.personas) ? src.personas : [];
  const selectedIds = (Array.isArray(src.personaIds) ? src.personaIds : [])
    .map((id) => clip(id, 160))
    .filter(Boolean);
  let scopePersonas = allPersonas;
  if (selectedIds.length) {
    const byId = new Map(allPersonas.filter(isObject).map((item) => [clip(item.id, 160), item]));
    scopePersonas = selectedIds.map((id) => byId.get(id)).filter(Boolean);
  }
  const books = [];
  const seen = new Set();
  for (const persona of scopePersonas) {
    for (const book of resolvePersonaWorldBooks(persona, enabledBooks)) {
      const key = clip(book.id, 160) || clip(book.name, 120);
      if (seen.has(key)) continue;
      seen.add(key);
      books.push(book);
    }
  }
  return { books, scanAll: false, totalEnabled: enabledBooks.length };
}

/**
 * 从已启用世界书自动识别可加入群聊的角色（单张角色卡/从世界书识别用）。
 *
 * 纯函数：不读 API Key、不访问网络、不修改入参、不写状态。
 * - 复用 collectCharacterAppearances(worldBooks, settings)，只取带外观标签的角色；
 * - 过滤 isUser（用户固定外观生成的 synthetic user）以及与 settings.userName 同名/同别名的条目；
 * - 过滤与 persona.name 同名的共享角色卡本身（GM/旁白卡不作为成员；传 persona: null 可关闭）；
 * - 传入 existing（现有成员数组/名称数组/群对象）时，已存在的角色不重复返回；
 * - 同名角色合并 aliases，appearanceTags 取第一个非空值，并合并来源世界书；
 * - 结果附带 worldBookIds 与 sources（[{id, name}]），供界面按世界书显示来源。
 *
 * @returns {Array<{name: string, aliases: string[], appearanceTags: string, worldBookIds: string[], sources: Array<{id: string, name: string}>}>}
 */
export function detectGroupCharacters(input = {}) {
  const src = isObject(input) ? input : {};
  const books = (Array.isArray(src.worldBooks) ? src.worldBooks : []).filter((book) => book && book.enabled !== false);
  const settings = isObject(src.settings) ? src.settings : {};
  const persona = isObject(src.persona) ? src.persona : null;
  const personaName = clip(persona?.name, MAX_MEMBER_NAME_CHARS);
  const userName = clip(settings.userName, MAX_MEMBER_NAME_CHARS);
  const userNameKey = userName.toLowerCase();
  const existing = existingMemberTokens(src.existing);
  const out = [];
  const byName = new Map();

  for (const book of books) {
    const source = bookSourceOf(book);
    const rawAppearances = collectCharacterAppearances([book], settings);
    for (const appearance of Array.isArray(rawAppearances) ? rawAppearances : []) {
      if (!appearance || appearance.isUser === true) continue;
      const name = clip(appearance.name, MAX_MEMBER_NAME_CHARS);
      if (!name) continue;
      const nameKey = name.toLowerCase();
      if (GENERIC_USER_ALIASES.includes(nameKey)) continue;
      const aliases = detectedAliasesOf(appearance, name, { userName, personaName });
      if (userNameKey && (nameKey === userNameKey || aliases.some((alias) => alias.toLowerCase() === userNameKey))) continue;
      // 共享角色卡本身（GM/旁白卡）不作为群成员。
      if (personaName && nameKey === personaName.toLowerCase()) continue;
      if (existing.has(nameKey) || aliases.some((alias) => existing.has(alias.toLowerCase()))) continue;

      const appearanceTags = clip(appearance.tags || appearance.moss || '', MAX_APPEARANCE_TAGS_CHARS);
      const duplicate = byName.get(nameKey);
      if (duplicate) {
        for (const alias of aliases) {
          if (duplicate.aliases.length >= MAX_ALIASES_PER_MEMBER) break;
          if (alias.toLowerCase() === nameKey) continue;
          if (!duplicate.aliases.some((item) => item.toLowerCase() === alias.toLowerCase())) duplicate.aliases.push(alias);
        }
        if (!duplicate.appearanceTags && appearanceTags) duplicate.appearanceTags = appearanceTags;
        if (source.id && !duplicate.worldBookIds.includes(source.id)) duplicate.worldBookIds.push(source.id);
        if (!duplicate.sources.some((item) => item.id === source.id && item.name === source.name)) duplicate.sources.push(source);
        continue;
      }
      const item = { name, aliases, appearanceTags, worldBookIds: source.id ? [source.id] : [], sources: [source] };
      byName.set(nameKey, item);
      out.push(item);
    }
  }
  return out;
}

/**
 * 按世界书分组返回自动识别结果：{ characters, groups }。
 * groups 按世界书首次出现顺序排列，characters 为角色名列表（同名跨书时在两本书下都列出）。
 */
export function detectGroupCharactersGrouped(input = {}) {
  const characters = detectGroupCharacters(input);
  const groups = [];
  const byBook = new Map();
  for (const character of characters) {
    for (const source of character.sources || []) {
      const key = source.id || source.name;
      let group = byBook.get(key);
      if (!group) {
        group = { id: source.id || '', name: source.name || '未命名世界书', characters: [] };
        byBook.set(key, group);
        groups.push(group);
      }
      if (!group.characters.includes(character.name)) group.characters.push(character.name);
    }
  }
  return { characters, groups };
}

/**
 * 由已有角色卡生成群成员输入（成员来源 persona）。
 * 不要求世界书/外观标签/共享角色卡；不修改入参；persona 非法返回 null。
 */
export function createPersonaMemberInput(persona, overrides = {}) {
  if (!isObject(persona)) return null;
  const personaId = clip(persona.id, 160);
  if (!personaId) return null;
  const extra = isObject(overrides) ? overrides : {};
  const personaName = clip(persona.name, MAX_MEMBER_NAME_CHARS) || DEFAULT_MEMBER_NAME;
  const name = clip(extra.name, MAX_MEMBER_NAME_CHARS) || personaName;
  const aliases = [];
  if (Array.isArray(extra.aliases)) {
    for (const item of extra.aliases) {
      const alias = clip(item, MAX_ALIAS_CHARS);
      if (!alias || aliases.some((existing) => existing.toLowerCase() === alias.toLowerCase())) continue;
      aliases.push(alias);
      if (aliases.length >= MAX_ALIASES_PER_MEMBER) break;
    }
  }
  const worldBookIds = [];
  if (Array.isArray(extra.worldBookIds)) {
    for (const item of extra.worldBookIds) {
      const id = clip(item, 160);
      if (!id || worldBookIds.includes(id)) continue;
      worldBookIds.push(id);
      if (worldBookIds.length >= MAX_WORLDBOOKS_PER_MEMBER) break;
    }
  }
  return {
    id: clip(extra.id, 120),
    name,
    personaName,
    personaId,
    providerId: clip(extra.providerId, 160),
    model: clip(extra.model, 200),
    fallbackProviderId: clip(extra.fallbackProviderId, 160),
    fallbackModel: clip(extra.fallbackModel, 200),
    enabled: extra.enabled !== false,
    muted: extra.muted === true,
    source: 'persona',
    autoDetected: false,
    aliases,
    worldBookIds,
    avatar: asText(extra.avatar ?? persona.avatar).trim(),
    color: asText(extra.color ?? persona.color).trim(),
    joinedAt: clip(extra.joinedAt, 40),
  };
}

/**
 * 保存前摘要：将创建/保存 N 位成员，每轮最多 X 条 AI 发言，使用 A / B / C 接口模型。
 * - 最多 AI 发言数取 maxConsecutiveBotTurns 与 maxTurnsPerBurst 的较小值（与 nextTurnBudget 一致）；
 * - 只统计已选且启用的成员；同一接口+模型去重；未绑定接口时明确提示；
 * - 纯函数，不修改入参。
 */
export function summarizeGroupDraft(members = [], options = {}) {
  const opts = isObject(options) ? options : {};
  const providers = Array.isArray(opts.providers) ? opts.providers : [];
  const settings = normalizeGroupSettings(isObject(opts.settings) ? opts.settings : {});
  const mode = opts.mode === 'edit' ? 'edit' : 'create';
  const list = (Array.isArray(members) ? members : [])
    .filter((member) => isObject(member) && member.selected !== false);
  const maxAiTurns = Math.min(settings.maxConsecutiveBotTurns, settings.maxTurnsPerBurst);
  const enabled = list.filter((member) => member.enabled !== false);
  const endpoints = [];
  const seen = new Set();
  for (const member of enabled) {
    const provider = providers.find((item) => item && item.id === member.providerId) || null;
    const providerName = clip(provider?.name, 80) || (member.providerId ? '已删除接口' : '未绑定接口');
    const model = clip(member.model, 200) || clip(provider?.model, 200) || '默认模型';
    const label = provider
      ? `${providerName} · ${model}`
      : `${providerName}${member.model ? ` · ${clip(member.model, 200)}` : ''}`;
    if (seen.has(label)) continue;
    seen.add(label);
    endpoints.push(label);
  }
  const shown = endpoints.slice(0, 3);
  let endpointText = '尚未绑定接口模型';
  if (shown.length) {
    endpointText = `使用 ${shown.join(' / ')}${endpoints.length > shown.length ? ` 等 ${endpoints.length} 种接口模型` : ''}`;
  } else if (list.length && !enabled.length) {
    endpointText = '所有成员均已停用';
  }
  const verb = mode === 'edit' ? '保存后保留' : '将创建';
  const text = `${verb} ${list.length} 位成员，每轮最多 ${maxAiTurns} 条 AI 发言，${endpointText}`;
  return { memberCount: list.length, maxAiTurns, endpoints, text };
}

// ---------------------------------------------------------------------------
// 群操作
// ---------------------------------------------------------------------------

export function updateGroup(group, patch = {}, options = {}) {
  const base = normalizeGroupChat(group, options);
  if (!base) return null;
  const src = definedEntries(patch);
  let changed = false;
  if (Object.prototype.hasOwnProperty.call(src, 'name')) {
    base.name = clip(src.name, MAX_GROUP_NAME_CHARS) || DEFAULT_GROUP_NAME;
    changed = true;
  }
  if (Object.prototype.hasOwnProperty.call(src, 'avatar')) {
    base.avatar = asText(src.avatar).trim();
    changed = true;
  }
  if (Object.prototype.hasOwnProperty.call(src, 'personaId')) {
    base.personaId = clip(src.personaId, 160);
    changed = true;
  }
  if (Object.prototype.hasOwnProperty.call(src, 'summary')) {
    base.summary = asText(src.summary).trim().slice(0, MAX_SUMMARY_CHARS);
    changed = true;
  }
  if (Object.prototype.hasOwnProperty.call(src, 'announcement')) {
    base.announcement = asText(src.announcement).trim().slice(0, MAX_ANNOUNCEMENT_CHARS);
    changed = true;
  }
  if (isObject(src.settings)) {
    base.settings = normalizeGroupSettings({ ...base.settings, ...src.settings });
    changed = true;
  }
  return changed ? touchGroup(base) : base;
}

/** 从群列表中移除指定群（groupId 也接受群对象），返回新数组，不修改入参。 */
export function deleteGroup(groupChats, groupId) {
  if (!Array.isArray(groupChats)) return [];
  const idValue = isObject(groupId) ? clip(groupId.id, 120) : clip(groupId, 120);
  return groupChats.filter((group) => !(isObject(group) && group.id === idValue));
}

// ---------------------------------------------------------------------------
// 成员操作
// ---------------------------------------------------------------------------

export function addMember(group, input, options = {}) {
  const base = normalizeGroupChat(group, options);
  if (!base) return null;
  const member = normalizeGroupMember(input);
  if (!member) return base;
  const maxMembers = resolveLimit(options.maxMembers, MAX_GROUP_MEMBERS, 1, HARD_LIMITS.members);
  if (base.members.length >= maxMembers) return base;
  if (base.members.some((item) => item.id === member.id)) member.id = newId('gm');
  base.members.push(member);
  return touchGroup(base);
}

export function removeMember(group, memberId, options = {}) {
  const base = normalizeGroupChat(group, options);
  if (!base) return null;
  const idValue = clip(memberId, 120);
  const index = base.members.findIndex((member) => member.id === idValue);
  if (index < 0) return base;
  base.members.splice(index, 1);
  return touchGroup(base);
}

export function updateMember(group, memberId, patch = {}, options = {}) {
  const base = normalizeGroupChat(group, options);
  if (!base) return null;
  const idValue = clip(memberId, 120);
  const index = base.members.findIndex((member) => member.id === idValue);
  if (index < 0) return base;
  const existing = base.members[index];
  const updated = normalizeGroupMember({
    ...existing,
    ...definedEntries(patch),
    id: existing.id,
    joinedAt: existing.joinedAt,
  });
  if (!updated) return base;
  base.members[index] = updated;
  return touchGroup(base);
}

export function setMemberMuted(group, memberId, muted = true, options = {}) {
  return updateMember(group, memberId, { muted: boolOr(muted, true) }, options);
}

export function setMemberEnabled(group, memberId, enabled = true, options = {}) {
  return updateMember(group, memberId, { enabled: boolOr(enabled, true) }, options);
}

/**
 * 重排成员。
 * - reorderMembers(group, memberIds, options)：memberIds 按新顺序排列；未列出的成员按原顺序追加；
 * - reorderMembers(group, fromIndex, toIndex, options)：把 fromIndex 移到 toIndex。
 */
export function reorderMembers(group, orderOrFrom, toOrOptions = undefined, maybeOptions = undefined) {
  const isOrder = Array.isArray(orderOrFrom);
  const options = isOrder ? (isObject(toOrOptions) ? toOrOptions : {}) : (isObject(maybeOptions) ? maybeOptions : {});
  const base = normalizeGroupChat(group, options);
  if (!base) return null;
  if (isOrder) {
    const byId = new Map(base.members.map((member) => [member.id, member]));
    const seen = new Set();
    const next = [];
    for (const item of orderOrFrom) {
      const idValue = clip(item, 120);
      if (!idValue || seen.has(idValue) || !byId.has(idValue)) continue;
      seen.add(idValue);
      next.push(byId.get(idValue));
    }
    if (!next.length) return base;
    for (const member of base.members) {
      if (!seen.has(member.id)) next.push(member);
    }
    base.members = next;
    return touchGroup(base);
  }
  if (!Number.isInteger(orderOrFrom) || !Number.isInteger(toOrOptions)) return base;
  const from = orderOrFrom;
  const to = toOrOptions;
  if (from < 0 || from >= base.members.length || to < 0 || to >= base.members.length || from === to) return base;
  const [moved] = base.members.splice(from, 1);
  base.members.splice(to, 0, moved);
  return touchGroup(base);
}

// ---------------------------------------------------------------------------
// 消息操作
// ---------------------------------------------------------------------------

const MESSAGE_PATCH_KEYS = Object.freeze(['content', 'mentions', 'replyTo', 'images', 'status', 'error', 'turnIndex', 'requestId', 'meta']);

export function appendMessage(group, input, options = {}) {
  const base = normalizeGroupChat(group, options);
  if (!base) return null;
  const src = isObject(input) ? input : null;
  if (!src) return base;
  const message = normalizeGroupMessage({
    ...src,
    createdAt: clip(src.createdAt, 40) || isoNow(),
  }, { members: base.members });
  if (!message) return base;
  if (base.messages.some((item) => item.id === message.id)) message.id = newId('msg');
  base.messages.push(message);
  const maxMessages = resolveLimit(options.maxMessages, MAX_GROUP_MESSAGES, 1, HARD_LIMITS.messages);
  base.messages = trimGroupMessages(sortGroupMessages(base.messages), maxMessages);
  const liveMessageIds = new Set(
    base.messages.filter((item) => !isSummaryPlaceholder(item)).map((item) => item.id),
  );
  base.pinned = base.pinned.filter((messageId) => liveMessageIds.has(messageId));
  return touchGroup(base);
}

export function updateMessage(group, messageId, patch = {}, options = {}) {
  const base = normalizeGroupChat(group, options);
  if (!base) return null;
  const idValue = clip(messageId, 160);
  const index = base.messages.findIndex((message) => message.id === idValue);
  if (index < 0) return base;
  const src = isObject(patch) ? patch : null;
  if (!src) return base;
  if (!MESSAGE_PATCH_KEYS.some((key) => Object.prototype.hasOwnProperty.call(src, key) && src[key] !== undefined)) return base;
  const existing = base.messages[index];
  const next = { ...existing };
  for (const key of MESSAGE_PATCH_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(src, key) || src[key] === undefined) continue;
    if (key === 'meta') {
      if (src.meta === null) next.meta = {};
      else if (isObject(src.meta)) next.meta = { ...existing.meta, ...src.meta };
      continue;
    }
    next[key] = src[key];
  }
  next.id = existing.id;
  next.createdAt = existing.createdAt;
  next.senderType = existing.senderType;
  next.senderId = existing.senderId;
  next.senderName = existing.senderName;
  base.messages[index] = normalizeGroupMessage(next, { members: base.members });
  return touchGroup(base);
}

export function markMessageStreaming(group, messageId, requestId = '', options = {}) {
  const patch = { status: 'streaming', error: '' };
  const rid = clip(requestId, 160);
  if (rid) patch.requestId = rid;
  return updateMessage(group, messageId, patch, options);
}

export function markMessageDone(group, messageId, patch = {}, options = {}) {
  return updateMessage(group, messageId, { ...(isObject(patch) ? patch : {}), status: 'done', error: '' }, options);
}

export function markMessageError(group, messageId, error = '', patch = {}, options = {}) {
  const errorText = error instanceof Error ? error.message : (error == null ? '' : String(error));
  return updateMessage(group, messageId, { ...(isObject(patch) ? patch : {}), status: 'error', error: errorText }, options);
}

export function markMessageStopped(group, messageId, patch = {}, options = {}) {
  return updateMessage(group, messageId, { ...(isObject(patch) ? patch : {}), status: 'stopped', error: '' }, options);
}

export function deleteMessage(group, messageId, options = {}) {
  const base = normalizeGroupChat(group, options);
  if (!base) return null;
  const idValue = clip(messageId, 160);
  const index = base.messages.findIndex((message) => message.id === idValue);
  if (index < 0) return base;
  base.messages.splice(index, 1);
  base.pinned = base.pinned.filter((pinnedId) => pinnedId !== idValue);
  return touchGroup(base);
}

export function clearMessages(group, options = {}) {
  const base = normalizeGroupChat(group, options);
  if (!base) return null;
  if (!base.messages.length && !base.pinned.length) return base;
  base.messages = [];
  base.pinned = [];
  return touchGroup(base);
}

export function setPinned(group, messageId, pinned = true, options = {}) {
  const base = normalizeGroupChat(group, options);
  if (!base) return null;
  const idValue = clip(messageId, 160);
  if (!idValue) return base;
  const target = base.messages.find((message) => message.id === idValue);
  if (!target || isSummaryPlaceholder(target)) return base;
  const wantPinned = boolOr(pinned, true);
  const index = base.pinned.indexOf(idValue);
  if (wantPinned) {
    if (index >= 0) return base;
    const maxPinned = resolveLimit(options.maxPinned, MAX_PINNED_MESSAGES, 0, HARD_LIMITS.pinned);
    if (maxPinned <= 0) return base;
    while (base.pinned.length >= maxPinned) base.pinned.shift();
    base.pinned.push(idValue);
    return touchGroup(base);
  }
  if (index < 0) return base;
  base.pinned.splice(index, 1);
  return touchGroup(base);
}

export function setAnnouncement(group, announcement = '', options = {}) {
  const base = normalizeGroupChat(group, options);
  if (!base) return null;
  const next = asText(announcement).trim().slice(0, MAX_ANNOUNCEMENT_CHARS);
  if (base.announcement === next) return base;
  base.announcement = next;
  return touchGroup(base);
}

// ---------------------------------------------------------------------------
// @ 解析
// ---------------------------------------------------------------------------

function memberAliasEntries(members) {
  const entries = [];
  const seen = new Set();
  const add = (alias, memberId) => {
    const value = clip(alias, 120);
    if (!value) return;
    const key = `${value.toLowerCase()}\u0000${memberId}`;
    if (seen.has(key)) return;
    seen.add(key);
    entries.push({ alias: value, memberId });
  };
  for (const member of Array.isArray(members) ? members : []) {
    if (!isObject(member)) continue;
    const memberId = clip(member.id, 160);
    if (!memberId) continue;
    add(member.id, memberId);
    add(member.name, memberId);
    // 自动识别成员共享同一张角色卡，personaName 可能是共享卡名（如 GM 卡），不能当作成员别名。
    if (member.source !== 'worldbook' && member.autoDetected !== true) {
      add(member.personaName, memberId);
      add(member.characterName, memberId);
    }
    if (Array.isArray(member.aliases)) {
      for (const alias of member.aliases) add(alias, memberId);
    }
  }
  // 长别名优先，避免 @秦书 抢先匹配 @示例角色。
  entries.sort((left, right) => right.alias.length - left.alias.length || left.alias.localeCompare(right.alias));
  return entries;
}

const ALL_MENTION_ALIASES = ['全体成员', 'all'];
const BEFORE_MENTION_RE = /[A-Za-z0-9._%+\-]/;
const AFTER_ASCII_MENTION_RE = /[A-Za-z0-9_-]/;

function isAsciiNameEdge(char) {
  return /[A-Za-z0-9_]/.test(char);
}

function boundaryAfterOk(text, index) {
  if (index >= text.length) return true;
  const previous = text[index - 1] || '';
  if (!isAsciiNameEdge(previous)) return true;
  return !AFTER_ASCII_MENTION_RE.test(text[index]);
}

/**
 * 解析 @ 提及。
 * - 支持成员 id、群名片、personaName（角色卡名）、aliases、@全体成员、@all；
 * - 邮箱（如 a@b.com）与不存在的 @ 不误判；@ 前面的邮箱本地部分会阻止匹配；
 * - 返回 { memberIds, all, text }：memberIds 为被显式 @ 的成员 id（去重），
 *   all 为是否 @全体成员 / @all，text 为去掉已识别 @ 提及、压缩空白后的文本。
 *   同一别名对应多个成员时全部返回；@全体成员 只设置 all，不展开 memberIds。
 */
export function parseMentions(text, members = []) {
  const source = asText(text);
  const aliases = memberAliasEntries(members);
  const allEntries = ALL_MENTION_ALIASES.map((alias) => ({ alias, all: true }));
  const candidates = [
    ...aliases.map((entry) => ({ ...entry, all: false })),
    ...allEntries,
  ].sort((left, right) => right.alias.length - left.alias.length);

  const memberIds = [];
  const memberSeen = new Set();
  let all = false;
  let output = '';
  let cursor = 0;
  let index = 0;
  while (index < source.length) {
    if (source[index] !== '@') {
      index += 1;
      continue;
    }
    const before = index > 0 ? source[index - 1] : '';
    if (before && BEFORE_MENTION_RE.test(before)) {
      index += 1;
      continue;
    }
    const rest = source.slice(index + 1);
    let matchedAlias = '';
    let matchedEnd = -1;
    for (const candidate of candidates) {
      if (!rest.toLowerCase().startsWith(candidate.alias.toLowerCase())) continue;
      const end = index + 1 + candidate.alias.length;
      const previous = candidate.alias[candidate.alias.length - 1] || '';
      if (isAsciiNameEdge(previous) && end < source.length && AFTER_ASCII_MENTION_RE.test(source[end])) continue;
      // @全体成员 / @all 后紧跟文字（如“@全体成员们”）不算全体提及，避免误判。
      if (candidate.all && end < source.length && /[A-Za-z0-9_\u3400-\u9fff]/.test(source[end])) continue;
      matchedAlias = candidate.alias.toLowerCase();
      matchedEnd = end;
      break;
    }
    if (!matchedAlias) {
      index += 1;
      continue;
    }
    output += source.slice(cursor, index);
    cursor = matchedEnd;
    index = matchedEnd;
    // 同一个别名可能对应多个成员（或成员别名恰好叫 all）：全部生效。
    for (const candidate of candidates) {
      if (candidate.alias.toLowerCase() !== matchedAlias) continue;
      if (candidate.all) {
        all = true;
      } else if (!memberSeen.has(candidate.memberId)) {
        memberSeen.add(candidate.memberId);
        memberIds.push(candidate.memberId);
      }
    }
  }
  output += source.slice(cursor);
  const cleaned = output
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .trim();
  return { memberIds, all, text: cleaned };
}

// ---------------------------------------------------------------------------
// 轮次预算与 PASS
// ---------------------------------------------------------------------------

/**
 * 本轮还能连续让 AI 发几条。
 * - 用户消息（trigger 为 user 消息 / 'user' / { senderType:'user' } / { reset:true }）重置计数；
 * - 否则从消息末尾向前数，直到遇到用户消息为止，其间机器人消息的数量即已用轮次；
 * - 返回 max(0, min(maxConsecutiveBotTurns, maxTurnsPerBurst) - 已用轮次)；
 * - trigger 对象可带 usedTurns（数字）覆盖历史扫描（例如 PASS 消息已被删除时由执行器显式传入）。
 */
export function nextTurnBudget(group, trigger = undefined) {
  if (!isObject(group)) return 0;
  const settings = normalizeGroupSettings(group.settings);
  const cap = Math.min(settings.maxConsecutiveBotTurns, settings.maxTurnsPerBurst);
  let used = null;

  if (isObject(trigger)) {
    const kind = trigger.senderType || trigger.type || trigger.kind || trigger.role || '';
    if (trigger.reset === true || kind === 'user' || kind === 'human') {
      used = 0;
    } else {
      const explicit = trigger.usedTurns ?? trigger.turnsUsed ?? trigger.used;
      if (explicit !== undefined && explicit !== null && explicit !== '') {
        const parsed = finiteNumber(explicit);
        if (parsed !== null) used = Math.max(0, Math.floor(parsed));
      }
    }
  } else if (typeof trigger === 'string') {
    if (trigger === 'user' || trigger === 'human' || trigger === 'reset') used = 0;
  }

  if (used === null) {
    const messages = Array.isArray(group.messages) ? group.messages : [];
    let count = 0;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (!isObject(message)) continue;
      if (message.senderType === 'user') break;
      if (message.senderType === 'bot') count += 1;
    }
    used = count;
  }
  return Math.max(0, cap - used);
}

/**
 * 识别 AI 的“不发言”文本：PASS、[pass]、（不发言）、跳过、沉默、skip/silent 等。
 * 只有整个回复（忽略空白、括号、引号、标点、Markdown 强调符号）都由这些词组成时才算 PASS，
 * 例如“PASS（不发言）”算，“我不想跳过这个话题”不算。
 */
export function isPassText(text) {
  if (typeof text !== 'string') return false;
  const normalized = text
    .toLowerCase()
    .replace(/[\s\u3000`*_~'"“”‘’「」『』（）()\[\]【】{}<>《》,，.。!！?？;；:：、…—\-]/g, '');
  if (!normalized) return false;
  return /^(?:pass|skip|skipped|silent|silence|不发言|跳过|沉默)+$/.test(normalized);
}

// ---------------------------------------------------------------------------
// 提示词/成本辅助
// ---------------------------------------------------------------------------

/** 群成员名单文本（按存储顺序；标记已停用/已静音；不包含接口密钥）。 */
export function buildGroupRoster(group) {
  const members = Array.isArray(group?.members) ? group.members : [];
  const lines = ['【群成员名单】'];
  if (!members.length) {
    lines.push('（暂无成员）');
    return lines.join('\n');
  }
  for (const member of members) {
    if (!isObject(member)) continue;
    const name = clip(member.name, MAX_MEMBER_NAME_CHARS) || DEFAULT_MEMBER_NAME;
    const tags = [];
    // 自动识别成员与全群共用角色卡，不把共享卡名当成个人角色卡展示。
    const isWorldbookMember = member.source === 'worldbook' || member.autoDetected === true;
    if (!isWorldbookMember && member.personaName && member.personaName !== name) tags.push(`角色卡：${member.personaName}`);
    if (member.enabled === false) tags.push('已停用');
    if (member.muted === true) tags.push('已静音');
    const suffix = tags.length ? `（${tags.join('；')}）` : '';
    const memberId = clip(member.id, 120);
    lines.push(`- ${name}${suffix}${memberId ? ` [${memberId}]` : ''}`);
  }
  return lines.join('\n');
}

/** 群当前上下文摘要文本：群名、成员、公告、前情提要。 */
export function buildGroupSummaryText(group) {
  const src = isObject(group) ? group : {};
  const members = Array.isArray(src.members) ? src.members : [];
  const names = members
    .filter((member) => isObject(member))
    .map((member) => clip(member.name, MAX_MEMBER_NAME_CHARS) || DEFAULT_MEMBER_NAME);
  const lines = [
    `群名：${clip(src.name, MAX_GROUP_NAME_CHARS) || DEFAULT_GROUP_NAME}`,
    `群成员：${names.length ? names.join('、') : '（暂无）'}`,
    `群公告：${asText(src.announcement).trim() || '（无）'}`,
    `前情提要：${asText(src.summary).trim() || '（无）'}`,
  ];
  return lines.join('\n');
}

/**
 * 粗略估算群聊用量（成本占位；G08 接入真实 usage 后可覆盖）。
 * - 接收群对象或消息数组；
 * - 每次机器人发言的 prompt 按“它之前所有消息”的 token 累加（近似每成员每次调用都携带历史）；
 * - 默认使用统一的中文/混合 token 估算（tokenEstimate.estimateTokens）；
 *   若显式传入 charsPerToken（旧口径兼容），则仍按字符数 / charsPerToken 向上取整；
 * - skipped（PASS）消息计一次调用与内容字符，但不进入后续上下文；
 * - 返回 { turns, promptTokens, completionTokens, totalTokens, estimatedCost, chars, byMember }；
 * - 默认单价为 0（estimatedCost=0）；options 可给 { promptPricePerMillion, completionPricePerMillion, charsPerToken }。
 */
export function estimateGroupUsage(input, options = {}) {
  const opts = isObject(options) ? options : {};
  const messages = Array.isArray(input)
    ? input
    : (isObject(input) && Array.isArray(input.messages) ? input.messages : []);
  const charsPerTokenRaw = finiteNumber(opts.charsPerToken);
  const explicitCharsPerToken = charsPerTokenRaw && charsPerTokenRaw > 0 ? charsPerTokenRaw : 0;
  const promptPrice = nonNegNumber(opts.promptPricePerMillion ?? opts.promptPerMillion);
  const completionPrice = nonNegNumber(opts.completionPricePerMillion ?? opts.completionPerMillion);
  const roundCost = (value) => Math.round(value * 1e6) / 1e6;

  let contextChars = 0;
  let contextTokens = 0;
  let promptChars = 0;
  let completionChars = 0;
  let turns = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  const byMember = new Map();

  for (const raw of messages) {
    if (!isObject(raw)) continue;
    const content = asText(raw.content);
    const length = content.length;
    if (isSummaryPlaceholder(raw)) continue;
    if (raw.senderType === 'user' || raw.senderType === 'system') {
      contextChars += length;
      contextTokens += estimateTokens(content);
      continue;
    }
    if (raw.senderType !== 'bot') continue;
    const callPromptTokens = explicitCharsPerToken
      ? Math.ceil(contextChars / explicitCharsPerToken)
      : contextTokens;
    const callCompletionTokens = explicitCharsPerToken
      ? Math.ceil(length / explicitCharsPerToken)
      : estimateTokens(content);
    turns += 1;
    promptChars += contextChars;
    completionChars += length;
    promptTokens += callPromptTokens;
    completionTokens += callCompletionTokens;
    const memberId = clip(raw.senderId, 160) || 'unknown';
    const row = byMember.get(memberId) || { turns: 0, promptTokens: 0, completionTokens: 0, cost: 0 };
    row.turns += 1;
    row.promptTokens += callPromptTokens;
    row.completionTokens += callCompletionTokens;
    byMember.set(memberId, row);
    if (raw.status !== 'skipped') {
      contextChars += length;
      contextTokens += estimateTokens(content);
    }
  }

  for (const row of byMember.values()) {
    row.cost = roundCost((row.promptTokens / 1e6) * promptPrice + (row.completionTokens / 1e6) * completionPrice);
  }
  const totalTokens = promptTokens + completionTokens;
  return {
    turns,
    promptTokens,
    completionTokens,
    totalTokens,
    estimatedCost: roundCost((promptTokens / 1e6) * promptPrice + (completionTokens / 1e6) * completionPrice),
    chars: { prompt: promptChars, completion: completionChars, total: promptChars + completionChars },
    byMember: Object.fromEntries(byMember),
  };
}
