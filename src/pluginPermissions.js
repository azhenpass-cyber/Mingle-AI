/**
 * Tavo 插件权限：权限目录、清单声明解析、授权存储与运行期门禁。
 *
 * 设计要点：
 * - 纯函数 + localStorage（key: mingle:plugin-grants:v1），不依赖 Electron / Node；
 * - 权限目录固定，未知权限统一归为 custom:<name>，避免任意字符串绕过；
 * - 旧插件未声明 permissions（或声明为空）时进入兼容模式：请求全部已知权限并带 legacy 标记；
 * - 授权记录包含插件 id、manifest 版本、权限集合和授权时间；
 * - manifest 版本变化或权限集合扩大（grant 不是 requested 的超集）时视为未授权，需要重新同意；
 * - 所有 localStorage 访问均 try/catch，测试 / 禁用存储环境下安全降级为“未授权”。
 */

export const PLUGIN_GRANT_STORAGE_KEY = 'mingle:plugin-grants:v1';
export const PLUGIN_REVOKED_STORAGE_KEY = 'mingle:plugin-grants:v1:revoked';
export const PLUGIN_PERMISSION_DENIED_CODE = 'PLUGIN_PERMISSION_DENIED';

/** 权限目录（id / 中文名 / 说明 / 是否高危）。UI 与门禁共用。 */
export const PERMISSION_CATALOG = Object.freeze([
  Object.freeze({
    id: 'network',
    label: '网络请求',
    description: '发起网络请求（net.fetch 等），可能向外部服务器发送数据。',
    highRisk: true,
  }),
  Object.freeze({
    id: 'chat:read',
    label: '读取聊天/消息',
    description: '读取当前聊天、消息历史、记忆与统计信息。',
    highRisk: true,
  }),
  Object.freeze({
    id: 'chat:write',
    label: '修改聊天消息',
    description: '追加、修改、删除聊天消息，或改写聊天信息与输入发送。',
    highRisk: true,
  }),
  Object.freeze({
    id: 'characters',
    label: '角色数据',
    description: '读取或修改角色、用户人设、世界书数据。',
    highRisk: true,
  }),
  Object.freeze({
    id: 'files',
    label: '插件文件',
    description: '读写、导入导出插件沙盒内的文件。',
    highRisk: true,
  }),
  Object.freeze({
    id: 'config',
    label: '配置与变量',
    description: '读写插件配置、持久化变量与本地预设/规则等存储数据。',
    highRisk: false,
  }),
  Object.freeze({
    id: 'ai',
    label: 'AI 生成',
    description: '调用 AI 生成文本（会消耗已配置的模型额度）。',
    highRisk: false,
  }),
  Object.freeze({
    id: 'ui',
    label: '界面扩展',
    description: '注册界面按钮、动作钩子、输入框操作与 HTML 片段。',
    highRisk: false,
  }),
  Object.freeze({
    id: 'image',
    label: '图片生成',
    description: '调用已配置的生图接口生成图片。',
    highRisk: false,
  }),
  Object.freeze({
    id: 'system',
    label: '系统能力',
    description: '高风险/保留权限；当前兼容运行时没有对应的门面 API。',
    highRisk: true,
  }),
  Object.freeze({
    id: 'legacy',
    label: '兼容模式（全部权限）',
    description: '未声明权限的旧插件兼容模式：请求全部已知权限。',
    highRisk: true,
  }),
]);

const PERMISSION_BY_ID = new Map(PERMISSION_CATALOG.map((item) => [item.id, item]));

/** 旧插件兼容模式默认请求的全部权限（不含 system / legacy 标记）。 */
export const LEGACY_PERMISSIONS = Object.freeze([
  'network',
  'chat:read',
  'chat:write',
  'characters',
  'files',
  'config',
  'ai',
  'ui',
  'image',
]);

/** 兼容模式实际请求列表：全部已知权限 + legacy 标记。 */
export const LEGACY_REQUESTED = Object.freeze([...LEGACY_PERMISSIONS, 'legacy']);

const KNOWN_PERMISSION_SET = new Set(PERMISSION_CATALOG.map((item) => item.id));

/** 这些键出现在对象上时，按 manifest 而不是权限映射处理。 */
const MANIFEST_HINT_KEYS = new Set([
  'id',
  'name',
  'version',
  'entry',
  'contributes',
  'specVersion',
  'description',
  'author',
  'cover',
  'icon',
  'localization',
  'releaseNotes',
  'permissions',
  'homepage',
  'repository',
  'license',
  'minAppVersion',
]);

/* ---------------- 权限解析 ---------------- */

