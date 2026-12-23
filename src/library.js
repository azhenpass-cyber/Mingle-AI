import { resolveMacros } from './characters.js';
import { buildWorldInfoDetailed, normalizeSelectiveLogic } from './worldinfo.js';

export { buildWorldInfoDetailed, normalizeSelectiveLogic };

const stamp = () => new Date().toISOString();
const newId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `lib-${Date.now()}-${Math.random().toString(16).slice(2)}`);

export const DEFAULT_PRESET_ID = 'preset-immersive-roleplay';
export const DEFAULT_PRESET_NAME = '沉浸式角色扮演';
/** 内置默认预设：每个会话必须选择一个预设，未选择时自动使用「沉浸式角色扮演」。 */
export const BUILTIN_PRESETS = [{
  id: DEFAULT_PRESET_ID,
  name: DEFAULT_PRESET_NAME,
  description: '默认沉浸式角色扮演预设：强调代入感、场景细节与角色一致性，不替用户行动。',
  builtin: true,
  temperature: 0.85,
  maxTokens: 2048,
  entries: [{
    id: 'entry-immersive-roleplay',
    name: '沉浸式角色扮演指令',
    enabled: true,
    role: 'system',
    content: '你正在进行沉浸式角色扮演。请始终以角色身份、口吻和性格回应，保持人设一致；用自然的动作、神态、对话和环境描写推进场景，让画面有代入感。不要替用户决定行动、替用户说话或描写用户的内心想法；不要跳出角色解释规则，除非用户明确要求。回复以中文为主，节奏张弛有度，避免复述用户已写的内容。',
  }],
}];
const LEGACY_BUILTIN_IDS = new Set(['preset-default', 'preset-precise', 'preset-creative', 'preset-brief']);

export function normalizePresetEntry(raw) {
  const e = raw && typeof raw === 'object' ? raw : {};
  return {
    id: typeof e.id === 'string' && e.id ? e.id : newId(),
    name: String(e.name || e.title || '').trim() || '未命名条目',
    content: String(e.content ?? e.prompt ?? e.text ?? ''),
    enabled: e.enabled === undefined ? true : Boolean(e.enabled),
    role: ['system', 'user', 'assistant'].includes(e.role) ? e.role : 'system',
    position: ['system', 'authorNote', 'postHistory'].includes(e.position) ? e.position : 'system',
  };
}

/**
 * 预设条目拼接成系统提示词：只拼接启用的 system 条目，保持条目顺序。
 * 作者注/Post-History 由聊天提示词构建器放到历史前后的位置；user/assistant 条目作为 few-shot 示例。
 */
export function presetPromptOf(preset) {
  const entries = Array.isArray(preset?.entries) ? preset.entries : [];
  return entries
    .filter((entry) => entry && entry.enabled !== false
      && (entry.role || 'system') === 'system'
      && (entry.position || 'system') === 'system'
      && String(entry.content || '').trim())
    .map((entry) => String(entry.content).trim())
    .join('\n\n');
}

export function normalizePreset(raw) {
  const p = raw && typeof raw === 'object' ? raw : {};
  const temp = p.temperature === null || p.temperature === undefined || p.temperature === '' ? null : Number(p.temperature);
  const tokens = p.maxTokens === null || p.maxTokens === undefined || p.maxTokens === '' ? null : Number(p.maxTokens);
  const rawEntries = Array.isArray(p.entries) ? p.entries.filter((e) => e && typeof e === 'object').map(normalizePresetEntry) : [];
  const legacyPrompt = String(p.systemPrompt || p.system_prompt || p.prompt || p.instructions || '');
  // 兼容旧预设：没有 entries 时把 systemPrompt 转成单个条目
  const entries = rawEntries.length ? rawEntries : (legacyPrompt.trim() ? [normalizePresetEntry({ id: 'entry-main', name: '系统提示词', content: legacyPrompt, enabled: true, role: 'system' })] : []);
  return {
    id: typeof p.id === 'string' && p.id ? p.id : newId(),
    name: String(p.name || '').trim() || '未命名预设',
    description: String(p.description || ''),
    entries,
    systemPrompt: presetPromptOf({ entries }),
    temperature: temp === null || Number.isNaN(temp) ? null : Math.min(2, Math.max(0, temp)),
    maxTokens: tokens === null || Number.isNaN(tokens) ? null : Math.min(200000, Math.max(64, Math.round(tokens))),
    builtin: Boolean(p.builtin),
    createdAt: typeof p.createdAt === 'string' && p.createdAt ? p.createdAt : stamp(),
    updatedAt: typeof p.updatedAt === 'string' && p.updatedAt ? p.updatedAt : stamp(),
  };
}

