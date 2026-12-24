import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AtSign, Bell, CircleAlert, Hand, Image as ImageIcon, Info, Megaphone, MessageCircle, Mic, MicOff, MoreHorizontal, Pencil, Pin, PinOff, Reply, Save,
  Smartphone, Trash2, Undo2, UserMinus, Users, X,
} from 'lucide-react';
import { confirmDialog } from './confirm.js';
import {
  QQ_LIMITS,
  getMessagePermissions,
  getPinnedMessages,
  getReplyPreview,
  getUnreadState,
  isGroupOwner,
  isMentionAll,
  isMessageMentioning,
  validateAnnouncement,
} from './groupQQ.js';
import './groupChatInteractions.css';

/**
 * G07 QQ 基础互动面板。
 *
 * 设计：
 * - 独立于 G05 的 GroupChat.jsx，可整组挂载，也可按需只取某个小面板；
 * - 所有数据变更都通过 props 回调交回父组件，由父组件调用 src/groupQQ.js 的纯逻辑并持久化；
 * - 组件只使用现有主题变量（--t-*）与已有依赖（React / lucide-react / confirm.js），不引入新依赖；
 * - 不访问 API Key、不直接调用 Electron/IPC、不启动模型请求。
 *
 * 命名导出：
 *   GroupAnnouncementPanel  群公告查看/编辑
 *   GroupPinnedPanel        置顶消息列表与取消置顶
 *   GroupReplyBar           输入框上方的引用提示条
 *   GroupReplyQuote         消息气泡上方的引用摘要
 *   GroupMemberActions      单个成员的查看资料/小手机、私聊、禁言/解除、拍一拍、移除（移除前确认；menu 模式收进“…”菜单）
 *   GroupMessageActions     单条消息的回复/撤回/删除/置顶按钮（menu 模式收进“…”菜单，悬停/聚焦时出现）
 *   GroupSystemNotice       单条系统消息样式
 *   GroupSystemNoticeList   最近系统消息列表
 *   GroupUnreadBadge        未读/@ 计数徽标
 *   GroupMentionBadge       被 @ 高亮标记
 * 默认导出：
 *   GroupChatInteractions   未读摘要 + 引用条 + 群公告 + 置顶 + 成员管理 + 最近系统消息的侧栏
 *
 * 常用回调参数：
 *   onSaveAnnouncement(value)
 *   onJumpToMessage(messageId)
 *   onUnpinMessage(messageId)
 *   onToggleMuteMember(memberId, nextMuted)
 *   onKickMember(memberId)
 *   onPatMember(memberId)
 *   onMarkRead(group)
 *   onReply(messageId) / onDelete(messageId) / onRecall(messageId) / onPin(messageId) / onUnpin(messageId)
 */

function memberDisplayName(member, fallback = '成员') {
  const name = String(member?.name || fallback || '').trim();
  return name || fallback || '成员';
}

function MemberAvatar({ member, size = 28 }) {
  const name = memberDisplayName(member, '?');
  const initial = name.slice(0, 1) || '?';
  if (member?.avatar) {
    return (
      <span className="gqi-avatar" style={{ width: size, height: size }} aria-hidden="true">
        <img src={member.avatar} alt="" />
      </span>
    );
  }
  return (
    <span
      className="gqi-avatar"
      style={{ width: size, height: size, background: member?.color || 'var(--t-accent, #337f74)' }}
      aria-hidden="true"
    >
      {initial}
    </span>
  );
}

/**
 * “…”菜单的统一点击外部/按 Esc 关闭逻辑。
 * 用 capture 监听，Esc 先关菜单，不连带关闭外层群设置弹窗。
 */
function useMenuDismiss(open, onClose, ref, extraRef = null) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return undefined;
    const handlePointer = (event) => {
      const insideRoot = ref.current && ref.current.contains(event.target);
      const insidePop = extraRef && extraRef.current && extraRef.current.contains(event.target);
      if (!insideRoot && !insidePop) closeRef.current?.();
    };
    const handleKey = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      closeRef.current?.();
    };
    document.addEventListener('mousedown', handlePointer, true);
    document.addEventListener('touchstart', handlePointer, true);
    document.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('mousedown', handlePointer, true);
      document.removeEventListener('touchstart', handlePointer, true);
      document.removeEventListener('keydown', handleKey, true);
    };
  }, [open, ref, extraRef]);
}

/**
 * T42：菜单通过 portal 渲染到 body + 固定定位，避免被群消息/成员列表的滚动容器裁剪；
 * 空间不足时自动向上翻转，并随窗口滚动/缩放重新定位。
 */
