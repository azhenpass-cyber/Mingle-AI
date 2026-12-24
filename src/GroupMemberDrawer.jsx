import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AtSign, BatteryFull, Bell, CalendarDays, ChevronLeft, ChevronRight, ChevronUp, CircleAlert,
  IdCard, Image as ImageIcon, ImageOff, Images, Lock, LoaderCircle, MessageCircle, Pencil,
  Save, Send, Settings, Signal, Sparkles, Square, StickyNote, Trash2, Wifi, X,
} from 'lucide-react';
import { Markdown } from './markdown.jsx';
import { confirmDialog } from './confirm.js';
import { useModalA11y } from './modalA11y.js';
import { imageSrc } from './imageModel.js';
import { timeLabel } from './appCore.js';
import { collectMemberImages, collectMemberMoments, deriveMemberProfile } from './groupMedia.js';
import { countMemberWhisperUnread, findDirectThread, findWhisperThreadsForMember } from './groupPrivate.js';
import { GROUP_CHAT_PRESET } from './groupPreset.js';
import './groupMemberDrawer.css';

/**
 * 群成员「小手机」——真实手机外壳交互。
 *
 * 结构：
 * - 全屏覆盖层 + 手机壳（深色圆角边框、状态栏、灵动岛、底部 Home 指示条）+ 右上角关闭按钮；
 * - 锁屏页：大时钟/日期/星期、成员头像/名字/签名、未读通知（只列私聊/密语未读，可点击直达）；
 *   支持上滑（>60px）、点击、Enter/Space 解锁；首次打开显示锁屏，同一成员解锁后（localStorage 记忆）
 *   再次打开保持解锁，一键锁屏可重新锁定。锁屏只是外观效果，不是加密锁，没有 PIN；
 * - 主屏：成员小组件 + App 网格（私聊/相册/动态/密语/资料/便签/日历/设置）+ 底部 Dock；
 * - App 页：顶部返回主屏/标题/锁屏按钮；.gmd-body 是真实滚动容器，私聊/密语更新自动滚到底；
 *   initialTab=profile/private/whisper 解锁后直接进入对应 App（不再绕回主屏）；
 * - 资料：外观、简介、标签、发言数/加入时间、模型（只显示接口名与模型名，不显示任何密钥）；
 *   私聊、@TA、生成/重新生成头像、编辑资料（签名/简介/标签，保存交回 onSaveProfile）；
 * - 相册：collectMemberImages 网格；动态：collectMemberMoments 时间线；
 * - 私聊：direct 线程消息、发送/停止/清空/公开到群里、仅你与 TA 可见提示；
 * - 密语：findWhisperThreadsForMember 线程列表与消息，可查看/公开到群里；支持 initialWhisperId 定位线程，
 *   未读角标只用 whisperUnread（不含私聊未读）；
 * - 便签：成员摘要 + state.groupMemberNotes 备注（按群/成员保存、随备份/迁移；旧 localStorage 一次性迁移）；
 *   保存失败会显示错误状态，不再静默吞掉；无状态数据时回退本机缓存并明示不在备份中；
 * - 日历：真实当月日历网格，今天高亮，可切上/下月；
 * - 设置：群聊专用预设信息卡（GROUP_CHAT_PRESET，只读展示）+ 成员/手机信息。
 *
 * 所有本地状态（当前 app / 锁屏 / 编辑态 / 输入框 / 预览图 / 便签 / 日历月份）都由本组件管理；
 * 数据修改通过 props 回调交回 GroupChat / App，不访问接口密钥。
 */

const PROFILE_TAG_SPLIT = /[，,、;；\n]/;
const LOCK_SWIPE_THRESHOLD = 60;
const NOTE_MAX_CHARS = 2000;
const NOTE_STORAGE_PREFIX = 'mingle:group-member-note:v1';
const NOTE_SAVE_DEBOUNCE_MS = 320;
const PHONE_UNLOCK_STORAGE_KEY = 'mingle:group-member-unlocked:v1';
const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const CAL_WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

const PHONE_APPS = [
  { id: 'private', label: '私聊', icon: MessageCircle, hint: '和 TA 私聊' },
  { id: 'album', label: '相册', icon: Images, hint: 'TA 发过的图片' },
  { id: 'moments', label: '动态', icon: ImageIcon, hint: 'TA 的朋友圈' },
  { id: 'whisper', label: '密语', icon: Lock, hint: 'AI 成员之间的悄悄话' },
  { id: 'profile', label: '资料', icon: IdCard, hint: '外观、简介、标签与头像' },
  { id: 'notes', label: '便签', icon: StickyNote, hint: '成员摘要与我的备注' },
  { id: 'calendar', label: '日历', icon: CalendarDays, hint: '当月日历' },
  { id: 'settings', label: '设置', icon: Settings, hint: '群聊专用预设与手机信息' },
];
const PHONE_APP_IDS = new Set(PHONE_APPS.map((app) => app.id));
const DOCK_APP_IDS = ['private', 'album', 'moments', 'profile'];

function pad2(value) {
  return String(value).padStart(2, '0');
}