/**
 * 兼容导入：Mingle 预设、SillyTavern 聊天补全预设（prompts + prompt_order）、
 * SillyTavern 文本补全预设（system_prompt / new_chat_prompt / jailbreak_prompt 等字段）及常见别名。
 */
export function presetImportFromRaw(raw, filename = '') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('预设文件格式不正确。');
  const fallbackName = String(filename || '').replace(/\.json$/i, '').trim() || '导入的预设';
  let data = raw;
  const promptRoleOf = (p) => {
    const role = String(p?.role || 'system').toLowerCase();
    return role === 'user' || role === 'assistant' ? role : 'system';
  };
  const promptPositionOf = (p, role) => {
    if (role !== 'system') return 'system';
    const identifier = String(p?.identifier || p?.id || '').toLowerCase();
    return /^(?:jailbreak|post[-_]?history(?:[-_]?instructions)?)$/.test(identifier) ? 'postHistory' : 'system';
  };
  const promptSource = Array.isArray(raw.prompts)
    ? raw.prompts
    : (raw.prompts && typeof raw.prompts === 'object' ? Object.values(raw.prompts) : null);
  if (promptSource) {
    // SillyTavern 聊天补全预设：按 prompt_order（或 prompts 顺序）保留条目及文件默认开关
    const byId = new Map(promptSource.filter((p) => p && typeof p === 'object').map((p, index) => [String(p.identifier ?? p.id ?? index), p]));
    const orders = [];
    const pushOrder = (group) => {
      if (Array.isArray(group?.order)) orders.push(group.order);
      else if (Array.isArray(group)) orders.push(group);
    };
    if (Array.isArray(raw.prompt_order)) raw.prompt_order.forEach(pushOrder);
    else if (raw.prompt_order && typeof raw.prompt_order === 'object') Object.values(raw.prompt_order).forEach(pushOrder);
    if ((raw.data?.prompt_order || raw.data?.prompts) && !orders.length) {
      const nested = raw.data;
      if (Array.isArray(nested.prompt_order)) nested.prompt_order.forEach(pushOrder);
      else if (nested.prompt_order && typeof nested.prompt_order === 'object') Object.values(nested.prompt_order).forEach(pushOrder);
    }
    const ordered = [];
    const used = new Set();
    for (const order of orders) {
      for (const entry of order) {
        const key = String(entry?.identifier ?? entry?.id ?? '');
        const p = byId.get(key);
        if (!p || p.marker) continue;
        if (used.has(key)) continue;
        used.add(key);
        const role = promptRoleOf(p);
        const enabled = entry && entry.enabled !== undefined ? entry.enabled !== false : p.enabled !== false;
        ordered.push({ p, enabled, role, position: promptPositionOf(p, role) });
      }
    }
    // 没有 prompt_order 或 order 中未列出全部条目时，按 prompts 原顺序补齐
    for (const p of promptSource) {
      if (!p || p.marker) continue;
      const key = String(p.identifier ?? p.id ?? '');
      if (used.has(key)) continue;
      const role = promptRoleOf(p);
      used.add(key);
      ordered.push({ p, enabled: p.enabled !== false, role, position: promptPositionOf(p, role) });
    }
    const entries = ordered
      .filter(({ p }) => String(p.content || '').trim())
      .map(({ p, enabled, role, position }, index) => normalizePresetEntry({
        id: p.id || p.identifier || undefined,
        name: String(p.name || `条目 ${index + 1}`).trim().slice(0, 60),
        content: String(p.content).trim(),
        enabled,
        role,
        position,
      }));
    if (!entries.length) throw new Error('预设里没有可用的提示词条目。');
    const systemCount = entries.filter((entry) => entry.role === 'system').length;
    const exampleCount = entries.filter((entry) => entry.role !== 'system').length;
    const postHistoryCount = entries.filter((entry) => entry.position === 'postHistory').length;
    const enabledCount = entries.filter((entry) => entry.enabled).length;
    data = {
      name: raw.name || raw.preset_name || raw.data?.name || fallbackName,
      description: `从 SillyTavern 对话补全预设导入 · ${entries.length} 条（系统 ${systemCount}、示例 ${exampleCount}、Post-History ${postHistoryCount}；按文件默认启用 ${enabledCount} 条）`,
      entries,
      temperature: Number.isFinite(Number(raw.temperature ?? raw.temp)) ? Number(raw.temperature ?? raw.temp) : null,
      maxTokens: Number.isFinite(Number(raw.openai_max_tokens ?? raw.max_tokens ?? raw.maxTokens)) ? Number(raw.openai_max_tokens ?? raw.max_tokens ?? raw.maxTokens) : null,
    };
  } else if (!Array.isArray(raw.entries)) {
    // SillyTavern 文本补全预设 / 常见单段提示词字段
    const fieldMap = [
      ['system_prompt', '系统提示词', 'system'],
      ['new_chat_prompt', '新对话提示词', 'system'],
      ['jailbreak_prompt', 'Post-History 指令', 'postHistory'],
      ['nsfw_prompt', 'NSFW 提示词', 'system'],
      ['impersonation_prompt', '扮演提示词', 'system'],
      ['assistant_prefill', '助手预填', 'system'],
      ['instructions', '指令', 'system'],
    ];
    const fieldValues = fieldMap
      .map(([key, label, position]) => ({ key, label, position, value: raw[key] ?? raw.data?.[key] }))
      .filter(({ value }) => typeof value === 'string' && value.trim());
    if (fieldValues.length) {
      const entries = [];
      const seen = new Set();
      for (const { label, value, position } of fieldValues) {
        const content = String(value).trim();
        if (!content || seen.has(content)) continue;
        seen.add(content);
        entries.push(normalizePresetEntry({ name: label, content, enabled: true, role: 'system', position: position || 'system' }));
      }
      data = {
        name: raw.name || raw.preset_name || raw.data?.name || fallbackName,
        description: `从 SillyTavern 文本补全预设导入 · ${entries.length} 条`,
        entries,
        temperature: Number.isFinite(Number(raw.temperature ?? raw.temp)) ? Number(raw.temperature ?? raw.temp) : null,
        maxTokens: Number.isFinite(Number(raw.openai_max_tokens ?? raw.max_tokens ?? raw.maxTokens ?? raw.max_length)) ? Number(raw.openai_max_tokens ?? raw.max_tokens ?? raw.maxTokens ?? raw.max_length) : null,
      };
    } else if (raw.preset && typeof raw.preset === 'object' && !Array.isArray(raw.preset)) {
      data = { ...raw.preset, name: raw.name || raw.preset.name || fallbackName };
    } else if (!raw.name && !raw.systemPrompt && !raw.system_prompt) {
      throw new Error('预设文件缺少 name 或可识别的提示词条目。');
    }
  }
  return normalizePreset({ ...data, name: data.name || raw.name || fallbackName, id: newId(), builtin: false, createdAt: stamp(), updatedAt: stamp() });
}

