'use strict';

// 安全加固公共模块（纯 CJS，不依赖 Electron，便于 scripts/test-security.mjs 无 GUI 单测）。
// 主进程 main.cjs 负责把这里的判定接入导航拦截、IPC 包装与插件 ZIP 解析。

const path = require('node:path');
const zlib = require('node:zlib');
const { fileURLToPath } = require('node:url');

/* ---------------- 导航 / IPC 来源校验 ---------------- */

function normalizePathForCompare(value) {
  const resolved = path.resolve(String(value || ''));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * 规范化开发服务器地址（D03）：只接受带端口的本机回环 http(s) 地址，其它一律返回空串。
 * 仅用于 MINGLE_DEV_URL 的开发模式；正式运行时该环境变量不应设置。
 */
function normalizeDevUrl(raw) {
  try {
    const text = String(raw || '').trim();
    if (!text) return '';
    const url = new URL(text);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!['127.0.0.1', 'localhost', '::1'].includes(host)) return '';
    if (!url.port) return '';
    return `${url.origin}${url.pathname || '/'}`;
  } catch {
    return '';
  }
}

/** 页面 URL 是否落在指定的开发服务器地址（同源、同路径；忽略 hash/query）。 */
function isAllowedDevUrl(rawUrl, devUrl) {
  const dev = normalizeDevUrl(devUrl);
  if (!dev) return false;
  try {
    const target = new URL(String(rawUrl || ''));
    if (target.protocol !== 'http:' && target.protocol !== 'https:') return false;
    const host = target.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!['127.0.0.1', 'localhost', '::1'].includes(host)) return false;
    const base = new URL(dev);
    if (target.origin !== base.origin) return false;
    const strip = (value) => String(value || '/').replace(/\/+$/, '') || '/';
    return strip(target.pathname) === strip(base.pathname);
  } catch {
    return false;
  }
}

/**
 * 只允许应用自己的 dist/index.html（file://，允许 hash/query；拒绝 UNC、其它 file 路径与自定义协议）。
 * 传入 devUrl（D03 开发模式）时，也允许该回环开发地址本身；devUrl 为空时行为与之前完全一致。
 * 任何解析异常一律返回 false（失败关闭）。
 */
function isAllowedAppUrl(rawUrl, appIndexPath, devUrl = '') {
  if (devUrl && isAllowedDevUrl(rawUrl, devUrl)) return true;
  try {
    if (typeof appIndexPath !== 'string' || !appIndexPath.trim()) return false;
    const url = new URL(String(rawUrl || ''));
    if (url.protocol !== 'file:') return false;
    if (url.hostname) return false; // 拒绝 file://server/share 这类 UNC 形式
    const actual = fileURLToPath(url); // 会解码 %20 等，并去掉 hash/query
    // index.html/、index.html/. 这类带尾分隔符的写法不是同一资源（path.resolve 会吞掉尾分隔符，需单独拒绝）。
    if (/[\\/]$/.test(actual) !== /[\\/]$/.test(String(appIndexPath))) return false;
    return normalizePathForCompare(actual) === normalizePathForCompare(appIndexPath);
  } catch {
    return false;
  }
}

/**
 * 判断两个 WebFrameMain 是否指向同一个主 frame。
 * 正常情况下是同一引用；Electron 不同版本/包装层下若引用不同，
 * 退回比较 processId + routingId（子 frame 的 routingId 与主 frame 不同）。
 */
function sameWebFrame(frame, mainFrame) {
  if (frame === mainFrame) return true;
  const ids = [frame && frame.processId, frame && frame.routingId, mainFrame && mainFrame.processId, mainFrame && mainFrame.routingId];
  if (!ids.every((id) => typeof id === 'number' && Number.isFinite(id))) return false;
  return frame.processId === mainFrame.processId && frame.routingId === mainFrame.routingId;
}

/**
 * IPC 来源校验：必须来自当前主窗口 webContents 的主 frame，且该 frame 的 URL 是应用自己的 dist/index.html
 * （或开发模式下配置的 MINGLE_DEV_URL 本机地址）。
 * 窗口为空/已销毁、sender 不是主窗口、senderFrame 为空/不是主 frame、URL 不在允许范围或任何异常，均返回 false。
 */
function isTrustedIpcSender(event, mainWindow, appIndexPath, devUrl = '') {
  try {
    if (!event || !mainWindow) return false;
    if (typeof mainWindow.isDestroyed === 'function' && mainWindow.isDestroyed()) return false;
    const contents = mainWindow.webContents;
    if (!contents) return false;
    if (typeof contents.isDestroyed === 'function' && contents.isDestroyed()) return false;
    if (!event.sender || event.sender !== contents) return false;
    const frame = event.senderFrame;
    const mainFrame = contents.mainFrame;
    if (!frame || !mainFrame) return false;
    if (typeof frame.isDestroyed === 'function' && frame.isDestroyed()) return false;
    if (typeof mainFrame.isDestroyed === 'function' && mainFrame.isDestroyed()) return false;
    if (!sameWebFrame(frame, mainFrame)) return false;
    return isAllowedAppUrl(frame.url, appIndexPath, devUrl);
  } catch {
    return false;
  }
}

