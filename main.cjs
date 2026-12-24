const { app, BrowserWindow, ipcMain, safeStorage, shell, dialog, clipboard, Menu, protocol, screen } = require('electron');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { isAllowedAppUrl, isTrustedIpcSender, normalizeDevUrl, readZipEntries, safeZipRelPath, MAX_ZIP_FILE_BYTES } = require('./security.cjs');
const { applyPromptMapping } = require('./workflowPrompt.cjs');
const dataPaths = require('./dataPaths.cjs');
const APP_INDEX_PATH = path.join(__dirname, 'dist', 'index.html');
// D03：仅开发模式使用。MINGLE_DEV_URL 必须是本机回环地址（vite dev server），否则忽略并回退 file://。
const DEV_URL = normalizeDevUrl(process.env.MINGLE_DEV_URL);
if (process.env.MINGLE_DEV_URL && !DEV_URL) {
  console.warn('[dev] MINGLE_DEV_URL 不是本机回环 http(s) 地址，已忽略并回退到 dist/index.html。');
}
const DEV_TOOLS = process.env.MINGLE_DEV_TOOLS === '1';
const DEV_MINIMIZED = process.env.MINGLE_DEV_MINIMIZED === '1';
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const os = require('node:os');

// 本地图片与插件资源协议：渲染进程直接读取本地文件，不用把图片 base64 塞进状态里
// 数据根目录必须在 app ready 之前、任何 userData 使用之前完成解析与 setPath：
// MINGLE_USER_DATA_DIR > 打包版 exeDir/data（可写且非系统目录）> Electron 默认 userData（AppData）。
function bootDataRoot() {
  const envDir = String(process.env.MINGLE_USER_DATA_DIR || '').trim();
  // Electron 默认 userData = appData + app.getName()；这里不调用 app.getPath('userData')，
  // 以免在设置便携目录之前就读取到旧的 userData 路径。
  let defaultUserDataDir = '';
  try { defaultUserDataDir = path.join(app.getPath('appData'), app.getName()); } catch { /* ignore */ }
  if (!defaultUserDataDir) {
    // 极端情况下 appData 不可用：按平台默认目录推导，仍不提前调用 app.getPath('userData')
    try {
      const home = os.homedir();
      if (process.platform === 'win32') defaultUserDataDir = path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), app.getName());
      else if (process.platform === 'darwin') defaultUserDataDir = path.join(home, 'Library', 'Application Support', app.getName());
      else defaultUserDataDir = path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), app.getName());
    } catch { /* ignore */ }
  }
  const plan = dataPaths.planDataRoot({
    envDir,
    isPackaged: app.isPackaged,
    execPath: process.execPath,
    platform: process.platform,
    defaultUserDataDir,
  });
  let root = plan.root;
  let mode = plan.mode;
  let fallbackCode = plan.fallbackCode || '';
  let fallbackReason = plan.fallbackReason || '';

  try {
    dataPaths.ensureDataLayoutSync(root);
  } catch (error) {
    const message = error?.message || String(error);
    if (root !== defaultUserDataDir) {
      root = defaultUserDataDir;
      mode = 'appdata';
      fallbackCode = 'layout-failed';
      fallbackReason = `数据目录写入失败（${message}），已回退到系统用户目录。`;
      try { dataPaths.ensureDataLayoutSync(root); } catch { /* 回退目录也无法创建时仍继续启动 */ }
    } else {
      fallbackCode = fallbackCode || 'layout-failed';
      fallbackReason = fallbackReason || `数据目录写入失败（${message}）。`;
    }
  }

  let sessionDataDir = '';
  let sessionDataApplied = false;
  try {
    app.setPath('userData', root);
    // 只在非默认 userData（便携/环境变量）时把 Chromium 会话缓存放到 data/cache；
    // AppData 回退保持 Electron 默认 sessionData，避免已有用户的 localStorage 草稿/偏好丢失。
    if (root !== defaultUserDataDir) {
      sessionDataDir = path.join(root, 'cache');
      try { app.setPath('sessionData', sessionDataDir); sessionDataApplied = true; } catch { /* 不支持 sessionData 时跳过 */ }
    }
  } catch (error) {
    const message = error?.message || String(error);
    if (root !== defaultUserDataDir) {
      root = defaultUserDataDir;
      mode = 'appdata';
      fallbackCode = 'set-path-failed';
      fallbackReason = `设置数据目录失败（${message}），已回退到系统用户目录。`;
      try { app.setPath('userData', root); } catch { /* ignore */ }
      try { app.setPath('sessionData', root); } catch { /* ignore */ }
      sessionDataDir = '';
      sessionDataApplied = false;
    } else {
      fallbackCode = fallbackCode || 'set-path-failed';
      fallbackReason = fallbackReason || `设置数据目录失败（${message}）。`;
    }
  }

  // 便携/自定义目录会使用独立 sessionData；Electron 的 safeStorage 密钥依赖 Local State。
  // 首次从 AppData 迁移时，必须在 Electron 初始化前把旧 Local State 复制到新的 sessionData，
  // 否则已保存的 API Key 会解密失败并被清空（用户会看到 401）。
  if (root !== defaultUserDataDir) {
    dataPaths.copyLegacyLocalState(defaultUserDataDir, sessionDataApplied ? sessionDataDir : root);
  }

  return {
    dir: root,
    mode,
    modeLabel: dataPaths.DATA_MODE_LABELS[mode] || dataPaths.DATA_MODE_LABELS.appdata,
    fallbackCode,
    fallbackReason,
    envOverride: Boolean(envDir) && mode === 'env',
    isPackaged: app.isPackaged,
    portableDir: plan.portableDir || '',
    defaultUserDataDir,
    sessionDataDir,
    sessionDataApplied,
  };
}

let dataRootInfo = bootDataRoot();
if (dataRootInfo.fallbackReason) console.warn(`[data-root] ${dataRootInfo.fallbackReason}`);

protocol.registerSchemesAsPrivileged([
  { scheme: 'mingle-image', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  { scheme: 'mingle-plugin', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  { scheme: 'mingle-plugin-file', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) app.quit();

const jobs = new Map();
let saveChain = Promise.resolve();
let mainWindow = null;
const consoleLogs = [];
function pushConsoleLog(entry) {
  consoleLogs.push(entry);
  if (consoleLogs.length > 300) consoleLogs.splice(0, consoleLogs.length - 300);
}

/* ---------------- 安全加固：IPC 来源校验与导航拦截 ---------------- */
// 所有 IPC 注册统一走 trustedHandle / trustedOn：只接受当前主窗口主 frame（URL 必须是应用自己的 dist/index.html）。
function trustedHandle(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isTrustedIpcSender(event, mainWindow, APP_INDEX_PATH, DEV_URL)) {
      throw new Error('IPC 来源不受信任。');
    }
    return handler(event, ...args);
  });
}
function trustedOn(channel, handler) {
  ipcMain.on(channel, (event, ...args) => {
    if (!isTrustedIpcSender(event, mainWindow, APP_INDEX_PATH, DEV_URL)) {
      console.warn(`[security] dropped untrusted IPC: ${channel}`);
      return;
    }
    handler(event, ...args);
  });
}

// 全局兜底：覆盖未来新增的窗口/WebContents；禁止挂载 webview，并拦截主 frame 离开应用页面的导航与重定向。
app.on('web-contents-created', (_event, contents) => {
  if (!contents || typeof contents.on !== 'function') return;
  contents.on('will-attach-webview', (event) => { event.preventDefault(); });
  contents.on('will-navigate', (event, url) => {
    if (!isAllowedAppUrl(url, APP_INDEX_PATH, DEV_URL)) event.preventDefault();
  });
  contents.on('will-redirect', (event, url) => {
    if (!isAllowedAppUrl(url, APP_INDEX_PATH, DEV_URL)) event.preventDefault();
  });
});

/* ---------------- 反馈 ZIP 导出（无第三方依赖） ---------------- */
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function makeZipBuffer(entries) {
  const now = new Date();
  const dosTime = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | (Math.floor(now.getSeconds() / 2) & 0x1f);
  const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0x0f) << 5) | (now.getDate() & 0x1f);
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(String(entry.name || 'file.txt').replace(/\\/g, '/'), 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data ?? ''), 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 文件名
    local.writeUInt16LE(0, 8); // store，无压缩
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, ...centralParts, eocd]);
}
let activeGeneration = false;
let allowCloseWhileGenerating = false;

function stateFile() { return path.join(app.getPath('userData'), 'state.json'); }

/** Windows 上目标文件可能被杀毒/同步软件短暂占用，rename 失败时退避重试。 */
async function renameWithRetry(from, to, attempts = 5) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await fs.rename(from, to);
      return;
    } catch (error) {
      lastError = error;
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error?.code) || attempt === attempts - 1) throw error;
      await new Promise((resolve) => setTimeout(resolve, 40 * (attempt + 1)));
    }
  }
  throw lastError;
}
function imagesDir() { return path.join(app.getPath('userData'), 'images'); }
function avatarsDir() { return path.join(app.getPath('userData'), 'avatars'); }
function pluginsDir() { return path.join(app.getPath('userData'), 'plugins'); }
function pluginDataDir(pluginId) { return path.join(app.getPath('userData'), 'plugin-data', String(pluginId).replace(/[^a-zA-Z0-9._-]/g, '_')); }
function pluginRegistryFile() { return path.join(app.getPath('userData'), 'plugins-registry.json'); }
function backupsDir() { return path.join(app.getPath('userData'), 'backups'); }
function windowStateFile() { return path.join(app.getPath('userData'), 'window-state.json'); }

/* ---------------- 插件管理 ---------------- */
// readZipEntries / safeZipRelPath 已迁至 security.cjs（便于无 GUI 单测），见文件顶部 require。
function validPluginId(value) {
  const id = String(value || '').trim();
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) ? id : '';
}
function normalizeManifest(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('manifest.json 格式不正确。');
  const id = validPluginId(raw.id);
  if (!id) throw new Error('插件 id 无效（只允许字母、数字、点、下划线、短横线）。');
  const nameOk = typeof raw.name === 'string' || (raw.name && typeof raw.name === 'object');
  if (!nameOk) throw new Error('插件 manifest 缺少 name。');
  return { ...raw, id, version: String(raw.version || '0.0.0') };
}
async function readPluginRegistry() {
  try {
    const raw = JSON.parse(await fs.readFile(pluginRegistryFile(), 'utf8'));
    return raw && typeof raw === 'object' && raw.plugins && typeof raw.plugins === 'object' ? raw : { plugins: {} };
  } catch { return { plugins: {} }; }
}
let pluginRegistryChain = Promise.resolve();
function queuePluginRegistry(task) {
  const run = pluginRegistryChain.catch(() => {}).then(task);
  pluginRegistryChain = run.catch(() => {});
  return run;
}
async function writePluginRegistry(registry) {
  await fs.mkdir(path.dirname(pluginRegistryFile()), { recursive: true });
  const temp = `${pluginRegistryFile()}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  await fs.writeFile(temp, JSON.stringify(registry, null, 2), 'utf8');
  await fs.rename(temp, pluginRegistryFile());
}
/** 串行化“读取-修改-写回”，避免多个插件同时保存配置时互相覆盖。 */
function mutatePluginRegistry(mutator) {
  return queuePluginRegistry(async () => {
    const registry = await readPluginRegistry();
    const result = await mutator(registry);
    await writePluginRegistry(registry);
    return result;
  });
}
async function readInstalledManifest(pluginId, rootDir = null) {
  const id = validPluginId(pluginId);
  if (!id) return null;
  try {
    const raw = JSON.parse(await fs.readFile(path.join(rootDir || path.join(pluginsDir(), id), 'manifest.json'), 'utf8'));
    return normalizeManifest({ ...raw, id: raw.id || id });
  } catch { return null; }
}
async function pluginList() {
  const registry = await readPluginRegistry();
  const dirs = await fs.readdir(pluginsDir(), { withFileTypes: true }).catch(() => []);
  const out = [];
  for (const dir of dirs) {
    if (!dir.isDirectory()) continue;
    const manifest = await readInstalledManifest(dir.name);
    if (!manifest) continue;
    const record = registry.plugins[manifest.id] || {};
    out.push({
      id: manifest.id,
      manifest,
      enabled: record.enabled === true,
      config: record.config && typeof record.config === 'object' ? record.config : {},
      installedAt: record.installedAt || '',
      updatedAt: record.updatedAt || '',
    });
  }
  out.sort((a, b) => String(a.manifest.name || a.id).localeCompare(String(b.manifest.name || b.id), 'zh-CN'));
  return out;
}
async function pluginSetEnabled(pluginId, enabled) {
  const id = validPluginId(pluginId);
  if (!id) throw new Error('插件 id 无效。');
  return mutatePluginRegistry((registry) => {
    const rec = registry.plugins[id] || { config: {}, installedAt: new Date().toISOString() };
    rec.enabled = Boolean(enabled);
    rec.updatedAt = new Date().toISOString();
    registry.plugins[id] = rec;
    return true;
  });
}
async function pluginSetConfig(pluginId, config) {
  const id = validPluginId(pluginId);
  if (!id) throw new Error('插件 id 无效。');
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('插件配置格式不正确。');
  return mutatePluginRegistry((registry) => {
    const rec = registry.plugins[id] || { enabled: true, installedAt: new Date().toISOString() };
    rec.config = config;
    rec.updatedAt = new Date().toISOString();
    registry.plugins[id] = rec;
    return true;
  });
}
async function pluginResetConfig(pluginId) {
  const id = validPluginId(pluginId);
  if (!id) throw new Error('插件 id 无效。');
  return mutatePluginRegistry((registry) => {
    if (registry.plugins[id]) {
      registry.plugins[id].config = {};
      registry.plugins[id].updatedAt = new Date().toISOString();
    }
    return true;
  });
}
async function pluginReadFile(pluginId, relPath, encoding = 'utf8') {
  const id = validPluginId(pluginId);
  if (!id) throw new Error('插件 id 无效。');
  const rel = safeZipRelPath(relPath);
  if (!rel) throw new Error('插件资源路径无效。');
  const root = path.resolve(pluginsDir(), id);
  const full = path.resolve(root, rel);
  if (full !== root && !full.startsWith(root + path.sep)) throw new Error('插件资源路径越界。');
  const data = await fs.readFile(full);
  if (encoding === 'base64') return data.toString('base64');
  if (encoding === 'bytes') return data;
  return data.toString('utf8');
}
async function pluginInstallFromDialog() {
  const result = await dialog.showOpenDialog(mainWindow || undefined, {
    properties: ['openFile'],
    filters: [{ name: 'Tavo 插件包', extensions: ['tpg', 'zip'] }],
  });
  if (result.canceled || !result.filePaths?.[0]) return null;
  const filePath = result.filePaths[0];
  // 读取前先看文件大小，避免把超大文件整个读进内存；读取后再核对一次，防止 stat 与 read 之间文件被替换。
  const stat = await fs.stat(filePath);
  if (stat.size > MAX_ZIP_FILE_BYTES) throw new Error('插件包文件过大。');
  const buffer = await fs.readFile(filePath);
  if (buffer.length > MAX_ZIP_FILE_BYTES) throw new Error('插件包文件过大。');
  return pluginInstallFromBuffer(buffer);
}
async function pluginInstallFromBuffer(buffer) {
  const entries = readZipEntries(buffer);
  const fileMap = new Map(entries.map((entry) => [entry.name, entry.data]));
  let root = '';
  if (!fileMap.has('manifest.json')) {
    const candidates = entries.filter((entry) => /(^|\/)manifest\.json$/.test(entry.name) && !entry.name.startsWith('__MACOSX/'));
    if (candidates.length !== 1) throw new Error('压缩包里没有找到唯一的 manifest.json。');
    root = candidates[0].name.slice(0, candidates[0].name.lastIndexOf('/'));
  }
  const manifestRaw = fileMap.get(root ? `${root}/manifest.json` : 'manifest.json');
  if (!manifestRaw) throw new Error('压缩包里缺少 manifest.json。');
  let manifest;
  try { manifest = normalizeManifest(JSON.parse(manifestRaw.toString('utf8'))); }
  catch (error) { throw new Error(`manifest.json 解析失败：${error.message}`); }
  const id = manifest.id;
  const target = path.join(pluginsDir(), id);
  const staging = `${target}.installing-${Date.now()}`;
  await fs.rm(staging, { recursive: true, force: true });
  await fs.mkdir(staging, { recursive: true });
  try {
    for (const entry of entries) {
      let rel = entry.name;
      if (root) {
        if (rel === root || !rel.startsWith(`${root}/`)) continue;
        rel = rel.slice(root.length + 1);
      }
      const safeRel = safeZipRelPath(rel);
      if (!safeRel) continue;
      const dest = path.resolve(staging, safeRel);
      if (!dest.startsWith(path.resolve(staging) + path.sep)) throw new Error('压缩包包含越界路径。');
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, entry.data);
    }
    await fs.rm(target, { recursive: true, force: true });
    await fs.rename(staging, target);
  } catch (error) {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  const now = new Date().toISOString();
  const record = await mutatePluginRegistry((registry) => {
    const existing = registry.plugins[id] || {};
    registry.plugins[id] = {
      enabled: true,
      config: existing.config && typeof existing.config === 'object' ? existing.config : {},
      installedAt: existing.installedAt || now,
      updatedAt: now,
    };
    return registry.plugins[id];
  });
  const descriptor = (await pluginList()).find((item) => item.id === id);
  return descriptor || { id, manifest, enabled: true, config: record.config, installedAt: record.installedAt, updatedAt: now };
}
async function pluginUninstall(pluginId) {
  const id = validPluginId(pluginId);
  if (!id) throw new Error('插件 id 无效。');
  await fs.rm(path.join(pluginsDir(), id), { recursive: true, force: true });
  await fs.rm(pluginDataDir(id), { recursive: true, force: true });
  await mutatePluginRegistry((registry) => { delete registry.plugins[id]; return true; });
  return true;
}

/* ---------------- 插件文件沙盒 ---------------- */
function safePluginSegment(value, fallback = '_') {
  const text = String(value || '').replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+$/, '_').slice(0, 120);
  return text || fallback;
}
function resolvePluginFilePath(pluginId, nameOrPath, options = {}, fallbackChatId = '') {
  const id = validPluginId(pluginId);
  if (!id) throw new Error('插件 id 无效。');
  let rel = String(nameOrPath || '').replace(/\\/g, '/');
  let scope = options.scope === 'global' ? 'global' : 'chat';
  if (rel.startsWith('files/')) rel = rel.slice(6);
  if (rel.startsWith('global/')) { scope = 'global'; rel = rel.slice(7); }
  else if (rel.startsWith('chat/')) { scope = 'chat'; rel = rel.slice(5); }
  rel = rel.replace(/^\/+/, '');
  const normalized = path.posix.normalize(rel);
  if (!normalized || normalized === '.' || normalized.startsWith('../') || normalized.includes('/../') || normalized.startsWith('/') || normalized.includes('\0')) {
    throw new Error('插件文件路径无效。');
  }
  const chatId = safePluginSegment(options.chatId || fallbackChatId, '_');
  const base = scope === 'global' ? path.join(pluginDataDir(id), 'global') : path.join(pluginDataDir(id), 'chat', chatId);
  const full = path.resolve(base, ...normalized.split('/'));
  if (full !== path.resolve(base) && !full.startsWith(path.resolve(base) + path.sep)) throw new Error('插件文件路径越界。');
  const virtualPath = `files/${scope}/${normalized}`;
  return { scope, rel: normalized, chatId, base, full, virtualPath };
}
const PLUGIN_MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.pdf': 'application/pdf', '.csv': 'text/csv; charset=utf-8',
};
function mimeOfFile(name) { return PLUGIN_MIME[path.extname(String(name || '')).toLowerCase()] || 'application/octet-stream'; }
function encodePluginFileData(data, encoding = 'utf8') {
  if (encoding === 'dataUrl') {
    const match = typeof data === 'string' ? data.match(/^data:([^;,]*)(;base64)?,([\s\S]*)$/) : null;
    if (match) return { bytes: match[1] && match[2] ? Buffer.from(match[3], 'base64') : Buffer.from(match[3] || '', 'utf8'), encoding: 'buffer' };
    return { bytes: Buffer.from(String(data ?? ''), 'utf8'), encoding: 'buffer' };
  }
  if (encoding === 'base64') return { bytes: Buffer.from(String(data ?? ''), 'base64'), encoding: 'buffer' };
  if (data instanceof Uint8Array) return { bytes: Buffer.from(data), encoding: 'buffer' };
  return { bytes: Buffer.from(String(data ?? ''), 'utf8'), encoding: 'buffer' };
}
async function pluginFileOp(pluginId, payload = {}) {
  const id = validPluginId(pluginId);
  if (!id) throw new Error('插件 id 无效。');
  const op = payload.op;
  const options = payload.options && typeof payload.options === 'object' ? payload.options : {};
  const chatId = payload.chatId || options.chatId || '';
  const targetOf = (name) => resolvePluginFilePath(id, name, options, chatId);
  if (op === 'save') {
    const target = targetOf(payload.name || payload.path);
    const { bytes } = encodePluginFileData(payload.data, options.encoding || payload.encoding || 'utf8');
    await fs.mkdir(path.dirname(target.full), { recursive: true });
    await fs.writeFile(target.full, bytes);
    return target.virtualPath;
  }
  if (op === 'load') {
    const target = targetOf(payload.name || payload.path);
    let data;
    try { data = await fs.readFile(target.full); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    const encoding = options.encoding || payload.encoding || 'utf8';
    if (encoding === 'base64') return data.toString('base64');
    if (encoding === 'dataUrl') return `data:${mimeOfFile(target.rel)};base64,${data.toString('base64')}`;
    if (encoding === 'bytes') return new Uint8Array(data);
    return data.toString('utf8');
  }
  if (op === 'delete') {
    const target = targetOf(payload.name || payload.path);
    try { await fs.unlink(target.full); return true; } catch { return false; }
  }
  if (op === 'exists') {
    const target = targetOf(payload.name || payload.path);
    try { await fs.access(target.full); return true; } catch { return false; }
  }
  if (op === 'url') {
    const target = targetOf(payload.name || payload.path);
    const scopePart = target.scope === 'global' ? '_' : encodeURIComponent(target.chatId);
    const relPart = target.rel.split('/').map(encodeURIComponent).join('/');
    return `mingle-plugin-file://${id}/${target.scope}/${scopePart}/${relPart}`;
  }
  if (op === 'list') {
    const scope = options.scope === 'global' ? 'global' : 'chat';
    const base = scope === 'global' ? path.join(pluginDataDir(id), 'global') : path.join(pluginDataDir(id), 'chat', safePluginSegment(chatId, '_'));
    const limit = Math.max(1, Math.min(2000, Number(payload.limit ?? options.limit) || 200));
    const offset = Math.max(0, Number(payload.offset ?? options.offset) || 0);
    let dirents = [];
    try { dirents = await fs.readdir(base, { withFileTypes: true }); } catch { dirents = []; }
    const files = [];
    for (const dirent of dirents) {
      if (!dirent.isFile()) continue;
      try {
        const stat = await fs.stat(path.join(base, dirent.name));
        files.push({ name: dirent.name, path: `files/${scope}/${dirent.name}`, size: stat.size, modifiedAt: stat.mtime.toISOString(), mime: mimeOfFile(dirent.name) });
      } catch { /* ignore */ }
    }
    files.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-CN'));
    return { files: files.slice(offset, offset + limit), total: files.length, hasMore: offset + limit < files.length };
  }
  if (op === 'import') {
    const scope = options.scope === 'global' ? 'global' : 'chat';
    const exts = Array.isArray(payload.extensions || options.extensions) ? (payload.extensions || options.extensions).map((item) => String(item).replace(/^\./, '')) : [];
    const result = await dialog.showOpenDialog(mainWindow || undefined, {
      properties: payload.multiple || options.multiple ? ['openFile', 'multiSelections'] : ['openFile'],
      ...(exts.length ? { filters: [{ name: '允许的文件', extensions: exts }] } : {}),
    });
    if (result.canceled || !result.filePaths?.length) return [];
    const imported = [];
    for (const source of result.filePaths) {
      const base = path.basename(source);
      const ext = path.extname(base);
      const stem = base.slice(0, base.length - ext.length);
      let name = base;
      let counter = 1;
      let target = resolvePluginFilePath(id, name, { scope, chatId });
      while (await fs.access(target.full).then(() => true, () => false)) {
        name = `${stem} (${counter})${ext}`;
        counter += 1;
        target = resolvePluginFilePath(id, name, { scope, chatId });
      }
      await fs.mkdir(path.dirname(target.full), { recursive: true });
      await fs.copyFile(source, target.full);
      const stat = await fs.stat(target.full);
      imported.push({ name, path: target.virtualPath, size: stat.size, mime: mimeOfFile(name) });
    }
    return imported;
  }
  if (op === 'export') {
    let bytes;
    let defaultName = 'plugin-export';
    if (payload.data !== undefined) {
      const { bytes: encoded } = encodePluginFileData(payload.data, options.encoding || payload.encoding || 'utf8');
      bytes = encoded;
      defaultName = String(payload.name || 'plugin-export');
    } else {
      const target = targetOf(payload.name || payload.path);
      bytes = await fs.readFile(target.full);
      defaultName = path.basename(target.rel);
    }
    const saved = await dialog.showSaveDialog(mainWindow || undefined, { defaultPath: defaultName });
    if (saved.canceled || !saved.filePath) return false;
    await fs.writeFile(saved.filePath, bytes);
    return true;
  }
  throw new Error(`不支持的插件文件操作：${op}`);
}

