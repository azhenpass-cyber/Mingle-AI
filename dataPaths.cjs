'use strict';

/**
 * 数据根目录解析、分类目录创建、旧数据迁移与 ComfyUI 本机探测的纯逻辑模块。
 * 不依赖 Electron，可在 Node 下单独测试（见 scripts/test-data-root.mjs）。
 */

const path = require('node:path');
const fsSync = require('node:fs');
const fsPromises = require('node:fs/promises');

/** 便携数据目录下会自动创建的分类目录。 */
const DATA_SUBDIRS = ['images', 'avatars', 'backups', 'plugins', 'plugin-data', 'logs', 'cache'];

/** 旧数据迁移清单：目录与文件。state.json 放在最后复制，避免迁移中断时目标看起来“已有数据”。 */
const MIGRATION_DIRS = ['images', 'avatars', 'backups', 'plugins', 'plugin-data'];
const MIGRATION_FILES = ['plugins-registry.json', 'plugin-vars.json', 'window-state.json', 'state.json'];
const LEGACY_MIGRATION_ITEMS = [...MIGRATION_DIRS, ...MIGRATION_FILES];
const MIGRATION_MARKER = '.legacy-migration.json';

/** 数据目录模式对应的中文说明。 */
const DATA_MODE_LABELS = {
  env: '环境变量目录（MINGLE_USER_DATA_DIR）',
  portable: '便携目录（解压目录下）',
  appdata: '系统用户目录（AppData）',
};

/** 本机 ComfyUI 常见地址，按顺序探测；不扫描磁盘、不启动 ComfyUI。 */
const DEFAULT_COMFY_URLS = ['http://127.0.0.1:8188', 'http://127.0.0.1:8189', 'http://127.0.0.1:8190'];
const COMFY_STATS_PATH = '/system_stats';

function safeResolve(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  try { return path.resolve(raw); } catch { return raw; }
}

/** 判断目录是否位于系统/安装目录（Program Files、Windows、AppData\Local\Programs 等）。 */
function isSystemOrInstallDirectory(dir, options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const raw = String(dir ?? '').trim();
  if (!raw) return false;
  let resolved;
  try { resolved = path.resolve(raw); } catch { return false; }
  const roots = [];
  const add = (value) => {
    const item = String(value ?? '').trim();
    if (!item) return;
    try { roots.push(path.resolve(item)); } catch { /* ignore */ }
  };
  if (platform === 'win32') {
    add(env.ProgramFiles);
    add(env.ProgramW6432);
    add(env['ProgramFiles(x86)']);
    add(env.SystemRoot || env.windir);
    if (env.LOCALAPPDATA) {
      add(path.join(env.LOCALAPPDATA, 'Programs'));
      add(path.join(env.LOCALAPPDATA, 'WindowsApps'));
    }
    // 环境变量缺失时也按 Windows 常见路径判断。
    add('C:\\Program Files');
    add('C:\\Program Files (x86)');
    add('C:\\Windows');
  } else {
    add('/Applications');
    add('/System');
  }
  const insensitive = platform === 'win32' || platform === 'darwin';
  const normalize = (value) => (insensitive ? value.toLowerCase() : value);
  const target = normalize(resolved);
  return roots.some((root) => {
    const base = normalize(root);
    return target === base || target.startsWith(base + path.sep);
  });
}

