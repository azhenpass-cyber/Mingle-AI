/**
 * 声明式内容包（.minglepack）核心模块。
 *
 * 设计目标：
 * - 纯数据格式：JSON 文本，不包含也不执行任何脚本；
 * - 可声明角色、预设、世界书、正则与图片资源；
 * - 导入前完成路径穿越、重复项、资源类型/大小、清单一致性等校验；
 * - 复用现有 normalize 函数（cardimport / characters / library / texttools）；
 * - 不依赖 Node 专属模块，浏览器渲染进程和 Node 测试均可直接使用。
 *
 * 容器说明：当前核心只处理单文件 JSON 容器（扩展名 .minglepack），
 * 不解析 ZIP。后续 UI 若接入 ZIP，需要先使用现有解压/限额逻辑把成员取出，
 * 再把解析后的对象或 JSON 文本交给本模块，不能把未知压缩包直接当作可信数据。
 *
 * 安全边界：本模块只做数据解析、校验、规范化与序列化，不会执行包内文本、
 * 不会加载外部脚本、不会访问网络，也不会写入文件系统。
 */

import { cardToPersona, isCharacterCardPayload } from './cardimport.js';
import { normalizePersona } from './characters.js';
import { normalizePreset, normalizeWorldBook, presetImportFromRaw } from './library.js';
import { normalizeRegexImport, regexRuleError } from './texttools.js';

export const CONTENT_PACK_FORMAT = 'mingle-content-pack';
export const CONTENT_PACK_FORMAT_VERSION = 1;
export const CONTENT_PACK_EXTENSION = '.minglepack';
/** 角色图片字段中引用包内资源时使用的前缀，例如 minglepack://assets/avatar.png */
export const CONTENT_PACK_ASSET_SCHEME = 'minglepack://';

const JSON_MEDIA_TYPE = 'application/json';
const MANIFEST_KEYS = new Set(['name', 'version', 'author', 'license', 'description', 'createdAt', 'contents']);
const CONTENT_ITEM_KEYS = new Set(['path', 'role', 'bytes', 'mediaType']);
const FILE_KEYS = new Set(['path', 'encoding', 'data']);
const ROOT_KEYS = new Set(['format', 'formatVersion', 'manifest', 'files']);
const ROLE_ORDER = Object.freeze(Object.assign(Object.create(null), { character: 0, preset: 1, worldbook: 2, regex: 3, asset: 4 }));
const CONTENT_ROLES = ['character', 'preset', 'worldbook', 'regex'];
const ROLE_PREFIX = Object.freeze(Object.assign(Object.create(null), {
  character: 'character/', preset: 'preset/', worldbook: 'worldbook/', regex: 'regex/', asset: 'assets/',
}));

/** 只允许位图格式；SVG（可能携带脚本）、HTML、JS 等一律拒绝。 */
const IMAGE_TYPES = Object.freeze(Object.assign(Object.create(null), {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  bmp: 'image/bmp',
}));
const IMAGE_EXT = Object.freeze(Object.assign(Object.create(null), {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
}));

/**
 * 默认资源上限。调用方可用 options.limits 调低（不能调高）。
 * 注意：ZIP 容器不在本模块处理范围内；如果 UI 后续接入 ZIP，必须在解压阶段
 * 另行限制压缩包大小、单条目大小、总解压大小与压缩比，防止 ZIP 炸弹。
 */
export const CONTENT_PACK_LIMITS = Object.freeze({
  maxPackBytes: 128 * 1024 * 1024,
  maxFiles: 128,
  maxCharacters: 16,
  maxPresets: 16,
  maxWorldbooks: 32,
  maxRegexRules: 500,
  maxAssets: 64,
  maxJsonFileBytes: 8 * 1024 * 1024,
  maxJsonTotalBytes: 16 * 1024 * 1024,
  maxAssetBytes: 12 * 1024 * 1024,
  maxAssetTotalBytes: 64 * 1024 * 1024,
  maxJsonDepth: 40,
  maxJsonNodes: 1000000,
  maxPathLength: 200,
  maxPathSegments: 8,
  maxNameLength: 80,
  maxVersionLength: 40,
  maxAuthorLength: 80,
  maxLicenseLength: 120,
  maxDescriptionLength: 1000,
  maxRegexPatternLength: 20000,
});

const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const DESCRIPTION_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export class ContentPackError extends Error {
  constructor(message, code = 'CONTENT_PACK_ERROR', details = []) {
    super(message);
    this.name = 'ContentPackError';
    this.code = code;
    this.details = Array.isArray(details) ? details : [];
  }
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function toArray(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function utf8ByteLength(text) {
  return textEncoder.encode(String(text)).length;
}

function base64MaxLength(maxBytes) {
  return Math.ceil(maxBytes / 3) * 4;
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function decodeBase64Strict(text, maxBytes) {
  const value = String(text ?? '');
  if (value.length > base64MaxLength(maxBytes)) return { error: 'too_large' };
  if (!BASE64_RE.test(value)) return { error: 'invalid' };
  let binary;
  try {
    binary = atob(value);
  } catch {
    return { error: 'invalid' };
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  // 拒绝非规范 base64（例如尾部填充位非零），保证导出后的字节稳定可逆。
  if (bytesToBase64(bytes) !== value) return { error: 'invalid' };
  return { bytes };
}

function startsWithBytes(bytes, signature) {
  if (bytes.length < signature.length) return false;
  for (let i = 0; i < signature.length; i += 1) {
    if (bytes[i] !== signature[i]) return false;
  }
  return true;
}

function asciiAt(bytes, offset, length) {
  if (bytes.length < offset + length) return '';
  let text = '';
  for (let i = 0; i < length; i += 1) text += String.fromCharCode(bytes[offset + i]);
  return text;
}

function sniffImageMediaType(bytes) {
  if (startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 6) {
    const gif = asciiAt(bytes, 0, 6);
    if (gif === 'GIF87a' || gif === 'GIF89a') return 'image/gif';
  }
  if (bytes.length >= 12 && asciiAt(bytes, 0, 4) === 'RIFF' && asciiAt(bytes, 8, 4) === 'WEBP') return 'image/webp';
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
  if (bytes.length >= 12 && asciiAt(bytes, 4, 4) === 'ftyp') {
    const brand = asciiAt(bytes, 8, 4).toLowerCase();
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
  }
  return '';
}

function parseImageDataUrl(value) {
  const text = String(value ?? '');
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]*)$/i.exec(text);
  if (!match) return null;
  let mediaType = match[1].toLowerCase();
  if (mediaType === 'image/jpg') mediaType = 'image/jpeg';
  return { mediaType, base64: match[2].replace(/\s+/g, '') };
}

function addError(errors, code, message, path) {
  errors.push(path ? { code, message, path } : { code, message });
}

function addWarning(warnings, code, message, path) {
  warnings.push(path ? { code, message, path } : { code, message });
}

function resolveLimits(overrides) {
  const resolved = { ...CONTENT_PACK_LIMITS };
  if (!isObject(overrides)) return resolved;
  for (const key of Object.keys(resolved)) {
    const value = Number(overrides[key]);
    if (!Number.isFinite(value) || value <= 0) continue;
    resolved[key] = Math.min(CONTENT_PACK_LIMITS[key], Math.max(1, Math.floor(value)));
  }
  return resolved;
}

function pathProblem(value, limits) {
  if (typeof value !== 'string' || !value) return { code: 'PATH_INVALID', message: '文件路径不能为空。' };
  if (value.length > limits.maxPathLength) return { code: 'PATH_INVALID', message: `文件路径超过 ${limits.maxPathLength} 个字符上限。` };
  if (CONTROL_RE.test(value)) return { code: 'PATH_INVALID', message: '文件路径包含控制字符。' };
  if (value.includes('\\')) return { code: 'PATH_INVALID', message: '文件路径不能使用反斜杠。' };
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) return { code: 'PATH_INVALID', message: '文件路径不能是绝对路径。' };
  const segments = value.split('/');
  if (segments.length > limits.maxPathSegments) return { code: 'PATH_INVALID', message: `文件路径层级超过 ${limits.maxPathSegments} 层上限。` };
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') return { code: 'PATH_INVALID', message: '文件路径不能包含空段、"." 或 ".."。' };
    if (!/^[A-Za-z0-9._-]+$/.test(segment)) return { code: 'PATH_INVALID', message: '文件路径只能使用 ASCII 字母、数字、点、下划线和连字符。' };
    if (segment.startsWith('.') || segment.endsWith('.')) return { code: 'PATH_INVALID', message: '文件路径段不能以点开头或结尾。' };
    if (WINDOWS_RESERVED_RE.test(segment)) return { code: 'PATH_INVALID', message: `文件路径不能使用 Windows 保留名「${segment}」。` };
  }
  return null;
}