export function mergePresets(saved) {
  const list = Array.isArray(saved) ? saved.map(normalizePreset).filter((item) => !LEGACY_BUILTIN_IDS.has(item.id)) : [];
  const builtinIds = new Set(BUILTIN_PRESETS.map((item) => item.id));
  const merged = BUILTIN_PRESETS.map((builtin) => list.find((item) => item.id === builtin.id) || normalizePreset(builtin));
  for (const item of list) if (!builtinIds.has(item.id)) merged.push(item);
  return merged;
}

/** 会话必须绑定一个预设：未选 / 预设已不存在时回退到默认「沉浸式角色扮演」。 */
export function resolveSessionPreset(presets, presetId) {
  const list = Array.isArray(presets) ? presets : [];
  return list.find((item) => item.id === presetId)
    || list.find((item) => item.id === DEFAULT_PRESET_ID)
    || list[0]
    || null;
}

function keywordListOf(value) {
  if (Array.isArray(value)) return value.map((item) => String(item ?? '').trim()).filter(Boolean);
  if (value === null || value === undefined) return [];
  return String(value).split(/[,，、\n]/).map((item) => item.trim()).filter(Boolean);
}

function optionalNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeScanDepth(value) {
  const number = optionalNumber(value);
  if (number === null || number <= 0) return null;
  return Math.max(1, Math.round(number));
}

