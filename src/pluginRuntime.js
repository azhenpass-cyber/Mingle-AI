/**
 * Tavo 兼容插件运行时（渲染进程侧）
 *
 * 负责：插件清单/配置加载、entry.js 执行、带插件作用域的 tavo 门面、
 * 文件/变量/聊天/消息/角色/世界书/正则/预设 API 映射、动作与生成钩子、
 * HTML 片段挂载。
 */
import { buildChatMessages, normalizePersona, resolveMacros } from './characters.js';
import { DEFAULT_PRESET_ID, buildWorldInfo, normalizeLoreEntry, normalizePreset, normalizeWorldBook, resolveSessionPreset } from './library.js';
import { buildMemoryInfo, normalizeMemory, normalizeRegexRule } from './texttools.js';
import {
  getPluginPermissionStatus,
  permissionGate,
} from './pluginPermissions.js';

let bridge = null;
const listeners = new Set();
let runtimeVersion = 0;

function bump() {
  runtimeVersion += 1;
  for (const listener of [...listeners]) {
    try { listener(); } catch { /* ignore */ }
  }
}

export function subscribePluginRuntime(listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function getPluginRuntimeVersion() { return runtimeVersion; }

/** 稳定的数字 id（Tavo 插件多用数字 id；用哈希映射到稳定的正整数）。 */
export function stableNumericId(kind, value) {
  const text = `${kind}:${String(value ?? '')}`;
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return ((hash >>> 0) % 2147483600) + 10;
}
export function tavoChatId(sessionId) { return stableNumericId('chat', sessionId); }
export function tavoMessageId(messageId) { return stableNumericId('message', messageId); }
export function tavoPersonaId(personaId) { return stableNumericId('character', personaId); }
export function tavoChatSummary(session) {
  if (!session) return null;
  return { id: tavoChatId(session.id), chatId: tavoChatId(session.id), name: session.title || '新对话', title: session.title || '新对话', updatedAt: session.updatedAt || '' };
}
export function tavoMessageSummary(message, session, index) {
  if (!message) return null;
  const role = message.role === 'error' ? 'assistant' : message.role;
  return {
    id: tavoMessageId(message.id),
    chatId: session ? tavoChatId(session.id) : 0,
    index: Number.isInteger(index) ? index : undefined,
    isUser: role === 'user',
    role,
    hidden: Boolean(message.hidden),
    content: String(message.content || ''),
    updatedAt: message.updatedAt || message.createdAt || '',
  };
}

const idGen = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `pl-${Date.now()}-${Math.random().toString(16).slice(2)}`);
const stamp = () => new Date().toISOString();

function getStateValue() { return bridge?.getState?.() || {}; }
function getCurrentSession() { return bridge?.getCurrentSession?.() || null; }
function getCurrentPersonaObject() { return bridge?.getCurrentPersona?.() || null; }
function updateStateWith(mutator) {
  if (!bridge?.updateState) return getStateValue();
  return bridge.updateState(mutator);
}
function showToast(text) {
  try { bridge?.toast?.(String(text ?? '')); } catch { /* ignore */ }
}

/* ---------------- 变量（tavo.get/set） ---------------- */
const emptyVars = () => ({ global: {}, chats: {}, characters: {}, messages: {} });
let vars = emptyVars();
let varsLoaded = false;
let varsLoading = null;
let varsSaveTimer = null;

async function ensureVarsLoaded() {
  if (varsLoaded) return vars;
  if (!varsLoading) {
    varsLoading = window.mingle.pluginVarsLoad().then((loaded) => {
      vars = {
        global: loaded?.global && typeof loaded.global === 'object' ? loaded.global : {},
        chats: loaded?.chats && typeof loaded.chats === 'object' ? loaded.chats : {},
        characters: loaded?.characters && typeof loaded.characters === 'object' ? loaded.characters : {},
        messages: loaded?.messages && typeof loaded.messages === 'object' ? loaded.messages : {},
      };
      varsLoaded = true;
      return vars;
    }).catch(() => { vars = emptyVars(); varsLoaded = true; return vars; });
  }
  return varsLoading;
}
function scheduleVarsSave() {
  if (varsSaveTimer) clearTimeout(varsSaveTimer);
  varsSaveTimer = setTimeout(() => {
    varsSaveTimer = null;
    try { window.mingle.pluginVarsSave(vars).catch(() => {}); } catch { /* ignore */ }
  }, 350);
}
function currentSessionUuid() { return getCurrentSession()?.id || ''; }
function resolveScopeEntry(scope, context = {}) {
  let name = 'chat';
  let explicitId = null;
  if (typeof scope === 'string') name = scope;
  else if (scope && typeof scope === 'object') {
    name = String(scope.scope || scope.type || 'chat');
    explicitId = scope.id ?? scope.key ?? scope.chatId ?? null;
  }
  const st = getStateValue();
  const session = getCurrentSession();
  const persona = getCurrentPersonaObject();
  if (name === 'global') return { bucket: 'global', id: 'global' };
  if (name === 'character') {
    let uuid = explicitId == null ? '' : String(explicitId);
    if (uuid && !(st.personas || []).some((item) => item.id === uuid)) {
      const found = (st.personas || []).find((item) => String(stableNumericId('character', item.id)) === uuid);
      if (found) uuid = found.id;
    }
    return { bucket: 'characters', id: uuid || persona?.id || 'default' };
  }
  if (name === 'message') {
    let uuid = explicitId == null ? '' : String(explicitId);
    if (uuid && !(session?.messages || []).some((item) => item.id === uuid)) {
      const found = (session?.messages || []).find((item) => String(stableNumericId('message', item.id)) === uuid);
      if (found) uuid = found.id;
    }
    return { bucket: 'messages', id: uuid || context.messageId || session?.messages?.[session.messages.length - 1]?.id || 'default' };
  }
  let uuid = explicitId == null ? '' : String(explicitId);
  if (uuid && !(st.sessions || []).some((item) => item.id === uuid)) {
    const found = (st.sessions || []).find((item) => String(stableNumericId('chat', item.id)) === uuid);
    if (found) uuid = found.id;
  }
  return { bucket: 'chats', id: uuid || currentSessionUuid() || 'default' };
}
function readVar(key, scope, context) {
  const entry = resolveScopeEntry(scope, context);
  const bucket = vars[entry.bucket] || {};
  if (entry.bucket === 'global') return bucket[key];
  return bucket[entry.id]?.[key];
}
function writeVar(key, value, scope, context) {
  const entry = resolveScopeEntry(scope, context);
  const bucketName = entry.bucket;
  if (bucketName === 'global') {
    if (value === null || value === undefined) delete vars.global[key];
    else vars.global[key] = value;
  } else {
    const map = vars[bucketName];
    if (value === null || value === undefined) {
      if (map[entry.id]) delete map[entry.id][key];
    } else {
      if (!map[entry.id] || typeof map[entry.id] !== 'object') map[entry.id] = {};
      map[entry.id][key] = value;
    }
  }
  scheduleVarsSave();
  return value ?? null;
}

/* ---------------- 插件状态与注册表 ---------------- */
const MAX_PLUGIN_ERRORS = 20;
let installedDescriptors = [];

/** 一次插件运行时快照：加载时先在新快照中构建，完成后原子替换，避免重载窗口期丢失旧 handlers。 */
function createRuntimeRegistry() {
  return {
    states: new Map(), // pluginId -> state
    handlers: new Map(), // pluginId -> Map(type -> handler[])
    inputActions: [],
    sidebarActions: [],
    lastMessageActions: [],
    fragments: [],
    fragmentHtml: new Map(),
    fileProcessors: new Map(),
    epoch: 0,
  };
}
let activeRuntime = createRuntimeRegistry();
let loadQueue = Promise.resolve();
let loadRequestId = 0;

function runtimeFallbackI18n() {
  return { locale: 'zh-CN', t: (key) => String(key ?? '') };
}
function pluginErrorMessage(error) {
  const raw = error && typeof error === 'object' && 'message' in error ? error.message : error;
  const text = String(raw ?? '').trim();
  return text || '未知错误';
}
function pluginStateName(state) {
  const raw = state?.manifest?.name;
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (raw && typeof raw === 'object') {
    if (typeof raw.$t === 'string') {
      try {
        const translated = state.i18n && typeof state.i18n.t === 'function' ? state.i18n.t(raw.$t, raw.params || {}) : '';
        if (translated && translated !== raw.$t) return translated;
      } catch { /* ignore */ }
      return raw.$t;
    }
    if (typeof raw.name === 'string' && raw.name.trim()) return raw.name.trim();
  }
  return state?.id || '';
}
/**
 * 记录插件加载/启动/运行错误。
 * runtime 为构建中的暂存快照时不触发 bump（加载完成后统一通知）；写入活动快照时触发订阅更新。
 * 同一条错误消息只保留一次，最多保留 MAX_PLUGIN_ERRORS 条，避免错误刷屏或无限增长。
 */
function recordPluginError(target, error, runtime = activeRuntime) {
  const id = typeof target === 'string' ? target : target?.id;
  if (!id) return false;
  const owner = runtime || activeRuntime;
  const state = owner.states.get(id);
  if (!state) return false;
  if (!Array.isArray(state.errors)) state.errors = [];
  const message = pluginErrorMessage(error);
  if (state.errors.includes(message)) return false;
  state.errors.push(message);
  if (state.errors.length > MAX_PLUGIN_ERRORS) state.errors.splice(0, state.errors.length - MAX_PLUGIN_ERRORS);
  if (owner === activeRuntime) bump();
  return true;
}

function handlerBucket(runtime, pluginId, type, create = false) {
  let perPlugin = runtime.handlers.get(pluginId);
  if (!perPlugin && create) { perPlugin = new Map(); runtime.handlers.set(pluginId, perPlugin); }
  if (!perPlugin) return null;
  let list = perPlugin.get(type);
  if (!list && create) { list = []; perPlugin.set(type, list); }
  return list || null;
}
function registerHandler(runtime, pluginId, type, handler) {
  if (!type || typeof handler !== 'function') return;
  const list = handlerBucket(runtime, pluginId, type, true);
  list.push(handler);
}
function handlersOfType(type, runtime = activeRuntime) {
  const result = [];
  for (const state of runtime.states.values()) {
    if (state.permissionBlocked) continue;
    const list = handlerBucket(runtime, state.id, type);
    if (list) for (const handler of list) result.push({ state, handler });
  }
  return result;
}