function roleForPath(path) {
  if (typeof path !== 'string') return '';
  const first = path.split('/')[0];
  if (first === 'assets') return 'asset';
  return CONTENT_ROLES.includes(first) ? first : '';
}

function assetMediaTypeFromPath(path) {
  const name = String(path || '').slice(String(path || '').lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return '';
  return IMAGE_TYPES[name.slice(dot + 1).toLowerCase()] || '';
}

function expectedMediaTypeForRole(role, path) {
  if (role === 'asset') return assetMediaTypeFromPath(path);
  return JSON_MEDIA_TYPE;
}

function scanJsonValue(root, limits, errors, rootPath = 'pack') {
  const stack = [{ value: root, depth: 0, path: rootPath }];
  let nodes = 0;
  while (stack.length) {
    const item = stack.pop();
    nodes += 1;
    if (nodes > limits.maxJsonNodes) {
      addError(errors, 'PACK_JSON_LIMIT', `JSON 节点数量超过 ${limits.maxJsonNodes} 个上限。`, rootPath);
      return false;
    }
    if (item.depth > limits.maxJsonDepth) {
      addError(errors, 'PACK_JSON_LIMIT', `JSON 嵌套深度超过 ${limits.maxJsonDepth} 层上限。`, rootPath);
      return false;
    }
    const value = item.value;
    if (value === null || typeof value !== 'object') continue;
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i -= 1) {
        stack.push({ value: value[i], depth: item.depth + 1, path: `${item.path}[${i}]` });
      }
      continue;
    }
    for (const key of Object.keys(value)) {
      if (key === '__proto__' || key === 'prototype' || key === 'constructor') {
        addError(errors, 'PACK_KEY_FORBIDDEN', `内容包含禁止的字段名「${key}」。`, item.path ? `${item.path}.${key}` : key);
        return false;
      }
      stack.push({ value: value[key], depth: item.depth + 1, path: item.path ? `${item.path}.${key}` : key });
    }
  }
  return true;
}

function readPackInput(input, limits, errors) {
  if (typeof input === 'string') {
    if (input.length > limits.maxPackBytes || utf8ByteLength(input) > limits.maxPackBytes) {
      addError(errors, 'PACK_TOO_LARGE', `内容包文本超过 ${limits.maxPackBytes} 字节上限。`);
      return null;
    }
    try {
      return JSON.parse(input);
    } catch {
      addError(errors, 'PACK_JSON_INVALID', '内容包不是有效的 JSON 文本。');
      return null;
    }
  }
  if (input instanceof Uint8Array) {
    if (input.byteLength > limits.maxPackBytes) {
      addError(errors, 'PACK_TOO_LARGE', `内容包文件超过 ${limits.maxPackBytes} 字节上限。`);
      return null;
    }
    try {
      return JSON.parse(textDecoder.decode(input));
    } catch {
      addError(errors, 'PACK_JSON_INVALID', '内容包文件不是有效的 UTF-8 JSON。');
      return null;
    }
  }
  if (input instanceof ArrayBuffer) {
    return readPackInput(new Uint8Array(input), limits, errors);
  }
  if (isObject(input)) return input;
  addError(errors, 'PACK_INPUT_INVALID', '内容包必须是 JSON 文本、Uint8Array、ArrayBuffer 或对象。');
  return null;
}

function normalizeManifestFields(raw, limits, errors) {
  const out = {};
  const readText = (key, maxLength, required) => {
    const value = raw[key];
    if (value === undefined || value === null) {
      if (required) addError(errors, 'MANIFEST_FIELD', `manifest.${key} 不能为空。`, `manifest.${key}`);
      return undefined;
    }
    if (typeof value !== 'string') {
      addError(errors, 'MANIFEST_FIELD', `manifest.${key} 必须是字符串。`, `manifest.${key}`);
      return undefined;
    }
    const text = value.trim();
    if (!text) {
      if (required) addError(errors, 'MANIFEST_FIELD', `manifest.${key} 不能为空。`, `manifest.${key}`);
      return undefined;
    }
    if (text.length > maxLength) {
      addError(errors, 'MANIFEST_FIELD', `manifest.${key} 超过 ${maxLength} 个字符上限。`, `manifest.${key}`);
      return undefined;
    }
    if (CONTROL_RE.test(text)) {
      addError(errors, 'MANIFEST_FIELD', `manifest.${key} 包含控制字符。`, `manifest.${key}`);
      return undefined;
    }
    return text;
  };
  const name = readText('name', limits.maxNameLength, true);
  if (name !== undefined) out.name = name;
  const version = readText('version', limits.maxVersionLength, true);
  if (version !== undefined) out.version = version;
  const author = readText('author', limits.maxAuthorLength, true);
  if (author !== undefined) out.author = author;
  const license = readText('license', limits.maxLicenseLength, false);
  if (license !== undefined) out.license = license;
  const description = raw.description;
  if (description !== undefined && description !== null) {
    if (typeof description !== 'string') {
      addError(errors, 'MANIFEST_FIELD', 'manifest.description 必须是字符串。', 'manifest.description');
    } else {
      const text = description.trim();
      if (text) {
        if (text.length > limits.maxDescriptionLength) {
          addError(errors, 'MANIFEST_FIELD', `manifest.description 超过 ${limits.maxDescriptionLength} 个字符上限。`, 'manifest.description');
        } else if (DESCRIPTION_CONTROL_RE.test(text)) {
          addError(errors, 'MANIFEST_FIELD', 'manifest.description 包含非法控制字符。', 'manifest.description');
        } else {
          out.description = text;
        }
      }
    }
  }
  const createdAt = readText('createdAt', 40, false);
  if (createdAt !== undefined) out.createdAt = createdAt;
  return out;
}

