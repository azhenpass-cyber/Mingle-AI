import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AtSign, Bot, ChevronDown, ChevronLeft, CircleAlert, Copy, Info, LoaderCircle, Lock, Megaphone, Pencil, Plus, RefreshCw,
  Send, Settings2, Square, Trash2, Users, X,
} from 'lucide-react';
import { Markdown } from './markdown.jsx';
import { useModalA11y } from './modalA11y.js';
import { confirmDialog } from './confirm.js';
import GroupChatModesPanel from './GroupChatModesPanel.jsx';
import GroupCostPanel from './GroupCostPanel.jsx';
import GroupMemberDrawer, { GroupImageLightbox } from './GroupMemberDrawer.jsx';
import { imageSrc } from './imageModel.js';
import { countMemberUnread, findWhisperThread } from './groupPrivate.js';
import {
  GroupAnnouncementPanel,
  GroupMemberActions,
  GroupMessageActions,
  GroupMentionBadge,
  GroupPinnedPanel,
  GroupReplyBar,
  GroupReplyQuote,
  GroupUnreadBadge,
} from './GroupChatInteractions.jsx';
import { effectiveBotTurnLimit, getRemainingBotTurns, getReplyModeLabel, normalizeReplyMode } from './groupModes.js';
import { describeGroupImageSettings } from './groupMedia.js';
import { clearGroupUsage } from './groupUsage.js';
import { chatErrorText, timeLabel } from './appCore.js';
import {
  GROUP_MEMBER_SOURCE_MODES, MAX_ANNOUNCEMENT_CHARS, MAX_GROUP_MEMBERS, MAX_GROUP_NAME_CHARS, MAX_MEMBER_NAME_CHARS,
  appendMessage, createGroup, createPersonaMemberInput, deleteGroup, detectGroupCharactersGrouped,
  markMessageStopped, normalizeGroupChat, parseMentions, resolveDetectionWorldBooks, resolvePersonaWorldBookIds,
  summarizeGroupDraft,
} from './groupChatCore.js';
import {
  deleteGroupMessage, getMessagePermissions, getUnreadState, isMessageMentioning, isPinnedMessage,
  kickMember, muteMember, patMember, recallGroupMessage, setPinnedMessage, unmuteMember,
  updateGroupAnnouncement, validateAnnouncement,
} from './groupQQ.js';

/**
 * G05 群聊 MVP 界面。
 *
 * 约定：
 * - 群数据只走 state.groupChats（G01），不碰单聊 sessions；所有修改通过 onChangeGroups 交回 App 保存。
 * - 发送/重试/停止优先走 App 传入的 runBurst / cancelBurst（G04 runGroupBurst / cancelGroupBurst）。
 *   未接入时消息仍会保存，但只提示“执行器尚未接入”，绝不伪造 AI 回复或调用真实接口。
 * - @ 解析、群/成员/消息修改都直接复用 src/groupChatCore.js，保证字段与 G01 一致。
 * - G07 的引用、公告、置顶、成员管理、删除/撤回、未读与拍一拍复用 src/groupQQ.js 纯逻辑，
 *   通过独立面板 GroupChatInteractions.jsx 接入；所有系统消息由 G07 生成，不重写 G06 设置面板。
 */

const STREAMING_STATUS = 'streaming';
const GROUP_READ_STORAGE_KEY = 'mingle:group-read:v1';
const MENTION_LIMIT = 9;
// T42：与单聊一致的长聊基础窗口（默认显示最近 120 条，可按 120 条逐步加载更早消息）。
const DEFAULT_GROUP_MESSAGE_WINDOW = 120;
const TYPING_START_EVENTS = new Set(['member-start', 'member_start', 'turn-start', 'turn_start', 'typing', 'member-typing', 'start']);
const TYPING_END_EVENTS = new Set(['member-done', 'member_done', 'turn-end', 'turn_end', 'member-error', 'member_error', 'member-skipped', 'member_stopped', 'member-stopped', 'burst-end', 'burst_end', 'done', 'error', 'stopped']);

function isoNow() {
  return new Date().toISOString();
}

function makeKey(prefix = 'row') {
  return `group-ui-${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function isStreamingMessage(message) {
  return message?.status === STREAMING_STATUS || message?.streaming === true;
}

function messageVisibleInList(message) {
  return Boolean(message) && message.status !== 'skipped' && message.hidden !== true;
}

function visibleMessagesOf(group) {
  return (Array.isArray(group?.messages) ? group.messages : []).filter(messageVisibleInList);
}

function isPreviewableMessage(message) {
  if (!message) return false;
  if (message.meta?.summaryPlaceholder === true) return false;
  const senderType = message.senderType || (message.senderId === 'system' ? 'system' : '');
  if (senderType === 'system' || message.senderId === 'system') return false;
  return true;
}

/**
 * T42：侧栏最后消息预览跳过系统消息（例行结束提示等）与 summaryPlaceholder，
 * 回退到最近一条 bot/user 内容；只有系统消息时返回 null。
 */
function lastVisibleMessageOf(group) {
  const list = visibleMessagesOf(group).filter(isPreviewableMessage);
  return list.length ? list[list.length - 1] : null;
}

function messagePreviewText(message) {
  if (!message) return '';
  if (isStreamingMessage(message)) return '正在输入…';
  const raw = String(message.content || '')
    .replace(/```img[\s\S]*?```/g, ' [图片] ')
    .replace(/```[\s\S]*?```/g, ' [代码] ')
    .replace(/[#>*`_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return message.status === 'error' ? '回复失败' : '';
  const senderType = message.senderType || '';
  if (senderType === 'system' || message.senderId === 'system') return raw;
  const name = message.senderName || (senderType === 'user' ? '你' : 'AI');
  return `${name}：${raw}`;
}

function groupPreviewText(group) {
  return messagePreviewText(lastVisibleMessageOf(group));
}

function groupActivityTime(group) {
  const last = lastVisibleMessageOf(group);
  return Date.parse(last?.createdAt || group?.updatedAt || group?.createdAt || '') || 0;
}

/**
 * G07 未读：复用 getUnreadState，但保留 G05 App 现有游标语义以不破坏侧栏显示：
 * - readMap[groupId] 仍是最后已读消息 id；
 * - 没有 marker 或 marker 已失效时仍返回 0（App 只在打开群时写入 marker）。
 * 返回 G07 的未读状态（含 mentionCount），供 GroupUnreadBadge 使用。
 */
function getGroupUnreadInfo(group, readMap) {
  const marker = readMap && typeof readMap === 'object' ? readMap[group?.id] : '';
  if (!marker || !Array.isArray(group?.messages)) return { count: 0, mentionCount: 0 };
  const index = group.messages.findIndex((message) => message?.id === marker);
  if (index < 0) return { count: 0, mentionCount: 0 };
  return getUnreadState(group, { readMap: { [group.id]: marker } });
}

/** 统计某群未读：保留 G05 的 marker 缺失/失效返回 0 的行为。 */
export function countGroupUnread(group, readMap) {
  return getGroupUnreadInfo(group, readMap).count;
}

