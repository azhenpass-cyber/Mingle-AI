import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AtSign, Bot, ChevronLeft, CircleAlert, Info, LoaderCircle, Megaphone, Pencil, Plus, RefreshCw,
  Send, Settings2, Square, Trash2, UserPlus, Users, X,
} from 'lucide-react';
import { Markdown } from './markdown.jsx';
import { useModalA11y } from './modalA11y.js';
import { confirmDialog } from './confirm.js';
import GroupChatModesPanel from './GroupChatModesPanel.jsx';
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
import { getRemainingBotTurns } from './groupModes.js';
import { chatErrorText, kindLabels, timeLabel } from './appCore.js';
import {
  MAX_ANNOUNCEMENT_CHARS, MAX_GROUP_MEMBERS, MAX_GROUP_NAME_CHARS, MAX_MEMBER_NAME_CHARS,
  appendMessage, createGroup, deleteGroup, markMessageStopped, normalizeGroupChat, parseMentions,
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

function lastVisibleMessageOf(group) {
  const list = visibleMessagesOf(group).filter((message) => message.meta?.summaryPlaceholder !== true);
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

function draftFromGroup(group, personas, defaultProviderId) {
  if (group) {
    return {
      rows: (Array.isArray(group.members) ? group.members : []).map((member) => ({
        key: `member-${member.id}`,
        id: member.id,
        source: member,
        personaId: member.personaId || '',
        name: member.name || '',
        providerId: member.providerId || '',
        model: member.model || '',
        enabled: member.enabled !== false,
        muted: member.muted === true,
      })),
    };
  }
  const first = Array.isArray(personas) ? personas[0] : null;
  return {
    rows: first ? [{
      key: makeKey('member'),
      id: '',
      source: null,
      personaId: first.id,
      name: first.name || '',
      providerId: defaultProviderId || '',
      model: '',
      enabled: true,
      muted: false,
    }] : [],
  };
}

function GroupEditorModal({
  mode, group, personas = [], providers = [], settings = {}, onClose, onSave, onDelete, onOpenCharacters, onOpenSettings,
  running = false, stopping = false, activeSpeakerName = '', remainingTurns = null, onStop,
}) {
  const chatProviders = useMemo(() => (Array.isArray(providers) ? providers : []).filter((provider) => provider && provider.type === 'chat'), [providers]);
  const personaById = useMemo(() => new Map((Array.isArray(personas) ? personas : []).map((persona) => [persona.id, persona])), [personas]);
  const defaultProviderId = useMemo(() => {
    const active = chatProviders.find((provider) => provider.id === settings?.activeProviderId);
    return (active || chatProviders[0])?.id || '';
  }, [chatProviders, settings?.activeProviderId]);
  const [name, setName] = useState(() => (mode === 'edit' ? (group?.name || '') : ''));
  const [announcement, setAnnouncement] = useState(() => (mode === 'edit' ? (group?.announcement || '') : ''));
  const [rows, setRows] = useState(() => draftFromGroup(mode === 'edit' ? group : null, personas, defaultProviderId).rows);
  // G06：回复模式/互聊/连续上限/上下文条数/单条长度等设置；由 GroupChatModesPanel 返回完整归一设置。
  const [modeSettings, setModeSettings] = useState(() => (mode === 'edit' ? { ...(group?.settings || {}) } : {}));
  const [error, setError] = useState('');
  const dialogRef = useRef(null);
  const nameRef = useRef(null);
  useModalA11y({ onClose, containerRef: dialogRef, initialFocusRef: nameRef });

  function updateRow(key, patch) {
    setRows((list) => list.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }

  function changePersona(row, personaId) {
    const nextPersona = personaById.get(personaId);
    const oldPersona = personaById.get(row.personaId);
    setRows((list) => list.map((item) => {
      if (item.key !== row.key) return item;
      const currentName = String(item.name || '').trim();
      const oldNames = [oldPersona?.name, item.source?.personaName, item.source?.name].filter(Boolean);
      const keepCustomName = currentName && !oldNames.includes(currentName);
      return {
        ...item,
        personaId,
        name: keepCustomName ? item.name : (nextPersona?.name || ''),
      };
    }));
  }

  function changeProvider(row, providerId) {
    const oldProvider = chatProviders.find((provider) => provider.id === row.providerId);
    const customModel = String(row.model || '').trim() && String(row.model || '').trim() !== String(oldProvider?.model || '').trim();
    updateRow(row.key, { providerId, model: customModel ? row.model : '' });
  }

  function addRow() {
    if (!personas.length) return;
    if (rows.length >= MAX_GROUP_MEMBERS) {
      setError(`一个群最多 ${MAX_GROUP_MEMBERS} 个 AI 成员。`);
      return;
    }
    setError('');
    const used = new Set(rows.map((row) => row.personaId));
    const persona = personas.find((item) => !used.has(item.id)) || personas[0];
    setRows((list) => [...list, {
      key: makeKey('member'),
      id: '',
      source: null,
      personaId: persona.id,
      name: persona.name || '',
      providerId: defaultProviderId || '',
      model: '',
      enabled: true,
      muted: false,
    }]);
  }

  function removeRow(key) {
    setRows((list) => list.filter((row) => row.key !== key));
    setError('');
  }

  function handleSave() {
    const cleanName = String(name || '').trim();
    if (!cleanName) {
      setError('请填写群名。');
      nameRef.current?.focus();
      return;
    }
    if (rows.length > MAX_GROUP_MEMBERS) {
      setError(`一个群最多 ${MAX_GROUP_MEMBERS} 个 AI 成员。`);
      return;
    }
    const members = [];
    for (const row of rows) {
      const persona = personaById.get(row.personaId) || null;
      if (!row.personaId || !persona) {
        setError('有成员的角色卡已被删除，请重新选择角色卡或移除该成员。');
        return;
      }
      const source = row.source || {};
      members.push({
        ...source,
        ...(row.id ? { id: row.id } : {}),
        name: String(row.name || '').trim().slice(0, MAX_MEMBER_NAME_CHARS) || persona.name || '成员',
        personaName: persona.name || source.personaName || '',
        personaId: row.personaId,
        providerId: row.providerId || '',
        model: String(row.model || '').trim(),
        enabled: row.enabled !== false,
        muted: row.muted === true,
        avatar: source.avatar || '',
        color: source.color || persona.color || '',
      });
    }
    if (mode === 'create' && members.length < 1) {
      setError('至少选择 1 个角色卡作为 AI 成员。群成员只能是 AI，不能添加真人。');
      return;
    }
    setError('');
    onSave({
      mode,
      groupId: group?.id || '',
      name: cleanName,
      announcement: String(announcement || '').trim(),
      members,
      settings: modeSettings,
    });
  }

  return (
    <div className="modal-backdrop group-editor-backdrop">
      <section className="group-editor-dialog" role="dialog" aria-modal="true" aria-labelledby="group-editor-title" tabIndex={-1} ref={dialogRef}>
        <header className="group-editor-head">
          <div>
            <h2 id="group-editor-title">{mode === 'create' ? '新建群聊' : '群聊设置'}</h2>
            <p>群成员只能选择角色卡作为 AI，每个成员可以使用不同的接口和模型；不能添加真人。</p>
          </div>
          <button type="button" className="group-icon-btn" title="关闭" aria-label="关闭" onClick={onClose}><X size={16} aria-hidden="true" /></button>
        </header>
        <div className="group-editor-body">
          {error && <div className="group-editor-error" role="alert">{error}</div>}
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
                placeholder="群规、世界观总则、当前剧情背景等；以后可在顶部「群公告」查看。"
                onChange={(event) => setAnnouncement(event.target.value)}
              />
              <small>{announcement.length} / {MAX_ANNOUNCEMENT_CHARS}</small>
            </label>
            <small className="group-editor-hint">群头像会自动使用首位成员的角色卡头像；没有头像时显示群名首字。</small>
          </section>

          <GroupChatModesPanel
            settings={modeSettings}
            onChange={(nextSettings) => setModeSettings(nextSettings)}
            onStop={onStop}
            running={running}
            stopping={stopping}
            activeSpeakerName={activeSpeakerName}
            remainingTurns={remainingTurns}
          />

          <section className="group-editor-section">
            <div className="group-editor-section-title">
              <Users size={14} aria-hidden="true" />
              <b>AI 成员</b>
              <span>已选 {rows.length} / {MAX_GROUP_MEMBERS}</span>
              {personas.length > 0 && (
                <button type="button" className="group-link-btn" title="添加一个 AI 成员" onClick={addRow} disabled={rows.length >= MAX_GROUP_MEMBERS}>
                  <UserPlus size={13} aria-hidden="true" />添加成员
                </button>
              )}
            </div>
            {!personas.length ? (
              <div className="group-editor-empty">
                <span className="group-editor-empty-icon"><Bot size={22} aria-hidden="true" /></span>
                <b>还没有角色卡</b>
                <span>群成员只能来自角色卡。先去「角色中心」新建或导入角色卡，再回来建群。</span>
                <button type="button" className="group-secondary-btn" onClick={() => onOpenCharacters?.()}>去角色中心</button>
              </div>
            ) : rows.length === 0 ? (
              <div className="group-editor-empty">
                <span>这个群还没有 AI 成员，点击右上角「添加成员」。</span>
                {mode === 'edit' && <small>也可以保存为空群，之后再加成员。</small>}
              </div>
            ) : (
              <div className="group-member-edit-list">
                {rows.map((row) => {
                  const persona = personaById.get(row.personaId) || null;
                  const provider = chatProviders.find((item) => item.id === row.providerId) || null;
                  const providerMissing = Boolean(row.providerId) && !provider;
                  return (
                    <div className="group-member-edit" key={row.key}>
                      <div className="group-member-edit-head">
                        <MemberAvatar member={{ name: row.name || persona?.name, color: persona?.color, avatar: '' }} persona={persona} size={26} />
                        <b>{String(row.name || '').trim() || persona?.name || '未命名成员'}</b>
                        <button type="button" className="group-icon-btn danger" title="移除成员" aria-label="移除成员" onClick={() => removeRow(row.key)}>
                          <Trash2 size={14} aria-hidden="true" />
                        </button>
                      </div>
                      <div className="group-member-edit-grid">
                        <label className="group-field">
                          <span>角色卡</span>
                          <select value={row.personaId} onChange={(event) => changePersona(row, event.target.value)}>
                            {!persona && row.personaId ? <option value={row.personaId}>角色卡已删除</option> : null}
                            {personas.map((item) => <option key={item.id} value={item.id}>{item.name || '未命名角色'}</option>)}
                          </select>
                        </label>
                        <label className="group-field">
                          <span>群名片</span>
                          <input
                            value={row.name}
                            maxLength={MAX_MEMBER_NAME_CHARS}
                            placeholder={persona?.name || '群名片'}
                            onChange={(event) => updateRow(row.key, { name: event.target.value })}
                          />
                        </label>
                        <label className="group-field">
                          <span>接口</span>
                          <select value={row.providerId} onChange={(event) => changeProvider(row, event.target.value)}>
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
                            maxLength={200}
                            placeholder={provider ? `留空用默认：${provider.model || '接口默认模型'}` : '先选择接口'}
                            onChange={(event) => updateRow(row.key, { model: event.target.value })}
                          />
                        </label>
                      </div>
                      <div className="group-member-edit-checks">
                        <label className="group-editor-check">
                          <input type="checkbox" checked={row.enabled !== false} onChange={(event) => updateRow(row.key, { enabled: event.target.checked })} />
                          启用
                        </label>
                        <label className="group-editor-check">
                          <input type="checkbox" checked={row.muted === true} onChange={(event) => updateRow(row.key, { muted: event.target.checked })} />
                          静音（不主动发言）
                        </label>
                        {providerMissing ? <em className="group-editor-note">接口已删除，请重新选择</em> : null}
                        {!row.providerId && chatProviders.length === 0 ? <em className="group-editor-note">还没有聊天接口</em> : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            {chatProviders.length === 0 && (
              <div className="group-editor-notice">
                <CircleAlert size={14} aria-hidden="true" />
                <span>还没有可用的聊天接口。可以先建群，再到「设置 → 模型与服务」添加聊天接口和模型。</span>
                <button type="button" className="group-link-btn" onClick={() => onOpenSettings?.('models', 'chat-api')}>配置接口</button>
              </div>
            )}
          </section>
        </div>
        <footer className="group-editor-foot">
          {mode === 'edit' ? (
            <button type="button" className="group-danger-btn" title="删除这个群聊" onClick={() => onDelete?.(group?.id || '')}>
              <Trash2 size={13} aria-hidden="true" />删除群聊
            </button>
          ) : <span />}
          <div className="group-editor-foot-actions">
            <button type="button" className="group-secondary-btn" onClick={onClose}>取消</button>
            <button type="button" className="group-primary-btn" onClick={handleSave}>
              {mode === 'create' ? '创建并进入群聊' : '保存设置'}
            </button>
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
}) {
  const personas = Array.isArray(state?.personas) ? state.personas : [];
  const providers = Array.isArray(state?.providers) ? state.providers : [];
  const settings = state?.settings || {};
  const personaById = useMemo(() => new Map(personas.map((persona) => [persona.id, persona])), [personas]);
  const providerById = useMemo(() => new Map(providers.map((provider) => [provider.id, provider])), [providers]);
  const chatProviders = useMemo(() => providers.filter((provider) => provider && provider.type === 'chat'), [providers]);
  const safeGroups = Array.isArray(groups) ? groups : [];
  const group = safeGroups.find((item) => item.id === activeGroupId) || null;
  const members = Array.isArray(group?.members) ? group.members : [];
  const membersById = useMemo(() => new Map(members.map((member) => [member.id, member])), [members]);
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

  const textareaRef = useRef(null);
  const messageListRef = useRef(null);
  const messageEndRef = useRef(null);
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

  const mentionCandidates = useMemo(() => {
    if (!group || !mention) return [];
    const query = String(mention.query || '').trim().toLowerCase();
    const list = [];
    if (!query || '全体成员'.includes(query) || 'all'.startsWith(query)) {
      list.push({ key: '__all__', label: '全体成员', sub: '通知所有 AI 成员', memberId: '' });
    }
    for (const member of members) {
      const persona = personaById.get(member.personaId);
      const names = [member.name, member.personaName, persona?.name, member.id, ...(Array.isArray(member.aliases) ? member.aliases : [])]
        .filter(Boolean)
        .map((item) => String(item).toLowerCase());
      if (query && !names.some((item) => item.includes(query))) continue;
      const cardName = persona?.name && persona.name !== (member.name || '') ? `角色卡：${persona.name}` : '';
      let sub = cardName;
      if (member.muted) sub = '已静音';
      else if (member.enabled === false) sub = '已停用';
      list.push({ key: member.id, label: member.name || persona?.name || '成员', sub, memberId: member.id });
      if (list.length >= 30) break;
    }
    return list.slice(0, MENTION_LIMIT);
  }, [group?.id, mention, members, personaById]);

  const mentionOpen = Boolean(mention && mentionCandidates.length > 0 && group);
  const safeMentionIndex = Math.min(mentionIndex, Math.max(0, mentionCandidates.length - 1));
  const sendBlockedReason = !text.trim()
    ? '输入消息后发送'
    : (busyGlobally
      ? '正在生成回复，请稍候'
      : (!chatProviders.length
        ? '先配置聊天接口'
        : (!members.length
          ? '先添加 AI 成员'
          : (!enabledMembers.length ? '所有成员都已停用或静音' : ''))));
  const sendDisabled = Boolean(sendBlockedReason);
  const composerPlaceholder = !members.length
    ? '先添加 AI 成员，再开始群聊'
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
    setEditor(next);
  }

  function handleSaveGroup(draft) {
    const announcementValidation = validateAnnouncement(draft.announcement);
    if (!announcementValidation.ok) {
      notify(announcementValidation.error || '群公告无效。', 'error');
      return;
    }
    if (draft.mode === 'create') {
      const created = createGroup({
        name: draft.name,
        announcement: announcementValidation.value,
        members: draft.members,
        settings: draft.settings || {},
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

    let updated = normalizeGroupChat({
      ...working,
      name: draft.name,
      members: draftMembers,
      settings: draft.settings || latest.settings,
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
    setTyping((previous) => (previous.groupId === activeGroupId ? previous : { groupId: '', memberId: '', name: '' }));
    stickRef.current = true;
  }, [activeGroupId]);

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
      return;
    }
    if (stickRef.current) el.scrollTop = el.scrollHeight;
  }, [activeGroupId, group?.messages]);

  function handleMessageScroll() {
    const el = messageListRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 72;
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
      notify('这个群还没有 AI 成员，请先在群设置里添加成员。', 'error');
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
      requestAnimationFrame(() => textareaRef.current?.focus());
      if (!runnerReady) {
        setRunnerMissing(true);
        notify('消息已保存；群聊执行器尚未接入，AI 暂时无法回复。', 'info', 5000);
        return;
      }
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
    const modelLabel = message.meta?.model || member?.model || (member?.providerId ? providerById.get(member.providerId)?.model : '') || '';
    const provider = member?.providerId ? providerById.get(member.providerId) : null;
    const errorText = message.error ? chatErrorText(message.error) : '';
    return (
      <div
        className={`group-msg group-msg-bot${mentionClass}${flashClass}`}
        key={message.id}
        data-message-id={message.id}
      >
        <MemberAvatar member={member || { name: senderName, avatar: '', color: '' }} persona={persona} size={32} />
        <div className="group-msg-main">
          <div className="group-msg-meta">
            <b>{senderName}</b>
            {persona && persona.name && persona.name !== senderName ? <span className="group-msg-rolecard">角色卡：{persona.name}</span> : null}
            {time && <time>{time}</time>}
            {provider?.name ? <em className="group-msg-api" title={`接口：${provider.name}`}>{provider.name}{modelLabel ? ` · ${modelLabel}` : ''}</em> : (modelLabel ? <em className="group-msg-api">{modelLabel}</em> : null)}
            {streaming ? <em className="group-msg-flag streaming"><LoaderCircle className="spin" size={11} aria-hidden="true" />输入中</em> : null}
            {message.status === 'stopped' ? <em className="group-msg-flag">已停止</em> : null}
            {message.status === 'error' ? <em className="group-msg-flag error">失败</em> : null}
            {pinned ? <em className="group-msg-flag">置顶</em> : null}
            <GroupMentionBadge message={message} viewerId="user" group={group} />
          </div>
          {message.replyTo ? (
            <GroupReplyQuote group={group} replyTo={message.replyTo} onJump={jumpToMessage} />
          ) : null}
          {(message.content || streaming) && (
            <div className={`group-msg-bubble group-msg-bot-bubble ${streaming ? 'is-streaming' : ''}`}>
              {message.content ? <Markdown content={message.content} /> : (streaming ? <span className="group-typing-dots" aria-hidden="true"><i /><i /><i /></span> : null)}
              {streaming ? <span className="group-stream-cursor" aria-hidden="true">▍</span> : null}
            </div>
          )}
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
                compact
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
          <h2>和 AI 角色们开个群聊</h2>
          <p>选择 1~N 个角色卡作为 AI 成员，每个成员可以绑定不同的接口和模型。群里只有你是真人，AI 成员之间也可以互相聊天。</p>
          {!personas.length && (
            <p className="group-landing-warn"><CircleAlert size={14} aria-hidden="true" />群成员只能来自角色卡；先到「角色中心」新建或导入角色卡吧。</p>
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
            onClose={() => setEditor(null)}
            onSave={handleSaveGroup}
            onOpenCharacters={() => onOpenSettings?.('characters')}
            onOpenSettings={onOpenSettings}
          />
        )}
      </main>
    );
  }

  const activeEditorGroup = editor?.mode === 'edit' ? safeGroups.find((item) => item.id === editor.groupId) || null : null;

  return (
    <main className="group-chat-page tavo-group-chat" aria-label={`群聊：${group.name || '未命名群聊'}`}>
      <header className="group-chat-head">
        <button type="button" className="group-icon-btn" title="返回单聊" aria-label="返回单聊" onClick={() => (onBackToChat || onBack)?.()}><ChevronLeft size={18} aria-hidden="true" /></button>
        <GroupAvatar group={group} members={members} personaById={personaById} size={40} />
        <div className="group-head-copy">
          <div className="group-head-title">
            <h1 title={group.name || '未命名群聊'}>{group.name || '未命名群聊'}</h1>
            {activeBusy && <span className="group-head-busy"><LoaderCircle className="spin" size={12} aria-hidden="true" />{activeStreaming ? '正在回复…' : '正在组织发言…'}</span>}
          </div>
          <span className="group-head-meta">
            <Users size={12} aria-hidden="true" />{members.length} 位成员
            {group.announcement ? <span className="group-head-dot">· 有群公告</span> : null}
          </span>
        </div>
        <div className="group-head-actions">
          <button
            type="button"
            className={`group-head-btn ${announcementOpen ? 'on' : ''}`}
            title={announcementOpen ? '收起群公告' : '查看群公告'}
            aria-label={announcementOpen ? '收起群公告' : '查看群公告'}
            aria-expanded={announcementOpen}
            onClick={() => setAnnouncementOpen((open) => !open)}
          >
            <Megaphone size={14} aria-hidden="true" /><span>群公告</span>
          </button>
          <button
            type="button"
            className={`group-head-btn group-members-toggle ${membersOpen ? 'on' : ''}`}
            title={membersOpen ? '收起成员' : '查看成员'}
            aria-label={membersOpen ? '收起成员' : '查看成员'}
            aria-expanded={membersOpen}
            aria-controls="group-members-panel"
            onClick={() => setMembersOpen((open) => !open)}
          >
            <Users size={14} aria-hidden="true" /><span>{membersOpen ? '收起成员' : '成员'}</span>
          </button>
          <button type="button" className="group-head-btn" title="群聊设置" aria-label="群聊设置" onClick={() => openEditor({ mode: 'edit', groupId: group.id })}>
            <Settings2 size={14} aria-hidden="true" /><span>群设置</span>
          </button>
        </div>
      </header>

      {announcementOpen && (
        <div className="group-g07-announcement-wrap">
          <GroupAnnouncementPanel
            group={group}
            actorId="user"
            canEdit
            onSaveAnnouncement={handleSaveAnnouncement}
            onClose={() => setAnnouncementOpen(false)}
          />
        </div>
      )}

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
              {visibleMessages.length > 0 ? visibleMessages.map(renderMessage) : (
                <div className="group-chat-empty">
                  {!members.length ? (
                    <>
                      <span className="group-chat-empty-icon"><Users size={24} aria-hidden="true" /></span>
                      <b>这个群还没有 AI 成员</b>
                      <span>群成员只能来自角色卡。点击「群设置」添加 1 个或多个 AI 成员，再开始聊天。</span>
                      <button type="button" className="group-primary-btn" onClick={() => openEditor({ mode: 'edit', groupId: group.id })}>
                        <UserPlus size={14} aria-hidden="true" />添加 AI 成员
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
          {typingLabel && (
            <div className="group-typing-line" role="status" aria-live="polite">
              <span className="group-typing-dots" aria-hidden="true"><i /><i /><i /></span>
              {typingLabel}
            </div>
          )}
          <div className="group-composer-wrap">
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
                  <span className="group-composer-note">
                    {enabledMembers.length ? `${enabledMembers.length} 位成员可发言` : (members.length ? '没有可发言的成员' : '还没有成员')}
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
              const providerText = provider
                ? `${provider.name || '未命名接口'}${provider.kind ? ` · ${kindLabels[provider.kind] || provider.kind}` : ''} · ${member.model || provider.model || '默认模型'}`
                : (member.providerId ? '接口已删除' : '接口未配置');
              return (
                <div className={`group-member-row ${member.enabled === false ? 'is-disabled' : ''} ${member.muted ? 'is-muted' : ''}`} key={member.id}>
                  <button type="button" className="group-member-main" title={`点击 @${member.name || persona?.name || '成员'}`} onClick={() => insertMemberMention(member)}>
                    <MemberAvatar member={member} persona={persona} size={32} />
                    <span className="group-member-copy">
                      <span className="group-member-name">
                        <b>{member.name || persona?.name || '未命名成员'}</b>
                        {thinking ? <em className="group-badge thinking"><LoaderCircle className="spin" size={10} aria-hidden="true" />思考中</em> : null}
                        {member.muted ? <em className="group-badge muted">已静音</em> : null}
                        {member.enabled === false ? <em className="group-badge off">已停用</em> : null}
                      </span>
                      <span className="group-member-card">{persona ? `角色卡：${persona.name}` : '角色卡缺失'}</span>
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
                    onToggleMute={handleToggleMemberMute}
                    onKick={handleKickMember}
                    onPat={handlePatMember}
                  />
                </div>
              );
            }) : (
              <div className="group-members-empty">
                <span>还没有 AI 成员</span>
                <button type="button" className="group-link-btn" onClick={() => openEditor({ mode: 'edit', groupId: group.id })}><UserPlus size={12} aria-hidden="true" />添加成员</button>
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
          onClose={() => setEditor(null)}
          onSave={handleSaveGroup}
          onOpenCharacters={() => onOpenSettings?.('characters')}
          onOpenSettings={onOpenSettings}
        />
      )}
      {editor && editor.mode === 'edit' && activeEditorGroup && (
        <GroupEditorModal
          mode="edit"
          group={activeEditorGroup}
          personas={personas}
          providers={providers}
          settings={settings}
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
        />
      )}
    </main>
  );
}