/* ---------------- i18n / 配置 ---------------- */
function deepResolveLocalized(value, i18n) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map((item) => deepResolveLocalized(item, i18n));
  if (value && typeof value === 'object') {
    if (typeof value.$t === 'string') return i18n.t(value.$t, value.params || {});
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = deepResolveLocalized(v, i18n);
    return out;
  }
  return value;
}
function makeI18n(primary, fallback, locale) {
  const lookup = (map, key) => {
    if (!map) return undefined;
    if (Object.prototype.hasOwnProperty.call(map, key)) return map[key];
    const parts = String(key).split('.');
    let cur = map;
    for (const part of parts) {
      if (!cur || typeof cur !== 'object' || !(part in cur)) return undefined;
      cur = cur[part];
    }
    return cur;
  };
  return {
    locale,
    t(key, params = {}) {
      let value = lookup(primary, key);
      if (value === undefined) value = lookup(fallback, key);
      if (value === undefined) value = key;
      if (value && typeof value === 'object' && typeof value.$t === 'string') value = lookup(primary, value.$t) ?? key;
      let text = typeof value === 'string' ? value : String(value ?? key);
      if (params && typeof params === 'object') {
        text = text.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (match, name) => (Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match));
        text = text.replace(/\{\s*([\w.-]+)\s*\}/g, (match, name) => (Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match));
      }
      return text;
    },
  };
}
async function loadI18n(pluginId, manifest) {
  const localization = manifest?.localization || {};
  const resources = localization.resources && typeof localization.resources === 'object' ? localization.resources : {};
  const keys = Object.keys(resources);
  const preferred = keys.includes('zh-CN') ? 'zh-CN' : (localization.defaultLocale && keys.includes(localization.defaultLocale) ? localization.defaultLocale : (keys.includes('zh') ? 'zh' : keys[0]));
  const fallbackLocale = localization.defaultLocale && resources[localization.defaultLocale] ? localization.defaultLocale : keys[0];
  const readLocale = async (locale) => {
    if (!locale || !resources[locale]) return null;
    try { return JSON.parse(await window.mingle.pluginRead(pluginId, resources[locale], 'utf8')); } catch { return null; }
  };
  const primary = await readLocale(preferred);
  const fallback = fallbackLocale && fallbackLocale !== preferred ? await readLocale(fallbackLocale) : primary;
  return makeI18n(primary, fallback, preferred || fallbackLocale || 'zh-CN');
}
function effectiveConfigOf(manifest, saved, i18n) {
  const schema = Array.isArray(manifest?.contributes?.settings?.schema) ? manifest.contributes.settings.schema : [];
  const result = {};
  for (const item of schema) {
    if (!item || typeof item !== 'object' || !item.key) continue;
    if (Object.prototype.hasOwnProperty.call(item, 'default')) {
      result[item.key] = deepResolveLocalized(item.default, i18n);
    }
  }
  if (saved && typeof saved === 'object') {
    for (const [key, value] of Object.entries(saved)) result[key] = value;
  }
  return result;
}
function localized(value, i18n) {
  if (value && typeof value === 'object' && typeof value.$t === 'string') return i18n.t(value.$t, value.params || {});
  return typeof value === 'string' ? value : String(value ?? '');
}
function pluginResourceUrl(pluginId, relPath) {
  if (!relPath) return '';
  if (/^https?:\/\//i.test(relPath) || relPath.startsWith('data:')) return relPath;
  const rel = String(relPath).replace(/\\/g, '/').replace(/^\/+/, '').split('/').filter((part) => part && part !== '.' && part !== '..').map(encodeURIComponent).join('/');
  return `mingle-plugin://${pluginId}/${rel}`;
}

/* ---------------- 插件加载 ---------------- */
async function buildPluginState(descriptor) {
  const manifest = descriptor.manifest || {};
  const i18n = await loadI18n(descriptor.id, manifest);
  const config = effectiveConfigOf(manifest, descriptor.config || {}, i18n);
  return { id: descriptor.id, descriptor, manifest, i18n, config, errors: [] };
}
function collectContributions(state, runtime = activeRuntime) {
  const c = state.manifest?.contributes || {};
  const id = state.id;
  for (const item of Array.isArray(c.inputActions) ? c.inputActions : []) {
    if (!item || !item.id) continue;
    runtime.inputActions.push({ pluginId: id, id: String(item.id), label: localized(item.label, state.i18n) || String(item.id), icon: item.icon ? pluginResourceUrl(id, item.icon) : '' });
  }
  for (const item of Array.isArray(c.sidebar) ? c.sidebar : []) {
    if (!item || !item.id) continue;
    runtime.sidebarActions.push({ pluginId: id, id: String(item.id), label: localized(item.label, state.i18n) || String(item.id) });
  }
  for (const item of Array.isArray(c.lastMessageActions) ? c.lastMessageActions : []) {
    if (!item || !item.id) continue;
    runtime.lastMessageActions.push({ pluginId: id, id: String(item.id), label: localized(item.label, state.i18n) || String(item.id), icon: item.icon ? pluginResourceUrl(id, item.icon) : '', role: item.role || 'any' });
  }
  for (const item of Array.isArray(c.htmlFragments) ? c.htmlFragments : []) {
    if (!item || !item.src) continue;
    let mount = String(item.mount || '/chat/body/end');
    let query = {};
    const qIndex = mount.indexOf('?');
    if (qIndex >= 0) {
      const params = new URLSearchParams(mount.slice(qIndex + 1));
      query = Object.fromEntries(params.entries());
      mount = mount.slice(0, qIndex);
    }
    if (mount === '/chat') mount = '/chat/body/end';
    if (mount === '/messages') mount = '/messages/end';
    runtime.fragments.push({ pluginId: id, fragmentId: String(item.id || item.src), src: String(item.src), mount, query });
  }
}
async function runPluginEntry(state, runtime = activeRuntime, gate = permissionGate(state.id, state.manifest || {})) {
  const manifest = state.manifest || {};
  // 未授权时绝不执行插件代码（performPluginLoad 已提前拦截，这里再做一次防御）。
  if (!gate.granted) return;
  const facade = createFacade(state, { fragmentId: null, messageId: null }, runtime);
  if (manifest.entry) {
    try {
      const code = await window.mingle.pluginRead(state.id, manifest.entry, 'utf8');
      if (code && code.trim()) {
        const fn = new Function('tavo', `${code}\n//# sourceURL=plugin://${state.id}/${manifest.entry}`);
        await fn(facade);
      }
    } catch (error) {
      console.error(`[plugin:${state.id}] entry error`, error);
      recordPluginError(state, error, runtime);
    }
  }
  const processors = Array.isArray(manifest.contributes?.fileProcessors) ? manifest.contributes.fileProcessors : [];
  // registerFileProcessor 属于 ui 钩子权限；未授权 ui 时不执行处理器注册脚本，避免无谓报错。
  if (gate.has('ui')) {
    for (const processorDef of processors) {
      if (!processorDef || !processorDef.id) continue;
      const entryFiles = Array.isArray(processorDef.entry) ? processorDef.entry : (processorDef.entry ? [processorDef.entry] : []);
      if (!entryFiles.length) continue;
      try {
        const chunks = [];
        for (const rel of entryFiles) {
          const code = await window.mingle.pluginRead(state.id, rel, 'utf8');
          if (code) chunks.push(code);
        }
        if (!chunks.length) continue;
        const fn = new Function('tavo', `${chunks.join('\n;\n')}\n//# sourceURL=plugin://${state.id}/processor-${processorDef.id}`);
        await fn(facade);
      } catch (error) {
        console.error(`[plugin:${state.id}] fileProcessor ${processorDef.id} error`, error);
        recordPluginError(state, error, runtime);
      }
    }
  }
}
function createFailedPluginState(descriptor, error) {
  const manifest = descriptor?.manifest && typeof descriptor.manifest === 'object' ? descriptor.manifest : {};
  return {
    id: descriptor.id,
    descriptor,
    manifest,
    i18n: runtimeFallbackI18n(),
    config: {},
    errors: [pluginErrorMessage(error)],
  };
}
async function performPluginLoad(descriptors, requestId) {
  const runtime = createRuntimeRegistry();
  await ensureVarsLoaded();
  if (requestId !== loadRequestId) return false;
  for (const descriptor of descriptors) {
    if (!descriptor || descriptor.enabled !== true || !descriptor.id) continue;
    let state;
    try {
      state = await buildPluginState(descriptor);
    } catch (error) {
      console.error(`[plugin:${descriptor.id}] init error`, error);
      state = createFailedPluginState(descriptor, error);
    }
    if (requestId !== loadRequestId) return false;
    runtime.states.set(state.id, state);
    // buildPluginState 失败时已带有启动错误，不再执行 entry，避免重复失败/重复报错。
    if (!state.errors.length) {
      const permission = getPluginPermissionStatus(state.id, state.manifest || {});
      if (!permission.granted) {
        // 未授权：不执行 entry / fragment 脚本，也不注册任何界面贡献；不写入 errors，插件页显示“待授权”而非运行错误。
        state.permissionBlocked = true;
        state.blockReason = '未授权：请在插件页同意权限';
        state.permissionReason = permission.reason;
        state.missingPermissions = [...permission.missingPermissions];
        state.requestedPermissions = [...permission.requested];
        state.legacyPermissions = Boolean(permission.legacy);
        continue;
      }
      const gate = permissionGate(state.id, state.manifest || {});
      try {
        // 界面按钮 / 侧栏 / 消息动作 / HTML 片段属于 ui 权限；未授权 ui 时不收集。
        if (gate.has('ui')) collectContributions(state, runtime);
      } catch (error) {
        console.error(`[plugin:${state.id}] contributions error`, error);
        recordPluginError(state, error, runtime);
      }
      try {
        await runPluginEntry(state, runtime, gate);
      } catch (error) {
        console.error(`[plugin:${state.id}] load error`, error);
        recordPluginError(state, error, runtime);
      }
      if (requestId !== loadRequestId) return false;
    }
  }
  if (requestId !== loadRequestId) return false;
  runtime.epoch = activeRuntime.epoch + 1;
  activeRuntime = runtime;
  bump();
  try {
    const current = bridge?.getCurrentSession?.();
    if (current && activeRuntime.states.size) emitEvent('chat:opened', { chatId: tavoChatId(current.id), chat: tavoChatSummary(current) });
  } catch (error) {
    console.error('[plugin] chat:opened dispatch failed', error);
  }
  return true;
}
/** 串行化并合并重载请求：只应用最后一次请求，构建完成后再原子替换活动运行时。 */
function loadPlugins(list) {
  const descriptors = Array.isArray(list) ? list : [];
  installedDescriptors = descriptors;
  const requestId = ++loadRequestId;
  const run = loadQueue.catch(() => {}).then(() => {
    if (requestId !== loadRequestId) return false;
    return performPluginLoad(descriptors, requestId);
  });
  loadQueue = run.catch(() => {});
  return run;
}
function reloadPlugins(list) {
  return loadPlugins(Array.isArray(list) ? list : installedDescriptors);
}
function setInstalledDescriptorConfig(pluginId, config) {
  let changed = false;
  installedDescriptors = installedDescriptors.map((descriptor) => {
    if (!descriptor || descriptor.id !== pluginId) return descriptor;
    changed = true;
    return { ...descriptor, config };
  });
  return changed;
}
function updatePluginConfig(pluginId, savedConfig) {
  const nextConfig = savedConfig && typeof savedConfig === 'object' && !Array.isArray(savedConfig) ? savedConfig : {};
  setInstalledDescriptorConfig(pluginId, nextConfig);
  const state = activeRuntime.states.get(pluginId);
  if (!state) return false;
  state.config = effectiveConfigOf(state.manifest, nextConfig, state.i18n);
  bump();
  return true;
}
async function readFragmentHtml(pluginId, src, runtime = activeRuntime) {
  const key = `${pluginId}:${src}`;
  if (runtime.fragmentHtml.has(key)) return runtime.fragmentHtml.get(key);
  const html = await window.mingle.pluginRead(pluginId, src, 'utf8');
  runtime.fragmentHtml.set(key, html);
  return html;
}

/* ---------------- 模式/数据映射辅助 ---------------- */
function findPersonaForSession(st, session) {
  const list = st.personas || [];
  return list.find((item) => item.id === session?.personaId) || list[0] || null;
}
function toTavoCharacter(persona) {
  if (!persona) return null;
  return {
    ...persona,
    id: stableNumericId('character', persona.id),
    characterId: stableNumericId('character', persona.id),
    name: persona.name || '未命名角色',
    nickname: persona.name || '未命名角色',
    avatar: persona.avatar || '',
    description: persona.description || '',
    personality: Array.isArray(persona.personality) ? persona.personality : [],
    category: persona.category || '',
    systemPrompt: persona.systemPrompt || '',
    first_mes: persona.greetings?.[0] || '',
    greetings: Array.isArray(persona.greetings) ? persona.greetings : [],
  };
}
function userPersonaOf(st) {
  return {
    id: 1,
    name: st.settings?.userName || '你',
    color: st.settings?.userColor || '#c8795b',
    description: st.settings?.userDescription || '',
    avatar: '',
  };
}
function findPersonaByTavoId(st, id) {
  if (id && typeof id === 'object') id = id.id ?? id.characterId;
  const raw = String(id ?? '');
  return (st.personas || []).find((item) => item.id === raw || String(stableNumericId('character', item.id)) === raw) || null;
}
function findSessionByTavoId(st, id) {
  const raw = String(id ?? '');
  return (st.sessions || []).find((item) => item.id === raw || String(stableNumericId('chat', item.id)) === raw) || null;
}
function messageRoleOf(message) {
  return message?.role === 'error' ? 'assistant' : (message?.role || 'assistant');
}
function toTavoMessage(message, session, st, index) {
  if (!message) return null;
  const role = messageRoleOf(message);
  const persona = findPersonaForSession(st, session);
  const versions = Array.isArray(message.versions) && message.versions.length
    ? message.versions
    : [{ content: message.content || '', createdAt: message.createdAt || '', model: message.model || '' }];
  const versionIndex = Math.min(Math.max(0, Number(message.versionIndex) || 0), versions.length - 1);
  return {
    id: stableNumericId('message', message.id),
    chatId: session ? stableNumericId('chat', session.id) : 0,
    index: Number.isInteger(index) ? index : undefined,
    role,
    isUser: role === 'user',
    content: String(message.content || ''),
    reasoning: String(message.reasoning || ''),
    hidden: Boolean(message.hidden),
    characterId: role === 'assistant' && persona ? stableNumericId('character', persona.id) : null,
    name: role === 'user' ? (st.settings?.userName || '你') : (persona?.name || ''),
    avatar: role === 'user' ? '' : (persona?.avatar || ''),
    createdAt: message.createdAt || '',
    updatedAt: message.updatedAt || message.createdAt || '',
    versionIndex,
    versions: versions.map((v, i) => ({
      id: `v-${stableNumericId('message', message.id)}-${i}`,
      index: i,
      content: String(v?.content || ''),
      createdAt: v?.createdAt || message.createdAt || '',
      model: v?.model || '',
      selected: i === versionIndex,
    })),
  };
}
function findMessageEntry(st, messageId) {
  const raw = String(messageId ?? '');
  const sessions = [];
  const current = getCurrentSession();
  if (current) sessions.push(current);
  for (const session of st.sessions || []) if (!current || session.id !== current.id) sessions.push(session);
  for (const session of sessions) {
    const list = session.messages || [];
    for (let index = 0; index < list.length; index += 1) {
      const message = list[index];
      if (message.id === raw || String(stableNumericId('message', message.id)) === raw) return { session, message, index };
    }
  }
  return null;
}
function findMessageByUuid(st, uuid) {
  if (!uuid) return null;
  const current = getCurrentSession();
  const list = current?.messages || [];
  return list.find((item) => item.id === uuid) || null;
}
function normalizeTavoRole(role) {
  const value = String(role || '').toLowerCase();
  if (value === 'user') return 'user';
  if (value === 'character' || value === 'assistant' || value === 'model') return 'assistant';
  return 'assistant';
}
function messageMatchesRole(message, role) {
  if (!role) return true;
  const wanted = String(role).toLowerCase();
  const actual = messageRoleOf(message);
  if (wanted === 'assistant' || wanted === 'character') return actual === 'assistant';
  return actual === wanted;
}
function updateSessionMessages(sessionId, updater) {
  return updateStateWith((prev) => ({
    ...prev,
    sessions: (prev.sessions || []).map((session) => (session.id !== sessionId ? session : {
      ...session,
      messages: updater(session.messages || []),
      updatedAt: stamp(),
    })),
  }));
}
function findRegexRuleByTavoId(st, id) {
  if (id && typeof id === 'object') id = id.id ?? id.identifier;
  const raw = String(id ?? '');
  const list = Array.isArray(st.regexRules) ? st.regexRules : [];
  return list.find((rule) => rule.id === raw || String(stableNumericId('regex', rule.id)) === raw || String(stableNumericId('regexentry', rule.id)) === raw || rule.name === raw) || null;
}
function parseSlashRegex(findRegex, fallbackFlags = 'g') {
  const text = String(findRegex || '');
  const match = text.match(/^\/([\s\S]*)\/([a-z]*)$/i);
  if (match) return { pattern: match[1], flags: match[2] || 'g' };
  return { pattern: text, flags: fallbackFlags || 'g' };
}
function regexRuleToTavo(rule) {
  return {
    id: stableNumericId('regex', rule.id),
    identifier: rule.id,
    name: rule.name || '未命名规则',
    enabled: rule.enabled !== false,
    entries: [{
      id: stableNumericId('regexentry', rule.id),
      identifier: rule.id,
      name: rule.name || '未命名规则',
      findRegex: `/${String(rule.pattern || '').replace(/\//g, '\\/')}/${String(rule.flags || 'g')}`,
      replaceString: rule.replacement || '',
      flags: rule.flags || 'g',
      enabled: rule.enabled !== false,
      placements: ['assistant'],
      timing: 'display',
      name2: rule.name || '',
    }],
  };
}
function applyTavoRegexEntryToRule(rule, entry, fallbackName = '') {
  const parsed = parseSlashRegex(entry?.findRegex ?? rule.pattern, entry?.flags ?? rule.flags ?? 'g');
  return normalizeRegexRule({
    ...rule,
    name: entry?.name || fallbackName || rule.name,
    pattern: parsed.pattern,
    replacement: entry?.replaceString ?? rule.replacement ?? '',
    flags: parsed.flags,
    enabled: entry?.enabled === undefined ? rule.enabled !== false : Boolean(entry.enabled),
  });
}
function lorebookToTavo(book) {
  return {
    id: stableNumericId('lorebook', book.id),
    identifier: book.id,
    name: book.name || '未命名世界书',
    description: book.description || '',
    enabled: book.enabled !== false,
    entries: (book.entries || []).map((entry) => ({
      ...entry,
      id: stableNumericId('loreentry', `${book.id}:${entry.id}`),
      identifier: entry.id,
      name: entry.name || '未命名条目',
      content: entry.content || '',
      keywords: Array.isArray(entry.keywords) ? entry.keywords : [],
      keys: Array.isArray(entry.keywords) ? entry.keywords : [],
      constant: Boolean(entry.constant),
      enabled: entry.enabled !== false,
      priority: Number(entry.priority) || 0,
    })),
  };
}
function tavoLoreEntryToLocal(entry, key) {
  const keywords = Array.isArray(entry?.keywords) ? entry.keywords : (Array.isArray(entry?.keys) ? entry.keys : (entry?.key ?? ''));
  return normalizeLoreEntry({
    ...entry,
    id: typeof entry?.identifier === 'string' && entry.identifier ? entry.identifier : undefined,
    name: entry?.name || entry?.comment || '未命名条目',
    content: entry?.content || '',
    keywords,
    constant: Boolean(entry?.constant) || String(entry?.strategy || '').toLowerCase() === 'constant',
    enabled: entry?.enabled === undefined ? (entry?.disable === undefined ? true : !entry.disable) : Boolean(entry.enabled),
    priority: entry?.priority ?? entry?.order ?? entry?.insertion_order ?? 0,
  });
}
function presetToTavo(preset) {
  return {
    id: stableNumericId('preset', preset.id),
    identifier: preset.id,
    name: preset.name || '未命名预设',
    description: preset.description || '',
    entries: Array.isArray(preset.entries) ? preset.entries : [],
    systemPrompt: preset.systemPrompt || '',
    temperature: preset.temperature ?? null,
    maxTokens: preset.maxTokens ?? null,
    enabled: true,
  };
}

/* ---------------- 交互弹窗（utils.select / ask / preview） ---------------- */
function modalHost() {
  let host = document.getElementById('mingle-plugin-modal-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'mingle-plugin-modal-host';
    document.body.appendChild(host);
  }
  return host;
}
function closePluginModal(host) {
  if (host) host.innerHTML = '';
}
function normalizeSelectOptions(options) {
  if (!Array.isArray(options)) return [];
  return options.map((item, index) => {
    if (item && typeof item === 'object') {
      const value = item.value ?? item.id ?? String(index);
      const label = item.label ?? item.name ?? item.text ?? String(value);
      return { value, label: typeof label === 'object' ? (label.$t || label.label || label.text || JSON.stringify(label)) : String(label) };
    }
    return { value: item, label: String(item) };
  });
}
function showPluginSelect(options, title = '', defaultValue = undefined) {
  const list = normalizeSelectOptions(options);
  if (!list.length) return Promise.resolve(null);
  return new Promise((resolve) => {
    const host = modalHost();
    host.innerHTML = '';
    const backdrop = document.createElement('div');
    backdrop.className = 'plugin-modal-backdrop';
    const box = document.createElement('div');
    box.className = 'plugin-modal-box';
    const head = document.createElement('div');
    head.className = 'plugin-modal-title';
    head.textContent = title || '请选择';
    box.appendChild(head);
    const listEl = document.createElement('div');
    listEl.className = 'plugin-modal-list';
    for (const item of list) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `plugin-modal-option${String(item.value) === String(defaultValue) ? ' selected' : ''}`;
      button.textContent = item.label;
      button.addEventListener('click', () => { closePluginModal(host); resolve(item.value); });
      listEl.appendChild(button);
    }
    box.appendChild(listEl);
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'plugin-modal-cancel';
    cancel.textContent = '取消';
    cancel.addEventListener('click', () => { closePluginModal(host); resolve(null); });
    box.appendChild(cancel);
    backdrop.appendChild(box);
    backdrop.addEventListener('mousedown', (event) => { if (event.target === backdrop) { closePluginModal(host); resolve(null); } });
    host.appendChild(backdrop);
  });
}
function showPluginAsk(options = {}) {
  const opts = normalizeSelectOptions(options.options || []);
  return new Promise((resolve) => {
    const host = modalHost();
    host.innerHTML = '';
    const backdrop = document.createElement('div');
    backdrop.className = 'plugin-modal-backdrop';
    const box = document.createElement('div');
    box.className = 'plugin-modal-box';
    const title = document.createElement('div');
    title.className = 'plugin-modal-title';
    title.textContent = options.question || options.title || '请选择';
    box.appendChild(title);
    const inputWrap = document.createElement('div');
    inputWrap.className = 'plugin-modal-input';
    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = options.placeholder || '输入内容…';
    inputWrap.appendChild(input);
    box.appendChild(inputWrap);
    const listEl = document.createElement('div');
    listEl.className = 'plugin-modal-list';
    const finish = (result) => { closePluginModal(host); resolve(result); };
    for (const item of opts) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'plugin-modal-option';
      button.textContent = item.label;
      button.addEventListener('click', () => finish({ status: 'answered', source: 'option', answer: item.value }));
      listEl.appendChild(button);
    }
    box.appendChild(listEl);
    const actions = document.createElement('div');
    actions.className = 'plugin-modal-actions';
    const submit = document.createElement('button');
    submit.type = 'button';
    submit.className = 'plugin-modal-primary';
    submit.textContent = '确定';
    submit.addEventListener('click', () => {
      const value = input.value.trim();
      if (!value) return;
      finish({ status: 'answered', source: 'other', answer: value });
    });
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'plugin-modal-cancel';
    cancel.textContent = '取消';
    cancel.addEventListener('click', () => finish({ status: 'cancelled', source: 'cancel', answer: '' }));
    actions.appendChild(cancel);
    actions.appendChild(submit);
    box.appendChild(actions);
    backdrop.appendChild(box);
    backdrop.addEventListener('mousedown', (event) => { if (event.target === backdrop) finish({ status: 'cancelled', source: 'cancel', answer: '' }); });
    host.appendChild(backdrop);
    setTimeout(() => { try { input.focus(); } catch { /* ignore */ } }, 0);
  });
}
function showPluginPreview(data) {
  let src = '';
  if (typeof data === 'string') src = data;
  else if (data && typeof data === 'object') src = data.src || data.url || data.href || data.currentSrc || '';
  if (!src) return;
  const host = modalHost();
  host.innerHTML = '';
  const backdrop = document.createElement('div');
  backdrop.className = 'plugin-modal-backdrop plugin-preview-backdrop';
  const img = document.createElement('img');
  img.className = 'plugin-preview-image';
  img.src = src;
  backdrop.appendChild(img);
  backdrop.addEventListener('click', () => closePluginModal(host));
  host.appendChild(backdrop);
}

