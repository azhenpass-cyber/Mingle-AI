import { BUILTIN_PRESETS, DEFAULT_PRESET_ID, normalizePreset } from './library.js';
import { greetingMessage } from './characters.js';
import { personaAuthorFields } from './sessionModel.js';
import { stripImageBlocks } from './chatImages.js';
import { DEFAULT_IMAGE_RULE } from './imageRule.js';
import { normalizeAppearanceArchive } from './appearanceArchive.js';
import { MAX_MEMBER_NOTE_CHARS, normalizeGroupMemberNotes } from './groupChatCore.js';

// G01：群聊数据归一化（复用 groupChatCore，不产生循环依赖）。App 既可从本文件也可从群聊核心导入。
export {
  normalizeGroupChat, normalizeGroupChats, normalizeGroupMemberNotes, updateGroupMemberNote,
  mergeGroupMemberNotes, MAX_MEMBER_NOTE_CHARS,
} from './groupChatCore.js';

/** 从 App.jsx 顶部迁出的纯函数与常量；不依赖 React / DOM（loadStoredDrafts 仅在调用时读取 localStorage）。 */

export const worldbookOptionsOf = (st) => ({
  scanDepth: Math.min(50, Math.max(1, Math.round(Number(st?.settings?.worldbookScanDepth) || 6))),
  recursiveScanning: st?.settings?.worldbookRecursive === true,
  tokenBudget: Math.max(0, Math.round(Number(st?.settings?.worldbookTokenBudget) || 0)),
});
export const DEFAULT_QUICK_PROMPTS = ['继续推进剧情', '回顾一下前情', '切换到一个新场景', '写一段角色的内心独白', '总结当前章节'];

/**
 * T35 生图指令来源：
 * - 'worldbook'（默认）：世界书优先，软件只给新 img 格式、数量、位置、characters 与外观档案约束；
 * - 'software'：回退旧 T29 全局出图规则 + T33 阶段规则行为（测试/兼容用）。
 */
export const IMAGE_RULE_SOURCES = Object.freeze(['worldbook', 'software']);
export function normalizeImageRuleSource(value) {
  return value === 'software' ? 'software' : 'worldbook';
}

export const defaults = {
  providers: [],
  personas: [],
  sessions: [],
  // G01：群聊独立存储，不影响单聊 sessions；旧 state 缺该字段时由 normalizeGroupChats 返回 []。
  groupChats: [],
  // 群聊小手机：私聊/密语线程独立存储，旧 state 缺该字段时由 normalizePrivateThreads 返回 []。
  groupPrivateChats: [],
  // 群聊小手机：成员便签（我的备注）按群/成员存入 state，随保存/备份/旧数据迁移；旧数据缺字段时为空对象。
  groupMemberNotes: {},
  lastSessionId: '',
  images: [],
  workflows: [],
  imageTasks: [],
  imagePresets: [],
  presets: BUILTIN_PRESETS.map(normalizePreset),
  worldBooks: [],
  memories: [],
  regexRules: [],
  // T34：角色外观档案按 personaId 持久化（跨会话保留）；旧数据没有该字段时为空对象。
  appearanceArchives: {},
  settings: {
    activeProviderId: '', activeImageProviderId: '', activeWorkflowId: '', defaultPresetId: DEFAULT_PRESET_ID,
    temperature: 0.7, maxTokens: 2048, ttsRate: 1, autoSpeak: false,
    zoom: 1.15, userName: '你', userColor: '#c8795b', userDescription: '', userAppearanceTags: '', defaultImageSize: '768x1360', chatImageCount: 'story',
    memoryEnabled: true, shortMemoryCount: 50, memoryInterval: 20, memoryProviderId: '', memoryTokenBudget: 0, theme: 'paper',
    quickPrompts: DEFAULT_QUICK_PROMPTS, disclaimerAccepted: false, imagePromptConfirm: false, imagePromptMode: 'tags', imageRule: { ...DEFAULT_IMAGE_RULE }, imageRuleSource: 'worldbook', imageUpscaleEnabled: true,
    worldbookScanDepth: 6, worldbookRecursive: false, worldbookTokenBudget: 0,
    contextTokenBudget: 0,
    imageStudioSize: '768x1360', imageStudioKeepSize: false, workflowLastUsed: {}, renderHtmlBlocks: true,
    recentImagePresets: [], recentPrompts: [], promptSnippets: [], lastImageSeed: 0,
  },
};