function normalizeTokenBudget(value) {
  const number = optionalNumber(value);
  if (number === null) return null;
  return Math.max(0, Math.round(number));
}

function normalizeRecursiveScanning(value) {
  if (typeof value === 'boolean') return value;
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return value !== 0;
  const text = String(value).trim().toLowerCase();
  if (text === 'true' || text === '1' || text === 'on' || text === 'yes') return true;
  if (text === 'false' || text === '0' || text === 'off' || text === 'no') return false;
  return null;
}

function normalizeBooleanFlag(value, fallback = false) {
  if (typeof value === 'boolean') return value;
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'number') return value !== 0;
  const text = String(value).trim().toLowerCase();
  if (text === 'true' || text === '1' || text === 'on' || text === 'yes') return true;
  if (text === 'false' || text === '0' || text === 'off' || text === 'no') return false;
  return fallback;
}

// 归一化时显式处理这些别名/字段；其余未知字段原样保留，避免 SillyTavern 的
// position/depth/role/probability/group 等高级字段在导入/保存时丢失。
const KNOWN_LORE_ENTRY_KEYS = new Set([
  'id', 'name', 'comment', 'keywords', 'keys', 'key', 'secondaryKeys', 'secondary_keys', 'keysecondary',
  'keywordsText', 'secondaryKeysText',
  'content', 'appearanceMoss', 'appearance_moss', 'appearanceTags', 'appearance_tags',
  'constant', 'enabled', 'disable', 'disabled', 'priority', 'order', 'insertion_order', 'insertionOrder',
  'selective', 'selectiveLogic', 'selective_logic', 'caseSensitive', 'case_sensitive',
  'matchWholeWords', 'match_whole_words',
]);

const KNOWN_WORLD_BOOK_KEYS = new Set([
  'id', 'name', 'description', 'enabled', 'disable', 'disabled', 'scanDepth', 'scan_depth',
  'recursiveScanning', 'recursive_scanning', 'tokenBudget', 'token_budget', 'entries', 'builtin',
  'createdAt', 'updatedAt', 'character_book', 'data', 'lorebook', 'world_info', 'worldInfo', 'originalData',
]);