/* ---------------- 插件文件 / 生成 / 输入辅助 ---------------- */
function pluginFileOptions(options, context) {
  const opts = { ...(options || {}) };
  if (!opts.chatId) opts.chatId = currentSessionJson()?.chatId || '';
  return opts;
}
function currentSessionJson() {
  const session = getCurrentSession();
  return session ? { chatId: session.id, session } : null;
}
async function callPluginFile(pluginId, payload) {
  return window.mingle.pluginFile(pluginId, payload);
}
function fileUrlFor(pluginId, nameOrPath, options = {}) {
  const st = getStateValue();
  const session = getCurrentSession();
  let rel = String(nameOrPath || '').replace(/\\/g, '/');
  let scope = options.scope === 'global' ? 'global' : 'chat';
  if (rel.startsWith('files/')) rel = rel.slice(6);
  if (rel.startsWith('global/')) { scope = 'global'; rel = rel.slice(7); }
  else if (rel.startsWith('chat/')) { scope = 'chat'; rel = rel.slice(5); }
  rel = rel.replace(/^\/+/, '');
  const chatPart = scope === 'global' ? '_' : encodeURIComponent(options.chatId || session?.id || '_');
  const encoded = rel.split('/').map(encodeURIComponent).join('/');
  return `mingle-plugin-file://${pluginId}/${scope}/${chatPart}/${encoded}`;
}