/** 归一化按 personaId 保存的外观档案表；丢弃空档案与非法值，旧数据缺失时返回 {}。 */
export function normalizeAppearanceArchives(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [personaId, value] of Object.entries(raw)) {
    const key = String(personaId || '').trim();
    if (!key || !value || typeof value !== 'object') continue;
    const archive = normalizeAppearanceArchive(value);
    if (Object.keys(archive.characters).length || archive.present.length) out[key] = archive;
  }
  return out;
}

export const id = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `id-${Date.now()}-${Math.random().toString(16).slice(2)}`);
export const stamp = () => new Date().toISOString();
export const kindLabels = { openai: 'OpenAI 兼容', anthropic: 'Anthropic', gemini: 'Google Gemini', ollama: 'Ollama 本地', 'openai-image': 'OpenAI 兼容生图', 'gemini-image': 'Gemini 生图', nai: 'NovelAI (NAI)', comfyui: 'ComfyUI', 'sd-webui': 'SD WebUI', 'custom-image': '自定义生图' };
export const SESSION_DRAFTS_KEY = 'mingle:session-drafts:v1';
export function loadStoredDrafts() {
  try {
    const parsed = JSON.parse(localStorage.getItem(SESSION_DRAFTS_KEY) || '{}');
    const map = new Map();
    if (parsed && typeof parsed === 'object') {
      for (const [idValue, draft] of Object.entries(parsed)) {
        if (!idValue || !draft || typeof draft !== 'object') continue;
        const text = typeof draft.text === 'string' ? draft.text : '';
        const attachments = Array.isArray(draft.attachments) ? draft.attachments : [];
        if (text || attachments.length) map.set(idValue, { text, attachments });
      }
    }
    return map;
  } catch { return new Map(); }
}
/** 旧版成员便签 localStorage key 前缀；一次性迁移到 state.groupMemberNotes 后清除这些旧 key。 */
export const MEMBER_NOTE_STORAGE_PREFIX = 'mingle:group-member-note:v1';

function decodeLegacyNotePart(value) {
  try { return decodeURIComponent(value); } catch { return String(value || ''); }
}

/**
 * 扫描旧版成员便签（localStorage key 形如 mingle:group-member-note:v1:<groupId>:<memberId>）。
 * 返回 { notes, keys }：notes 为归一化后的 { [groupId]: { [memberId]: text } }；keys 为发现的旧 key 列表。
 * 容错：storage 不可用、JSON/编码异常、空值都会忽略；只读取，不删除（删除交给迁移保存成功后的 clearLegacyMemberNotes）。
 */
export function collectLegacyMemberNotes(storage = (typeof localStorage !== 'undefined' ? localStorage : null)) {
  const keys = [];
  const notes = {};
  if (!storage || typeof storage !== 'object') return { notes: {}, keys };
  const allKeys = [];
  if (typeof storage.key === 'function') {
    let length = 0;
    try { length = Number(storage.length) || 0; } catch { length = 0; }
    for (let index = 0; index < length; index += 1) {
      try {
        const key = storage.key(index);
        if (typeof key === 'string' && key) allKeys.push(key);
      } catch { /* ignore */ }
    }
  } else {
    allKeys.push(...Object.keys(storage));
  }
  const prefix = `${MEMBER_NOTE_STORAGE_PREFIX}:`;
  for (const key of allKeys) {
    if (!key.startsWith(prefix)) continue;
    const rest = key.slice(prefix.length);
    const match = rest.match(/^([^:]+):([^:]+)$/);
    if (!match) continue;
    let raw = '';
    try { raw = storage.getItem(key); } catch { raw = ''; }
    if (typeof raw !== 'string') continue;
    const text = raw.slice(0, MAX_MEMBER_NOTE_CHARS);
    if (!text.trim()) continue;
    const groupId = String(decodeLegacyNotePart(match[1])).trim();
    const memberId = String(decodeLegacyNotePart(match[2])).trim();
    if (!groupId || !memberId) continue;
    if (!notes[groupId] || typeof notes[groupId] !== 'object') notes[groupId] = {};
    notes[groupId][memberId] = text;
    keys.push(key);
  }
  return { notes: normalizeGroupMemberNotes(notes), keys };
}