export function normalizeLoreEntry(raw) {
  const e = raw && typeof raw === 'object' ? raw : {};
  const extras = {};
  for (const [key, value] of Object.entries(e)) {
    if (!KNOWN_LORE_ENTRY_KEYS.has(key)) extras[key] = value;
  }
  const rawKeywords = Array.isArray(e.keywords) ? e.keywords
    : Array.isArray(e.keys) ? e.keys
      : Array.isArray(e.key) ? e.key
        : (e.keywords ?? e.keys ?? e.key ?? '');
  const keywords = keywordListOf(rawKeywords);
  const rawSecondaryKeys = e.secondaryKeys ?? e.secondary_keys ?? e.keysecondary ?? [];
  // SillyTavern 的 selective=false 表示忽略次要关键词；Mingle 自身数据没有该字段时仍保留次要关键词
  const selective = e.selective !== false;
  const secondaryKeys = selective ? keywordListOf(rawSecondaryKeys) : [];
  // 遵循导入时的默认开关：enabled / disable（SillyTavern 世界书用 disable 反向表示）/ 都没写时默认启用
  let enabled = true;
  if (e.enabled !== undefined) enabled = Boolean(e.enabled);
  else if (e.disable !== undefined) enabled = !Boolean(e.disable);
  else if (e.disabled !== undefined) enabled = !Boolean(e.disabled);
  const priorityValue = e.priority ?? e.order ?? e.insertion_order ?? e.insertionOrder ?? 0;
  return {
    ...extras,
    id: typeof e.id === 'string' && e.id ? e.id : newId(),
    name: String(e.name || e.comment || '').trim() || '未命名条目',
    keywords,
    secondaryKeys,
    selective,
    selectiveLogic: normalizeSelectiveLogic(e.selectiveLogic ?? e.selective_logic, 'AND_ANY'),
    caseSensitive: normalizeBooleanFlag(e.caseSensitive ?? e.case_sensitive, false),
    matchWholeWords: normalizeBooleanFlag(e.matchWholeWords ?? e.match_whole_words, false),
    content: String(e.content || ''),
    // 生图角色固定外观（最高优先级）：统一使用通用标签；旧 appearanceMoss 仅保留兼容，不丢弃
    appearanceMoss: String(e.appearanceMoss ?? e.appearance_moss ?? '').trim().slice(0, 600),
    appearanceTags: String(e.appearanceTags ?? e.appearance_tags ?? '').trim().slice(0, 600),
    constant: Boolean(e.constant),
    enabled,
    priority: Number.isFinite(Number(priorityValue)) ? Number(priorityValue) : 0,
  };
}

/** 兼容 SillyTavern / 角色卡 character_book / 裸条目表 / 裸条目数组等世界书包装。 */
function unwrapWorldBookSource(raw) {
  if (Array.isArray(raw)) return { name: '', entries: raw };
  if (!raw || typeof raw !== 'object') return {};
  let w = raw;
  const nested = raw.character_book || raw.data?.character_book || raw.lorebook || raw.world_info || raw.worldInfo || raw.originalData?.character_book;
  if (nested && typeof nested === 'object' && !Array.isArray(nested) && (nested.entries || Array.isArray(nested))) {
    w = { ...raw, ...nested, name: raw.name || nested.name || raw.originalData?.name || '' };
  } else if (raw.data && typeof raw.data === 'object' && (raw.data.entries || Array.isArray(raw.data.entries))) {
    w = { ...raw, ...raw.data, name: raw.name || raw.data.name || '' };
  } else if (raw.originalData && typeof raw.originalData === 'object' && raw.originalData.entries && !raw.entries) {
    w = { ...raw, ...raw.originalData, name: raw.name || raw.originalData.name || '' };
  }
  if (!w.entries && !Array.isArray(w)) {
    const values = Object.values(w).filter((value) => value && typeof value === 'object' && !Array.isArray(value));
    const looksLikeEntryMap = values.length > 0
      && values.some((value) => 'content' in value || 'keys' in value || 'key' in value || 'comment' in value)
      && !('name' in w && ('description' in w || 'scanDepth' in w));
    if (looksLikeEntryMap) w = { ...w, entries: w };
  }
  return w;
}