async function generatePluginText(pluginId, prompt, options = {}) {
  const st = getStateValue();
  const session = getCurrentSession();
  const providers = (st.providers || []).filter((item) => item.type === 'chat');
  const provider = (session?.providerId && providers.find((item) => item.id === session.providerId))
    || providers.find((item) => item.id === st.settings?.activeProviderId)
    || providers[0];
  if (!provider) throw new Error('没有可用的聊天接口，请先在设置里配置。');
  let messages;
  if (options?.context === false) {
    messages = [{ role: 'user', content: String(prompt ?? '') }];
  } else {
    const persona = findPersonaForSession(st, session);
    const preset = resolveSessionPreset(st.presets, session?.presetId);
    const history = [...(session?.messages || []).filter((item) => item.role === 'user' || item.role === 'assistant'), { role: 'user', content: String(prompt ?? '') }];
    const worldInfo = buildWorldInfo(st.worldBooks || [], history, { charName: persona?.name, userName: st.settings?.userName || '你' });
    const memories = buildMemoryInfo(st.memories || [], { tokenBudget: Number(st.settings?.memoryTokenBudget) || 0 });
    const memoryFacts = st.settings?.memoryEnabled !== false && session?.memory?.enabled !== false
      ? (session?.memory?.facts || []).filter((fact) => fact && fact.enabled !== false && String(fact.text || '').trim()).map((fact) => String(fact.text).trim())
      : [];
    messages = buildChatMessages(persona, history, {
      preset,
      worldInfo,
      memories,
      longMemory: st.settings?.memoryEnabled !== false && session?.memory?.enabled !== false ? String(session?.memory?.summary || '').trim() : '',
      memoryFacts,
      imageGen: null,
      userName: st.settings?.userName || '你',
      contextTokenBudget: Number(st.settings?.contextTokenBudget) || 0,
      maxOutputTokens: Number(options?.maxTokens ?? session?.maxTokens ?? st.settings?.maxTokens) || 0,
    });
  }
  const result = await window.mingle.completeChat(provider, messages, {
    model: options?.model || session?.model || provider.model,
    temperature: options?.temperature ?? session?.temperature ?? st.settings?.temperature,
    maxTokens: options?.maxTokens ?? session?.maxTokens ?? st.settings?.maxTokens,
  });
  if (!result?.ok) throw new Error(result?.error || '生成失败。');
  return String(result.content || '');
}