function isTruthyFlag(value) {
  if (value === true) return true;
  if (value === false || value === null || value === undefined) return false;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    return Boolean(text) && text !== 'false' && text !== '0' && text !== 'off' && text !== 'no';
  }
  return Boolean(value);
}

/**
 * Tavo / 社区插件清单实际使用的权限名 -> Mingle 内置门禁权限。
 * 实测 Tavo 插件清单里常见：input / message / generate / variable / file / network。
 */
const TAVO_PERMISSION_ALIASES = Object.freeze({
  input: Object.freeze(['ui']),
  message: Object.freeze(['chat:read', 'chat:write']),
  generate: Object.freeze(['ai']),
  variable: Object.freeze(['config']),
  file: Object.freeze(['files']),
  network: Object.freeze(['network']),
  character: Object.freeze(['characters']),
  characters: Object.freeze(['characters']),
  lorebook: Object.freeze(['characters']),
  chat: Object.freeze(['chat:read', 'chat:write']),
  'chat.read': Object.freeze(['chat:read']),
  'chat.write': Object.freeze(['chat:write']),
  storage: Object.freeze(['config']),
  preset: Object.freeze(['ai']),
  prompt: Object.freeze(['ai']),
  image: Object.freeze(['image']),
  tts: Object.freeze(['ui']),
  ui: Object.freeze(['ui']),
  ai: Object.freeze(['ai']),
  config: Object.freeze(['config']),
  files: Object.freeze(['files']),
  'chat:read': Object.freeze(['chat:read']),
  'chat:write': Object.freeze(['chat:write']),
});

/** 将 manifest 的原始权限名展开为内置门禁权限（支持一个声明映射到多个权限）。 */
function expandManifestPermission(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return [];
  if (text.startsWith('custom:')) {
    const rest = text.slice('custom:'.length).trim();
    return rest ? [`custom:${rest}`] : [];
  }
  const lower = text.toLowerCase();
  if (KNOWN_PERMISSION_SET.has(lower)) return [lower];
  const mapped = TAVO_PERMISSION_ALIASES[lower];
  if (mapped) return [...mapped];
  return [`custom:${text}`];
}

/** 解析 manifest 声明的原始权限（数组 / 对象映射 / 单个字符串），并展开别名。 */
function normalizeManifestPermissionValue(value) {
  const out = [];
  const seen = new Set();
  const push = (raw) => {
    for (const id of expandManifestPermission(raw)) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
  };
  if (typeof value === 'string') {
    push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string') push(item);
      else if (item && typeof item === 'object' && typeof item.id === 'string') push(item.id);
    }
  } else if (value && typeof value === 'object') {
    for (const [key, enabled] of Object.entries(value)) {
      if (isTruthyFlag(enabled)) push(key);
    }
  }
  return out;
}

/** 已知权限原样保留；未知权限统一映射为 custom:<name>。 */
function normalizePermissionId(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  if (KNOWN_PERMISSION_SET.has(text)) return text;
  if (text.startsWith('custom:')) {
    const rest = text.slice('custom:'.length).trim();
    return rest ? `custom:${rest}` : '';
  }
  return `custom:${text}`;
}

/** 归一化权限值：数组 / 逗号? 不拆分字符串（权限 id 可含 :） / 字符串 / 对象映射。 */
function normalizePermissionValue(value) {
  const out = [];
  const seen = new Set();
  const push = (raw) => {
    const id = normalizePermissionId(raw);
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };
  if (typeof value === 'string') {
    push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string') push(item);
      else if (item && typeof item === 'object' && typeof item.id === 'string') push(item.id);
    }
  } else if (value && typeof value === 'object') {
    for (const [key, enabled] of Object.entries(value)) {
      if (isTruthyFlag(enabled)) push(key);
    }
  }
  return out;
}

/**
 * 解析 manifest 声明的权限。
 * 支持 manifest.permissions 为字符串数组或 { network: true, ... } 对象映射。
 * 未声明或为空时进入 legacy 兼容模式：requested = 全部已知权限 + legacy 标记。
 *
 * @param {object|string[]|string|null|undefined} manifest
 * @returns {{ requested: string[], declared: boolean, legacy: boolean }}
 */
export function normalizePluginPermissions(manifest) {
  let raw;
  if (typeof manifest === 'string' || Array.isArray(manifest)) {
    raw = manifest;
  } else if (manifest && typeof manifest === 'object') {
    if (Object.prototype.hasOwnProperty.call(manifest, 'permissions')) {
      raw = manifest.permissions;
    } else {
      const keys = Object.keys(manifest);
      const looksLikeManifest = keys.length === 0 || keys.some((key) => MANIFEST_HINT_KEYS.has(key));
      if (!looksLikeManifest) raw = manifest; // 直接传入权限映射 { network: true }
    }
  }
  const declared = normalizeManifestPermissionValue(raw);
  if (declared.length > 0) return { requested: declared, declared: true, legacy: false };
  return { requested: [...LEGACY_REQUESTED], declared: false, legacy: true };
}