/* ---------------- 插件 ZIP 解析与上限 ---------------- */

const MAX_ZIP_FILE_BYTES = 64 * 1024 * 1024; // 压缩包文件大小上限
const MAX_ZIP_ENTRY_BYTES = 32 * 1024 * 1024; // 单条目解压上限
const MAX_ZIP_TOTAL_BYTES = 256 * 1024 * 1024; // 总解压上限（沿用）
const MAX_ZIP_RATIO = 500; // 压缩比上限
const MAX_ZIP_ENTRIES = 20000; // 条目数上限（沿用）
const ZIP_RATIO_SLACK_BYTES = 1024 * 1024; // 压缩比判定的固定宽容量，避免误伤小文件

function safeZipRelPath(value) {
  const rel = String(value || '').replace(/\\/g, '/').replace(/^\.?\//, '');
  if (!rel || rel.startsWith('/') || /^[A-Za-z]:/.test(rel) || rel.includes('\0') || rel.split('/').some((part) => part === '..' || part === '')) return '';
  return rel;
}

function inflateZipEntry(raw, declaredSize, name) {
  if (Number.isFinite(declaredSize) && declaredSize > MAX_ZIP_ENTRY_BYTES) {
    throw new Error(`压缩包内单个文件过大：${name}`);
  }
  let data;
  try {
    // 中央目录声明的未压缩大小可以伪造，maxOutputLength 是真正的兜底。
    data = zlib.inflateRawSync(raw, { maxOutputLength: MAX_ZIP_ENTRY_BYTES });
  } catch (error) {
    if (error && (error.code === 'ERR_BUFFER_TOO_LARGE' || error.code === 'ERR_OUT_OF_RANGE')) {
      throw new Error(`压缩包解压后体积过大：${name}`);
    }
    throw new Error('压缩包条目解压失败。');
  }
  if (raw.length > 0 && data.length > raw.length * MAX_ZIP_RATIO + ZIP_RATIO_SLACK_BYTES) {
    throw new Error('压缩包压缩比异常，已拒绝。');
  }
  return data;
}

function readZipEntries(buffer, { maxEntries = MAX_ZIP_ENTRIES, maxBytes = MAX_ZIP_TOTAL_BYTES } = {}) {
  if (!Buffer.isBuffer(buffer)) throw new Error('不是有效的 ZIP 压缩包。');
  if (buffer.length > MAX_ZIP_FILE_BYTES) throw new Error('插件包文件过大。');
  let eocd = -1;
  const minPos = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= minPos; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 ZIP 压缩包。');
  const count = buffer.readUInt16LE(eocd + 10);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  if (count > maxEntries) throw new Error('压缩包内文件数量过多。');
  const entries = [];
  let offset = cdOffset;
  let total = 0;
  for (let n = 0; n < count; n += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('压缩包目录损坏。');
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const compSize = buffer.readUInt32LE(offset + 20);
    const declaredSize = buffer.readUInt32LE(offset + 24);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    if (offset + 46 + nameLen > buffer.length) throw new Error('压缩包目录损坏。');
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLen).replace(/\\/g, '/');
    offset += 46 + nameLen + extraLen + commentLen;
    if (flags & 0x1) throw new Error('不支持加密的 ZIP 压缩包。');
    if (!name || name.endsWith('/')) continue;
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('压缩包条目损坏。');
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > buffer.length) throw new Error('压缩包条目超出文件范围。');
    const raw = buffer.subarray(dataStart, dataStart + compSize);
    let data;
    if (method === 0) {
      // 存储条目不会经过 inflate，同样要限制单条目大小。
      if (raw.length > MAX_ZIP_ENTRY_BYTES || declaredSize > MAX_ZIP_ENTRY_BYTES) throw new Error(`压缩包内单个文件过大：${name}`);
      data = Buffer.from(raw);
    } else if (method === 8) {
      data = inflateZipEntry(raw, declaredSize, name);
    } else {
      throw new Error(`不支持的 ZIP 压缩方式：${method}`);
    }
    total += data.length;
    if (total > maxBytes) throw new Error('压缩包解压后体积过大。');
    entries.push({ name: name.replace(/^\.?\//, ''), data });
  }
  return entries;
}

module.exports = {
  isAllowedAppUrl,
  normalizeDevUrl,
  isAllowedDevUrl,
  isTrustedIpcSender,
  safeZipRelPath,
  readZipEntries,
  MAX_ZIP_FILE_BYTES,
  MAX_ZIP_ENTRY_BYTES,
  MAX_ZIP_TOTAL_BYTES,
  MAX_ZIP_RATIO,
  MAX_ZIP_ENTRIES,
};