export function loadGroupReadMap() {
  try {
    if (typeof localStorage === 'undefined') return {};
    const parsed = JSON.parse(localStorage.getItem(GROUP_READ_STORAGE_KEY) || '{}');
    const out = {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [groupId, marker] of Object.entries(parsed)) {
        if (typeof groupId === 'string' && groupId && typeof marker === 'string' && marker) out[groupId] = marker;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveGroupReadMap(map) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(GROUP_READ_STORAGE_KEY, JSON.stringify(map && typeof map === 'object' ? map : {}));
  } catch {
    /* 本地存储不可用时仅丢失未读游标，不影响群消息持久化 */
  }
}

function replaceGroupInList(groups, nextGroup) {
  if (!nextGroup?.id) return groups;
  let replaced = false;
  const next = groups.map((group) => {
    if (group.id !== nextGroup.id) return group;
    replaced = true;
    return nextGroup;
  });
  return replaced ? next : groups;
}

/**
 * 把 G04 onUpdate 回传的群合并进本地群：
 * - 消息（含流式状态）与 usage/updatedAt 以执行器为准；
 * - 群名、头像、成员、设置、公告、置顶、摘要、创建时间以本地最新为准，避免生成过程中编辑设置被旧快照覆盖。
 */
function applyRunnerGroup(currentGroups, incoming) {
  if (!Array.isArray(currentGroups) || !incoming || typeof incoming !== 'object' || !incoming.id) return currentGroups;
  let found = false;
  const next = currentGroups.map((group) => {
    if (group.id !== incoming.id) return group;
    found = true;
    return {
      ...group,
      ...incoming,
      name: group.name,
      avatar: group.avatar,
      owner: 'user',
      personaId: group.personaId,
      members: group.members,
      settings: group.settings,
      announcement: group.announcement,
      pinned: group.pinned,
      summary: group.summary,
      createdAt: group.createdAt,
      messages: Array.isArray(incoming.messages) ? incoming.messages : group.messages,
    };
  });
  return found ? next : currentGroups;
}

function stopStreamingMessages(group) {
  if (!group || !Array.isArray(group.messages) || !group.messages.some(isStreamingMessage)) return group;
  return group.messages.reduce((acc, message) => (isStreamingMessage(message) ? markMessageStopped(acc, message.id) : acc), group);
}

function typingFromEvent(event, fallbackGroupId) {
  if (!event || typeof event !== 'object') return undefined;
  const type = String(event.type || '');
  if (TYPING_START_EVENTS.has(type)) {
    return {
      groupId: String(event.groupId || fallbackGroupId || ''),
      memberId: String(event.memberId || event.senderId || ''),
      name: String(event.memberName || event.member?.name || event.name || ''),
    };
  }
  if (TYPING_END_EVENTS.has(type)) {
    return { groupId: String(event.groupId || fallbackGroupId || ''), memberId: '', name: '' };
  }
  return undefined;
}

/** 输入框 @ 自动补全的触发范围：邮箱本地部分里的 @ 不触发。 */
function detectMentionRange(value, caret) {
  const text = String(value ?? '');
  const pos = Math.max(0, Math.min(text.length, Number.isFinite(caret) ? caret : text.length));
  const before = text.slice(0, pos);
  const match = before.match(/@([^\s@]*)$/);
  if (!match) return null;
  const start = pos - match[0].length;
  if (start > 0 && /[A-Za-z0-9._%+-]/.test(before[start - 1])) return null;
  return { start, end: pos, query: match[1] || '' };
}

function Avatar({ name, avatar, color, size = 34, className = 'group-avatar' }) {
  const label = String(name || '?').trim().slice(0, 1) || '?';
  if (avatar) {
    return <span className={className} style={{ width: size, height: size }} aria-hidden="true"><img src={avatar} alt="" /></span>;
  }
  return <span className={className} style={{ width: size, height: size, background: color || '#337f74' }} aria-hidden="true">{label}</span>;
}

function GroupAvatar({ group, members, personaById, size = 34, className = 'group-avatar' }) {
  const list = Array.isArray(members) ? members : [];
  const pick = list.find((member) => member?.enabled !== false) || list[0];
  const persona = pick ? personaById?.get(pick.personaId) : null;
  const avatar = group?.avatar || pick?.avatar || persona?.avatar || '';
  const color = pick?.color || persona?.color || '#337f74';
  return <Avatar name={group?.name || '群聊'} avatar={avatar} color={color} size={size} className={className} />;
}

function MemberAvatar({ member, persona, size = 30, className = 'group-avatar group-member-avatar' }) {
  return (
    <Avatar
      name={member?.name || persona?.name}
      avatar={member?.avatar || persona?.avatar || ''}
      color={member?.color || persona?.color || '#337f74'}
      size={size}
      className={className}
    />
  );
}

/** 成员头像右上角的私聊/密语未读红点；没有未读时不渲染。 */
function UnreadDot({ count }) {
  const value = Number(count) || 0;
  if (value <= 0) return null;
  return (
    <span className="group-avatar-unread" aria-label={`${value} 条未读私聊`}>
      {value > 99 ? '99+' : value}
    </span>
  );
}

/** 侧边栏的群聊分组：入口、群列表（头像/群名/最后消息/未读）和“新建群聊”。 */
export function GroupSidebarSection({
  groups = [], personas = [], readMap = {}, activeGroupId = '', groupView = false,
  onOpenGroupList, onSelectGroup, onNewGroup,
}) {
  const personaById = useMemo(() => new Map((Array.isArray(personas) ? personas : []).map((persona) => [persona.id, persona])), [personas]);
  const sortedGroups = useMemo(() => {
    return [...(Array.isArray(groups) ? groups : [])].sort((left, right) => groupActivityTime(right) - groupActivityTime(left));
  }, [groups]);
  return (
    <section className="group-side-section" aria-label="群聊">
      <div className="group-side-head">
        <button
          type="button"
          className={`group-side-title ${groupView ? 'active' : ''}`}
          title="群聊"
          onClick={() => onOpenGroupList?.()}
        >
          <Users size={14} aria-hidden="true" />
          <span>群聊</span>
          <em>{sortedGroups.length}</em>
        </button>
        <button type="button" className="group-side-add" title="新建群聊" aria-label="新建群聊" onClick={() => onNewGroup?.()}>
          <Plus size={15} aria-hidden="true" />
        </button>
      </div>
      {sortedGroups.length > 0 ? (
        <div className="group-side-list">
          {sortedGroups.map((group) => {
            const last = lastVisibleMessageOf(group);
            const preview = messagePreviewText(last);
            const unreadInfo = getGroupUnreadInfo(group, readMap);
            const active = groupView && group.id === activeGroupId;
            return (
              <button
                key={group.id}
                type="button"
                className={`group-side-row ${active ? 'active' : ''}`}
                title={group.name || '未命名群聊'}
                aria-current={active ? 'true' : undefined}
                onClick={() => onSelectGroup?.(group.id)}
              >
                <GroupAvatar group={group} members={group.members} personaById={personaById} size={34} />
                <span className="group-side-copy">
                  <span className="group-side-name-line">
                    <b>{group.name || '未命名群聊'}</b>
                    {last?.createdAt ? <time>{timeLabel(last.createdAt)}</time> : null}
                  </span>
                  <span className="group-side-preview">{preview || (group.messages?.length ? '（空消息）' : '还没有消息')}</span>
                </span>
                {unreadInfo.count > 0 && (
                  <GroupUnreadBadge
                    count={unreadInfo.count}
                    mentionCount={unreadInfo.mentionCount}
                    className="group-side-unread"
                  />
                )}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="group-side-empty">
          <span>还没有群聊，和 AI 角色们开一个吧。</span>
          <button type="button" className="group-side-create" onClick={() => onNewGroup?.()}>新建群聊</button>
        </div>
      )}
    </section>
  );
}

function normalizeNameKey(value) {
  return String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * 按成员来源范围识别世界书角色（纯逻辑在 groupChatCore）：
 * - 默认只扫描所选角色卡（personas / personaIds）关联/自带的世界书；
 * - scanAll=true 时扫描全部已启用世界书；
 * - 返回 { scope, characters, groups }；groups 按世界书分组显示来源。
 */
function detectCharactersInScope({ worldBooks, settings, personas = [], personaIds = [], persona = null, scanAll = false }) {
  const scope = resolveDetectionWorldBooks({
    worldBooks: Array.isArray(worldBooks) ? worldBooks : [],
    personas: Array.isArray(personas) ? personas : [],
    personaIds: Array.isArray(personaIds) ? personaIds : [],
    scanAll: scanAll === true,
  });
  const grouped = detectGroupCharactersGrouped({
    persona,
    worldBooks: scope.books,
    settings: settings || {},
  });
  return {
    scope,
    characters: Array.isArray(grouped.characters) ? grouped.characters : [],
    groups: Array.isArray(grouped.groups) ? grouped.groups : [],
  };
}

const EDITOR_TABS = [
  { id: 'basic', label: '基础' },
  { id: 'interaction', label: '互动' },
  { id: 'advanced', label: '高级' },
  { id: 'cost', label: '成本' },
];

function rowFromMember(member, index = 0) {
  return {
    key: `member-${member?.id || `new-${index}`}`,
    id: member?.id || '',
    source: member || null,
    name: member?.name || member?.personaName || '',
    personaId: member?.personaId || '',
    personaName: member?.personaName || '',
    providerId: member?.providerId || '',
    model: member?.model || '',
    fallbackProviderId: member?.fallbackProviderId || '',
    fallbackModel: member?.fallbackModel || '',
    enabled: member?.enabled !== false,
    muted: member?.muted === true,
    selected: true,
    autoDetected: member?.autoDetected === true,
    detected: member?.autoDetected === true,
    expanded: false,
    aliases: Array.isArray(member?.aliases) ? member.aliases : [],
    worldBookIds: Array.isArray(member?.worldBookIds) ? member.worldBookIds : [],
    sources: [],
    avatar: member?.avatar || '',
    color: member?.color || '',
  };
}

/** 由已有角色卡生成成员配置行（来源 persona；不要求世界书/外观标签/共享角色卡）。 */
function personaRowFor(persona, { defaultProviderId = '', worldBooks = [] } = {}) {
  const base = createPersonaMemberInput(persona, {
    providerId: defaultProviderId,
    worldBookIds: resolvePersonaWorldBookIds(persona, worldBooks),
  });
  if (!base) return null;
  return {
    key: makeKey('member'),
    id: '',
    source: null,
    name: base.name,
    personaId: base.personaId,
    personaName: base.personaName,
    providerId: base.providerId,
    model: base.model,
    fallbackProviderId: base.fallbackProviderId,
    fallbackModel: base.fallbackModel,
    enabled: base.enabled,
    muted: base.muted,
    selected: true,
    autoDetected: false,
    detected: false,
    expanded: false,
    aliases: base.aliases,
    worldBookIds: base.worldBookIds,
    sources: [],
    avatar: base.avatar,
    color: base.color,
  };
}

function bindingFromRows(rows) {
  const map = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const key = normalizeNameKey(row?.name);
    if (key && !map.has(key)) map.set(key, row);
  }
  return map;
}

/**
 * 由自动识别结果生成编辑行。
 * - selectAll：默认不静默全选（false）；已有绑定的成员保留原选择；
 * - existingOnly：把已绑定但当前世界书未识别到的成员保留在列表里，避免编辑保存时被静默丢弃；
 * - binding：按角色名保留已绑定的接口、模型、备用接口、启用/静音状态和成员 id；
 * - 每行附带来源世界书（sources），供界面显示识别来源。
 */
function detectedRowsFor({
  personaId = '', detected = [], binding = new Map(), selectAll = false, existingOnly = false, defaultProviderId = '',
}) {
  const rows = [];
  const used = new Set();
  const list = (Array.isArray(detected) ? detected : []).slice(0, MAX_GROUP_MEMBERS);
  for (const character of list) {
    const key = normalizeNameKey(character.name);
    const previous = binding.get(key) || null;
    used.add(key);
    rows.push({
      key: previous?.key || makeKey('member'),
      id: previous?.id || '',
      source: previous?.source || null,
      name: character.name,
      personaId: personaId || '',
      personaName: '',
      providerId: previous ? previous.providerId : defaultProviderId,
      model: previous?.model || '',
      fallbackProviderId: previous?.fallbackProviderId || '',
      fallbackModel: previous?.fallbackModel || '',
      enabled: previous ? previous.enabled !== false : true,
      muted: previous ? previous.muted === true : false,
      selected: previous ? previous.selected !== false : selectAll === true,
      autoDetected: true,
      detected: true,
      expanded: false,
      aliases: Array.isArray(character.aliases) ? character.aliases : [],
      worldBookIds: Array.isArray(character.worldBookIds) ? character.worldBookIds : [],
      sources: Array.isArray(character.sources) ? character.sources : [],
      avatar: previous?.avatar || '',
      color: previous?.color || '',
    });
  }
  if (existingOnly) {
    for (const row of binding.values()) {
      const key = normalizeNameKey(row.name);
      if (!key || used.has(key)) continue;
      used.add(key);
      rows.push({
        ...row,
        personaId: personaId || row.personaId,
        selected: row.selected !== false,
        detected: false,
        expanded: false,
      });
    }
  }
  return rows;
}

/**
 * 编辑器初始状态：
 * - 新建群默认「从已有角色卡选择」，不默认第一张卡、不默认全选；
 * - 编辑旧单张共享卡/世界书自动识别群：保持 worldbook 来源，扫描全部已启用世界书并保留既有成员；
 * - 编辑旧多角色卡群：保持 persona 来源与原有成员/绑定，不强制迁移。
 */
function buildInitialEditorState({ mode, group, personas, worldBooks, settings, defaultProviderId }) {
  const personaList = Array.isArray(personas) ? personas : [];
  const personaById = new Map(personaList.map((persona) => [persona.id, persona]));
  if (mode === 'create') {
    return {
      memberSource: 'persona',
      sharedPersonaId: '',
      scanAllWorldBooks: false,
      rows: [],
      legacyMulti: false,
      detectNote: '',
    };
  }
  const members = Array.isArray(group?.members) ? group.members : [];
  const explicitPersonaId = String(group?.personaId || '');
  const memberPersonaIds = [...new Set(members.map((member) => member?.personaId).filter(Boolean))];
  const worldbookMembers = members.filter((member) => member?.autoDetected === true || member?.source === 'worldbook');
  const legacyMulti = !explicitPersonaId
    && memberPersonaIds.length > 1
    && !members.some((member) => member?.source === 'persona');
  let memberSource = 'persona';
  if (worldbookMembers.length) memberSource = 'worldbook';
  else if (memberPersonaIds.length > 1) memberSource = 'persona';
  else if (explicitPersonaId && memberPersonaIds.length === 1 && memberPersonaIds[0] !== explicitPersonaId) memberSource = 'persona';
  else if (explicitPersonaId && memberPersonaIds.length <= 1) memberSource = 'worldbook';
  else if (group?.settings?.singleRoleCard === true && memberPersonaIds.length <= 1) memberSource = 'worldbook';
  else if (!members.length && !explicitPersonaId) memberSource = 'persona';

  const binding = bindingFromRows(members.map((member, index) => rowFromMember(member, index)));
  if (memberSource === 'worldbook') {
    const sharedPersonaId = explicitPersonaId
      || (memberPersonaIds.length === 1 ? memberPersonaIds[0] : '');
    const sharedPersona = personaById.get(sharedPersonaId) || null;
    // 旧群兼容：原本从全部已启用世界书识别，编辑时默认仍扫描全部，已有成员继续保留。
    const scanAllWorldBooks = true;
    const detected = detectCharactersInScope({
      worldBooks,
      settings,
      persona: sharedPersona,
      personas: sharedPersona ? [sharedPersona] : [],
      scanAll: scanAllWorldBooks,
    }).characters;
    const rows = detectedRowsFor({
      personaId: sharedPersonaId,
      detected,
      binding,
      selectAll: false,
      existingOnly: true,
      defaultProviderId,
    });
    return {
      memberSource,
      sharedPersonaId,
      scanAllWorldBooks,
      rows,
      legacyMulti: false,
      detectNote: '',
    };
  }
  return {
    memberSource: 'persona',
    sharedPersonaId: explicitPersonaId,
    scanAllWorldBooks: false,
    rows: members
      .filter((member) => member && member.autoDetected !== true && member.source !== 'worldbook')
      .map((member, index) => rowFromMember(member, index)),
    legacyMulti,
    detectNote: '',
  };
}

function GroupEditorModal({
  mode, group, personas = [], providers = [], settings = {}, worldBooks = [],
  onClose, onSave, onDelete, onOpenCharacters, onOpenSettings,
  running = false, stopping = false, activeSpeakerName = '', remainingTurns = null, onStop,
  onGenerateAvatars, onResetUsage, onToast, initialTab = 'basic',
}) {
  const chatProviders = useMemo(() => (Array.isArray(providers) ? providers : []).filter((provider) => provider && provider.type === 'chat'), [providers]);
  const personaById = useMemo(() => new Map((Array.isArray(personas) ? personas : []).map((persona) => [persona.id, persona])), [personas]);
  const defaultProviderId = useMemo(() => {
    const active = chatProviders.find((provider) => provider.id === settings?.activeProviderId);
    return (active || chatProviders[0])?.id || '';
  }, [chatProviders, settings?.activeProviderId]);
  const groupMembers = useMemo(() => (Array.isArray(group?.members) ? group.members : []), [group]);
  const [initial] = useState(() => buildInitialEditorState({
    mode,
    group,
    personas,
    worldBooks,
    settings,
    defaultProviderId,
  }));
  const [tab, setTab] = useState(() => (
    mode === 'edit' && EDITOR_TABS.some((item) => item.id === initialTab) ? initialTab : 'basic'
  ));
  const [name, setName] = useState(() => (mode === 'edit' ? (group?.name || '') : ''));
  const [announcement, setAnnouncement] = useState(() => (mode === 'edit' ? (group?.announcement || '') : ''));
  const [memberSource, setMemberSource] = useState(initial.memberSource);
  const [sharedPersonaId, setSharedPersonaId] = useState(initial.sharedPersonaId);
  const [scanAllWorldBooks, setScanAllWorldBooks] = useState(initial.scanAllWorldBooks);
  const [rows, setRows] = useState(initial.rows);
  const legacyGroup = initial.legacyMulti;
  // G06：回复模式/互聊/连续上限/上下文条数/单条长度等设置；由 GroupChatModesPanel 返回完整归一设置。
  const [modeSettings, setModeSettings] = useState(() => (mode === 'edit' ? { ...(group?.settings || {}) } : {}));
  const [detectNote, setDetectNote] = useState(initial.detectNote || '');
  const [error, setError] = useState('');
  const [modelOptions, setModelOptions] = useState({});
  const [modelsLoading, setModelsLoading] = useState(false);
  const dialogRef = useRef(null);
  const nameRef = useRef(null);
  const aliveRef = useRef(true);
  useModalA11y({ onClose, containerRef: dialogRef, initialFocusRef: nameRef });

  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  const sharedPersona = sharedPersonaId ? personaById.get(sharedPersonaId) || null : null;
  const detection = useMemo(() => detectCharactersInScope({
    worldBooks,
    settings,
    persona: sharedPersona,
    personas: sharedPersona ? [sharedPersona] : [],
    scanAll: scanAllWorldBooks,
  }), [worldBooks, settings, personaById, sharedPersonaId, scanAllWorldBooks]);

  async function loadAllProviderModels() {
    const api = typeof window !== 'undefined' ? window.mingle : null;
    const next = {};
    if (!api?.listModels) return next;
    for (const provider of chatProviders) {
      if (!provider?.id) continue;
      try {
        const list = await api.listModels(provider);
        next[provider.id] = Array.isArray(list)
          ? [...new Set(list.map((item) => String(item || '').trim()).filter(Boolean))]
          : [];
      } catch {
        next[provider.id] = [];
      }
    }
    return next;
  }

  useEffect(() => {
    let cancelled = false;
    loadAllProviderModels().then((next) => {
      if (cancelled || !aliveRef.current) return;
      setModelOptions(next);
    });
    return () => { cancelled = true; };
  }, [chatProviders]);

  async function refreshModels() {
    if (modelsLoading || !chatProviders.length) return;
    setModelsLoading(true);
    const next = await loadAllProviderModels();
    if (!aliveRef.current) return;
    setModelOptions(next);
    setModelsLoading(false);
    setDetectNote('已刷新模型列表；也可以直接在模型框手动输入。');
  }

  const selectedRows = useMemo(() => rows.filter((row) => row.selected !== false), [rows]);
  const selectedCount = selectedRows.length;
  const allSelected = rows.length > 0 && rows.every((row) => row.selected !== false);
  const saveSummary = useMemo(() => summarizeGroupDraft(selectedRows, {
    settings: modeSettings,
    providers: chatProviders,
    mode,
  }), [selectedRows, modeSettings, chatProviders, mode]);
  const sharedCardOptions = useMemo(() => (Array.isArray(personas) ? personas : []).filter((persona) => {
    if (memberSource !== 'persona') return true;
    if (persona.id === sharedPersonaId) return true;
    // 群设定卡不会自动成为成员：已勾选为成员的角色卡不再出现在群设定卡候选中。
    return !rows.some((row) => row.personaId === persona.id && row.autoDetected !== true && row.selected !== false);
  }), [personas, memberSource, sharedPersonaId, rows]);

  function updateRow(key, patch) {
    setRows((list) => list.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }

  function toggleRow(key) {
    setError('');
    setRows((list) => list.map((row) => (row.key === key ? { ...row, selected: row.selected === false } : row)));
  }

  function toggleRowExpand(key) {
    setRows((list) => list.map((row) => (row.key === key ? { ...row, expanded: !row.expanded } : row)));
  }

  function toggleAll(checked) {
    setError('');
    setRows((list) => list.map((row) => ({ ...row, selected: checked })));
  }

  function changeProvider(row, providerId) {
    const oldProvider = chatProviders.find((provider) => provider.id === row.providerId);
    const customModel = String(row.model || '').trim() && String(row.model || '').trim() !== String(oldProvider?.model || '').trim();
    updateRow(row.key, { providerId, model: customModel ? row.model : '' });
  }

  function changeFallbackProvider(row, providerId) {
    const oldProvider = chatProviders.find((provider) => provider.id === row.fallbackProviderId);
    const customModel = String(row.fallbackModel || '').trim() && String(row.fallbackModel || '').trim() !== String(oldProvider?.model || '').trim();
    updateRow(row.key, { fallbackProviderId: providerId, fallbackModel: providerId && customModel ? row.fallbackModel : '' });
  }

  /** 复制上一位已选成员的接口/模型配置（含备用接口）。 */
  function copyPreviousRow(key) {
    setError('');
    setRows((list) => {
      const index = list.findIndex((row) => row.key === key);
      if (index <= 0) return list;
      let prevIndex = index - 1;
      while (prevIndex >= 0 && list[prevIndex].selected === false) prevIndex -= 1;
      if (prevIndex < 0) return list;
      const prev = list[prevIndex];
      const patch = {
        providerId: prev.providerId || '',
        model: prev.model || '',
        fallbackProviderId: prev.fallbackProviderId || '',
        fallbackModel: prev.fallbackModel || '',
      };
      return list.map((row) => (row.key === key ? { ...row, ...patch } : row));
    });
    setDetectNote('已复制上一位成员的接口/模型配置（含备用接口）。');
  }

  /** 把该成员的接口/模型配置（含备用接口）应用到所有已选成员。 */
  function applyRowToAll(key) {
    setError('');
    setRows((list) => {
      const source = list.find((row) => row.key === key);
      if (!source) return list;
      const patch = {
        providerId: source.providerId || '',
        model: source.model || '',
        fallbackProviderId: source.fallbackProviderId || '',
        fallbackModel: source.fallbackModel || '',
      };
      return list.map((row) => (row.selected === false ? row : { ...row, ...patch }));
    });
    setDetectNote('已把该成员的接口/模型配置（含备用接口）应用到所有已选成员。');
  }

  /** 从已有角色卡勾选/取消成员：保留已配置的接口/模型，取消勾选不会立即删除行。 */
  function togglePersonaMember(personaId, checked) {
    const persona = personaById.get(personaId);
    if (!persona) return;
    setError('');
    setDetectNote('');
    if (checked) {
      const existsSelected = rows.some((row) => row.personaId === personaId && row.autoDetected !== true && row.selected !== false);
      if (!existsSelected && selectedCount >= MAX_GROUP_MEMBERS) {
        setError(`一个群最多 ${MAX_GROUP_MEMBERS} 个 AI 成员。`);
        return;
      }
      if (sharedPersonaId === personaId) setSharedPersonaId('');
      setRows((list) => {
        const existingRow = list.find((row) => row.personaId === personaId && row.autoDetected !== true);
        if (existingRow) {
          return list.map((row) => (row.key === existingRow.key ? { ...row, selected: true } : row));
        }
        const nextRow = personaRowFor(persona, { defaultProviderId, worldBooks });
        return nextRow ? [...list, nextRow] : list;
      });
      return;
    }
    setRows((list) => list.map((row) => (row.personaId === personaId && row.autoDetected !== true ? { ...row, selected: false } : row)));
  }

  function rebuildWorldbookRows({ nextSharedPersonaId, nextScanAll, note = '' }) {
    const nextPersona = nextSharedPersonaId ? personaById.get(nextSharedPersonaId) || null : null;
    const result = detectCharactersInScope({
      worldBooks,
      settings,
      persona: nextPersona,
      personas: nextPersona ? [nextPersona] : [],
      scanAll: nextScanAll,
    });
    setRows((list) => {
      const binding = bindingFromRows(list);
      const retained = list.filter((row) => row.detected === false && row.selected !== false);
      const nextRows = detectedRowsFor({
        personaId: nextSharedPersonaId || '',
        detected: result.characters,
        binding,
        selectAll: false,
        existingOnly: false,
        defaultProviderId,
      });
      for (const row of retained) {
        const key = normalizeNameKey(row.name);
        if (!key || nextRows.some((item) => normalizeNameKey(item.name) === key)) continue;
        nextRows.push({ ...row, selected: true, detected: false, expanded: false });
      }
      return nextRows;
    });
    if (note) {
      setDetectNote(note);
      return;
    }
    if (!result.characters.length) {
      if (result.scope.scanAll) setDetectNote('没有从全部已启用的世界书里识别到带外观/资料的角色；可以手动从角色卡添加成员。');
      else if (result.scope.books.length) setDetectNote('没有从所选角色卡关联的世界书里识别到角色；可以勾选“扫描全部已启用世界书”，或手动从角色卡添加。');
      else setDetectNote('当前没有可扫描的世界书；请先选择群设定卡/主持卡，或勾选“扫描全部已启用世界书”。');
      return;
    }
    setDetectNote(`识别到 ${result.characters.length} 位角色${result.scope.scanAll ? '（已扫描全部已启用世界书）' : '（仅扫描所选角色卡关联的世界书）'}；新出现的角色默认不勾选，请按需选择。`);
  }

  /** 选择/取消群设定卡/主持卡（可选）：不会自动成为成员。 */
  function changeSharedPersona(nextPersonaId) {
    const value = String(nextPersonaId || '');
    setError('');
    setDetectNote('');
    setTab('basic');
    setSharedPersonaId(value);
    const nextPersona = value ? personaById.get(value) || null : null;
    if (memberSource === 'persona') {
      const wasMember = Boolean(value) && rows.some((row) => row.personaId === value && row.autoDetected !== true && row.selected !== false);
      if (wasMember) {
        setRows((list) => list.map((row) => (row.personaId === value && row.autoDetected !== true ? { ...row, selected: false } : row)));
        setDetectNote(`「${nextPersona?.name || '所选角色卡'}」已设为群设定卡/主持卡，不会自动成为成员，已从已选成员中移除。`);
      }
      return;
    }
    if (!value) {
      rebuildWorldbookRows({
        nextSharedPersonaId: '',
        nextScanAll: scanAllWorldBooks,
        note: scanAllWorldBooks
          ? '已取消群设定卡/主持卡；当前仍会扫描全部已启用的世界书。'
          : '已取消群设定卡/主持卡；默认不再限定扫描范围，请勾选“扫描全部已启用世界书”或重新选择群设定卡。',
      });
      return;
    }
    rebuildWorldbookRows({ nextSharedPersonaId: value, nextScanAll: scanAllWorldBooks });
  }

  /** 切换成员来源：persona=从已有角色卡选择（默认）；worldbook=从世界书自动识别。 */
  function changeMemberSource(nextSource) {
    if (!GROUP_MEMBER_SOURCE_MODES.includes(nextSource) || nextSource === memberSource) return;
    setError('');
    setDetectNote('');
    setTab('basic');
    setMemberSource(nextSource);
    if (nextSource === 'persona') {
      setRows((list) => list.filter((row) => row.detected !== true && row.autoDetected !== true));
      if (mode === 'edit') setDetectNote('已切换到「从已有角色卡选择」；保存后成员将按当前勾选更新。');
      return;
    }
    const nextPersona = sharedPersonaId ? personaById.get(sharedPersonaId) || null : null;
    const result = detectCharactersInScope({
      worldBooks,
      settings,
      persona: nextPersona,
      personas: nextPersona ? [nextPersona] : [],
      scanAll: scanAllWorldBooks,
    });
    setRows(detectedRowsFor({
      personaId: sharedPersonaId || '',
      detected: result.characters,
      binding: new Map(),
      selectAll: false,
      existingOnly: false,
      defaultProviderId,
    }));
    if (mode === 'edit') {
      setDetectNote('已切换到「从世界书自动识别」；保存后成员将按当前勾选更新，请确认要加入的成员。');
    } else if (result.characters.length) {
      setDetectNote(`识别到 ${result.characters.length} 位角色；请勾选要加入群聊的成员。`);
    } else if (!result.scope.scanAll && result.scope.books.length === 0) {
      setDetectNote(result.scope.totalEnabled
        ? '还没有可扫描的世界书：请先选择群设定卡/主持卡，或勾选“扫描全部已启用世界书”；也可以切回「从已有角色卡选择」。'
        : '还没有已启用的世界书；可以切回「从已有角色卡选择」直接选成员。');
    } else {
      setDetectNote('没有从已扫描的世界书里识别到角色；可以勾选“扫描全部已启用世界书”，或切回「从已有角色卡选择」手动添加。');
    }
  }

  function toggleScanAllWorldBooks(checked) {
    setError('');
    setScanAllWorldBooks(checked);
    if (memberSource !== 'worldbook') return;
    rebuildWorldbookRows({ nextSharedPersonaId: sharedPersonaId, nextScanAll: checked });
  }

  function handleSave() {
    const cleanName = String(name || '').trim();
    if (!cleanName) {
      setError('请填写群名。');
      setTab('basic');
      nameRef.current?.focus();
      return;
    }
    const sharedPersona = sharedPersonaId ? (personaById.get(sharedPersonaId) || null) : null;
    if (sharedPersonaId && !sharedPersona) {
      setError('所选群设定卡/主持卡已被删除，请重新选择或改为不指定。');
      setTab('basic');
      return;
    }
    const selectedRows = rows.filter((row) => row.selected !== false);
    if (selectedRows.length > MAX_GROUP_MEMBERS) {
      setError(`一个群最多 ${MAX_GROUP_MEMBERS} 个 AI 成员。`);
      setTab('basic');
      return;
    }
    if (mode === 'create' && selectedRows.length < 1) {
      setError(memberSource === 'worldbook'
        ? '至少勾选 1 位成员；如果没有识别到合适的角色，可以切换到「从已有角色卡选择」手动添加。'
        : '至少选择 1 位成员；可以勾选已有角色卡，或切换到「从世界书自动识别」。');
      setTab('basic');
      return;
    }
    const worldbookMode = memberSource === 'worldbook';
    const members = [];
    for (const row of selectedRows) {
      if (worldbookMode) {
        const cleanMemberName = String(row.name || '').trim().slice(0, MAX_MEMBER_NAME_CHARS);
        if (!cleanMemberName) {
          setError('有成员缺少角色名，请重新识别或取消勾选该成员。');
          setTab('basic');
          return;
        }
        const source = row.source || {};
        members.push({
          ...source,
          ...(row.id ? { id: row.id } : {}),
          name: cleanMemberName,
          // personaName 留空：共享角色卡是群的世界观/主持卡，不是成员身份，避免 @ 命中所有成员。
          personaName: '',
          personaId: sharedPersonaId || '',
          providerId: row.providerId || '',
          model: String(row.model || '').trim(),
          fallbackProviderId: row.fallbackProviderId || '',
          fallbackModel: String(row.fallbackModel || '').trim(),
          enabled: row.enabled !== false,
          muted: row.muted === true,
          source: 'worldbook',
          autoDetected: true,
          aliases: Array.isArray(row.aliases) ? row.aliases : [],
          worldBookIds: Array.isArray(row.worldBookIds) ? row.worldBookIds : (Array.isArray(source.worldBookIds) ? source.worldBookIds : []),
          avatar: source.avatar || row.avatar || '',
          color: row.color || source.color || '',
        });
      } else {
        const rowPersona = personaById.get(row.personaId) || null;
        if (!row.personaId || !rowPersona) {
          setError('有成员的角色卡已被删除，请重新选择角色卡或取消勾选该成员。');
          setTab('basic');
          return;
        }
        const source = row.source || {};
        members.push({
          ...source,
          ...(row.id ? { id: row.id } : {}),
          name: String(row.name || '').trim().slice(0, MAX_MEMBER_NAME_CHARS) || rowPersona.name || '成员',
          personaName: rowPersona.name || row.personaName || source.personaName || '',
          personaId: row.personaId,
          providerId: row.providerId || '',
          model: String(row.model || '').trim(),
          fallbackProviderId: row.fallbackProviderId || '',
          fallbackModel: String(row.fallbackModel || '').trim(),
          enabled: row.enabled !== false,
          muted: row.muted === true,
          source: 'persona',
          autoDetected: false,
          aliases: Array.isArray(row.aliases) ? row.aliases : (Array.isArray(source.aliases) ? source.aliases : []),
          worldBookIds: Array.isArray(row.worldBookIds) ? row.worldBookIds : (Array.isArray(source.worldBookIds) ? source.worldBookIds : []),
          avatar: row.avatar || source.avatar || rowPersona.avatar || '',
          color: row.color || rowPersona.color || source.color || '',
        });
      }
    }
    setError('');
    const nextSettings = { ...(modeSettings || {}) };
    nextSettings.singleRoleCard = worldbookMode;
    // 群设定卡：persona 模式下如果恰好也是成员之一，则不绑定群级共享卡，避免被提示词当成共享 GM 卡。
    const effectiveSharedPersonaId = worldbookMode
      ? (sharedPersonaId || '')
      : ((sharedPersonaId && !members.some((member) => member.personaId === sharedPersonaId)) ? sharedPersonaId : '');
    onSave({
      mode,
      groupId: group?.id || '',
      name: cleanName,
      announcement: String(announcement || '').trim(),
      members,
      settings: nextSettings,
      personaId: effectiveSharedPersonaId,
      singleRoleCard: worldbookMode,
      memberSource,
    });
  }

  return (
    <div className="modal-backdrop group-editor-backdrop">
      <section className="group-editor-dialog" role="dialog" aria-modal="true" aria-labelledby="group-editor-title" tabIndex={-1} ref={dialogRef}>
        <header className="group-editor-head">
          <div>
            <h2 id="group-editor-title">{mode === 'create' ? '新建群聊' : '群聊设置'}</h2>
            <p>先选成员：可直接选已有角色卡，也可让软件从世界书识别；每个成员可以绑定不同的接口和模型，群成员不能是真人。</p>
          </div>
          <button type="button" className="group-icon-btn" title="关闭" aria-label="关闭" onClick={onClose}><X size={16} aria-hidden="true" /></button>
        </header>
        <div className="group-editor-tabs" role="tablist" aria-label="群设置分类">
          {EDITOR_TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`group-editor-tab-${item.id}`}
              aria-selected={tab === item.id}
              aria-controls={`group-editor-panel-${item.id}`}
              className={`group-editor-tab${tab === item.id ? ' is-active' : ''}`}
              onClick={() => setTab(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div
          className="group-editor-body"
          role="tabpanel"
          id={`group-editor-panel-${tab}`}
          aria-labelledby={`group-editor-tab-${tab}`}
        >
          {error && <div className="group-editor-error" role="alert">{error}</div>}

          {tab === 'basic' && (
            <>
              <section className="group-editor-section">
                <div className="group-editor-section-title">基本信息</div>
                <label className="group-field">
                  <span>群名<em>*</em></span>
                  <input
                    ref={nameRef}
                    value={name}
                    maxLength={MAX_GROUP_NAME_CHARS}
                    placeholder="例如：星澄学园·宿舍夜谈"
                    onChange={(event) => { setName(event.target.value); if (error) setError(''); }}
                  />
                </label>
                <label className="group-field">
                  <span>群公告（可选）</span>
                  <textarea
                    value={announcement}
                    maxLength={MAX_ANNOUNCEMENT_CHARS}
                    rows={3}
                    placeholder="群规、世界观总则、当前剧情背景等；以后可在聊天页顶部「群公告」查看。"
                    onChange={(event) => setAnnouncement(event.target.value)}
                  />
                  <small>{announcement.length} / {MAX_ANNOUNCEMENT_CHARS}</small>
                </label>
              </section>

              <section className="group-editor-section">
                <div className="group-editor-section-title">
                  <Users size={14} aria-hidden="true" />
                  <b>成员</b>
                  <span>{memberSource === 'worldbook' ? `世界书识别 ${detection.characters.length} 位` : `已选 ${selectedCount} 位`}</span>
                </div>
                <div className="group-source-switch" role="radiogroup" aria-label="成员来源">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={memberSource === 'persona'}
                    className={`group-source-option${memberSource === 'persona' ? ' is-active' : ''}`}
                    onClick={() => changeMemberSource('persona')}
                  >
                    <b>从已有角色卡选择</b>
                    <small>直接勾选角色中心里已有的角色卡；不要求世界书、外观标签或共享角色卡。</small>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={memberSource === 'worldbook'}
                    className={`group-source-option${memberSource === 'worldbook' ? ' is-active' : ''}`}
                    onClick={() => changeMemberSource('worldbook')}
                  >
                    <b>从世界书自动识别</b>
                    <small>保留自动识别能力：从角色卡关联的世界书或全部已启用世界书中识别角色。</small>
                  </button>
                </div>
                {personas.length > 0 ? (
                  <label className="group-field group-rolecard-field">
                    <span>群设定卡/主持卡（可选）</span>
                    <select
                      value={sharedPersonaId}
                      onChange={(event) => changeSharedPersona(event.target.value)}
                    >
                      <option value="">不指定（不影响成员选择）</option>
                      {sharedPersonaId && !personaById.has(sharedPersonaId) ? (
                        <option value={sharedPersonaId}>角色卡已删除</option>
                      ) : null}
                      {sharedCardOptions.map((persona) => (
                        <option key={persona.id} value={persona.id}>{persona.name || '未命名角色'}</option>
                      ))}
                    </select>
                    <small>
                      {memberSource === 'worldbook'
                        ? '只作为群世界观/设定参考，不会自动成为成员；自动识别时会排除这张卡本身，并默认只扫描它关联/自带的世界书。'
                        : '只作为群世界观/设定参考，不会自动成为成员；成员在下方单独勾选。'}
                    </small>
                  </label>
                ) : null}

                {memberSource === 'persona' ? (
                  <>
                    {detectNote ? <p className="group-detect-note" role="status">{detectNote}</p> : null}
                    {legacyGroup ? <p className="group-detect-note">这是旧版多角色卡群：成员各自绑定角色卡；保存后会保持当前成员与绑定配置。</p> : null}
                    {!personas.length ? (
                      <div className="group-editor-empty">
                        <span className="group-editor-empty-icon"><Bot size={22} aria-hidden="true" /></span>
                        <b>还没有角色卡</b>
                        <span>先选成员：可直接选已有角色卡，也可让软件从世界书识别。还没有角色卡时，可以先从世界书识别，或去「角色中心」新建/导入角色卡。</span>
                        <div className="group-editor-empty-actions">
                          <button type="button" className="group-secondary-btn" onClick={() => onOpenCharacters?.()}>去角色中心</button>
                          <button type="button" className="group-secondary-btn" onClick={() => changeMemberSource('worldbook')}>从世界书识别</button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="group-persona-picker" role="group" aria-label="从已有角色卡选择成员">
                          {personas.map((persona) => {
                            const picked = rows.some((row) => row.personaId === persona.id && row.autoDetected !== true && row.selected !== false);
                            const preview = String(persona.description || '').replace(/\s+/g, ' ').trim();
                            return (
                              <label className={`group-persona-pick${picked ? ' is-checked' : ''}`} key={persona.id} title={persona.name || '未命名角色'}>
                                <input
                                  type="checkbox"
                                  checked={picked}
                                  onChange={(event) => togglePersonaMember(persona.id, event.target.checked)}
                                />
                                <MemberAvatar member={{ name: persona.name, avatar: persona.avatar, color: persona.color }} persona={persona} size={26} />
                                <span className="group-persona-pick-copy">
                                  <b>{persona.name || '未命名角色'}</b>
                                  <small>{persona.category || '角色卡'}{preview ? ` · ${preview.slice(0, 24)}` : ''}</small>
                                </span>
                              </label>
                            );
                          })}
                        </div>
                        {rows.some((row) => row.selected !== false && !personaById.has(row.personaId)) ? (
                          <p className="group-editor-note">有成员的角色卡已被删除，请取消勾选该成员或重新选择角色卡。</p>
                        ) : null}
                        {rows.length === 0 ? (
                          <div className="group-editor-empty">
                            <b>先选成员</b>
                            <span>可直接勾选上方已有角色卡加入群聊；也可以让软件从世界书识别角色。</span>
                            <button type="button" className="group-secondary-btn" onClick={() => changeMemberSource('worldbook')}>让软件从世界书识别</button>
                          </div>
                        ) : null}
                      </>
                    )}
                  </>
                ) : (
                  <>
                    <div className="group-detect-scope">
                      <label className="group-editor-check group-scan-all">
                        <input
                          type="checkbox"
                          checked={scanAllWorldBooks}
                          disabled={detection.scope.totalEnabled === 0}
                          onChange={(event) => toggleScanAllWorldBooks(event.target.checked)}
                        />
                        扫描全部已启用世界书（{detection.scope.totalEnabled} 本）
                      </label>
                      <p className="group-editor-hint">
                        {detection.scope.scanAll
                          ? `正在扫描全部已启用的世界书（${detection.scope.books.length} 本）。`
                          : (detection.scope.books.length
                            ? `默认只扫描所选角色卡关联/自带的世界书：${detection.scope.books.map((book) => book.name || '未命名世界书').join('、')}。`
                            : '默认只扫描所选角色卡关联/自带的世界书；当前没有找到关联世界书。请在上方选择群设定卡/主持卡，或勾选「扫描全部已启用世界书」。')}
                        {!sharedPersonaId ? ' 不选群设定卡/主持卡也可以创建；选中一张可作为世界观背景并限定默认扫描范围。' : ''}
                      </p>
                    </div>
                    {detection.groups.length > 0 ? (
                      <div className="group-detect-groups" aria-label="识别来源">
                        <span className="group-detect-groups-title">识别来源（按世界书分组）</span>
                        {detection.groups.map((group) => (
                          <div className="group-detect-group" key={`${group.id || group.name}`}>
                            <b>{group.name || '未命名世界书'}</b>
                            <span>{group.characters.join('、') || '无角色'}</span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                    {detectNote ? <p className="group-detect-note" role="status">{detectNote}</p> : null}
                    {detection.characters.length > MAX_GROUP_MEMBERS ? (
                      <p className="group-detect-note">识别到 {detection.characters.length} 位角色，最多显示前 {MAX_GROUP_MEMBERS} 位。</p>
                    ) : null}
                    {rows.length === 0 ? (
                      <div className="group-editor-empty">
                        <span className="group-editor-empty-icon"><Bot size={22} aria-hidden="true" /></span>
                        <b>
                          {detection.scope.totalEnabled === 0
                            ? '还没有已启用的世界书'
                            : (!scanAllWorldBooks && detection.scope.books.length === 0 ? '还没有选择扫描范围' : '没有识别到角色')}
                        </b>
                        <span>
                          {detection.scope.totalEnabled === 0
                            ? '还没有已启用的世界书。先选成员：可直接选已有角色卡，也可让软件从世界书识别；也可以先到世界书启用/导入角色资料。'
                            : (!scanAllWorldBooks && detection.scope.books.length === 0
                              ? '请先在上方选择群设定卡/主持卡，或勾选「扫描全部已启用世界书」；也可以直接手动从角色卡添加成员。'
                              : '没有从已扫描的世界书里识别到带外观/资料的角色。可以勾选「扫描全部已启用世界书」，或手动从角色卡添加成员。')}
                        </span>
                        <div className="group-editor-empty-actions">
                          <button type="button" className="group-secondary-btn" onClick={() => changeMemberSource('persona')}>手动从角色卡添加</button>
                          {!personas.length ? <button type="button" className="group-secondary-btn" onClick={() => onOpenCharacters?.()}>去角色中心</button> : null}
                          <button type="button" className="group-secondary-btn" onClick={() => onOpenSettings?.('worldbooks')}>去世界书</button>
                        </div>
                      </div>
                    ) : null}
                  </>
                )}

                {rows.length > 0 ? (
                  <>
                    <div className="group-member-edit-toolbar">
                      {memberSource === 'worldbook' ? (
                        <label className="group-editor-check group-select-all">
                          <input type="checkbox" checked={allSelected} onChange={(event) => toggleAll(event.target.checked)} />
                          全选
                        </label>
                      ) : null}
                      <span>已选 {selectedCount} / {MAX_GROUP_MEMBERS}</span>
                      <button
                        type="button"
                        className="group-link-btn group-model-refresh-btn"
                        title="重新获取各聊天接口的模型列表"
                        onClick={refreshModels}
                        disabled={modelsLoading || !chatProviders.length}
                      >
                        <RefreshCw size={12} className={modelsLoading ? 'spin' : ''} aria-hidden="true" />
                        {modelsLoading ? '正在获取模型列表…' : '刷新模型列表'}
                      </button>
                      <small>不勾选的成员不会加入群聊；模型可从列表选择或直接手动输入；展开「更多设置」可配置备用接口、复制上一成员配置或应用到所有成员。</small>
                    </div>
                    <div className="group-member-edit-list">
                      {rows.map((row, rowIndex) => {
                        const persona = personaById.get(row.personaId) || null;
                        const provider = chatProviders.find((item) => item.id === row.providerId) || null;
                        const fallbackProvider = chatProviders.find((item) => item.id === row.fallbackProviderId) || null;
                        const providerMissing = Boolean(row.providerId) && !provider;
                        const fallbackMissing = Boolean(row.fallbackProviderId) && !fallbackProvider;
                        const selected = row.selected !== false;
                        const displayName = String(row.name || '').trim() || persona?.name || '未命名角色';
                        const primaryModels = row.providerId ? (modelOptions[row.providerId] || []) : [];
                        const fallbackModels = row.fallbackProviderId ? (modelOptions[row.fallbackProviderId] || []) : [];
                        const modelListId = `group-model-options-${String(row.key).replace(/[^a-zA-Z0-9_-]/g, '-')}`;
                        const fallbackListId = `${modelListId}-fallback`;
                        const hasPrevious = rows.slice(0, rowIndex).some((item) => item.selected !== false);
                        return (
                          <div className={`group-member-edit${selected ? '' : ' is-off'}`} key={row.key}>
                            <div className="group-member-edit-head">
                              <label className="group-member-pick" title={selected ? '取消勾选' : '勾选加入群聊'}>
                                <input
                                  type="checkbox"
                                  checked={selected}
                                  aria-label={`${selected ? '取消勾选' : '勾选'} ${displayName}`}
                                  onChange={() => toggleRow(row.key)}
                                />
                              </label>
                              <MemberAvatar member={{ name: displayName, color: row.color, avatar: row.avatar }} persona={persona} size={26} />
                              <span className="group-member-edit-name">
                                <b>{displayName}</b>
                                {memberSource === 'worldbook' ? (
                                  <>
                                    <em className="group-member-edit-tag">自动识别</em>
                                    {row.detected && Array.isArray(row.sources) && row.sources.length > 0 ? (
                                      <em className="group-member-edit-tag is-muted">来源：{row.sources.map((item) => item.name).join('、')}</em>
                                    ) : null}
                                    {!row.detected ? <em className="group-member-edit-tag is-muted">保留成员</em> : null}
                                  </>
                                ) : (
                                  <em className="group-member-edit-tag is-muted">角色卡：{row.personaName || persona?.name || '已删除'}</em>
                                )}
                                {providerMissing ? <em className="group-member-edit-tag is-warn">接口已删除</em> : null}
                                {fallbackMissing ? <em className="group-member-edit-tag is-warn">备用接口已删除</em> : null}
                              </span>
                              <button
                                type="button"
                                className="group-icon-btn group-member-more"
                                title={row.expanded ? '收起更多设置' : '更多设置（启用 / 静音 / 备用接口 / 批量应用）'}
                                aria-label={`${displayName} 的更多设置`}
                                aria-expanded={row.expanded}
                                onClick={() => toggleRowExpand(row.key)}
                              >
                                <ChevronDown size={15} className={row.expanded ? 'is-open' : ''} aria-hidden="true" />
                              </button>
                            </div>
                            <div className="group-member-edit-grid">
                              <label className="group-field">
                                <span>接口</span>
                                <select
                                  value={row.providerId}
                                  disabled={!selected}
                                  onChange={(event) => changeProvider(row, event.target.value)}
                                >
                                  <option value="">选择聊天接口</option>
                                  {providerMissing ? <option value={row.providerId}>已删除的接口</option> : null}
                                  {chatProviders.map((item) => (
                                    <option key={item.id} value={item.id}>{item.name || '未命名接口'}{item.model ? ` · ${item.model}` : ''}</option>
                                  ))}
                                </select>
                              </label>
                              <label className="group-field">
                                <span>模型</span>
                                <input
                                  value={row.model}
                                  list={modelListId}
                                  maxLength={200}
                                  disabled={!selected}
                                  placeholder={provider ? `留空用默认：${provider.model || '接口默认模型'}；可输入或从列表选择` : '先选择接口，或直接手动输入模型'}
                                  onChange={(event) => updateRow(row.key, { model: event.target.value })}
                                />
                                <datalist id={modelListId}>
                                  {provider?.model ? <option value={provider.model} /> : null}
                                  {primaryModels.map((item) => <option key={item} value={item} />)}
                                </datalist>
                              </label>
                            </div>
                            {row.expanded ? (
                              <>
                                <div className="group-member-edit-checks">
                                  <label className="group-editor-check">
                                    <input
                                      type="checkbox"
                                      checked={row.enabled !== false}
                                      disabled={!selected}
                                      onChange={(event) => updateRow(row.key, { enabled: event.target.checked })}
                                    />
                                    启用
                                  </label>
                                  <label className="group-editor-check">
                                    <input
                                      type="checkbox"
                                      checked={row.muted === true}
                                      disabled={!selected}
                                      onChange={(event) => updateRow(row.key, { muted: event.target.checked })}
                                    />
                                    静音（不主动发言）
                                  </label>
                                  {providerMissing ? <em className="group-editor-note">接口已删除，请重新选择</em> : null}
                                  {!row.providerId && chatProviders.length === 0 ? <em className="group-editor-note">还没有聊天接口</em> : null}
                                </div>
                                <div className="group-member-edit-grid group-member-edit-fallback">
                                  <label className="group-field">
                                    <span>备用接口（可选）</span>
                                    <select
                                      value={row.fallbackProviderId || ''}
                                      disabled={!selected}
                                      onChange={(event) => changeFallbackProvider(row, event.target.value)}
                                    >
                                      <option value="">不使用备用接口</option>
                                      {fallbackMissing ? <option value={row.fallbackProviderId}>已删除的备用接口</option> : null}
                                      {chatProviders.map((item) => (
                                        <option key={item.id} value={item.id}>{item.name || '未命名接口'}{item.model ? ` · ${item.model}` : ''}</option>
                                      ))}
                                    </select>
                                  </label>
                                  <label className="group-field">
                                    <span>备用模型（可选）</span>
                                    <input
                                      value={row.fallbackModel || ''}
                                      list={fallbackListId}
                                      maxLength={200}
                                      disabled={!selected || !row.fallbackProviderId}
                                      placeholder={fallbackProvider ? `留空用默认：${fallbackProvider.model || '接口默认模型'}；可输入或从列表选择` : '先选择备用接口'}
                                      onChange={(event) => updateRow(row.key, { fallbackModel: event.target.value })}
                                    />
                                    <datalist id={fallbackListId}>
                                      {fallbackProvider?.model ? <option value={fallbackProvider.model} /> : null}
                                      {fallbackModels.map((item) => <option key={item} value={item} />)}
                                    </datalist>
                                  </label>
                                </div>
                                {fallbackMissing ? <em className="group-editor-note">备用接口已删除，请重新选择或改为不使用。</em> : null}
                                <div className="group-member-edit-actions">
                                  <button
                                    type="button"
                                    className="group-link-btn"
                                    disabled={!selected || !hasPrevious}
                                    title={hasPrevious ? '复制上一位已选成员的接口/模型配置' : '前面没有可复制的已选成员'}
                                    onClick={() => copyPreviousRow(row.key)}
                                  >
                                    <Copy size={12} aria-hidden="true" />复制上一成员配置
                                  </button>
                                  <button
                                    type="button"
                                    className="group-link-btn"
                                    disabled={!selected || selectedCount <= 1}
                                    title="把该成员的接口/模型配置（含备用接口）应用到所有已选成员"
                                    onClick={() => applyRowToAll(row.key)}
                                  >
                                    应用到所有成员
                                  </button>
                                </div>
                              </>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </>
                ) : null}
                {chatProviders.length === 0 && (
                  <div className="group-editor-notice">
                    <CircleAlert size={14} aria-hidden="true" />
                    <span>还没有可用的聊天接口。可以先建群，再到「设置 → 模型与服务」添加聊天接口和模型。</span>
                    <button type="button" className="group-link-btn" onClick={() => onOpenSettings?.('models', 'chat-api')}>配置接口</button>
                  </div>
                )}
              </section>
            </>
          )}

          {tab === 'interaction' && (
            <section className="group-editor-section">
              <p className="group-editor-hint">回复模式决定 AI 什么时候接话；保存后生效。正在生成时这里会出现「停止本轮」。</p>
              <GroupChatModesPanel
                settings={modeSettings}
                onChange={(nextSettings) => setModeSettings(nextSettings)}
                onStop={onStop}
                running={running}
                stopping={stopping}
                activeSpeakerName={activeSpeakerName}
                remainingTurns={remainingTurns}
                part="interaction"
                group={group}
                members={groupMembers}
                onGenerateAvatars={onGenerateAvatars}
                onToast={onToast}
              />
            </section>
          )}

          {tab === 'advanced' && (
            <section className="group-editor-section">
              <GroupChatModesPanel
                settings={modeSettings}
                onChange={(nextSettings) => setModeSettings(nextSettings)}
                onStop={onStop}
                running={running}
                stopping={stopping}
                activeSpeakerName={activeSpeakerName}
                remainingTurns={remainingTurns}
                part="advanced"
                group={group}
                members={groupMembers}
                onGenerateAvatars={onGenerateAvatars}
                onToast={onToast}
              />
              <p className="group-editor-hint">聊天用量、成本估算与预算硬停在「成本」页签查看/设置；主动发图与头像生成按生图接口另计，不含在聊天 token 内。</p>
            </section>
          )}

          {tab === 'cost' && (
            <section className="group-editor-section" aria-label="群聊成本与用量">
              {mode === 'edit' && group ? (
                <GroupCostPanel
                  group={group}
                  settings={modeSettings}
                  onChange={(nextSettings) => setModeSettings(nextSettings)}
                  onReset={typeof onResetUsage === 'function' ? () => onResetUsage(group.id) : undefined}
                  onToast={onToast}
                />
              ) : (
                <p className="group-editor-hint">创建并保存群聊后，可在群设置的「成本」页签查看群聊与私聊用量、成本估算和预算提醒。主动发图与头像生成不计入聊天 token，另按生图接口计费。</p>
              )}
            </section>
          )}
        </div>
        <footer className="group-editor-foot">
          {mode === 'edit' ? (
            <button type="button" className="group-danger-btn" title="删除这个群聊" onClick={() => onDelete?.(group?.id || '')}>
              <Trash2 size={13} aria-hidden="true" />删除群聊
            </button>
          ) : <span />}
          <div className="group-editor-foot-main">
            <div className="group-editor-summary" role="status">{saveSummary.text}</div>
            <div className="group-editor-foot-actions">
              <button type="button" className="group-secondary-btn" onClick={onClose}>取消</button>
              <button type="button" className="group-primary-btn" onClick={handleSave}>
                {mode === 'create' ? '创建并进入群聊' : '保存设置'}
              </button>
            </div>
          </div>
        </footer>
      </section>
    </div>
  );
}

export default function GroupChat({
  state, groups = [], activeGroupId = '', createSignal = 0,
  onSelectGroup, onBack, onChangeGroups, onOpenSettings, onToast, onBackToChat,
  runBurst, cancelBurst, onCreateSignalHandled,
  privateThreads = [], privateBusyThreadId = '',
  onSendPrivateMessage, onStopPrivateMessage, onMarkPrivateRead, onClearPrivateMessage, onPublishPrivateMessage,
  onGenerateAvatar, onGenerateAvatars, onOpenImage, onRetryGroupImage, onSaveMemberNote,
}) {
  const personas = Array.isArray(state?.personas) ? state.personas : [];
  const providers = Array.isArray(state?.providers) ? state.providers : [];
  const settings = state?.settings || {};
  const personaById = useMemo(() => new Map(personas.map((persona) => [persona.id, persona])), [personas]);
  const providerById = useMemo(() => new Map(providers.map((provider) => [provider.id, provider])), [providers]);
  const chatProviders = useMemo(() => providers.filter((provider) => provider && provider.type === 'chat'), [providers]);
  const worldBooks = useMemo(() => (Array.isArray(state?.worldBooks) ? state.worldBooks : []), [state?.worldBooks]);
  const safeGroups = Array.isArray(groups) ? groups : [];
  const group = safeGroups.find((item) => item.id === activeGroupId) || null;
  const members = Array.isArray(group?.members) ? group.members : [];
  const membersById = useMemo(() => new Map(members.map((member) => [member.id, member])), [members]);
  const stateImagesById = useMemo(
    () => new Map((Array.isArray(state?.images) ? state.images : []).filter((item) => item && item.id).map((item) => [String(item.id), item])),
    [state?.images],
  );
  const memberUnreadById = useMemo(() => {
    const map = new Map();
    if (!group?.id) return map;
    for (const member of members) {
      if (!member?.id) continue;
      let count = 0;
      try { count = Number(countMemberUnread(privateThreads, group.id, member.id)) || 0; } catch { count = 0; }
      if (count > 0) map.set(member.id, count);
    }
    return map;
  }, [privateThreads, group?.id, members]);
  const streamingMessages = useMemo(() => (group?.messages || []).filter((message) => message?.senderType === 'bot' && isStreamingMessage(message)), [group?.messages]);
  const visibleMessages = useMemo(() => visibleMessagesOf(group), [group?.messages]);
  const enabledMembers = useMemo(() => members.filter((member) => member.enabled !== false && member.muted !== true), [members]);

  const groupsRef = useRef(safeGroups);
  groupsRef.current = safeGroups;
  const stateRef = useRef(state);
  stateRef.current = state;
  const activeGroupIdRef = useRef(activeGroupId);
  activeGroupIdRef.current = activeGroupId;

  const [text, setText] = useState('');
  const [editor, setEditor] = useState(null);
  const [membersOpen, setMembersOpen] = useState(false);
  const [announcementOpen, setAnnouncementOpen] = useState(false);
  const [replyToId, setReplyToId] = useState('');
  const [flashMessageId, setFlashMessageId] = useState('');
  const [mention, setMention] = useState(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [busyGroupId, setBusyGroupId] = useState('');
  const [stoppingGroupId, setStoppingGroupId] = useState('');
  const [typing, setTyping] = useState({ groupId: '', memberId: '', name: '' });
  const [runnerMissing, setRunnerMissing] = useState(false);
  const [drawer, setDrawer] = useState(null);
  const [imagePreview, setImagePreview] = useState(null);
  // T42 长聊基础：默认只渲染最近 120 条，可加载更早消息；离开底部时显示“回到底部”。
  const [messageLimit, setMessageLimit] = useState(DEFAULT_GROUP_MESSAGE_WINDOW);
  const [atBottom, setAtBottom] = useState(true);

  const textareaRef = useRef(null);
  const messageListRef = useRef(null);
  const messageEndRef = useRef(null);
  const prependScrollRef = useRef(null);
  const stickRef = useRef(true);
  const lastGroupIdRef = useRef(activeGroupId);
  const submittingRef = useRef(false);
  const burstRef = useRef(null);
  const flashTimerRef = useRef(null);
  const onCreateHandledRef = useRef(onCreateSignalHandled);
  onCreateHandledRef.current = onCreateSignalHandled;

  const notify = (message, type = 'info', duration = 3500) => {
    if (typeof onToast === 'function') onToast({ message: String(message || ''), type, duration });
  };

  useEffect(() => () => {
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    flashTimerRef.current = null;
  }, []);

  const runnerReady = typeof runBurst === 'function';
  const busyGlobally = Boolean(busyGroupId) || safeGroups.some((item) => (item.messages || []).some(isStreamingMessage));
  const activeStreaming = streamingMessages.length > 0;
  const activeBusy = Boolean(activeGroupId && (activeStreaming || busyGroupId === activeGroupId));
  const stopping = Boolean(activeGroupId && stoppingGroupId === activeGroupId);
  const typingForGroup = typing.groupId === activeGroupId ? typing : { groupId: '', memberId: '', name: '' };
  const typingLabel = streamingMessages.length
    ? `${[...new Set(streamingMessages.map((message) => message.senderName || membersById.get(message.senderId)?.name || 'AI'))].slice(-2).join('、')} 正在输入…`
    : (typingForGroup.name ? `${typingForGroup.name} 正在输入…` : (activeBusy ? '正在组织发言…' : ''));
  // G06 设置面板用：当前正在输入的成员名、本轮剩余可发言条数（G06 getRemainingBotTurns 包装 G01 nextTurnBudget）。
  const activeSpeakerName = streamingMessages.length
    ? (streamingMessages[streamingMessages.length - 1].senderName || membersById.get(streamingMessages[streamingMessages.length - 1].senderId)?.name || 'AI')
    : (typingForGroup.name || '');
  const remainingTurns = group ? getRemainingBotTurns(group) : null;
  // T39：本轮预计调用次数上限（取总上限与连续上限较小值），用于顶部/输入区提示。
  const turnLimit = group ? effectiveBotTurnLimit(group.settings || {}) : 0;

  // 真正处于共享设定卡模式时才隐藏成员的角色卡名：
  // - 旧单张共享卡/世界书自动识别群：singleRoleCard=true；
  // - 或群级 personaId 被所有成员共享（成员没有各自不同的角色卡）。
  // T38 的「从已有角色卡选择」群即使选了群设定卡，成员各自绑定不同角色卡，仍按多角色卡显示。
  const sharedCardMode = group?.settings?.singleRoleCard === true
    || (Boolean(group?.personaId) && members.length > 0
      && members.every((member) => member.autoDetected === true || member.source === 'worldbook'
        || !member.personaId || member.personaId === group.personaId));

  // T42：顶部/输入区可见模式摘要与长聊窗口切片。
  const replyModeValue = normalizeReplyMode(group?.settings?.replyMode);
  const replyModeLabel = getReplyModeLabel(replyModeValue);
  const botToBotOn = group?.settings?.allowBotToBot !== false;
  const imageSettingsSummary = describeGroupImageSettings(group?.settings || {});
  const displayedMessages = visibleMessages.slice(Math.max(0, visibleMessages.length - messageLimit));
  const hiddenMessageCount = Math.max(0, visibleMessages.length - displayedMessages.length);
  const mentionPreview = useMemo(
    () => (String(text || '').trim() && members.length ? parseMentions(text, members) : { memberIds: [], all: false }),
    [text, members],
  );
  const mentionModeWarning = replyModeValue === 'mention'
    && Boolean(String(text || '').trim())
    && !(Array.isArray(mentionPreview.memberIds) && mentionPreview.memberIds.length)
    && mentionPreview.all !== true;

  const mentionCandidates = useMemo(() => {
    if (!group || !mention) return [];
    const query = String(mention.query || '').trim().toLowerCase();
    const list = [];
    if (!query || '全体成员'.includes(query) || 'all'.startsWith(query)) {
      list.push({ key: '__all__', label: '全体成员', sub: '通知所有 AI 成员', memberId: '' });
    }
    for (const member of members) {
      const persona = personaById.get(member.personaId);
      // 单张角色卡模式下，成员共享同一张 GM/主持卡；共享卡名不能作为 @ 匹配名，否则会列出所有成员。
      const names = [
        member.name,
        ...(sharedCardMode ? [] : [member.personaName, persona?.name]),
        member.id,
        ...(Array.isArray(member.aliases) ? member.aliases : []),
      ]
        .filter(Boolean)
        .map((item) => String(item).toLowerCase());
      if (query && !names.some((item) => item.includes(query))) continue;
      const cardName = !sharedCardMode && persona?.name && persona.name !== (member.name || '') ? `角色卡：${persona.name}` : '';
      let sub = cardName;
      if (member.muted) sub = '已静音';
      else if (member.enabled === false) sub = '已停用';
      list.push({ key: member.id, label: member.name || persona?.name || '成员', sub, memberId: member.id });
      if (list.length >= 30) break;
    }
    return list.slice(0, MENTION_LIMIT);
  }, [group?.id, mention, members, personaById, sharedCardMode]);

  const mentionOpen = Boolean(mention && mentionCandidates.length > 0 && group);
  const safeMentionIndex = Math.min(mentionIndex, Math.max(0, mentionCandidates.length - 1));
  const sendBlockedReason = !text.trim()
    ? '输入消息后发送'
    : (busyGlobally
      ? '正在生成回复，请稍候'
      : (!chatProviders.length
        ? '先配置聊天接口'
        : (!members.length
          ? '先在群设置里添加 AI 成员'
          : (!enabledMembers.length ? '所有成员都已停用或静音' : ''))));
  const sendDisabled = Boolean(sendBlockedReason);
  const composerPlaceholder = !members.length
    ? '先在群设置里添加 AI 成员，再开始群聊'
    : (!chatProviders.length
      ? '先配置聊天接口'
      : (enabledMembers.length ? '说点什么… 输入 @ 可以 @ 成员，指定谁先回答' : '所有成员都已停用或静音，在群设置里启用成员'));

  /* ---------- 跨渲染的读写：群数据以 App 的 state.groupChats 为准 ---------- */

  function commitGroups(compute) {
    const previous = groupsRef.current;
    const next = typeof compute === 'function' ? compute(previous) : compute;
    if (!Array.isArray(next) || next === previous) return previous;
    groupsRef.current = next;
    if (typeof onChangeGroups === 'function') onChangeGroups(next);
    return next;
  }

  function commitRunnerUpdate(updatedGroup) {
    if (!updatedGroup || typeof updatedGroup !== 'object' || !updatedGroup.id) return;
    groupsRef.current = applyRunnerGroup(groupsRef.current, updatedGroup);
    if (typeof onChangeGroups === 'function') {
      // 用函数式更新和 App 当前最新的 groupChats 合并，避免执行器旧快照覆盖刚编辑的群设置。
      onChangeGroups((previousGroups) => applyRunnerGroup(previousGroups, updatedGroup));
    }
  }

  function stopStreamingInGroup(groupId) {
    const previous = groupsRef.current;
    const next = previous.map((item) => (item.id === groupId ? stopStreamingMessages(item) : item));
    if (next === previous) return;
    groupsRef.current = next;
    if (typeof onChangeGroups === 'function') {
      onChangeGroups((previousGroups) => previousGroups.map((item) => (item.id === groupId ? stopStreamingMessages(item) : item)));
    }
  }

  /* ---------- 创建/编辑/删除群 ---------- */

  useEffect(() => {
    if (!createSignal) return;
    setEditor({ mode: 'create' });
    if (typeof onCreateHandledRef.current === 'function') onCreateHandledRef.current();
  }, [createSignal]);

  function openEditor(next) {
    setDrawer(null);
    setMembersOpen(false);
    setEditor(next);
  }

  function handleResetGroupUsage(groupId) {
    if (!groupId) return false;
    commitGroups((previous) => previous.map((item) => (item.id === groupId ? clearGroupUsage(item) : item)));
    return true;
  }

  function handleSaveGroup(draft) {
    const announcementValidation = validateAnnouncement(draft.announcement);
    if (!announcementValidation.ok) {
      notify(announcementValidation.error || '群公告无效。', 'error');
      return;
    }
    if (draft.mode === 'create') {
      // 成员来源决定 singleRoleCard：世界书自动识别为 true（共享设定卡）；角色卡成员群为 false。
      const created = createGroup({
        name: draft.name,
        announcement: announcementValidation.value,
        personaId: draft.personaId || '',
        members: draft.members,
        settings: { ...(draft.settings || {}), singleRoleCard: draft.singleRoleCard === true },
      });
      if (!created) {
        notify('创建群聊失败：群数据无效。', 'error');
        return;
      }
      commitGroups((previous) => [...previous, created]);
      setEditor(null);
      setText('');
      setReplyToId('');
      setMention(null);
      if (typeof onSelectGroup === 'function') onSelectGroup(created.id);
      notify(`群聊「${created.name}」已创建，开始聊天吧。`, 'success');
      return;
    }
    const latest = groupsRef.current.find((item) => item.id === draft.groupId);
    if (!latest) {
      setEditor(null);
      notify('群聊不存在或已被删除。', 'error');
      return;
    }
    const nextAnnouncement = announcementValidation.value;
    const announcementChanged = nextAnnouncement !== String(latest.announcement || '').trim();
    const latestMembers = Array.isArray(latest.members) ? latest.members : [];
    const draftMembers = Array.isArray(draft.members) ? draft.members : [];
    const draftMemberIds = new Set(draftMembers.map((member) => member?.id).filter(Boolean));
    const removedMembers = latestMembers.filter((member) => member?.id && !draftMemberIds.has(member.id));
    const latestById = new Map(latestMembers.filter((member) => member?.id).map((member) => [member.id, member]));
    const mutedMembers = draftMembers.filter((member) => member?.id
      && latestById.has(member.id)
      && (member.muted === true) !== (latestById.get(member.id).muted === true));
    const needsSystemNotice = announcementChanged || removedMembers.length > 0 || mutedMembers.length > 0;
    if (activeBusy && needsSystemNotice) {
      notify('AI 正在回复，请等本轮结束或先停止本轮，再修改群公告或成员。', 'info');
      return;
    }

    // G07：设置弹窗里的公告修改、禁言/解除、移除成员也走纯逻辑，保留历史消息并生成系统消息。
    let working = latest;
    for (const member of removedMembers) {
      const result = kickMember(working, member.id, { actorId: 'user' });
      if (!result.ok) {
        notify(result.error || '移除成员失败。', 'error');
        return;
      }
      if (result.changed) working = result.group;
    }
    for (const member of mutedMembers) {
      const result = member.muted === true
        ? muteMember(working, member.id, { actorId: 'user' })
        : unmuteMember(working, member.id, { actorId: 'user' });
      if (!result.ok) {
        notify(result.error || '更新成员禁言状态失败。', 'error');
        return;
      }
      if (result.changed) working = result.group;
    }

    const nextSettings = { ...(draft.settings || latest.settings || {}) };
    if (draft.singleRoleCard !== undefined) nextSettings.singleRoleCard = draft.singleRoleCard === true;
    let updated = normalizeGroupChat({
      ...working,
      name: draft.name,
      personaId: draft.personaId !== undefined ? (draft.personaId || '') : (working.personaId || ''),
      members: draftMembers,
      settings: nextSettings,
      announcement: working.announcement,
      updatedAt: isoNow(),
    });
    if (!updated) {
      notify('保存失败：群数据无效。', 'error');
      return;
    }
    if (announcementChanged) {
      const result = updateGroupAnnouncement(updated, nextAnnouncement, { actorId: 'user' });
      if (!result.ok) {
        notify(result.error || '更新群公告失败。', 'error');
        return;
      }
      if (result.changed) updated = result.group;
    }
    commitGroups((previous) => replaceGroupInList(previous, updated));
    setEditor(null);
    notify('群聊设置已保存。', 'success');
  }

  async function handleDeleteGroup(groupId) {
    const latest = groupsRef.current.find((item) => item.id === groupId);
    if (!latest) return;
    const confirmed = await confirmDialog({
      title: '删除群聊',
      message: `删除群聊「${latest.name || '未命名群聊'}」？群里的成员和全部消息都会一起删除，且无法恢复。`,
      confirmLabel: '删除',
      danger: true,
    });
    if (!confirmed) return;
    const live = burstRef.current && burstRef.current.groupId === groupId ? burstRef.current : null;
    try { live?.controller?.abort?.(); } catch { /* ignore */ }
    if (typeof cancelBurst === 'function') { try { await cancelBurst(groupId); } catch { /* ignore */ } }
    setEditor(null);
    setBusyGroupId((prev) => (prev === groupId ? '' : prev));
    setStoppingGroupId((prev) => (prev === groupId ? '' : prev));
    const remaining = deleteGroup(groupsRef.current, groupId);
    commitGroups(() => remaining);
    if (groupId === activeGroupIdRef.current) {
      const nextId = remaining[0]?.id || '';
      if (typeof onSelectGroup === 'function') onSelectGroup(nextId);
      if (!nextId && typeof onBack === 'function') onBack();
    }
    notify('群聊已删除。', 'info');
  }

  /* ---------- 切换群时的界面复位与滚动 ---------- */

  useEffect(() => {
    setText('');
    setReplyToId('');
    setFlashMessageId('');
    if (flashTimerRef.current) {
      clearTimeout(flashTimerRef.current);
      flashTimerRef.current = null;
    }
    setMention(null);
    setMentionIndex(0);
    setMembersOpen(false);
    setAnnouncementOpen(false);
    setDrawer(null);
    setImagePreview(null);
    setMessageLimit(DEFAULT_GROUP_MESSAGE_WINDOW);
    setAtBottom(true);
    prependScrollRef.current = null;
    setTyping((previous) => (previous.groupId === activeGroupId ? previous : { groupId: '', memberId: '', name: '' }));
    stickRef.current = true;
  }, [activeGroupId]);

  // 抽屉对应的成员被移出群聊或切换群后自动收起。
  useEffect(() => {
    if (!drawer) return;
    if (!group || !members.some((member) => member.id === drawer.memberId)) setDrawer(null);
  }, [drawer, group, members]);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(180, Math.max(46, el.scrollHeight))}px`;
  }, [text, activeGroupId]);

  useEffect(() => {
    const el = messageListRef.current;
    if (!el) return;
    const switched = lastGroupIdRef.current !== activeGroupId;
    lastGroupIdRef.current = activeGroupId;
    if (switched) {
      stickRef.current = true;
      el.scrollTop = el.scrollHeight;
      setAtBottom(true);
      return;
    }
    if (stickRef.current) {
      el.scrollTop = el.scrollHeight;
      setAtBottom(true);
    }
  }, [activeGroupId, group?.messages]);

  // 加载更早消息后保持当前阅读位置，不跳到底部。
  useLayoutEffect(() => {
    const adjustment = prependScrollRef.current;
    if (!adjustment) return;
    prependScrollRef.current = null;
    const el = messageListRef.current;
    if (!el) return;
    el.scrollTop = adjustment.top + Math.max(0, el.scrollHeight - adjustment.height);
  }, [messageLimit]);

  function handleMessageScroll() {
    const el = messageListRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 72;
    stickRef.current = nearBottom;
    setAtBottom(nearBottom);
  }

  function loadEarlierMessages() {
    const el = messageListRef.current;
    if (el && hiddenMessageCount > 0) {
      prependScrollRef.current = { height: el.scrollHeight, top: el.scrollTop };
    }
    setMessageLimit((value) => value + DEFAULT_GROUP_MESSAGE_WINDOW);
  }

  function scrollToBottom() {
    const el = messageListRef.current;
    stickRef.current = true;
    setAtBottom(true);
    if (el) el.scrollTop = el.scrollHeight;
  }

  /* ---------- 输入框 / @ 补全 ---------- */

  function updateMentionFromCaret() {
    const el = textareaRef.current;
    const caret = el && typeof el.selectionStart === 'number' ? el.selectionStart : text.length;
    setMention(detectMentionRange(text, caret));
    setMentionIndex(0);
  }

  function handleTextChange(event) {
    const value = event.target.value;
    setText(value);
    const caret = typeof event.target.selectionStart === 'number' ? event.target.selectionStart : value.length;
    setMention(detectMentionRange(value, caret));
    setMentionIndex(0);
  }

  function chooseMention(candidate) {
    if (!candidate || !mention) return;
    const nextText = `${text.slice(0, mention.start)}@${candidate.label} ${text.slice(mention.end)}`;
    const caret = mention.start + candidate.label.length + 2;
    setText(nextText);
    setMention(null);
    setMentionIndex(0);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      try { el.setSelectionRange(caret, caret); } catch { /* ignore */ }
    });
  }

  function handleComposerKeyDown(event) {
    if (event.nativeEvent?.isComposing || event.keyCode === 229) return;
    if (mentionOpen) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setMentionIndex((index) => (index + 1) % mentionCandidates.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setMentionIndex((index) => (index - 1 + mentionCandidates.length) % mentionCandidates.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        chooseMention(mentionCandidates[safeMentionIndex] || mentionCandidates[0]);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setMention(null);
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      handleSend();
    }
  }

  function insertMentionToken() {
    if (!group) return;
    if (!members.length) {
      notify('群里还没有 AI 成员。', 'info');
      return;
    }
    const el = textareaRef.current;
    const start = el && typeof el.selectionStart === 'number' ? el.selectionStart : text.length;
    const end = el && typeof el.selectionEnd === 'number' ? el.selectionEnd : start;
    const prefix = start > 0 && !/\s/.test(text[start - 1] || '') ? ' ' : '';
    const nextText = `${text.slice(0, start)}${prefix}@${text.slice(end)}`;
    const caret = start + prefix.length + 1;
    setText(nextText);
    setMention({ start: start + prefix.length, end: caret, query: '' });
    setMentionIndex(0);
    requestAnimationFrame(() => {
      const node = textareaRef.current;
      if (!node) return;
      node.focus();
      try { node.setSelectionRange(caret, caret); } catch { /* ignore */ }
    });
  }

  function insertMemberMention(member) {
    if (!member || !group) return;
    const label = member.name || personaById.get(member.personaId)?.name || '成员';
    const el = textareaRef.current;
    const start = el && typeof el.selectionStart === 'number' ? el.selectionStart : text.length;
    const end = el && typeof el.selectionEnd === 'number' ? el.selectionEnd : start;
    const before = text.slice(0, start);
    const prefix = before && !/\s$/.test(before) ? ' ' : '';
    const inserted = `${prefix}@${label} `;
    const nextText = `${before}${inserted}${text.slice(end)}`;
    const caret = before.length + inserted.length;
    setText(nextText);
    setMention(null);
    setMentionIndex(0);
    setMembersOpen(false);
    requestAnimationFrame(() => {
      const node = textareaRef.current;
      if (!node) return;
      node.focus();
      try { node.setSelectionRange(caret, caret); } catch { /* ignore */ }
    });
  }

  /* ---------- 发送 / 执行器 / 停止 ---------- */

  async function runBurstFlow({ groupInput, triggerMessage, onlyMemberId = '', failedMessageId = '' }) {
    const targetGroupId = groupInput.id;
    const token = { groupId: targetGroupId, controller: new AbortController() };
    burstRef.current = token;
    setBusyGroupId(targetGroupId);
    setStoppingGroupId('');
    setRunnerMissing(false);
    setTyping({ groupId: targetGroupId, memberId: '', name: '' });
    stickRef.current = true;
    try {
      const result = await runBurst({
        group: groupInput,
        ...(triggerMessage ? { triggerMessage } : {}),
        ...(onlyMemberId ? { onlyMemberId } : {}),
        ...(failedMessageId ? { failedMessageId } : {}),
        state: stateRef.current,
        signal: token.controller.signal,
        onUpdate: (updatedGroup, event) => {
          if (!updatedGroup || updatedGroup.id !== targetGroupId) return;
          commitRunnerUpdate(updatedGroup);
          const info = typingFromEvent(event, targetGroupId);
          if (info === null) {
            setTyping((previous) => (previous.groupId === targetGroupId ? { groupId: '', memberId: '', name: '' } : previous));
          } else if (info) {
            setTyping(info);
          }
        },
      });
      if (result && typeof result === 'object') {
        if (result.group && result.group.id === targetGroupId) commitRunnerUpdate(result.group);
        if (result.ok === false) {
          if (result.reason === 'runner-missing') setRunnerMissing(true);
          if (result.message) notify(String(result.message), 'error', 5000);
        }
      }
      stopStreamingInGroup(targetGroupId);
    } catch (error) {
      if (error?.name === 'AbortError') {
        stopStreamingInGroup(targetGroupId);
        return;
      }
      const message = String(error?.message || error || '群聊请求失败');
      const previous = groupsRef.current;
      const next = previous.map((item) => (item.id !== targetGroupId ? item : {
        ...item,
        messages: (item.messages || []).map((entry) => (isStreamingMessage(entry) ? { ...entry, status: 'error', error: message } : entry)),
      }));
      if (next !== previous) {
        groupsRef.current = next;
        if (typeof onChangeGroups === 'function') {
          onChangeGroups((previousGroups) => previousGroups.map((item) => (item.id !== targetGroupId ? item : {
            ...item,
            messages: (item.messages || []).map((entry) => (isStreamingMessage(entry) ? { ...entry, status: 'error', error: message } : entry)),
          })));
        }
      }
      if (error?.name !== 'AbortError') notify(`群聊请求失败：${message}`, 'error', 6000);
    } finally {
      if (burstRef.current === token) burstRef.current = null;
      setBusyGroupId((previous) => (previous === targetGroupId ? '' : previous));
      setStoppingGroupId((previous) => (previous === targetGroupId ? '' : previous));
      setTyping((previous) => (previous.groupId === targetGroupId ? { groupId: '', memberId: '', name: '' } : previous));
    }
  }

  async function handleSend() {
    if (submittingRef.current) return;
    const content = String(text || '').trim();
    if (!content || !group) return;
    if (busyGlobally) {
      notify('当前有群聊回复正在生成，请等待完成或先停止本轮。', 'info');
      return;
    }
    if (!chatProviders.length) {
      notify('还没有可用的聊天接口，请先配置聊天接口。', 'error', 4500);
      return;
    }
    if (!members.length) {
      notify('这个群还没有 AI 成员，请先在群设置里添加或勾选成员。', 'error');
      return;
    }
    if (!enabledMembers.length) {
      notify('所有成员都已停用或静音，暂时没人能回复。', 'info');
      return;
    }
    if (burstRef.current) {
      notify('当前有群聊回复正在生成，请等待完成或先停止本轮。', 'info');
      return;
    }
    submittingRef.current = true;
    try {
      const latest = groupsRef.current.find((item) => item.id === activeGroupId) || group;
      const memberList = Array.isArray(latest.members) ? latest.members : [];
      const parsed = parseMentions(content, memberList);
      const replyTargetId = replyToId && (latest.messages || []).some((message) => message.id === replyToId)
        ? replyToId
        : '';
      const userMessage = {
        id: `msg-${Date.now()}-${Math.random().toString(16).slice(2)}`,
        senderType: 'user',
        senderId: 'user',
        senderName: settings.userName || '群主',
        content,
        mentions: [...(parsed.memberIds || []), ...(parsed.all ? ['all'] : [])],
        replyTo: replyTargetId,
        images: [],
        status: 'done',
        error: '',
        turnIndex: 0,
        requestId: '',
        meta: {},
        createdAt: isoNow(),
      };
      const nextGroup = appendMessage(latest, userMessage);
      if (!nextGroup) {
        notify('发送失败：群聊数据无效。', 'error');
        return;
      }
      const storedTrigger = (nextGroup.messages || []).find((message) => message.id === userMessage.id) || userMessage;
      commitGroups((previous) => replaceGroupInList(previous, nextGroup));
      setText('');
      setReplyToId('');
      setMention(null);
      setMentionIndex(0);
      stickRef.current = true;
      setAtBottom(true);
      requestAnimationFrame(() => textareaRef.current?.focus());
      if (!runnerReady) {
        setRunnerMissing(true);
        notify('消息已保存；群聊执行器尚未接入，AI 暂时无法回复。', 'info', 5000);
        return;
      }
      // T42：仅 @ 模式下未 @ 任何成员时本轮不会触发回复，发送后明确提示（输入前也有状态提示）。
      if (normalizeReplyMode(latest?.settings?.replyMode) === 'mention' && !(parsed.memberIds || []).length && !parsed.all) {
        notify('当前是「仅 @ 回复」模式：这条消息没有 @ 任何成员，不会触发 AI 回复。', 'info', 4500);
        return;
      }
      await runBurstFlow({ groupInput: nextGroup, triggerMessage: storedTrigger });
    } finally {
      submittingRef.current = false;
    }
  }

  /**
   * T42「让 TA 发张图」：为指定成员生成显式要图请求（meta 标记，不依赖关键词猜测）。
   * 消息 @ 目标成员且 meta.imageTargetMemberId 指向该成员，执行器只会让目标成员 must=true，不连累其他成员。
   */
  async function handleAskMemberImage(memberOrId) {
    if (submittingRef.current) return;
    const targetId = typeof memberOrId === 'string' ? memberOrId : memberOrId?.id;
    if (!targetId || !group) return;
    if (busyGlobally || burstRef.current) {
      notify('当前有群聊回复正在生成，请等待完成或先停止本轮。', 'info');
      return;
    }
    const latest = groupsRef.current.find((item) => item.id === activeGroupId) || group;
    const member = (latest?.members || []).find((item) => item?.id === targetId);
    if (!member) {
      notify('这位成员已不在群里，无法让 TA 发图。', 'info');
      return;
    }
    const memberName = member.name || personaById.get(member.personaId)?.name || '成员';
    if (member.enabled === false) {
      notify(`「${memberName}」已停用，请先在群设置里启用或换一位成员。`, 'info', 4500);
      return;
    }
    if (member.muted === true) {
      notify(`「${memberName}」已静音，请先在群设置里解除静音或换一位成员。`, 'info', 4500);
      return;
    }
    if (!chatProviders.length) {
      notify('还没有可用的聊天接口，请先配置聊天接口。', 'error', 4500);
      return;
    }
    if (!runnerReady) {
      setRunnerMissing(true);
      notify('群聊执行器尚未接入，暂时不能让成员发图。', 'info', 4500);
      return;
    }
    if ((latest?.settings?.memberImageMode || 'auto') === 'off') {
      notify('当前群发图模式为「关闭」，请在 群设置 → 高级 → 角色发图模式 改为「仅被要求」或「允许主动」。', 'info', 5000);
      return;
    }
    submittingRef.current = true;
    try {
      const content = `@${memberName} 发张照片看看`;
      const userMessage = {
        id: `msg-${Date.now()}-${Math.random().toString(16).slice(2)}`,
        senderType: 'user',
        senderId: 'user',
        senderName: settings.userName || '群主',
        content,
        mentions: [member.id],
        replyTo: '',
        images: [],
        status: 'done',
        error: '',
        turnIndex: 0,
        requestId: '',
        meta: {
          explicitImageRequest: true,
          askImage: true,
          imageTargetMemberId: member.id,
          source: 'ask-image-button',
        },
        createdAt: isoNow(),
      };
      const nextGroup = appendMessage(latest, userMessage);
      if (!nextGroup) {
        notify('发送失败：群聊数据无效。', 'error');
        return;
      }
      const storedTrigger = (nextGroup.messages || []).find((message) => message.id === userMessage.id) || userMessage;
      commitGroups((previous) => replaceGroupInList(previous, nextGroup));
      setDrawer(null);
      setMembersOpen(false);
      setReplyToId('');
      setMention(null);
      setMentionIndex(0);
      stickRef.current = true;
      setAtBottom(true);
      requestAnimationFrame(() => textareaRef.current?.focus());
      await runBurstFlow({ groupInput: nextGroup, triggerMessage: storedTrigger });
    } finally {
      submittingRef.current = false;
    }
  }

  async function handleStop() {
    if (!activeGroupId) return;
    const groupId = activeGroupId;
    const token = burstRef.current && burstRef.current.groupId === groupId ? burstRef.current : null;
    setStoppingGroupId(groupId);
    try { token?.controller?.abort?.(); } catch { /* ignore */ }
    if (typeof cancelBurst === 'function') {
      try { await cancelBurst(groupId); } catch { /* G04 cancelGroupBurst 失败时仍保留已生成内容 */ }
    }
    // 立即把仍在流式的消息标为已停止，避免等待 IPC/执行器收尾时输入框一直显示“停止本轮”。
    stopStreamingInGroup(groupId);
    setTyping((previous) => (previous.groupId === groupId ? { groupId: '', memberId: '', name: '' } : previous));
    if (!token) {
      // 执行器实例已不在（例如切换页面后回来），没有 finally 可清状态；稍后自动恢复输入。
      setTimeout(() => {
        setBusyGroupId((previous) => (previous === groupId ? '' : previous));
        setStoppingGroupId((previous) => (previous === groupId ? '' : previous));
      }, 1200);
    }
  }

  async function handleRetryMessage(message) {
    if (!group || !message) return;
    if (busyGlobally || burstRef.current) {
      notify('当前有群聊回复正在生成，请等待完成或先停止本轮。', 'info');
      return;
    }
    if (!membersById.has(message.senderId)) {
      notify('这条消息对应的成员已不在群里，无法重试。', 'info');
      return;
    }
    if (!runnerReady) {
      setRunnerMissing(true);
      notify('群聊执行器尚未接入，暂时不能重试单条回复。', 'info', 4500);
      return;
    }
    const latest = groupsRef.current.find((item) => item.id === activeGroupId) || group;
    await runBurstFlow({ groupInput: latest, onlyMemberId: message.senderId, failedMessageId: message.id });
  }

  /* ---------- G07 群管理与消息互动 ---------- */

  function currentActiveGroup() {
    return groupsRef.current.find((item) => item.id === activeGroupIdRef.current)
      || groupsRef.current.find((item) => item.id === group?.id)
      || null;
  }

  function applyGroupActionResult(result, fallbackError = '操作失败。') {
    if (!result || typeof result !== 'object') {
      notify(fallbackError, 'error');
      return null;
    }
    if (!result.ok) {
      notify(result.error || fallbackError, 'error');
      return null;
    }
    if (result.changed && result.group) {
      commitGroups((previous) => replaceGroupInList(previous, result.group));
    }
    return result;
  }

  /**
   * G07 变更（公告/成员/删除/撤回/拍一拍）会追加系统消息。
   * AI 正在流式回复时 runner 会用自己快照里的 messages 覆盖本地消息，先阻止这类操作，避免系统消息丢失。
   */
  function ensureIdleForNotice(actionLabel) {
    if (!activeBusy) return true;
    notify(`AI 正在回复，请等本轮结束或先停止本轮，再${actionLabel}。`, 'info', 4500);
    return false;
  }

  function jumpToMessage(messageId) {
    const id = String(messageId || '').trim();
    if (!id) return;
    const list = messageListRef.current;
    const target = list
      ? Array.from(list.querySelectorAll('[data-message-id]')).find((node) => node.getAttribute('data-message-id') === id)
      : null;
    if (!target) {
      notify('这条消息已不在群聊中，可能已被删除。', 'info');
      return;
    }
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setFlashMessageId(id);
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    flashTimerRef.current = setTimeout(() => {
      setFlashMessageId('');
      flashTimerRef.current = null;
    }, 1500);
  }

  function handleReplyMessage(messageId) {
    const latest = currentActiveGroup();
    if (!latest) return;
    const target = (latest.messages || []).find((message) => message.id === messageId);
    if (!target) {
      notify('这条消息已不存在，无法引用。', 'info');
      return;
    }
    setReplyToId(target.id);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  function handleDeleteMessage(messageId) {
    if (!ensureIdleForNotice('删除消息')) return;
    const latest = currentActiveGroup();
    if (!latest) return;
    const result = deleteGroupMessage(latest, messageId, { actorId: 'user' });
    if (!result.ok) {
      notify(result.error || '删除消息失败。', 'error');
      return;
    }
    if (!result.changed) return;
    commitGroups((previous) => replaceGroupInList(previous, result.group));
    if (replyToId === messageId) setReplyToId('');
    if (flashMessageId === messageId) setFlashMessageId('');
  }

  function handleRecallMessage(messageId) {
    if (!ensureIdleForNotice('撤回消息')) return;
    const latest = currentActiveGroup();
    if (!latest) return;
    const result = recallGroupMessage(latest, messageId, { actorId: 'user' });
    if (!result.ok) {
      notify(result.error || '撤回消息失败。', 'error');
      return;
    }
    if (!result.changed) return;
    commitGroups((previous) => replaceGroupInList(previous, result.group));
    if (replyToId === messageId) setReplyToId('');
    if (flashMessageId === messageId) setFlashMessageId('');
  }

  function handlePinMessage(messageId) {
    const latest = currentActiveGroup();
    if (!latest) return;
    const result = setPinnedMessage(latest, messageId, true, { actorId: 'user' });
    if (!result.ok) {
      notify(result.error || '置顶消息失败。', 'error');
      return;
    }
    if (result.changed) commitGroups((previous) => replaceGroupInList(previous, result.group));
    if (result.evictedMessageIds?.length) notify('置顶消息已满，已自动取消最早的一条置顶。', 'info');
  }

  function handleUnpinMessage(messageId) {
    const latest = currentActiveGroup();
    if (!latest) return;
    const result = setPinnedMessage(latest, messageId, false, { actorId: 'user' });
    if (!result.ok) {
      notify(result.error || '取消置顶失败。', 'error');
      return;
    }
    if (result.changed) commitGroups((previous) => replaceGroupInList(previous, result.group));
  }

  function handleToggleMemberMute(memberId, nextMuted) {
    if (!ensureIdleForNotice('管理成员')) return;
    const latest = currentActiveGroup();
    if (!latest) return;
    const result = nextMuted
      ? muteMember(latest, memberId, { actorId: 'user' })
      : unmuteMember(latest, memberId, { actorId: 'user' });
    applyGroupActionResult(result, nextMuted ? '禁言成员失败。' : '解除禁言失败。');
  }

  function handleKickMember(memberId) {
    if (!ensureIdleForNotice('管理成员')) return;
    const latest = currentActiveGroup();
    if (!latest) return;
    const result = applyGroupActionResult(
      kickMember(latest, memberId, { actorId: 'user' }),
      '移除成员失败。',
    );
    if (result?.empty) notify(result.warning || '群聊现在没有 AI 成员了。', 'info', 4500);
  }

  function handlePatMember(memberId) {
    if (!ensureIdleForNotice('拍一拍')) return;
    const latest = currentActiveGroup();
    if (!latest) return;
    const result = applyGroupActionResult(
      patMember(latest, memberId, { actorId: 'user' }),
      '拍一拍失败。',
    );
    if (result?.warning) notify(result.warning, 'info', 4000);
  }

  async function handleSaveAnnouncement(value) {
    if (activeBusy) throw new Error('AI 正在回复，请等本轮结束或先停止本轮，再修改群公告。');
    const latest = currentActiveGroup();
    if (!latest) throw new Error('群聊不存在或已被删除。');
    const result = updateGroupAnnouncement(latest, value, { actorId: 'user' });
    if (!result.ok) throw new Error(result.error || '更新群公告失败。');
    if (result.changed) commitGroups((previous) => replaceGroupInList(previous, result.group));
  }

  /* ---------- 成员小手机 / 群图片 ---------- */

  function openMemberDrawer(memberOrId, tab = 'profile', options = {}) {
    const id = typeof memberOrId === 'string' ? memberOrId : memberOrId?.id;
    if (!id || !group) return;
    const whisperId = String(options?.whisperId || '').trim();
    setMembersOpen(false);
    // seq 让同一成员重新被打开时也能重置到指定 app/密语线程（key 不再因 tab 变化重挂载）。
    setDrawer((previous) => ({
      memberId: id,
      tab,
      whisperId,
      seq: (Number(previous?.seq) || 0) + 1,
    }));
  }

  function handleOpenMemberProfile(memberId) {
    const target = membersById.get(memberId);
    if (target) openMemberDrawer(target, 'profile');
  }

  function handleOpenMemberPrivate(memberId) {
    const target = membersById.get(memberId);
    if (target) openMemberDrawer(target, 'private');
  }

  function handleDrawerMention(member) {
    if (!member) return;
    setDrawer(null);
    insertMemberMention(member);
  }

  function openWhisperForMember(targetId, fallbackMember, threadId = '') {
    const target = targetId ? membersById.get(targetId) : null;
    const openTarget = target || fallbackMember;
    if (openTarget) openMemberDrawer(openTarget, 'whisper', { whisperId: threadId });
  }

  function handleSaveMemberProfile(memberId, patch) {
    if (!group || !memberId || !patch || typeof patch !== 'object') return;
    const clean = {};
    if (Object.prototype.hasOwnProperty.call(patch, 'signature')) clean.signature = String(patch.signature || '').trim().slice(0, 120);
    if (Object.prototype.hasOwnProperty.call(patch, 'bio')) clean.bio = String(patch.bio || '').trim().slice(0, 600);
    if (Object.prototype.hasOwnProperty.call(patch, 'tags')) {
      clean.tags = (Array.isArray(patch.tags) ? patch.tags : [])
        .map((tag) => String(tag || '').trim())
        .filter(Boolean)
        .slice(0, 12);
    }
    clean.updatedAt = isoNow();
    const targetGroupId = group.id;
    let found = false;
    commitGroups((previous) => previous.map((item) => {
      if (item.id !== targetGroupId) return item;
      const list = Array.isArray(item.members) ? item.members : [];
      if (!list.some((entry) => entry.id === memberId)) return item;
      found = true;
      return {
        ...item,
        members: list.map((entry) => {
          if (entry.id !== memberId) return entry;
          const currentProfile = entry.profile && typeof entry.profile === 'object' ? entry.profile : {};
          return { ...entry, profile: { ...currentProfile, ...clean } };
        }),
        updatedAt: isoNow(),
      };
    }));
    if (found) notify('成员资料已保存。', 'success');
  }

  /** 把消息/相册里的图片引用解析成 state.images 对象或临时对象（只有 file 时用本地图片协议预览）。 */
  function resolveImageObject(imageLike) {
    if (!imageLike) return null;
    if (typeof imageLike === 'string') return resolveImageObject({ imageId: imageLike, file: imageLike });
    const imageId = String(imageLike.imageId || imageLike.id || '').trim();
    const found = imageId ? stateImagesById.get(imageId) : null;
    if (found) return { image: found, source: 'state' };
    const file = String(imageLike.file || '').trim();
    if (!imageId && !file) return null;
    const temp = {
      id: imageId || `group-image-${file}`,
      file: file || (imageId.includes('.') ? imageId : ''),
      title: imageLike.title || '',
      prompt: imageLike.prompt || '',
      width: imageLike.width || 0,
      height: imageLike.height || 0,
    };
    return { image: temp, source: 'temp' };
  }

  function openImageObject(imageLike) {
    const resolved = resolveImageObject(imageLike);
    if (!resolved) {
      notify('图片文件不可用。', 'info');
      return;
    }
    if (typeof onOpenImage === 'function') {
      onOpenImage(resolved.image);
      return;
    }
    const src = imageSrc(resolved.image);
    if (!src) {
      notify('图片文件不可用。', 'info');
      return;
    }
    setImagePreview({ image: resolved.image, src, caption: resolved.image.title || '' });
  }

  function renderMessageImage(imageInput, message, index) {
    const image = typeof imageInput === 'string' ? { file: imageInput } : imageInput;
    if (!image || typeof image !== 'object') return null;
    // T42：模型漏图后的兜底补图在图片卡片上标注来源，避免和模型主动发图混淆。
    const isFallbackImage = Boolean(image.fallback === true || message?.meta?.imageFallback === true);
    const status = image.status === 'queued' || image.status === 'running' || image.status === 'error' ? image.status : 'done';
    const key = `${message.id}-img-${image.imageId || image.id || index}`;
    const title = image.title || '';
    if (status === 'queued' || status === 'running') {
      return (
        <div className={`group-msg-image is-loading is-${status}`} key={key} title={title || (status === 'queued' ? '排队中' : '生成中')}>
          <LoaderCircle className="spin" size={20} aria-hidden="true" />
          <span>{status === 'queued' ? '排队中…' : '生成中…'}</span>
          {title ? <em>{title}</em> : null}
        </div>
      );
    }
    if (status === 'error') {
      const retryable = typeof onRetryGroupImage === 'function' && message.id;
      const imageKey = image.imageId || image.id || '';
      return (
        <div className="group-msg-image is-error" key={key} title={image.error || '生成失败'}>
          <CircleAlert size={18} aria-hidden="true" />
          <span>生成失败</span>
          {title ? <em>{title}</em> : null}
          {retryable ? (
            <button
              type="button"
              className="group-msg-image-retry"
              title="重试这张图片"
              disabled={activeBusy}
              onClick={() => onRetryGroupImage(group?.id || '', message.id, imageKey)}
            >
              <RefreshCw size={11} aria-hidden="true" />重试
            </button>
          ) : null}
        </div>
      );
    }
    const resolved = resolveImageObject(image);
    const src = resolved ? imageSrc(resolved.image) : '';
    if (!src) {
      return (
        <div className="group-msg-image is-missing" key={key}>
          <CircleAlert size={16} aria-hidden="true" />
          <span>图片不可用</span>
        </div>
      );
    }
    return (
      <button
        type="button"
        className="group-msg-image is-done"
        key={key}
        title={title || '查看大图'}
        onClick={() => openImageObject(image)}
      >
        <img src={src} alt={title || '群聊图片'} loading="lazy" />
        {title ? <span className="group-msg-image-cap">{title}</span> : null}
        {isFallbackImage ? <span className="group-msg-image-fallback" title="模型漏图后由系统按角色外观补的兜底图">兜底补图</span> : null}
      </button>
    );
  }

  function renderMessageImages(message) {
    const list = Array.isArray(message?.images) ? message.images.filter(Boolean) : [];
    if (!list.length) return null;
    const layoutClass = list.length === 1 ? 'is-single' : (list.length <= 4 ? 'is-grid' : 'is-grid is-many');
    return (
      <div className={`group-msg-images ${layoutClass}`}>
        {list.map((image, index) => renderMessageImage(image, message, index))}
      </div>
    );
  }

  function renderMessageWhispers(message, fallbackMember) {
    const list = Array.isArray(message?.meta?.whispers) ? message.meta.whispers.filter(Boolean) : [];
    if (!list.length) return null;
    const sourceId = String(fallbackMember?.id || message?.senderId || '');
    return (
      <div className="group-msg-whispers">
        {list.map((item, index) => {
          const targetId = String(item?.toMemberId || '');
          const targetName = item?.toName || (targetId ? (membersById.get(targetId)?.name || '对方') : '对方');
          const threadId = String(item?.threadId || item?.fromThreadId || '').trim()
            || (sourceId && targetId ? (findWhisperThread(privateThreads, group?.id || '', sourceId, targetId)?.id || '') : '');
          return (
            <button
              type="button"
              className="group-whisper-chip"
              key={`${message.id}-whisper-${targetId || index}`}
              title="点击查看密语"
              onClick={() => openWhisperForMember(targetId, fallbackMember, threadId)}
            >
              <Lock size={11} aria-hidden="true" />
              <span>对 {targetName} 说了悄悄话</span>
            </button>
          );
        })}
      </div>
    );
  }

  /* ---------- 消息渲染 ---------- */

  const thinkingMemberIds = useMemo(() => {
    const ids = new Set(streamingMessages.map((message) => message.senderId).filter(Boolean));
    if (typingForGroup.memberId) ids.add(typingForGroup.memberId);
    return ids;
  }, [streamingMessages, typingForGroup.memberId]);

  function renderMessage(message) {
    const senderType = message.senderType || (message.senderId === 'user' ? 'user' : (message.senderId === 'system' ? 'system' : 'bot'));
    const streaming = isStreamingMessage(message);
    const time = message.createdAt ? timeLabel(message.createdAt) : '';
    const mentionMe = senderType !== 'system' && isMessageMentioning(message, 'user', { group });
    const pinned = isPinnedMessage(group, message.id);
    const mentionClass = mentionMe ? ' group-g07-mentioned' : '';
    const flashClass = flashMessageId === message.id ? ' group-g07-flash' : '';
    if (senderType === 'system') {
      const systemPermissions = {
        ...getMessagePermissions(group, message, 'user'),
        canReply: false,
        canRecall: false,
        canPin: false,
      };
      const isPlaceholder = message.meta?.summaryPlaceholder === true;
      return (
        <div
          className={`group-msg group-msg-system ${message.status === 'error' ? 'is-error' : ''}${flashClass}`}
          key={message.id}
          data-message-id={message.id}
        >
          <span className="group-msg-system-text">{message.status === 'error' ? chatErrorText(message.content) : message.content}</span>
          {time && <time>{time}</time>}
          {!isPlaceholder && !streaming ? (
            <span className="group-g07-system-tools">
              <GroupMessageActions
                group={group}
                message={message}
                permissions={systemPermissions}
                onDelete={handleDeleteMessage}
                busy={activeBusy || stopping}
                compact
                menu
              />
            </span>
          ) : null}
        </div>
      );
    }
    if (senderType === 'user') {
      return (
        <div
          className={`group-msg group-msg-user${mentionClass}${flashClass}`}
          key={message.id}
          data-message-id={message.id}
        >
          <div className="group-msg-main">
            <div className="group-msg-meta">
              <b>{message.senderName || settings.userName || '群主'}</b>
              {time && <time>{time}</time>}
              {pinned ? <em className="group-msg-flag">置顶</em> : null}
              <GroupMentionBadge message={message} viewerId="user" group={group} />
            </div>
            {message.replyTo ? (
              <GroupReplyQuote group={group} replyTo={message.replyTo} onJump={jumpToMessage} />
            ) : null}
            <div className="group-msg-bubble group-msg-user-bubble">{message.content}</div>
            {renderMessageImages(message)}
            <div className="group-g07-msg-tools">
              <GroupMessageActions
                group={group}
                message={message}
                pinned={pinned}
                onReply={handleReplyMessage}
                onDelete={handleDeleteMessage}
                onRecall={handleRecallMessage}
                onPin={handlePinMessage}
                onUnpin={handleUnpinMessage}
                compact
                menu
                busy={activeBusy || stopping}
              />
            </div>
          </div>
          <span className="group-msg-avatar group-msg-user-avatar" aria-hidden="true">{String(message.senderName || settings.userName || '你').trim().slice(0, 1) || '你'}</span>
        </div>
      );
    }
    const member = membersById.get(message.senderId);
    const persona = member ? personaById.get(member.personaId) : null;
    const senderName = message.senderName || member?.name || persona?.name || 'AI';
    // 单张角色卡/自动识别成员共享 GM 卡：消息头不再显示“角色卡：星澄学园”，避免误以为成员是这张卡。
    const showRoleCard = Boolean(persona?.name)
      && persona.name !== senderName
      && !sharedCardMode
      && member?.autoDetected !== true
      && member?.source !== 'worldbook';
    const modelLabel = message.meta?.model || member?.model || (member?.providerId ? providerById.get(member.providerId)?.model : '') || '';
    const provider = member?.providerId ? providerById.get(member.providerId) : null;
    const errorText = message.error ? chatErrorText(message.error) : '';
    return (
      <div
        className={`group-msg group-msg-bot${mentionClass}${flashClass}`}
        key={message.id}
        data-message-id={message.id}
      >
        {member ? (
          <button
            type="button"
            className="group-msg-avatar-btn"
            title={`查看 ${senderName} 的小手机`}
            aria-label={`查看 ${senderName} 的小手机`}
            onClick={() => openMemberDrawer(member, 'profile')}
          >
            <MemberAvatar member={member} persona={persona} size={32} />
            <UnreadDot count={memberUnreadById.get(member.id)} />
          </button>
        ) : (
          <span className="group-msg-avatar-btn is-static">
            <MemberAvatar member={{ name: senderName, avatar: '', color: '' }} persona={persona} size={32} />
          </span>
        )}
        <div className="group-msg-main">
          <div className="group-msg-meta">
            {member ? (
              <button
                type="button"
                className="group-msg-sender"
                title={`查看 ${senderName} 的小手机`}
                onClick={() => openMemberDrawer(member, 'profile')}
              >
                <b>{senderName}</b>
              </button>
            ) : <b>{senderName}</b>}
            {showRoleCard ? <span className="group-msg-rolecard">角色卡：{persona.name}</span> : null}
            {time && <time>{time}</time>}
            {provider?.name ? <em className="group-msg-api" title={`接口：${provider.name}`}>{provider.name}{modelLabel ? ` · ${modelLabel}` : ''}</em> : (modelLabel ? <em className="group-msg-api">{modelLabel}</em> : null)}
            {streaming ? <em className="group-msg-flag streaming"><LoaderCircle className="spin" size={11} aria-hidden="true" />输入中</em> : null}
            {message.status === 'stopped' ? <em className="group-msg-flag">已停止</em> : null}
            {message.status === 'error' ? <em className="group-msg-flag error">失败</em> : null}
            {pinned ? <em className="group-msg-flag">置顶</em> : null}
            {message.meta?.imageFallback ? <em className="group-msg-flag fallback" title="模型漏图后由系统按角色外观补的兜底图">兜底补图</em> : null}
            <GroupMentionBadge message={message} viewerId="user" group={group} />
          </div>
          {message.replyTo ? (
            <GroupReplyQuote group={group} replyTo={message.replyTo} onJump={jumpToMessage} />
          ) : null}
          {(message.content || streaming) && (
            <div className={`group-msg-bubble group-msg-bot-bubble ${streaming ? 'is-streaming' : ''}`}>
              {message.content ? <Markdown content={message.content} renderHtml={settings.renderHtmlBlocks !== false && !streaming} /> : (streaming ? <span className="group-typing-dots" aria-hidden="true"><i /><i /><i /></span> : null)}
              {streaming ? <span className="group-stream-cursor" aria-hidden="true">▍</span> : null}
            </div>
          )}
          {renderMessageImages(message)}
          {renderMessageWhispers(message, member || null)}
          {errorText && (
            <div className="group-msg-error" role="alert">
              <CircleAlert size={13} aria-hidden="true" />
              <span>{errorText}</span>
              {message.senderId && membersById.has(message.senderId) && (
                <button type="button" className="group-msg-retry" onClick={() => handleRetryMessage(message)} disabled={busyGlobally}>
                  <RefreshCw size={12} aria-hidden="true" />重试
                </button>
              )}
            </div>
          )}
          {message.status === 'error' && !errorText && message.senderId && membersById.has(message.senderId) && (
            <div className="group-msg-error" role="alert">
              <CircleAlert size={13} aria-hidden="true" />
              <span>这条回复失败了，可以重试。</span>
              <button type="button" className="group-msg-retry" onClick={() => handleRetryMessage(message)} disabled={busyGlobally}>
                <RefreshCw size={12} aria-hidden="true" />重试
              </button>
            </div>
          )}
          {!streaming ? (
            <div className="group-g07-msg-tools">
              <GroupMessageActions
                group={group}
                message={message}
                pinned={pinned}
                onReply={handleReplyMessage}
                onDelete={handleDeleteMessage}
                onRecall={handleRecallMessage}
                onPin={handlePinMessage}
                onUnpin={handleUnpinMessage}
                onAskImage={member ? () => handleAskMemberImage(member) : undefined}
                compact
                menu
                busy={activeBusy || stopping}
              />
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  /* ---------- 空群 / 无群页面 ---------- */

  if (!group) {
    return (
      <main className="group-chat-page tavo-group-chat" aria-label="群聊">
        <header className="group-chat-head group-landing-head">
          <button type="button" className="group-icon-btn" title="返回单聊" aria-label="返回单聊" onClick={() => (onBackToChat || onBack)?.()}><ChevronLeft size={18} aria-hidden="true" /></button>
          <div className="group-landing-title">
            <span className="eyebrow">GROUP CHAT</span>
            <h1>群聊</h1>
          </div>
        </header>
        <div className="group-landing">
          <span className="group-landing-icon"><Users size={26} aria-hidden="true" /></span>
          <h2>选好成员，开个群聊</h2>
          <p>先选成员：可直接选已有角色卡，也可让软件从世界书识别。每个成员可以绑定不同的接口和模型；群里只有你是真人，AI 成员之间也可以互相聊天。</p>
          {!personas.length && (
            <p className="group-landing-warn"><CircleAlert size={14} aria-hidden="true" />还没有角色卡：可以直接从世界书识别角色，或先去「角色中心」新建/导入角色卡。</p>
          )}
          {!chatProviders.length && (
            <p className="group-landing-warn"><CircleAlert size={14} aria-hidden="true" />还没有可用的聊天接口，建群后需要先配置接口才能收到 AI 回复。</p>
          )}
          <div className="group-landing-actions">
            <button type="button" className="group-primary-btn" onClick={() => openEditor({ mode: 'create' })}><Plus size={14} aria-hidden="true" />新建群聊</button>
            {!chatProviders.length && (
              <button type="button" className="group-secondary-btn" onClick={() => onOpenSettings?.('models', 'chat-api')}><Settings2 size={14} aria-hidden="true" />配置接口</button>
            )}
            {!personas.length && (
              <button type="button" className="group-secondary-btn" onClick={() => onOpenSettings?.('characters')}><Bot size={14} aria-hidden="true" />去角色中心</button>
            )}
            <button type="button" className="group-secondary-btn" onClick={() => (onBackToChat || onBack)?.()}><ChevronLeft size={14} aria-hidden="true" />返回单聊</button>
          </div>
        </div>
        {editor && (
          <GroupEditorModal
            mode="create"
            group={null}
            personas={personas}
            providers={providers}
            settings={settings}
            worldBooks={worldBooks}
            onClose={() => setEditor(null)}
            onSave={handleSaveGroup}
            onOpenCharacters={() => onOpenSettings?.('characters')}
            onOpenSettings={onOpenSettings}
            onGenerateAvatars={onGenerateAvatars}
            onToast={notify}
          />
        )}
      </main>
    );
  }

  const activeEditorGroup = editor?.mode === 'edit' ? safeGroups.find((item) => item.id === editor.groupId) || null : null;
  const drawerMember = drawer && group ? (members.find((item) => item.id === drawer.memberId) || null) : null;

  return (
    <main className="group-chat-page tavo-group-chat" aria-label={`群聊：${group.name || '未命名群聊'}`}>
      <header className="group-chat-head">
        <button type="button" className="group-icon-btn" title="返回单聊" aria-label="返回单聊" onClick={() => (onBackToChat || onBack)?.()}><ChevronLeft size={18} aria-hidden="true" /></button>
        <GroupAvatar group={group} members={members} personaById={personaById} size={36} />
        <div className="group-head-copy">
          <div className="group-head-title">
            <h1 title={group.name || '未命名群聊'}>{group.name || '未命名群聊'}</h1>
            {activeBusy && <span className="group-head-busy"><LoaderCircle className="spin" size={12} aria-hidden="true" />{activeStreaming ? '正在回复…' : '正在组织发言…'}</span>}
          </div>
          <span className="group-head-meta">
            <Users size={12} aria-hidden="true" />{members.length} 位成员
            <span className="group-head-dot" aria-hidden="true">·</span>
            本轮最多 {turnLimit} 条 AI 发言
          </span>
        </div>
        <div className="group-head-actions">
          <button
            type="button"
            className={`group-head-btn group-members-toggle ${membersOpen ? 'on' : ''}`}
            title={membersOpen ? '收起成员' : '查看成员'}
            aria-label={membersOpen ? '收起成员' : '查看成员'}
            aria-expanded={membersOpen}
            aria-controls="group-members-panel"
            onClick={() => setMembersOpen((open) => !open)}
          >
            <Users size={14} aria-hidden="true" /><span>成员</span>
          </button>
          <button type="button" className="group-head-btn" title="群聊设置" aria-label="群聊设置" onClick={() => openEditor({ mode: 'edit', groupId: group.id })}>
            <Settings2 size={14} aria-hidden="true" /><span>群设置</span>
          </button>
        </div>
      </header>

      {/* T42：顶部可见当前回复模式 / AI 互聊 / 发图模式，点击直达对应设置页签。 */}
      <div className="group-mode-bar" aria-label="当前回复与发图模式">
        <button
          type="button"
          className="group-mode-chip"
          title={`当前回复模式：${replyModeLabel}。点击打开「互动」设置修改。`}
          onClick={() => openEditor({ mode: 'edit', groupId: group.id, tab: 'interaction' })}
        >
          <span className="group-mode-chip-label">回复</span>
          <b>{replyModeLabel}</b>
          <span className="group-mode-sep" aria-hidden="true">·</span>
          <b>{botToBotOn ? '互聊开' : '互聊关'}</b>
          <em>调整</em>
        </button>
        <button
          type="button"
          className="group-mode-chip"
          title={`当前发图设置：${imageSettingsSummary.summary}。点击打开「高级」设置修改。`}
          onClick={() => openEditor({ mode: 'edit', groupId: group.id, tab: 'advanced' })}
        >
          <span className="group-mode-chip-label">发图</span>
          <b>{imageSettingsSummary.modeLabel}</b>
          {imageSettingsSummary.mode === 'auto' ? (
            <span className="group-mode-sub">{imageSettingsSummary.frequencyLabel}频 · 每轮最多 1 张主动图 · 冷却 {imageSettingsSummary.cooldown} 轮</span>
          ) : (imageSettingsSummary.mode === 'asked' ? (
            <span className="group-mode-sub">每轮最多 1 张 · 冷却 {imageSettingsSummary.cooldown} 轮</span>
          ) : null)}
          <em>调整</em>
        </button>
        <span className="group-mode-summary">每轮最多 {turnLimit} 条 AI 发言</span>
      </div>

      {/* 群公告收成一条细条：有公告时显示摘要，点击展开查看/编辑；不再占用顶部按钮位。 */}
      <div className={`group-announcement-bar${announcementOpen ? ' is-open' : ''}`}>
        <button
          type="button"
          className="group-announcement-toggle"
          title={announcementOpen ? '收起群公告' : '查看群公告'}
          aria-expanded={announcementOpen}
          aria-controls="group-announcement-panel"
          onClick={() => setAnnouncementOpen((open) => !open)}
        >
          <Megaphone size={13} aria-hidden="true" />
          <b>群公告</b>
          <span className="group-announcement-preview">{group.announcement || '暂无公告，点击添加'}</span>
          <ChevronDown size={14} className="group-announcement-chevron" aria-hidden="true" />
        </button>
        {announcementOpen && (
          <div className="group-g07-announcement-wrap">
            <GroupAnnouncementPanel
              group={group}
              actorId="user"
              canEdit
              panelId="group-announcement-panel"
              onSaveAnnouncement={handleSaveAnnouncement}
              onClose={() => setAnnouncementOpen(false)}
            />
          </div>
        )}
      </div>

      {!chatProviders.length && (
        <div className="group-chat-banner" role="status">
          <CircleAlert size={16} aria-hidden="true" />
          <div>
            <b>还没有可用的聊天接口</b>
            <span>群聊需要至少一个“聊天”类型的接口。给成员选好接口和模型后，才能收到 AI 回复。</span>
          </div>
          <button type="button" className="group-primary-btn" onClick={() => onOpenSettings?.('models', 'chat-api')}>
            <Settings2 size={13} aria-hidden="true" />配置接口
          </button>
        </div>
      )}

      {!runnerReady && (
        <div className="group-chat-banner subtle" role="status">
          <Info size={16} aria-hidden="true" />
          <div>
            <b>群聊执行器尚未接入</b>
            <span>现在可以建群、保存消息和准备成员；AI 回复需要接入 G04 的 runGroupBurst（或由主程序传入 runBurst）。</span>
          </div>
        </div>
      )}

      {runnerMissing && (
        <div className="group-chat-banner subtle" role="status">
          <Info size={16} aria-hidden="true" />
          <div><b>消息已保存</b><span>群聊执行器还没有就绪，本条消息暂时不会收到 AI 回复。</span></div>
        </div>
      )}

      <div className="group-chat-body">
        <section className="group-chat-center" aria-label="群消息">
          <div className="group-g07-pinned-wrap">
            <GroupPinnedPanel
              group={group}
              canManage
              onJump={jumpToMessage}
              onUnpin={handleUnpinMessage}
              hideWhenEmpty
            />
          </div>
          <div className="group-message-list" ref={messageListRef} onScroll={handleMessageScroll}>
            <div className="group-messages-inner">
              {hiddenMessageCount > 0 ? (
                <div className="group-load-earlier-wrap">
                  <button type="button" className="group-load-earlier-btn" onClick={loadEarlierMessages}>
                    显示更早的 {Math.min(DEFAULT_GROUP_MESSAGE_WINDOW, hiddenMessageCount)} 条消息（还有 {hiddenMessageCount} 条）
                  </button>
                </div>
              ) : null}
              {visibleMessages.length > 0 ? displayedMessages.map(renderMessage) : (
                <div className="group-chat-empty">
                  {!members.length ? (
                    <>
                      <span className="group-chat-empty-icon"><Users size={24} aria-hidden="true" /></span>
                      <b>这个群还没有 AI 成员</b>
                      <span>先选成员：可直接选已有角色卡，也可让软件从世界书识别。打开「群设置」添加或勾选成员，再开始聊天。</span>
                      <button type="button" className="group-primary-btn" onClick={() => openEditor({ mode: 'edit', groupId: group.id })}>
                        <Pencil size={14} aria-hidden="true" />编辑群与成员
                      </button>
                    </>
                  ) : (
                    <>
                      <GroupAvatar group={group} members={members} personaById={personaById} size={52} />
                      <b>「{group.name || '未命名群聊'}」已就绪</b>
                      <span>发一条消息开始群聊，输入 @ 可以指定某个成员先回答；成员之间也可以互相接话。</span>
                    </>
                  )}
                </div>
              )}
              <div ref={messageEndRef} />
            </div>
          </div>
          {!atBottom && visibleMessages.length > 0 ? (
            <button type="button" className="group-chat-jump" title="回到底部" aria-label="回到底部" onClick={scrollToBottom}>
              <ChevronDown size={17} aria-hidden="true" />
            </button>
          ) : null}
          {typingLabel && (
            <div className="group-typing-line" role="status" aria-live="polite">
              <span className="group-typing-dots" aria-hidden="true"><i /><i /><i /></span>
              {typingLabel}
            </div>
          )}
          <div className="group-composer-wrap">
            {mentionModeWarning ? (
              <div className="group-composer-warn" role="status">
                <Info size={13} aria-hidden="true" />
                <span>当前是「仅 @ 回复」模式：这条消息没有 @ 任何成员，发送后不会触发 AI 回复。</span>
              </div>
            ) : null}
            {replyToId ? (
              <GroupReplyBar
                group={group}
                replyTo={replyToId}
                onClear={() => setReplyToId('')}
                onJump={jumpToMessage}
              />
            ) : null}
            <div className="group-composer">
              {mentionOpen && (
                <div className="group-mention-menu" role="listbox" aria-label="@ 群成员">
                  {mentionCandidates.map((candidate, index) => (
                    <button
                      key={candidate.key}
                      type="button"
                      role="option"
                      aria-selected={index === safeMentionIndex}
                      className={`group-mention-item ${index === safeMentionIndex ? 'active' : ''}`}
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => setMentionIndex(index)}
                      onClick={() => chooseMention(candidate)}
                    >
                      {candidate.memberId ? (
                        <MemberAvatar member={membersById.get(candidate.memberId)} persona={personaById.get(membersById.get(candidate.memberId)?.personaId)} size={22} />
                      ) : <span className="group-mention-all" aria-hidden="true"><Users size={13} /></span>}
                      <span>@{candidate.label}</span>
                      {candidate.sub ? <small>{candidate.sub}</small> : null}
                    </button>
                  ))}
                </div>
              )}
              <textarea
                ref={textareaRef}
                className="group-composer-input"
                value={text}
                rows={1}
                placeholder={composerPlaceholder}
                aria-label="群消息输入框"
                onChange={handleTextChange}
                onKeyDown={handleComposerKeyDown}
                onClick={updateMentionFromCaret}
                onKeyUp={(event) => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) updateMentionFromCaret(); }}
                onBlur={() => setMention(null)}
              />
              <div className="group-composer-foot">
                <div className="group-composer-hints">
                  <button type="button" className="group-hint-btn" title="提及成员" onClick={insertMentionToken}>
                    <AtSign size={14} aria-hidden="true" /><span>@成员</span>
                  </button>
                  <span className="group-composer-note" title="本轮预计调用次数上限；主动发图与头像生成另按生图接口计费，不含在聊天 token 内">
                    {enabledMembers.length ? `${replyModeLabel} · ${enabledMembers.length} 位成员可发言 · 本轮最多 ${turnLimit} 条 AI 发言` : (members.length ? '没有可发言的成员' : '还没有成员')}
                  </span>
                </div>
                <div className="group-composer-actions">
                  <span className="group-composer-keyhint">Enter 发送 · Shift + Enter 换行</span>
                  {activeBusy ? (
                    <button type="button" className="group-send-btn stop" title="停止本轮" onClick={handleStop} disabled={stopping}>
                      <Square size={13} aria-hidden="true" /><span>{stopping ? '正在停止…' : '停止本轮'}</span>
                    </button>
                  ) : (
                    <button type="button" className="group-send-btn" title={sendBlockedReason || '发送消息'} onClick={handleSend} disabled={sendDisabled}>
                      <Send size={15} aria-hidden="true" /><span>发送</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>

        {membersOpen ? (
          <button type="button" className="group-members-scrim" aria-label="关闭成员面板" onClick={() => setMembersOpen(false)} />
        ) : null}
        <aside id="group-members-panel" className={`group-members-panel ${membersOpen ? 'is-open' : ''}`} aria-label="群成员">
          <div className="group-members-head">
            <Users size={14} aria-hidden="true" />
            <b>群成员</b>
            <span>{members.length}</span>
            <button type="button" className="group-icon-btn group-members-close" title="收起成员" aria-label="收起成员" onClick={() => setMembersOpen(false)}><X size={14} aria-hidden="true" /></button>
          </div>
          <div className="group-members-list">
            {members.length > 0 ? members.map((member) => {
              const persona = personaById.get(member.personaId);
              const provider = providerById.get(member.providerId);
              const thinking = thinkingMemberIds.has(member.id);
              const memberName = member.name || persona?.name || '未命名成员';
              const showRoleCard = Boolean(persona)
                && member.personaId !== group.personaId
                && member.autoDetected !== true
                && member.source !== 'worldbook'
                && persona.name !== memberName;
              const providerText = provider
                ? `${provider.name || '未命名接口'} · ${member.model || provider.model || '默认模型'}`
                : (member.providerId ? '接口已删除' : '接口未配置');
              const unread = memberUnreadById.get(member.id) || 0;
              return (
                <div className={`group-member-row ${member.enabled === false ? 'is-disabled' : ''} ${member.muted ? 'is-muted' : ''}`} key={member.id}>
                  <button
                    type="button"
                    className="group-member-avatar-btn"
                    title={`查看 ${memberName} 的小手机`}
                    aria-label={`查看 ${memberName} 的小手机`}
                    onClick={() => openMemberDrawer(member, 'profile')}
                  >
                    <MemberAvatar member={member} persona={persona} size={30} />
                    <UnreadDot count={unread} />
                  </button>
                  <button type="button" className="group-member-main" title={`点击 @${memberName}`} onClick={() => insertMemberMention(member)}>
                    <span className="group-member-copy">
                      <span className="group-member-name">
                        <b>{memberName}</b>
                        {thinking ? <em className="group-badge thinking"><LoaderCircle className="spin" size={10} aria-hidden="true" />思考中</em> : null}
                        {member.muted ? <em className="group-badge muted">已静音</em> : null}
                        {member.enabled === false ? <em className="group-badge off">已停用</em> : null}
                      </span>
                      {showRoleCard ? <span className="group-member-card">角色卡：{persona.name}</span> : null}
                      <span className={`group-member-api ${provider ? '' : 'warn'}`} title={providerText}>{providerText}</span>
                    </span>
                  </button>
                  <GroupMemberActions
                    member={member}
                    group={group}
                    actorId="user"
                    canManage
                    busy={activeBusy || stopping}
                    showPat
                    menu
                    onToggleMute={handleToggleMemberMute}
                    onKick={handleKickMember}
                    onPat={handlePatMember}
                    onOpenProfile={handleOpenMemberProfile}
                    onPrivateChat={handleOpenMemberPrivate}
                    onAskImage={handleAskMemberImage}
                  />
                </div>
              );
            }) : (
              <div className="group-members-empty">
                <span>还没有 AI 成员</span>
                <button type="button" className="group-link-btn" onClick={() => openEditor({ mode: 'edit', groupId: group.id })}><Pencil size={12} aria-hidden="true" />编辑群与成员</button>
              </div>
            )}
          </div>
          <div className="group-members-foot">
            <button type="button" className="group-link-btn" onClick={() => openEditor({ mode: 'edit', groupId: group.id })}><Pencil size={12} aria-hidden="true" />编辑群与成员</button>
          </div>
        </aside>
      </div>

      {editor && editor.mode === 'create' && (
        <GroupEditorModal
          mode="create"
          group={null}
          personas={personas}
          providers={providers}
          settings={settings}
          worldBooks={worldBooks}
          onClose={() => setEditor(null)}
          onSave={handleSaveGroup}
          onOpenCharacters={() => onOpenSettings?.('characters')}
          onOpenSettings={onOpenSettings}
          onGenerateAvatars={onGenerateAvatars}
          onToast={notify}
        />
      )}
      {editor && editor.mode === 'edit' && activeEditorGroup && (
        <GroupEditorModal
          mode="edit"
          group={activeEditorGroup}
          personas={personas}
          providers={providers}
          settings={settings}
          worldBooks={worldBooks}
          onClose={() => setEditor(null)}
          onSave={handleSaveGroup}
          onDelete={handleDeleteGroup}
          onOpenCharacters={() => onOpenSettings?.('characters')}
          onOpenSettings={onOpenSettings}
          running={activeBusy}
          stopping={stopping}
          activeSpeakerName={activeSpeakerName}
          remainingTurns={remainingTurns}
          onStop={handleStop}
          onGenerateAvatars={onGenerateAvatars}
          onResetUsage={handleResetGroupUsage}
          onToast={notify}
          initialTab={editor.tab || 'basic'}
        />
      )}
      {drawerMember ? (
        <GroupMemberDrawer
          key={`${group.id}:${drawerMember.id}`}
          group={group}
          member={drawerMember}
          members={members}
          personas={personas}
          providers={providers}
          state={state}
          privateThreads={privateThreads}
          privateBusyThreadId={privateBusyThreadId}
          initialTab={drawer?.tab || 'profile'}
          initialWhisperId={drawer?.whisperId || ''}
          openSeq={drawer?.seq || 0}
          onSaveMemberNote={onSaveMemberNote}
          onClose={() => setDrawer(null)}
          onMention={handleDrawerMention}
          onGenerateAvatar={typeof onGenerateAvatar === 'function' ? () => onGenerateAvatar(group.id, drawerMember.id) : undefined}
          onAskImage={() => handleAskMemberImage(drawerMember)}
          onSaveProfile={handleSaveMemberProfile}
          onOpenImage={openImageObject}
          onSendPrivateMessage={onSendPrivateMessage}
          onStopPrivateMessage={onStopPrivateMessage}
          onMarkPrivateRead={onMarkPrivateRead}
          onClearPrivateMessage={onClearPrivateMessage}
          onPublishPrivateMessage={onPublishPrivateMessage}
          onToast={notify}
        />
      ) : null}
      {imagePreview ? (
        <GroupImageLightbox
          image={imagePreview.image}
          src={imagePreview.src}
          caption={imagePreview.caption}
          onClose={() => setImagePreview(null)}
        />
      ) : null}
    </main>
  );
}
