import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AtSign, CircleAlert, Image as ImageIcon, ImageOff, Images, Lock, LoaderCircle, MessageCircle, Pencil,
  Save, Send, Sparkles, Square, Trash2, X,
} from 'lucide-react';
import { Markdown } from './markdown.jsx';
import { confirmDialog } from './confirm.js';
import { useModalA11y } from './modalA11y.js';
import { imageSrc } from './imageModel.js';
import { timeLabel } from './appCore.js';
import { collectMemberImages, collectMemberMoments, deriveMemberProfile } from './groupMedia.js';
import { countMemberUnread, findDirectThread, findWhisperThreadsForMember } from './groupPrivate.js';
import './groupMemberDrawer.css';

/**
 * 群成员「小手机」右侧抽屉。
 *
 * 结构：
 * - 头部：封面（profile.coverImageId / 成员色渐变）、大头像（点击放大预览，生成中显示 spinner）、
 *   群名片、角色卡名、身份标签、个性签名；
 * - 页签：资料 / 相册 / 动态 / 私聊 / 密语（密语仅当 settings.whisperEnabled !== false）；
 * - 资料：外观、简介、标签、发言数/加入时间、模型（只显示接口名与模型名，不显示任何密钥）；
 *   私聊、@TA、生成/重新生成头像、编辑资料（签名/简介/标签，保存交回 onSaveProfile）；
 * - 相册：collectMemberImages 网格；动态：collectMemberMoments 时间线；
 * - 私聊：direct 线程消息、发送/停止/清空/公开到群里、仅你与 TA 可见提示；
 * - 密语：findWhisperThreadsForMember 线程列表与消息，可查看/公开到群里。
 *
 * 所有本地状态（activeTab / 编辑态 / 输入框 / 预览图）都由本组件管理；
 * 数据修改通过 props 回调交回 GroupChat / App，不直接读写持久化存储，也不访问接口密钥。
 */

const PROFILE_TAG_SPLIT = /[，,、;；\n]/;

/** 私聊/密语消息是否已公开到群里（与 groupPrivate.publishPrivateToGroup 的标记一致）。 */
function isMessagePublished(message) {
  const meta = message?.meta && typeof message.meta === 'object' ? message.meta : {};
  return message?.published === true
    || message?.publishedToGroup === true
    || meta.privatePublished === true
    || meta.publishedToGroup === true
    || Boolean(meta.publishedMessageId || meta.publishedAt);
}

function normalizeImageLike(item) {
  if (!item) return null;
  if (typeof item === 'string') return { imageId: item, file: item };
  if (typeof item !== 'object') return null;
  return item;
}

function resolveImageSrcLike(item, imageById) {
  const raw = normalizeImageLike(item);
  if (!raw) return '';
  const imageId = String(raw.imageId || raw.id || '').trim();
  const found = imageId ? imageById.get(imageId) : null;
  if (found) return imageSrc(found);
  const idFound = raw.id && !imageId ? imageById.get(raw.id) : null;
  if (idFound) return imageSrc(idFound);
  if (raw.file) return imageSrc({ file: raw.file });
  if (raw.dataUrl) return imageSrc({ dataUrl: raw.dataUrl });
  if (raw.src) return String(raw.src);
  return '';
}

/**
 * 全屏图片预览（头像/相册/动态/私聊图片共用）。
 * 作为独立弹窗接入 useModalA11y：Esc 只关当前预览，不连带关闭抽屉。
 */
export function GroupImageLightbox({ image = null, src = '', caption = '', onClose }) {
  const rootRef = useRef(null);
  const [failed, setFailed] = useState(false);
  useModalA11y({ onClose: () => onClose?.(), containerRef: rootRef, initialFocus: 'container' });
  const url = src || imageSrc(image) || '';
  const text = caption || image?.title || '';
  if (!url) return null;
  return (
    <div
      className="gmd-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label="查看大图"
      ref={rootRef}
      tabIndex={-1}
      onClick={() => onClose?.()}
    >
      <button
        type="button"
        className="gmd-lightbox-close"
        title="关闭"
        aria-label="关闭大图"
        onClick={(event) => { event.stopPropagation(); onClose?.(); }}
      >
        <X size={18} aria-hidden="true" />
      </button>
      <div className="gmd-lightbox-body" onClick={(event) => event.stopPropagation()}>
        {failed ? (
          <div className="gmd-lightbox-fail">
            <ImageOff size={24} aria-hidden="true" />
            <span>图片加载失败</span>
          </div>
        ) : (
          <img src={url} alt={text || '图片'} onError={() => setFailed(true)} />
        )}
        {text ? <div className="gmd-lightbox-caption">{text}</div> : null}
      </div>
    </div>
  );
}