function usePortalMenuPosition(open, triggerRef, popRef) {
  const [pos, setPos] = useState(null);
  useEffect(() => {
    if (!open) {
      setPos(null);
      return undefined;
    }
    const update = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const popRect = popRef.current?.getBoundingClientRect?.();
      const width = popRect?.width || 160;
      const height = popRect?.height || 200;
      const margin = 8;
      const viewportW = window.innerWidth || 1024;
      const viewportH = window.innerHeight || 768;
      const left = Math.min(viewportW - width - margin, Math.max(margin, rect.right - width));
      let top = rect.bottom + 4;
      if (top + height > viewportH - margin && rect.top - height - 4 >= margin) {
        top = rect.top - height - 4;
      } else {
        top = Math.min(viewportH - height - margin, top);
      }
      setPos({ top: Math.max(margin, top), left });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, triggerRef, popRef]);
  return pos;
}

function PortalMenu({ open, popRef, pos, label, children }) {
  if (!open) return null;
  if (typeof document === 'undefined' || !document.body) return null;
  return createPortal(
    <div
      ref={popRef}
      className="gqi-menu-pop is-portal"
      role="menu"
      aria-label={label}
      style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999 }}
    >
      {children}
    </div>,
    document.body,
  );
}

/* -------------------------------------------------------------------------- */
/* 群公告                                                                     */
/* -------------------------------------------------------------------------- */