async function generatePluginImage(pluginId, prompt, options = {}) {
  const st = getStateValue();
  const providers = (st.providers || []).filter((item) => item.type === 'image');
  const provider = (options?.providerId && providers.find((item) => item.id === options.providerId))
    || providers.find((item) => item.id === st.settings?.activeImageProviderId)
    || providers[0];
  if (!provider) throw new Error('没有可用的生图接口，请先在设置里配置。');
  let width = Number(options?.width) || 0;
  let height = Number(options?.height) || 0;
  if ((!width || !height) && options?.aspectRatio) {
    const [a, b] = String(options.aspectRatio).split(':').map(Number);
    if (a && b) {
      if (a >= b) { width = 1024; height = Math.max(64, Math.round((1024 * b / a) / 8) * 8); }
      else { height = 1024; width = Math.max(64, Math.round((1024 * a / b) / 8) * 8); }
    }
  }
  if (!width || !height) {
    const [w, h] = String(st.settings?.defaultImageSize || '1024x1024').split('x').map(Number);
    width = w || 1024; height = h || 1024;
  }
  const workflow = (st.workflows || []).find((item) => item.id === st.settings?.activeWorkflowId) || null;
  const input = {
    prompt: String(prompt ?? ''),
    negativePrompt: options?.negativePrompt ?? '',
    width, height,
    model: options?.model || provider.model || '',
  };
  if (provider.kind === 'comfyui') {
    input.workflow = workflow?.json || provider.workflow;
    input.mapping = workflow?.mapping || { positive: provider.positiveNodeId || '', negative: provider.negativeNodeId || '' };
    input.loras = workflow?.mapping?.loras || [];
  } else if (workflow && provider.kind !== 'sd-webui' && provider.kind !== 'nai') {
    input.workflow = workflow.json;
    input.mapping = workflow.mapping;
  }
  const requestId = `plugin-${pluginId}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const result = await window.mingle.startImage(requestId, provider, input);
  if (!result?.ok || !result.result?.dataUrl) throw new Error(result?.error || '生图失败。');
  return result.result.dataUrl;
}

/* ---------------- tavo 门面 ---------------- */
/**
 * 门面方法权限映射：[路径, 权限 id, 是否异步]。
 * 异步方法未授权时返回 rejected Promise（保持调用风格），同步方法直接抛错。
 * 未列出的方法保持原样：plugin.pluginId / plugin.fragmentId / plugin.i18n / app.version 等基础只读信息，
 * 以及当前仅为占位实现的 vector.*（不读写真实数据）。
 */
const FACADE_PERMISSION_RULES = [
  // 插件配置与界面/事件钩子
  ['plugin.config.get', 'config', false],
  ['plugin.config.all', 'config', false],
  ['plugin.config.set', 'config', true],
  ['plugin.on', 'ui', false],
  ['plugin.onInputAction', 'ui', false],
  ['plugin.onSidebarAction', 'ui', false],
  ['plugin.onLastMessageAction', 'ui', false],
  ['plugin.registerFileProcessor', 'ui', false],
  // 聊天与消息
  ['chat.current', 'chat:read', true],
  ['chat.update', 'chat:write', true],
  ['message.current', 'chat:read', true],
  ['message.find', 'chat:read', true],
  ['message.get', 'chat:read', true],
  ['message.count', 'chat:read', true],
  ['message.append', 'chat:write', true],
  ['message.update', 'chat:write', true],
  ['message.delete', 'chat:write', true],
  ['message.variant.list', 'chat:read', true],
  ['message.variant.create', 'chat:write', true],
  ['message.variant.select', 'chat:write', true],
  // 输入框操作（get/set/append/clear 属界面交互；send 会写入用户消息并触发发送）
  ['input.get', 'ui', true],
  ['input.set', 'ui', true],
  ['input.append', 'ui', true],
  ['input.clear', 'ui', true],
  ['input.send', 'chat:write', true],
  // AI 生成 / 生图 / 语音
  ['generate', 'ai', true],
  ['image.generate', 'image', true],
  ['tts.play', 'ui', true],
  ['tts.stop', 'ui', true],
  // 记忆（属于聊天数据）
  ['memory.current', 'chat:read', true],
  ['memory.update', 'chat:write', true],
  ['memory.getShortTermLength', 'chat:read', true],
  // 角色 / 用户人设 / 世界书
  ['character.all', 'characters', true],
  ['character.get', 'characters', true],
  ['character.create', 'characters', true],
  ['character.update', 'characters', true],
  ['character.delete', 'characters', true],
  ['persona.all', 'characters', true],
  ['persona.get', 'characters', true],
  ['persona.create', 'characters', true],
  ['persona.update', 'characters', true],
  ['persona.delete', 'characters', true],
  ['lorebook.all', 'characters', true],
  ['lorebook.find', 'characters', true],
  ['lorebook.get', 'characters', true],
  ['lorebook.create', 'characters', true],
  ['lorebook.update', 'characters', true],
  ['lorebook.delete', 'characters', true],
  // 预设（AI 生成预设）/ 正则（本地规则配置）
  ['preset.all', 'ai', true],
  ['preset.get', 'ai', true],
  ['preset.create', 'ai', true],
  ['preset.update', 'ai', true],
  ['preset.delete', 'ai', true],
  ['regex.all', 'config', true],
  ['regex.get', 'config', true],
  ['regex.create', 'config', true],
  ['regex.update', 'config', true],
  ['regex.delete', 'config', true],
  // 插件沙盒文件
  ['file.save', 'files', true],
  ['file.load', 'files', true],
  ['file.delete', 'files', true],
  ['file.exists', 'files', true],
  ['file.url', 'files', true],
  ['file.list', 'files', true],
  ['file.import', 'files', true],
  ['file.export', 'files', true],
  // 工具
  ['utils.toast', 'ui', true],
  ['utils.openUrl', 'network', true],
  ['utils.select', 'ui', true],
  ['utils.ask', 'ui', true],
  ['utils.preview', 'ui', true],
  ['utils.export', 'files', true],
  // 变量（持久化 storage）
  ['variable.get', 'config', true],
  ['variable.set', 'config', true],
  ['variable.update', 'config', true],
  ['variable.unset', 'config', true],
  ['get', 'config', false],
  ['set', 'config', false],
  ['update', 'config', false],
  ['unset', 'config', false],
];

/** 用权限门禁包装单个门面方法；保留原方法的 this 绑定与同步/异步调用风格。 */
function wrapPermission(original, gate, permission, pluginName, asyncMode) {
  function permissionWrapped(...args) {
    try {
      gate.assert(permission, pluginName);
    } catch (error) {
      if (asyncMode) return Promise.reject(error);
      throw error;
    }
    return original.apply(this, args);
  }
  try { Object.defineProperty(permissionWrapped, 'name', { value: original.name || 'wrapped', configurable: true }); } catch { /* ignore */ }
  return permissionWrapped;
}

/** 按映射表包装门面上的危险 API；未授权时只挡对应方法，基础只读属性不受影响。 */
function applyPermissionGates(facade, gate, pluginName) {
  for (const [path, permission, asyncMode] of FACADE_PERMISSION_RULES) {
    const parts = path.split('.');
    let parent = facade;
    for (let i = 0; i < parts.length - 1 && parent; i += 1) {
      parent = parent[parts[i]];
    }
    if (!parent || typeof parent !== 'object') continue;
    const key = parts[parts.length - 1];
    const original = parent[key];
    if (typeof original !== 'function') continue;
    parent[key] = wrapPermission(original, gate, permission, pluginName, asyncMode);
  }
}

function createFacade(state, context = {}, runtime = activeRuntime) {
  const pluginId = state.id;
  // 门面始终绑定创建它的运行时快照：重载构建期间不会读到旧的同 id 插件状态。
  const pluginStateOf = () => runtime.states.get(pluginId) || state;
  const currentConfig = () => pluginStateOf().config || {};
  const facade = {
    plugin: {
      pluginId,
      fragmentId: context.fragmentId || null,
      config: {
        get(key) { const cfg = currentConfig(); return Object.prototype.hasOwnProperty.call(cfg, key) ? cfg[key] : null; },
        all() { return { ...currentConfig() }; },
        async set(key, value) {
          const next = { ...currentConfig(), [key]: value };
          const st = pluginStateOf(); st.config = next;
          setInstalledDescriptorConfig(pluginId, next);
          try { await window.mingle.pluginSetConfig(pluginId, next); } catch (error) { showToast(`保存插件设置失败：${error.message}`); }
          if (runtime === activeRuntime) bump();
          return true;
        },
      },
      i18n: pluginStateOf().i18n,
      on(type, handler) { registerHandler(runtime, pluginId, String(type), handler); return true; },
      onInputAction(id, handler) { registerHandler(runtime, pluginId, `inputActions:${id}`, handler); return true; },
      onSidebarAction(id, handler) { registerHandler(runtime, pluginId, `sidebar:${id}`, handler); return true; },
      onLastMessageAction(id, handler) { registerHandler(runtime, pluginId, `lastMessageActions:${id}`, handler); return true; },
      registerFileProcessor(id, processor) {
        if (!id || !processor || typeof processor.extract !== 'function') return false;
        const defs = Array.isArray(state.manifest?.contributes?.fileProcessors) ? state.manifest.contributes.fileProcessors : [];
        const meta = defs.find((item) => item && item.id === id) || {};
        runtime.fileProcessors.set(`${pluginId}:${id}`, {
          pluginId,
          id: String(id),
          processor,
          extensions: Array.isArray(meta.extensions) ? meta.extensions.map((ext) => String(ext).toLowerCase()) : [],
          mimeTypes: Array.isArray(meta.mimeTypes) ? meta.mimeTypes.map((mime) => String(mime).toLowerCase()) : [],
        });
        return true;
      },
    },
    chat: {
      async current() {
        const st = getStateValue();
        const session = getCurrentSession();
        if (!session) return null;
        const persona = findPersonaForSession(st, session);
        const user = userPersonaOf(st);
        const char = toTavoCharacter(persona);
        return {
          id: stableNumericId('chat', session.id),
          chatId: stableNumericId('chat', session.id),
          name: session.title || '新对话',
          title: session.title || '新对话',
          characters: char ? [char] : [],
          character: char,
          persona: user,
          personaId: user.id,
          characterId: char?.id ?? null,
          providerId: session.providerId || '',
          presetId: resolveSessionPreset(st.presets, session.presetId)?.id || DEFAULT_PRESET_ID,
          model: session.model || '',
          memory: session.memory?.summary || '',
          background: session.background || null,
          createdAt: session.createdAt || '',
          updatedAt: session.updatedAt || '',
          messageCount: (session.messages || []).length,
        };
      },
      async update(patchValue = {}) {
        const st = getStateValue();
        const session = getCurrentSession();
        if (!session) return false;
        const patch = patchValue && typeof patchValue === 'object' ? patchValue : {};
        updateStateWith((prev) => {
          const settings = { ...prev.settings };
          const sessionPatch = {};
          if (patch.title !== undefined || patch.name !== undefined) sessionPatch.title = String(patch.title ?? patch.name ?? '新对话');
          if (patch.background !== undefined) sessionPatch.background = patch.background;
          if (patch.memory !== undefined) {
            const current = prev.sessions.find((item) => item.id === session.id)?.memory || {};
            if (typeof patch.memory === 'string') sessionPatch.memory = { ...current, summary: patch.memory };
            else if (patch.memory && typeof patch.memory === 'object') sessionPatch.memory = { ...current, ...patch.memory };
          }
          if (patch.persona !== undefined) {
            const p = patch.persona;
            if (p && typeof p === 'object') {
              if (p.name !== undefined) settings.userName = String(p.name);
              if (p.color !== undefined) settings.userColor = p.color;
              if (p.description !== undefined) settings.userDescription = String(p.description);
            } else if (p !== null && p !== undefined && !/^\d+$/.test(String(p))) {
              settings.userName = String(p);
            }
          }
          return {
            ...prev,
            settings,
            sessions: (prev.sessions || []).map((item) => (item.id === session.id ? { ...item, ...sessionPatch, updatedAt: stamp() } : item)),
          };
        });
        return true;
      },
    },
    message: {
      async current() {
        if (!context.messageId) return null;
        const st = getStateValue();
        const session = getCurrentSession();
        const message = findMessageByUuid(st, context.messageId);
        return message ? toTavoMessage(message, session, st, session?.messages?.findIndex((item) => item.id === message.id)) : null;
      },
      async find(query, options = {}) {
        const st = getStateValue();
        let session = getCurrentSession();
        if (query && typeof query === 'object' && !Array.isArray(query) && query.chatId !== undefined) {
          session = findSessionByTavoId(st, query.chatId) || session;
          if (!session) return [];
        }
        let list = [...(session?.messages || [])];
        if (query === -1) list = list.slice(-1);
        else if (typeof query === 'number' && query < 0) list = list.slice(query);
        else if (typeof query === 'number') list = list.slice(query);
        else if (Array.isArray(query)) {
          if (query.length) {
            const start = Math.max(0, Math.min(list.length, Number(query[0]) || 0));
            const end = query.length > 1 ? Math.max(start, Math.min(list.length - 1, Number(query[1]) || 0)) : list.length - 1;
            list = list.slice(start, end + 1);
          }
        } else if (query && typeof query === 'object') {
          if (query.role !== undefined) list = list.filter((item) => messageMatchesRole(item, query.role));
          if (query.hidden !== undefined) list = list.filter((item) => Boolean(item.hidden) === Boolean(query.hidden));
          if (query.limit !== undefined) list = list.slice(-Math.max(1, Number(query.limit) || 1));
        }
        if (options && typeof options === 'object') {
          if (options.role !== undefined) list = list.filter((item) => messageMatchesRole(item, options.role));
          if (options.hidden !== undefined) list = list.filter((item) => Boolean(item.hidden) === Boolean(options.hidden));
          if (options.limit !== undefined) list = list.slice(0, Math.max(1, Number(options.limit) || 1));
        }
        const baseSession = session;
        return list.map((message) => {
          const index = baseSession?.messages?.findIndex((item) => item.id === message.id);
          return toTavoMessage(message, baseSession, st, index);
        });
      },
      async get(id) {
        const st = getStateValue();
        const entry = findMessageEntry(st, id);
        return entry ? toTavoMessage(entry.message, entry.session, st, entry.index) : null;
      },
      async count(query) {
        const st = getStateValue();
        let session = getCurrentSession();
        let list = [...(session?.messages || [])];
        if (query && typeof query === 'object') {
          if (query.chatId !== undefined) { session = findSessionByTavoId(st, query.chatId); list = [...(session?.messages || [])]; }
          if (query.role !== undefined) list = list.filter((item) => messageMatchesRole(item, query.role));
          if (query.hidden !== undefined) list = list.filter((item) => Boolean(item.hidden) === Boolean(query.hidden));
        }
        return list.length;
      },
      async append(payloadValue) {
        const payload = payloadValue && typeof payloadValue === 'object' ? payloadValue : {};
        const session = getCurrentSession();
        if (!session) return null;
        const role = normalizeTavoRole(payload.role);
        const content = String(payload.content ?? '');
        if (!content && payload.role !== 'user') return null;
        const st = getStateValue();
        const message = {
          id: idGen(),
          role,
          content,
          createdAt: stamp(),
          updatedAt: stamp(),
          ...(payload.reasoning !== undefined ? { reasoning: String(payload.reasoning) } : {}),
          ...(payload.hidden !== undefined ? { hidden: Boolean(payload.hidden) } : {}),
          ...(role === 'assistant' ? { model: session.model || '', versions: [{ content, createdAt: stamp(), model: session.model || '' }], versionIndex: 0 } : {}),
        };
        updateSessionMessages(session.id, (messages) => [...messages, message]);
        return toTavoMessage(message, session, st, (session.messages || []).length);
      },
      async update(idOrObject, patchValue) {
        const payload = idOrObject && typeof idOrObject === 'object' ? { ...idOrObject } : { ...(patchValue || {}), id: idOrObject };
        const entry = findMessageEntry(getStateValue(), payload.id);
        if (!entry) return false;
        updateSessionMessages(entry.session.id, (messages) => messages.map((message) => {
          if (message.id !== entry.message.id) return message;
          const next = { ...message, updatedAt: stamp() };
          if (payload.content !== undefined) {
            next.content = String(payload.content ?? '');
            if (messageRoleOf(next) === 'assistant') {
              const versions = Array.isArray(next.versions) && next.versions.length
                ? next.versions.slice()
                : [{ content: message.content || '', createdAt: message.createdAt || '', model: message.model || '' }];
              const index = Math.min(Math.max(0, Number(next.versionIndex) || 0), versions.length - 1);
              versions[index] = { ...versions[index], content: next.content };
              next.versions = versions;
              next.versionIndex = index;
            }
          }
          if (payload.reasoning !== undefined) next.reasoning = String(payload.reasoning ?? '');
          if (payload.hidden !== undefined) next.hidden = Boolean(payload.hidden);
          if (payload.role !== undefined) next.role = normalizeTavoRole(payload.role);
          return next;
        }));
        return true;
      },
      async delete(id) {
        const entry = findMessageEntry(getStateValue(), id);
        if (!entry) return false;
        updateSessionMessages(entry.session.id, (messages) => messages.filter((message) => message.id !== entry.message.id));
        return true;
      },
      variant: {
        async list(id) {
          const entry = findMessageEntry(getStateValue(), id);
          if (!entry) return [];
          return toTavoMessage(entry.message, entry.session, getStateValue(), entry.index)?.versions || [];
        },
        async create(id, patchValue = {}, options = {}) {
          const entry = findMessageEntry(getStateValue(), id);
          if (!entry) return null;
          const content = String(patchValue?.content ?? '');
          const message = entry.message;
          const versions = Array.isArray(message.versions) && message.versions.length
            ? message.versions.slice()
            : [{ content: message.content || '', createdAt: message.createdAt || '', model: message.model || '' }];
          versions.push({ content, createdAt: stamp(), model: message.model || '' });
          const newIndex = versions.length - 1;
          const select = options?.select !== false;
          const versionIndex = select ? newIndex : Math.min(Math.max(0, Number(message.versionIndex) || 0), versions.length - 1);
          updateSessionMessages(entry.session.id, (messages) => messages.map((item) => (item.id !== message.id ? item : {
            ...item,
            versions,
            versionIndex,
            content: versions[versionIndex]?.content || item.content,
            updatedAt: stamp(),
          })));
          const numeric = stableNumericId('message', message.id);
          return `v-${numeric}-${newIndex}`;
        },
        async select(id, variantId) {
          const entry = findMessageEntry(getStateValue(), id);
          if (!entry) return false;
          const message = entry.message;
          const versions = Array.isArray(message.versions) && message.versions.length
            ? message.versions
            : [{ content: message.content || '', createdAt: message.createdAt || '', model: message.model || '' }];
          let index = -1;
          const match = String(variantId ?? '').match(/^v-\d+-(\d+)$/);
          if (match) index = Number(match[1]);
          else if (/^\d+$/.test(String(variantId ?? ''))) index = Number(variantId);
          else index = versions.findIndex((item) => item?.id === variantId);
          if (index < 0 || index >= versions.length) return false;
          updateSessionMessages(entry.session.id, (messages) => messages.map((item) => (item.id !== message.id ? item : {
            ...item,
            versionIndex: index,
            content: versions[index]?.content || '',
            model: versions[index]?.model || item.model,
            updatedAt: stamp(),
          })));
          return true;
        },
      },
    },
    input: {
      async get() { return bridge?.getInput?.() ?? ''; },
      async set(text) { bridge?.setInput?.(String(text ?? '')); return true; },
      async append(text) { bridge?.appendInput?.(String(text ?? '')); return true; },
      async clear() { bridge?.setInput?.(''); return true; },
      async send() { await bridge?.sendInput?.(); return true; },
    },
    generate(prompt, options = {}) { return generatePluginText(pluginId, prompt, options || {}); },
    image: { generate(prompt, options = {}) { return generatePluginImage(pluginId, prompt, options || {}); } },
    tts: {
      async play(text, options = {}) {
        try {
          if (!('speechSynthesis' in window)) return false;
          window.speechSynthesis.cancel();
          const utterance = new SpeechSynthesisUtterance(String(text ?? ''));
          utterance.lang = options?.lang || 'zh-CN';
          utterance.rate = Math.min(2, Math.max(0.5, Number(options?.rate) || 1));
          window.speechSynthesis.speak(utterance);
          return true;
        } catch { return false; }
      },
      async stop() { try { window.speechSynthesis?.cancel(); } catch { /* ignore */ } return true; },
    },
    memory: {
      async current() {
        const st = getStateValue();
        const session = getCurrentSession();
        const memories = [];
        if (session?.memory?.summary) memories.push(session.memory.summary);
        for (const item of st.memories || []) {
          if (item && item.enabled !== false && String(item.content || '').trim()) memories.push(String(item.content).trim());
        }
        return {
          id: session ? stableNumericId('memory', session.id) : 0,
          memories,
          summary: session?.memory?.summary || '',
          enabled: st.settings?.memoryEnabled !== false && session?.memory?.enabled !== false,
          shortTermLength: Number(st.settings?.shortMemoryCount) || 50,
        };
      },
      async update(patchValue = {}) {
        const session = getCurrentSession();
        const patch = patchValue && typeof patchValue === 'object' ? patchValue : {};
        updateStateWith((prev) => {
          const next = { ...prev };
          if (patch.memories !== undefined && Array.isArray(patch.memories)) {
            next.memories = patch.memories.map((item) => normalizeMemory(typeof item === 'string' ? { content: item } : item));
          }
          if (session && (patch.summary !== undefined || patch.content !== undefined || patch.enabled !== undefined)) {
            next.sessions = (prev.sessions || []).map((item) => (item.id !== session.id ? item : {
              ...item,
              memory: {
                ...(item.memory || {}),
                ...(patch.summary !== undefined ? { summary: String(patch.summary) } : {}),
                ...(patch.content !== undefined ? { summary: String(patch.content) } : {}),
                ...(patch.enabled !== undefined ? { enabled: Boolean(patch.enabled) } : {}),
                summarizedAt: stamp(),
              },
            }));
          }
          return next;
        });
        return true;
      },
      async getShortTermLength() {
        const st = getStateValue();
        return Math.min(200, Math.max(4, Number(st.settings?.shortMemoryCount) || 50));
      },
    },
    character: {
      async all() { return (getStateValue().personas || []).map(toTavoCharacter); },
      async get(id) { return toTavoCharacter(findPersonaByTavoId(getStateValue(), id)); },
      async create(payloadValue = {}) {
        const p = payloadValue && typeof payloadValue === 'object' ? payloadValue : {};
        const now = stamp();
        const persona = normalizePersona({
          id: idGen(),
          name: p.name || '新角色',
          description: p.description || '',
          personality: Array.isArray(p.personality) ? p.personality : (typeof p.personality === 'string' ? p.personality.split(/[,，、\n]/).map((s) => s.trim()).filter(Boolean) : []),
          systemPrompt: p.systemPrompt || p.system_prompt || '',
          greetings: Array.isArray(p.greetings) ? p.greetings : (p.first_mes ? [p.first_mes] : []),
          exampleMessages: Array.isArray(p.exampleMessages) ? p.exampleMessages : [],
          avatar: p.avatar || '',
          color: p.color,
          category: p.category || '通用',
          builtin: false,
          createdAt: now,
          updatedAt: now,
        });
        updateStateWith((prev) => ({ ...prev, personas: [...(prev.personas || []), persona] }));
        return toTavoCharacter(persona);
      },
      async update(idOrObject, patchValue) {
        const st = getStateValue();
        const isObj = idOrObject && typeof idOrObject === 'object';
        const payload = isObj ? { ...idOrObject } : { ...(patchValue || {}), id: idOrObject };
        const existing = findPersonaByTavoId(st, payload.id ?? payload.characterId);
        if (!existing) return false;
        const next = normalizePersona({
          ...existing,
          ...(payload.name !== undefined ? { name: payload.name } : {}),
          ...(payload.description !== undefined ? { description: payload.description } : {}),
          ...(payload.personality !== undefined ? { personality: Array.isArray(payload.personality) ? payload.personality : String(payload.personality).split(/[,，、\n]/).map((s) => s.trim()).filter(Boolean) } : {}),
          ...(payload.systemPrompt !== undefined || payload.system_prompt !== undefined ? { systemPrompt: payload.systemPrompt ?? payload.system_prompt } : {}),
          ...(payload.greetings !== undefined ? { greetings: payload.greetings } : {}),
          ...(payload.first_mes !== undefined ? { greetings: [payload.first_mes, ...(existing.greetings || []).slice(1)] } : {}),
          ...(payload.exampleMessages !== undefined ? { exampleMessages: payload.exampleMessages } : {}),
          ...(payload.avatar !== undefined ? { avatar: payload.avatar } : {}),
          ...(payload.color !== undefined ? { color: payload.color } : {}),
          ...(payload.category !== undefined ? { category: payload.category } : {}),
          updatedAt: stamp(),
        });
        updateStateWith((prev) => ({ ...prev, personas: (prev.personas || []).map((item) => (item.id === existing.id ? next : item)) }));
        return toTavoCharacter(next);
      },
      async delete(id) {
        const existing = findPersonaByTavoId(getStateValue(), id);
        if (!existing) return false;
        updateStateWith((prev) => ({ ...prev, personas: (prev.personas || []).filter((item) => item.id !== existing.id) }));
        return true;
      },
    },
    persona: {
      async all() { return [userPersonaOf(getStateValue())]; },
      async get(id) {
        const user = userPersonaOf(getStateValue());
        if (id === undefined || id === null || String(id) === String(user.id) || id === user.name) return user;
        return null;
      },
      async create(payloadValue = {}) {
        const p = payloadValue && typeof payloadValue === 'object' ? payloadValue : {};
        updateStateWith((prev) => ({ ...prev, settings: { ...prev.settings, ...(p.name !== undefined ? { userName: String(p.name) } : {}), ...(p.color !== undefined ? { userColor: p.color } : {}), ...(p.description !== undefined ? { userDescription: String(p.description) } : {}) } }));
        return userPersonaOf(getStateValue());
      },
      async update(idOrObject, patchValue) {
        const payload = idOrObject && typeof idOrObject === 'object' ? idOrObject : (patchValue || {});
        updateStateWith((prev) => ({ ...prev, settings: { ...prev.settings, ...(payload.name !== undefined ? { userName: String(payload.name) } : {}), ...(payload.color !== undefined ? { userColor: payload.color } : {}), ...(payload.description !== undefined ? { userDescription: String(payload.description) } : {}) } }));
        return userPersonaOf(getStateValue());
      },
      async delete() { return false; },
    },
    preset: {
      async all() { return (getStateValue().presets || []).map(presetToTavo); },
      async get(id) {
        const raw = String(id ?? '');
        const preset = (getStateValue().presets || []).find((item) => item.id === raw || String(stableNumericId('preset', item.id)) === raw);
        return preset ? presetToTavo(preset) : null;
      },
      async create(payloadValue = {}) {
        const p = payloadValue && typeof payloadValue === 'object' ? payloadValue : {};
        const preset = normalizePreset({ ...p, id: idGen(), createdAt: stamp(), updatedAt: stamp() });
        updateStateWith((prev) => ({ ...prev, presets: [...(prev.presets || []), preset] }));
        return presetToTavo(preset);
      },
      async update(idOrObject, patchValue) {
        const payload = idOrObject && typeof idOrObject === 'object' ? idOrObject : { ...(patchValue || {}), id: idOrObject };
        const raw = String(payload.id ?? '');
        const existing = (getStateValue().presets || []).find((item) => item.id === raw || String(stableNumericId('preset', item.id)) === raw);
        if (!existing) return false;
        const next = normalizePreset({ ...existing, ...payload, id: existing.id, updatedAt: stamp() });
        updateStateWith((prev) => ({ ...prev, presets: (prev.presets || []).map((item) => (item.id === existing.id ? next : item)) }));
        return presetToTavo(next);
      },
      async delete(id) {
        const raw = String(id ?? '');
        const existing = (getStateValue().presets || []).find((item) => item.id === raw || String(stableNumericId('preset', item.id)) === raw);
        if (!existing || existing.id === DEFAULT_PRESET_ID) return false;
        updateStateWith((prev) => ({ ...prev, presets: (prev.presets || []).filter((item) => item.id !== existing.id), sessions: (prev.sessions || []).map((s) => (s.presetId === existing.id ? { ...s, presetId: DEFAULT_PRESET_ID } : s)) }));
        return true;
      },
    },
    lorebook: {
      async all() { return (getStateValue().worldBooks || []).map(lorebookToTavo); },
      async find(name) {
        const q = String(name ?? '').toLowerCase();
        return (getStateValue().worldBooks || []).filter((book) => String(book.name || '').toLowerCase().includes(q)).map(lorebookToTavo);
      },
      async get(id) {
        const raw = String(id && typeof id === 'object' ? (id.id ?? id.identifier) : (id ?? ''));
        const book = (getStateValue().worldBooks || []).find((item) => item.id === raw || String(stableNumericId('lorebook', item.id)) === raw);
        return book ? lorebookToTavo(book) : null;
      },
      async create(payloadValue = {}) {
        const p = payloadValue && typeof payloadValue === 'object' ? payloadValue : {};
        const now = stamp();
        const entries = Array.isArray(p.entries) ? p.entries.map((entry) => tavoLoreEntryToLocal(entry)) : [];
        const book = normalizeWorldBook({ ...p, entries, id: idGen(), createdAt: now, updatedAt: now });
        updateStateWith((prev) => ({ ...prev, worldBooks: [...(prev.worldBooks || []), book] }));
        return stableNumericId('lorebook', book.id);
      },
      async update(idOrObject, patchValue) {
        const payload = idOrObject && typeof idOrObject === 'object' ? idOrObject : { ...(patchValue || {}), id: idOrObject };
        const raw = String(payload.id ?? payload.identifier ?? '');
        const existing = (getStateValue().worldBooks || []).find((item) => item.id === raw || String(stableNumericId('lorebook', item.id)) === raw);
        if (!existing) return false;
        const entries = Array.isArray(payload.entries) ? payload.entries.map((entry) => tavoLoreEntryToLocal(entry)) : existing.entries;
        const next = normalizeWorldBook({ ...existing, ...payload, id: existing.id, entries, updatedAt: stamp() });
        updateStateWith((prev) => ({ ...prev, worldBooks: (prev.worldBooks || []).map((item) => (item.id === existing.id ? next : item)) }));
        return true;
      },
      async delete(id) {
        const raw = String(id && typeof id === 'object' ? (id.id ?? id.identifier) : (id ?? ''));
        const existing = (getStateValue().worldBooks || []).find((item) => item.id === raw || String(stableNumericId('lorebook', item.id)) === raw);
        if (!existing) return false;
        updateStateWith((prev) => ({ ...prev, worldBooks: (prev.worldBooks || []).filter((item) => item.id !== existing.id) }));
        return true;
      },
    },
    regex: {
      async all() { return (getStateValue().regexRules || []).map(regexRuleToTavo); },
      async get(id) {
        const rule = findRegexRuleByTavoId(getStateValue(), id);
        return rule ? regexRuleToTavo(rule) : null;
      },
      async create(payloadValue = {}) {
        const p = payloadValue && typeof payloadValue === 'object' ? payloadValue : {};
        const entries = Array.isArray(p.entries) && p.entries.length ? p.entries : [{ name: p.name, findRegex: p.pattern || '', replaceString: p.replacement || '', enabled: p.enabled !== false }];
        const created = [];
        updateStateWith((prev) => {
          const list = [...(prev.regexRules || [])];
          for (const entry of entries) {
            const parsed = parseSlashRegex(entry.findRegex, entry.flags || 'g');
            const rule = normalizeRegexRule({
              name: entry.name || p.name || '导入规则',
              pattern: parsed.pattern,
              replacement: entry.replaceString ?? '',
              flags: parsed.flags,
              enabled: entry.enabled === undefined ? p.enabled !== false : Boolean(entry.enabled),
            });
            list.push(rule);
            created.push(rule);
          }
          return { ...prev, regexRules: list };
        });
        return created.length ? regexRuleToTavo(created[0]) : null;
      },
      async update(idOrObject, entryValue) {
        if (idOrObject && typeof idOrObject === 'object' && !entryValue) {
          const script = idOrObject;
          const entry = Array.isArray(script.entries) ? script.entries[0] : null;
          const rule = findRegexRuleByTavoId(getStateValue(), script.id ?? script.identifier);
          if (!rule || !entry) return false;
          const next = applyTavoRegexEntryToRule(rule, entry, script.name);
          updateStateWith((prev) => ({ ...prev, regexRules: (prev.regexRules || []).map((item) => (item.id === rule.id ? next : item)) }));
          return true;
        }
        const rule = findRegexRuleByTavoId(getStateValue(), idOrObject);
        if (!rule) return false;
        const entry = entryValue && typeof entryValue === 'object' ? entryValue : null;
        if (!entry) return false;
        const next = applyTavoRegexEntryToRule(rule, entry, entry.name);
        updateStateWith((prev) => ({ ...prev, regexRules: (prev.regexRules || []).map((item) => (item.id === rule.id ? next : item)) }));
        return true;
      },
      async delete(id) {
        const rule = findRegexRuleByTavoId(getStateValue(), id);
        if (!rule) return false;
        updateStateWith((prev) => ({ ...prev, regexRules: (prev.regexRules || []).filter((item) => item.id !== rule.id) }));
        return true;
      },
    },
    file: {
      save(name, data, options) { return callPluginFile(pluginId, { op: 'save', name, data, options: pluginFileOptions(options, context) }); },
      load(name, options) { return callPluginFile(pluginId, { op: 'load', name, encoding: options?.encoding, options: pluginFileOptions(options, context) }); },
      delete(name, options) { return callPluginFile(pluginId, { op: 'delete', name, options: pluginFileOptions(options, context) }); },
      exists(name, options) { return callPluginFile(pluginId, { op: 'exists', name, options: pluginFileOptions(options, context) }); },
      async url(name, options) { return fileUrlFor(pluginId, name, pluginFileOptions(options, context)); },
      list(options) { return callPluginFile(pluginId, { op: 'list', options: pluginFileOptions(options, context), limit: options?.limit, offset: options?.offset }); },
      import(options) { return callPluginFile(pluginId, { op: 'import', options: pluginFileOptions(options, context), multiple: options?.multiple, extensions: options?.extensions }); },
      export(nameOrPath, data, options) {
        const payload = data === undefined
          ? { op: 'export', name: nameOrPath, options: pluginFileOptions(options, context) }
          : { op: 'export', name: nameOrPath, data, options: pluginFileOptions(options, context) };
        return callPluginFile(pluginId, payload);
      },
    },
    utils: {
      async toast(text) { showToast(text); return true; },
      async openUrl(url) { try { if (/^https?:\/\//i.test(String(url || ''))) window.open(String(url), '_blank', 'noopener'); else if (url) window.open(String(url), '_blank'); } catch { /* ignore */ } return true; },
      async select(options, title, defaultValue) { return showPluginSelect(options, title, defaultValue); },
      async ask(options) { return showPluginAsk(options); },
      async preview(data) { showPluginPreview(data); return true; },
      async export(nameOrPath, data, options) {
        const payload = data === undefined ? { op: 'export', name: nameOrPath, options: pluginFileOptions(options, context) } : { op: 'export', name: nameOrPath, data, options: pluginFileOptions(options, context) };
        return callPluginFile(pluginId, payload);
      },
    },
    app: {
      version() { return '0.1.0'; },
      versionNumber() { return 100; },
    },
    variable: {
      async get(key, scope) { return readVar(key, scope, context); },
      async set(key, value, scope) { return writeVar(key, value, scope, context); },
      async update(key, updater, scope) {
        const current = readVar(key, scope, context);
        const next = typeof updater === 'function' ? updater(current) : (updater && typeof updater === 'object' && current && typeof current === 'object' ? { ...current, ...updater } : updater);
        return writeVar(key, next, scope, context);
      },
      async unset(key, scope) { return writeVar(key, null, scope, context); },
    },
    get(key, scope) { return readVar(key, scope, context); },
    set(key, value, scope) { return writeVar(key, value, scope, context); },
    update(key, updater, scope) {
      const current = readVar(key, scope, context);
      const next = typeof updater === 'function' ? updater(current) : (updater && typeof updater === 'object' && current && typeof current === 'object' ? { ...current, ...updater } : updater);
      return writeVar(key, next, scope, context);
    },
    unset(key, scope) { return writeVar(key, null, scope, context); },
    vector: {
      collection() {
        return {
          info: async () => null,
          list: async () => ({ items: [], total: 0 }),
          search: async () => ({ items: [], total: 0 }),
        };
      },
    },
  };
  // 危险 API 权限门禁：按当前 manifest 的授权快照包装；未授权时拒绝调用并抛出中文提示。
  const permission = permissionGate(pluginId, state.manifest || pluginStateOf().manifest || {});
  applyPermissionGates(facade, permission, pluginStateName(state));
  return facade;
}

/* ---------------- 片段挂载 / 动作分发 / 钩子 ---------------- */
export async function mountFragment(def, container, context = {}) {
  if (!def || !container) return;
  const runtime = activeRuntime;
  const state = runtime.states.get(def.pluginId);
  if (!state) return;
  if (state.permissionBlocked) return;
  // 片段属于 ui 权限；执行片段脚本前再次校验授权，避免撤销授权后旧运行时残留片段继续执行。
  const gate = permissionGate(state.id, state.manifest || {});
  if (!gate.granted || !gate.has('ui')) return;
  const signal = context.signal || null;
  const isStale = () => Boolean(signal?.aborted) || activeRuntime !== runtime || runtime.states.get(def.pluginId) !== state;
  if (isStale()) return;
  let html;
  try {
    html = await readFragmentHtml(def.pluginId, def.src, runtime);
  } catch (error) {
    console.error(`[plugin:${def.pluginId}] fragment ${def.fragmentId} load error`, error);
    recordPluginError(def.pluginId, error);
    return;
  }
  if (isStale()) return;
  let doc;
  const scripts = [];
  let headStyles = '';
  try {
    doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('script').forEach((script) => {
      scripts.push({ src: script.getAttribute('src') || '', code: script.textContent || '', type: script.getAttribute('type') || '' });
      script.remove();
    });
    headStyles = Array.from(doc.head.children || []).map((el) => el.outerHTML).join('');
  } catch (error) {
    console.error(`[plugin:${def.pluginId}] fragment ${def.fragmentId} parse error`, error);
    recordPluginError(def.pluginId, error);
    return;
  }
  container.innerHTML = headStyles + doc.body.innerHTML;
  for (const script of scripts) {
    if (isStale()) break;
    let code = script.code;
    if (script.src) {
      if (/^https?:\/\//i.test(script.src)) continue;
      try {
        code = await window.mingle.pluginRead(def.pluginId, script.src.replace(/^\.?\//, ''), 'utf8');
      } catch (error) {
        console.error(`[plugin:${def.pluginId}] fragment ${def.fragmentId} script load error`, error);
        recordPluginError(def.pluginId, error);
        continue;
      }
    }
    if (isStale()) break;
    if (!code || !code.trim()) continue;
    try {
      const fn = new Function('tavo', `${code}\n//# sourceURL=plugin://${def.pluginId}/${def.src}`);
      await fn(createFacade(state, { fragmentId: def.fragmentId, messageId: context.messageId || null }, runtime));
    } catch (error) {
      console.error(`[plugin:${def.pluginId}] fragment ${def.fragmentId} script error`, error);
      recordPluginError(def.pluginId, error);
    }
  }
}

