import { stripVariableDataTags } from './statusVariables.js';

/** 会话 / 消息相关的纯函数：归一化、摘要、预览等，不依赖 React，不读写持久化状态。 */

export const newSessionId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `id-${Date.now()}-${Math.random().toString(16).slice(2)}`);
export const sessionStamp = () => new Date().toISOString();

/** 只把较小的头像快照写进消息；大头像 dataURL（2MB+）不复制到每条消息，渲染时回退角色当前头像。 */
export const personaAuthorFields = (persona) => {
  const avatar = typeof persona?.avatar === 'string' ? persona.avatar : '';
  const snapshotAvatar = avatar && (!avatar.startsWith('data:') || avatar.length <= 50000) ? avatar : '';
  return {
    personaId: persona?.id || '',
    personaName: persona?.name || '',
    ...(snapshotAvatar ? { personaAvatar: snapshotAvatar } : {}),
    personaColor: persona?.color || '',
  };
};

/** 渲染时去掉只用于切换表情立绘的元数据标签。 */
export const stripEmotionTagsForDisplay = (text) => String(text ?? '')
  .replace(/\{\{\s*emotion(?:\s*::?\s*[^}]*)?\}\}/gi, '')
  .replace(/\[emotion\s*:\s*[^\]]*\]/gi, '')
  .replace(/<\s*emotion\s*>[^<]*<\s*\/\s*emotion\s*>/gi, '')
  .replace(/@@emo\s+[^\s\n]+/gi, '');

/** 随助手消息持久化的精简请求快照：截断超长文本，避免 state 无限膨胀。 */
export const compactRequestSnapshot = (preview) => {
  if (!preview) return null;
  const trim = (value, max = 12000) => {
    const text = String(value ?? '');
    return text.length > max ? `${text.slice(0, max)}\n…（已截断，原文共 ${text.length} 字）` : text;
  };
  return {
    ...preview,
    persisted: true,
    note: '这是随消息保存的精简请求快照：超长内容已截断；完整内容仅在本次运行期间保留。',
    worldInfo: trim(preview.worldInfo, 12000),
    memories: trim(preview.memories, 4000),
    longMemory: trim(preview.longMemory, 4000),
    pluginPreparedText: trim(preview.pluginPreparedText, 4000),
    messages: (preview.messages || []).map((item) => ({ role: item.role || 'user', content: trim(item.content, 12000) })),
  };
};

/** 会话级“重要事实”：固定保留，不参与滚动摘要覆盖。 */
export function normalizeMemoryFacts(raw) {
  return (Array.isArray(raw) ? raw : []).map((item) => {
    if (typeof item === 'string') {
      const text = item.trim();
      return text ? { id: newSessionId(), text, enabled: true } : null;
    }
    if (!item || typeof item !== 'object') return null;
    const text = String(item.text ?? item.content ?? '').trim();
    if (!text) return null;
    return {
      id: typeof item.id === 'string' && item.id ? item.id : newSessionId(),
      text,
      enabled: item.enabled === undefined ? true : Boolean(item.enabled),
    };
  }).filter(Boolean);
}