export default function GroupMemberDrawer({
  group = null,
  member = null,
  members = [],
  personas = [],
  providers = [],
  state = null,
  privateThreads = [],
  privateBusyThreadId = '',
  initialTab = 'profile',
  onClose,
  onMention,
  onGenerateAvatar,
  onSaveProfile,
  onOpenImage,
  onSendPrivateMessage,
  onStopPrivateMessage,
  onMarkPrivateRead,
  onClearPrivateMessage,
  onPublishPrivateMessage,
  onToast,
} = {}) {
  const groupSettings = group?.settings && typeof group.settings === 'object' ? group.settings : {};
  const whisperEnabled = groupSettings.whisperEnabled !== false;
  const privateEnabled = groupSettings.privateChatEnabled !== false;
  const momentsEnabled = groupSettings.momentsEnabled !== false;
  const [activeTab, setActiveTab] = useState(() => {
    const wanted = initialTab || 'profile';
    if (wanted === 'whisper' && !whisperEnabled) return 'profile';
    return wanted;
  });
  const [editing, setEditing] = useState(false);
  const [draftSignature, setDraftSignature] = useState('');
  const [draftBio, setDraftBio] = useState('');
  const [draftTags, setDraftTags] = useState('');
  const [privateText, setPrivateText] = useState('');
  const [privateSending, setPrivateSending] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [preview, setPreview] = useState(null);
  const [whisperId, setWhisperId] = useState('');
  const [profileError, setProfileError] = useState('');

  const drawerRef = useRef(null);
  const privateListRef = useRef(null);
  const whisperListRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useModalA11y({
    onClose: () => onCloseRef.current?.(),
    containerRef: drawerRef,
    initialFocus: 'container',
  });

  const notify = (message, type = 'info', duration = 3500) => {
    if (typeof onToast === 'function') onToast({ message: String(message || ''), type, duration });
  };

  const safeMember = member && typeof member === 'object' ? member : null;
  const safeGroup = group && typeof group === 'object' ? group : null;
  const memberList = Array.isArray(members) ? members : [];
  const personaList = Array.isArray(personas) ? personas : [];
  const providerList = Array.isArray(providers) ? providers : [];
  const threads = Array.isArray(privateThreads) ? privateThreads : [];
  const stateImages = Array.isArray(state?.images) ? state.images : [];

  const imageById = useMemo(() => {
    const map = new Map();
    for (const image of stateImages) {
      if (image && image.id) map.set(String(image.id), image);
    }
    return map;
  }, [stateImages]);

  const memberMap = useMemo(() => {
    const map = new Map();
    for (const item of memberList) {
      if (item && item.id) map.set(item.id, item);
    }
    return map;
  }, [memberList]);

  const persona = useMemo(
    () => personaList.find((item) => item && item.id === safeMember?.personaId) || null,
    [personaList, safeMember?.personaId],
  );
  const provider = useMemo(
    () => providerList.find((item) => item && item.id === safeMember?.providerId) || null,
    [providerList, safeMember?.providerId],
  );

  const profile = useMemo(() => {
    try {
      const result = deriveMemberProfile({ group: safeGroup || {}, member: safeMember, state: state || {} });
      return result && typeof result === 'object' ? result : {};
    } catch {
      return {};
    }
  }, [safeGroup, safeMember, state]);

  const album = useMemo(() => {
    try {
      const list = collectMemberImages(safeGroup || {}, safeMember?.id || '');
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }, [safeGroup, safeMember?.id]);

  const moments = useMemo(() => {
    try {
      const list = collectMemberMoments(safeGroup || {}, safeMember?.id || '');
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }, [safeGroup, safeMember?.id]);

  const directThread = useMemo(() => {
    try {
      return findDirectThread(threads, safeGroup?.id || '', safeMember?.id || '');
    } catch {
      return null;
    }
  }, [threads, safeGroup?.id, safeMember?.id]);

  const whisperThreads = useMemo(() => {
    try {
      const list = findWhisperThreadsForMember(threads, safeGroup?.id || '', safeMember?.id || '');
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }, [threads, safeGroup?.id, safeMember?.id]);

  const totalUnread = useMemo(() => {
    try {
      return Number(countMemberUnread(threads, safeGroup?.id || '', safeMember?.id || '')) || 0;
    } catch {
      return 0;
    }
  }, [threads, safeGroup?.id, safeMember?.id]);

  const activeWhisper = useMemo(() => {
    if (!whisperThreads.length) return null;
    return whisperThreads.find((item) => item && item.id === whisperId) || whisperThreads[0];
  }, [whisperThreads, whisperId]);

  const displayName = String(profile.name || safeMember?.name || persona?.name || '成员').trim() || '成员';
  const cardName = String(profile.cardName || '').trim();
  const personaName = String(profile.personaName || '').trim();
  const roleTags = (Array.isArray(profile.roleTags) ? profile.roleTags : []).filter(Boolean);
  const memberProfile = safeMember?.profile && typeof safeMember.profile === 'object' ? safeMember.profile : {};
  const signature = String(profile.signature || memberProfile.signature || '').trim();
  const bio = String(profile.bio || memberProfile.bio || '').trim();
  const tags = (Array.isArray(profile.tags) ? profile.tags : []).filter(Boolean);
  const appearance = (Array.isArray(profile.appearance) ? profile.appearance : [])
    .map((item) => (typeof item === 'string' ? { label: '外观', value: item } : item))
    .filter((item) => item && String(item.value || '').trim());
  const stats = profile.stats && typeof profile.stats === 'object' ? profile.stats : {};
  const messageCount = Number(stats.messageCount) || 0;
  const joinedAt = String(stats.joinedAt || safeMember?.joinedAt || '').trim();
  const providerName = provider?.name || (safeMember?.providerId ? '接口已删除' : '接口未配置');
  const modelName = String(profile.modelLabel || safeMember?.model || provider?.model || '').trim();
  const modelText = String(profile.modelLabel || '').trim()
    || `${providerName}${modelName ? ` · ${modelName}` : ''}`;
  const accent = safeMember?.color || persona?.color || '#337f74';
  const coverImage = memberProfile.coverImageId ? imageById.get(String(memberProfile.coverImageId)) : null;
  const coverSrc = coverImage ? imageSrc(coverImage) : '';
  const generatingAvatar = safeMember?.avatarStatus === 'generating' || avatarBusy;
  const avatarError = safeMember?.avatarStatus === 'error';

  const directUnread = Number(directThread?.unread) || 0;
  const whisperUnread = whisperThreads.reduce((sum, item) => sum + (Number(item?.unread) || 0), 0);

  const tabs = useMemo(() => {
    const list = [
      { id: 'profile', label: '资料' },
      { id: 'album', label: '相册', count: album.length },
      { id: 'moments', label: '动态', count: moments.length },
      { id: 'private', label: '私聊', badge: directUnread },
    ];
    if (whisperEnabled) {
      list.push({ id: 'whisper', label: '密语', badge: whisperUnread, count: whisperThreads.length });
    }
    return list;
  }, [album.length, moments.length, directUnread, whisperEnabled, whisperUnread, whisperThreads.length]);

  /* ---------- 已读 / 滚动 ---------- */

  useEffect(() => {
    if (activeTab !== 'private') return;
    if (directThread?.id && directThread.unread > 0 && typeof onMarkPrivateRead === 'function') {
      onMarkPrivateRead(directThread.id);
    }
  }, [activeTab, directThread?.id, directThread?.unread, onMarkPrivateRead]);

  useEffect(() => {
    if (activeTab !== 'whisper') return;
    if (activeWhisper?.id && activeWhisper.unread > 0 && typeof onMarkPrivateRead === 'function') {
      onMarkPrivateRead(activeWhisper.id);
    }
  }, [activeTab, activeWhisper?.id, activeWhisper?.unread, onMarkPrivateRead]);

  const directMessageCount = directThread?.messages?.length || 0;
  const whisperMessageCount = activeWhisper?.messages?.length || 0;

  useEffect(() => {
    if (activeTab === 'private' && privateListRef.current) {
      privateListRef.current.scrollTop = privateListRef.current.scrollHeight;
    }
  }, [activeTab, directMessageCount, directThread?.id]);

  useEffect(() => {
    if (activeTab === 'whisper' && whisperListRef.current) {
      whisperListRef.current.scrollTop = whisperListRef.current.scrollHeight;
    }
  }, [activeTab, whisperMessageCount, activeWhisper?.id]);

  // 成员被移出群后抽屉自动收起。
  useEffect(() => {
    if (!safeMember) onCloseRef.current?.();
  }, [safeMember]);

  if (!safeGroup || !safeMember) return null;

  /* ---------- 辅助函数 ---------- */

  function memberNameOf(id, fallback = '成员') {
    if (!id) return fallback;
    if (id === 'user') return '你';
    const found = memberMap.get(id);
    return String(found?.name || fallback || '成员');
  }

  function whisperTitle(thread) {
    const ids = Array.isArray(thread?.participantIds) ? thread.participantIds.filter(Boolean) : [];
    const names = [...new Set(ids.map((id) => memberNameOf(id, '')))].filter(Boolean);
    if (names.length) return names.join(' ↔ ');
    if (thread?.memberId) return memberNameOf(thread.memberId, displayName);
    return '悄悄话';
  }

  function openAlbumImage(item) {
    const raw = normalizeImageLike(item);
    if (!raw) return;
    if (typeof onOpenImage === 'function') {
      onOpenImage(raw);
      return;
    }
    const src = resolveImageSrcLike(raw, imageById);
    if (!src) {
      notify('图片文件不可用。', 'info');
      return;
    }
    setPreview({ image: raw, src, caption: raw.title || '' });
  }

  function openAvatarPreview() {
    if (!safeMember.avatar) return;
    setPreview({
      image: { title: `${displayName} 的头像` },
      src: safeMember.avatar,
      caption: `${displayName} 的头像`,
    });
  }

  async function handleGenerateAvatar() {
    if (generatingAvatar) return;
    if (typeof onGenerateAvatar !== 'function') {
      notify('当前未接入头像生成，请先确认已配置生图接口。', 'info');
      return;
    }
    setAvatarBusy(true);
    try {
      await onGenerateAvatar();
    } catch (error) {
      notify(`生成头像失败：${error?.message || '未知错误'}`, 'error');
    } finally {
      setAvatarBusy(false);
    }
  }

  function startEditProfile() {
    setDraftSignature(signature);
    setDraftBio(bio);
    setDraftTags(tags.join('、'));
    setProfileError('');
    setEditing(true);
  }

  function cancelEditProfile() {
    setEditing(false);
    setProfileError('');
  }

  function saveEditProfile() {
    const cleanSignature = String(draftSignature || '').trim().slice(0, 120);
    const cleanBio = String(draftBio || '').trim().slice(0, 600);
    const cleanTags = [...new Set(
      String(draftTags || '')
        .split(PROFILE_TAG_SPLIT)
        .map((item) => item.trim())
        .filter(Boolean),
    )].slice(0, 12);
    if (typeof onSaveProfile !== 'function') {
      setProfileError('当前未接入保存资料的回调。');
      return;
    }
    try {
      const maybePromise = onSaveProfile(safeMember.id, {
        signature: cleanSignature,
        bio: cleanBio,
        tags: cleanTags,
      });
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(
          () => { setEditing(false); setProfileError(''); },
          (error) => setProfileError(String(error?.message || '保存资料失败，请稍后重试。')),
        );
        return;
      }
      setEditing(false);
      setProfileError('');
    } catch (error) {
      setProfileError(String(error?.message || '保存资料失败，请稍后重试。'));
    }
  }

  /* ---------- 私聊 / 密语 ---------- */

  function threadIsBusy(thread) {
    if (!thread) return privateSending;
    const last = Array.isArray(thread.messages) && thread.messages.length ? thread.messages[thread.messages.length - 1] : null;
    const streaming = last && last.senderType !== 'user' && (last.status === 'streaming' || last.streaming === true);
    return privateSending || streaming || (privateBusyThreadId && privateBusyThreadId === thread.id);
  }

  async function handlePrivateSend() {
    const content = String(privateText || '').trim();
    if (!content || !safeMember) return;
    if (privateEnabled === false) {
      notify('群主已关闭私聊。', 'info');
      return;
    }
    if (typeof onSendPrivateMessage !== 'function') {
      notify('当前未接入私聊发送。', 'info');
      return;
    }
    if (threadIsBusy(directThread)) return;
    setPrivateText('');
    setPrivateSending(true);
    try {
      await onSendPrivateMessage({
        group: safeGroup,
        member: safeMember,
        threadId: directThread?.id || '',
        text: content,
      });
    } catch (error) {
      setPrivateText(content);
      notify(`发送失败：${error?.message || '未知错误'}`, 'error');
    } finally {
      setPrivateSending(false);
    }
  }

  function handlePrivateKeyDown(event) {
    if (event.nativeEvent?.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      handlePrivateSend();
    }
  }

  function handleStopPrivate() {
    if (!directThread?.id || typeof onStopPrivateMessage !== 'function') return;
    try {
      onStopPrivateMessage(directThread.id);
    } catch (error) {
      notify(`停止失败：${error?.message || '未知错误'}`, 'error');
    }
  }

  async function handleClearPrivate() {
    if (!directThread?.id) return;
    if (typeof onClearPrivateMessage !== 'function') {
      notify('当前未接入清空私聊。', 'info');
      return;
    }
    const confirmed = await confirmDialog({
      title: '清空私聊',
      message: `清空与「${displayName}」的全部私聊记录？只清空这段私聊，不影响群聊消息。`,
      confirmLabel: '清空',
      cancelLabel: '取消',
      danger: true,
    });
    if (!confirmed) return;
    try {
      onClearPrivateMessage(directThread.id);
    } catch (error) {
      notify(`清空失败：${error?.message || '未知错误'}`, 'error');
    }
  }

  function handlePublish(thread, message) {
    if (!thread || !message) return;
    if (typeof onPublishPrivateMessage !== 'function') {
      notify('当前未接入公开到群里的功能。', 'info');
      return;
    }
    try {
      onPublishPrivateMessage({ group: safeGroup, thread, message });
    } catch (error) {
      notify(`公开失败：${error?.message || '未知错误'}`, 'error');
    }
  }

  function renderPrivateImages(message) {
    const list = Array.isArray(message?.images) ? message.images : [];
    if (!list.length) return null;
    return (
      <div className="gmd-msg-images">
        {list.map((image, index) => {
          const raw = normalizeImageLike(image);
          if (!raw) return null;
          const status = raw.status === 'queued' || raw.status === 'running' || raw.status === 'error' ? raw.status : 'done';
          const key = `${message.id || 'private'}-img-${raw.imageId || raw.id || index}`;
          if (status === 'queued' || status === 'running') {
            return (
              <span className="gmd-msg-image is-loading" key={key} title={status === 'queued' ? '排队中' : '生成中'}>
                <LoaderCircle className="spin" size={14} aria-hidden="true" />
              </span>
            );
          }
          if (status === 'error') {
            return (
              <span className="gmd-msg-image is-error" key={key} title={raw.error || '生成失败'}>
                <ImageOff size={14} aria-hidden="true" />
              </span>
            );
          }
          const src = resolveImageSrcLike(raw, imageById);
          if (!src) return null;
          return (
            <button
              key={key}
              type="button"
              className="gmd-msg-image"
              title={raw.title || '查看大图'}
              onClick={() => openAlbumImage(raw)}
            >
              <img src={src} alt={raw.title || '私聊图片'} loading="lazy" />
            </button>
          );
        })}
      </div>
    );
  }

  function renderPrivateMessage(message, { whisper = false } = {}) {
    if (!message || typeof message !== 'object') return null;
    const senderType = message.senderType || (message.senderId === 'user' ? 'user' : (message.senderId === 'system' ? 'system' : 'bot'));
    if (senderType === 'system') {
      return (
        <div className="gmd-msg-system" key={message.id || `sys-${message.createdAt || ''}`}>
          <span>{message.content}</span>
        </div>
      );
    }
    const mine = senderType === 'user';
    const streaming = message.status === 'streaming' || message.streaming === true;
    const failed = message.status === 'error';
    const stopped = message.status === 'stopped';
    const published = isMessagePublished(message);
    const senderName = message.senderName || (mine ? '你' : displayName);
    const thread = whisper ? activeWhisper : directThread;
    const publishable = typeof onPublishPrivateMessage === 'function';
    return (
      <div
        className={`gmd-msg${mine ? ' is-user' : ' is-bot'}${failed ? ' is-error' : ''}`}
        key={message.id || `msg-${message.createdAt || ''}-${senderName}`}
      >
        <div className="gmd-msg-head">
          <b>{senderName}</b>
          {message.createdAt ? <time>{timeLabel(message.createdAt)}</time> : null}
          {streaming ? <em className="gmd-msg-flag is-streaming"><LoaderCircle className="spin" size={10} aria-hidden="true" />输入中</em> : null}
          {stopped ? <em className="gmd-msg-flag">已停止</em> : null}
          {failed ? <em className="gmd-msg-flag is-error">失败</em> : null}
          {published ? (
            <em className="gmd-msg-flag is-published">已公开</em>
          ) : (
            <button
              type="button"
              className="gmd-publish-btn"
              title={whisper ? '把这条悄悄话公开到群里' : '把这条私聊公开到群里'}
              disabled={!publishable || streaming}
              onClick={() => handlePublish(thread, message)}
            >
              公开到群里
            </button>
          )}
        </div>
        <div className="gmd-msg-bubble">
          {message.content
            ? (mine ? <span className="gmd-msg-plain">{message.content}</span> : <Markdown content={message.content} />)
            : (streaming ? <span className="gmd-msg-typing">正在输入…</span> : null)}
          {streaming ? <span className="gmd-stream-cursor" aria-hidden="true">▍</span> : null}
          {renderPrivateImages(message)}
        </div>
        {failed ? (
          <div className="gmd-msg-error" role="alert">
            <CircleAlert size={12} aria-hidden="true" />
            <span>{message.error || '这条消息失败了。'}</span>
          </div>
        ) : null}
      </div>
    );
  }

  /* ---------- 各页签渲染 ---------- */

  function renderProfileTab() {
    return (
      <div className="gmd-profile">
        {editing ? (
          <form
            className="gmd-edit-form"
            onSubmit={(event) => { event.preventDefault(); saveEditProfile(); }}
          >
            <label className="gmd-field">
              <span>个性签名</span>
              <input
                value={draftSignature}
                maxLength={60}
                placeholder="一句话介绍 TA（留空则不显示）"
                onChange={(event) => { setDraftSignature(event.target.value); if (profileError) setProfileError(''); }}
              />
            </label>
            <label className="gmd-field">
              <span>简介</span>
              <textarea
                value={draftBio}
                rows={4}
                maxLength={600}
                placeholder="TA 的身份、性格、背景等"
                onChange={(event) => { setDraftBio(event.target.value); if (profileError) setProfileError(''); }}
              />
            </label>
            <label className="gmd-field">
              <span>标签（用逗号或顿号分隔）</span>
              <input
                value={draftTags}
                maxLength={200}
                placeholder="例如：主角、学生会、温柔"
                onChange={(event) => { setDraftTags(event.target.value); if (profileError) setProfileError(''); }}
              />
            </label>
            {profileError ? <p className="gmd-error" role="alert">{profileError}</p> : null}
            <div className="gmd-edit-actions">
              <button type="button" className="gmd-btn" onClick={cancelEditProfile}>取消</button>
              <button type="submit" className="gmd-btn is-primary"><Save size={13} aria-hidden="true" />保存资料</button>
            </div>
          </form>
        ) : (
          <>
            <div className="gmd-actions">
              <button
                type="button"
                className="gmd-btn is-primary"
                disabled={privateEnabled === false}
                title={privateEnabled === false ? '群主已关闭私聊' : `和 ${displayName} 私聊`}
                onClick={() => setActiveTab('private')}
              >
                <MessageCircle size={13} aria-hidden="true" />私聊
              </button>
              <button
                type="button"
                className="gmd-btn"
                title={`在群聊输入框里 @${displayName}`}
                onClick={() => onMention?.(safeMember)}
              >
                <AtSign size={13} aria-hidden="true" />@TA
              </button>
              <button
                type="button"
                className="gmd-btn"
                disabled={generatingAvatar}
                title={generatingAvatar ? '头像生成中' : (safeMember.avatar ? '重新生成头像' : '生成头像')}
                onClick={handleGenerateAvatar}
              >
                {generatingAvatar
                  ? <LoaderCircle className="spin" size={13} aria-hidden="true" />
                  : <Sparkles size={13} aria-hidden="true" />}
                {generatingAvatar ? '生成中…' : (safeMember.avatar ? '重新生成头像' : '生成头像')}
              </button>
              <button type="button" className="gmd-btn" onClick={startEditProfile}>
                <Pencil size={13} aria-hidden="true" />编辑资料
              </button>
            </div>

            {avatarError ? (
              <p className="gmd-warn" role="status"><CircleAlert size={13} aria-hidden="true" />上次头像生成失败，可以点「重新生成头像」再试一次。</p>
            ) : null}

            <section className="gmd-section">
              <h3 className="gmd-section-title">外观</h3>
              {appearance.length > 0 ? (
                <dl className="gmd-appearance">
                  {appearance.map((item, index) => (
                    <div className="gmd-appearance-row" key={`${item.label || '外观'}-${index}`}>
                      <dt>{item.label || '外观'}</dt>
                      <dd>{item.value}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className="gmd-muted">还没有外观资料。可以在世界书或角色卡里补充。</p>
              )}
            </section>

            <section className="gmd-section">
              <h3 className="gmd-section-title">简介</h3>
              {bio ? <p className="gmd-bio">{bio}</p> : <p className="gmd-muted">还没有简介，点「编辑资料」写一段吧。</p>}
            </section>

            <section className="gmd-section">
              <h3 className="gmd-section-title">标签</h3>
              {tags.length > 0 ? (
                <div className="gmd-tags">
                  {tags.map((tag) => <span className="gmd-tag" key={tag}>{tag}</span>)}
                </div>
              ) : (
                <p className="gmd-muted">还没有标签。</p>
              )}
            </section>

            <section className="gmd-section">
              <h3 className="gmd-section-title">资料卡</h3>
              <div className="gmd-stats">
                <div className="gmd-stat">
                  <span>群内发言</span>
                  <b>{messageCount} 条</b>
                </div>
                <div className="gmd-stat">
                  <span>加入时间</span>
                  <b>{joinedAt ? (timeLabel(joinedAt) || joinedAt) : '—'}</b>
                </div>
                <div className="gmd-stat is-wide">
                  <span>模型</span>
                  <b title={modelText}>{modelText || '未配置模型'}</b>
                </div>
              </div>
              {personaName && personaName !== displayName ? (
                <p className="gmd-muted">角色卡：{personaName}</p>
              ) : null}
            </section>
          </>
        )}
      </div>
    );
  }

  function renderAlbumTab() {
    return (
      <div className="gmd-album">
        {album.length === 0 ? (
          <div className="gmd-empty">
            <span className="gmd-empty-icon"><Images size={22} aria-hidden="true" /></span>
            <b>TA 还没发过图片</b>
            <span>角色在群里发的图片会收集到这里；点击缩略图可以看大图。</span>
          </div>
        ) : (
          <div className="gmd-album-grid">
            {album.map((item, index) => {
              const src = resolveImageSrcLike(item, imageById);
              const title = item?.title || '';
              return (
                <button
                  type="button"
                  className="gmd-album-item"
                  key={item?.imageId || item?.id || `${item?.messageId || 'img'}-${index}`}
                  title={title || '查看大图'}
                  onClick={() => openAlbumImage(item)}
                >
                  {src ? <img src={src} alt={title || '相册图片'} loading="lazy" /> : <span className="gmd-img-fallback"><ImageOff size={18} aria-hidden="true" /></span>}
                  {title ? <span className="gmd-album-cap">{title}</span> : null}
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  function renderMomentsTab() {
    if (momentsEnabled === false) {
      return (
        <div className="gmd-empty">
          <span className="gmd-empty-icon"><ImageIcon size={22} aria-hidden="true" /></span>
          <b>成员动态已关闭</b>
          <span>可以在群设置「高级 → 角色发图与私聊」里重新开启成员动态。</span>
        </div>
      );
    }
    if (moments.length === 0) {
      return (
        <div className="gmd-empty">
          <span className="gmd-empty-icon"><ImageIcon size={22} aria-hidden="true" /></span>
          <b>TA 还没有动态</b>
          <span>成员在群里发过的图文会整理成时间线。</span>
        </div>
      );
    }
    return (
      <div className="gmd-moments">
        {moments.map((moment, index) => {
          const images = Array.isArray(moment?.images) ? moment.images : [];
          return (
            <article className="gmd-moment" key={moment?.id || moment?.messageId || `moment-${index}`}>
              <header className="gmd-moment-head">
                <span className="gmd-moment-dot" style={{ background: accent }} aria-hidden="true" />
                <time>{moment?.createdAt ? timeLabel(moment.createdAt) : '刚刚'}</time>
              </header>
              {moment?.text ? <p className="gmd-moment-text">{moment.text}</p> : null}
              {images.length > 0 ? (
                <div className="gmd-moment-images">
                  {images.map((image, imageIndex) => {
                    const raw = normalizeImageLike(image);
                    const src = resolveImageSrcLike(raw, imageById);
                    if (!raw || !src) return null;
                    return (
                      <button
                        type="button"
                        className="gmd-moment-image"
                        key={raw.imageId || raw.id || `moment-img-${imageIndex}`}
                        title={raw.title || '查看大图'}
                        onClick={() => openAlbumImage(raw)}
                      >
                        <img src={src} alt={raw.title || '动态图片'} loading="lazy" />
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </article>
          );
        })}
      </div>
    );
  }

  function renderPrivateTab() {
    const busy = threadIsBusy(directThread);
    const messages = Array.isArray(directThread?.messages) ? directThread.messages : [];
    return (
      <div className="gmd-private">
        <div className="gmd-private-note">
          <Lock size={12} aria-hidden="true" />
          <span>仅你与 {displayName} 可见</span>
        </div>
        {privateEnabled === false ? (
          <div className="gmd-empty">
            <span className="gmd-empty-icon"><Lock size={22} aria-hidden="true" /></span>
            <b>私聊已关闭</b>
            <span>群主已关闭成员私聊；可以在群设置里重新开启。</span>
          </div>
        ) : (
          <>
            <div className="gmd-private-list" ref={privateListRef}>
              {messages.length > 0 ? messages.map((message) => renderPrivateMessage(message)) : (
                <div className="gmd-empty">
                  <span className="gmd-empty-icon"><MessageCircle size={22} aria-hidden="true" /></span>
                  <b>还没有私聊</b>
                  <span>发一句只有你和 {displayName} 能看到的话吧。</span>
                </div>
              )}
            </div>
            <div className="gmd-private-tools">
              {messages.length > 0 ? (
                <button
                  type="button"
                  className="gmd-link-btn"
                  title="清空与 TA 的私聊记录"
                  disabled={!directThread?.id || busy || typeof onClearPrivateMessage !== 'function'}
                  onClick={handleClearPrivate}
                >
                  <Trash2 size={12} aria-hidden="true" />清空聊天
                </button>
              ) : <span />}
              {busy ? (
                <span className="gmd-private-status" role="status" aria-live="polite">
                  <LoaderCircle className="spin" size={12} aria-hidden="true" />
                  {privateSending ? '正在发送…' : `${displayName} 正在输入…`}
                </span>
              ) : null}
            </div>
            <div className="gmd-composer">
              <textarea
                className="gmd-composer-input"
                value={privateText}
                rows={2}
                placeholder={`对 ${displayName} 说点什么…`}
                aria-label={`给 ${displayName} 发私聊`}
                onChange={(event) => setPrivateText(event.target.value)}
                onKeyDown={handlePrivateKeyDown}
              />
              <div className="gmd-composer-foot">
                <span className="gmd-composer-hint">Enter 发送 · Shift+Enter 换行</span>
                {busy && directThread?.id ? (
                  <button
                    type="button"
                    className="gmd-send-btn is-stop"
                    disabled={typeof onStopPrivateMessage !== 'function'}
                    onClick={handleStopPrivate}
                  >
                    <Square size={12} aria-hidden="true" />停止
                  </button>
                ) : (
                  <button
                    type="button"
                    className="gmd-send-btn"
                    disabled={!privateText.trim() || busy || typeof onSendPrivateMessage !== 'function'}
                    onClick={handlePrivateSend}
                  >
                    <Send size={13} aria-hidden="true" />发送
                  </button>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    );
  }

  function renderWhisperTab() {
    if (!whisperEnabled) return null;
    const activeMessages = Array.isArray(activeWhisper?.messages) ? activeWhisper.messages : [];
    return (
      <div className="gmd-whisper">
        <div className="gmd-private-note">
          <Lock size={12} aria-hidden="true" />
          <span>AI 成员之间的悄悄话；群主可查看/公开</span>
          {totalUnread > 0 ? <em className="gmd-note-unread">{totalUnread} 条未读</em> : null}
        </div>
        {whisperThreads.length === 0 ? (
          <div className="gmd-empty">
            <span className="gmd-empty-icon"><Lock size={22} aria-hidden="true" /></span>
            <b>还没有悄悄话</b>
            <span>AI 成员之间的悄悄话会出现在这里；群主可以查看，也可以把某一条公开到群里。</span>
          </div>
        ) : (
          <>
            <div className="gmd-whisper-list" role="tablist" aria-label="悄悄话线程">
              {whisperThreads.map((thread) => {
                const unread = Number(thread?.unread) || 0;
                const active = (activeWhisper?.id || '') === thread.id;
                return (
                  <button
                    key={thread.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`gmd-whisper-item${active ? ' is-active' : ''}`}
                    onClick={() => setWhisperId(thread.id)}
                  >
                    <span className="gmd-whisper-title">{whisperTitle(thread)}</span>
                    <span className="gmd-whisper-meta">{thread?.updatedAt ? timeLabel(thread.updatedAt) : ''}</span>
                    {unread > 0 ? <em className="gmd-whisper-unread">{unread > 99 ? '99+' : unread}</em> : null}
                  </button>
                );
              })}
            </div>
            <div className="gmd-private-list" ref={whisperListRef}>
              {activeMessages.length > 0
                ? activeMessages.map((message) => renderPrivateMessage(message, { whisper: true }))
                : (
                  <div className="gmd-empty">
                    <span>这条悄悄话还没有内容。</span>
                  </div>
                )}
            </div>
          </>
        )}
      </div>
    );
  }

  return (
    <>
      <button
        type="button"
        className="gmd-scrim"
        aria-label="关闭成员小手机"
        tabIndex={-1}
        onClick={() => onClose?.()}
      />
      <aside
        className="gmd-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={`${displayName} 的小手机`}
        ref={drawerRef}
        tabIndex={-1}
      >
        <header className="gmd-head">
          <div
            className={`gmd-cover${coverSrc ? ' has-image' : ''}`}
            style={coverSrc
              ? { backgroundImage: `linear-gradient(180deg, rgba(20,16,12,.10), rgba(20,16,12,.34)), url("${coverSrc}")` }
              : { backgroundImage: `linear-gradient(135deg, ${accent} 0%, color-mix(in srgb, ${accent} 35%, var(--t-surface-2, #f6f2e9)) 100%)` }}
            aria-hidden="true"
          />
          <button
            type="button"
            className="gmd-close"
            title="关闭小手机"
            aria-label="关闭小手机"
            onClick={() => onClose?.()}
          >
            <X size={16} aria-hidden="true" />
          </button>
          <div className="gmd-head-main">
            <button
              type="button"
              className={`gmd-avatar-btn${safeMember.avatar ? ' has-avatar' : ''}`}
              title={safeMember.avatar ? '点击查看头像大图' : '还没有头像，可生成头像'}
              aria-label={safeMember.avatar ? `${displayName} 的头像，点击放大` : `${displayName} 还没有头像`}
              onClick={openAvatarPreview}
              disabled={!safeMember.avatar}
            >
              {safeMember.avatar ? (
                <img src={safeMember.avatar} alt={`${displayName} 的头像`} />
              ) : (
                <span className="gmd-avatar-fallback" style={{ background: accent }} aria-hidden="true">
                  {displayName.slice(0, 1) || '?'}
                </span>
              )}
              {generatingAvatar ? (
                <span className="gmd-avatar-spin" role="status" aria-label="头像生成中">
                  <LoaderCircle className="spin" size={24} aria-hidden="true" />
                </span>
              ) : null}
              {safeMember.avatar && !generatingAvatar ? (
                <span className="gmd-avatar-zoom" aria-hidden="true"><ImageIcon size={13} /></span>
              ) : null}
            </button>
            <div className="gmd-head-copy">
              <h2 title="群名片">{displayName}</h2>
              <div className="gmd-head-tags">
                {cardName && cardName !== displayName ? (
                  <span className="gmd-card-chip" title="角色卡名">角色卡：{cardName}</span>
                ) : null}
                {roleTags.slice(0, 4).map((tag) => <span className="gmd-role-tag" key={tag}>{tag}</span>)}
                {safeMember.muted ? <span className="gmd-role-tag is-muted">已静音</span> : null}
                {safeMember.enabled === false ? <span className="gmd-role-tag is-off">已停用</span> : null}
                {directUnread > 0 ? <span className="gmd-role-tag is-unread">{directUnread} 条私聊未读</span> : null}
              </div>
              {signature ? <p className="gmd-signature">{signature}</p> : (
                <p className="gmd-signature is-empty">还没有个性签名</p>
              )}
            </div>
          </div>
        </header>

        <nav className="gmd-tabs" role="tablist" aria-label="成员小手机分页">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`gmd-tab-${tab.id}`}
              aria-selected={activeTab === tab.id}
              aria-controls={`gmd-panel-${tab.id}`}
              className={`gmd-tab${activeTab === tab.id ? ' is-active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              <span>{tab.label}</span>
              {tab.badge > 0 ? (
                <em className="gmd-tab-badge">{tab.badge > 99 ? '99+' : tab.badge}</em>
              ) : (tab.count > 0 ? (
                <em className="gmd-tab-count">{tab.count > 99 ? '99+' : tab.count}</em>
              ) : null)}
            </button>
          ))}
        </nav>

        <div
          className="gmd-body"
          role="tabpanel"
          id={`gmd-panel-${activeTab}`}
          aria-labelledby={`gmd-tab-${activeTab}`}
        >
          {activeTab === 'profile' ? renderProfileTab() : null}
          {activeTab === 'album' ? renderAlbumTab() : null}
          {activeTab === 'moments' ? renderMomentsTab() : null}
          {activeTab === 'private' ? renderPrivateTab() : null}
          {activeTab === 'whisper' && whisperEnabled ? renderWhisperTab() : null}
        </div>
      </aside>
      {preview ? (
        <GroupImageLightbox
          image={preview.image}
          src={preview.src}
          caption={preview.caption}
          onClose={() => setPreview(null)}
        />
      ) : null}
    </>
  );
}