function getFragmentsForMount(mount, options = {}) {
  return activeRuntime.fragments.filter((def) => {
    if (def.mount !== mount) return false;
    if (def.query.role) {
      const wanted = String(def.query.role).toLowerCase();
      const actual = options.role === 'user' ? 'user' : (options.role ? 'character' : '');
      if (wanted === 'character' && actual !== 'character') return false;
      if (wanted === 'user' && actual !== 'user') return false;
    }
    if (def.query.position) {
      if (String(def.query.position) === 'first' && !options.isFirst) return false;
      if (String(def.query.position) === 'last' && !options.isLast) return false;
    }
    return true;
  });
}

async function dispatchAction(kind, actionId, event = {}) {
  const type = kind === 'lastMessageActions' ? `lastMessageActions:${actionId}` : `${kind}:${actionId}`;
  const list = handlersOfType(type);
  if (!list.length) { showToast('该插件动作尚未注册处理器。'); return false; }
  for (const { state, handler } of list) {
    try {
      await handler({ ...event, type, pluginId: state.id, actionId, at: stamp() });
    } catch (error) {
      console.error(`[plugin:${state.id}] action ${type} error`, error);
      recordPluginError(state, error);
      showToast(`插件动作执行失败：${error?.message || error}`);
    }
  }
  return true;
}