function formatClock(date) {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function formatLockDate(date) {
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${WEEKDAYS[date.getDay()] || ''}`.trim();
}

/** 打开小手机时：profile/private/whisper 等合法 app 直接进入，解锁后直达不再绕回主屏。 */
function resolveInitialApp(initialTab, { whisperEnabled = true, privateEnabled = true, momentsEnabled = true } = {}) {
  const wanted = String(initialTab || '').trim();
  if (!wanted || wanted === 'home') return 'home';
  if (!PHONE_APP_IDS.has(wanted)) return 'home';
  if (wanted === 'whisper' && !whisperEnabled) return 'home';
  if (wanted === 'private' && !privateEnabled) return 'home';
  if (wanted === 'moments' && !momentsEnabled) return 'home';
  return wanted;
}

function buildMonthCells(year, month) {
  const firstWeekday = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells = [];
  for (let i = 0; i < firstWeekday; i += 1) {
    cells.push({ empty: true, key: `empty-start-${i}` });
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    cells.push({
      empty: false,
      key: `${year}-${month}-${day}`,
      day,
      dateKey: `${year}-${month}-${day}`,
    });
  }
  let trailing = 0;
  while (cells.length % 7 !== 0) {
    cells.push({ empty: true, key: `empty-end-${trailing}` });
    trailing += 1;
  }
  return cells;
}

function noteStorageKey(groupId, memberId) {
  return `${NOTE_STORAGE_PREFIX}:${encodeURIComponent(String(groupId || ''))}:${encodeURIComponent(String(memberId || ''))}`;
}

function loadMemberNote(key) {
  try {
    if (!key || typeof window === 'undefined' || !window.localStorage) return '';
    const raw = window.localStorage.getItem(key);
    if (typeof raw !== 'string') return '';
    return raw.slice(0, NOTE_MAX_CHARS);
  } catch {
    return '';
  }
}

function saveMemberNote(key, value) {
  try {
    if (!key || typeof window === 'undefined' || !window.localStorage) return false;
    const clean = String(value || '').slice(0, NOTE_MAX_CHARS);
    if (clean.trim()) window.localStorage.setItem(key, clean);
    else window.localStorage.removeItem(key);
    return true;
  } catch {
    // localStorage 不可用时返回 false，由调用方显示错误状态。
    return false;
  }
}

/** 本次运行内已解锁的小手机（localStorage 不可用时的兜底）；以及 localStorage 持久记忆。 */
const unlockedPhoneMemory = new Set();

function phoneUnlockKey(groupId, memberId) {
  const gid = String(groupId || '').trim();
  const mid = String(memberId || '').trim();
  if (!gid || !mid) return '';
  return `${gid}:${mid}`;
}

function readUnlockedPhoneMap() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    const raw = window.localStorage.getItem(PHONE_UNLOCK_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function isPhoneUnlocked(groupId, memberId) {
  const key = phoneUnlockKey(groupId, memberId);
  if (!key) return false;
  if (unlockedPhoneMemory.has(key)) return true;
  const map = readUnlockedPhoneMap();
  if (map[key] === true) {
    unlockedPhoneMemory.add(key);
    return true;
  }
  return false;
}

function rememberPhoneUnlocked(groupId, memberId, unlocked) {
  const key = phoneUnlockKey(groupId, memberId);
  if (!key) return;
  if (unlocked) unlockedPhoneMemory.add(key);
  else unlockedPhoneMemory.delete(key);
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const map = readUnlockedPhoneMap();
    if (unlocked) map[key] = true;
    else delete map[key];
    if (Object.keys(map).length) window.localStorage.setItem(PHONE_UNLOCK_STORAGE_KEY, JSON.stringify(map));
    else window.localStorage.removeItem(PHONE_UNLOCK_STORAGE_KEY);
  } catch {
    // localStorage 不可用时只保留本次会话内的解锁记忆。
  }
}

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
  initialWhisperId = '',
  openSeq = 0,
  onSaveMemberNote,
  onClose,
  onMention,
  onAskImage,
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
  const noteGroupId = String(group?.id || '').trim();
  const noteMemberId = String(member?.id || '').trim();
  const initialNotesMap = state?.groupMemberNotes && typeof state.groupMemberNotes === 'object' && !Array.isArray(state.groupMemberNotes)
    ? state.groupMemberNotes
    : null;
  const initialNoteValue = (() => {
    if (initialNotesMap) {
      const groupMap = initialNotesMap[noteGroupId];
      const raw = groupMap && typeof groupMap === 'object' ? groupMap[noteMemberId] : '';
      return typeof raw === 'string' ? raw.slice(0, NOTE_MAX_CHARS) : '';
    }
    return loadMemberNote(noteStorageKey(noteGroupId, noteMemberId));
  })();
  // 当前打开的 app（'home' 表示主屏）；锁屏由 locked 单独控制。同一成员解锁后保持解锁，一键锁屏可重锁。
  const [activeTab, setActiveTab] = useState(() => resolveInitialApp(initialTab, {
    whisperEnabled,
    privateEnabled,
    momentsEnabled,
  }));
  const [locked, setLocked] = useState(() => !isPhoneUnlocked(noteGroupId, noteMemberId));
  const [now, setNow] = useState(() => new Date());
  const [lockPull, setLockPull] = useState(0);
  const [lockDragging, setLockDragging] = useState(false);
  const [calendarCursor, setCalendarCursor] = useState(() => {
    const today = new Date();
    return { year: today.getFullYear(), month: today.getMonth() };
  });
  const [noteText, setNoteText] = useState(() => initialNoteValue);
  const [noteStatus, setNoteStatus] = useState('idle');
  const [noteError, setNoteError] = useState('');
  const [editing, setEditing] = useState(false);
  const [draftSignature, setDraftSignature] = useState('');
  const [draftBio, setDraftBio] = useState('');
  const [draftTags, setDraftTags] = useState('');
  const [privateText, setPrivateText] = useState('');
  const [privateSending, setPrivateSending] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [preview, setPreview] = useState(null);
  const [whisperId, setWhisperId] = useState(() => String(initialWhisperId || '').trim());
  const [profileError, setProfileError] = useState('');

  const drawerRef = useRef(null);
  const bodyRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onSaveMemberNoteRef = useRef(onSaveMemberNote);
  onSaveMemberNoteRef.current = onSaveMemberNote;
  const noteTextRef = useRef(noteText);
  noteTextRef.current = noteText;
  const noteSaveTimerRef = useRef(null);
  const persistNoteRef = useRef(() => {});
  const lockDragRef = useRef({ active: false, startY: 0, moved: false, pointerId: null });
  const lockSuppressClickRef = useRef(false);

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

  const whisperUnread = useMemo(() => {
    try {
      return Number(countMemberWhisperUnread(threads, safeGroup?.id || '', safeMember?.id || '')) || 0;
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

  const clockText = formatClock(now);
  const lockDateText = formatLockDate(now);
  const todayKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
  const calendarCells = useMemo(
    () => buildMonthCells(calendarCursor.year, calendarCursor.month),
    [calendarCursor.year, calendarCursor.month],
  );

  const wallpaperStyle = coverSrc
    ? {
      backgroundImage: `linear-gradient(180deg, rgba(20,16,12,.34), rgba(20,16,12,.16) 36%, rgba(20,16,12,.62)), url("${coverSrc}")`,
    }
    : {
      backgroundImage: `linear-gradient(160deg, color-mix(in srgb, ${accent} 78%, #14120f) 0%, ${accent} 44%, color-mix(in srgb, ${accent} 42%, #14120f) 100%)`,
    };

  // 锁屏只列私聊/密语未读（相册/动态不是未读通知，只在主屏 App 角标显示中性数量）。
  const notifications = [];
  if (directUnread > 0) notifications.push({ key: 'private', icon: MessageCircle, text: `${directUnread} 条私聊未读`, tab: 'private' });
  if (whisperUnread > 0) notifications.push({ key: 'whisper', icon: Lock, text: `${whisperUnread} 条密语未读`, tab: 'whisper' });

  const widgetChips = [];
  if (directUnread > 0) widgetChips.push({ key: 'direct', text: `${directUnread} 条私聊未读` });
  if (whisperUnread > 0) widgetChips.push({ key: 'whisper', text: `${whisperUnread} 条密语未读` });
  if (moments.length > 0) widgetChips.push({ key: 'moments', text: `${moments.length} 条动态` });
  if (album.length > 0) widgetChips.push({ key: 'album', text: `${album.length} 张照片` });

  const statusLine = directUnread > 0
    ? `有 ${directUnread} 条私聊在等你回复`
    : whisperUnread > 0
      ? `有 ${whisperUnread} 条悄悄话还没看过`
      : (signature || '在线，随时可以聊两句');

  const appBadges = {};
  if (directUnread > 0) appBadges.private = { text: directUnread > 99 ? '99+' : String(directUnread), unread: true };
  if (whisperUnread > 0) appBadges.whisper = { text: whisperUnread > 99 ? '99+' : String(whisperUnread), unread: true };
  if (album.length > 0) appBadges.album = { text: album.length > 99 ? '99+' : String(album.length), unread: false };
  if (moments.length > 0) appBadges.moments = { text: moments.length > 99 ? '99+' : String(moments.length), unread: false };

  const visibleApps = PHONE_APPS
    .filter((app) => (app.id === 'whisper' ? whisperEnabled : true))
    .map((app) => ({
      ...app,
      disabled: (app.id === 'private' && privateEnabled === false)
        || (app.id === 'moments' && momentsEnabled === false),
    }));
  const dockApps = PHONE_APPS
    .filter((app) => DOCK_APP_IDS.includes(app.id))
    .filter((app) => !(app.id === 'private' && privateEnabled === false))
    .filter((app) => !(app.id === 'moments' && momentsEnabled === false));

  /* ---------- 时钟 / 便签 / 锁屏键盘 ---------- */

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  // 父级重新请求打开某个 app / 指定密语线程时（同一成员不重挂载），更新当前 app 与线程。
  useEffect(() => {
    setActiveTab(resolveInitialApp(initialTab, { whisperEnabled, privateEnabled, momentsEnabled }));
    setWhisperId(String(initialWhisperId || '').trim());
  }, [openSeq, initialTab, initialWhisperId]);

  // 便签：切换群/成员时从 state（或旧 localStorage 回退）读取。
  useEffect(() => {
    const notesMap = state?.groupMemberNotes && typeof state.groupMemberNotes === 'object' && !Array.isArray(state.groupMemberNotes)
      ? state.groupMemberNotes
      : null;
    const fromState = notesMap
      ? (() => {
        const groupMap = notesMap[noteGroupId];
        const raw = groupMap && typeof groupMap === 'object' ? groupMap[noteMemberId] : '';
        return typeof raw === 'string' ? raw.slice(0, NOTE_MAX_CHARS) : '';
      })()
      : loadMemberNote(noteStorageKey(noteGroupId, noteMemberId));
    setNoteText(fromState);
    setNoteStatus('idle');
    setNoteError('');
  }, [noteGroupId, noteMemberId]);

  useEffect(() => () => {
    if (!noteSaveTimerRef.current) return;
    window.clearTimeout(noteSaveTimerRef.current);
    noteSaveTimerRef.current = null;
    // 卸载时静默落最后一次输入，不再写本组件状态。
    persistNoteRef.current?.(noteTextRef.current, { silent: true });
  }, []);

  useEffect(() => {
    if (!locked) return undefined;
    const handleLockKey = (event) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.closest('button, a, input, textarea, select')) return;
      event.preventDefault();
      unlockPhone();
    };
    window.addEventListener('keydown', handleLockKey);
    return () => window.removeEventListener('keydown', handleLockKey);
  }, [locked]);

  /* ---------- 已读 / 滚动 ---------- */

  useEffect(() => {
    if (locked || activeTab !== 'private') return;
    if (directThread?.id && directThread.unread > 0 && typeof onMarkPrivateRead === 'function') {
      onMarkPrivateRead(directThread.id);
    }
  }, [locked, activeTab, directThread?.id, directThread?.unread, onMarkPrivateRead]);

  useEffect(() => {
    if (locked || activeTab !== 'whisper') return;
    if (activeWhisper?.id && activeWhisper.unread > 0 && typeof onMarkPrivateRead === 'function') {
      onMarkPrivateRead(activeWhisper.id);
    }
  }, [locked, activeTab, activeWhisper?.id, activeWhisper?.unread, onMarkPrivateRead]);

  const directMessages = Array.isArray(directThread?.messages) ? directThread.messages : [];
  const whisperMessages = Array.isArray(activeWhisper?.messages) ? activeWhisper.messages : [];
  const directTail = directMessages.length ? directMessages[directMessages.length - 1] : null;
  const whisperTail = whisperMessages.length ? whisperMessages[whisperMessages.length - 1] : null;
  // 消息数、末条 id/正文长度/状态/图片数变化都触发滚到底（流式正文增长也能跟随）。
  const directTailKey = `${directMessages.length}:${directTail?.id || ''}:${String(directTail?.content || '').length}:${directTail?.status || ''}:${Array.isArray(directTail?.images) ? directTail.images.length : 0}`;
  const whisperTailKey = `${whisperMessages.length}:${whisperTail?.id || ''}:${String(whisperTail?.content || '').length}:${whisperTail?.status || ''}:${Array.isArray(whisperTail?.images) ? whisperTail.images.length : 0}`;

  // 真正的滚动容器是 .gmd-body（不是 .gmd-private-list），私聊/密语新消息与流式更新都滚到底。
  useEffect(() => {
    if (locked || activeTab !== 'private') return;
    const el = bodyRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [locked, activeTab, directThread?.id, directTailKey]);

  useEffect(() => {
    if (locked || activeTab !== 'whisper') return;
    const el = bodyRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [locked, activeTab, activeWhisper?.id, whisperTailKey]);

  // 从私聊/密语切到其它 App 时回到顶部，避免沿用上一页的滚动位置。
  useEffect(() => {
    if (locked) return;
    if (activeTab === 'private' || activeTab === 'whisper') return;
    const el = bodyRef.current;
    if (el) el.scrollTop = 0;
  }, [activeTab, locked]);

  // 成员被移出群后抽屉自动收起。
  useEffect(() => {
    if (!safeMember) onCloseRef.current?.();
  }, [safeMember]);

  if (!safeGroup || !safeMember) return null;

  /* ---------- 手机锁屏 / 主屏 / 日历 ---------- */

  function unlockPhone() {
    lockDragRef.current = { active: false, startY: 0, moved: false, pointerId: null };
    lockSuppressClickRef.current = false;
    setLockPull(0);
    setLockDragging(false);
    setLocked(false);
    rememberPhoneUnlocked(noteGroupId, noteMemberId, true);
  }

  function lockPhone() {
    setEditing(false);
    setLockPull(0);
    setLockDragging(false);
    setLocked(true);
    rememberPhoneUnlocked(noteGroupId, noteMemberId, false);
  }

  /** 点击锁屏通知：解锁并直达私聊 / 密语 App（密语优先打开有未读的线程）。 */
  function handleNotificationOpen(tab) {
    if (tab === 'private') {
      if (privateEnabled === false) {
        unlockPhone();
        notify('群主已关闭私聊。', 'info');
        return;
      }
      setActiveTab('private');
      unlockPhone();
      return;
    }
    if (tab === 'whisper') {
      if (!whisperEnabled) {
        unlockPhone();
        notify('群主已关闭密语。', 'info');
        return;
      }
      const target = whisperThreads.find((item) => (Number(item?.unread) || 0) > 0) || whisperThreads[0];
      if (target?.id) setWhisperId(target.id);
      setActiveTab('whisper');
      unlockPhone();
    }
  }

  /* ---------- 便签（state.groupMemberNotes，失败可见） ---------- */

  function persistNoteValue(value, options = {}) {
    const silent = options?.silent === true;
    const clean = String(value ?? '').slice(0, NOTE_MAX_CHARS);
    const applyStatus = (status, error = '') => {
      if (silent) return;
      setNoteStatus(status);
      setNoteError(error);
    };
    const hasStateMap = Boolean(
      state?.groupMemberNotes
      && typeof state.groupMemberNotes === 'object'
      && !Array.isArray(state.groupMemberNotes),
    );
    if (!hasStateMap) {
      const ok = saveMemberNote(noteStorageKey(noteGroupId, noteMemberId), clean);
      if (ok) applyStatus('local');
      else applyStatus('error', '本机缓存不可用，备注没有保存。');
      return;
    }
    if (typeof onSaveMemberNoteRef.current !== 'function') {
      const ok = saveMemberNote(noteStorageKey(noteGroupId, noteMemberId), clean);
      if (ok) applyStatus('local', '当前未接入数据保存，备注仅保存在本机缓存，不在备份/迁移中。');
      else applyStatus('error', '当前无法保存备注：未接入保存回调，本机缓存也不可用。');
      return;
    }
    try {
      const result = onSaveMemberNoteRef.current(noteGroupId, noteMemberId, clean);
      if (result && typeof result.then === 'function') {
        applyStatus('saving');
        result.then(
          () => applyStatus('saved'),
          (error) => applyStatus('error', String(error?.message || '备注保存失败，请稍后重试。')),
        );
        return;
      }
      applyStatus('saved');
    } catch (error) {
      applyStatus('error', String(error?.message || '备注保存失败，请稍后重试。'));
    }
  }
  persistNoteRef.current = persistNoteValue;

  function handleNoteChange(event) {
    const value = String(event.target.value ?? '').slice(0, NOTE_MAX_CHARS);
    setNoteText(value);
    setNoteStatus('saving');
    setNoteError('');
    if (noteSaveTimerRef.current) window.clearTimeout(noteSaveTimerRef.current);
    noteSaveTimerRef.current = window.setTimeout(() => {
      noteSaveTimerRef.current = null;
      persistNoteRef.current?.(noteTextRef.current);
    }, NOTE_SAVE_DEBOUNCE_MS);
  }

  function flushNoteSave() {
    if (!noteSaveTimerRef.current) return;
    window.clearTimeout(noteSaveTimerRef.current);
    noteSaveTimerRef.current = null;
    persistNoteRef.current?.(noteTextRef.current);
  }

  function handleLockPointerDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    lockDragRef.current = {
      active: true,
      startY: event.clientY,
      moved: false,
      pointerId: event.pointerId,
    };
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // 某些环境不支持 pointer capture，退化为普通上滑。
    }
  }

  function handleLockPointerMove(event) {
    const drag = lockDragRef.current;
    if (!drag.active) return;
    const dy = event.clientY - drag.startY;
    if (Math.abs(dy) > 6) drag.moved = true;
    if (dy < 0) {
      setLockDragging(true);
      setLockPull(Math.min(160, -dy));
    } else {
      setLockPull(0);
    }
  }

  function handleLockPointerUp(event) {
    const drag = lockDragRef.current;
    if (!drag.active) return;
    const upDistance = drag.startY - event.clientY;
    lockDragRef.current = { active: false, startY: 0, moved: false, pointerId: null };
    try {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    } catch {
      // 忽略不支持 capture 的环境。
    }
    setLockDragging(false);
    setLockPull(0);
    if (upDistance >= LOCK_SWIPE_THRESHOLD) {
      unlockPhone();
      return;
    }
    if (drag.moved) {
      // 拖动距离不够时，松手后的 click 不应误触解锁（触屏 click 可能延迟）。
      lockSuppressClickRef.current = true;
      window.setTimeout(() => { lockSuppressClickRef.current = false; }, 400);
    }
  }

  function handleLockPointerCancel() {
    lockDragRef.current = { active: false, startY: 0, moved: false, pointerId: null };
    setLockDragging(false);
    setLockPull(0);
  }

  function handleLockClick() {
    if (lockSuppressClickRef.current) {
      lockSuppressClickRef.current = false;
      return;
    }
    unlockPhone();
  }

  function handleUnlockButtonClick(event) {
    event.stopPropagation();
    if (lockSuppressClickRef.current) {
      lockSuppressClickRef.current = false;
      return;
    }
    unlockPhone();
  }

  function handleUnlockKeyDown(event) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    unlockPhone();
  }

  function handleHomeBar() {
    if (locked) {
      unlockPhone();
      return;
    }
    setActiveTab('home');
  }

  function openApp(appId) {
    const meta = PHONE_APPS.find((app) => app.id === appId);
    if (!meta) return;
    if (appId === 'whisper' && !whisperEnabled) return;
    if (appId === 'private' && privateEnabled === false) {
      notify('群主已关闭私聊。', 'info');
      return;
    }
    if (appId === 'moments' && momentsEnabled === false) {
      notify('成员动态已关闭。', 'info');
      return;
    }
    setActiveTab(appId);
  }

  function shiftCalendar(delta) {
    setCalendarCursor((prev) => {
      const next = new Date(prev.year, prev.month + delta, 1);
      return { year: next.getFullYear(), month: next.getMonth() };
    });
  }

  function goToday() {
    const today = new Date();
    setCalendarCursor({ year: today.getFullYear(), month: today.getMonth() });
  }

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
            ? (mine ? <span className="gmd-msg-plain">{message.content}</span> : <Markdown content={message.content} renderHtml={state?.settings?.renderHtmlBlocks !== false && !streaming} />)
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
              {typeof onAskImage === 'function' ? (
                <button
                  type="button"
                  className="gmd-btn"
                  disabled={safeMember.enabled === false || safeMember.muted === true}
                  title={safeMember.enabled === false
                    ? `${displayName} 已停用，无法发图`
                    : (safeMember.muted === true
                      ? `${displayName} 已静音，解除静音后可发图`
                      : `让 ${displayName} 发张图（在群里只对 TA 明确要图）`)}
                  onClick={() => onAskImage(safeMember)}
                >
                  <ImageIcon size={13} aria-hidden="true" />让 TA 发张图
                </button>
              ) : null}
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
            <div className="gmd-private-list">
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
          {whisperUnread > 0 ? <em className="gmd-note-unread">{whisperUnread} 条未读</em> : null}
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
            <div className="gmd-private-list">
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

  /* ---------- 成员头部（资料 app 内复用） ---------- */

  function renderMemberHead() {
    return (
      <header className="gmd-head">
        <div
          className={`gmd-cover${coverSrc ? ' has-image' : ''}`}
          style={coverSrc
            ? { backgroundImage: `linear-gradient(180deg, rgba(20,16,12,.10), rgba(20,16,12,.34)), url("${coverSrc}")` }
            : { backgroundImage: `linear-gradient(135deg, ${accent} 0%, color-mix(in srgb, ${accent} 35%, var(--t-surface-2, #f6f2e9)) 100%)` }}
          aria-hidden="true"
        />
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
    );
  }

  /* ---------- 锁屏 ---------- */

  function renderLockScreen() {
    return (
      <div
        className="gmd-lock"
        role="region"
        aria-label={`${displayName} 的锁屏，上滑解锁`}
        onPointerDown={handleLockPointerDown}
        onPointerMove={handleLockPointerMove}
        onPointerUp={handleLockPointerUp}
        onPointerCancel={handleLockPointerCancel}
        onClick={handleLockClick}
      >
        <div
          className="gmd-lock-inner"
          style={{
            transform: `translateY(${-lockPull}px)`,
            transition: lockDragging ? 'none' : 'transform .22s ease',
          }}
        >
          <div className="gmd-lock-clock">{clockText}</div>
          <div className="gmd-lock-date">{lockDateText}</div>
          <div className="gmd-lock-member">
            <div className="gmd-lock-avatar">
              {safeMember.avatar ? (
                <img src={safeMember.avatar} alt={`${displayName} 的头像`} />
              ) : (
                <span className="gmd-lock-avatar-fallback" style={{ background: accent }} aria-hidden="true">
                  {displayName.slice(0, 1) || '?'}
                </span>
              )}
            </div>
            <b className="gmd-lock-name">{displayName}</b>
            <span className="gmd-lock-sign">{signature || '还没有个性签名'}</span>
          </div>
          <div className="gmd-lock-notifs" aria-label="未读通知摘要">
            {notifications.length > 0 ? notifications.map((item) => {
              const NotifIcon = item.icon;
              return (
                <button
                  type="button"
                  className="gmd-lock-notif is-action"
                  key={item.key}
                  title={`点击查看${item.tab === 'whisper' ? '密语' : '私聊'}`}
                  onClick={(event) => { event.stopPropagation(); handleNotificationOpen(item.tab); }}
                  onPointerDown={(event) => event.stopPropagation()}
                >
                  <span className="gmd-lock-notif-icon" aria-hidden="true"><NotifIcon size={13} /></span>
                  <span className="gmd-lock-notif-text">{item.text}</span>
                  <ChevronRight size={15} aria-hidden="true" />
                </button>
              );
            }) : (
              <div className="gmd-lock-notif is-empty">
                <span className="gmd-lock-notif-icon" aria-hidden="true"><Bell size={13} /></span>
                <span className="gmd-lock-notif-text">暂时没有未读私聊或密语</span>
              </div>
            )}
          </div>
        </div>
        <div className="gmd-lock-unlock-wrap">
          <button
            type="button"
            className="gmd-lock-unlock"
            title="点击或按 Enter 解锁（仅外观效果，不是加密锁）"
            aria-label="上滑解锁"
            onClick={handleUnlockButtonClick}
            onKeyDown={handleUnlockKeyDown}
          >
            <ChevronUp className="gmd-lock-chevron" size={18} aria-hidden="true" />
            <span>上滑解锁</span>
          </button>
          <span className="gmd-lock-hint">上滑或点击解锁 · 仅外观效果，不是加密锁</span>
        </div>
      </div>
    );
  }

  /* ---------- 主屏 ---------- */

  function renderHomeScreen() {
    return (
      <div className="gmd-home">
        <div className="gmd-home-scroll">
          <section className="gmd-home-widget" aria-label="成员小组件">
            <div className="gmd-widget-top">
              <button
                type="button"
                className="gmd-widget-avatar"
                title="打开资料"
                aria-label={`打开 ${displayName} 的资料`}
                onClick={() => openApp('profile')}
              >
                {safeMember.avatar ? (
                  <img src={safeMember.avatar} alt={`${displayName} 的头像`} />
                ) : (
                  <span className="gmd-widget-fallback" style={{ background: accent }} aria-hidden="true">
                    {displayName.slice(0, 1) || '?'}
                  </span>
                )}
              </button>
              <div className="gmd-widget-copy">
                <b>{displayName}</b>
                <span>{signature || '还没有个性签名'}</span>
              </div>
              <button
                type="button"
                className="gmd-icon-btn gmd-lock-btn"
                title="锁屏"
                aria-label="锁屏"
                onClick={lockPhone}
              >
                <Lock size={15} aria-hidden="true" />
              </button>
            </div>
            <p className="gmd-widget-status">{statusLine}</p>
            {widgetChips.length > 0 ? (
              <div className="gmd-widget-chips">
                {widgetChips.map((chip) => <span className="gmd-widget-chip" key={chip.key}>{chip.text}</span>)}
              </div>
            ) : null}
          </section>

          <div className="gmd-app-grid" aria-label="应用">
            {visibleApps.map((app) => {
              const AppIcon = app.icon;
              const badge = appBadges[app.id];
              return (
                <button
                  key={app.id}
                  type="button"
                  className={`gmd-app-tile${app.disabled ? ' is-disabled' : ''}`}
                  disabled={app.disabled}
                  title={app.disabled ? `${app.label}已关闭` : app.hint}
                  onClick={() => openApp(app.id)}
                >
                  <span className="gmd-app-icon-wrap">
                    <span
                      className="gmd-app-icon"
                      style={{ background: `color-mix(in srgb, ${accent} 34%, rgba(255,255,255,.16))` }}
                    >
                      <AppIcon size={22} aria-hidden="true" />
                    </span>
                    {badge ? (
                      <em className={`gmd-app-badge${badge.unread ? '' : ' is-count'}`}>{badge.text}</em>
                    ) : null}
                  </span>
                  <span className="gmd-app-name">{app.label}</span>
                  {app.disabled ? <span className="gmd-app-sub">已关闭</span> : null}
                </button>
              );
            })}
          </div>
        </div>

        <nav className="gmd-dock" aria-label="常用应用">
          {dockApps.map((app) => {
            const DockIcon = app.icon;
            const badge = appBadges[app.id];
            return (
              <button
                key={app.id}
                type="button"
                className="gmd-dock-item"
                title={app.hint}
                onClick={() => openApp(app.id)}
              >
                <span className="gmd-dock-icon-wrap">
                  <span className="gmd-dock-icon"><DockIcon size={20} aria-hidden="true" /></span>
                  {badge && badge.unread ? <em className="gmd-dock-badge">{badge.text}</em> : null}
                </span>
                <span className="gmd-dock-name">{app.label}</span>
              </button>
            );
          })}
        </nav>
      </div>
    );
  }

  /* ---------- 便签 / 日历 / 设置 ---------- */

  function renderNotesTab() {
    const hasStateNotesMap = Boolean(
      state?.groupMemberNotes
      && typeof state.groupMemberNotes === 'object'
      && !Array.isArray(state.groupMemberNotes),
    );
    let noteHint = hasStateNotesMap
      ? '自动保存到本地数据，会随备份导出；不会发送给模型'
      : '仅保存在本机缓存，不在备份/迁移中，不会发送给模型';
    if (noteStatus === 'saving') noteHint = '保存中…';
    else if (noteStatus === 'saved') noteHint = '已保存到本地数据，会随备份导出；不会发送给模型';
    else if (noteStatus === 'local') noteHint = '仅保存在本机缓存，不在备份/迁移中，不会发送给模型';
    else if (noteStatus === 'error') noteHint = '保存失败，请检查下面的错误提示';
    return (
      <div className="gmd-notes">
        <section className="gmd-notes-card">
          <div className="gmd-notes-head">
            <StickyNote size={15} aria-hidden="true" />
            <span>{displayName} 的便签</span>
          </div>
          {signature ? <p className="gmd-notes-sign">{signature}</p> : <p className="gmd-notes-sign is-empty">还没有个性签名</p>}
          {tags.length > 0 ? (
            <div className="gmd-tags">
              {tags.map((tag) => <span className="gmd-tag" key={tag}>{tag}</span>)}
            </div>
          ) : null}
          {bio ? <p className="gmd-bio">{bio}</p> : <p className="gmd-muted">还没有简介，可以在资料页补充。</p>}
        </section>
        <section className="gmd-section">
          <h3 className="gmd-section-title">我的备注</h3>
          <textarea
            className="gmd-note-input"
            value={noteText}
            rows={7}
            maxLength={NOTE_MAX_CHARS}
            placeholder="写下只有自己看的备注…"
            aria-label={`${displayName} 的便签备注`}
            onChange={handleNoteChange}
            onBlur={flushNoteSave}
          />
          <div className="gmd-notes-foot">
            <span className={`gmd-note-status${noteStatus === 'error' ? ' is-error' : ''}`} role="status" aria-live="polite">{noteHint}</span>
            <span>{noteText.length}/{NOTE_MAX_CHARS}</span>
          </div>
          {noteError ? (
            <p className="gmd-note-error" role="alert">
              <CircleAlert size={12} aria-hidden="true" />
              <span>{noteError}</span>
            </p>
          ) : null}
        </section>
      </div>
    );
  }

  function renderCalendarTab() {
    return (
      <div className="gmd-calendar">
        <div className="gmd-cal-head">
          <button
            type="button"
            className="gmd-cal-nav"
            title="上个月"
            aria-label="上个月"
            onClick={() => shiftCalendar(-1)}
          >
            <ChevronLeft size={16} aria-hidden="true" />
          </button>
          <b>{calendarCursor.year}年{calendarCursor.month + 1}月</b>
          <button
            type="button"
            className="gmd-cal-nav"
            title="下个月"
            aria-label="下个月"
            onClick={() => shiftCalendar(1)}
          >
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        </div>
        <div className="gmd-cal-weekdays" aria-hidden="true">
          {CAL_WEEKDAYS.map((weekday) => <span key={weekday}>{weekday}</span>)}
        </div>
        <div className="gmd-cal-grid" aria-label={`${calendarCursor.year}年${calendarCursor.month + 1}月日历`}>
          {calendarCells.map((cell) => (
            cell.empty ? (
              <span key={cell.key} className="gmd-cal-cell is-empty" aria-hidden="true" />
            ) : (
              <span
                key={cell.key}
                className={`gmd-cal-cell${cell.dateKey === todayKey ? ' is-today' : ''}`}
                title={cell.dateKey === todayKey ? '今天' : undefined}
              >
                {cell.day}
              </span>
            )
          ))}
        </div>
        <div className="gmd-cal-foot">
          <span>今天：{now.getFullYear()}年{now.getMonth() + 1}月{now.getDate()}日 {WEEKDAYS[now.getDay()]}</span>
          <button type="button" className="gmd-link-btn" onClick={goToday}>回到今天</button>
        </div>
      </div>
    );
  }

  function renderSettingsTab() {
    const presetName = String(GROUP_CHAT_PRESET?.name || '群聊专用预设').trim();
    const presetDescription = String(GROUP_CHAT_PRESET?.description || '').trim();
    const presetPrompt = String(GROUP_CHAT_PRESET?.systemPrompt || '').trim();
    const promptSummary = presetPrompt
      ? `${presetPrompt.slice(0, 240)}${presetPrompt.length > 240 ? '…' : ''}`
      : '未提供预设提示词内容。';
    return (
      <div className="gmd-settings">
        <section className="gmd-section gmd-settings-card">
          <h3 className="gmd-section-title">群聊专用预设</h3>
          <div className="gmd-preset-head">
            <b>{presetName}</b>
            <span className="gmd-role-tag">手机专用</span>
          </div>
          {presetDescription ? <p className="gmd-preset-desc">{presetDescription}</p> : null}
          <pre className="gmd-preset-prompt" aria-label="预设提示词摘要">{promptSummary}</pre>
          <p className="gmd-preset-note">群聊专用预设只在手机中显示，不会出现在单聊/外部预设列表。</p>
        </section>
        <section className="gmd-section">
          <h3 className="gmd-section-title">成员与手机信息</h3>
          <dl className="gmd-phone-meta">
            <div className="gmd-phone-meta-row">
              <dt>群聊</dt>
              <dd>{String(safeGroup?.name || '未命名群聊')}</dd>
            </div>
            <div className="gmd-phone-meta-row">
              <dt>成员</dt>
              <dd>{displayName}</dd>
            </div>
            <div className="gmd-phone-meta-row">
              <dt>接口</dt>
              <dd>{providerName}</dd>
            </div>
            <div className="gmd-phone-meta-row">
              <dt>模型</dt>
              <dd>{modelText || '未配置模型'}</dd>
            </div>
            <div className="gmd-phone-meta-row">
              <dt>系统</dt>
              <dd>Mingle 小手机 · 只在本机显示</dd>
            </div>
          </dl>
        </section>
      </div>
    );
  }

  /* ---------- App 页面 ---------- */

  function renderAppPage() {
    const appMeta = PHONE_APPS.find((app) => app.id === activeTab) || { id: activeTab, label: '小手机' };
    return (
      <div className="gmd-app-page">
        <header className="gmd-app-head">
          <button
            type="button"
            className="gmd-icon-btn gmd-back-btn"
            title="返回主屏"
            aria-label="返回主屏"
            onClick={() => setActiveTab('home')}
          >
            <ChevronLeft size={20} aria-hidden="true" />
          </button>
          <h3 className="gmd-app-title">{appMeta.label}</h3>
          <button
            type="button"
            className="gmd-icon-btn gmd-lock-btn"
            title="锁屏"
            aria-label="锁屏"
            onClick={lockPhone}
          >
            <Lock size={15} aria-hidden="true" />
          </button>
        </header>
        <div
          className="gmd-body"
          ref={bodyRef}
          role="tabpanel"
          id={`gmd-panel-${activeTab}`}
          aria-label={`${appMeta.label}应用`}
        >
          {activeTab === 'profile' ? (
            <>
              {renderMemberHead()}
              {renderProfileTab()}
            </>
          ) : null}
          {activeTab === 'album' ? renderAlbumTab() : null}
          {activeTab === 'moments' ? renderMomentsTab() : null}
          {activeTab === 'private' ? renderPrivateTab() : null}
          {activeTab === 'whisper' && whisperEnabled ? renderWhisperTab() : null}
          {activeTab === 'notes' ? renderNotesTab() : null}
          {activeTab === 'calendar' ? renderCalendarTab() : null}
          {activeTab === 'settings' ? renderSettingsTab() : null}
        </div>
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
      <div
        className="gmd-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={`${displayName} 的小手机`}
        ref={drawerRef}
        tabIndex={-1}
      >
        <button
          type="button"
          className="gmd-close"
          title="关闭小手机"
          aria-label="关闭小手机"
          onClick={() => onClose?.()}
        >
          <X size={16} aria-hidden="true" />
        </button>
        <div className="gmd-phone">
          <div className={`gmd-phone-screen ${locked ? 'is-locked' : (activeTab === 'home' ? 'is-home' : 'is-app')}`}>
            <div className="gmd-wallpaper" style={wallpaperStyle} aria-hidden="true" />
            <div className="gmd-statusbar">
              <span className="gmd-status-time">{clockText}</span>
              <span className="gmd-island" aria-hidden="true" />
              <span className="gmd-status-icons" aria-hidden="true">
                <Signal size={14} />
                <Wifi size={15} />
                <BatteryFull size={18} />
              </span>
            </div>
            <div className="gmd-screen-content">
              {locked ? renderLockScreen() : (activeTab === 'home' ? renderHomeScreen() : renderAppPage())}
            </div>
            <button
              type="button"
              className="gmd-homebar"
              title={locked ? '上滑解锁' : (activeTab === 'home' ? '主屏' : '回到主屏')}
              aria-label={locked ? '解锁小手机' : (activeTab === 'home' ? '主屏' : '回到主屏')}
              onClick={handleHomeBar}
            >
              <span className="gmd-homebar-bar" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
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