/* ---------------- 插件变量（tavo.get/set）与备份 ---------------- */
function pluginVarsFile() { return path.join(app.getPath('userData'), 'plugin-vars.json'); }
async function pluginVarsLoad() {
  try {
    const raw = JSON.parse(await fs.readFile(pluginVarsFile(), 'utf8'));
    if (!raw || typeof raw !== 'object') throw new Error('empty');
    return {
      global: raw.global && typeof raw.global === 'object' ? raw.global : {},
      chats: raw.chats && typeof raw.chats === 'object' ? raw.chats : {},
      characters: raw.characters && typeof raw.characters === 'object' ? raw.characters : {},
      messages: raw.messages && typeof raw.messages === 'object' ? raw.messages : {},
    };
  } catch {
    return { global: {}, chats: {}, characters: {}, messages: {} };
  }
}
let pluginVarsChain = Promise.resolve();
async function pluginVarsSave(vars) {
  pluginVarsChain = pluginVarsChain.catch(() => {}).then(async () => {
    const clean = vars && typeof vars === 'object' ? vars : {};
    const temp = `${pluginVarsFile()}.${process.pid}.tmp`;
    await fs.mkdir(path.dirname(pluginVarsFile()), { recursive: true });
    await fs.writeFile(temp, JSON.stringify({
      global: clean.global && typeof clean.global === 'object' ? clean.global : {},
      chats: clean.chats && typeof clean.chats === 'object' ? clean.chats : {},
      characters: clean.characters && typeof clean.characters === 'object' ? clean.characters : {},
      messages: clean.messages && typeof clean.messages === 'object' ? clean.messages : {},
    }), 'utf8');
    await fs.rename(temp, pluginVarsFile());
    return true;
  });
  return pluginVarsChain;
}
function parseDataUrl(value) {
  const match = typeof value === 'string' ? value.match(/^data:image\/([a-zA-Z0-9.+-]+);base64,([\s\S]+)$/) : null;
  if (!match) return null;
  const mime = `image/${match[1].toLowerCase()}`;
  const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase().replace(/[^a-z0-9]/g, '') || 'png';
  return { mime, ext, bytes: Buffer.from(match[2], 'base64') };
}
function dataUrlOfFile(name, bytes) {
  return `data:${mimeOfFile(name).split(';')[0]};base64,${bytes.toString('base64')}`;
}
async function backupExport(stateValue) {
  const state = structuredClone(stateValue || {});
  state.providers = (state.providers || []).map(({ apiKey, ...rest }) => rest);
  for (const image of state.images || []) {
    if (!image || typeof image !== 'object') continue;
    if (!image.dataUrl && image.file) {
      try { image.dataUrl = dataUrlOfFile(image.file, await fs.readFile(path.join(imagesDir(), path.basename(String(image.file))))); } catch { /* ignore missing file */ }
    }
  }
  for (const persona of state.personas || []) {
    if (!persona || typeof persona !== 'object') continue;
    if (!persona.avatar && persona.avatarFile) {
      try {
        const name = path.basename(String(persona.avatarFile));
        const bytes = await fs.readFile(path.join(avatarsDir(), name));
        persona.avatar = dataUrlOfFile(name, bytes);
      } catch { /* ignore */ }
    }
  }
  // 群成员头像同样内嵌到备份，避免恢复后头像丢失
  for (const { member } of groupAvatarMembers(state)) {
    if (member.avatar || !member.avatarFile) continue;
    try {
      const name = path.basename(String(member.avatarFile));
      const bytes = await fs.readFile(path.join(avatarsDir(), name));
      member.avatar = dataUrlOfFile(name, bytes);
    } catch { /* ignore */ }
  }
  const exportedAt = new Date().toISOString();
  const backup = { format: 'mingle-backup', version: 2, exportedAt, state };
  const saved = await dialog.showSaveDialog(mainWindow || undefined, {
    defaultPath: `mingle-backup-${exportedAt.slice(0, 16).replace(/[:T]/g, '-')}.json`,
    filters: [{ name: 'Mingle 数据备份', extensions: ['json'] }],
  });
  if (saved.canceled || !saved.filePath) return false;
  await fs.writeFile(saved.filePath, JSON.stringify(backup, null, 2), 'utf8');
  return true;
}
function snapshotTimestamp(date = new Date()) {
  const pad = (value, length = 2) => String(value).padStart(length, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

/** 自动快照不复制临时文件，避免把写到一半的状态或资源一起备份。 */
function isTemporarySnapshotName(name) {
  const base = String(name || '');
  return base.startsWith('~$') || /\.(?:tmp|temp|part|partial|crdownload|download)(?:\.|$)/i.test(base);
}

async function copySnapshotDirectory(sourceDir, targetDir) {
  await fs.mkdir(targetDir, { recursive: true });
  const entries = await fs.readdir(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    if (isTemporarySnapshotName(entry.name)) continue;
    const source = path.join(sourceDir, entry.name);
    const target = path.join(targetDir, entry.name);
    if (entry.isDirectory()) await copySnapshotDirectory(source, target);
    else if (entry.isFile()) await fs.copyFile(source, target);
  }
}

/** 覆盖用户数据前先完整快照 state.json / images / avatars；失败时抛出错误以中止恢复。 */
async function createRestoreSnapshot() {
  try {
    await fs.mkdir(backupsDir(), { recursive: true });
    const stamp = snapshotTimestamp();
    let snapshotDir = path.resolve(backupsDir(), `before-restore-${stamp}`);
    for (let attempt = 2; ; attempt += 1) {
      try { await fs.mkdir(snapshotDir); break; } catch (error) {
        if (error.code !== 'EEXIST' || attempt > 100) throw error;
        snapshotDir = path.resolve(backupsDir(), `before-restore-${stamp}-${attempt}`);
      }
    }
    try {
      try {
        const stat = await fs.stat(stateFile());
        if (stat.isFile()) await fs.copyFile(stateFile(), path.join(snapshotDir, 'state.json'));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      for (const [source, name] of [[imagesDir(), 'images'], [avatarsDir(), 'avatars']]) {
        let stat;
        try { stat = await fs.stat(source); } catch (error) {
          if (error.code === 'ENOENT') continue;
          throw error;
        }
        if (stat.isDirectory()) await copySnapshotDirectory(source, path.join(snapshotDir, name));
      }
      return snapshotDir;
    } catch (error) {
      await fs.rm(snapshotDir, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  } catch (error) {
    throw new Error(`创建恢复前自动快照失败，已取消恢复：${error?.message || error}`);
  }
}

async function backupImport() {
  const result = await dialog.showOpenDialog(mainWindow || undefined, {
    properties: ['openFile'],
    filters: [{ name: 'Mingle 数据备份', extensions: ['json'] }],
  });
  if (result.canceled || !result.filePaths?.[0]) return null;
  let backup;
  try { backup = JSON.parse(await fs.readFile(result.filePaths[0], 'utf8')); }
  catch { throw new Error('备份文件不是有效的 JSON。'); }
  if (!backup || backup.format !== 'mingle-backup' || !backup.state || typeof backup.state !== 'object') throw new Error('不是 Mingle 数据备份文件。');
  const state = structuredClone(backup.state);
  if (!Array.isArray(state.sessions)) state.sessions = [];
  if (!Array.isArray(state.personas)) state.personas = [];
  if (!Array.isArray(state.images)) state.images = [];
  // 读取现有状态/写入图片之前，先完整保存当前用户数据；快照失败则不改动任何现有文件
  const snapshotDir = await createRestoreSnapshot();
  // 保留本机现有的接口密钥：备份不包含密钥
  let current = null;
  try { current = await loadState(); } catch { /* ignore */ }
  applyLocalProviderSecrets(state, current);
  // 图片：把备份里内嵌的 dataUrl 落回 images 目录
  await fs.mkdir(imagesDir(), { recursive: true });
  for (const image of state.images) {
    if (!image || typeof image !== 'object') continue;
    if (typeof image.dataUrl === 'string' && image.dataUrl.startsWith('data:image/')) {
      const parsed = parseDataUrl(image.dataUrl);
      if (parsed) {
        const name = `${safePluginSegment(image.id || crypto.randomUUID(), 'image')}.${parsed.ext}`;
        await writeFileAtomic(path.join(imagesDir(), name), parsed.bytes);
        image.file = name;
        delete image.dataUrl;
      }
    }
  }
  // 头像：dataUrl 落回 avatars 目录（同时保留 avatar 供界面显示，保存时会自动外置）
  await fs.mkdir(avatarsDir(), { recursive: true });
  for (const persona of state.personas) {
    if (!persona || typeof persona !== 'object') continue;
    if (typeof persona.avatar === 'string' && persona.avatar.startsWith('data:image/')) {
      const parsed = parseDataUrl(persona.avatar);
      if (parsed) {
        const name = `${safePluginSegment(persona.id || crypto.randomUUID(), 'persona')}.${parsed.ext}`;
        await writeFileAtomic(path.join(avatarsDir(), name), parsed.bytes);
        persona.avatarFile = name;
      }
    }
  }
  for (const { group, member } of groupAvatarMembers(state)) {
    if (typeof member.avatar !== 'string' || !member.avatar.startsWith('data:image/')) continue;
    const parsed = parseDataUrl(member.avatar);
    if (!parsed) continue;
    const name = groupAvatarFileName(group.id, member.id, parsed.ext);
    await writeFileAtomic(path.join(avatarsDir(), name), parsed.bytes);
    member.avatarFile = name;
  }
  // 写入 state.json（密钥重新加密、头像/图片外置），随后渲染层刷新即可
  await fs.mkdir(path.dirname(stateFile()), { recursive: true });
  const prepared = await protect(state, false);
  const temp = `${stateFile()}.${process.pid}.restore.tmp`;
  await fs.writeFile(temp, JSON.stringify(prepared, null, 2), 'utf8');
  await fs.rename(temp, stateFile());
  return { ok: true, snapshotDir };
}

/* ---------------- 启动清理陈旧 tmp + 滚动自动备份 ---------------- */

const AUTO_BACKUP_SCHEMA = 1;
const AUTO_BACKUP_KEEP_COUNT = 15;
const AUTO_BACKUP_LIST_LIMIT = 50;
const AUTO_BACKUP_MIN_STATE_BYTES = 100;
const AUTO_BACKUP_MAX_TOTAL_BYTES = 300 * 1024 * 1024;
const AUTO_BACKUP_MAX_IMAGE_FILES = 2000;
const AUTO_BACKUP_MAX_AVATAR_FILES = 2000;
const AUTO_BACKUP_SAVE_INTERVAL_MS = 10 * 60 * 1000;
const AUTO_BACKUP_TIMER_INTERVAL_MS = 30 * 60 * 1000;
const AUTO_BACKUP_STARTUP_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const STALE_STATE_TEMP_MAX_AGE_MS = 0;

function autoBackupsDir() { return path.join(backupsDir(), 'auto'); }

/** 自动备份目录只允许单层安全名称，拒绝路径分隔符、`..` 和用于暂存目录的前导点。 */
function safeAutoBackupId(value) {
  const id = String(value ?? '');
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(id)) return '';
  if (id === '.' || id === '..' || id.startsWith('.')) return '';
  return id;
}

function isStaleStateTempName(name) {
  const text = typeof name === 'string' ? name : '';
  if (!/^state\.json\..+\.tmp$/.test(text)) return false;
  // 当前进程正在写的 state.json.<pid>.tmp / state.json.<pid>.restore.tmp 不能删
  return !text.includes(`.${process.pid}.`);
}

/** 启动时清理上次异常退出遗留的 state.json.*.tmp；只处理 userData 根目录，失败不影响启动。 */
async function cleanupStaleStateTemps() {
  const result = { removed: 0, failed: 0 };
  let entries;
  try { entries = await fs.readdir(app.getPath('userData'), { withFileTypes: true }); }
  catch (error) {
    if (error?.code !== 'ENOENT') result.failed += 1;
    return result;
  }
  const now = Date.now();
  for (const entry of entries) {
    if (!entry.isFile() || !isStaleStateTempName(entry.name)) continue;
    const file = path.join(app.getPath('userData'), entry.name);
    try {
      const stat = await fs.stat(file);
      if (!stat.isFile()) continue;
      if (now - stat.mtimeMs < STALE_STATE_TEMP_MAX_AGE_MS) continue;
      await fs.unlink(file);
      result.removed += 1;
    } catch (error) {
      if (error?.code !== 'ENOENT') result.failed += 1;
    }
  }
  if (result.removed || result.failed) {
    try { console.log(`[auto-backup] 启动清理陈旧临时文件：删除 ${result.removed} 个，失败 ${result.failed} 个。`); } catch { /* ignore */ }
  }
  return result;
}

/**
 * 导入备份 / 恢复自动备份时保留本机接口密钥。
 * 默认仅在快照未保存 headers 时回退到本机请求头；自动备份恢复传 preferLocalHeaders=true，
 * 对当前仍存在的同一接口优先保留本机 headers（与“密钥尽量保留”一致）。
 */
function applyLocalProviderSecrets(state, currentState, { preferLocalHeaders = false } = {}) {
  const currentById = new Map();
  for (const provider of Array.isArray(currentState?.providers) ? currentState.providers : []) {
    if (!provider || typeof provider !== 'object' || !provider.id) continue;
    currentById.set(provider.id, provider);
  }
  state.providers = (Array.isArray(state.providers) ? state.providers : []).map((provider) => {
    if (!provider || typeof provider !== 'object') return provider;
    const local = currentById.get(provider.id) || {};
    const next = { ...provider };
    next.apiKey = local.apiKey || provider.apiKey || '';
    const restoredHeaders = provider.headers && typeof provider.headers === 'object' && !Array.isArray(provider.headers) ? provider.headers : null;
    const localHeaders = local.headers && typeof local.headers === 'object' && !Array.isArray(local.headers) ? local.headers : null;
    if (localHeaders && Object.keys(localHeaders).length > 0
      && (preferLocalHeaders || !restoredHeaders || Object.keys(restoredHeaders).length === 0)) {
      next.headers = { ...localHeaders };
    }
    return next;
  });
  return state;
}

function autoBackupMediaName(value) {
  if (typeof value !== 'string' || !value) return '';
  const base = path.basename(value);
  if (!base || base === '.' || base === '..' || base.includes('\0') || isTemporarySnapshotName(base)) return '';
  return base;
}

async function collectAutoBackupMediaFiles(dir, names) {
  const unique = [];
  const seen = new Set();
  for (const raw of Array.isArray(names) ? names : []) {
    const name = autoBackupMediaName(raw);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    unique.push(name);
  }
  const files = (await Promise.all(unique.map(async (name) => {
    try {
      const stat = await fs.stat(path.join(dir, name));
      return stat.isFile() ? { name, size: stat.size } : null;
    } catch { return null; }
  }))).filter(Boolean);
  return { files, bytes: files.reduce((sum, file) => sum + file.size, 0) };
}

async function copyAutoBackupMediaFiles(sourceDir, targetDir, files) {
  if (!files.length) return { copied: 0, bytes: 0 };
  await fs.mkdir(targetDir, { recursive: true });
  let copied = 0;
  let bytes = 0;
  for (const file of files) {
    try {
      await fs.copyFile(path.join(sourceDir, file.name), path.join(targetDir, file.name));
      copied += 1;
      bytes += file.size;
    } catch (error) {
      // 快照过程中源文件被清理掉（历史图片被删）时跳过该文件，不中断整份备份
      if (error?.code === 'ENOENT') continue;
      throw error;
    }
  }
  return { copied, bytes };
}

function makeAutoBackupId(date = new Date()) {
  const stamp = date.toISOString().replace(/[-:.]/g, '');
  return `auto-${stamp}-${crypto.randomBytes(3).toString('hex')}`;
}

function normalizeAutoBackupReason(reason) {
  const text = typeof reason === 'string' ? reason.trim() : '';
  return text.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'auto';
}

let autoBackupChain = Promise.resolve();
let autoBackupPending = false;
let autoBackupTimer = null;
let autoBackupQuitting = false;
let autoBackupMetaPromise = null;
let lastAutoBackupAt = 0;
let lastAutoBackupAttemptAt = 0;
let stateSaveGeneration = 0;
let autoBackupCoveredGeneration = 0;

/** 新建、恢复、删除共用一个串行队列，避免自动备份与恢复/删除互相踩文件。 */
function withAutoBackupLock(task) {
  const run = autoBackupChain.catch(() => {}).then(task);
  autoBackupChain = run.catch(() => {});
  return run;
}

async function pruneAutoBackups() {
  const root = autoBackupsDir();
  const result = { removed: 0, failed: 0 };
  let entries;
  try { entries = await fs.readdir(root, { withFileTypes: true }); } catch { return result; }
  const items = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const id = safeAutoBackupId(entry.name);
    if (!id) continue;
    const dir = path.join(root, id);
    let createdAt = 0;
    try {
      const manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8'));
      const parsed = Date.parse(manifest?.createdAt);
      if (Number.isFinite(parsed)) createdAt = parsed;
    } catch { /* ignore missing/corrupt manifest */ }
    if (!createdAt) {
      try { createdAt = (await fs.stat(dir)).mtimeMs; } catch { continue; }
    }
    items.push({ id, dir, createdAt });
  }
  items.sort((a, b) => (b.createdAt - a.createdAt) || b.id.localeCompare(a.id));
  for (const item of items.slice(AUTO_BACKUP_KEEP_COUNT)) {
    try {
      await fs.rm(item.dir, { recursive: true, force: true });
      result.removed += 1;
    } catch (error) {
      result.failed += 1;
      try { console.warn(`[auto-backup] 清理旧备份失败（${item.id}）：${error?.message || error}`); } catch { /* ignore */ }
    }
  }
  return result;
}

/**
 * 创建一份自动备份目录：backups/auto/<id>/{state.json,manifest.json,images/,avatars/}。
 * state.json 来自当前 state.json，但移除全部 providers[].apiKey（不保存明文/密文密钥）；
 * 只复制状态实际引用的图片/头像；媒体总量超过 300MB 或图片超过 2000 张时跳过 images 并在 manifest 标记。
 */
async function createAutoBackup(reason = 'auto') {
  const normalizedReason = normalizeAutoBackupReason(reason);
  return withAutoBackupLock(async () => {
    let stagingDir = '';
    try {
      const root = autoBackupsDir();
      await fs.mkdir(root, { recursive: true });
      let raw;
      try { raw = await fs.readFile(stateFile()); }
      catch (error) {
        if (error?.code === 'ENOENT') return { ok: false, skipped: true, error: '还没有可备份的状态数据。' };
        throw error;
      }
      if (raw.length < AUTO_BACKUP_MIN_STATE_BYTES) return { ok: false, skipped: true, error: '状态数据过小，已跳过自动备份。' };
      let state;
      try { state = JSON.parse(raw.toString('utf8')); }
      catch { return { ok: false, skipped: true, error: '状态文件不是有效的 JSON，已跳过自动备份。' }; }
      if (!state || typeof state !== 'object' || Array.isArray(state)) return { ok: false, skipped: true, error: '状态数据格式无效，已跳过自动备份。' };

      const backupState = structuredClone(state);
      // 与 backupExport 一致：不保存接口密钥（连加密后的密文也不写入快照），恢复时保留本机现有密钥
      if (Array.isArray(backupState.providers)) {
        backupState.providers = backupState.providers.map((provider) => {
          if (!provider || typeof provider !== 'object') return provider;
          const { apiKey, ...rest } = provider;
          return rest;
        });
      }

      // 记录本次快照覆盖到的保存序号；备份期间新发生的保存仍算“有未备份的保存”
      const coveredSaveGeneration = stateSaveGeneration;
      const stateText = JSON.stringify(backupState, null, 2);
      const stateBytes = Buffer.byteLength(stateText, 'utf8');
      const imageNames = (Array.isArray(backupState.images) ? backupState.images : []).map((image) => (image && typeof image === 'object' ? image.file : ''));
      const avatarNames = [
        ...(Array.isArray(backupState.personas) ? backupState.personas : []).map((persona) => (persona && typeof persona === 'object' ? persona.avatarFile : '')),
        ...Array.from(groupAvatarMembers(backupState)).map(({ member }) => member.avatarFile),
      ];
      const [imageInfo, avatarInfo] = await Promise.all([
        collectAutoBackupMediaFiles(imagesDir(), imageNames),
        collectAutoBackupMediaFiles(avatarsDir(), avatarNames),
      ]);

      const avatarFiles = avatarInfo.files.slice(0, AUTO_BACKUP_MAX_AVATAR_FILES);
      const avatarsTruncated = avatarInfo.files.length > avatarFiles.length;
      let imageFiles = imageInfo.files;
      let imagesSkipReason = '';
      if (imageInfo.files.length > AUTO_BACKUP_MAX_IMAGE_FILES) {
        imageFiles = [];
        imagesSkipReason = 'file-count';
      } else if (stateBytes + avatarInfo.bytes + imageInfo.bytes > AUTO_BACKUP_MAX_TOTAL_BYTES) {
        imageFiles = [];
        imagesSkipReason = 'size';
      }

      const now = new Date();
      const id = makeAutoBackupId(now);
      stagingDir = path.join(root, `.staging-${id}-${process.pid}`);
      await fs.mkdir(stagingDir, { recursive: false });
      await fs.writeFile(path.join(stagingDir, 'state.json'), stateText, 'utf8');
      const copiedImages = await copyAutoBackupMediaFiles(imagesDir(), path.join(stagingDir, 'images'), imageFiles);
      const copiedAvatars = await copyAutoBackupMediaFiles(avatarsDir(), path.join(stagingDir, 'avatars'), avatarFiles);
      const includesImages = copiedImages.copied > 0;
      const includesAvatars = copiedAvatars.copied > 0;
      const sizeBytes = stateBytes + copiedImages.bytes + copiedAvatars.bytes;
      const manifest = {
        id,
        createdAt: now.toISOString(),
        reason: normalizedReason,
        appVersion: app.getVersion(),
        sizeBytes,
        files: 1 + copiedImages.copied + copiedAvatars.copied,
        fileCounts: { images: copiedImages.copied, avatars: copiedAvatars.copied },
        includesImages,
        includesAvatars,
        imagesSkipped: Boolean(imagesSkipReason),
        imagesSkipReason,
        avatarsTruncated,
        schema: AUTO_BACKUP_SCHEMA,
      };
      await fs.writeFile(path.join(stagingDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
      const finalDir = path.join(root, id);
      await fs.rename(stagingDir, finalDir);
      stagingDir = '';
      await pruneAutoBackups();
      lastAutoBackupAt = Math.max(lastAutoBackupAt, now.getTime());
      autoBackupCoveredGeneration = Math.max(autoBackupCoveredGeneration, coveredSaveGeneration);
      return { ok: true, id, createdAt: manifest.createdAt, manifest };
    } catch (error) {
      if (stagingDir) { try { await fs.rm(stagingDir, { recursive: true, force: true }); } catch { /* ignore */ } }
      const message = error?.message || String(error);
      try { console.warn(`[auto-backup] 创建自动备份失败（${normalizedReason}）：${message}`); } catch { /* ignore */ }
      return { ok: false, error: message };
    }
  });
}

/** 读取自动备份列表（最多读 50 个目录；cap 以目录名倒序截取，损坏 manifest 容错为 valid:false）。 */
async function listAutoBackups() {
  const root = autoBackupsDir();
  let entries;
  try { entries = await fs.readdir(root, { withFileTypes: true }); } catch { return []; }
  const ids = entries
    .filter((entry) => entry.isDirectory() && safeAutoBackupId(entry.name) === entry.name)
    .map((entry) => entry.name)
    .sort((a, b) => b.localeCompare(a))
    .slice(0, AUTO_BACKUP_LIST_LIMIT);
  const items = [];
  for (const id of ids) {
    const dir = path.join(root, id);
    let dirStat;
    try { dirStat = await fs.stat(dir); } catch { continue; }
    if (!dirStat.isDirectory()) continue;
    let manifest = null;
    let manifestOk = false;
    try {
      const parsed = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        && typeof parsed.id === 'string'
        && typeof parsed.createdAt === 'string' && Number.isFinite(Date.parse(parsed.createdAt))
        && typeof parsed.reason === 'string'
        && parsed.schema === AUTO_BACKUP_SCHEMA) {
        manifest = parsed;
        manifestOk = true;
      }
    } catch { /* ignore missing/corrupt manifest */ }
    let hasState = false;
    try {
      const stateStat = await fs.stat(path.join(dir, 'state.json'));
      hasState = stateStat.isFile() && stateStat.size > 0;
    } catch { /* ignore */ }
    items.push({
      id,
      createdAt: manifestOk ? manifest.createdAt : new Date(dirStat.mtimeMs).toISOString(),
      reason: manifestOk ? manifest.reason : 'unknown',
      appVersion: manifestOk && typeof manifest.appVersion === 'string' ? manifest.appVersion : '',
      sizeBytes: manifestOk && Number.isFinite(Number(manifest.sizeBytes)) ? Math.max(0, Number(manifest.sizeBytes)) : 0,
      includesImages: Boolean(manifestOk && manifest.includesImages === true),
      includesAvatars: Boolean(manifestOk && manifest.includesAvatars === true),
      hasState,
      valid: Boolean(manifestOk && hasState),
    });
  }
  items.sort((a, b) => (Date.parse(b.createdAt) - Date.parse(a.createdAt)) || b.id.localeCompare(a.id));
  return items;
}

/** 恢复自动备份：保留本机接口密钥、恢复前创建完整回滚快照、覆盖同名媒体但不删除当前多余文件。 */
async function restoreAutoBackup(id) {
  const safeId = safeAutoBackupId(id);
  if (!safeId) return { ok: false, error: '自动备份 ID 无效。' };
  return withAutoBackupLock(async () => {
    try {
      const root = autoBackupsDir();
      const rootResolved = path.resolve(root);
      const backupDir = path.resolve(rootResolved, safeId);
      if (path.dirname(backupDir) !== rootResolved || backupDir === rootResolved) return { ok: false, error: '自动备份路径无效。' };
      let backupStat;
      try { backupStat = await fs.lstat(backupDir); } catch { return { ok: false, error: '自动备份不存在或已被删除。' }; }
      if (!backupStat.isDirectory() || backupStat.isSymbolicLink()) return { ok: false, error: '自动备份不存在或已被删除。' };
      const realRoot = await fs.realpath(rootResolved);
      const realBackup = await fs.realpath(backupDir);
      if (realBackup === realRoot || !realBackup.startsWith(realRoot + path.sep)) return { ok: false, error: '自动备份路径无效。' };

      let manifest;
      try { manifest = JSON.parse(await fs.readFile(path.join(backupDir, 'manifest.json'), 'utf8')); }
      catch { return { ok: false, error: '自动备份清单缺失或已损坏，无法恢复。' }; }
      if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || manifest.schema !== AUTO_BACKUP_SCHEMA) {
        return { ok: false, error: '自动备份清单无效或格式版本不受支持，无法恢复。' };
      }
      let state;
      try { state = JSON.parse(await fs.readFile(path.join(backupDir, 'state.json'), 'utf8')); }
      catch { return { ok: false, error: '自动备份缺少状态文件或状态文件已损坏，无法恢复。' }; }
      if (!state || typeof state !== 'object' || Array.isArray(state)) return { ok: false, error: '自动备份的状态文件无效，无法恢复。' };
      state = structuredClone(state);
      if (!Array.isArray(state.sessions)) state.sessions = [];
      if (!Array.isArray(state.personas)) state.personas = [];
      if (!Array.isArray(state.images)) state.images = [];

      // 先完整快照当前数据；快照失败会抛错并中止恢复
      const snapshotDir = await createRestoreSnapshot();

      // 保留本机现有接口密钥与同一接口的自定义请求头（快照里新增的接口沿用快照配置）
      let current = null;
      try { current = await loadState(); } catch { /* ignore */ }
      applyLocalProviderSecrets(state, current, { preferLocalHeaders: true });

      // 覆盖同名图片/头像，不删除当前目录中的其他文件
      for (const [sourceName, targetDir] of [['images', imagesDir()], ['avatars', avatarsDir()]]) {
        const sourceDir = path.join(backupDir, sourceName);
        let mediaStat;
        try { mediaStat = await fs.lstat(sourceDir); }
        catch (error) {
          if (error?.code === 'ENOENT') continue;
          throw error;
        }
        if (!mediaStat.isDirectory() || mediaStat.isSymbolicLink()) continue;
        await copySnapshotDirectory(sourceDir, targetDir);
      }

      // 原子写回 state.json（密钥重新加密、任何内嵌媒体重新外置）
      await fs.mkdir(path.dirname(stateFile()), { recursive: true });
      const prepared = await protect(state, false);
      const temp = `${stateFile()}.${process.pid}.restore.tmp`;
      try {
        await fs.writeFile(temp, JSON.stringify(prepared, null, 2), 'utf8');
        await fs.rename(temp, stateFile());
      } catch (error) {
        try { await fs.rm(temp, { force: true }); } catch { /* ignore */ }
        throw error;
      }
      return { ok: true, snapshotDir, restoredFrom: safeId };
    } catch (error) {
      const message = error?.message || String(error);
      try { console.warn(`[auto-backup] 恢复自动备份失败（${safeId}）：${message}`); } catch { /* ignore */ }
      return { ok: false, error: message };
    }
  });
}

async function deleteAutoBackup(id) {
  const safeId = safeAutoBackupId(id);
  if (!safeId) return { ok: false, error: '自动备份 ID 无效。' };
  return withAutoBackupLock(async () => {
    try {
      const root = autoBackupsDir();
      const rootResolved = path.resolve(root);
      const target = path.resolve(rootResolved, safeId);
      if (path.dirname(target) !== rootResolved || target === rootResolved) return { ok: false, error: '自动备份路径无效。' };
      let stat;
      try { stat = await fs.lstat(target); } catch { return { ok: false, error: '自动备份不存在或已被删除。' }; }
      if (!stat.isDirectory() || stat.isSymbolicLink()) return { ok: false, error: '自动备份不存在或已被删除。' };
      const realRoot = await fs.realpath(rootResolved);
      const realTarget = await fs.realpath(target);
      if (realTarget === realRoot || !realTarget.startsWith(realRoot + path.sep)) return { ok: false, error: '自动备份路径无效。' };
      await fs.rm(target, { recursive: true, force: false });
      return { ok: true };
    } catch (error) {
      const message = error?.message || String(error);
      try { console.warn(`[auto-backup] 删除自动备份失败（${safeId}）：${message}`); } catch { /* ignore */ }
      return { ok: false, error: message };
    }
  });
}

function ensureAutoBackupMeta() {
  if (!autoBackupMetaPromise) {
    autoBackupMetaPromise = (async () => {
      try {
        const backups = await listAutoBackups();
        for (const item of backups) {
          if (!item.valid) continue;
          const createdAt = Date.parse(item.createdAt);
          if (Number.isFinite(createdAt)) lastAutoBackupAt = Math.max(lastAutoBackupAt, createdAt);
        }
      } catch { /* ignore */ }
    })();
  }
  return autoBackupMetaPromise;
}

/** 后台自动备份调度：串行队列 + 节流 + 防重入；不阻塞 IPC 返回，也不阻止退出。 */
async function scheduleAutoBackupIfDue(reason, { minIntervalMs = 0, requireSave = false } = {}) {
  try {
    if (autoBackupQuitting) return null;
    await ensureAutoBackupMeta();
    if (autoBackupQuitting || autoBackupPending) return null;
    const now = Date.now();
    const lastActivity = Math.max(lastAutoBackupAt, lastAutoBackupAttemptAt);
    if (minIntervalMs > 0 && lastActivity > 0 && now - lastActivity < minIntervalMs) return null;
    if (requireSave && stateSaveGeneration <= autoBackupCoveredGeneration) return null;
    autoBackupPending = true;
    lastAutoBackupAttemptAt = now;
    try {
      const result = await createAutoBackup(reason);
      if (result?.ok) {
        const createdAt = Date.parse(result.createdAt || '');
        if (Number.isFinite(createdAt)) lastAutoBackupAt = Math.max(lastAutoBackupAt, createdAt);
      } else if (!result?.skipped) {
        try { console.warn(`[auto-backup] 后台自动备份未完成（${reason}）：${result?.error || '未知错误'}`); } catch { /* ignore */ }
      }
      return result;
    } finally {
      autoBackupPending = false;
    }
  } catch (error) {
    try { console.warn(`[auto-backup] 后台自动备份异常（${reason}）：${error?.message || error}`); } catch { /* ignore */ }
    return { ok: false, error: error?.message || String(error) };
  }
}

/** state:save 成功后调用；只更新计数并投递后台任务，绝不等待备份完成。 */
function noteStateSavedForAutoBackup() {
  stateSaveGeneration += 1;
  if (autoBackupQuitting) return;
  void scheduleAutoBackupIfDue('save', { minIntervalMs: AUTO_BACKUP_SAVE_INTERVAL_MS, requireSave: true });
}

function startAutoBackupTimer() {
  if (autoBackupTimer) return;
  autoBackupTimer = setInterval(() => {
    void scheduleAutoBackupIfDue('auto', { minIntervalMs: AUTO_BACKUP_TIMER_INTERVAL_MS, requireSave: true });
  }, AUTO_BACKUP_TIMER_INTERVAL_MS);
  try { autoBackupTimer.unref?.(); } catch { /* ignore */ }
}

async function initAutoBackupScheduler() {
  if (autoBackupQuitting) return;
  await ensureAutoBackupMeta();
  if (autoBackupQuitting) return;
  startAutoBackupTimer();
  const now = Date.now();
  if (!lastAutoBackupAt || now - lastAutoBackupAt >= AUTO_BACKUP_STARTUP_MAX_AGE_MS) {
    void scheduleAutoBackupIfDue('startup', { minIntervalMs: 0, requireSave: false });
  }
}

/** 群成员头像文件名：group-<群id>-<成员id>.<ext>，只保留安全字符，避免路径穿越。 */
function groupAvatarFileName(groupId, memberId, ext) {
  const g = String(groupId || 'group').replace(/[^a-zA-Z0-9_-]/g, '') || 'group';
  const m = String(memberId || 'member').replace(/[^a-zA-Z0-9_-]/g, '') || 'member';
  return `group-${g}-${m}.${ext || 'png'}`;
}

/** 遍历所有群成员头像（群聊小手机：小手机里每个成员可以有自己的头像）。 */
function* groupAvatarMembers(state) {
  const groups = Array.isArray(state?.groupChats) ? state.groupChats : [];
  for (const group of groups) {
    if (!group || typeof group !== 'object') continue;
    const members = Array.isArray(group.members) ? group.members : [];
    for (const member of members) {
      if (!member || typeof member !== 'object') continue;
      yield { group, member };
    }
  }
}

/** 保存时把角色/群成员头像 base64 落到 userData/avatars 文件里，state.json 只留文件名。 */
async function externalizeAvatars(state) {
  const personas = Array.isArray(state.personas) ? state.personas : [];
  const hasGroupMembers = Array.from(groupAvatarMembers(state)).length > 0;
  if (!personas.length && !hasGroupMembers) return;
  let ensured = false;
  const ensureDir = async () => {
    if (ensured) return;
    await fs.mkdir(avatarsDir(), { recursive: true });
    ensured = true;
  };
  for (const persona of personas) {
    if (!persona || typeof persona !== 'object') continue;
    if (persona.avatarFile) { delete persona.avatar; continue; }
    const match = typeof persona.avatar === 'string' ? persona.avatar.match(/^data:image\/([a-zA-Z0-9.+-]+);base64,(.+)$/) : null;
    if (!match) continue;
    await ensureDir();
    const ext = match[1] === 'jpeg' ? 'jpg' : (match[1].replace(/[^a-z0-9]/gi, '') || 'png');
    const name = `${String(persona.id || crypto.randomUUID()).replace(/[^a-zA-Z0-9_-]/g, '')}.${ext}`;
    await writeFileAtomic(path.join(avatarsDir(), name), Buffer.from(match[2], 'base64'));
    persona.avatarFile = name;
    delete persona.avatar;
  }
  for (const { group, member } of groupAvatarMembers(state)) {
    if (member.avatarFile) { delete member.avatar; continue; }
    const match = typeof member.avatar === 'string' ? member.avatar.match(/^data:image\/([a-zA-Z0-9.+-]+);base64,(.+)$/) : null;
    if (!match) continue;
    await ensureDir();
    const ext = match[1] === 'jpeg' ? 'jpg' : (match[1].replace(/[^a-z0-9]/gi, '') || 'png');
    const name = groupAvatarFileName(group.id, member.id, ext);
    await writeFileAtomic(path.join(avatarsDir(), name), Buffer.from(match[2], 'base64'));
    member.avatarFile = name;
    delete member.avatar;
  }
}

/** 读取时把头像文件还原成 dataUrl，界面与角色卡导出照常使用 persona.avatar / member.avatar。 */
async function hydrateAvatars(state) {
  const hydrate = async (owner) => {
    if (!owner || typeof owner !== 'object' || !owner.avatarFile || owner.avatar) return;
    try {
      const name = path.basename(owner.avatarFile);
      const ext = path.extname(name).toLowerCase();
      const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
      const bytes = await fs.readFile(path.join(avatarsDir(), name));
      owner.avatar = `data:${mime};base64,${bytes.toString('base64')}`;
    } catch { owner.avatar = ''; }
  };
  for (const persona of state.personas || []) await hydrate(persona);
  for (const { member } of groupAvatarMembers(state)) await hydrate(member);
}

/** 原子写文件：先写同目录临时文件再替换，避免界面通过协议读取到写了一半的图片（表现为只显示图片上半截）。 */
async function writeFileAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const temp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`);
  try {
    await fs.writeFile(temp, data);
    try {
      await fs.rename(temp, filePath);
    } catch (error) {
      if (error && (error.code === 'EEXIST' || error.code === 'EPERM')) {
        await fs.rm(filePath, { force: true });
        await fs.rename(temp, filePath);
      } else {
        throw error;
      }
    }
  } catch (error) {
    try { await fs.rm(temp, { force: true }); } catch { /* ignore */ }
    throw error;
  }
}

/** 保存时把图片 base64 落到 userData/images 文件里，state.json 只留文件名，避免状态文件越滚越大。 */
async function externalizeImages(state) {
  const images = Array.isArray(state.images) ? state.images : [];
  if (!images.length) return;
  for (const image of images) {
    if (!image || typeof image !== 'object') continue;
    if (image.file) { delete image.dataUrl; continue; }
    const match = typeof image.dataUrl === 'string' ? image.dataUrl.match(/^data:image\/([a-zA-Z0-9.+-]+);base64,(.+)$/) : null;
    if (!match) continue;
    const ext = match[1] === 'jpeg' ? 'jpg' : (match[1].replace(/[^a-z0-9]/gi, '') || 'png');
    const name = `${String(image.id || crypto.randomUUID()).replace(/[^a-zA-Z0-9_-]/g, '')}.${ext}`;
    await writeFileAtomic(path.join(imagesDir(), name), Buffer.from(match[2], 'base64'));
    image.file = name;
    delete image.dataUrl;
  }
}

const SPECIAL_BASE_KINDS = new Set(['gemini', 'gemini-image', 'ollama', 'comfyui', 'sd-webui', 'nai']);
/** 接口地址没有写路径时自动补 /v1（Gemini / ComfyUI / SD WebUI / NovelAI / Ollama 等专用接口除外）。 */
function normalizeProviderBaseUrl(baseUrl, kind = '') {
  const raw = String(baseUrl ?? '').trim();
  if (!raw) return '';
  if (SPECIAL_BASE_KINDS.has(String(kind).toLowerCase())) return raw.replace(/\/+$/, '');
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol)) return raw.replace(/\/+$/, '');
    const path = url.pathname.replace(/\/+$/, '');
    if (!path) url.pathname = '/v1';
    return url.toString().replace(/\/+$/, '');
  } catch { return raw.replace(/\/+$/, ''); }
}

async function protect(state, decrypt) {
  const next = structuredClone(state || {});
  next.providers = await Promise.all((next.providers || []).map(async (provider) => {
    const item = { ...provider };
    if (item.baseUrl) item.baseUrl = normalizeProviderBaseUrl(item.baseUrl, item.kind);
    if (decrypt && item.apiKey?.startsWith('enc:')) {
      try { item.apiKey = (await safeStorage.decryptStringAsync(Buffer.from(item.apiKey.slice(4), 'base64'))).result; } catch { item.apiKey = ''; }
    } else if (!decrypt && item.apiKey) {
      if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error('Windows 安全存储暂不可用，密钥没有保存。');
      item.apiKey = `enc:${(await safeStorage.encryptStringAsync(item.apiKey)).toString('base64')}`;
    }
    return item;
  }));
  if (decrypt) await hydrateAvatars(next);
  else { await externalizeImages(next); await externalizeAvatars(next); }
  return next;
}

async function loadState() {
  try {
    return await protect(JSON.parse(await fs.readFile(stateFile(), 'utf8')), true);
  } catch (error) {
    if (error.code === 'ENOENT') return { providers: [], personas: [], sessions: [], images: [], settings: {} };
    // 状态文件损坏时先备份，避免后续自动保存把原文件覆盖
    try {
      const backup = `${stateFile()}.corrupt-${Date.now()}.bak`;
      await fs.rename(stateFile(), backup);
      error.message = `${error.message}（损坏的原文件已备份为 ${path.basename(backup)}）`;
    } catch { /* ignore */ }
    throw error;
  }
}

function endpoint(base, route) {
  const url = new URL(base);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('接口地址必须使用 HTTP 或 HTTPS。');
  const rawRoute = String(route || '');
  if (/^https?:\/\//i.test(rawRoute)) return rawRoute;
  const basePath = url.pathname.replace(/\/+$/, '');
  const qIndex = rawRoute.indexOf('?');
  const routePath = qIndex >= 0 ? rawRoute.slice(0, qIndex) : rawRoute;
  const query = qIndex >= 0 ? rawRoute.slice(qIndex) : '';
  const baseSegs = basePath.split('/').filter(Boolean);
  let routeSegs = routePath.split('/').filter(Boolean);
  // 防止接口地址里已经带了 /v1、/v1beta、/api 等前缀时，与请求路径重复拼接
  for (let k = Math.min(baseSegs.length, routeSegs.length); k > 0; k -= 1) {
    if (baseSegs.slice(-k).join('/').toLowerCase() === routeSegs.slice(0, k).join('/').toLowerCase()) {
      routeSegs = routeSegs.slice(k);
      break;
    }
  }
  const joined = routeSegs.join('/');
  return `${url.origin}${basePath}${joined ? `/${joined}` : ''}${query}`;
}

function headers(provider, kind = '') {
  const result = { 'Content-Type': 'application/json', ...(provider.headers || {}) };
  if (provider.apiKey) {
    if (kind === 'anthropic') { result['x-api-key'] = provider.apiKey; result['anthropic-version'] = result['anthropic-version'] || '2023-06-01'; }
    else if (kind === 'gemini' || kind === 'gemini-image') result['x-goog-api-key'] = provider.apiKey;
    else result.Authorization = `Bearer ${provider.apiKey}`;
  }
  return result;
}

const STREAM_IDLE_TIMEOUT_MS = 120000;
function cancelledError() { const error = new Error('已取消。'); error.cancelled = true; return error; }

/** 识别上游限流错误（HTTP 429 / SSE 错误消息 / 中转返回 429 文本）。 */
function isRateLimitError(error) {
  const text = String(error?.message || error || '');
  return /(?:^|\D)429(?:\D|$)|too many requests|rate.?limit/i.test(text);
}

/** 把 429 限流转成用户能看懂的中文提示，并保留简短上游信息方便排查。 */
function describeRateLimit(raw, { retried = false } = {}) {
  const source = String(raw || '').trim();
  const retryMatch = source.match(/retry[-_\s]?after[：:\s]+(\d+)/i);
  const waitHint = retryMatch ? `，上游建议等待约 ${retryMatch[1]} 秒` : '';
  const retryNote = retried ? '已自动重试仍未成功，' : '';
  const rawNote = source ? `（上游信息：${source.slice(0, 200)}）` : '';
  return `请求过于频繁（429 限流）：${retryNote}上游接口暂时限制了请求频率${waitHint}，请稍后再点“重试这条请求”，或检查接口额度/并发限制，也可临时切换模型或接口。${rawNote}`;
}

function formatChatError(error) {
  const raw = String(error?.message || error || '');
  if (isRateLimitError(raw)) return describeRateLimit(raw, { retried: Boolean(error?.retried) });
  return raw;
}

/** 可被聊天取消信号打断的等待，用于 429 自动重试退避。 */
function delayWithSignal(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(cancelledError()); return; }
    const onAbort = () => { clearTimeout(timer); reject(cancelledError()); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function request(url, init = {}, timeoutMs = 180000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const external = init.signal;
  const forward = () => controller.abort();
  if (external) { if (external.aborted) controller.abort(); else external.addEventListener('abort', forward, { once: true }); }
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const text = await response.text();
    let body;
    try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
    if (!response.ok) {
      let detail = body?.error?.message || body?.message || text || response.statusText;
      // ComfyUI /prompt 校验失败时，具体错误在 node_errors 里；拼进错误信息方便定位节点/字段
      if (body?.node_errors && typeof body.node_errors === 'object' && !Array.isArray(body.node_errors)) {
        const parts = Object.entries(body.node_errors).slice(0, 8).map(([nodeId, info]) => {
          const cls = info?.class_type || info?.type || '';
          const items = Array.isArray(info?.errors) ? info.errors.slice(0, 4).map((item) => `${item?.message || ''}${item?.details ? `（${item.details}）` : ''}`).filter(Boolean) : [];
          return `节点 ${nodeId}${cls ? `（${cls}）` : ''}${items.length ? `：${items.join('；')}` : ''}`;
        }).filter(Boolean);
        if (parts.length) detail = `${detail}；${parts.join(' | ')}`;
      }
      if (response.status === 429) throw new Error(describeRateLimit(detail, { retried: false }));
      throw new Error(`${response.status}: ${String(detail).slice(0, 1200)}`);
    }
    return body;
  } catch (error) {
    if (external?.aborted) throw cancelledError();
    if (error?.name === 'AbortError') throw new Error('请求超时。');
    if (error?.cause?.code === 'ECONNREFUSED' || error?.code === 'ECONNREFUSED') throw new Error('无法连接服务（连接被拒绝），请确认服务已经启动。');
    throw error;
  } finally { clearTimeout(timer); if (external) external.removeEventListener('abort', forward); }
}

/* ---------------- 模型列表 ---------------- */

async function listModels(provider) {
  if (!provider?.baseUrl) throw new Error('请先填写接口地址。');
  const kind = provider.kind || 'openai';
  const hdrs = headers(provider, kind);
  if (kind === 'ollama') {
    const body = await request(endpoint(provider.baseUrl, provider.modelsPath || '/api/tags'), { headers: hdrs }, 30000);
    return (body.models || []).map((item) => item.name).filter(Boolean);
  }
  if (kind === 'nai') return NAI_MODELS;
  if (kind === 'gemini' || kind === 'gemini-image') {
    const body = await request(endpoint(provider.baseUrl, provider.modelsPath || '/v1beta/models'), { headers: hdrs }, 30000);
    return (body.models || []).map((item) => String(item.name || '').replace(/^models\//, '')).filter(Boolean);
  }
  const body = await request(endpoint(provider.baseUrl, provider.modelsPath || '/v1/models'), { headers: hdrs }, 30000);
  return (body.data || body.models || []).map((item) => item.id || item.name).filter(Boolean);
}

/* ---------------- 聊天 ---------------- */

function textOfContent(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map((part) => (typeof part === 'string' ? part : part?.text || part?.content || '')).join('');
  return value == null ? '' : String(value);
}

function normalizeAnthropicMessages(system, messages) {
  const source = messages.filter((m) => m && (m.role === 'user' || m.role === 'assistant')).map((m) => ({ role: m.role, content: textOfContent(m.content) }));
  let systemText = system || '';
  // Anthropic 要求消息从 user 开始；开场白/示例以 assistant 开头时并入系统提示词，避免 400
  while (source.length && source[0].role === 'assistant') {
    const lead = source.shift();
    if (lead.content.trim()) systemText = [systemText, `以下是助手先前的发言（保持连续性）：\n${lead.content}`].filter(Boolean).join('\n\n');
  }
  const merged = [];
  for (const item of source) {
    const last = merged[merged.length - 1];
    if (last && last.role === item.role) last.content = [last.content, item.content].filter(Boolean).join('\n\n');
    else merged.push({ ...item });
  }
  if (!merged.length) merged.push({ role: 'user', content: '你好。' });
  return { systemText, messages: merged };
}

function buildChatBody(provider, messages, options, stream) {
  const kind = provider.kind || 'openai';
  const model = options.model || provider.model;
  const temperature = Number(options.temperature ?? 0.7);
  const maxTokens = Number(options.maxTokens) || 2048;
  if (!provider.baseUrl) throw new Error('请先填写接口地址。');
  if (!model) throw new Error('请先填写模型名称。');

  if (kind === 'anthropic') {
    const system = messages.filter((m) => m.role === 'system').map((m) => textOfContent(m.content)).join('\n\n');
    const normalized = normalizeAnthropicMessages(system, messages.filter((m) => m.role !== 'system'));
    return {
      url: endpoint(provider.baseUrl, provider.chatPath || '/v1/messages'),
      headers: headers(provider, kind),
      body: { model, max_tokens: maxTokens, temperature, system: normalized.systemText, messages: normalized.messages, ...(stream ? { stream: true } : {}) },
    };
  }
  if (kind === 'gemini') {
    const system = messages.filter((m) => m.role === 'system').map((m) => textOfContent(m.content)).join('\n\n');
    const contents = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: textOfContent(m.content) }] }));
    const route = provider.chatPath || (stream ? `/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse` : `/v1beta/models/${encodeURIComponent(model)}:generateContent`);
    return {
      url: endpoint(provider.baseUrl, route),
      headers: headers(provider, kind),
      body: { ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}), contents, generationConfig: { maxOutputTokens: maxTokens, temperature } },
    };
  }
  const ollama = kind === 'ollama';
  const route = provider.chatPath || (ollama ? '/api/chat' : '/v1/chat/completions');
  const body = ollama
    ? { model, messages, stream: Boolean(stream), options: { temperature, num_predict: maxTokens } }
    : { model, messages, stream: Boolean(stream), temperature, max_tokens: maxTokens, ...(provider.requestBody || {}) };
  return { url: endpoint(provider.baseUrl, route), headers: headers(provider, kind), body };
}

function textOfReasoning(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map((part) => (typeof part === 'string' ? part : part?.thinking || part?.text || part?.content || '')).join('');
  if (value && typeof value === 'object') return typeof value.thinking === 'string' ? value.thinking : (typeof value.text === 'string' ? value.text : '');
  return '';
}

function firstReasoning(...values) {
  for (const value of values) {
    const text = textOfReasoning(value);
    if (text) return text;
  }
  return '';
}

function geminiParts(value) {
  const parts = value?.candidates?.[0]?.content?.parts;
  return Array.isArray(parts) ? parts : [];
}

function extractDelta(kind, json) {
  if (kind === 'anthropic') {
    if (json.type === 'content_block_delta' && json.delta?.type === 'text_delta') return json.delta.text || '';
    return '';
  }
  if (kind === 'gemini') {
    return geminiParts(json).filter((part) => part?.thought !== true).map((part) => part?.text || '').join('');
  }
  if (kind === 'ollama') return json.message?.content || json.response || '';
  return textOfContent(json.choices?.[0]?.delta?.content ?? json.choices?.[0]?.message?.content ?? '');
}

function extractReasoningDelta(kind, json) {
  if (kind === 'anthropic') {
    if (json.type === 'content_block_delta') {
      const delta = json.delta || {};
      if (delta.type === 'text_delta') return '';
      return firstReasoning(delta.thinking, delta.reasoning, delta.type === 'thinking_delta' ? delta.text : '');
    }
    if (json.type === 'content_block_start') {
      const block = json.content_block || {};
      if (block.type === 'thinking') return firstReasoning(block.thinking, block.text, block.reasoning);
      return '';
    }
    return '';
  }
  if (kind === 'gemini') {
    return geminiParts(json).filter((part) => part?.thought === true).map((part) => part?.text || '').join('');
  }
  if (kind === 'ollama') return firstReasoning(json.message?.thinking, json.message?.reasoning, json.thinking, json.reasoning);
  const choice = json.choices?.[0] || {};
  const delta = choice.delta || choice.message || {};
  return firstReasoning(delta.reasoning_content, delta.reasoning, delta.reasoning_text, choice.reasoning_content, choice.reasoning, json.reasoning_content, json.reasoning);
}

function extractFinishReason(kind, json) {
  let value = '';
  if (kind === 'anthropic') value = json.delta?.stop_reason || json.stop_reason || json.message?.stop_reason || '';
  else if (kind === 'gemini') value = json.candidates?.[0]?.finishReason || '';
  else if (kind === 'ollama') value = json.done_reason || (json.done === true ? 'stop' : '');
  else value = json.choices?.[0]?.finish_reason || '';
  return typeof value === 'string' ? value : '';
}

function extractFull(kind, body) {
  if (kind === 'anthropic') return body.content?.filter((part) => part?.type === 'text').map((part) => part.text).join('') || '';
  if (kind === 'gemini') return geminiParts(body).filter((part) => part?.thought !== true).map((part) => part?.text || '').join('') || '';
  if (kind === 'ollama') return body.message?.content || body.response || '';
  return textOfContent(body.choices?.[0]?.message?.content) || textOfContent(body.output_text);
}

/**
 * T39：尽量从 provider 返回体/SSE 分片里读取真实 usage（不额外改请求参数，避免第三方接口拒收）。
 * 支持：OpenAI 兼容 usage / input_tokens / output_tokens、Anthropic usage、Gemini usageMetadata、
 * Ollama prompt_eval_count / eval_count；拿不到返回 null，由调用方标“按字符估算”。
 * 返回统一形状：{ prompt_tokens?, completion_tokens?, total_tokens?, total_cost? }。
 */
function readProviderUsage(kind, json) {
  if (!json || typeof json !== 'object') return null;
  const out = {};
  const setNum = (key, value) => {
    const num = Number(value);
    if (Number.isFinite(num) && num >= 0) out[key] = Math.round(num);
  };
  if (kind === 'anthropic') {
    const usage = json.usage || json.message?.usage;
    if (usage && typeof usage === 'object') {
      if (usage.input_tokens !== undefined) setNum('prompt_tokens', usage.input_tokens);
      if (usage.output_tokens !== undefined) setNum('completion_tokens', usage.output_tokens);
      if (usage.total_tokens !== undefined) setNum('total_tokens', usage.total_tokens);
    }
  } else if (kind === 'gemini') {
    const usage = json.usageMetadata;
    if (usage && typeof usage === 'object') {
      if (usage.promptTokenCount !== undefined) setNum('prompt_tokens', usage.promptTokenCount);
      if (usage.candidatesTokenCount !== undefined) setNum('completion_tokens', usage.candidatesTokenCount);
      else if (usage.totalTokenCount !== undefined && usage.promptTokenCount !== undefined) {
        setNum('completion_tokens', Number(usage.totalTokenCount) - Number(usage.promptTokenCount));
      }
      if (usage.totalTokenCount !== undefined) setNum('total_tokens', usage.totalTokenCount);
    }
  } else if (kind === 'ollama') {
    if (json.prompt_eval_count !== undefined) setNum('prompt_tokens', json.prompt_eval_count);
    if (json.eval_count !== undefined) setNum('completion_tokens', json.eval_count);
  } else {
    const usage = json.usage && typeof json.usage === 'object' ? json.usage : (
      json.prompt_tokens !== undefined || json.completion_tokens !== undefined || json.total_tokens !== undefined ? json : null
    );
    if (usage) {
      if (usage.prompt_tokens !== undefined) setNum('prompt_tokens', usage.prompt_tokens);
      else if (usage.input_tokens !== undefined) setNum('prompt_tokens', usage.input_tokens);
      if (usage.completion_tokens !== undefined) setNum('completion_tokens', usage.completion_tokens);
      else if (usage.output_tokens !== undefined) setNum('completion_tokens', usage.output_tokens);
      if (usage.total_tokens !== undefined) setNum('total_tokens', usage.total_tokens);
      const costRaw = usage.total_cost ?? usage.cost;
      if (costRaw !== undefined) {
        const num = Number(costRaw);
        if (Number.isFinite(num) && num >= 0) out.total_cost = num;
      }
    }
  }
  return Object.keys(out).length ? out : null;
}

function mergeProviderUsage(current, next) {
  if (!next) return current;
  const merged = current && typeof current === 'object' ? { ...current } : {};
  for (const [key, value] of Object.entries(next)) {
    if (value !== undefined && value !== null) merged[key] = value;
  }
  return Object.keys(merged).length ? merged : null;
}

function extractFullReasoning(kind, body) {
  if (kind === 'anthropic') {
    return (Array.isArray(body.content) ? body.content : [])
      .filter((part) => part?.type === 'thinking')
      .map((part) => firstReasoning(part.thinking, part.text, part.reasoning))
      .join('');
  }
  if (kind === 'gemini') {
    return geminiParts(body).filter((part) => part?.thought === true).map((part) => part?.text || '').join('');
  }
  if (kind === 'ollama') return firstReasoning(body.message?.thinking, body.message?.reasoning, body.thinking, body.reasoning);
  const choice = body.choices?.[0] || {};
  const message = choice.message || {};
  return firstReasoning(message.reasoning_content, message.reasoning, message.reasoning_text, choice.reasoning_content, choice.reasoning, body.reasoning_content, body.reasoning);
}

async function readResponseText(response, onData) {
  if (!response.body) return response.text();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (onData) onData();
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  return text;
}

/** 聊天流请求：遇到 429 限流且尚未输出任何内容时，自动退避重试最多 2 次。 */
async function streamChatWithRetry(provider, messages, options = {}, onDelta, signal) {
  let emitted = false;
  const wrappedDelta = (delta, reasoningDelta) => {
    if (delta || reasoningDelta) emitted = true;
    if (onDelta) onDelta(delta, reasoningDelta);
  };
  for (let attempt = 0; attempt <= 2; attempt += 1) {
    try {
      return await streamChat(provider, messages, options, wrappedDelta, signal);
    } catch (error) {
      const canRetry = !emitted && !signal?.aborted && !error?.cancelled && isRateLimitError(error) && attempt < 2;
      if (!canRetry) {
        const finalError = isRateLimitError(error) && attempt > 0
          ? Object.assign(new Error(error?.message || String(error)), { retried: true })
          : error;
        throw finalError;
      }
      const raw = String(error?.message || '');
      const header = raw.match(/retry[-_\s]?after[：:\s]+(\d+)/i);
      const waitMs = header ? Math.min(20000, Math.max(1000, Number(header[1]) * 1000)) : 2000 * (attempt + 1);
      await delayWithSignal(waitMs, signal);
    }
  }
  throw new Error('请求过于频繁（429 限流）。');
}

async function streamChat(provider, messages, options = {}, onDelta, signal) {
  const kind = provider.kind || 'openai';
  const req = buildChatBody(provider, messages, options, true);
  const controller = new AbortController();
  let idleTimer = null;
  let timedOut = false;
  const armIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { timedOut = true; controller.abort(); }, STREAM_IDLE_TIMEOUT_MS);
  };
  const forward = () => controller.abort();
  if (signal) { if (signal.aborted) throw cancelledError(); signal.addEventListener('abort', forward, { once: true }); }
  armIdleTimer();
  let full = '';
  let reasoning = '';
  let finishReason = '';
  let providerUsage = null;
  const emitDelta = (deltaText, reasoningText) => {
    const contentPart = deltaText || '';
    const reasoningPart = reasoningText || '';
    if (!contentPart && !reasoningPart) return;
    if (contentPart) full += contentPart;
    if (reasoningPart) reasoning += reasoningPart;
    onDelta(contentPart, reasoningPart);
  };
  try {
    const response = await fetch(req.url, { method: 'POST', headers: req.headers, body: JSON.stringify(req.body), signal: controller.signal });
    armIdleTimer();
    if (!response.ok) {
      const text = await readResponseText(response, armIdleTimer);
      let message = text || response.statusText;
      try { const parsed = JSON.parse(text); message = parsed?.error?.message || parsed?.message || text; } catch { /* keep raw */ }
      throw new Error(`${response.status}: ${message}`);
    }
    const contentType = response.headers.get('content-type') || '';
    // 有些服务商忽略 stream 参数，直接返回完整 JSON
    if (contentType.includes('application/json')) {
      const body = JSON.parse(await readResponseText(response, armIdleTimer));
      const content = extractFull(kind, body);
      const reasoningContent = extractFullReasoning(kind, body);
      finishReason = extractFinishReason(kind, body);
      providerUsage = mergeProviderUsage(providerUsage, readProviderUsage(kind, body));
      if (reasoningContent) emitDelta('', reasoningContent);
      if (content) emitDelta(content, '');
      return { content: full, reasoning, finishReason, usage: providerUsage };
    }
    if (!response.body) throw new Error('服务商没有返回内容。');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const handleJson = (json) => {
      if (json?.error) throw new Error(json.error.message || '服务商返回错误。');
      const nextFinishReason = extractFinishReason(kind, json);
      if (nextFinishReason) finishReason = nextFinishReason;
      providerUsage = mergeProviderUsage(providerUsage, readProviderUsage(kind, json));
      emitDelta(extractDelta(kind, json), extractReasoningDelta(kind, json));
    };
    const handleLine = (rawLine) => {
      const line = rawLine.trim();
      if (!line) return;
      if (kind === 'ollama') {
        let json;
        try { json = JSON.parse(line); } catch { return; }
        handleJson(json);
        return;
      }
      if (!line.startsWith('data:')) return;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') return;
      let json;
      try { json = JSON.parse(payload); } catch { return; }
      handleJson(json);
    };
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      armIdleTimer();
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        handleLine(buffer.slice(0, index));
        buffer = buffer.slice(index + 1);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) handleLine(buffer);
    return { content: full, reasoning, finishReason, usage: providerUsage };
  } catch (error) {
    if (signal?.aborted) throw cancelledError();
    if (timedOut || error?.name === 'AbortError') throw new Error('请求超时。');
    throw error;
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    if (signal) signal.removeEventListener('abort', forward);
  }
}

/* ---------------- 生图 ---------------- */

function asDataUrl(value) {
  if (!value) return null;
  if (typeof value === 'object') value = value.b64_json || value.url || value.image || value.data || '';
  if (typeof value !== 'string' || !value) return null;
  if (value.startsWith('data:') || /^https?:\/\//i.test(value)) return value;
  // 有些中转站的 b64_json 实际是 JPEG/WebP（例如 Gemini 生图），按文件头识别真实 MIME，避免存成错误后缀
  let mime = 'image/png';
  try {
    const head = Buffer.from(value.slice(0, 64), 'base64');
    if (head[0] === 0xff && head[1] === 0xd8) mime = 'image/jpeg';
    else if (head.slice(0, 4).toString('ascii') === 'RIFF' && head.slice(8, 12).toString('ascii') === 'WEBP') mime = 'image/webp';
  } catch { /* ignore */ }
  return `data:${mime};base64,${value}`;
}

/** 生图接口返回 http 图片链接时，下载转成 dataUrl，便于离线保存与跨设备使用。 */
async function fetchImageAsDataUrl(url, signal) {
  if (!url) return null;
  if (url.startsWith('data:')) return url;
  if (!/^https?:\/\//i.test(url)) return asDataUrl(url);
  try {
    const response = await fetch(url, { signal });
    if (!response.ok) return url;
    const type = response.headers.get('content-type') || 'image/png';
    if (!type.startsWith('image/')) return url;
    return `data:${type.split(';')[0]};base64,${Buffer.from(await response.arrayBuffer()).toString('base64')}`;
  } catch { return url; }
}

/** 从 ZIP 缓冲里取出第一张图片（NovelAI 生图接口返回的是 zip）。 */
function extractImageFromZip(buffer) {
  let eocd = -1;
  const minPos = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= minPos; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && offset + 46 <= buffer.length; n += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(offset + 10);
    const compSize = buffer.readUInt32LE(offset + 20);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLen);
    offset += 46 + nameLen + extraLen + commentLen;
    if (!/\.(png|jpe?g|webp)$/i.test(name)) continue;
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) continue;
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const data = buffer.subarray(dataStart, dataStart + compSize);
    let bytes;
    try {
      if (method === 0) bytes = Buffer.from(data);
      else if (method === 8) bytes = zlib.inflateRawSync(data);
      else continue;
    } catch { continue; }
    const mime = /\.jpe?g$/i.test(name) ? 'image/jpeg' : /\.webp$/i.test(name) ? 'image/webp' : 'image/png';
    return { mime, bytes };
  }
  return null;
}

const NAI_MODELS = ['nai-diffusion-4-5-full', 'nai-diffusion-4-5-curated', 'nai-diffusion-4-full', 'nai-diffusion-4-curated', 'nai-diffusion-3', 'nai-diffusion-furry-3'];
const NAI_DEFAULT_NEGATIVE = 'lowres, bad anatomy, bad hands, text, error, missing fingers, extra digit, fewer digits, cropped, worst quality, low quality, normal quality, jpeg artifacts, signature, watermark, username, blurry';

/** 把画布尺寸换算成 Gemini 生图支持的宽高比。 */
function sizeToAspect(width, height) {
  const w = Number(width) || 1024;
  const h = Number(height) || 1024;
  const ratio = w / h;
  const candidates = [['1:1', 1], ['2:3', 2 / 3], ['3:2', 1.5], ['9:16', 9 / 16], ['16:9', 16 / 9], ['3:4', 0.75], ['4:3', 4 / 3]];
  let best = '1:1';
  let diff = Infinity;
  for (const [label, value] of candidates) {
    const delta = Math.abs(ratio - value);
    if (delta < diff) { diff = delta; best = label; }
  }
  return best;
}

/** 把输入转成有限数字；空值、布尔和无法解析的内容返回 null（保留 0）。 */
function toFiniteNumber(value) {
  if (value === undefined || value === null || typeof value === 'boolean') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** 解析正整数（批量数等），无效时返回 null。 */
function parsePositiveInteger(value) {
  const number = toFiniteNumber(value);
  return number !== null && Number.isInteger(number) && number >= 1 ? number : null;
}

/** 解析固定 seed：仅接受 0..4294967295 的整数，0 合法。 */
function parseSeedInteger(value) {
  const number = toFiniteNumber(value);
  return number !== null && Number.isInteger(number) && number >= 0 && number <= 4294967295 ? number : null;
}

/** 固定 seed 优先，否则随机生成（供 ComfyUI 使用）。 */
function resolveSeedValue(value) {
  const seed = parseSeedInteger(value);
  return seed !== null ? seed : Math.floor(Math.random() * 4294967296);
}

/** 解析参考图 dataURL；maxBytes > 0 时限制解码后的字节数。 */
function parseReferenceImageData(value, options = {}) {
  const { label = '参考图', maxBytes = 0 } = options;
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new Error(`${label}格式无效，请传入图片的 dataURL（PNG/JPEG/WebP）。`);
  const raw = value.trim();
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) throw new Error(`${label}暂不支持网络链接，请传入图片的 dataURL（PNG/JPEG/WebP）。`);
  const match = raw.match(/^data:image\/(png|jpe?g|webp);base64,([\s\S]+)$/i);
  if (!match) throw new Error(`${label}格式无效，仅支持 data:image/(png|jpeg|webp);base64,... 格式的图片。`);
  const subtype = match[1].toLowerCase();
  const mime = subtype === 'jpg' ? 'image/jpeg' : `image/${subtype}`;
  const ext = subtype === 'jpeg' || subtype === 'jpg' ? 'jpg' : subtype;
  const base64 = match[2].replace(/\s+/g, '');
  if (!base64) throw new Error(`${label}解析失败，请重新选择图片。`);
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  const estimatedBytes = Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
  if (maxBytes > 0 && estimatedBytes > maxBytes) throw new Error(`${label}过大，请控制在 ${Math.round(maxBytes / 1024 / 1024)}MB 以内。`);
  const bytes = Buffer.from(base64, 'base64');
  if (!bytes.length) throw new Error(`${label}解析失败，请重新选择图片。`);
  if (maxBytes > 0 && bytes.length > maxBytes) throw new Error(`${label}过大，请控制在 ${Math.round(maxBytes / 1024 / 1024)}MB 以内。`);
  return { mime, ext, bytes, base64 };
}

function applyWorkflowMapping(workflow, input) {
  const mapping = input.mapping || {};
  // 只处理提示词注入：显式映射优先，兼容旧工作流的 CLIPTextEncode 回退；noNegative 跳过负向。
  applyPromptMapping(workflow, input);
  const nodes = Object.entries(workflow).filter(([, node]) => node && typeof node === 'object' && node.inputs && typeof node.inputs === 'object');
  const classTypeOf = (node) => String(node?.class_type || node?.type || '');
  const isKSamplerNode = (node) => /ksampler/i.test(classTypeOf(node));
  const isSamplerNode = (node) => /ksampler|sampler/i.test(classTypeOf(node));
  const setInput = (nodeId, field, value, allowEmpty = false) => {
    if (!nodeId || value === undefined || value === null || (!allowEmpty && value === '') || !workflow[nodeId]) return;
    workflow[nodeId].inputs = workflow[nodeId].inputs || {};
    // 连线输入（数组）由上游节点决定，不能用手动值覆盖
    if (Array.isArray(workflow[nodeId].inputs[field])) return;
    workflow[nodeId].inputs[field] = value;
  };
  // 兜底写入采样节点字段：显式映射优先；没有映射时落到 KSampler 节点，且不覆盖连线输入（数组）
  const setSamplerFieldIfPresent = (node, field, value) => {
    if (!node || typeof node !== 'object') return false;
    node.inputs = node.inputs && typeof node.inputs === 'object' ? node.inputs : {};
    const hasField = Object.prototype.hasOwnProperty.call(node.inputs, field);
    if (Array.isArray(node.inputs[field])) return false;
    if (!hasField && !isKSamplerNode(node)) return false;
    node.inputs[field] = value;
    return true;
  };
  const applySamplerFallback = (field, value) => {
    let applied = false;
    for (const [, node] of nodes) {
      if (!isSamplerNode(node)) continue;
      if (setSamplerFieldIfPresent(node, field, value)) applied = true;
    }
    return applied;
  };
  if (input.width) setInput(mapping.width, mapping.widthField || 'width', Number(input.width));
  if (input.height) setInput(mapping.height, mapping.heightField || 'height', Number(input.height));
  if (input.steps) setInput(mapping.steps, mapping.stepsField || 'steps', Number(input.steps));
  const cfgValue = toFiniteNumber(input.cfg);
  if (cfgValue !== null) {
    if (mapping.cfg && workflow[mapping.cfg]) setInput(mapping.cfg, mapping.cfgField || 'cfg', cfgValue);
    else applySamplerFallback(mapping.cfgField || 'cfg', cfgValue);
  }
  const samplerValue = typeof input.sampler === 'string' ? input.sampler.trim() : (input.sampler === undefined || input.sampler === null ? '' : String(input.sampler).trim());
  if (samplerValue) {
    if (mapping.sampler && workflow[mapping.sampler]) setInput(mapping.sampler, mapping.samplerField || 'sampler_name', samplerValue);
    else applySamplerFallback('sampler_name', samplerValue);
  }
  const schedulerValue = typeof input.scheduler === 'string' ? input.scheduler.trim() : (input.scheduler === undefined || input.scheduler === null ? '' : String(input.scheduler).trim());
  if (schedulerValue) {
    const setSchedulerOnNode = (nodeId) => {
      const node = nodeId ? workflow[nodeId] : null;
      if (!node || typeof node !== 'object') return false;
      const inputs = node.inputs && typeof node.inputs === 'object' ? node.inputs : {};
      let field = mapping.schedulerField || '';
      if (!field) {
        if (Object.prototype.hasOwnProperty.call(inputs, 'scheduler')) field = 'scheduler';
        else if (Object.prototype.hasOwnProperty.call(inputs, 'scheduler_name')) field = 'scheduler_name';
        else if (Object.prototype.hasOwnProperty.call(inputs, 'name')) field = 'name';
        else field = 'scheduler';
      }
      if (Array.isArray(inputs[field])) return false;
      node.inputs = inputs;
      node.inputs[field] = schedulerValue;
      return true;
    };
    const schedulerField = mapping.schedulerField || 'scheduler';
    let schedulerApplied = false;
    if (mapping.scheduler && workflow[mapping.scheduler]) schedulerApplied = setSchedulerOnNode(mapping.scheduler);
    if (!schedulerApplied && mapping.sampler && workflow[mapping.sampler]) {
      schedulerApplied = setSchedulerOnNode(mapping.sampler);
      if (!schedulerApplied) schedulerApplied = setSamplerFieldIfPresent(workflow[mapping.sampler], schedulerField, schedulerValue);
    }
    if (!schedulerApplied) schedulerApplied = applySamplerFallback(schedulerField, schedulerValue);
    if (!schedulerApplied) {
      for (const [, node] of nodes) {
        if (!isSamplerNode(node)) continue;
        const inputs = node.inputs && typeof node.inputs === 'object' ? node.inputs : {};
        if (Object.prototype.hasOwnProperty.call(inputs, 'scheduler_name') && !Array.isArray(inputs.scheduler_name)) {
          node.inputs.scheduler_name = schedulerValue;
          break;
        }
      }
    }
  }
  // 固定 seed：优先 mapping.seed 节点，否则所有 KSampler 节点；未提供或无效时随机生成
  const seedValue = resolveSeedValue(input.seed);
  const applySeedToNode = (node) => {
    if (!node || typeof node !== 'object') return false;
    node.inputs = node.inputs && typeof node.inputs === 'object' ? node.inputs : {};
    const hasSeed = Object.prototype.hasOwnProperty.call(node.inputs, 'seed');
    const hasNoiseSeed = Object.prototype.hasOwnProperty.call(node.inputs, 'noise_seed');
    let applied = false;
    if (hasSeed && !Array.isArray(node.inputs.seed)) { node.inputs.seed = seedValue; applied = true; }
    if (hasNoiseSeed && !Array.isArray(node.inputs.noise_seed)) { node.inputs.noise_seed = seedValue; applied = true; }
    if (!hasSeed && !hasNoiseSeed && isKSamplerNode(node)) { node.inputs.seed = seedValue; applied = true; }
    return applied;
  };
  let seedApplied = false;
  if (mapping.seed && workflow[mapping.seed]) seedApplied = applySeedToNode(workflow[mapping.seed]);
  if (!seedApplied) {
    for (const [, node] of nodes) {
      if (isSamplerNode(node)) applySeedToNode(node);
    }
  }
  // 降噪仅当输入提供 0..1 数字时覆盖；未提供时保持工作流原值（避免破坏 txt2img 默认）
  const denoiseValue = toFiniteNumber(input.denoise);
  if (denoiseValue !== null && denoiseValue >= 0 && denoiseValue <= 1) {
    const denoiseField = mapping.denoiseField || 'denoise';
    if (mapping.denoise && workflow[mapping.denoise]) {
      setInput(mapping.denoise, denoiseField, denoiseValue);
    } else if (!(mapping.sampler && workflow[mapping.sampler] && setSamplerFieldIfPresent(workflow[mapping.sampler], denoiseField, denoiseValue))) {
      applySamplerFallback(denoiseField, denoiseValue);
    }
  }
  // 批量：正整数时写入 mapping.batchSize 节点或 EmptyLatentImage.batch_size；未提供时保持原值
  const batchSizeValue = parsePositiveInteger(input.batchSize);
  if (batchSizeValue !== null) {
    const batchField = mapping.batchSizeField || 'batch_size';
    if (mapping.batchSize && workflow[mapping.batchSize]) {
      setInput(mapping.batchSize, batchField, batchSizeValue);
    } else {
      const latentCandidates = [];
      for (const nodeId of [mapping.width, mapping.height]) {
        const node = nodeId ? workflow[nodeId] : null;
        if (node && typeof node === 'object' && !latentCandidates.includes(node)) latentCandidates.push(node);
      }
      for (const [, node] of nodes) {
        if (/emptylatentimage|emptysd3latentimage|emptylatent/i.test(classTypeOf(node)) && !latentCandidates.includes(node)) latentCandidates.push(node);
      }
      const target = latentCandidates.find((node) => {
        const inputs = node.inputs && typeof node.inputs === 'object' ? node.inputs : {};
        return (/emptylatent/i.test(classTypeOf(node)) || Object.prototype.hasOwnProperty.call(inputs, batchField)) && !Array.isArray(inputs[batchField]);
      });
      if (target) {
        target.inputs = target.inputs && typeof target.inputs === 'object' ? target.inputs : {};
        target.inputs[batchField] = batchSizeValue;
      }
    }
  }
  const loras = Array.isArray(input.loras) ? input.loras : [];
  for (const lora of loras) {
    const node = lora?.nodeId && workflow[lora.nodeId];
    if (!node) continue;
    node.inputs = node.inputs || {};
    const disabled = lora.enabled === false;
    const weightValue = lora.weight === undefined || lora.weight === null || lora.weight === '' || !Number.isFinite(Number(lora.weight))
      ? null : Number(lora.weight);
    if (lora.key && node.inputs[lora.key] && typeof node.inputs[lora.key] === 'object') {
      // rgthree Power Lora Loader：LoRA 以 lora_1 / lora_2 对象形式存放；支持启用/禁用与权重
      const current = node.inputs[lora.key];
      const next = { ...current };
      if (Object.prototype.hasOwnProperty.call(next, 'on')) next.on = !disabled;
      next.strength = disabled ? 0 : (weightValue !== null ? weightValue : (current.strength ?? 1));
      node.inputs[lora.key] = next;
      continue;
    }
    if (disabled) {
      // 普通 LoraLoader 没有独立启用开关：将权重置 0 以停用
      if (Object.prototype.hasOwnProperty.call(node.inputs, 'strength_model') && !Array.isArray(node.inputs.strength_model)) node.inputs.strength_model = 0;
      if (Object.prototype.hasOwnProperty.call(node.inputs, 'strength_clip') && !Array.isArray(node.inputs.strength_clip)) node.inputs.strength_clip = 0;
      if (Object.prototype.hasOwnProperty.call(node.inputs, 'strength') && !Array.isArray(node.inputs.strength)) node.inputs.strength = 0;
      if (Object.prototype.hasOwnProperty.call(node.inputs, 'active') && typeof node.inputs.active === 'boolean') node.inputs.active = false;
      if (Object.prototype.hasOwnProperty.call(node.inputs, 'enabled') && typeof node.inputs.enabled === 'boolean') node.inputs.enabled = false;
      continue;
    }
    if (lora.name) node.inputs.lora_name = lora.name;
    if (weightValue !== null) {
      node.inputs.strength_model = weightValue;
      if (Object.prototype.hasOwnProperty.call(node.inputs, 'strength_clip') && !Array.isArray(node.inputs.strength_clip)) {
        node.inputs.strength_clip = weightValue;
      }
      if (Object.prototype.hasOwnProperty.call(node.inputs, 'strength') && !Array.isArray(node.inputs.strength)) {
        node.inputs.strength = weightValue;
      }
    }
    if (Object.prototype.hasOwnProperty.call(node.inputs, 'active') && typeof node.inputs.active === 'boolean') node.inputs.active = true;
    if (Object.prototype.hasOwnProperty.call(node.inputs, 'enabled') && typeof node.inputs.enabled === 'boolean') node.inputs.enabled = true;
  }
  return workflow;
}

/** 关闭放大节点：把放大节点输出的引用改接回其输入图（如 VAEDecode），并移除放大节点，输出保持基准分辨率。 */
function disableWorkflowUpscale(workflow) {
  if (!workflow || typeof workflow !== 'object') return workflow;
  const classTypeOf = (node) => String(node?.class_type || node?.type || '');
  const isUpscaleNode = (node) => Boolean(node && node.inputs && node.inputs.image)
    && /upscale|imagescale|scaled|omnisr|omniscale|resize/i.test(classTypeOf(node))
    && !/loader/i.test(classTypeOf(node));
  const upscaleIds = new Set(Object.entries(workflow)
    .filter(([, node]) => isUpscaleNode(node))
    .map(([id]) => String(id)));
  if (!upscaleIds.size) return workflow;
  const resolveRef = (ref, seen = new Set()) => {
    if (!Array.isArray(ref) || !upscaleIds.has(String(ref[0]))) return ref;
    const id = String(ref[0]);
    if (seen.has(id)) return ref;
    seen.add(id);
    const inner = workflow[id]?.inputs?.image;
    return Array.isArray(inner) ? resolveRef(inner, seen) : ref;
  };
  for (const [id, node] of Object.entries(workflow)) {
    if (upscaleIds.has(id) || !node || !node.inputs || typeof node.inputs !== 'object') continue;
    for (const [field, value] of Object.entries(node.inputs)) {
      if (Array.isArray(value) && upscaleIds.has(String(value[0]))) node.inputs[field] = resolveRef(value);
    }
  }
  for (const id of upscaleIds) delete workflow[id];
  // 清理不再被引用的放大模型加载节点
  const referenced = new Set();
  for (const node of Object.values(workflow)) {
    if (!node || !node.inputs || typeof node.inputs !== 'object') continue;
    for (const value of Object.values(node.inputs)) {
      if (Array.isArray(value) && value.length >= 2) referenced.add(String(value[0]));
    }
  }
  for (const [id, node] of Object.entries(workflow)) {
    if (!referenced.has(id) && /upscale.*loader|upscalemodelloader/i.test(classTypeOf(node))) delete workflow[id];
  }
  return workflow;
}

async function cancelComfyQueuedTask(provider, promptId, comfyHeaders) {
  if (!provider?.baseUrl || !promptId) return;
  const targetId = String(promptId);
  const hdrs = comfyHeaders || headers({ ...provider, apiKey: '' });
  try {
    const readQueue = () => request(endpoint(provider.baseUrl, provider.queuePath || '/queue'), { headers: hdrs }, 15000);
    const idOf = (entry) => (Array.isArray(entry) ? String(entry[1] ?? '') : String(entry?.prompt_id ?? entry?.id ?? ''));
    let queue = await readQueue();
    let running = Array.isArray(queue?.queue_running) ? queue.queue_running : [];
    let pending = Array.isArray(queue?.queue_pending) ? queue.queue_pending : [];
    if (pending.some((entry) => idOf(entry) === targetId)) {
      await request(endpoint(provider.baseUrl, provider.queuePath || '/queue'), {
        method: 'POST', headers: hdrs, body: JSON.stringify({ delete: [targetId] }),
      }, 15000).catch(() => {});
      // delete 与执行开始可能竞态：删完后复查一次，若目标已开始执行则定向 interrupt。
      await new Promise((resolve) => setTimeout(resolve, 60));
      queue = await readQueue().catch(() => null);
      running = Array.isArray(queue?.queue_running) ? queue.queue_running : running;
    }
    if (running.some((entry) => idOf(entry) === targetId)) {
      await request(endpoint(provider.baseUrl, provider.interruptPath || '/interrupt'), {
        method: 'POST', headers: hdrs, body: JSON.stringify({ prompt_id: targetId }),
      }, 15000).catch(() => {});
    }
  } catch {
    // ComfyUI 已结束/不可达时无需影响前端取消状态。
  }
}

async function generateImage(provider, input, signal, onProgress, onComfyQueued) {
  const progress = (message) => { if (onProgress) onProgress(message); };
  const kind = provider.kind || 'openai-image';
  if (!provider.baseUrl) throw new Error('请先填写生图接口地址。');
  if (kind === 'comfyui') {
    if (!input.workflow) throw new Error('请先在接口设置里填写 ComfyUI API 格式工作流 JSON。');
    let workflow;
    try { workflow = structuredClone(typeof input.workflow === 'string' ? JSON.parse(input.workflow) : input.workflow); }
    catch { throw new Error('ComfyUI 工作流不是有效的 JSON。'); }
    // 固定 seed 优先（0 也是有效值）；未提供或无效时随机生成，避免相同提示词产出完全一样的图片
    const seedValue = resolveSeedValue(input.seed);
    workflow = applyWorkflowMapping(workflow, { ...input, seed: seedValue });
    if (input.upscaleEnabled === false) workflow = disableWorkflowUpscale(workflow);
    const comfyHeaders = headers({ ...provider, apiKey: '' });
    const comfyRequestHeaders = { ...comfyHeaders };
    delete comfyRequestHeaders['Content-Type'];
    const referenceRaw = input.referenceImage === undefined || input.referenceImage === null ? '' : String(input.referenceImage).trim();
    if (referenceRaw) {
      const parsedReference = parseReferenceImageData(input.referenceImage, { label: '参考图', maxBytes: 15 * 1024 * 1024 });
      const mapping = input.mapping || {};
      const mappedImageId = mapping.image === undefined || mapping.image === null ? '' : String(mapping.image).trim();
      let imageNodeId = mappedImageId && workflow[mappedImageId] && typeof workflow[mappedImageId] === 'object' ? mappedImageId : '';
      if (!imageNodeId) {
        const found = Object.entries(workflow).find(([, node]) => node && typeof node === 'object' && /loadimage|load image|vhs_loadimage|loadimagepath/i.test(String(node.class_type || node.type || '')));
        imageNodeId = found ? found[0] : '';
      }
      if (!imageNodeId) throw new Error('当前工作流没有识别到参考图节点（LoadImage）。请在工作流中心把“参考图节点”映射到 LoadImage 节点后再使用参考图。');
      progress('正在上传参考图到 ComfyUI…');
      const form = new FormData();
      form.append('image', new Blob([parsedReference.bytes], { type: parsedReference.mime }), `mingle-ref-${Date.now()}.${parsedReference.ext}`);
      form.append('overwrite', 'true');
      let uploaded;
      try {
        // 不手动设置 Content-Type，让 fetch 自动生成 multipart boundary；携带 ComfyUI 自定义 headers 与取消信号
        uploaded = await request(endpoint(provider.baseUrl, '/upload/image'), { method: 'POST', headers: comfyRequestHeaders, body: form, signal }, 180000);
      } catch (error) {
        if (signal?.aborted || error?.cancelled) throw cancelledError();
        throw new Error(`上传参考图失败：${error?.message || String(error)}`);
      }
      const uploadedName = uploaded && typeof uploaded === 'object' ? String(uploaded.name || '').trim() : '';
      if (!uploadedName) throw new Error('上传参考图失败：ComfyUI 没有返回图片文件名。');
      const subfolder = uploaded.subfolder ? String(uploaded.subfolder).replace(/^\/+|\/+$/g, '') : '';
      workflow[imageNodeId].inputs = workflow[imageNodeId].inputs && typeof workflow[imageNodeId].inputs === 'object' ? workflow[imageNodeId].inputs : {};
      workflow[imageNodeId].inputs.image = subfolder ? `${subfolder}/${uploadedName}` : uploadedName;
    }
    progress('正在提交任务到 ComfyUI…');
    // 注意：/prompt 提交请求不能直接绑定取消 signal。否则取消发生在 ComfyUI 已入队但响应尚未返回时，
    // fetch 会被中止、拿不到 prompt_id，服务端会残留一个无法定向取消的任务。
    // 这里等提交响应拿到 prompt_id 后立刻根据 signal.aborted 清理队列任务。
    const queued = await request(endpoint(provider.baseUrl, provider.generatePath || '/prompt'), {
      method: 'POST', headers: comfyHeaders, body: JSON.stringify({ prompt: workflow, client_id: crypto.randomUUID() }),
    }, 60000);
    if (!queued.prompt_id) throw new Error('ComfyUI 没有返回任务 ID。');
    onComfyQueued?.({ promptId: queued.prompt_id, provider, headers: comfyHeaders });
    if (signal?.aborted) throw cancelledError();
    const started = Date.now();
    let dots = 0;
    while (Date.now() - started < 600000) {
      if (signal?.aborted) throw cancelledError();
      await new Promise((resolve) => setTimeout(resolve, 1200));
      if (signal?.aborted) throw cancelledError();
      progress(`任务 ${String(queued.prompt_id).slice(0, 8)} 生成中${'.'.repeat((++dots % 4) + 1)}`);
      const history = await request(endpoint(provider.baseUrl, `${provider.historyPath || '/history'}/${encodeURIComponent(queued.prompt_id)}`), { headers: comfyRequestHeaders, signal }, 30000);
      const entry = history[queued.prompt_id];
      if (!entry) continue;
      const status = entry.status || {};
      if (status.status_str === 'error') {
        const messages = Array.isArray(status.messages) ? status.messages : [];
        const failure = messages.find((item) => Array.isArray(item) && item[0] === 'execution_error')?.[1] || {};
        const reason = failure.exception_message || failure.node_type || '未知错误';
        throw new Error(`ComfyUI 执行失败：${String(reason).split('\n')[0]}`);
      }
      const outputs = entry.outputs;
      if (!outputs) continue;
      for (const node of Object.values(outputs)) {
        const image = node.images?.[0];
        if (!image) continue;
        const query = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder || '', type: image.type || 'output' });
        const response = await fetch(endpoint(provider.baseUrl, `${provider.viewPath || '/view'}?${query}`), { headers: comfyRequestHeaders, signal });
        if (!response.ok) throw new Error(`ComfyUI 图片读取失败：${response.status}`);
        return { dataUrl: `data:${response.headers.get('content-type') || 'image/png'};base64,${Buffer.from(await response.arrayBuffer()).toString('base64')}`, promptId: queued.prompt_id, seed: seedValue };
      }
      if (status.completed) throw new Error('ComfyUI 任务已完成，但没有返回图片。');
    }
    throw new Error('ComfyUI 生图等待超时。');
  }
  if (kind === 'sd-webui') {
    progress('正在请求 SD WebUI 生成…');
    const referenceRaw = input.referenceImage === undefined || input.referenceImage === null ? '' : String(input.referenceImage).trim();
    const reference = referenceRaw ? parseReferenceImageData(input.referenceImage, { label: '参考图' }) : null;
    const customPath = String(provider.generatePath || '').trim();
    let generatePath = customPath || '/sdapi/v1/txt2img';
    const seedValue = parseSeedInteger(input.seed);
    const samplerName = typeof input.sampler === 'string' ? input.sampler.trim() : '';
    const schedulerName = typeof input.scheduler === 'string' ? input.scheduler.trim() : '';
    const sdCfgValue = toFiniteNumber(input.cfg);
    const baseBody = {
      prompt: input.prompt,
      negative_prompt: input.negativePrompt || '',
      width: Number(input.width) || 1024,
      height: Number(input.height) || 1024,
      steps: Number(input.steps) || 24,
      cfg_scale: sdCfgValue !== null && sdCfgValue >= 0 ? sdCfgValue : 7,
      ...(samplerName ? { sampler_name: samplerName } : {}),
      ...(schedulerName ? { scheduler: schedulerName } : {}),
      ...(seedValue !== null ? { seed: seedValue } : {}),
      batch_size: 1,
    };
    let bodyPayload;
    if (reference) {
      // 使用参考图时切换到 img2img：默认 txt2img 路径（或空路径）改为 img2img，自定义路径保持原样
      if (!customPath) generatePath = '/sdapi/v1/img2img';
      else if (/(^|\/)sdapi\/v1\/txt2img\/?(\?.*)?$/i.test(customPath)) generatePath = customPath.replace(/sdapi\/v1\/txt2img(\/?)/i, 'sdapi/v1/img2img');
      const rawDenoiseValue = toFiniteNumber(input.denoise);
      const denoiseValue = rawDenoiseValue !== null ? Math.min(1, Math.max(0, rawDenoiseValue)) : null;
      bodyPayload = {
        ...baseBody,
        denoising_strength: denoiseValue !== null ? denoiseValue : 0.65,
        init_images: [reference.base64],
        n_iter: 1,
        batch_size: 1,
        ...(provider.requestBody || {}),
      };
    } else {
      bodyPayload = { ...baseBody, ...(provider.requestBody || {}) };
    }
    const body = await request(endpoint(provider.baseUrl, generatePath), { method: 'POST', headers: headers({ ...provider, apiKey: '' }), body: JSON.stringify(bodyPayload), signal }, 600000);
    return { dataUrl: asDataUrl(body.images?.[0]), info: body.info || '' };
  }
  if (kind === 'nai') {
    const model = input.model || provider.model || 'nai-diffusion-4-5-full';
    progress('正在请求 NovelAI 生成…');
    const width = Math.max(64, Math.round((Number(input.width) || 1024) / 64) * 64);
    const height = Math.max(64, Math.round((Number(input.height) || 1024) / 64) * 64);
    const negative = input.negativePrompt || provider.negativePrompt || NAI_DEFAULT_NEGATIVE;
    const seed = parseSeedInteger(input.seed) ?? Math.floor(Math.random() * 4294967295);
    const naiSamplerAliases = { euler: 'k_euler', euler_ancestral: 'k_euler_ancestral', dpmpp_2m: 'k_dpmpp_2m', dpmpp_2m_sde: 'k_dpmpp_2m_sde', dpmpp_sde: 'k_dpmpp_sde', ddim: 'k_ddim', lms: 'k_lms', heun: 'k_heun' };
    const rawNaiSampler = String(input.sampler || provider.sampler || '').trim();
    const naiSampler = /^k_/i.test(rawNaiSampler) ? rawNaiSampler : (naiSamplerAliases[rawNaiSampler.toLowerCase()] || 'k_euler');
    const rawNaiScheduler = String(input.scheduler || '').trim().toLowerCase();
    const naiScheduler = ['karras', 'native', 'exponential', 'polyexponential'].includes(rawNaiScheduler) ? rawNaiScheduler : 'karras';
    const parameters = {
      params_version: 3,
      width,
      height,
      scale: Number(input.cfg) || Number(provider.cfg) || 5,
      sampler: naiSampler,
      steps: Number(input.steps) || Number(provider.steps) || 28,
      n_samples: 1,
      ucPreset: 0,
      qualityToggle: true,
      autoSmea: false,
      dynamic_thresholding: false,
      controlnet_strength: 1,
      legacy: false,
      add_original_image: true,
      cfg_rescale: 0,
      noise_schedule: naiScheduler,
      legacy_v3_extend: false,
      skip_cfg_above_sigma: null,
      use_coords: false,
      legacy_uc: false,
      normalize_reference_strength_multiple: true,
      seed,
      negative_prompt: negative,
      uc: negative,
      characterPrompts: [],
      v4_prompt: { caption: { base_caption: input.prompt, char_captions: [] }, use_coords: false, use_order: true },
      v4_negative_prompt: { caption: { base_caption: negative, char_captions: [] }, legacy_uc: false },
      deliberate_euler_ancestral_bug: false,
      prefer_brownian_tree: false,
      ...(provider.requestBody || {}),
    };
    const url = endpoint(provider.baseUrl, provider.generatePath || '/ai/generate-image');
    const timeoutSignal = AbortSignal.timeout(600000);
    const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    let response;
    try {
      response = await fetch(url, { method: 'POST', headers: headers(provider, 'nai'), body: JSON.stringify({ input: input.prompt, model, action: 'generate', parameters }), signal: combinedSignal });
    } catch (error) {
      if (signal?.aborted) throw cancelledError();
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw new Error('请求超时。');
      if (error?.cause?.code === 'ECONNREFUSED' || error?.code === 'ECONNREFUSED') throw new Error('无法连接服务（连接被拒绝），请确认服务已经启动。');
      throw error;
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (!response.ok) {
      let message = `NovelAI 请求失败：${response.status}`;
      try {
        const data = JSON.parse(buffer.toString('utf8'));
        message = `${response.status}: ${data?.message || data?.error?.message || data?.error || buffer.toString('utf8').slice(0, 200)}`;
      } catch {
        const text = buffer.toString('utf8').trim();
        if (text) message = `${response.status}: ${text.slice(0, 200)}`;
      }
      throw new Error(message);
    }
    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (contentType.startsWith('image/')) return { dataUrl: `data:${contentType.split(';')[0]};base64,${buffer.toString('base64')}` };
    if (buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b) {
      const extracted = extractImageFromZip(buffer);
      if (!extracted) throw new Error('NovelAI 返回的压缩包里没有找到图片。');
      return { dataUrl: `data:${extracted.mime};base64,${extracted.bytes.toString('base64')}` };
    }
    let data = null;
    try { data = JSON.parse(buffer.toString('utf8')); } catch { /* ignore */ }
    const fallback = data?.data?.[0]?.b64_json || data?.data?.[0]?.url || data?.image;
    if (fallback) return { dataUrl: await fetchImageAsDataUrl(asDataUrl(fallback), signal) };
    throw new Error('NovelAI 返回了无法识别的响应。');
  }
  if (kind === 'gemini-image') {
    const model = input.model || provider.model;
    if (!model) throw new Error('请填写 Gemini 生图模型名称。');
    progress('正在请求 Gemini 生图…');
    const aspect = sizeToAspect(input.width, input.height);
    const customPath = (provider.generatePath || '').trim();
    const url = endpoint(provider.baseUrl, customPath || `/v1beta/models/${encodeURIComponent(model)}:generateContent`);
    const send = (payload) => request(url, { method: 'POST', headers: headers(provider, 'gemini-image'), body: JSON.stringify(payload), signal }, 600000);
    const baseBody = { contents: [{ role: 'user', parts: [{ text: input.prompt }] }], ...(provider.requestBody || {}) };
    let response;
    try {
      response = await send({ ...baseBody, generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: aspect } } });
    } catch (error) {
      // 部分 Gemini 生图模型不支持 imageConfig / aspectRatio，退回最小参数重试一次
      if (/imageConfig|aspectRatio|aspect_ratio|Unknown name|Invalid JSON payload/i.test(error.message || '')) {
        response = await send({ ...baseBody, generationConfig: { responseModalities: ['TEXT', 'IMAGE'] } });
      } else throw error;
    }
    const parts = response.candidates?.[0]?.content?.parts || [];
    for (const part of parts) {
      const inline = part.inlineData || part.inline_data;
      if (inline?.data) {
        const mime = inline.mimeType || inline.mime_type || 'image/png';
        return { dataUrl: `data:${mime};base64,${inline.data}`, revisedPrompt: part.text || '' };
      }
    }
    const fallback = response.data?.[0]?.b64_json || response.data?.[0]?.url || response.image || response.url;
    if (fallback) return { dataUrl: await fetchImageAsDataUrl(asDataUrl(fallback), signal) };
    const text = parts.map((part) => part.text).filter(Boolean).join(' ').trim();
    throw new Error(text ? `Gemini 没有返回图片：${text.slice(0, 120)}` : 'Gemini 没有返回图片。');
  }
  const custom = kind === 'custom-image';
  const model = input.model || provider.model;
  let width = Number(input.width) || 1024;
  let height = Number(input.height) || 1024;
  if (!custom && String(model).startsWith('gpt-image')) {
    // gpt-image 系列只支持 1024x1024 / 1024x1536 / 1536x1024，自动换算最接近的支持尺寸
    if (width === 1024 && height === 1792) height = 1536;
    else if (width === 1792 && height === 1024) width = 1536;
    else if (!((width === 1024 && height === 1024) || (width === 1024 && height === 1536) || (width === 1536 && height === 1024))) {
      const ratio = width / height;
      if (ratio > 1.2) { width = 1536; height = 1024; }
      else if (ratio < 0.8) { width = 1024; height = 1536; }
      else { width = 1024; height = 1024; }
    }
  } else if (!custom && /^dall-e-3/i.test(String(model))) {
    // dall-e-3 只支持 1024x1024 / 1024x1792 / 1792x1024
    const ratio = width / Math.max(1, height);
    if (ratio > 1.2) { width = 1792; height = 1024; }
    else if (ratio < 0.8) { width = 1024; height = 1792; }
    else { width = 1024; height = 1024; }
  } else if (!custom && /^dall-e-2/i.test(String(model))) {
    // dall-e-2 常见只支持正方形 256/512/1024
    width = 1024;
    height = 1024;
  }
  progress('正在请求生图接口…');
  const body = await request(endpoint(provider.baseUrl, provider.generatePath || (custom ? '/' : '/v1/images/generations')), {
    method: 'POST',
    headers: headers(provider, kind),
    body: JSON.stringify({
      model,
      prompt: input.prompt,
      ...(custom && input.negativePrompt ? { negative_prompt: input.negativePrompt } : {}),
      size: `${width}x${height}`,
      n: 1,
      ...(!custom && !String(model).startsWith('gpt-image') ? { response_format: 'b64_json' } : {}),
      ...(provider.requestBody || {}),
    }),
    signal,
  }, 600000);
  const image = custom
    ? (provider.responsePath ? provider.responsePath.split('.').reduce((item, key) => item?.[key], body) : body.data?.[0]?.b64_json || body.data?.[0]?.url || body.images?.[0] || body.image || body.url)
    : (body.data?.[0]?.b64_json || body.data?.[0]?.url || body.images?.[0]?.b64_json || body.images?.[0]?.url || body.images?.[0] || body.image || body.url);
  if (!image) throw new Error('生图接口没有返回图片。');
  return { dataUrl: await fetchImageAsDataUrl(asDataUrl(image), signal), revisedPrompt: body.data?.[0]?.revised_prompt };
}

async function testProvider(provider, mode) {
  if (!provider.baseUrl) throw new Error('请先填写接口地址。');
  const kind = provider.kind || 'openai';
  const timeout = 15000;
  const customHeaders = { ...(provider.headers || {}) };
  if (mode === 'image' && kind === 'comfyui') {
    await request(endpoint(provider.baseUrl, provider.systemStatsPath || '/system_stats'), { headers: customHeaders }, timeout);
    return 'ComfyUI 已连接。';
  }
  if (mode === 'image' && kind === 'sd-webui') {
    await request(endpoint(provider.baseUrl, provider.modelsPath || '/sdapi/v1/sd-models'), { headers: customHeaders }, timeout);
    return 'SD WebUI 已连接。';
  }
  if (kind === 'ollama') {
    const body = await request(endpoint(provider.baseUrl, provider.modelsPath || '/api/tags'), { headers: headers(provider, kind) }, timeout);
    return `Ollama 已连接${body.models?.length ? `，发现 ${body.models.length} 个模型` : ''}。`;
  }
  if (kind === 'anthropic') {
    await request(endpoint(provider.baseUrl, provider.modelsPath || '/v1/models'), { method: 'GET', headers: headers(provider, 'anthropic') }, timeout);
    return 'Anthropic 已连接。';
  }
  if (kind === 'gemini' || kind === 'gemini-image') {
    await request(endpoint(provider.baseUrl, provider.modelsPath || '/v1beta/models'), { method: 'GET', headers: headers(provider, kind === 'gemini-image' ? 'gemini-image' : 'gemini') }, timeout);
    return '服务商已连接。';
  }
  if (kind === 'openai' || kind === 'openai-image') {
    await request(endpoint(provider.baseUrl, provider.modelsPath || '/v1/models'), { method: 'GET', headers: headers(provider, kind) }, timeout);
    return '服务商已连接。';
  }
  return '地址格式有效；具体模型将在首次请求时验证。';
}

const DEFAULT_WINDOW_WIDTH = 1440;
const DEFAULT_WINDOW_HEIGHT = 940;
const MIN_WINDOW_WIDTH = 980;
const MIN_WINDOW_HEIGHT = 680;
const WINDOW_STATE_SAVE_DELAY_MS = 300;

function displayWorkArea(display) {
  const area = display?.workArea || display?.bounds;
  if (!area || !Number.isFinite(area.x) || !Number.isFinite(area.y) || !Number.isFinite(area.width) || !Number.isFinite(area.height)) return null;
  if (area.width <= 0 || area.height <= 0) return null;
  return { x: area.x, y: area.y, width: area.width, height: area.height };
}

function availableDisplays() {
  try {
    if (typeof screen === 'undefined' || !screen || typeof screen.getAllDisplays !== 'function') return [];
    return (screen.getAllDisplays() || [])
      .map((display) => ({ display, area: displayWorkArea(display) }))
      .filter((item) => item.area);
  } catch { return []; }
}

function primaryWorkArea(displays) {
  try {
    if (typeof screen !== 'undefined' && screen && typeof screen.getPrimaryDisplay === 'function') {
      const area = displayWorkArea(screen.getPrimaryDisplay());
      if (area) return area;
    }
  } catch { /* ignore */ }
  return displays[0]?.area || null;
}

function defaultWindowBounds(displays) {
  const area = primaryWorkArea(displays);
  if (!area) return { width: DEFAULT_WINDOW_WIDTH, height: DEFAULT_WINDOW_HEIGHT, isMaximized: false };
  return {
    x: Math.round(area.x + Math.max(0, (area.width - DEFAULT_WINDOW_WIDTH) / 2)),
    y: Math.round(area.y + Math.max(0, (area.height - DEFAULT_WINDOW_HEIGHT) / 2)),
    width: DEFAULT_WINDOW_WIDTH,
    height: DEFAULT_WINDOW_HEIGHT,
    isMaximized: false,
  };
}

function readWindowState() {
  try {
    const raw = JSON.parse(fsSync.readFileSync(windowStateFile(), 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const { x, y, width, height } = raw;
    if (![x, y, width, height].every((value) => typeof value === 'number' && Number.isFinite(value))) return null;
    if (width <= 0 || height <= 0) return null;
    return {
      x: Math.round(x),
      y: Math.round(y),
      width: Math.round(width),
      height: Math.round(height),
      isMaximized: raw.isMaximized === true,
    };
  } catch { return null; }
}

function resolveWindowBounds(saved, displays) {
  if (!saved) return defaultWindowBounds(displays);
  if (!displays.length) return defaultWindowBounds(displays);
  const widthCandidate = Math.max(MIN_WINDOW_WIDTH, saved.width);
  const heightCandidate = Math.max(MIN_WINDOW_HEIGHT, saved.height);
  const candidate = { x: saved.x, y: saved.y, width: widthCandidate, height: heightCandidate };
  let best = null;
  for (const { area } of displays) {
    const overlapWidth = Math.min(candidate.x + candidate.width, area.x + area.width) - Math.max(candidate.x, area.x);
    const overlapHeight = Math.min(candidate.y + candidate.height, area.y + area.height) - Math.max(candidate.y, area.y);
    if (overlapWidth < Math.min(120, candidate.width, area.width) || overlapHeight < Math.min(80, candidate.height, area.height)) continue;
    const overlap = overlapWidth * overlapHeight;
    if (!best || overlap > best.overlap) best = { area, overlap };
  }
  if (!best) return defaultWindowBounds(displays);
  const area = best.area;
  const width = Math.min(widthCandidate, Math.max(MIN_WINDOW_WIDTH, area.width));
  const height = Math.min(heightCandidate, Math.max(MIN_WINDOW_HEIGHT, area.height));
  const x = Math.min(Math.max(candidate.x, area.x), area.x + Math.max(0, area.width - width));
  const y = Math.min(Math.max(candidate.y, area.y), area.y + Math.max(0, area.height - height));
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height), isMaximized: saved.isMaximized === true };
}

function saveWindowState(win) {
  try {
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return;
    let bounds = null;
    try { if (typeof win.getNormalBounds === 'function') bounds = win.getNormalBounds(); } catch { /* ignore */ }
    if (!bounds && typeof win.getBounds === 'function') bounds = win.getBounds();
    if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every((value) => typeof value === 'number' && Number.isFinite(value))) return;
    if (bounds.width <= 0 || bounds.height <= 0) return;
    const state = {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
      isMaximized: typeof win.isMaximized === 'function' ? Boolean(win.isMaximized()) : false,
    };
    const file = windowStateFile();
    fsSync.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    fsSync.writeFileSync(temp, JSON.stringify(state, null, 2), 'utf8');
    fsSync.renameSync(temp, file);
  } catch { /* ignore */ }
}

function createWindow() {
  const displays = availableDisplays();
  const restored = resolveWindowBounds(readWindowState(), displays);
  const windowOptions = {
    width: restored.width,
    height: restored.height,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    backgroundColor: '#f2f4f7',
    title: 'Mingle AI',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // D02/D03：把“开发工具”标记交给 preload（沙盒 preload 不能直接读 process.env），正式环境为 0。
      additionalArguments: [`--mingle-dev-tools=${DEV_TOOLS ? '1' : '0'}`],
    },
  };
  if (Number.isFinite(restored.x) && Number.isFinite(restored.y)) { windowOptions.x = restored.x; windowOptions.y = restored.y; }
  const window = new BrowserWindow(windowOptions);
  mainWindow = window;
  activeGeneration = false;
  allowCloseWhileGenerating = false;
  let saveTimer = null;
  const scheduleSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveTimer = null; saveWindowState(window); }, WINDOW_STATE_SAVE_DELAY_MS);
  };
  const flushSave = () => {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    saveWindowState(window);
  };
  window.on('move', scheduleSave);
  window.on('resize', scheduleSave);
  window.on('maximize', scheduleSave);
  window.on('unmaximize', scheduleSave);
  window.on('close', (event) => {
    flushSave();
    if (activeGeneration && !allowCloseWhileGenerating) {
      event.preventDefault();
      const choice = dialog.showMessageBoxSync(window, {
        type: 'warning',
        title: '正在生成回复',
        message: '当前对话还在生成回复。',
        detail: '现在退出会中断本轮生成；已经输出的内容会尽量保存。确定要退出吗？',
        buttons: ['继续生成', '停止并退出'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (choice === 1) {
        allowCloseWhileGenerating = true;
        window.close();
      }
    }
  });
  window.on('closed', () => {
    activeGeneration = false;
    allowCloseWhileGenerating = false;
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (mainWindow === window) mainWindow = null;
  });
  window.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  // 只允许主窗口停留在应用自己的 dist/index.html；外链仍由 window.open → setWindowOpenHandler → 系统浏览器处理。
  window.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedAppUrl(url, APP_INDEX_PATH, DEV_URL)) {
      event.preventDefault();
      console.warn(`[security] blocked main-frame navigation: ${String(url).slice(0, 200)}`);
    }
  });
  window.webContents.on('will-redirect', (event, url) => {
    if (!isAllowedAppUrl(url, APP_INDEX_PATH, DEV_URL)) {
      event.preventDefault();
      console.warn(`[security] blocked redirect: ${String(url).slice(0, 200)}`);
    }
  });
  window.webContents.on('console-message', (...args) => {
    try {
      let level; let message; let line = 0; let source = '';
      const second = args[1];
      if (second && typeof second === 'object') {
        ({ level, message, lineNumber: line, sourceId: source } = second);
      } else {
        [, level, message, line, source] = args;
      }
      const levelText = typeof level === 'string' ? level : (level >= 3 ? 'error' : level === 2 ? 'warning' : 'info');
      if (levelText === 'info' || levelText === 'debug' || levelText === 'log') return;
      pushConsoleLog({ time: new Date().toISOString(), level: levelText, message: String(message ?? '').slice(0, 2000), line: Number(line) || 0, source: String(source || '').slice(0, 300) });
    } catch { /* ignore */ }
  });
  window.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(window, {
      type: 'warning',
      title: '有未保存的修改',
      message: '当前页面还有未保存的修改。',
      detail: '离开后这些修改将丢失，确定放弃并离开吗？',
      buttons: ['放弃修改并离开', '留在这里'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (choice === 0) event.preventDefault();
  });
  if (DEV_URL) {
    // D03：开发模式下加载 Vite dev server（React/CSS 改动 HMR，不用每次 build + 重启）。
    window.loadURL(DEV_URL).catch((error) => console.warn(`[dev] 加载 ${DEV_URL} 失败：${error?.message || error}`));
  } else {
    window.loadFile(APP_INDEX_PATH);
  }
  try { window.webContents.setZoomFactor(1.15); } catch { /* ignore */ }
  if (restored.isMaximized) { try { window.maximize(); } catch { /* ignore */ } }
  // D01：测试实例可最小化启动，避免抢用户窗口；仍可通过 CDP 调试。
  if (DEV_MINIMIZED) setTimeout(() => { try { window.minimize(); } catch { /* ignore */ } }, 500);
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

/* ---------------- 便携数据目录：旧数据迁移 ---------------- */
function legacyMigrationPlan() {
  if (!dataRootInfo) return null;
  const sourceDir = dataRootInfo.defaultUserDataDir;
  const targetDir = dataRootInfo.dir;
  if (!sourceDir || !targetDir || path.resolve(sourceDir) === path.resolve(targetDir)) return null;
  return dataPaths.buildMigrationPlan({
    sourceDir,
    targetDir,
    exists: (file) => fsSync.existsSync(file),
  });
}

/** 供设置页展示：旧数据位置、是否可迁移、是否已拒绝/已迁移。 */
function legacyMigrationStatus() {
  const plan = legacyMigrationPlan();
  const marker = dataPaths.readMigrationMarker(dataRootInfo.dir);
  const base = {
    sourceDir: dataRootInfo.defaultUserDataDir,
    targetDir: dataRootInfo.dir,
    legacyHasState: false,
    targetHasState: false,
    available: false,
    declined: Boolean(marker && marker.declinedAt),
    migrated: Boolean(marker && marker.migratedAt),
    items: [],
    reason: 'unavailable',
  };
  if (!plan) return base;
  return {
    ...base,
    sourceDir: plan.sourceDir,
    targetDir: plan.targetDir,
    legacyHasState: plan.sourceHasState,
    targetHasState: plan.targetHasState,
    // available 取决于目标是否还没有 state.json；拒绝标记只决定首次启动是否再次询问。
    available: dataRootInfo.mode === 'portable' && plan.shouldPrompt,
    items: plan.items.map((item) => item.name),
    reason: plan.reason,
  };
}

function fallbackAfterMigrationFailure(error) {
  const message = error?.message || String(error);
  console.error(`[data-root] 旧数据迁移失败，回退到系统用户目录：${message}`);
  try {
    app.setPath('userData', dataRootInfo.defaultUserDataDir);
    try { app.setPath('sessionData', dataRootInfo.defaultUserDataDir); } catch { /* ignore */ }
    dataRootInfo = {
      ...dataRootInfo,
      dir: dataRootInfo.defaultUserDataDir,
      mode: 'appdata',
      modeLabel: dataPaths.DATA_MODE_LABELS.appdata,
      fallbackCode: 'migration-failed',
      fallbackReason: `旧数据迁移失败（${message}），已回退到系统用户目录，旧数据保持不变。`,
      sessionDataDir: '',
      sessionDataApplied: false,
    };
    try { dataPaths.ensureDataLayoutSync(dataRootInfo.dir); } catch { /* ignore */ }
  } catch { /* 回退设置失败时继续启动，设置页会显示原因 */ }
  try {
    dialog.showMessageBoxSync({
      type: 'error',
      title: '旧数据迁移失败',
      message: '旧数据迁移失败，本次已回退到系统用户目录。',
      detail: `${message}\n\n旧数据目录保持不变，可稍后在设置页重试迁移。`,
      buttons: ['知道了'],
      noLink: true,
    });
  } catch { /* ignore */ }
}

/** 首次以便携目录启动时，如目标没有 state.json 而旧 AppData 有，则询问是否复制旧数据。 */
async function maybeOfferLegacyMigration() {
  if (!dataRootInfo || dataRootInfo.mode !== 'portable') return;
  const plan = legacyMigrationPlan();
  if (!plan || !plan.shouldPrompt) return;
  let marker = null;
  try { marker = dataPaths.readMigrationMarker(dataRootInfo.dir); } catch { /* ignore */ }
  if (marker && marker.declinedAt) return;
  let choice = 1;
  try {
    choice = dialog.showMessageBoxSync({
      type: 'question',
      title: '迁移旧数据',
      message: '检测到旧版本的用户数据',
      detail: [
        `旧数据位置：${plan.sourceDir}`,
        `便携数据目录：${plan.targetDir}`,
        '',
        '将复制 state.json、images、avatars、backups、plugins、plugin-data、plugins-registry.json、plugin-vars.json、window-state.json（仅复制存在的项目）。',
        '旧数据目录会保留，不会删除。',
        '',
        '注意：API Key 由 Windows 用户/机器绑定加密，换电脑或换用户可能无法解密，需要重新填写。',
        '',
        '是否把旧数据迁移到便携目录？',
      ].join('\n'),
      buttons: ['迁移旧数据', '使用新的便携数据'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
  } catch {
    choice = 1;
  }
  if (choice !== 0) {
    try {
      dataPaths.writeMigrationMarker(dataRootInfo.dir, { declinedAt: new Date().toISOString(), sourceDir: plan.sourceDir });
    } catch { /* 标记写入失败只影响下次是否再次询问，不影响启动 */ }
    return;
  }
  try {
    const result = await dataPaths.runMigrationPlan(plan);
    try {
      dataPaths.writeMigrationMarker(dataRootInfo.dir, {
        migratedAt: new Date().toISOString(),
        sourceDir: plan.sourceDir,
        items: result.copied,
      });
    } catch { /* ignore */ }
    console.log(`[data-root] 已迁移旧数据：${result.copied.join(', ')}`);
  } catch (error) {
    fallbackAfterMigrationFailure(error);
  }
}

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return;
  // 便携目录首次启动：在读取任何 state.json 之前询问是否迁移旧 AppData 数据
  try { await maybeOfferLegacyMigration(); } catch { /* ignore */ }
  // 启动时清理上次异常退出遗留的临时状态文件；失败不影响启动
  try { await cleanupStaleStateTemps(); } catch { /* ignore */ }
  Menu.setApplicationMenu(null);
  protocol.handle('mingle-image', async (request) => {
    try {
      const url = new URL(request.url);
      if (url.hostname !== 'images' && url.hostname !== 'avatars') return new Response('Not found', { status: 404 });
      const name = path.basename(decodeURIComponent(url.pathname.replace(/^\/+/, '')));
      const filePath = path.join(url.hostname === 'avatars' ? avatarsDir() : imagesDir(), name);
      const ext = path.extname(name).toLowerCase();
      const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
      const data = await fs.readFile(filePath);
      return new Response(data, {
        headers: {
          'Content-Type': mime,
          'Content-Length': String(data.length),
          // 不使用 immutable：避免某次异常/旧文件内容被浏览器永久缓存
          'Cache-Control': 'no-cache',
        },
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
  protocol.handle('mingle-plugin', async (request) => {
    try {
      const url = new URL(request.url);
      const id = validPluginId(url.hostname);
      if (!id) return new Response('Not found', { status: 404 });
      const rel = safeZipRelPath(decodeURIComponent(url.pathname.replace(/^\/+/, '')));
      if (!rel) return new Response('Not found', { status: 404 });
      const root = path.resolve(pluginsDir(), id);
      const full = path.resolve(root, ...rel.split('/'));
      if (!full.startsWith(root + path.sep)) return new Response('Not found', { status: 404 });
      const data = await fs.readFile(full);
      return new Response(data, { headers: { 'Content-Type': mimeOfFile(rel), 'Cache-Control': 'no-cache' } });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
  protocol.handle('mingle-plugin-file', async (request) => {
    try {
      const url = new URL(request.url);
      const id = validPluginId(url.hostname);
      if (!id) return new Response('Not found', { status: 404 });
      const segs = url.pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
      if (segs.length < 3) return new Response('Not found', { status: 404 });
      const scope = segs[0] === 'global' ? 'global' : 'chat';
      const chatId = safePluginSegment(segs[1], '_');
      const rel = safeZipRelPath(segs.slice(2).join('/'));
      if (!rel) return new Response('Not found', { status: 404 });
      const base = scope === 'global' ? path.join(pluginDataDir(id), 'global') : path.join(pluginDataDir(id), 'chat', chatId);
      const full = path.resolve(base, ...rel.split('/'));
      if (!full.startsWith(path.resolve(base) + path.sep)) return new Response('Not found', { status: 404 });
      const data = await fs.readFile(full);
      return new Response(data, { headers: { 'Content-Type': mimeOfFile(rel), 'Cache-Control': 'public, max-age=31536000, immutable' } });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
  trustedHandle('state:load', loadState);
  trustedHandle('state:save', (_event, state) => {
    // 串行化并原子写入：先写临时文件再替换，避免读到写了一半的 JSON
    saveChain = saveChain.catch(() => {}).then(async () => {
      await fs.mkdir(path.dirname(stateFile()), { recursive: true });
      const prepared = await protect(state, false);
      const content = JSON.stringify(prepared, null, 2);
      const temp = `${stateFile()}.${process.pid}.tmp`;
      await fs.writeFile(temp, content, 'utf8');
      await renameWithRetry(temp, stateFile());
      // 返回图片 / 头像 id → 文件名映射，渲染进程据此把新资源切到本地文件并释放 base64
      const files = {};
      for (const image of prepared.images || []) {
        if (image && image.id && image.file) files[image.id] = image.file;
      }
      const avatarFiles = {};
      for (const persona of prepared.personas || []) {
        if (persona && persona.id && persona.avatarFile) avatarFiles[persona.id] = persona.avatarFile;
      }
      // 群成员头像：key 为 `${groupId}:${memberId}`，渲染进程据此回填 member.avatarFile。
      const groupAvatarFiles = {};
      for (const { group, member } of groupAvatarMembers(prepared)) {
        if (group && group.id && member && member.id && member.avatarFile) groupAvatarFiles[`${group.id}:${member.id}`] = member.avatarFile;
      }
      const result = { ok: true, files, avatarFiles, groupAvatarFiles };
      // 自动备份在后台队列中执行，不阻塞本次保存 IPC 返回
      noteStateSavedForAutoBackup();
      return result;
    });
    return saveChain;
  });
  trustedHandle('provider:test', (_event, provider, mode) => testProvider(provider, mode));
  trustedHandle('provider:models', (_event, provider) => listModels(provider));

  // chat:event 兼容原有协议：delta 事件仍带字符串 delta（纯推理增量时为 ''），并可能附带 reasoningDelta；
  // done 事件保留 content，并新增 reasoning 与 finishReason（服务商未返回时为 null）。
  trustedHandle('chat:start', async (event, requestId, provider, messages, options) => {
    const controller = new AbortController();
    jobs.set(requestId, controller);
    const sender = event.sender;
    const emit = (payload) => { if (!sender.isDestroyed()) sender.send('chat:event', { requestId, ...payload }); };
    try {
      const result = await streamChatWithRetry(provider, messages, options || {}, (delta, reasoningDelta) => {
        const payload = { type: 'delta', delta: delta || '' };
        if (reasoningDelta) payload.reasoningDelta = reasoningDelta;
        emit(payload);
      }, controller.signal);
      emit({ type: 'done', content: result.content || '', reasoning: result.reasoning || '', finishReason: result.finishReason || null, usage: result.usage || null });
      return { ok: true };
    } catch (error) {
      if (controller.signal.aborted || error?.cancelled) { emit({ type: 'aborted' }); return { ok: false, cancelled: true }; }
      const message = formatChatError(error);
      emit({ type: 'error', message });
      return { ok: false, error: message };
    } finally { jobs.delete(requestId); }
  });
  trustedOn('chat:cancel', (_event, requestId) => { const controller = jobs.get(requestId); if (controller) controller.abort(); });

  trustedHandle('chat:complete', async (_event, provider, messages, options) => {
    try {
      const result = await streamChatWithRetry(provider, messages, options || {}, () => {});
      return { ok: true, content: result.content || '', reasoning: result.reasoning || '', finishReason: result.finishReason || null, usage: result.usage || null };
    } catch (error) {
      return { ok: false, error: formatChatError(error) };
    }
  });
  trustedHandle('image:start', async (event, requestId, provider, input) => {
    const controller = new AbortController();
    jobs.set(requestId, controller);
    const sender = event.sender;
    const emit = (payload) => { if (!sender.isDestroyed()) sender.send('image:event', { requestId, ...payload }); };
    try {
      const result = await generateImage(provider, input, controller.signal, (message) => emit({ type: 'progress', message }), (info) => {
        controller.comfyJob = info;
        if (controller.signal.aborted) void cancelComfyQueuedTask(info.provider, info.promptId, info.headers);
      });
      return { ok: true, result };
    } catch (error) {
      if (controller.signal.aborted || error?.cancelled) { emit({ type: 'cancelled' }); return { ok: false, cancelled: true }; }
      return { ok: false, error: error?.message || String(error) };
    } finally { jobs.delete(requestId); }
  });
  trustedOn('image:cancel', (_event, requestId) => {
    const controller = jobs.get(requestId);
    if (!controller) return;
    const job = controller.comfyJob;
    controller.abort();
    if (job) void cancelComfyQueuedTask(job.provider, job.promptId, job.headers);
  });

  trustedHandle('image:save', async (_event, image, suggestedName) => {
    let bytes = null;
    let ext = 'png';
    if (typeof image === 'string' && image.startsWith('data:image/')) {
      bytes = Buffer.from(image.slice(image.indexOf(',') + 1), 'base64');
      if (image.startsWith('data:image/jpeg')) ext = 'jpg'; else if (image.startsWith('data:image/webp')) ext = 'webp';
    } else if (typeof image === 'string' && /^https?:\/\//i.test(image)) {
      bytes = Buffer.from(await (await fetch(image)).arrayBuffer());
    } else if (image && typeof image === 'object') {
      if (image.file) {
        const name = path.basename(String(image.file));
        const e = path.extname(name).toLowerCase();
        ext = e === '.jpg' || e === '.jpeg' ? 'jpg' : e === '.webp' ? 'webp' : 'png';
        bytes = await fs.readFile(path.join(imagesDir(), name));
      } else if (typeof image.dataUrl === 'string' && image.dataUrl.startsWith('data:image/')) {
        bytes = Buffer.from(image.dataUrl.slice(image.dataUrl.indexOf(',') + 1), 'base64');
        if (image.dataUrl.startsWith('data:image/jpeg')) ext = 'jpg'; else if (image.dataUrl.startsWith('data:image/webp')) ext = 'webp';
      } else if (/^https?:\/\//i.test(image.url || '')) {
        bytes = Buffer.from(await (await fetch(image.url)).arrayBuffer());
      }
    }
    if (!bytes || !bytes.length) throw new Error('图片数据无效。');
    const fallback = suggestedName || `mingle-image.${ext}`;
    const result = await dialog.showSaveDialog({ defaultPath: fallback, filters: [{ name: 'PNG 图片', extensions: ['png'] }, { name: 'JPEG 图片', extensions: ['jpg', 'jpeg'] }, { name: 'WebP 图片', extensions: ['webp'] }] });
    if (result.canceled || !result.filePath) return false;
    await fs.writeFile(result.filePath, bytes);
    return true;
  });

  trustedHandle('conversation:export', async (_event, payload) => {
    const { filename, content } = payload || {};
    if (typeof content !== 'string') throw new Error('导出内容无效。');
    const result = await dialog.showSaveDialog({ defaultPath: filename || 'conversation.md', filters: [{ name: 'Markdown', extensions: ['md'] }, { name: '纯文本', extensions: ['txt'] }, { name: 'JSON', extensions: ['json'] }, { name: '全部文件', extensions: ['*'] }] });
    if (result.canceled || !result.filePath) return false;
    await fs.writeFile(result.filePath, content, 'utf8');
    return true;
  });

  trustedHandle('file:import', async (_event, options = {}) => {
    const textExts = ['txt', 'md', 'markdown', 'json', 'csv', 'log', 'yaml', 'yml'];
    const extraExts = Array.isArray(options?.extensions) ? options.extensions.map((ext) => String(ext).replace(/^\./, '').toLowerCase()).filter(Boolean) : [];
    const allExts = [...new Set([...textExts, ...extraExts])];
    const result = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: '支持的文件', extensions: allExts }] });
    if (result.canceled || !result.filePaths?.[0]) return null;
    const filePath = result.filePaths[0];
    const stat = await fs.stat(filePath);
    const name = path.basename(filePath);
    const ext = path.extname(name).slice(1).toLowerCase();
    const mime = ext === 'txt' || ext === 'log' ? 'text/plain' : ext === 'md' || ext === 'markdown' ? 'text/markdown' : ext === 'json' ? 'application/json' : ext === 'csv' ? 'text/csv' : ext === 'pdf' ? 'application/pdf' : ext === 'docx' ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : ext === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : ext === 'pptx' ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation' : 'application/octet-stream';
    if (textExts.includes(ext) && stat.size <= 512 * 1024) {
      return { name, size: stat.size, mime, content: await fs.readFile(filePath, 'utf8') };
    }
    if (stat.size > 64 * 1024 * 1024) throw new Error('文件超过 64MB，暂不支持导入。');
    return { name, size: stat.size, mime, base64: (await fs.readFile(filePath)).toString('base64') };
  });

  trustedHandle('plugin:directory', () => pluginsDir());
  trustedHandle('plugin:open', async () => {
    const dir = pluginsDir();
    await fs.mkdir(dir, { recursive: true });
    const error = await shell.openPath(dir);
    if (error) throw new Error(error);
    return dir;
  });
  trustedHandle('plugin:list', () => pluginList());
  trustedHandle('plugin:install', () => pluginInstallFromDialog());
  trustedHandle('plugin:uninstall', (_event, pluginId) => pluginUninstall(pluginId));
  trustedHandle('plugin:set-enabled', (_event, pluginId, enabled) => pluginSetEnabled(pluginId, enabled));
  trustedHandle('plugin:set-config', (_event, pluginId, config) => pluginSetConfig(pluginId, config));
  trustedHandle('plugin:reset-config', (_event, pluginId) => pluginResetConfig(pluginId));
  trustedHandle('plugin:read', (_event, pluginId, relPath, encoding) => pluginReadFile(pluginId, relPath, encoding));
  trustedHandle('plugin:file', (_event, pluginId, payload) => pluginFileOp(pluginId, payload));
  trustedHandle('plugin:vars-load', () => pluginVarsLoad());
  trustedHandle('plugin:vars-save', (_event, vars) => pluginVarsSave(vars));
  trustedHandle('backup:export', (_event, state) => backupExport(state));
  trustedHandle('backup:import', () => backupImport());
  trustedHandle('backup:auto-list', () => listAutoBackups());
  trustedHandle('backup:auto-create', () => createAutoBackup('manual'));
  trustedHandle('backup:auto-restore', (_event, id) => restoreAutoBackup(id));
  trustedHandle('backup:auto-delete', (_event, id) => deleteAutoBackup(id));
  trustedHandle('feedback:export', async (event, payload = {}) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    const now = new Date();
    const stampText = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
    const result = await dialog.showSaveDialog(win, {
      title: '导出使用反馈 / 报错诊断包',
      defaultPath: `Mingle-AI-feedback-${stampText}.zip`,
      filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
    });
    if (result.canceled || !result.filePath) return { cancelled: true };
    const report = payload.report && typeof payload.report === 'object' ? payload.report : {};
    const feedbackText = [
      `Mingle AI 使用反馈 / 报错诊断包`,
      `导出时间：${now.toLocaleString('zh-CN')}`,
      `问题类型：${payload.category || '未选择'}`,
      `问题描述：`,
      String(payload.description || '（用户未填写描述）'),
      '',
      `App 版本：${app.getVersion()}`,
      `系统：${process.platform} ${process.arch} · ${os.release()}`,
      `Electron：${process.versions.electron} · Chrome：${process.versions.chrome} · Node：${process.versions.node}`,
      `包含当前对话：${payload.includeSession ? '是' : '否'}`,
      `包含界面截图：${payload.includeScreenshot ? '是' : '否'}`,
      '说明：接口密钥、自定义请求头、请求体中的敏感值不会包含在诊断包里。',
    ].join('\n');
    const files = [];
    const add = (name, data) => files.push({ name, data: Buffer.isBuffer(data) ? data : Buffer.from(String(data ?? ''), 'utf8') });
    add('feedback.txt', feedbackText);
    add('report.json', JSON.stringify({
      exportedAt: now.toISOString(),
      app: { version: app.getVersion(), name: app.getName(), electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
      system: { platform: process.platform, arch: process.arch, osRelease: os.release(), locale: app.getLocale() },
      consoleLogs: consoleLogs.slice(),
      ...report,
    }, null, 2));
    add('console-log.txt', consoleLogs.length
      ? consoleLogs.map((item) => `[${item.time}] [${item.level}] ${item.message}${item.source ? ` (${item.source}:${item.line})` : ''}`).join('\n')
      : '（没有捕获到控制台错误/警告）');
    if (payload.includeScreenshot) {
      try {
        const image = await event.sender.capturePage();
        if (image && !image.isEmpty()) add('screenshot.png', image.toPNG());
      } catch { /* 截图失败不影响导出 */ }
    }
    try {
      await fs.writeFile(result.filePath, makeZipBuffer(files));
      return { ok: true, path: result.filePath, files: files.map((item) => item.name) };
    } catch (error) {
      throw new Error(`写入反馈包失败：${error?.message || error}`);
    }
  });
  trustedHandle('image:delete-file', async (_event, name) => {
    const safe = path.basename(String(name || ''));
    if (!safe || safe === '.' || safe === '..') return false;
    try { await fs.unlink(path.join(imagesDir(), safe)); return true; } catch { return false; }
  });
  trustedHandle('image:read-data', async (_event, target) => {
    const raw = typeof target === 'string' ? target : (target && typeof target === 'object' ? target.file : '');
    const safe = path.basename(String(raw || ''));
    if (!safe || safe === '.' || safe === '..') return '';
    try {
      const bytes = await fs.readFile(path.join(imagesDir(), safe));
      const ext = path.extname(safe).toLowerCase();
      const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
      return `data:${mime};base64,${bytes.toString('base64')}`;
    } catch { return ''; }
  });
  trustedHandle('image:cleanup', async (_event, keepFiles) => {
    const keep = new Set((Array.isArray(keepFiles) ? keepFiles : []).map((name) => path.basename(String(name))));
    let dirents = [];
    try { dirents = await fs.readdir(imagesDir(), { withFileTypes: true }); } catch { dirents = []; }
    let removed = 0;
    for (const dirent of dirents) {
      if (!dirent.isFile() || keep.has(dirent.name)) continue;
      try { await fs.unlink(path.join(imagesDir(), dirent.name)); removed += 1; } catch { /* ignore */ }
    }
    return removed;
  });
  trustedHandle('app:data-dir', () => app.getPath('userData'));
  trustedHandle('app:data-root-info', () => ({
    ...dataRootInfo,
    dir: app.getPath('userData'),
    legacy: legacyMigrationStatus(),
  }));
  trustedHandle('app:open-data-dir', async () => {
    const dir = app.getPath('userData');
    await fs.mkdir(dir, { recursive: true });
    const error = await shell.openPath(dir);
    if (error) throw new Error(error);
    return dir;
  });
  trustedHandle('app:comfy-detect', async () => {
    try {
      return await dataPaths.detectComfyUI({ fetchImpl: globalThis.fetch, timeoutMs: 1800 });
    } catch (error) {
      return {
        reachable: false,
        url: '',
        stats: null,
        attempts: [],
        error: `检测 ComfyUI 失败：${error?.message || error}。请稍后重试，或填写自定义地址。`,
      };
    }
  });
  trustedHandle('app:migrate-legacy-data', async () => {
    if (dataRootInfo.mode !== 'portable') {
      return { ok: false, error: '当前不是便携数据目录，无需迁移旧数据。' };
    }
    const plan = legacyMigrationPlan();
    if (!plan || !plan.shouldPrompt) {
      return { ok: false, error: '没有可迁移的旧数据，或当前数据目录已有 state.json。' };
    }
    try {
      const result = await dataPaths.runMigrationPlan(plan);
      try {
        dataPaths.writeMigrationMarker(dataRootInfo.dir, {
          migratedAt: new Date().toISOString(),
          sourceDir: plan.sourceDir,
          items: result.copied,
        });
      } catch { /* ignore */ }
      return { ok: true, ...result };
    } catch (error) {
      return { ok: false, error: error?.message || String(error) };
    }
  });
  trustedOn('app:generating', (event, active) => {
    if (mainWindow && event.sender === mainWindow.webContents) activeGeneration = Boolean(active);
  });
  trustedHandle('window:set-zoom', (event, zoom) => {
    const value = Math.min(1.6, Math.max(0.8, Number(zoom) || 1));
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) { try { win.webContents.setZoomFactor(value); } catch { /* ignore */ } }
    return value;
  });
  trustedHandle('window:set-fullscreen', (event, flag) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return false;
    try { win.setFullScreen(Boolean(flag)); return win.isFullScreen(); }
    catch { return false; }
  });
  trustedHandle('window:minimize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    if (!win) return false;
    try { win.minimize(); return true; } catch { return false; }
  });
  trustedHandle('clipboard:write', (_event, text) => { clipboard.writeText(String(text ?? '')); return true; });

  trustedHandle('character:export', async (_event, persona) => {
    if (!persona || typeof persona !== 'object') throw new Error('角色数据无效。');
    const safeName = String(persona.name || 'character').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || 'character';
    const result = await dialog.showSaveDialog({ defaultPath: `${safeName}.character.json`, filters: [{ name: '角色卡 JSON', extensions: ['json'] }] });
    if (result.canceled || !result.filePath) return false;
    const card = {
      format: 'mingle-character-card',
      version: 1,
      name: persona.name,
      avatar: persona.avatar || '',
      color: persona.color,
      category: persona.category,
      description: persona.description,
      personality: persona.personality,
      systemPrompt: persona.systemPrompt,
      greetings: persona.greetings,
      exampleMessages: persona.exampleMessages,
      voice: persona.voice,
      imageStyle: persona.imageStyle,
    };
    await fs.writeFile(result.filePath, JSON.stringify(card, null, 2), 'utf8');
    return true;
  });
  trustedHandle('character:pick-file', async () => {
    const result = await dialog.showOpenDialog(mainWindow || undefined, {
      properties: ['openFile'],
      filters: [{ name: '角色卡（PNG / JSON）', extensions: ['png', 'json'] }],
    });
    if (result.canceled || !result.filePaths?.[0]) return null;
    const filePath = result.filePaths[0];
    const data = await fs.readFile(filePath);
    return { name: path.basename(filePath), base64: data.toString('base64') };
  });
  trustedHandle('character:import', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: '角色卡 JSON', extensions: ['json'] }] });
    if (result.canceled || !result.filePaths?.[0]) return null;
    let data;
    try { data = JSON.parse(await fs.readFile(result.filePaths[0], 'utf8')); } catch { throw new Error('文件不是有效的 JSON 角色卡。'); }
    if (!data || typeof data !== 'object' || Array.isArray(data) || !data.name) throw new Error('角色卡缺少 name 字段。');
    return data;
  });

  createWindow();
  // 后台初始化自动备份：超过 24 小时没有自动备份时创建 startup 备份，并启动 30 分钟检查定时器
  void initAutoBackupScheduler().catch((error) => {
    try { console.warn(`[auto-backup] 初始化自动备份调度失败：${error?.message || error}`); } catch { /* ignore */ }
  });
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('before-quit', () => {
  autoBackupQuitting = true;
  if (autoBackupTimer) {
    clearInterval(autoBackupTimer);
    autoBackupTimer = null;
  }
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