const MUTABLE_HOOKS = new Set(['generation:prepare', 'generation:success', 'input:beforeSend']);
async function runHook(type, eventValue, options = {}) {
  const event = eventValue && typeof eventValue === 'object' ? eventValue : {};
  event.type = event.type || type;
  const list = handlersOfType(type);
  if (!list.length) return event;
  for (const { state, handler } of list) {
    const draft = {
      ...event,
      type,
      pluginId: state.id,
      at: event.at || stamp(),
      ...(type === 'input:beforeSend' ? {
        cancelled: false,
        cancelReason: '',
        cancel(reason = '') { this.cancelled = true; this.cancelReason = String(reason || ''); },
      } : {}),
    };
    const beforeText = draft.text;
    let timer = null;
    try {
      const result = Promise.resolve(handler(draft));
      await Promise.race([result, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('插件钩子超时。')), options.timeoutMs || 5000);
      })]);
      if (type === 'input:beforeSend') {
        if (draft.cancelled) { event.cancelled = true; event.cancelReason = draft.cancelReason; return event; }
        if (typeof draft.text === 'string') event.text = draft.text;
      } else if (type === 'generation:prepare') {
        if (typeof draft.text === 'string') event.text = draft.text;
        else draft.text = beforeText;
      } else if (type === 'generation:success') {
        if (typeof draft.text === 'string' && draft.text.trim()) event.text = draft.text;
      }
    } catch (error) {
      console.error(`[plugin:${state.id}] hook ${type} failed`, error);
      recordPluginError(state, error);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return event;
}
function emitEvent(type, eventValue = {}) {
  const list = handlersOfType(type);
  if (!list.length) return;
  for (const { state, handler } of list) {
    try {
      const result = handler({ ...eventValue, type, pluginId: state.id, at: eventValue.at || stamp() });
      if (result && typeof result.catch === 'function') {
        result.catch((error) => {
          console.error(`[plugin:${state.id}] event ${type} failed`, error);
          recordPluginError(state, error);
        });
      }
    } catch (error) {
      console.error(`[plugin:${state.id}] event ${type} failed`, error);
      recordPluginError(state, error);
    }
  }
}