/** 尝试在目录里创建并删除一个临时探针文件；只能说明当前时刻可写。 */
function canWriteDirectory(dir) {
  const target = safeResolve(dir);
  if (!target) return false;
  const probe = path.join(target, `.mingle-write-test-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
  try {
    fsSync.mkdirSync(target, { recursive: true });
    fsSync.writeFileSync(probe, 'ok');
    fsSync.unlinkSync(probe);
    return true;
  } catch {
    try { fsSync.unlinkSync(probe); } catch { /* ignore */ }
    return false;
  }
}

/**
 * 复制旧数据目录的 Chromium `Local State`，用于便携目录的 sessionData 解密 safeStorage 密钥。
 * 只在目标缺失时复制，不覆盖已有文件；失败不阻塞启动。
 */
function copyLegacyLocalState(sourceDir, targetDir) {
  const source = safeResolve(sourceDir);
  const target = safeResolve(targetDir);
  if (!source || !target || source === target) return false;
  const from = path.join(source, 'Local State');
  const to = path.join(target, 'Local State');
  try {
    if (!fsSync.existsSync(from) || fsSync.existsSync(to)) return false;
    fsSync.mkdirSync(target, { recursive: true });
    fsSync.copyFileSync(from, to);
    return true;
  } catch {
    return false;
  }
}

/**
 * 规划数据根目录。
 * 优先级：MINGLE_USER_DATA_DIR > 打包版 exeDir/data（可写且非系统目录） > Electron 默认 userData。
 */
function planDataRoot(options = {}) {
  const envDir = safeResolve(options.envDir);
  const defaultUserDataDir = safeResolve(options.defaultUserDataDir);
  const execPath = String(options.execPath ?? '');
  const portableDir = execPath ? path.join(path.dirname(execPath), 'data') : '';
  const isPackaged = options.isPackaged === true;
  const platform = options.platform || process.platform;
  const isSystemDir = typeof options.isSystemDir === 'function'
    ? options.isSystemDir
    : (dir) => isSystemOrInstallDirectory(dir, { platform, env: options.env });
  const canWrite = typeof options.canWriteDir === 'function'
    ? options.canWriteDir
    : canWriteDirectory;

  const base = {
    envDir,
    portableDir,
    defaultUserDataDir,
    isPackaged,
  };

  if (envDir) {
    return { ...base, root: envDir, mode: 'env', fallbackCode: '', fallbackReason: '' };
  }
  if (!isPackaged) {
    return { ...base, root: defaultUserDataDir, mode: 'appdata', fallbackCode: '', fallbackReason: '' };
  }
  if (!portableDir) {
    return {
      ...base,
      root: defaultUserDataDir,
      mode: 'appdata',
      fallbackCode: 'no-exec-path',
      fallbackReason: '无法确定程序所在目录，已回退到系统用户目录。',
    };
  }
  const exeDir = path.dirname(execPath);
  if (isSystemDir(exeDir)) {
    return {
      ...base,
      root: defaultUserDataDir,
      mode: 'appdata',
      fallbackCode: 'system-dir',
      fallbackReason: '程序位于系统或安装目录（Program Files / Windows / AppData\\Local\\Programs 等），已回退到系统用户目录。',
    };
  }
  if (!canWrite(portableDir)) {
    return {
      ...base,
      root: defaultUserDataDir,
      mode: 'appdata',
      fallbackCode: 'not-writable',
      fallbackReason: '解压目录不可写，已回退到系统用户目录。',
    };
  }
  return { ...base, root: portableDir, mode: 'portable', fallbackCode: '', fallbackReason: '' };
}

/** 同步创建全部分类目录（必须在 app ready 前使用，失败由调用方回退）。 */
function ensureDataLayoutSync(root) {
  const target = safeResolve(root);
  if (!target) throw new Error('数据目录为空。');
  fsSync.mkdirSync(target, { recursive: true });
  for (const name of DATA_SUBDIRS) fsSync.mkdirSync(path.join(target, name), { recursive: true });
  return target;
}

function migrationMarkerPath(root) {
  return path.join(safeResolve(root), MIGRATION_MARKER);
}

function readMigrationMarker(root) {
  try {
    const raw = JSON.parse(fsSync.readFileSync(migrationMarkerPath(root), 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  } catch {
    return null;
  }
}

function writeMigrationMarker(root, payload) {
  const target = safeResolve(root);
  if (!target) throw new Error('数据目录为空。');
  fsSync.mkdirSync(target, { recursive: true });
  const data = { ...(payload && typeof payload === 'object' ? payload : {}), at: new Date().toISOString() };
  fsSync.writeFileSync(migrationMarkerPath(target), JSON.stringify(data, null, 2), 'utf8');
  return data;
}

/**
 * 生成旧数据迁移计划（纯函数，仅通过 exists 判断，不读写文件）。
 * 只有旧目录存在 state.json 且目标目录还没有 state.json 时才需要迁移；只列出存在的项目。
 */
function buildMigrationPlan(options = {}) {
  const sourceDir = safeResolve(options.sourceDir);
  const targetDir = safeResolve(options.targetDir);
  const exists = typeof options.exists === 'function' ? options.exists : (file) => fsSync.existsSync(file);
  const plan = {
    sourceDir,
    targetDir,
    items: [],
    skipped: [],
    shouldPrompt: false,
    reason: '',
    sourceHasState: false,
    targetHasState: false,
  };
  if (!sourceDir || !targetDir) {
    plan.reason = 'invalid-paths';
    return plan;
  }
  plan.sourceHasState = exists(path.join(sourceDir, 'state.json'));
  plan.targetHasState = exists(path.join(targetDir, 'state.json'));
  if (plan.targetHasState) {
    plan.reason = 'target-has-state';
    return plan;
  }
  if (!plan.sourceHasState) {
    plan.reason = 'no-legacy-state';
    return plan;
  }
  for (const name of LEGACY_MIGRATION_ITEMS) {
    const source = path.join(sourceDir, name);
    if (!exists(source)) {
      plan.skipped.push(name);
      continue;
    }
    plan.items.push({
      name,
      source,
      target: path.join(targetDir, name),
      kind: MIGRATION_DIRS.includes(name) ? 'dir' : 'file',
    });
  }
  plan.shouldPrompt = plan.items.some((item) => item.name === 'state.json');
  plan.reason = plan.shouldPrompt ? 'available' : 'no-items';
  return plan;
}

async function copyDirectoryMerge(sourceDir, targetDir, relativeName, context) {
  const { fsImpl, copiedFiles, skipped } = context;
  await fsImpl.mkdir(targetDir, { recursive: true });
  const entries = await fsImpl.readdir(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      skipped.push(`${relativeName}/${entry.name}`);
      continue;
    }
    const source = path.join(sourceDir, entry.name);
    const target = path.join(targetDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirectoryMerge(source, target, `${relativeName}/${entry.name}`, context);
    } else if (entry.isFile()) {
      try {
        await fsImpl.copyFile(source, target, fsSync.constants.COPYFILE_EXCL);
        copiedFiles.push(`${relativeName}/${entry.name}`);
      } catch (error) {
        if (error && error.code === 'EEXIST') skipped.push(`${relativeName}/${entry.name}`);
        else throw error;
      }
    }
  }
}

/**
 * 按迁移计划复制文件；只复制目标不存在的项目，不删除旧目录。
 * state.json 在清单末尾，前面的项目复制失败时目标不会出现 state.json。
 */
async function runMigrationPlan(plan, options = {}) {
  const fsImpl = options.fsImpl || fsPromises;
  if (!plan || !Array.isArray(plan.items) || !plan.shouldPrompt) throw new Error('没有可迁移的旧数据。');
  if (!plan.sourceDir || !plan.targetDir) throw new Error('迁移路径无效。');
  const context = { fsImpl, copiedFiles: [], skipped: [] };
  const copied = [];
  const skipped = [];
  for (const item of plan.items) {
    try {
      if (item.kind === 'dir') {
        await copyDirectoryMerge(item.source, item.target, item.name, context);
        copied.push(item.name);
      } else {
        await fsImpl.mkdir(path.dirname(item.target), { recursive: true });
        try {
          await fsImpl.copyFile(item.source, item.target, fsSync.constants.COPYFILE_EXCL);
          copied.push(item.name);
        } catch (error) {
          if (error && error.code === 'EEXIST') skipped.push(item.name);
          else throw error;
        }
      }
    } catch (error) {
      throw new Error(`迁移 ${item.name} 失败：${error?.message || error}`);
    }
  }
  skipped.push(...context.skipped);
  return { copied, skipped, copiedFiles: context.copiedFiles };
}

function comfyStatsUrl(baseUrl) {
  const base = String(baseUrl ?? '').trim().replace(/\/+$/, '');
  return base ? `${base}${COMFY_STATS_PATH}` : '';
}

/**
 * 依次探测 ComfyUI 的 /system_stats。fetch 可注入，便于无界面测试。
 * 每个请求使用独立 AbortController 短超时；失败不会抛出到调用方之外（本函数自身不抛）。
 */
async function detectComfyUI(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const candidates = Array.isArray(options.candidates) && options.candidates.length
    ? options.candidates.map((item) => String(item ?? '').trim().replace(/\/+$/, '')).filter(Boolean)
    : DEFAULT_COMFY_URLS.slice();
  const timeoutMs = Math.max(50, Number(options.timeoutMs) || 1800);
  const attempts = [];
  if (typeof fetchImpl !== 'function') {
    return {
      reachable: false,
      url: '',
      stats: null,
      attempts,
      error: '当前运行环境不支持网络请求，无法检测 ComfyUI；请填写自定义地址。',
    };
  }
  for (const base of candidates) {
    const statsUrl = comfyStatsUrl(base);
    if (!statsUrl) continue;
    const controller = new AbortController();
    const timer = setTimeout(() => { try { controller.abort(); } catch { /* ignore */ } }, timeoutMs);
    try {
      const response = await fetchImpl(statsUrl, {
        method: 'GET',
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!response || !response.ok) {
        attempts.push({ url: base, ok: false, status: response?.status || 0, error: `HTTP ${response?.status || 0}` });
        continue;
      }
      let stats = null;
      try {
        stats = await response.json();
      } catch {
        attempts.push({ url: base, ok: false, status: response.status, error: '响应不是有效 JSON' });
        continue;
      }
      attempts.push({ url: base, ok: true, status: response.status });
      return { reachable: true, url: base, stats, attempts, error: '' };
    } catch (error) {
      const aborted = error?.name === 'AbortError' || error?.code === 'ABORT_ERR';
      attempts.push({
        url: base,
        ok: false,
        status: 0,
        error: aborted ? 'timeout' : (error?.code || error?.message || 'request-failed'),
      });
    } finally {
      clearTimeout(timer);
    }
  }
  const attempted = attempts.map((item) => item.url).filter(Boolean).join('、') || candidates.join('、');
  return {
    reachable: false,
    url: '',
    stats: null,
    attempts,
    error: `未检测到本机 ComfyUI（已尝试 ${attempted}）。请先启动 ComfyUI 后重试，或填写自定义地址。`,
  };
}

module.exports = {
  DATA_SUBDIRS,
  LEGACY_MIGRATION_ITEMS,
  MIGRATION_MARKER,
  DATA_MODE_LABELS,
  DEFAULT_COMFY_URLS,
  COMFY_STATS_PATH,
  isSystemOrInstallDirectory,
  canWriteDirectory,
  copyLegacyLocalState,
  planDataRoot,
  ensureDataLayoutSync,
  buildMigrationPlan,
  runMigrationPlan,
  migrationMarkerPath,
  readMigrationMarker,
  writeMigrationMarker,
  comfyStatsUrl,
  detectComfyUI,
};