function validateContents(rawContents, limits, errors) {
  if (!Array.isArray(rawContents)) {
    addError(errors, 'CONTENTS_INVALID', 'manifest.contents 必须是数组。', 'manifest.contents');
    return null;
  }
  if (rawContents.length === 0) {
    addError(errors, 'CONTENTS_EMPTY', '内容清单不能为空。', 'manifest.contents');
    return null;
  }
  if (rawContents.length > limits.maxFiles) {
    addError(errors, 'FILE_COUNT_LIMIT', `内容清单超过 ${limits.maxFiles} 个文件上限。`, 'manifest.contents');
    return null;
  }
  const contents = [];
  const seen = new Set();
  for (let index = 0; index < rawContents.length; index += 1) {
    const item = rawContents[index];
    const basePath = `manifest.contents[${index}]`;
    if (!isObject(item)) {
      addError(errors, 'CONTENTS_INVALID', '内容清单项必须是对象。', basePath);
      continue;
    }
    for (const key of Object.keys(item)) {
      if (!CONTENT_ITEM_KEYS.has(key)) addError(errors, 'PACK_UNKNOWN_FIELD', `内容清单项包含未知字段「${key}」。`, `${basePath}.${key}`);
    }
    const path = item.path;
    const problem = pathProblem(path, limits);
    if (problem) {
      addError(errors, problem.code, problem.message, `${basePath}.path`);
      continue;
    }
    const role = item.role;
    if (!ROLE_PREFIX[role]) {
      addError(errors, 'CONTENTS_INVALID', `内容清单项角色无效：${String(role)}。`, `${basePath}.role`);
      continue;
    }
    const first = path.split('/')[0];
    if (first !== (role === 'asset' ? 'assets' : role)) {
      addError(errors, 'PATH_ROLE_MISMATCH', `文件路径「${path}」与内容角色「${role}」不一致。`, `${basePath}.path`);
      continue;
    }
    const mediaType = expectedMediaTypeForRole(role, path);
    if (!mediaType) {
      addError(errors, 'ASSET_TYPE', `不支持的资源类型或扩展名：${path}`, `${basePath}.path`);
      continue;
    }
    if (role !== 'asset' && !path.toLowerCase().endsWith('.json')) {
      addError(errors, 'PATH_EXTENSION', `内容清单中的「${role}」文件必须使用 .json 扩展名：${path}`, `${basePath}.path`);
      continue;
    }
    if (item.mediaType !== mediaType) {
      addError(errors, 'CONTENT_MEDIA_TYPE', `文件「${path}」声明的 mediaType「${String(item.mediaType)}」与期望值「${mediaType}」不一致。`, `${basePath}.mediaType`);
      continue;
    }
    if (!Number.isInteger(item.bytes) || item.bytes < 0) {
      addError(errors, 'CONTENTS_INVALID', `文件「${path}」的 bytes 必须是非负整数。`, `${basePath}.bytes`);
      continue;
    }
    if (role === 'asset' && item.bytes > limits.maxAssetBytes) {
      addError(errors, 'ASSET_TOO_LARGE', `资源「${path}」超过 ${limits.maxAssetBytes} 字节上限。`, `${basePath}.bytes`);
    }
    if (role !== 'asset' && item.bytes > limits.maxJsonFileBytes) {
      addError(errors, 'FILE_TOO_LARGE', `内容文件「${path}」超过 ${limits.maxJsonFileBytes} 字节上限。`, `${basePath}.bytes`);
    }
    const lower = path.toLowerCase();
    if (seen.has(lower)) {
      addError(errors, 'PATH_DUPLICATE', `内容清单包含重复路径：${path}`, `${basePath}.path`);
      continue;
    }
    seen.add(lower);
    contents.push({ path, role, bytes: item.bytes, mediaType });
  }
  return contents;
}