/** 清除已迁移的旧版成员便签 key；只删除带成员便签前缀的 key，返回成功删除数量。 */
export function clearLegacyMemberNotes(storage = (typeof localStorage !== 'undefined' ? localStorage : null), keys = []) {
  if (!storage || typeof storage.removeItem !== 'function' || !Array.isArray(keys)) return 0;
  const prefix = `${MEMBER_NOTE_STORAGE_PREFIX}:`;
  let cleared = 0;
  for (const key of keys) {
    if (typeof key !== 'string' || !key.startsWith(prefix)) continue;
    try { storage.removeItem(key); cleared += 1; } catch { /* ignore */ }
  }
  return cleared;
}

export const chatErrorText = (message) => {
  const raw = String(message || '');
  if (!raw || raw.includes('请求过于频繁')) return raw;
  if (/(?:^|\D)429(?:\D|$)|too many requests|rate.?limit/i.test(raw)) {
    return `请求过于频繁（429 限流）：上游接口暂时限制了请求频率，请稍后点击“重试这条请求”，或检查接口额度/并发限制，也可临时切换模型或接口。${raw.includes('上游信息') ? '' : `（上游信息：${raw.slice(0, 160)}）`}`;
  }
  return raw;
};
export const timeLabel = (value) => {
  const date = new Date(value);
  const now = new Date();
  return date.toDateString() === now.toDateString()
    ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
};
export function buildSession(personasList, targetPersonaId, greetingIndex = 0, userName = '你', defaultPresetId = DEFAULT_PRESET_ID) {
  const target = personasList.find((item) => item.id === targetPersonaId) || personasList[0];
  const greeting = greetingMessage(target, userName, greetingIndex);
  return {
    id: id(), title: '新对话', personaId: target?.id || '', providerId: '', model: '', presetId: defaultPresetId || DEFAULT_PRESET_ID, temperature: null, maxTokens: null,
    pinned: false, favorite: false, folder: '', tags: [],
    memory: { summary: '', summarizedUntilId: '', summarizedAt: '', enabled: true, facts: [] },
    background: null,
    messages: greeting ? [{ ...greeting, ...personaAuthorFields(target) }] : [], createdAt: stamp(), updatedAt: stamp(),
  };
}

/** 用于记忆的聊天消息：去掉问候语、错误与空消息，并去掉配图代码块。 */
export function memoryMessagesOf(session) {
  return (session?.messages || [])
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && !m.greeting && !m.hidden && String(m.content || '').trim())
    .map((m) => ({ id: m.id, role: m.role, content: (stripImageBlocks(m.content || '') || String(m.content || '')).trim() }))
    .filter((m) => m.content);
}

/** 记忆状态：短记忆窗口（最近 N 条原文）之外、尚未总结的消息 = 可总结消息。 */
export function chatImagePolicyOption(value) {
  const raw = String(value ?? 'story').trim();
  if (raw === 'off' || raw === '0') return { value: 'off', label: '关闭配图' };
  if (raw === 'auto') return { value: 'auto', label: '自动配图' };
  const soft = raw.match(/^soft:(\d+)$/i);
  if (soft) return { value: `soft:${soft[1]}`, label: `最多 ${soft[1]} 张` };
  if (/^\d+$/.test(raw)) return { value: raw, label: `固定 ${raw} 张` };
  return { value: 'story', label: '仅剧情' };
}

export function memoryStatsOf(session, settings) {
  const list = memoryMessagesOf(session);
  const shortCount = Math.min(200, Math.max(4, Number(settings?.shortMemoryCount) || 50));
  const cutoff = Math.max(0, list.length - shortCount);
  const summarizedUntilId = session?.memory?.summarizedUntilId || '';
  const summarizedIndex = summarizedUntilId ? list.findIndex((m) => m.id === summarizedUntilId) : -1;
  const eligible = list.slice(Math.max(0, summarizedIndex + 1), cutoff);
  return { list, shortCount, cutoff, summarizedIndex, eligible, total: list.length };
}

export function resolveChatProvider(stateValue, session) {
  const list = stateValue.providers.filter((item) => item.type === 'chat');
  return (session?.providerId && list.find((item) => item.id === session.providerId)) || list.find((item) => item.id === stateValue.settings.activeProviderId) || null;
}

export function resolveImageProvider(stateValue) {
  const list = stateValue.providers.filter((item) => item.type === 'image');
  return list.find((item) => item.id === stateValue.settings.activeImageProviderId) || list[0] || null;
}

export function resolvePersona(stateValue, session) {
  return stateValue.personas.find((item) => item.id === session?.personaId) || stateValue.personas[0] || null;
}