export function normalizeMessage(raw) {
  const m = raw && typeof raw === 'object' ? { ...raw } : {};
  m.id = m.id || newSessionId();
  m.role = ['user', 'assistant', 'error'].includes(m.role) ? m.role : 'assistant';
  m.content = typeof m.content === 'string' ? m.content : '';
  // 迁移旧数据：去掉每条消息里重复存储的大头像 dataURL，改为渲染时回退角色头像
  if (typeof m.personaAvatar === 'string' && m.personaAvatar.startsWith('data:') && m.personaAvatar.length > 50000) delete m.personaAvatar;
  m.createdAt = m.createdAt || sessionStamp();
  if (Array.isArray(m.versions) && m.versions.length) {
    m.versions = m.versions.map((v) => {
      if (typeof v === 'string') return { content: v, createdAt: m.createdAt, model: '', ...(m.reasoning ? { reasoning: String(m.reasoning) } : {}) };
      const reasoning = typeof v?.reasoning === 'string' ? v.reasoning : '';
      return {
        content: String(v?.content || ''), createdAt: v?.createdAt || m.createdAt, model: v?.model || '',
        ...(reasoning ? { reasoning } : {}),
        ...(v?.requestSnapshot ? { requestSnapshot: v.requestSnapshot } : {}),
        ...(Array.isArray(v?.images) && v.images.length ? { images: v.images.filter((b) => b && b.id).map((b) => ({ ...b })) } : {}),
      };
    });
    m.versionIndex = Math.min(Math.max(0, Number(m.versionIndex) || 0), m.versions.length - 1);
    m.content = m.versions[m.versionIndex].content;
    m.reasoning = m.reasoning || m.versions[m.versionIndex].reasoning || '';
  } else if (m.role === 'assistant') {
    m.versions = [{ content: m.content, createdAt: m.createdAt, model: m.model || '', ...(m.reasoning ? { reasoning: String(m.reasoning) } : {}) }];
    m.versionIndex = 0;
  }
  delete m.streaming;
  return m;
}

export function normalizeSession(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  return {
    id: s.id || newSessionId(),
    title: String(s.title || '新对话'),
    personaId: s.personaId || '',
    providerId: s.providerId || '',
    model: s.model || '',
    presetId: s.presetId || '',
    temperature: typeof s.temperature === 'number' ? s.temperature : null,
    maxTokens: typeof s.maxTokens === 'number' ? s.maxTokens : null,
    pinned: Boolean(s.pinned),
    favorite: Boolean(s.favorite),
    folder: String(s.folder || ''),
    tags: Array.isArray(s.tags) ? s.tags.map(String).filter(Boolean) : [],
    memory: {
      summary: String(s.memory?.summary || ''),
      summarizedUntilId: String(s.memory?.summarizedUntilId || ''),
      summarizedAt: s.memory?.summarizedAt || '',
      enabled: s.memory?.enabled === undefined ? true : Boolean(s.memory.enabled),
      facts: normalizeMemoryFacts(s.memory?.facts),
    },
    messages: Array.isArray(s.messages) ? s.messages.filter((m) => m && typeof m === 'object').map(normalizeMessage) : [],
    background: s.background && typeof s.background === 'object' ? s.background : null,
    createdAt: s.createdAt || sessionStamp(),
    updatedAt: s.updatedAt || sessionStamp(),
  };
}

export const sortSessionsByList = (list) => [...list].sort((a, b) => {
  if (Boolean(b.pinned) !== Boolean(a.pinned)) return b.pinned ? 1 : -1;
  return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
});

export function sessionPreviewOf(session, queryText = '') {
  // 与侧栏搜索过滤保持一致：只跳过 hidden，error 消息也参与展示与命中高亮
  const messages = (session?.messages || []).filter((message) => !message.hidden);
  const q = String(queryText || '').trim().toLowerCase();
  if (q) {
    for (const message of messages) {
      const raw = stripVariableDataTags(String(message.content || ''));
      const index = raw.toLowerCase().indexOf(q);
      if (index < 0) continue;
      const start = Math.max(0, index - 20);
      const end = Math.min(raw.length, index + q.length + 60);
      return {
        hit: true,
        before: `${start > 0 ? '…' : ''}${raw.slice(start, index).replace(/\s+/g, ' ')}`,
        match: raw.slice(index, index + q.length),
        after: `${raw.slice(index + q.length, end).replace(/\s+/g, ' ')}${end < raw.length ? '…' : ''}`,
      };
    }
  }
  return { hit: false, text: stripVariableDataTags(String(messages.at(-1)?.content || '')).replace(/\s+/g, ' ').trim() || '开始一段新对话' };
}