function validateFiles(rawFiles, contents, limits, errors) {
  if (!Array.isArray(rawFiles)) {
    addError(errors, 'FILES_INVALID', 'files 必须是数组。', 'files');
    return null;
  }
  if (rawFiles.length === 0) {
    addError(errors, 'FILES_INVALID', 'files 不能为空。', 'files');
    return null;
  }
  if (rawFiles.length > limits.maxFiles) {
    addError(errors, 'FILE_COUNT_LIMIT', `文件数量超过 ${limits.maxFiles} 个上限。`, 'files');
    return null;
  }
  const declared = new Map(contents.map((item) => [item.path, item]));
  const records = new Map();
  const seen = new Set();
  let totalJsonBytes = 0;
  let totalAssetBytes = 0;
  let assetFileCount = 0;

  for (let index = 0; index < rawFiles.length; index += 1) {
    const item = rawFiles[index];
    const basePath = `files[${index}]`;
    if (!isObject(item)) {
      addError(errors, 'FILE_INVALID', '文件项必须是对象。', basePath);
      continue;
    }
    for (const key of Object.keys(item)) {
      if (!FILE_KEYS.has(key)) addError(errors, 'PACK_UNKNOWN_FIELD', `文件项包含未知字段「${key}」。`, `${basePath}.${key}`);
    }
    const path = item.path;
    const problem = pathProblem(path, limits);
    if (problem) {
      addError(errors, problem.code, problem.message, `${basePath}.path`);
      continue;
    }
    const lower = path.toLowerCase();
    if (seen.has(lower)) {
      addError(errors, 'PATH_DUPLICATE', `文件数组包含重复路径：${path}`, `${basePath}.path`);
      continue;
    }
    seen.add(lower);
    const content = declared.get(path);
    if (!content) {
      addError(errors, 'FILE_UNDECLARED', `文件「${path}」未在 manifest.contents 中声明。`, `${basePath}.path`);
      continue;
    }
    if (item.encoding !== 'utf8' && item.encoding !== 'base64') {
      addError(errors, 'FILE_ENCODING_INVALID', `文件「${path}」的 encoding 必须是 utf8 或 base64。`, `${basePath}.encoding`);
      continue;
    }
    if (typeof item.data !== 'string') {
      addError(errors, 'FILE_INVALID', `文件「${path}」的 data 必须是字符串。`, `${basePath}.data`);
      continue;
    }
    const expectedEncoding = content.role === 'asset' ? 'base64' : 'utf8';
    if (item.encoding !== expectedEncoding) {
      addError(errors, 'FILE_ENCODING_INVALID', `文件「${path}」的 encoding 应为 ${expectedEncoding}。`, `${basePath}.encoding`);
      continue;
    }

    if (content.role === 'asset') {
      assetFileCount += 1;
      const decoded = decodeBase64Strict(item.data, limits.maxAssetBytes);
      if (decoded.error === 'too_large') {
        addError(errors, 'ASSET_TOO_LARGE', `资源「${path}」超过 ${limits.maxAssetBytes} 字节上限。`, path);
        records.set(path, { path, role: 'asset', mediaType: content.mediaType, bytes: content.bytes, data: item.data, parsed: null });
        continue;
      }
      if (decoded.error) {
        addError(errors, 'ASSET_DATA_INVALID', `资源「${path}」不是有效的 base64 数据。`, path);
        records.set(path, { path, role: 'asset', mediaType: content.mediaType, bytes: content.bytes, data: item.data, parsed: null });
        continue;
      }
      const bytes = decoded.bytes;
      if (bytes.length === 0) {
        addError(errors, 'ASSET_DATA_INVALID', `资源「${path}」内容为空。`, path);
        records.set(path, { path, role: 'asset', mediaType: content.mediaType, bytes: 0, data: item.data, parsed: null });
        continue;
      }
      if (bytes.length > limits.maxAssetBytes) {
        addError(errors, 'ASSET_TOO_LARGE', `资源「${path}」超过 ${limits.maxAssetBytes} 字节上限。`, path);
      }
      totalAssetBytes += bytes.length;
      if (totalAssetBytes > limits.maxAssetTotalBytes) {
        addError(errors, 'ASSET_TOTAL_TOO_LARGE', `资源总量超过 ${limits.maxAssetTotalBytes} 字节上限。`, path);
      }
      if (bytes.length !== content.bytes) {
        addError(errors, 'FILE_SIZE_MISMATCH', `资源「${path}」实际大小 ${bytes.length} 字节与清单声明 ${content.bytes} 字节不一致。`, path);
      }
      const sniffed = sniffImageMediaType(bytes);
      if (sniffed !== content.mediaType) {
        addError(errors, 'ASSET_MAGIC_MISMATCH', `资源「${path}」的文件头与声明类型「${content.mediaType}」不一致（请使用 png/jpeg/webp/gif/avif/bmp 位图）。`, path);
      }
      records.set(path, { path, role: 'asset', mediaType: content.mediaType, bytes: bytes.length, data: item.data, parsed: null });
      continue;
    }

    if (item.data.length > limits.maxJsonFileBytes) {
      addError(errors, 'FILE_TOO_LARGE', `内容文件「${path}」超过 ${limits.maxJsonFileBytes} 字节上限。`, path);
      records.set(path, { path, role: content.role, mediaType: content.mediaType, bytes: content.bytes, data: item.data, parsed: null });
      continue;
    }
    const bytes = utf8ByteLength(item.data);
    if (bytes > limits.maxJsonFileBytes) {
      addError(errors, 'FILE_TOO_LARGE', `内容文件「${path}」超过 ${limits.maxJsonFileBytes} 字节上限。`, path);
      records.set(path, { path, role: content.role, mediaType: content.mediaType, bytes, data: item.data, parsed: null });
      continue;
    }
    totalJsonBytes += bytes;
    if (totalJsonBytes > limits.maxJsonTotalBytes) {
      addError(errors, 'FILE_TOTAL_TOO_LARGE', `JSON 内容总量超过 ${limits.maxJsonTotalBytes} 字节上限。`, path);
    }
    if (bytes !== content.bytes) {
      addError(errors, 'FILE_SIZE_MISMATCH', `内容文件「${path}」实际大小 ${bytes} 字节与清单声明 ${content.bytes} 字节不一致。`, path);
    }
    let parsed = null;
    try {
      parsed = JSON.parse(item.data);
    } catch {
      addError(errors, 'CONTENT_JSON_INVALID', `内容文件「${path}」不是有效的 JSON。`, path);
      records.set(path, { path, role: content.role, mediaType: content.mediaType, bytes, data: item.data, parsed: null });
      continue;
    }
    if (!scanJsonValue(parsed, limits, errors, path)) {
      records.set(path, { path, role: content.role, mediaType: content.mediaType, bytes, data: item.data, parsed });
      continue;
    }
    records.set(path, { path, role: content.role, mediaType: content.mediaType, bytes, data: item.data, parsed });
  }

  if (assetFileCount > limits.maxAssets) {
    addError(errors, 'ASSET_COUNT_LIMIT', `资源文件数量超过 ${limits.maxAssets} 个上限。`, 'files');
  }
  for (const content of contents) {
    if (!records.has(content.path)) {
      addError(errors, 'FILE_MISSING', `清单声明的文件「${content.path}」在 files 中不存在。`, content.path);
    }
  }
  return records;
}

function looksLikeMinglePersona(raw) {
  if (raw.format === 'mingle-character-card') return true;
  return 'systemPrompt' in raw && 'greetings' in raw && 'exampleMessages' in raw;
}

function looksLikeMinglePreset(raw) {
  return raw.format === 'mingle-preset' || Array.isArray(raw.entries);
}

function looksLikeStPreset(raw) {
  return Boolean(
    raw.prompts || raw.prompt_order || raw.system_prompt || raw.new_chat_prompt || raw.jailbreak_prompt
    || raw.impersonation_prompt || raw.assistant_prefill || raw.instructions
    || raw.data?.prompts || raw.data?.prompt_order,
  );
}

function resolveImageValue(value, assetMap, referencedAssets, errors, limits, filePath, field) {
  if (typeof value !== 'string' || !value) return '';
  if (value.startsWith(CONTENT_PACK_ASSET_SCHEME)) {
    const assetPath = value.slice(CONTENT_PACK_ASSET_SCHEME.length);
    const problem = pathProblem(assetPath, limits);
    if (problem || roleForPath(assetPath) !== 'asset') {
      addError(errors, 'ASSET_REF_INVALID', `角色图片引用路径无效：${assetPath || '(空)'}（${field}）。`, filePath);
      return '';
    }
    const asset = assetMap.get(assetPath);
    if (!asset) {
      addError(errors, 'ASSET_REF_MISSING', `内容包缺少被角色引用的资源：${assetPath}（${field}）。`, filePath);
      return '';
    }
    referencedAssets.add(assetPath);
    return `data:${asset.mediaType};base64,${asset.data}`;
  }
  if (value.startsWith('data:image/')) return value;
  addError(errors, 'ASSET_EXTERNAL', `角色图片必须内嵌在内容包中，不能引用外部地址或脚本（${field}）。`, filePath);
  return '';
}

function validateInlineImage(value, errors, limits, filePath, field) {
  if (typeof value !== 'string' || !value) return;
  const parsed = parseImageDataUrl(value);
  if (!parsed) {
    addError(errors, 'ASSET_DATA_INVALID', `角色图片 ${field} 不是有效的 base64 图片。`, filePath);
    return;
  }
  if (!IMAGE_EXT[parsed.mediaType]) {
    addError(errors, 'ASSET_TYPE', `角色图片 ${field} 使用了不支持的图片类型：${parsed.mediaType}。`, filePath);
    return;
  }
  const decoded = decodeBase64Strict(parsed.base64, limits.maxAssetBytes);
  if (decoded.error === 'too_large') {
    addError(errors, 'ASSET_TOO_LARGE', `角色图片 ${field} 超过 ${limits.maxAssetBytes} 字节上限。`, filePath);
    return;
  }
  if (decoded.error || decoded.bytes.length === 0) {
    addError(errors, 'ASSET_DATA_INVALID', `角色图片 ${field} 的 base64 数据无效。`, filePath);
    return;
  }
  if (sniffImageMediaType(decoded.bytes) !== parsed.mediaType) {
    addError(errors, 'ASSET_MAGIC_MISMATCH', `角色图片 ${field} 的文件头与声明类型不一致。`, filePath);
  }
}