/** 供 UI 使用的权限元信息；未知 id 返回合成的自定义权限条目。 */
export function getPermissionInfo(id) {
  const key = String(id ?? '').trim();
  const known = PERMISSION_BY_ID.get(key);
  if (known) return known;
  const customName = key.startsWith('custom:') ? key.slice('custom:'.length).trim() : key;
  const label = `自定义权限（${customName || '未知'}）`;
  return Object.freeze({
    id: key,
    label,
    description: key.startsWith('custom:')
      ? '插件声明的自定义权限；当前运行时没有对应的内置门禁。'
      : '未知权限，已按自定义权限处理。',
    highRisk: false,
    custom: true,
  });
}

/** 权限中文名（未知权限返回自定义权限标签）。 */
export function permissionLabel(id) {
  return getPermissionInfo(id).label;
}

/* ---------------- 授权存储（localStorage，全部 try/catch） ---------------- */

function getStorage() {
  try {
    const storage = globalThis.localStorage;
    if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') return null;
    return storage;
  } catch {
    return null;
  }
}

function readJsonObject(key) {
  try {
    const storage = getStorage();
    if (!storage) return {};
    const raw = storage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed;
  } catch {
    return {};
  }
}

function writeJsonObject(key, value) {
  try {
    const storage = getStorage();
    if (!storage) return false;
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function normalizeManifestVersion(manifest) {
  let raw = manifest;
  if (manifest && typeof manifest === 'object' && !Array.isArray(manifest)) raw = manifest.version;
  if (raw === undefined || raw === null) return '0.0.0';
  const text = String(raw).trim();
  return text || '0.0.0';
}

function normalizeStoredGrant(pluginId, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.pluginId !== undefined && String(raw.pluginId) !== String(pluginId)) return null;
  const permissions = normalizePermissionValue(raw.permissions);
  return {
    pluginId: String(pluginId),
    version: typeof raw.version === 'string' && raw.version.trim() ? raw.version.trim() : '0.0.0',
    permissions,
    grantedAt: typeof raw.grantedAt === 'string' ? raw.grantedAt : '',
  };
}

/** 读取授权记录；不存在、损坏或 localStorage 不可用时返回 null。 */
export function getPluginGrant(pluginId) {
  const id = String(pluginId ?? '').trim();
  if (!id) return null;
  const store = readJsonObject(PLUGIN_GRANT_STORAGE_KEY);
  if (!Object.prototype.hasOwnProperty.call(store, id)) return null;
  return normalizeStoredGrant(id, store[id]);
}

/**
 * 写入授权记录。permissions 省略时使用 manifest 请求的全部权限（legacy 自动含全部）。
 * @returns {{ pluginId: string, version: string, permissions: string[], grantedAt: string } | null}
 *          写入失败（如 localStorage 不可用）返回 null。
 */
export function setPluginGrant(pluginId, manifest, permissions) {
  const id = String(pluginId ?? '').trim();
  if (!id) return null;
  const requested = permissions === undefined || permissions === null
    ? normalizePluginPermissions(manifest).requested
    : normalizePermissionValue(permissions);
  const record = {
    pluginId: id,
    version: normalizeManifestVersion(manifest),
    permissions: [...requested],
    grantedAt: new Date().toISOString(),
  };
  const store = readJsonObject(PLUGIN_GRANT_STORAGE_KEY);
  store[id] = record;
  if (!writeJsonObject(PLUGIN_GRANT_STORAGE_KEY, store)) return null;
  // 清除“已撤销”标记（尽力而为，不影响授权本身）。
  try {
    const revoked = readJsonObject(PLUGIN_REVOKED_STORAGE_KEY);
    if (Object.prototype.hasOwnProperty.call(revoked, id)) {
      delete revoked[id];
      writeJsonObject(PLUGIN_REVOKED_STORAGE_KEY, revoked);
    }
  } catch { /* ignore */ }
  return { ...record, permissions: [...record.permissions] };
}

/** 撤销授权并记录“已撤销”标记。 */
export function revokePluginGrant(pluginId) {
  const id = String(pluginId ?? '').trim();
  if (!id) return false;
  const store = readJsonObject(PLUGIN_GRANT_STORAGE_KEY);
  delete store[id];
  const ok = writeJsonObject(PLUGIN_GRANT_STORAGE_KEY, store);
  if (!ok) return false;
  try {
    const revoked = readJsonObject(PLUGIN_REVOKED_STORAGE_KEY);
    revoked[id] = new Date().toISOString();
    writeJsonObject(PLUGIN_REVOKED_STORAGE_KEY, revoked);
  } catch { /* ignore */ }
  return true;
}

/** 该插件是否曾被撤销授权（仅用于 UI 区分“待授权/已撤销”）。 */
export function wasPluginGrantRevoked(pluginId) {
  const id = String(pluginId ?? '').trim();
  if (!id) return false;
  const revoked = readJsonObject(PLUGIN_REVOKED_STORAGE_KEY);
  return Object.prototype.hasOwnProperty.call(revoked, id);
}

/* ---------------- 判定与门禁 ---------------- */

/**
 * 完整权限状态：供 UI 与运行时共用。
 * granted 为 true 当且仅当：授权存在、版本一致、grant.permissions 是 requested 的超集
 * （legacy 还必须覆盖全部 LEGACY_PERMISSIONS）。
 */
export function getPluginPermissionStatus(pluginId, manifest) {
  const id = String(pluginId ?? '').trim();
  const normalized = normalizePluginPermissions(manifest);
  const version = normalizeManifestVersion(manifest);
  const grant = id ? getPluginGrant(id) : null;
  const grantSet = new Set(grant ? grant.permissions : []);
  const missingPermissions = normalized.requested.filter((permission) => !grantSet.has(permission));
  if (normalized.legacy) {
    for (const permission of LEGACY_PERMISSIONS) {
      if (!grantSet.has(permission) && !missingPermissions.includes(permission)) missingPermissions.push(permission);
    }
  }
  let granted = false;
  let reason = 'missing';
  if (grant) {
    if (grant.version !== version) reason = 'version-changed';
    else if (missingPermissions.length > 0) reason = 'permissions-changed';
    else { granted = true; reason = 'granted'; }
  } else if (id && wasPluginGrantRevoked(id)) {
    reason = 'revoked';
  }
  return {
    pluginId: id,
    requested: normalized.requested,
    declared: normalized.declared,
    legacy: normalized.legacy,
    version,
    grant,
    granted,
    missingPermissions,
    reason,
    revoked: reason === 'revoked',
  };
}

/** 授权是否对当前 manifest 有效（版本一致且权限覆盖）。 */
export function isPluginGranted(pluginId, manifest) {
  return getPluginPermissionStatus(pluginId, manifest).granted;
}

/** 构造带 code='PLUGIN_PERMISSION_DENIED' 的中文权限错误。 */
export function permissionDeniedError(pluginId, permission, pluginName = '') {
  const id = String(pluginId ?? '').trim();
  const name = String(pluginName || id || '未知插件').trim();
  const permissionId = normalizePermissionId(permission) || String(permission ?? '');
  const label = permissionLabel(permissionId);
  const shown = label && label !== permissionId ? `${label}（${permissionId}）` : permissionId;
  const error = new Error(`插件「${name}」未获得「${shown}」权限；请在设置 → 插件中重新授权。`);
  error.name = 'PluginPermissionError';
  error.code = PLUGIN_PERMISSION_DENIED_CODE;
  error.pluginId = id;
  error.permission = permissionId;
  return error;
}

/** 判断任意错误是否为权限门禁错误。 */
export function isPluginPermissionError(error) {
  return Boolean(error && typeof error === 'object' && error.code === PLUGIN_PERMISSION_DENIED_CODE);
}

/**
 * 生成运行期门禁 helper。
 * 授权快照在创建时确定；未授权时 has() 恒为 false，assert() 抛出 PLUGIN_PERMISSION_DENIED。
 *
 * @returns {{ pluginId: string, granted: boolean, legacy: boolean, requested: string[], has(permission: string): boolean, assert(permission: string, pluginName?: string): true }}
 */
export function permissionGate(pluginId, manifest) {
  const status = getPluginPermissionStatus(pluginId, manifest);
  const grantedSet = new Set(status.granted && status.grant ? status.grant.permissions : []);
  const gate = {
    pluginId: status.pluginId,
    granted: status.granted,
    legacy: status.legacy,
    requested: [...status.requested],
    has(permission) {
      const id = normalizePermissionId(permission);
      return Boolean(status.granted && id && grantedSet.has(id));
    },
    assert(permission, pluginName = '') {
      if (gate.has(permission)) return true;
      throw permissionDeniedError(status.pluginId, permission, pluginName);
    },
  };
  return gate;
}