export function GroupAnnouncementPanel({
  group = null,
  announcement,
  canEdit,
  actorId = 'user',
  saving = false,
  onSaveAnnouncement,
  onClose,
  className = '',
  panelId,
}) {
  const source = typeof announcement === 'string'
    ? announcement
    : (typeof group?.announcement === 'string' ? group.announcement : '');
  const editable = typeof canEdit === 'boolean' ? canEdit : (group ? isGroupOwner(group, actorId) : true);
  const groupId = group?.id || '';
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(source);
  const [error, setError] = useState('');
  const textareaRef = useRef(null);
  const syncRef = useRef({ groupId, value: source });
  const canSave = editable && typeof onSaveAnnouncement === 'function';
  const trimmedLength = draft.trim().length;
  const limit = QQ_LIMITS.announcementChars;
  const overLimit = trimmedLength > limit;

  useEffect(() => {
    const previous = syncRef.current;
    if (previous.groupId !== groupId) {
      syncRef.current = { groupId, value: source };
      setDraft(source);
      setEditing(false);
      setError('');
      return;
    }
    if (!editing && previous.value !== source) {
      syncRef.current = { groupId, value: source };
      setDraft(source);
      setError('');
    }
  }, [groupId, source, editing]);

  useEffect(() => {
    if (editing) textareaRef.current?.focus();
  }, [editing]);

  function startEdit() {
    setDraft(source);
    setError('');
    setEditing(true);
  }

  function cancelEdit() {
    setDraft(source);
    setError('');
    setEditing(false);
  }

  async function handleSave() {
    const validation = validateAnnouncement(draft);
    if (!validation.ok) {
      setError(validation.error);
      return;
    }
    if (typeof onSaveAnnouncement !== 'function') {
      setEditing(false);
      return;
    }
    try {
      await onSaveAnnouncement(validation.value);
      syncRef.current = { groupId, value: validation.value };
      setError('');
      setEditing(false);
    } catch (saveError) {
      setError(String(saveError?.message || '保存群公告失败，请稍后重试。'));
    }
  }

  return (
    <section
      id={panelId}
      className={`gqi-panel gqi-announcement ${className}`}
      aria-label="群公告"
    >
      <header className="gqi-panel-head">
        <Megaphone size={14} aria-hidden="true" />
        <h3 className="gqi-panel-title">群公告</h3>
        {group?.announcement ? <span className="gqi-panel-count">已发布</span> : null}
        {onClose ? (
          <button type="button" className="gqi-icon-btn" title="关闭群公告" aria-label="关闭群公告" onClick={() => onClose()}>
            <X size={14} aria-hidden="true" />
          </button>
        ) : null}
      </header>

      {editing ? (
        <div className="gqi-announcement-edit">
          <textarea
            ref={textareaRef}
            className={`gqi-textarea${overLimit ? ' is-over' : ''}`}
            value={draft}
            rows={4}
            placeholder="写群规、世界观总则或当前剧情背景；群成员会看到这段公告。"
            aria-label="编辑群公告"
            aria-describedby={panelId ? `${panelId}-count` : undefined}
            onChange={(event) => {
              setDraft(event.target.value);
              if (error) setError('');
            }}
            disabled={saving}
          />
          <div className="gqi-announcement-foot">
            <span
              id={panelId ? `${panelId}-count` : undefined}
              className={`gqi-count${overLimit ? ' is-over' : ''}`}
              aria-live="polite"
            >
              {trimmedLength} / {limit}
            </span>
            <div className="gqi-actions">
              <button type="button" className="gqi-btn" onClick={cancelEdit} disabled={saving}>取消</button>
              <button
                type="button"
                className="gqi-btn gqi-btn-primary"
                onClick={handleSave}
                disabled={saving || overLimit}
              >
                <Save size={13} aria-hidden="true" />
                <span className="gqi-btn-label">{saving ? '保存中…' : '保存公告'}</span>
              </button>
            </div>
          </div>
          {error ? (
            <p className="gqi-error" role="alert">
              <CircleAlert size={13} aria-hidden="true" />{error}
            </p>
          ) : null}
        </div>
      ) : (
        <div className="gqi-announcement-view">
          {source ? (
            <p className="gqi-announcement-text">{source}</p>
          ) : (
            <p className="gqi-empty">还没有群公告。</p>
          )}
          {canSave ? (
            <div className="gqi-actions">
              <button type="button" className="gqi-btn" onClick={startEdit}>
                <Pencil size={13} aria-hidden="true" />
                <span className="gqi-btn-label">{source ? '编辑公告' : '写群公告'}</span>
              </button>
            </div>
          ) : editable ? (
            <p className="gqi-hint">当前未接入保存回调，公告只能查看。</p>
          ) : (
            <p className="gqi-hint">仅群主可以编辑群公告。</p>
          )}
        </div>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 置顶消息                                                                   */
/* -------------------------------------------------------------------------- */

export function GroupPinnedPanel({
  group = null,
  canManage,
  onJump,
  onUnpin,
  hideWhenEmpty = false,
  emptyText = '还没有置顶消息。',
  className = '',
}) {
  const pinned = useMemo(() => getPinnedMessages(group), [group]);
  const allowed = typeof canManage === 'boolean' ? canManage : (group ? isGroupOwner(group) : true);
  if (hideWhenEmpty && pinned.length === 0) return null;

  return (
    <section className={`gqi-panel gqi-pinned ${className}`} aria-label="置顶消息">
      <header className="gqi-panel-head">
        <Pin size={14} aria-hidden="true" />
        <h3 className="gqi-panel-title">置顶消息</h3>
        <span className="gqi-panel-count">{pinned.length} / {QQ_LIMITS.pinnedMessages}</span>
      </header>
      {pinned.length === 0 ? (
        <p className="gqi-empty">{emptyText}</p>
      ) : (
        <div className="gqi-pin-list">
          {pinned.map((message) => {
            const senderName = message.senderName
              || (message.senderType === 'user' ? '群主' : (message.senderType === 'system' ? '系统' : 'AI'));
            const inner = (
              <>
                <span className="gqi-pin-meta">
                  <b>{senderName}</b>
                  {message.imageCount > 0 ? <em>{message.imageCount} 张图片</em> : null}
                </span>
                <span className="gqi-pin-text">{message.contentPreview || '（无文字）'}</span>
              </>
            );
            return (
              <div className="gqi-pin-row" key={message.id}>
                {typeof onJump === 'function' ? (
                  <button
                    type="button"
                    className="gqi-pin-main gqi-pin-jump"
                    title="跳转到原消息"
                    onClick={() => onJump(message.id)}
                  >
                    {inner}
                  </button>
                ) : (
                  <div className="gqi-pin-main">{inner}</div>
                )}
                {allowed && typeof onUnpin === 'function' ? (
                  <button
                    type="button"
                    className="gqi-icon-btn gqi-pin-unpin"
                    title="取消置顶"
                    aria-label={`取消置顶：${senderName} 的消息`}
                    onClick={() => onUnpin(message.id)}
                  >
                    <PinOff size={13} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 引用提示                                                                   */
/* -------------------------------------------------------------------------- */

export function GroupReplyBar({
  group = null,
  replyTo = '',
  replyPreview = null,
  onClear,
  onJump,
  className = '',
}) {
  const preview = useMemo(() => {
    if (replyPreview) return replyPreview;
    if (!group) return null;
    return getReplyPreview(group, replyTo);
  }, [group, replyTo, replyPreview]);

  if (!preview) return null;
  const deleted = preview.deleted === true || preview.found === false;
  const senderName = preview.senderName
    || (deleted ? '原消息' : (preview.senderType === 'user' ? '群主' : (preview.senderType === 'system' ? '系统' : 'AI')));
  const content = deleted
    ? '原消息已删除，引用位置仍会保留。'
    : (preview.contentPreview || '（无文字）');
  const inner = (
    <>
      <Reply size={13} aria-hidden="true" />
      <span className="gqi-reply-copy">
        <span className="gqi-reply-label">{deleted ? '引用的消息已删除' : `回复 ${senderName}`}</span>
        <span className="gqi-reply-text">{content}{!deleted && preview.imageCount > 0 ? ` · 含 ${preview.imageCount} 张图片` : ''}</span>
      </span>
    </>
  );

  return (
    <div
      className={`gqi-reply-bar${deleted ? ' is-deleted' : ''}${className ? ` ${className}` : ''}`}
      role="group"
      aria-label="引用回复"
    >
      {typeof onJump === 'function' && preview.messageId && !deleted ? (
        <button
          type="button"
          className="gqi-reply-main"
          title="跳转到被引用的消息"
          onClick={() => onJump(preview.messageId)}
        >
          {inner}
        </button>
      ) : (
        <div className="gqi-reply-main">{inner}</div>
      )}
      {typeof onClear === 'function' ? (
        <button type="button" className="gqi-icon-btn" title="取消引用" aria-label="取消引用" onClick={() => onClear()}>
          <X size={14} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

/**
 * 消息气泡上方的引用摘要。与 GroupReplyBar 共用 getReplyPreview 的安全摘要，
 * 但样式更紧凑，适合直接放在群聊消息流里。
 */
export function GroupReplyQuote({
  group = null,
  replyTo = '',
  preview = null,
  onJump,
  className = '',
}) {
  const quote = useMemo(() => {
    if (preview) return preview;
    if (!group) return null;
    return getReplyPreview(group, replyTo);
  }, [group, replyTo, preview]);

  if (!quote) return null;
  const deleted = quote.deleted === true || quote.found === false;
  const senderName = quote.senderName
    || (deleted ? '原消息' : (quote.senderType === 'user' ? '群主' : (quote.senderType === 'system' ? '系统' : 'AI')));
  const content = deleted
    ? '原消息已删除'
    : (quote.contentPreview || '（无文字）');
  const inner = (
    <>
      <Reply size={12} aria-hidden="true" />
      <span className="gqi-reply-copy">
        <span className="gqi-reply-label">{deleted ? '引用的消息已删除' : `回复 ${senderName}`}</span>
        <span className="gqi-reply-text">{content}{!deleted && quote.imageCount > 0 ? ` · 含 ${quote.imageCount} 张图片` : ''}</span>
      </span>
    </>
  );

  return (
    <div className={`gqi-reply-quote${deleted ? ' is-deleted' : ''}${className ? ` ${className}` : ''}`} role="group" aria-label="被引用的消息">
      {typeof onJump === 'function' && quote.messageId && !deleted ? (
        <button
          type="button"
          className="gqi-reply-quote-main"
          title="跳转到被引用的消息"
          onClick={() => onJump(quote.messageId)}
        >
          {inner}
        </button>
      ) : (
        <div className="gqi-reply-quote-main">{inner}</div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 成员操作                                                                   */
/* -------------------------------------------------------------------------- */

export function GroupMemberActions({
  member = null,
  group = null,
  actorId = 'user',
  canManage,
  busy = false,
  showPat = false,
  confirmKick = true,
  onToggleMute,
  onKick,
  onPat,
  onOpenProfile,
  onPrivateChat,
  onAskImage,
  menu = false,
  className = '',
}) {
  const allowed = typeof canManage === 'boolean' ? canManage : (group ? isGroupOwner(group, actorId) : true);
  const [menuOpen, setMenuOpen] = useState(false);
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const popRef = useRef(null);
  useMenuDismiss(menuOpen, () => setMenuOpen(false), rootRef, popRef);
  const menuPos = usePortalMenuPosition(menuOpen, triggerRef, popRef);
  if (!member || !allowed) return null;
  const hasMute = typeof onToggleMute === 'function';
  const hasKick = typeof onKick === 'function';
  const hasPat = showPat && typeof onPat === 'function';
  const hasProfile = typeof onOpenProfile === 'function';
  const hasPrivate = typeof onPrivateChat === 'function';
  const hasAskImage = typeof onAskImage === 'function';
  if (!hasMute && !hasKick && !hasPat && !hasProfile && !hasPrivate && !hasAskImage) return null;

  const muted = member.muted === true;
  const name = memberDisplayName(member);
  const closeMenu = () => setMenuOpen(false);

  async function handleKick() {
    closeMenu();
    if (busy || !hasKick) return;
    if (confirmKick) {
      const confirmed = await confirmDialog({
        title: '移除成员',
        message: `将「${name}」移出群聊？历史消息会保留，之后可以重新添加。`,
        confirmLabel: '移除',
        cancelLabel: '取消',
        danger: true,
      });
      if (!confirmed) return;
    }
    onKick(member.id);
  }

  const actions = [
    hasProfile ? {
      key: 'profile',
      label: '查看资料',
      title: `查看 ${name} 的资料 / 小手机`,
      icon: <Smartphone size={13} aria-hidden="true" />,
      danger: false,
      disabled: false,
      run: () => { closeMenu(); onOpenProfile(member.id, member); },
    } : null,
    hasPrivate ? {
      key: 'private',
      label: '私聊',
      title: `与 ${name} 私聊`,
      icon: <MessageCircle size={13} aria-hidden="true" />,
      danger: false,
      disabled: false,
      run: () => { closeMenu(); onPrivateChat(member.id, member); },
    } : null,
    hasAskImage ? {
      key: 'ask-image',
      label: '让 TA 发张图',
      title: member.enabled === false
        ? `${name} 已停用，无法发图`
        : (member.muted === true ? `${name} 已静音，解除静音后可发图` : `让 ${name} 发一张图（只对 TA 明确要图）`),
      icon: <ImageIcon size={13} aria-hidden="true" />,
      danger: false,
      disabled: busy || member.enabled === false || member.muted === true,
      run: () => { closeMenu(); if (!busy) onAskImage(member.id, member); },
    } : null,
    hasMute ? {
      key: 'mute',
      label: muted ? '解除禁言' : '禁言',
      title: muted ? `解除 ${name} 的禁言` : `禁言 ${name}`,
      icon: muted ? <Mic size={13} aria-hidden="true" /> : <MicOff size={13} aria-hidden="true" />,
      danger: false,
      run: () => { closeMenu(); onToggleMute(member.id, !muted); },
    } : null,
    hasPat ? {
      key: 'pat',
      label: '拍一拍',
      title: `拍一拍 ${name}`,
      icon: <Hand size={13} aria-hidden="true" />,
      danger: false,
      run: () => { closeMenu(); onPat(member.id); },
    } : null,
    hasKick ? {
      key: 'kick',
      label: '移除',
      title: `移除 ${name}`,
      icon: <UserMinus size={13} aria-hidden="true" />,
      danger: true,
      run: handleKick,
    } : null,
  ].filter(Boolean);

  if (menu) {
    return (
      <div className={`gqi-menu gqi-member-menu${className ? ` ${className}` : ''}`} ref={rootRef}>
        <button
          type="button"
          ref={triggerRef}
          className="gqi-icon-btn gqi-menu-trigger"
          title={`${name} 的更多操作`}
          aria-label={`${name} 的更多操作`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(event) => { event.stopPropagation(); setMenuOpen((open) => !open); }}
        >
          <MoreHorizontal size={16} aria-hidden="true" />
        </button>
        <PortalMenu open={menuOpen} popRef={popRef} pos={menuPos} label={`${name} 的管理操作`}>
          {actions.map((action) => (
            <button
              key={action.key}
              type="button"
              role="menuitem"
              className={`gqi-menu-item${action.danger ? ' danger' : ''}`}
              disabled={busy || action.disabled === true}
              title={action.title}
              onClick={(event) => { event.stopPropagation(); action.run(); }}
            >
              {action.icon}
              <span>{action.label}</span>
            </button>
          ))}
        </PortalMenu>
      </div>
    );
  }

  return (
    <div className={`gqi-member-actions${className ? ` ${className}` : ''}`} role="toolbar" aria-label={`${name} 的管理操作`}>
      {actions.map((action) => (
        <button
          key={action.key}
          type="button"
          className={`gqi-btn ${action.danger ? 'gqi-btn-danger' : 'gqi-btn-quiet'}`}
          disabled={busy || action.disabled === true}
          title={action.title}
          aria-label={action.title}
          onClick={(event) => { event.stopPropagation(); action.run(); }}
        >
          {action.icon}
          <span className="gqi-btn-label">{action.label}</span>
        </button>
      ))}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 单条消息操作                                                               */
/* -------------------------------------------------------------------------- */

export function GroupMessageActions({
  group = null,
  message = null,
  permissions = null,
  actorId = 'user',
  pinned = false,
  canManage,
  onReply,
  onDelete,
  onRecall,
  onPin,
  onUnpin,
  onAskImage,
  compact = false,
  confirmDelete = true,
  busy = false,
  menu = false,
  className = '',
}) {
  const messageId = typeof message === 'string' ? message : (message?.id || '');
  const perms = permissions || (group && messageId ? getMessagePermissions(group, messageId, actorId) : null);
  const [menuOpen, setMenuOpen] = useState(false);
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const popRef = useRef(null);
  useMenuDismiss(menuOpen, () => setMenuOpen(false), rootRef, popRef);
  const menuPos = usePortalMenuPosition(menuOpen, triggerRef, popRef);
  if (!messageId || !perms) return null;
  const allowPin = perms.canPin === true && canManage !== false;
  const showReply = perms.canReply === true && typeof onReply === 'function';
  const showRecall = perms.canRecall === true && typeof onRecall === 'function';
  const showDelete = perms.canDelete === true && typeof onDelete === 'function';
  const showPin = allowPin && (pinned ? typeof onUnpin === 'function' : typeof onPin === 'function');
  const messageSenderId = typeof message === 'object' && message ? String(message.senderId || '') : '';
  const messageSenderType = typeof message === 'object' && message ? String(message.senderType || '') : '';
  const showAskImage = typeof onAskImage === 'function'
    && Boolean(messageSenderId)
    && messageSenderId !== 'user'
    && messageSenderId !== 'system'
    && messageSenderType !== 'user'
    && messageSenderType !== 'system';
  if (!showReply && !showRecall && !showDelete && !showPin && !showAskImage) return null;
  const closeMenu = () => setMenuOpen(false);

  async function handleDelete() {
    closeMenu();
    if (!showDelete || busy) return;
    if (confirmDelete) {
      const confirmed = await confirmDialog({
        title: '删除消息',
        message: '删除后，这条消息会从群记录和后续 AI 上下文中移除，无法恢复。',
        confirmLabel: '删除',
        cancelLabel: '取消',
        danger: true,
      });
      if (!confirmed) return;
    }
    onDelete(messageId);
  }

  const actions = [
    showReply ? {
      key: 'reply',
      label: '回复',
      title: '回复这条消息',
      icon: <Reply size={13} aria-hidden="true" />,
      danger: false,
      disabled: false,
      run: () => onReply(messageId),
    } : null,
    showAskImage ? {
      key: 'ask-image',
      label: '让 TA 发张图',
      title: busy ? 'AI 正在回复，稍后再让 TA 发图' : '让这位成员发一张图（只对 TA 明确要图）',
      icon: <ImageIcon size={13} aria-hidden="true" />,
      danger: false,
      disabled: busy,
      run: () => { if (!busy) onAskImage(messageSenderId, message); },
    } : null,
    showPin ? {
      key: 'pin',
      label: pinned ? '取消置顶' : '置顶',
      title: pinned ? '取消置顶' : '置顶这条消息',
      icon: pinned ? <PinOff size={13} aria-hidden="true" /> : <Pin size={13} aria-hidden="true" />,
      danger: false,
      disabled: false,
      run: () => { if (pinned) onUnpin(messageId); else onPin(messageId); },
    } : null,
    showRecall ? {
      key: 'recall',
      label: '撤回',
      title: busy ? 'AI 正在回复，稍后再撤回' : '撤回这条消息',
      icon: <Undo2 size={13} aria-hidden="true" />,
      danger: false,
      disabled: busy,
      run: () => { if (!busy) onRecall(messageId); },
    } : null,
    showDelete ? {
      key: 'delete',
      label: '删除',
      title: busy ? 'AI 正在回复，稍后再删除' : '删除这条消息',
      icon: <Trash2 size={13} aria-hidden="true" />,
      danger: true,
      disabled: busy,
      run: handleDelete,
    } : null,
  ].filter(Boolean);

  if (menu) {
    return (
      <div
        className={`gqi-menu gqi-msg-menu${compact ? ' is-compact' : ''}${className ? ` ${className}` : ''}`}
        ref={rootRef}
      >
        <button
          type="button"
          ref={triggerRef}
          className="gqi-icon-btn gqi-menu-trigger"
          title="消息操作"
          aria-label="消息操作"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(event) => { event.stopPropagation(); setMenuOpen((open) => !open); }}
        >
          <MoreHorizontal size={16} aria-hidden="true" />
        </button>
        <PortalMenu open={menuOpen} popRef={popRef} pos={menuPos} label="消息操作">
          {actions.map((action) => (
            <button
              key={action.key}
              type="button"
              role="menuitem"
              className={`gqi-menu-item${action.danger ? ' danger' : ''}`}
              disabled={action.disabled}
              title={action.title}
              onClick={(event) => {
                event.stopPropagation();
                closeMenu();
                action.run();
              }}
            >
              {action.icon}
              <span>{action.label}</span>
            </button>
          ))}
        </PortalMenu>
      </div>
    );
  }

  return (
    <div
      className={`gqi-msg-actions${compact ? ' is-compact' : ''}${className ? ` ${className}` : ''}`}
      role="toolbar"
      aria-label="消息操作"
    >
      {actions.map((action) => (
        <button
          key={action.key}
          type="button"
          className={`gqi-btn ${action.danger ? 'gqi-btn-danger' : 'gqi-btn-quiet'}`}
          title={action.title}
          aria-label={action.title}
          disabled={action.disabled}
          onClick={(event) => { event.stopPropagation(); action.run(); }}
        >
          {action.icon}
          <span className="gqi-btn-label">{action.label}</span>
        </button>
      ))}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 系统消息                                                                   */
/* -------------------------------------------------------------------------- */

export function GroupSystemNotice({ message = null, onJump, className = '' }) {
  if (!message || message.senderType !== 'system') return null;
  const content = String(message.content || '').trim();
  if (!content) return null;
  return (
    <div className={`gqi-system-notice${message.status === 'error' ? ' is-error' : ''}${className ? ` ${className}` : ''}`} role="note">
      <Info size={13} aria-hidden="true" />
      {typeof onJump === 'function' && message.id ? (
        <button type="button" className="gqi-system-text" title="跳转到系统消息" onClick={() => onJump(message.id)}>
          {content}
        </button>
      ) : (
        <span className="gqi-system-text">{content}</span>
      )}
    </div>
  );
}

export function GroupSystemNoticeList({
  group = null,
  messages = null,
  limit = 6,
  onJump,
  className = '',
}) {
  const items = useMemo(() => {
    const source = Array.isArray(messages) ? messages : (Array.isArray(group?.messages) ? group.messages : []);
    const max = Math.min(30, Math.max(1, Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : 6));
    return source
      .filter((message) => message
        && message.senderType === 'system'
        && message.meta?.summaryPlaceholder !== true
        && String(message.content || '').trim())
      .slice(-max);
  }, [group?.messages, messages, limit]);

  if (!items.length) return null;
  return (
    <section className={`gqi-panel gqi-system-list${className ? ` ${className}` : ''}`} aria-label="最近系统消息">
      <header className="gqi-panel-head">
        <Info size={14} aria-hidden="true" />
        <h3 className="gqi-panel-title">系统消息</h3>
        <span className="gqi-panel-count">{items.length}</span>
      </header>
      <div className="gqi-system-list-inner">
        {items.map((message, index) => (
          <GroupSystemNotice key={message.id || `system-${index}`} message={message} onJump={onJump} />
        ))}
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 未读 / @ 徽标                                                              */
/* -------------------------------------------------------------------------- */

export function GroupUnreadBadge({ count = 0, mentionCount = 0, max = 99, className = '' }) {
  const total = Number.isFinite(Number(count)) ? Math.max(0, Math.floor(Number(count))) : 0;
  if (total <= 0) return null;
  const mentions = Number.isFinite(Number(mentionCount)) ? Math.max(0, Math.floor(Number(mentionCount))) : 0;
  const cap = Number.isFinite(Number(max)) && Number(max) > 0 ? Math.floor(Number(max)) : 99;
  const text = total > cap ? `${cap}+` : String(total);
  const title = mentions > 0
    ? `有 ${total} 条未读，其中 ${mentions} 条 @ 了你`
    : `有 ${total} 条未读`;
  return (
    <span
      className={`gqi-unread-badge${mentions > 0 ? ' has-mention' : ''}${className ? ` ${className}` : ''}`}
      aria-label={title}
      title={title}
    >
      {mentions > 0 ? <AtSign size={10} aria-hidden="true" /> : null}
      <span>{text}</span>
    </span>
  );
}

export function GroupMentionBadge({
  message = null,
  viewerId = 'user',
  group = null,
  label = '',
  className = '',
}) {
  const mentioned = useMemo(
    () => isMessageMentioning(message, viewerId, { group }),
    [message, viewerId, group],
  );
  const all = useMemo(() => isMentionAll(message, { group }), [message, group]);
  if (!mentioned) return null;
  const text = label || (all ? '@全体成员' : (viewerId === 'user' ? '@你' : '提到了你'));
  return (
    <span
      className={`gqi-mention-badge${all ? ' is-all' : ''}${className ? ` ${className}` : ''}`}
      title={all ? '这条消息 @ 了全体成员' : '这条消息提到了你'}
    >
      <AtSign size={11} aria-hidden="true" />
      {text}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* 组合侧栏                                                                   */
/* -------------------------------------------------------------------------- */

export default function GroupChatInteractions({
  group = null,
  actorId = 'user',
  replyTo = '',
  replyPreview = null,
  readMarker = '',
  readState = null,
  readMap = null,
  canManage,
  systemLimit = 6,
  showPat = true,
  className = '',
  onSaveAnnouncement,
  onJumpToMessage,
  onClearReply,
  onUnpinMessage,
  onToggleMuteMember,
  onKickMember,
  onPatMember,
  onMarkRead,
}) {
  const owner = typeof canManage === 'boolean' ? canManage : isGroupOwner(group, actorId);
  const unreadInfo = useMemo(
    () => (group ? getUnreadState(group, {
      readerId: actorId,
      marker: readMarker,
      readState,
      readMap,
    }) : null),
    [group, actorId, readMarker, readState, readMap],
  );
  const members = Array.isArray(group?.members) ? group.members : [];

  if (!group) {
    return (
      <div className={`gqi-root ${className}`.trim()}>
        <section className="gqi-panel">
          <p className="gqi-empty">选择一个群聊后，可在这里查看群公告、置顶消息和管理成员。</p>
        </section>
      </div>
    );
  }

  return (
    <div className={`gqi-root ${className}`.trim()}>
      {unreadInfo ? (
        <section className="gqi-panel gqi-unread-panel" aria-label="未读摘要">
          <header className="gqi-panel-head">
            <Bell size={14} aria-hidden="true" />
            <h3 className="gqi-panel-title">未读消息</h3>
            <span className="gqi-panel-count">
              {unreadInfo.mentionCount > 0 ? `${unreadInfo.mentionCount} 条 @ 了你` : '全部已读'}
            </span>
            <GroupUnreadBadge count={unreadInfo.count} mentionCount={unreadInfo.mentionCount} />
          </header>
          <div className="gqi-unread-line">
            <span>{unreadInfo.count > 0 ? `有 ${unreadInfo.count} 条未读消息` : '暂无未读消息'}</span>
            {typeof onMarkRead === 'function' && unreadInfo.count > 0 ? (
              <button type="button" className="gqi-btn gqi-btn-quiet" onClick={() => onMarkRead(group)}>
                标为已读
              </button>
            ) : null}
          </div>
        </section>
      ) : null}

      <GroupReplyBar
        group={group}
        replyTo={replyTo}
        replyPreview={replyPreview}
        onClear={onClearReply}
        onJump={onJumpToMessage}
      />

      <GroupAnnouncementPanel
        group={group}
        actorId={actorId}
        canEdit={owner}
        onSaveAnnouncement={onSaveAnnouncement}
      />

      <GroupPinnedPanel
        group={group}
        canManage={owner}
        onJump={onJumpToMessage}
        onUnpin={onUnpinMessage}
      />

      <section className="gqi-panel gqi-members" aria-label="成员管理">
        <header className="gqi-panel-head">
          <Users size={14} aria-hidden="true" />
          <h3 className="gqi-panel-title">成员管理</h3>
          <span className="gqi-panel-count">{members.length} 位</span>
        </header>
        {members.length === 0 ? (
          <p className="gqi-empty">这个群还没有 AI 成员。移除最后一个成员后仍可重新添加。</p>
        ) : (
          <div className="gqi-member-list">
            {members.map((member) => {
              const muted = member.muted === true;
              const disabled = member.enabled === false;
              const status = muted ? '已禁言' : (disabled ? '已停用' : '可发言');
              const hasActions = owner && (onToggleMuteMember || onKickMember || (showPat && onPatMember));
              return (
                <div className={`gqi-member-row${muted ? ' is-muted' : ''}${disabled ? ' is-disabled' : ''}`} key={member.id}>
                  <MemberAvatar member={member} size={30} />
                  <div className="gqi-member-copy">
                    <b>{memberDisplayName(member)}</b>
                    <span>{status}</span>
                  </div>
                  {hasActions ? (
                    <GroupMemberActions
                      member={member}
                      group={group}
                      actorId={actorId}
                      canManage={owner}
                      showPat={showPat}
                      onToggleMute={onToggleMuteMember}
                      onKick={onKickMember}
                      onPat={onPatMember}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
        {owner ? (
          <p className="gqi-hint">你是群主，可禁言、移除成员和编辑群公告；AI 成员不能管理群。</p>
        ) : (
          <p className="gqi-hint">仅群主可以管理成员、置顶消息和编辑群公告。</p>
        )}
      </section>

      <GroupSystemNoticeList group={group} limit={systemLimit} onJump={onJumpToMessage} />
    </div>
  );
}