function validateCharacterInlineImages(persona, errors, limits, filePath) {
  validateInlineImage(persona.avatar, errors, limits, filePath, 'avatar');
  validateInlineImage(persona.background, errors, limits, filePath, 'background');
  for (let index = 0; index < (persona.emotions || []).length; index += 1) {
    validateInlineImage(persona.emotions[index]?.image, errors, limits, filePath, `emotions[${index}].image`);
  }
}

function normalizeCharacterValue(raw, options = {}) {
  if (!isObject(raw)) throw new ContentPackError('角色数据必须是对象。', 'CONTENT_SCHEMA_INVALID');
  const { assetMap, referencedAssets, errors, limits, path } = options;
  let source = raw;
  if (assetMap) {
    const clone = { ...raw };
    if ('avatar' in clone) clone.avatar = resolveImageValue(clone.avatar, assetMap, referencedAssets, errors, limits, path, 'avatar');
    if ('background' in clone) clone.background = resolveImageValue(clone.background, assetMap, referencedAssets, errors, limits, path, 'background');
    if (Array.isArray(clone.emotions)) {
      clone.emotions = clone.emotions.map((item, index) => (
        isObject(item)
          ? { ...item, image: resolveImageValue(item.image, assetMap, referencedAssets, errors, limits, path, `emotions[${index}].image`) }
          : item
      ));
    }
    source = clone;
  }
  let persona;
  if (looksLikeMinglePersona(source)) {
    const copy = { ...source };
    if (copy.format === 'mingle-character-card') {
      delete copy.format;
      delete copy.version;
    }
    persona = normalizePersona(copy);
  } else if (isCharacterCardPayload(source)) {
    persona = normalizePersona(cardToPersona(source, typeof source.avatar === 'string' ? source.avatar : ''));
  } else {
    persona = normalizePersona(source);
  }
  persona.builtin = false;
  if (assetMap) validateCharacterInlineImages(persona, errors, limits, path);
  return persona;
}

function normalizePresetValue(raw) {
  if (!isObject(raw)) throw new ContentPackError('预设数据必须是对象。', 'CONTENT_SCHEMA_INVALID');
  let preset;
  if (looksLikeMinglePreset(raw)) preset = normalizePreset(raw);
  else if (looksLikeStPreset(raw)) preset = presetImportFromRaw(raw, 'content-pack-preset.json');
  else preset = normalizePreset(raw);
  return { ...preset, builtin: false };
}

function looksLikeWorldBookEntryArray(value) {
  return Array.isArray(value) && value.length > 0
    && value.every((item) => isObject(item) && !('entries' in item) && ['content', 'keys', 'key', 'keyword', 'comment'].some((key) => key in item));
}

function normalizeWorldBookValues(raw) {
  if (Array.isArray(raw)) {
    if (!raw.length) return [];
    if (!raw.every(isObject)) throw new ContentPackError('世界书数组的每一项都必须是对象。', 'CONTENT_SCHEMA_INVALID');
    if (looksLikeWorldBookEntryArray(raw)) return [{ ...normalizeWorldBook({ entries: raw }), builtin: false }];
    return raw.map((item) => ({ ...normalizeWorldBook(item), builtin: false }));
  }
  if (!isObject(raw)) throw new ContentPackError('世界书数据必须是对象或数组。', 'CONTENT_SCHEMA_INVALID');
  return [{ ...normalizeWorldBook(raw), builtin: false }];
}

function normalizeRegexValues(raw, limits) {
  if (Array.isArray(raw) && raw.length > limits.maxRegexRules) {
    throw new ContentPackError(`正则规则数量超过 ${limits.maxRegexRules} 条上限。`, 'CONTENT_COUNT_LIMIT');
  }
  const rules = normalizeRegexImport(raw);
  if (rules.length > limits.maxRegexRules) {
    throw new ContentPackError(`正则规则数量超过 ${limits.maxRegexRules} 条上限。`, 'CONTENT_COUNT_LIMIT');
  }
  for (const rule of rules) {
    if (rule.pattern.length > limits.maxRegexPatternLength) {
      throw new ContentPackError(`正则规则「${rule.name}」的 pattern 超过 ${limits.maxRegexPatternLength} 个字符上限。`, 'REGEX_INVALID');
    }
    const error = regexRuleError(rule);
    if (error) throw new ContentPackError(`正则规则「${rule.name}」无效：${error}`, 'REGEX_INVALID');
  }
  return rules;
}

function normalizeContentRecords(records, assetMap, limits, errors, warnings) {
  const out = { characters: [], presets: [], worldbooks: [], regex: [] };
  const referencedAssets = new Set();
  for (const record of records.values()) {
    if (record.role === 'asset' || record.parsed === null || record.parsed === undefined) continue;
    const filePath = record.path;
    try {
      if (record.role === 'character') {
        const items = Array.isArray(record.parsed) ? record.parsed : [record.parsed];
        if (!items.length) throw new ContentPackError('角色文件不能是空数组。', 'CONTENT_SCHEMA_INVALID');
        if (out.characters.length + items.length > limits.maxCharacters) {
          addError(errors, 'CONTENT_COUNT_LIMIT', `角色数量超过 ${limits.maxCharacters} 个上限。`, filePath);
          continue;
        }
        for (const item of items) {
          out.characters.push(normalizeCharacterValue(item, { assetMap, referencedAssets, errors, limits, path: filePath }));
        }
      } else if (record.role === 'preset') {
        const items = Array.isArray(record.parsed) ? record.parsed : [record.parsed];
        if (!items.length) throw new ContentPackError('预设文件不能是空数组。', 'CONTENT_SCHEMA_INVALID');
        if (out.presets.length + items.length > limits.maxPresets) {
          addError(errors, 'CONTENT_COUNT_LIMIT', `预设数量超过 ${limits.maxPresets} 个上限。`, filePath);
          continue;
        }
        for (const item of items) out.presets.push(normalizePresetValue(item));
      } else if (record.role === 'worldbook') {
        const estimatedBooks = Array.isArray(record.parsed) && !looksLikeWorldBookEntryArray(record.parsed) ? record.parsed.length : 1;
        if (out.worldbooks.length + estimatedBooks > limits.maxWorldbooks) {
          addError(errors, 'CONTENT_COUNT_LIMIT', `世界书数量超过 ${limits.maxWorldbooks} 本上限。`, filePath);
          continue;
        }
        const books = normalizeWorldBookValues(record.parsed);
        if (out.worldbooks.length + books.length > limits.maxWorldbooks) {
          addError(errors, 'CONTENT_COUNT_LIMIT', `世界书数量超过 ${limits.maxWorldbooks} 本上限。`, filePath);
          continue;
        }
        if (!books.length) addWarning(warnings, 'WORLDBOOK_EMPTY', '世界书文件里没有可用世界书。', filePath);
        for (const book of books) {
          if (!book.entries.length) addWarning(warnings, 'WORLDBOOK_EMPTY', `世界书「${book.name}」没有条目。`, filePath);
          out.worldbooks.push(book);
        }
      } else if (record.role === 'regex') {
        const rules = normalizeRegexValues(record.parsed, limits);
        if (out.regex.length + rules.length > limits.maxRegexRules) {
          addError(errors, 'CONTENT_COUNT_LIMIT', `正则规则数量超过 ${limits.maxRegexRules} 条上限。`, filePath);
          continue;
        }
        if (!rules.length) addWarning(warnings, 'REGEX_EMPTY', '正则文件里没有识别到有效规则。', filePath);
        out.regex.push(...rules);
      }
    } catch (error) {
      addError(errors, error?.code || 'CONTENT_NORMALIZE_FAILED', `文件「${filePath}」的内容无法规范化：${error?.message || error}`, filePath);
    }
  }
  for (const assetPath of assetMap.keys()) {
    if (!referencedAssets.has(assetPath)) addWarning(warnings, 'ASSET_UNUSED', `资源「${assetPath}」未被角色引用，仅作为独立资源保留。`, assetPath);
  }
  return { ...out, referencedAssets };
}