export function normalizeWorldBook(rawInput) {
  const w = unwrapWorldBookSource(rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput) ? rawInput : rawInput);
  let rawEntries = w.entries;
  // SillyTavern 世界书导出是 { "0": {...}, "1": {...} } 的对象映射
  if (rawEntries && !Array.isArray(rawEntries) && typeof rawEntries === 'object') rawEntries = Object.values(rawEntries);
  let bookEnabled = true;
  if (w.enabled !== undefined) bookEnabled = Boolean(w.enabled);
  else if (w.disable !== undefined) bookEnabled = !Boolean(w.disable);
  else if (w.disabled !== undefined) bookEnabled = !Boolean(w.disabled);
  const extras = {};
  for (const [key, value] of Object.entries(w)) {
    // SillyTavern 的条目映射键（"0"、"1"…）不是世界书元数据，避免随 extras 重复保存。
    if (/^\d+$/.test(key)) continue;
    if (!KNOWN_WORLD_BOOK_KEYS.has(key)) extras[key] = value;
  }
  return {
    ...extras,
    id: typeof w.id === 'string' && w.id ? w.id : newId(),
    name: String(w.name || w.originalData?.name || '').trim() || '未命名世界书',
    description: String(w.description || w.originalData?.description || ''),
    enabled: bookEnabled,
    scanDepth: normalizeScanDepth(w.scanDepth ?? w.scan_depth),
    recursiveScanning: normalizeRecursiveScanning(w.recursiveScanning ?? w.recursive_scanning),
    tokenBudget: normalizeTokenBudget(w.tokenBudget ?? w.token_budget),
    entries: Array.isArray(rawEntries) ? rawEntries.filter((e) => e && typeof e === 'object').map(normalizeLoreEntry) : [],
    builtin: Boolean(w.builtin),
    createdAt: typeof w.createdAt === 'string' && w.createdAt ? w.createdAt : stamp(),
    updatedAt: typeof w.updatedAt === 'string' && w.updatedAt ? w.updatedAt : stamp(),
  };
}

/**
 * 扫描世界书：常驻条目始终注入；关键词条目在最近消息命中时注入。
 * 保持旧调用签名与返回字符串行为；详细匹配日志请直接调用 buildWorldInfoDetailed。
 */
export function buildWorldInfo(worldBooks, messages, macros = {}) {
  const bag = macros && typeof macros === 'object' ? macros : {};
  const charName = bag.charName || '角色';
  const userName = bag.userName || '你';
  return buildWorldInfoDetailed(worldBooks, messages, bag, {
    charName,
    userName,
    resolveContent: (entry) => resolveMacros(entry.content, charName, userName),
  }).text;
}

export function presetCard(preset) {
  return {
    format: 'mingle-preset',
    version: 2,
    name: preset.name,
    description: preset.description,
    entries: (preset.entries || []).map((entry) => ({ id: entry.id, name: entry.name, content: entry.content, enabled: entry.enabled !== false, role: entry.role || 'system', position: entry.position || 'system' })),
    systemPrompt: presetPromptOf(preset),
    temperature: preset.temperature,
    maxTokens: preset.maxTokens,
  };
}

export function worldBookCard(book) {
  const source = book && typeof book === 'object' ? book : {};
  const rawEntries = Array.isArray(source.entries)
    ? source.entries
    : (source.entries && typeof source.entries === 'object' ? Object.values(source.entries) : []);
  const entries = rawEntries
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => {
      const { keywordsText, secondaryKeysText, ...rest } = entry;
      const normalized = normalizeLoreEntry({
        ...rest,
        keywords: keywordsText !== undefined ? keywordsText : (Array.isArray(entry.keywords) ? entry.keywords : rest.keywords),
        secondaryKeys: secondaryKeysText !== undefined
          ? secondaryKeysText
          : (Array.isArray(entry.secondaryKeys) ? entry.secondaryKeys : (rest.secondaryKeys ?? rest.secondary_keys ?? rest.keysecondary)),
      });
      return { ...rest, ...normalized };
    });
  const extras = {};
  for (const [key, value] of Object.entries(source)) {
    if (!KNOWN_WORLD_BOOK_KEYS.has(key)) extras[key] = value;
  }
  return {
    ...extras,
    format: 'mingle-worldbook',
    version: 1,
    name: source.name,
    description: source.description,
    enabled: source.enabled,
    scanDepth: normalizeScanDepth(source.scanDepth ?? source.scan_depth),
    recursiveScanning: normalizeRecursiveScanning(source.recursiveScanning ?? source.recursive_scanning),
    tokenBudget: normalizeTokenBudget(source.tokenBudget ?? source.token_budget),
    entries,
  };
}