function listFileProcessors() {
  return [...activeRuntime.fileProcessors.values()];
}
function getFileProcessorExtensions() {
  const set = new Set();
  for (const entry of activeRuntime.fileProcessors.values()) for (const ext of entry.extensions || []) set.add(ext);
  return [...set];
}
function findFileProcessor(fileName, mime = '') {
  const ext = String(fileName || '').split('.').pop().toLowerCase();
  const mimeLower = String(mime || '').toLowerCase();
  for (const entry of activeRuntime.fileProcessors.values()) {
    if ((entry.extensions || []).includes(ext)) return entry;
    if (mimeLower && (entry.mimeTypes || []).includes(mimeLower)) return entry;
  }
  return null;
}
async function processFileWithProcessor(entry, file) {
  if (!entry || !entry.processor || typeof entry.processor.extract !== 'function') throw new Error('没有可用的文件解析插件。');
  const state = activeRuntime.states.get(entry.pluginId);
  if (!state) throw new Error('文件解析插件未启用。');
  const gate = permissionGate(state.id, state.manifest || {});
  if (state.permissionBlocked || !gate.granted || !gate.has('ui')) throw new Error('插件未授权，无法处理文件。');
  const chatId = currentSessionUuid() || '_';
  const safeName = String(file.name || 'file').replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || 'file';
  const tempName = `_imports/${Date.now()}-${Math.random().toString(16).slice(2)}-${safeName}`;
  try {
    await window.mingle.pluginFile(entry.pluginId, {
      op: 'save', name: tempName, data: file.base64, options: { scope: 'chat', chatId, encoding: 'base64' },
    });
    try {
      const result = await entry.processor.extract(
        { name: safeName, path: `files/chat/${tempName}`, size: Number(file.size) || 0, mime: file.mime || '' },
        { signal: undefined },
      );
      return result || { text: '' };
    } catch (error) {
      console.error(`[plugin:${entry.pluginId}] fileProcessor extract error`, error);
      recordPluginError(entry.pluginId, error);
      throw error;
    }
  } finally {
    try { await window.mingle.pluginFile(entry.pluginId, { op: 'delete', name: tempName, options: { scope: 'chat', chatId } }); } catch { /* ignore */ }
  }
}

let pluginErrorsCacheVersion = -1;
let pluginErrorsCache = [];
/**
 * 汇总当前有错误的插件：[{ pluginId, name, errors }]。
 * 同一 runtimeVersion 内复用同一数组/对象引用，可直接配合 useSyncExternalStore 使用；
 * 新增错误、插件重载等都会 bump 版本并发布新的快照。
 */
function getPluginErrorsSnapshot() {
  if (pluginErrorsCacheVersion === runtimeVersion) return pluginErrorsCache;
  pluginErrorsCacheVersion = runtimeVersion;
  pluginErrorsCache = [...activeRuntime.states.values()]
    .filter((state) => Array.isArray(state.errors) && state.errors.length > 0)
    .map((state) => ({ pluginId: state.id, name: pluginStateName(state), errors: [...state.errors] }));
  return pluginErrorsCache;
}

export const pluginHost = {
  attach(nextBridge) { bridge = nextBridge; },
  setPlugins(list) { return loadPlugins(list); },
  loadPlugins,
  reloadPlugins,
  updateConfig: updatePluginConfig,
  subscribe: subscribePluginRuntime,
  getVersion: getPluginRuntimeVersion,
  /** 每次成功重建插件运行时后递增；用于只让片段在真正重载后重新挂载，而不是每次错误/配置通知都重挂。 */
  getRuntimeEpoch: () => activeRuntime.epoch,
  getPluginStates: () => [...activeRuntime.states.values()].map((state) => ({
    id: state.id,
    errors: [...state.errors],
    permissionBlocked: Boolean(state.permissionBlocked),
    blockReason: state.blockReason || '',
    permissionReason: state.permissionReason || '',
    missingPermissions: Array.isArray(state.missingPermissions) ? [...state.missingPermissions] : [],
    requestedPermissions: Array.isArray(state.requestedPermissions) ? [...state.requestedPermissions] : [],
    legacyPermissions: Boolean(state.legacyPermissions),
  })),
  getPluginErrors: getPluginErrorsSnapshot,
  getInputActions: () => [...activeRuntime.inputActions],
  getSidebarActions: () => [...activeRuntime.sidebarActions],
  getLastMessageActions: () => [...activeRuntime.lastMessageActions],
  getFragmentsForMount,
  dispatchAction,
  runHook,
  emit: emitEvent,
  mountFragment,
  getFileProcessors: listFileProcessors,
  getFileProcessorExtensions,
  findFileProcessor,
  processFileWithProcessor,
};

export { createFacade, loadI18n as loadPluginI18n, deepResolveLocalized as resolvePluginLocalized, effectiveConfigOf as computePluginConfig };