function analyzeContentPack(input, options = {}) {
  const limits = resolveLimits(options.limits);
  const errors = [];
  const warnings = [];
  const raw = readPackInput(input, limits, errors);
  if (!raw || errors.length) return { ok: false, errors, warnings, pack: null, preview: null };

  if (!isObject(raw)) {
    addError(errors, 'PACK_FORMAT_INVALID', '内容包根节点必须是对象。', 'pack');
    return { ok: false, errors, warnings, pack: null, preview: null };
  }
  if (!scanJsonValue(raw, limits, errors, 'pack')) {
    return { ok: false, errors, warnings, pack: null, preview: null };
  }
  for (const key of Object.keys(raw)) {
    if (!ROOT_KEYS.has(key)) addError(errors, 'PACK_UNKNOWN_FIELD', `内容包根节点包含未知字段「${key}」。`, key);
  }
  if (raw.format !== CONTENT_PACK_FORMAT) {
    addError(errors, 'PACK_FORMAT_INVALID', `内容包格式标识必须是 ${CONTENT_PACK_FORMAT}。`, 'format');
  }
  if (raw.formatVersion !== CONTENT_PACK_FORMAT_VERSION) {
    addError(errors, 'PACK_VERSION_UNSUPPORTED', `仅支持内容包格式版本 ${CONTENT_PACK_FORMAT_VERSION}。`, 'formatVersion');
  }
  if (!isObject(raw.manifest)) {
    addError(errors, 'MANIFEST_INVALID', 'manifest 必须是对象。', 'manifest');
  }
  if (!Array.isArray(raw.files)) {
    addError(errors, 'FILES_INVALID', 'files 必须是数组。', 'files');
  }
  if (errors.length) return { ok: false, errors, warnings, pack: null, preview: null };

  for (const key of Object.keys(raw.manifest)) {
    if (!MANIFEST_KEYS.has(key)) addError(errors, 'PACK_UNKNOWN_FIELD', `manifest 包含未知字段「${key}」。`, `manifest.${key}`);
  }
  const manifestFields = normalizeManifestFields(raw.manifest, limits, errors);
  const contents = validateContents(raw.manifest.contents, limits, errors);
  if (errors.length || !contents) return { ok: false, errors, warnings, pack: null, preview: null };

  const records = validateFiles(raw.files, contents, limits, errors);
  if (errors.length || !records) return { ok: false, errors, warnings, pack: null, preview: null };

  const assetMap = new Map();
  for (const record of records.values()) {
    if (record.role === 'asset') {
      assetMap.set(record.path, { mediaType: record.mediaType, bytes: record.bytes, data: record.data });
    }
  }

  const normalized = normalizeContentRecords(records, assetMap, limits, errors, warnings);
  if (errors.length) return { ok: false, errors, warnings, pack: null, preview: null };

  const manifest = { ...manifestFields, contents };
  const pack = {
    format: CONTENT_PACK_FORMAT,
    formatVersion: CONTENT_PACK_FORMAT_VERSION,
    manifest,
    files: raw.files.map((item) => ({ path: item.path, encoding: item.encoding, data: item.data })),
  };
  const assets = [...assetMap.entries()].map(([path, asset]) => ({
    path,
    mediaType: asset.mediaType,
    bytes: asset.bytes,
    data: asset.data,
    referenced: normalized.referencedAssets.has(path),
  }));
  const preview = {
    format: CONTENT_PACK_FORMAT,
    formatVersion: CONTENT_PACK_FORMAT_VERSION,
    manifest,
    characters: normalized.characters,
    presets: normalized.presets,
    worldbooks: normalized.worldbooks,
    regex: normalized.regex,
    assets,
    counts: {
      characters: normalized.characters.length,
      presets: normalized.presets.length,
      worldbooks: normalized.worldbooks.length,
      regexRules: normalized.regex.length,
      assets: assets.length,
      files: pack.files.length,
    },
  };
  return { ok: true, errors, warnings, pack, preview };
}

/** 解析并校验内容包，返回 { ok, errors, warnings, pack, preview }；不会抛出解析错误。 */
export function parseContentPack(input, options = {}) {
  return analyzeContentPack(input, options);
}

/** 只校验内容包，返回 { ok, errors, warnings, pack }。 */
export function validateContentPack(input, options = {}) {
  const result = analyzeContentPack(input, options);
  return { ok: result.ok, errors: result.errors, warnings: result.warnings, pack: result.pack };
}

function slugify(value, fallback = 'item') {
  const text = String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return text || fallback;
}

function allocateAssetPath(base, usedLower) {
  if (!usedLower.has(base.toLowerCase())) return base;
  const dot = base.lastIndexOf('.');
  const stem = base.slice(0, dot);
  const ext = base.slice(dot);
  for (let n = 2; n < 10000; n += 1) {
    const candidate = `${stem}-${n}${ext}`;
    if (!usedLower.has(candidate.toLowerCase())) return candidate;
  }
  throw new ContentPackError(`无法为资源分配唯一路径：${base}`, 'PATH_DUPLICATE');
}

function createAssetCollector(limits) {
  const list = [];
  const usedLower = new Set();
  const totals = { count: 0, bytes: 0 };
  const add = (asset) => {
    const lower = asset.path.toLowerCase();
    if (usedLower.has(lower)) throw new ContentPackError(`资源路径重复：${asset.path}`, 'PATH_DUPLICATE');
    if (totals.count + 1 > limits.maxAssets) throw new ContentPackError(`资源数量超过 ${limits.maxAssets} 个上限。`, 'ASSET_COUNT_LIMIT');
    if (totals.bytes + asset.bytes.length > limits.maxAssetTotalBytes) {
      throw new ContentPackError(`资源总量超过 ${limits.maxAssetTotalBytes} 字节上限。`, 'ASSET_TOTAL_TOO_LARGE');
    }
    usedLower.add(lower);
    totals.count += 1;
    totals.bytes += asset.bytes.length;
    list.push(asset);
    return asset;
  };
  return { list, usedLower, add };
}

function normalizeAssetInput(rawAsset, limits) {
  if (!isObject(rawAsset)) throw new ContentPackError('资源项必须是对象。', 'ASSET_INPUT_INVALID');
  const path = rawAsset.path;
  const problem = pathProblem(path, limits);
  if (problem) throw new ContentPackError(problem.message, problem.code);
  if (roleForPath(path) !== 'asset') throw new ContentPackError(`资源路径必须以 assets/ 开头：${path}`, 'PATH_ROLE_MISMATCH');
  const mediaType = assetMediaTypeFromPath(path);
  if (!mediaType) throw new ContentPackError(`不支持的资源类型或扩展名：${path}（只支持 png/jpg/jpeg/webp/gif/avif/bmp）`, 'ASSET_TYPE');
  if (rawAsset.mediaType !== undefined && rawAsset.mediaType !== mediaType) {
    throw new ContentPackError(`资源「${path}」声明的 mediaType 与扩展名不一致。`, 'CONTENT_MEDIA_TYPE');
  }
  const rawData = rawAsset.data !== undefined ? rawAsset.data : rawAsset.dataUrl;
  let bytes;
  if (rawData instanceof Uint8Array) {
    bytes = new Uint8Array(rawData);
  } else if (rawData instanceof ArrayBuffer) {
    bytes = new Uint8Array(rawData);
  } else if (ArrayBuffer.isView(rawData)) {
    bytes = new Uint8Array(rawData.buffer, rawData.byteOffset, rawData.byteLength).slice();
  } else if (typeof rawData === 'string') {
    const text = rawData.trim();
    if (!text) throw new ContentPackError(`资源「${path}」内容为空。`, 'ASSET_DATA_INVALID');
    if (/^data:/i.test(text)) {
      const parsed = parseImageDataUrl(text);
      if (!parsed) throw new ContentPackError(`资源「${path}」不是有效的 base64 图片 data URL。`, 'ASSET_DATA_INVALID');
      if (parsed.mediaType !== mediaType) {
        throw new ContentPackError(`资源「${path}」的 data URL 类型与扩展名不一致。`, 'ASSET_TYPE');
      }
      const decoded = decodeBase64Strict(parsed.base64, limits.maxAssetBytes);
      if (decoded.error === 'too_large') throw new ContentPackError(`资源「${path}」超过 ${limits.maxAssetBytes} 字节上限。`, 'ASSET_TOO_LARGE');
      if (decoded.error) throw new ContentPackError(`资源「${path}」的 base64 数据无效。`, 'ASSET_DATA_INVALID');
      bytes = decoded.bytes;
    } else {
      const decoded = decodeBase64Strict(text.replace(/\s+/g, ''), limits.maxAssetBytes);
      if (decoded.error === 'too_large') throw new ContentPackError(`资源「${path}」超过 ${limits.maxAssetBytes} 字节上限。`, 'ASSET_TOO_LARGE');
      if (decoded.error) throw new ContentPackError(`资源「${path}」的 base64 数据无效。`, 'ASSET_DATA_INVALID');
      bytes = decoded.bytes;
    }
  } else {
    throw new ContentPackError(`资源「${path}」的 data 必须是 Uint8Array、ArrayBuffer 或 base64 字符串。`, 'ASSET_DATA_INVALID');
  }
  if (!bytes || bytes.length === 0) throw new ContentPackError(`资源「${path}」内容为空。`, 'ASSET_DATA_INVALID');
  if (bytes.length > limits.maxAssetBytes) throw new ContentPackError(`资源「${path}」超过 ${limits.maxAssetBytes} 字节上限。`, 'ASSET_TOO_LARGE');
  if (sniffImageMediaType(bytes) !== mediaType) {
    throw new ContentPackError(`资源「${path}」的文件头与扩展名声明的类型不一致。`, 'ASSET_MAGIC_MISMATCH');
  }
  return { path, mediaType, bytes, base64: bytesToBase64(bytes) };
}

function extractCharacterImages(persona, index, collector, limits) {
  const extract = (value, field) => {
    if (typeof value !== 'string' || !value) return '';
    if (!value.startsWith('data:image/')) {
      throw new ContentPackError(`角色「${persona.name}」的 ${field} 必须是内嵌图片；内容包不支持外链或脚本资源。`, 'ASSET_DATA_INVALID');
    }
    const parsed = parseImageDataUrl(value);
    if (!parsed) throw new ContentPackError(`角色「${persona.name}」的 ${field} 不是有效的 base64 图片。`, 'ASSET_DATA_INVALID');
    const ext = IMAGE_EXT[parsed.mediaType];
    if (!ext) throw new ContentPackError(`角色「${persona.name}」的 ${field} 使用了不支持的图片类型：${parsed.mediaType}。`, 'ASSET_TYPE');
    const decoded = decodeBase64Strict(parsed.base64, limits.maxAssetBytes);
    if (decoded.error === 'too_large') throw new ContentPackError(`角色「${persona.name}」的 ${field} 超过 ${limits.maxAssetBytes} 字节上限。`, 'ASSET_TOO_LARGE');
    if (decoded.error || decoded.bytes.length === 0) throw new ContentPackError(`角色「${persona.name}」的 ${field} 的 base64 数据无效。`, 'ASSET_DATA_INVALID');
    if (sniffImageMediaType(decoded.bytes) !== parsed.mediaType) {
      throw new ContentPackError(`角色「${persona.name}」的 ${field} 的文件头与声明类型不一致。`, 'ASSET_MAGIC_MISMATCH');
    }
    const base = `assets/character-${index + 1}-${field}.${ext}`;
    const assetPath = allocateAssetPath(base, collector.usedLower);
    collector.add({ path: assetPath, mediaType: parsed.mediaType, bytes: decoded.bytes, base64: bytesToBase64(decoded.bytes) });
    return `${CONTENT_PACK_ASSET_SCHEME}${assetPath}`;
  };
  persona.avatar = extract(persona.avatar, 'avatar');
  persona.background = extract(persona.background, 'background');
  persona.emotions = (Array.isArray(persona.emotions) ? persona.emotions : []).map((item, emotionIndex) => (
    isObject(item) ? { ...item, image: extract(item.image, `emotion-${emotionIndex + 1}`) } : item
  ));
  return persona;
}

/**
 * 把现有 Mingle 数据构建为内容包对象。
 * 支持传入 manifest（name/version/author/license/description/createdAt）或同名顶层字段。
 * 角色图片（avatar/background/emotions[].image）会自动提取为 assets 资源，
 * 角色 JSON 中改为 minglepack:// 引用，导入解析时再还原为 data URL。
 * 不修改调用方传入的对象。
 */
export function buildContentPack(input, options = {}) {
  const limits = resolveLimits(options.limits);
  if (!isObject(input)) throw new ContentPackError('内容包构建输入必须是对象。', 'PACK_INPUT_INVALID');

  const rawCharacters = [...toArray(input.characters), ...toArray(input.character)];
  const rawPresets = [...toArray(input.presets), ...toArray(input.preset)];
  const rawWorldbooks = [];
  const pushWorldbookInput = (value) => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value) && !looksLikeWorldBookEntryArray(value)) rawWorldbooks.push(...value);
    else rawWorldbooks.push(value);
  };
  pushWorldbookInput(input.worldbooks);
  pushWorldbookInput(input.worldbook);
  const rawRegex = [...toArray(input.regex)];
  const rawAssets = toArray(input.assets);

  const characters = rawCharacters.map((raw, index) => {
    try {
      return normalizeCharacterValue(raw);
    } catch (error) {
      throw new ContentPackError(`第 ${index + 1} 个角色数据无效：${error?.message || error}`, error?.code || 'CONTENT_SCHEMA_INVALID');
    }
  });
  if (characters.length > limits.maxCharacters) throw new ContentPackError(`角色数量超过 ${limits.maxCharacters} 个上限。`, 'CONTENT_COUNT_LIMIT');

  const presets = rawPresets.map((raw, index) => {
    try {
      return normalizePresetValue(raw);
    } catch (error) {
      throw new ContentPackError(`第 ${index + 1} 个预设数据无效：${error?.message || error}`, error?.code || 'CONTENT_SCHEMA_INVALID');
    }
  });
  if (presets.length > limits.maxPresets) throw new ContentPackError(`预设数量超过 ${limits.maxPresets} 个上限。`, 'CONTENT_COUNT_LIMIT');

  const worldbooks = [];
  for (const raw of rawWorldbooks) {
    try {
      worldbooks.push(...normalizeWorldBookValues(raw));
    } catch (error) {
      throw new ContentPackError(`世界书数据无效：${error?.message || error}`, error?.code || 'CONTENT_SCHEMA_INVALID');
    }
  }
  if (worldbooks.length > limits.maxWorldbooks) throw new ContentPackError(`世界书数量超过 ${limits.maxWorldbooks} 本上限。`, 'CONTENT_COUNT_LIMIT');

  let regexRules = [];
  for (const raw of rawRegex) {
    try {
      regexRules = regexRules.concat(normalizeRegexValues(raw, limits));
    } catch (error) {
      throw new ContentPackError(`正则数据无效：${error?.message || error}`, error?.code || 'REGEX_INVALID');
    }
  }
  if (regexRules.length > limits.maxRegexRules) throw new ContentPackError(`正则规则数量超过 ${limits.maxRegexRules} 条上限。`, 'CONTENT_COUNT_LIMIT');
  if (rawRegex.length > 0 && regexRules.length === 0) {
    throw new ContentPackError('正则数据里没有识别到有效规则。', 'REGEX_INVALID');
  }

  const collector = createAssetCollector(limits);
  for (const rawAsset of rawAssets) {
    try {
      collector.add(normalizeAssetInput(rawAsset, limits));
    } catch (error) {
      if (error instanceof ContentPackError) throw error;
      throw new ContentPackError(`资源数据无效：${error?.message || error}`, 'ASSET_DATA_INVALID');
    }
  }
  for (let index = 0; index < characters.length; index += 1) {
    extractCharacterImages(characters[index], index, collector, limits);
  }
  const assets = collector.list;

  const entries = [];
  const counters = { character: 0, preset: 0, worldbook: 0, regex: 0 };
  let totalJsonBytes = 0;
  const addJsonEntry = (role, name, entity) => {
    counters[role] += 1;
    const data = JSON.stringify(entity);
    const bytes = utf8ByteLength(data);
    if (bytes > limits.maxJsonFileBytes) throw new ContentPackError(`「${role}」内容文件超过 ${limits.maxJsonFileBytes} 字节上限。`, 'FILE_TOO_LARGE');
    totalJsonBytes += bytes;
    if (totalJsonBytes > limits.maxJsonTotalBytes) throw new ContentPackError(`JSON 内容总量超过 ${limits.maxJsonTotalBytes} 字节上限。`, 'FILE_TOTAL_TOO_LARGE');
    entries.push({
      path: `${role}/${counters[role]}-${slugify(name, role)}.json`,
      role,
      mediaType: JSON_MEDIA_TYPE,
      encoding: 'utf8',
      data,
      bytes,
    });
  };
  for (const persona of characters) addJsonEntry('character', persona.name, persona);
  for (const preset of presets) addJsonEntry('preset', preset.name, preset);
  for (const book of worldbooks) addJsonEntry('worldbook', book.name, book);
  if (regexRules.length) addJsonEntry('regex', 'rules', regexRules);
  for (const asset of assets) {
    entries.push({
      path: asset.path,
      role: 'asset',
      mediaType: asset.mediaType,
      encoding: 'base64',
      data: asset.base64,
      bytes: asset.bytes.length,
    });
  }
  if (!entries.length) throw new ContentPackError('内容包至少需要包含一个角色、预设、世界书、正则或资源文件。', 'CONTENTS_EMPTY');
  if (entries.length > limits.maxFiles) throw new ContentPackError(`文件数量超过 ${limits.maxFiles} 个上限。`, 'FILE_COUNT_LIMIT');
  entries.sort((a, b) => (
    ROLE_ORDER[a.role] - ROLE_ORDER[b.role]
    || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  ));

  const manifestSource = input.manifest === undefined || input.manifest === null ? {} : input.manifest;
  if (!isObject(manifestSource)) throw new ContentPackError('manifest 必须是对象。', 'MANIFEST_INVALID');
  const manifestInput = {};
  for (const key of ['name', 'version', 'author', 'license', 'description', 'createdAt']) {
    const value = manifestSource[key] !== undefined ? manifestSource[key] : input[key];
    if (value !== undefined && value !== null) manifestInput[key] = value;
  }
  if (!('name' in manifestInput)) {
    const derivedName = characters[0]?.name || presets[0]?.name || worldbooks[0]?.name || '未命名内容包';
    manifestInput.name = String(derivedName).slice(0, limits.maxNameLength);
  }
  if (!('version' in manifestInput)) manifestInput.version = '1.0.0';
  if (!('author' in manifestInput)) manifestInput.author = '未知作者';
  const manifestErrors = [];
  const manifestFields = normalizeManifestFields(manifestInput, limits, manifestErrors);
  if (manifestErrors.length) {
    throw new ContentPackError(`manifest 无效：${manifestErrors.map((item) => item.message).join('；')}`, 'MANIFEST_INVALID', manifestErrors);
  }

  const manifest = {
    ...manifestFields,
    contents: entries.map((item) => ({ path: item.path, role: item.role, bytes: item.bytes, mediaType: item.mediaType })),
  };
  const pack = {
    format: CONTENT_PACK_FORMAT,
    formatVersion: CONTENT_PACK_FORMAT_VERSION,
    manifest,
    files: entries.map((item) => ({ path: item.path, encoding: item.encoding, data: item.data })),
  };
  const check = analyzeContentPack(pack, { limits });
  if (!check.ok) {
    throw new ContentPackError(`生成的内容包未通过校验：${check.errors.map((item) => item.message).join('；')}`, 'CONTENT_PACK_INVALID', check.errors);
  }
  return check.pack;
}

/** 校验并序列化内容包对象；默认带 2 空格缩进。 */
export function serializeContentPack(pack, options = {}) {
  const limits = resolveLimits(options.limits);
  const result = analyzeContentPack(pack, { limits });
  if (!result.ok) {
    throw new ContentPackError(`内容包校验失败：${result.errors.map((item) => item.message).join('；')}`, 'CONTENT_PACK_INVALID', result.errors);
  }
  const text = JSON.stringify(result.pack, null, options.pretty === false ? 0 : 2);
  if (utf8ByteLength(text) > limits.maxPackBytes) {
    throw new ContentPackError(`序列化后的内容包超过 ${limits.maxPackBytes} 字节上限。`, 'PACK_TOO_LARGE');
  }
  return text;
}

/** 从实体数据直接构建并导出 .minglepack JSON 文本。 */
export function exportContentPack(input, options = {}) {
  return serializeContentPack(buildContentPack(input, options), options);
}
