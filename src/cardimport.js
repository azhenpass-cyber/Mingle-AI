import { simplifyPersona, simplifyWorldBook } from './chineseConvert.js';
import { CHARACTER_COLORS, MAX_EMOTIONS, pickDefaultEmotion } from './characters.js';

/* 解析 SillyTavern / Character Card V2、V3 的 PNG 角色卡：
   PNG 的 tEXt / iTXt / zTXt 块里通常有 chara / ccv3 两个 base64 JSON，
   其中 data.character_book 就是角色自带的世界书。
   V3 的 data.assets（emotion / icon / background）与 RisuAI V2 的
   extensions.risuai.emotions 也会被映射到 Mingle 角色数据里。 */

const DATA_IMAGE_RE = /^data:image\//i;
const EMOTION_LABEL_MAX = 40;

/** 同步导入时单张内嵌图片的硬上限；超过直接跳过，避免把内存/存储撑爆。 */
const RAW_ASSET_MAX_BYTES = 12 * 1024 * 1024;

export const EMOTION_IMAGE_MAX_EDGE = 768;
export const EMOTION_IMAGE_QUALITY = 0.86;
export const EMOTION_IMAGE_MAX_BYTES = 1.5 * 1024 * 1024;
const BACKGROUND_MAX_EDGE = 1280;
const BACKGROUND_QUALITY = 0.82;
const BACKGROUND_MAX_BYTES = 3 * 1024 * 1024;

const MAX_REPORT_ITEMS = 12;

const newEmotionId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `emo-${Date.now()}-${Math.random().toString(16).slice(2)}`);

const EXT_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp' };

function mimeFromExt(ext) {
  return EXT_MIME[String(ext || '').replace(/^\./, '').toLowerCase()] || '';
}

function mimeFromDataUrl(dataUrl) {
  const match = /^data:image\/([a-z0-9.+-]+)/i.exec(String(dataUrl || ''));
  return match ? `image/${match[1].toLowerCase()}` : '';
}

function sniffBase64Mime(base64) {
  const clean = String(base64 || '');
  if (clean.startsWith('iVBORw0KGgo')) return 'image/png';
  if (clean.startsWith('/9j/')) return 'image/jpeg';
  if (clean.startsWith('UklGR')) return 'image/webp';
  if (clean.startsWith('R0lGOD')) return 'image/gif';
  if (clean.startsWith('Qk0')) return 'image/bmp';
  return '';
}

/** 估算 data URL 里图片的实际字节数（用于判断是否超过 1.5MB 等限制）。 */
export function dataUrlBytes(dataUrl) {
  const value = String(dataUrl || '');
  const comma = value.indexOf(',');
  if (comma < 0) return value.length;
  const meta = value.slice(0, comma);
  const payload = value.slice(comma + 1);
  if (/;base64$/i.test(meta)) {
    const clean = payload.replace(/\s+/g, '');
    const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
    return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
  }
  try { return new TextEncoder().encode(decodeURIComponent(payload)).length; } catch { return payload.length; }
}

/** 把资产里的图片字段规范成 data:image/...；无法内嵌（http/文件名/非图片）时给出原因。 */
function normalizeImageValue(value, extHint = '') {
  if (typeof value !== 'string') return { image: '', reason: 'missing' };
  const raw = value.trim();
  if (!raw) return { image: '', reason: 'missing' };
  if (DATA_IMAGE_RE.test(raw)) {
    const comma = raw.indexOf(',');
    if (comma < 0 || comma === raw.length - 1) return { image: '', reason: 'format' };
    return { image: raw, reason: '' };
  }
  if (/^(https?:)?\/\//i.test(raw) || /^(file|embeded|embedded):\/\//i.test(raw)) return { image: '', reason: 'external' };
  // 有些角色卡把裸 base64 直接放在 data 字段里（没有 data:image/... 前缀）
  const clean = raw.replace(/\s+/g, '');
  const looksBase64 = clean.length >= 64 && /^[A-Za-z0-9+/=]+$/.test(clean);
  if (looksBase64) {
    const sniffed = sniffBase64Mime(clean);
    const mime = sniffed || mimeFromExt(extHint);
    if (mime) return { image: `data:${mime};base64,${clean}`, reason: '' };
  }
  return { image: '', reason: 'external' };
}

function reasonText(reason) {
  if (reason === 'external') return '图片未内嵌（http / 文件名），已跳过';
  if (reason === 'missing') return '缺少图片数据，已跳过';
  return '图片数据无效或格式不支持，已跳过';
}

/** 同时接受展平后的 card、标准 { spec, data } 包装、RisuAI / TavernAI 旧字段与 character_book 别名。 */
export function unwrapCard(card) {
  const top = card && typeof card === 'object' ? card : {};
  const inner = top.data && typeof top.data === 'object' && !Array.isArray(top.data) ? top.data : null;
  const base = inner && (typeof inner.name === 'string' || typeof inner.char_name === 'string' || typeof inner.charName === 'string' || typeof inner.first_mes === 'string')
    ? inner
    : top;
  const pick = (...values) => {
    for (const value of values) {
      if (value === undefined || value === null) continue;
      if (typeof value === 'string' && !value.trim()) continue;
      return value;
    }
    return '';
  };
  const extensions = {
    ...(top.extensions && typeof top.extensions === 'object' ? top.extensions : {}),
    ...(base.extensions && typeof base.extensions === 'object' ? base.extensions : {}),
    ...(inner?.extensions && typeof inner.extensions === 'object' ? inner.extensions : {}),
  };
  const characterBook = pick(
    base.character_book, top.character_book, inner?.character_book,
    extensions.world, top.data?.extensions?.world,
  );
  const altGreetings = Array.isArray(base.alternate_greetings) ? base.alternate_greetings
    : (Array.isArray(top.alternate_greetings) ? top.alternate_greetings : []);
  const tags = Array.isArray(base.tags) ? base.tags : (Array.isArray(top.tags) ? top.tags : []);
  return {
    ...top,
    ...base,
    name: String(pick(base.name, top.name, base.char_name, top.char_name, base.charName, top.charName)).trim(),
    description: String(pick(base.description, top.description, base.char_persona, top.char_persona, base.persona, top.persona, '')),
    personality: pick(base.personality, top.personality, base.char_persona, top.char_persona, base.persona, top.persona, ''),
    scenario: String(pick(base.scenario, top.scenario, base.world_scenario, top.world_scenario, base.worldScenario, '')),
    first_mes: String(pick(base.first_mes, top.first_mes, base.first_message, top.first_message, base.char_greeting, top.char_greeting, base.greeting, top.greeting, '')),
    mes_example: String(pick(base.mes_example, top.mes_example, base.example_dialogue, top.example_dialogue, base.exampleDialogue, '')),
    system_prompt: String(pick(base.system_prompt, top.system_prompt, base.systemPrompt, top.systemPrompt, '')),
    post_history_instructions: String(pick(base.post_history_instructions, top.post_history_instructions, base.postHistoryInstructions, '')),
    alternate_greetings: altGreetings,
    tags,
    ...(characterBook ? { character_book: characterBook } : {}),
    ...(extensions && Object.keys(extensions).length ? { extensions } : {}),
    ...(base.assets !== undefined || top.assets !== undefined ? { assets: base.assets ?? top.assets } : {}),
    spec: String(pick(top.spec, base.spec, top._spec, '')),
    spec_version: String(pick(top.spec_version, base.spec_version, '')),
  };
}

/** 判断一个 JSON 对象是否更像角色卡（而不是 Mingle 自己的角色数据）。 */
export function isCharacterCardPayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  if (raw.spec || raw.data || raw.character_book || raw.character_book === null) return true;
  return [
    'first_mes', 'first_message', 'mes_example', 'alternate_greetings', 'post_history_instructions',
    'char_name', 'char_persona', 'world_scenario', 'char_greeting', 'example_dialogue', 'exampleDialogue',
  ].some((key) => raw[key] !== undefined && raw[key] !== null);
}

/** 解析 V3 assets / RisuAI emotions / Mingle 扩展里的表情、头像、背景候选。 */
function extractCardAssets(card) {
  const c = unwrapCard(card);
  const data = c.data && typeof c.data === 'object' && !Array.isArray(c.data) ? c.data : null;
  const extensions = (c.extensions && typeof c.extensions === 'object' && !Array.isArray(c.extensions) ? c.extensions : null)
    || (data?.extensions && typeof data.extensions === 'object' && !Array.isArray(data.extensions) ? data.extensions : null)
    || {};
  const result = { emotions: [], icon: '', background: '', unsupported: [], warnings: [], preferredDefault: '' };
  const seenLabels = new Set();

  const addEmotion = (rawLabel, value, extHint = '') => {
    if (result.emotions.length >= MAX_EMOTIONS) {
      result.warnings.push(`表情数量超过 ${MAX_EMOTIONS} 张，已忽略${rawLabel ? `「${rawLabel}」` : '多余项'}`);
      return false;
    }
    const label = String(rawLabel || '').trim().slice(0, EMOTION_LABEL_MAX) || `emotion-${result.emotions.length + 1}`;
    const normalized = normalizeImageValue(value, extHint);
    if (!normalized.image) {
      result.warnings.push(`表情「${label}」${reasonText(normalized.reason)}`);
      return false;
    }
    if (dataUrlBytes(normalized.image) > RAW_ASSET_MAX_BYTES) {
      result.warnings.push(`表情「${label}」超过 ${Math.round(RAW_ASSET_MAX_BYTES / 1024 / 1024)}MB，已跳过`);
      return false;
    }
    const key = label.toLowerCase();
    if (seenLabels.has(key)) {
      result.warnings.push(`表情标签「${label}」重复，已忽略`);
      return false;
    }
    seenLabels.add(key);
    result.emotions.push({ id: newEmotionId(), label, image: normalized.image });
    return true;
  };

  const setIcon = (value, extHint = '') => {
    if (result.icon) return false;
    const normalized = normalizeImageValue(value, extHint);
    if (!normalized.image) {
      result.warnings.push(`头像资产${reasonText(normalized.reason)}`);
      return false;
    }
    if (dataUrlBytes(normalized.image) > RAW_ASSET_MAX_BYTES) {
      result.warnings.push(`头像资产超过 ${Math.round(RAW_ASSET_MAX_BYTES / 1024 / 1024)}MB，已跳过`);
      return false;
    }
    result.icon = normalized.image;
    return true;
  };

  const setBackground = (value, extHint = '') => {
    if (result.background) return false;
    const normalized = normalizeImageValue(value, extHint);
    if (!normalized.image) {
      result.warnings.push(`背景资产${reasonText(normalized.reason)}`);
      return false;
    }
    if (dataUrlBytes(normalized.image) > RAW_ASSET_MAX_BYTES) {
      result.warnings.push(`背景资产超过 ${Math.round(RAW_ASSET_MAX_BYTES / 1024 / 1024)}MB，已跳过`);
      return false;
    }
    result.background = normalized.image;
    return true;
  };

  // 1) V3 assets：data.assets 或 card.assets
  let assets = c.assets;
  if ((!Array.isArray(assets) || !assets.length) && data?.assets !== undefined) assets = data.assets;
  if (typeof assets === 'string') {
    try { assets = JSON.parse(assets); } catch { result.warnings.push('assets 字段不是有效的 JSON，已忽略'); assets = []; }
  }
  if (!Array.isArray(assets)) assets = [];
  assets.forEach((asset, index) => {
    if (!asset || typeof asset !== 'object' || Array.isArray(asset)) {
      result.warnings.push(`第 ${index + 1} 个资产格式无效，已跳过`);
      return;
    }
    const type = String(asset.type || '').trim().toLowerCase();
    const rawName = String(asset.name || asset.label || asset.id || '').trim().slice(0, EMOTION_LABEL_MAX);
    const extHint = asset.ext || asset.extension || '';
    const value = asset.uri ?? asset.data ?? asset.image ?? asset.url ?? '';
    if (type === 'emotion' || type === 'emotions') {
      addEmotion(asset.name || asset.label || asset.id || '', value, extHint);
      return;
    }
    if (type === 'icon' || type === 'avatar' || (!type && /^(main|icon|avatar)$/i.test(rawName))) {
      setIcon(value, extHint);
      return;
    }
    if (type === 'background') {
      setBackground(value, extHint);
      return;
    }
    result.unsupported.push(`资产「${rawName || `#${index + 1}`}」${type ? `（${type}）` : ''}暂不支持`);
  });

  // 2) RisuAI V2：extensions.risuai.emotions（{ label: url/base64 } 或 { label: { uri } } 或数组）
  const risuEmotions = extensions?.risuai?.emotions;
  if (risuEmotions && typeof risuEmotions === 'object') {
    if (Array.isArray(risuEmotions)) {
      risuEmotions.forEach((item, index) => {
        if (!item || typeof item !== 'object') return;
        addEmotion(item.label || item.name || item.id || `emotion-${index + 1}`, item.uri ?? item.image ?? item.data ?? item.url ?? '', item.ext || '');
      });
    } else {
      for (const [label, item] of Object.entries(risuEmotions)) {
        if (typeof item === 'string') addEmotion(label, item, '');
        else if (item && typeof item === 'object') addEmotion(item.label || item.name || label, item.uri ?? item.image ?? item.data ?? item.url ?? '', item.ext || '');
      }
    }
  }

  // 3) Mingle 自己的 extensions.mingle（兼容 V2 导出再导入：表情图、头像、背景）
  const mingle = extensions?.mingle;
  if (mingle && typeof mingle === 'object') {
    if (Array.isArray(mingle.emotions)) {
      for (const item of mingle.emotions) {
        if (!item || typeof item !== 'object') continue;
        const label = item.label || item.name || '';
        const value = item.image || item.uri || item.data || '';
        if (!value) continue; // V3 的 extensions.mingle 只带 label，图片由 assets 承载
        addEmotion(label, value, item.ext || '');
      }
    }
    if (!result.icon && typeof mingle.avatar === 'string' && mingle.avatar) setIcon(mingle.avatar, '');
    if (!result.background && typeof mingle.background === 'string' && mingle.background) setBackground(mingle.background, '');
    if (typeof mingle.defaultEmotion === 'string') result.preferredDefault = mingle.defaultEmotion.trim();
  }

  return result;
}

async function inflateBytes(bytes) {
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch { return null; }
}

function decodeBase64Utf8(text) {
  const binary = atob(String(text || '').replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

/* ---------------- Character Card V3 .charx（ZIP 容器） ---------------- */

async function inflateZipRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') throw new Error('当前环境不支持读取 .charx（ZIP 解压不可用）。');
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function bytesToDataUrl(bytes, ext) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return `data:${mimeFromExt(ext) || 'application/octet-stream'};base64,${btoa(binary)}`;
}

/** 读取最小 ZIP 解析器所需的文件表（支持 stored / deflate，不支持 ZIP64 与加密）。 */
async function readZipFiles(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  let eocd = -1;
  const minPos = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minPos; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('这个 .charx 文件不是有效的 ZIP 容器。');
  const entryCount = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (entryCount === 0xffff || cdOffset === 0xffffffff) throw new Error('暂不支持 ZIP64 格式的 .charx。');
  const decoder = new TextDecoder('utf-8');
  const files = new Map();
  let pos = cdOffset;
  for (let i = 0; i < entryCount; i += 1) {
    if (view.getUint32(pos, true) !== 0x02014b50) throw new Error('.charx 的 ZIP 中央目录已损坏。');
    const flags = view.getUint16(pos + 8, true);
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const uncompSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    if (flags & 0x0001) throw new Error('.charx 内含加密文件，无法读取。');
    if (view.getUint32(localOffset, true) !== 0x04034b50) throw new Error('.charx 的 ZIP 本地文件头已损坏。');
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > bytes.length) throw new Error('.charx 文件内容被截断。');
    const compressed = bytes.slice(dataStart, dataStart + compSize);
    let raw;
    if (method === 0) raw = compressed;
    else if (method === 8) raw = await inflateZipRaw(compressed);
    else throw new Error(`.charx 使用了不支持的压缩方式（method ${method}）。`);
    if (uncompSize && raw.length !== uncompSize) throw new Error('.charx 文件解压大小不一致。');
    files.set(name.replace(/\\/g, '/'), raw);
  }
  return files;
}

function resolveCharxAssetPath(uri) {
  let value = String(uri || '').trim();
  if (!value) return '';
  value = value.replace(/^(?:embeded|embedded|charx):\/\//i, '').replace(/^\.?\//, '');
  return value;
}

/** 解析 Character Card V3 的 .charx（ZIP：card.json + assets/*），把内嵌资产转成 data URL。 */
export async function parseCharxCharacterCard(arrayBuffer) {
  const files = await readZipFiles(arrayBuffer);
  const cardName = [...files.keys()].find((name) => name.toLowerCase() === 'card.json')
    || [...files.keys()].find((name) => /(^|\/)card\.json$/i.test(name));
  if (!cardName) throw new Error('这个 .charx 里没有找到 card.json。');
  let card;
  try { card = JSON.parse(new TextDecoder('utf-8').decode(files.get(cardName))); }
  catch { throw new Error('card.json 不是有效的 JSON。'); }
  if (!card || typeof card !== 'object' || Array.isArray(card)) throw new Error('card.json 格式不正确。');
  const data = card.data && typeof card.data === 'object' && !Array.isArray(card.data) ? card.data : card;
  const resolveAssets = (assets) => {
    if (!Array.isArray(assets)) return;
    for (const asset of assets) {
      if (!asset || typeof asset !== 'object') continue;
      const rawUri = asset.uri ?? asset.path ?? asset.file ?? '';
      const path = resolveCharxAssetPath(rawUri);
      if (!path) continue;
      const bytes = files.get(path) || files.get(path.replace(/^assets\//i, ''));
      if (!bytes) continue;
      const ext = String(asset.ext || path.split('.').pop() || '').toLowerCase();
      asset.uri = bytesToDataUrl(bytes, ext);
      if (!asset.ext && ext) asset.ext = ext;
    }
  };
  resolveAssets(data.assets);
  if (data !== card) resolveAssets(card.assets);
  return card;
}

export async function parsePngCharacterCard(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 8 || signature.some((value, index) => bytes[index] !== value)) throw new Error('不是有效的 PNG 文件。');
  const decoder = new TextDecoder('utf-8');
  let chara = null;
  let ccv3 = null;
  let offset = 8;
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
    const start = offset + 8;
    const data = bytes.slice(start, start + length);
    offset = start + length + 4;
    if (type === 'IEND') break;
    if (type !== 'tEXt' && type !== 'iTXt' && type !== 'zTXt') continue;
    let keyword = '';
    let text = '';
    const zero = data.indexOf(0);
    if (zero < 0) continue;
    keyword = decoder.decode(data.slice(0, zero));
    if (type === 'tEXt') {
      text = decoder.decode(data.slice(zero + 1));
    } else if (type === 'zTXt') {
      const inflated = await inflateBytes(data.slice(zero + 2));
      if (!inflated) continue;
      text = decoder.decode(inflated);
    } else {
      const compressed = data[zero + 1] === 1;
      let cursor = zero + 3;
      const langEnd = data.indexOf(0, cursor);
      if (langEnd < 0) continue;
      cursor = langEnd + 1;
      const translatedEnd = data.indexOf(0, cursor);
      if (translatedEnd < 0) continue;
      cursor = translatedEnd + 1;
      const raw = data.slice(cursor);
      const payload = compressed ? await inflateBytes(raw) : raw;
      if (!payload) continue;
      text = decoder.decode(payload);
    }
    const key = keyword.toLowerCase();
    if (key !== 'chara' && key !== 'ccv3') continue;
    try {
      const json = JSON.parse(decodeBase64Utf8(text.trim()));
      if (key === 'ccv3') ccv3 = json; else chara = json;
    } catch { /* 忽略损坏的数据块 */ }
  }
  const card = ccv3 || chara;
  if (!card) throw new Error('这个 PNG 里没有找到角色卡数据（需要带 chara / ccv3 信息的角色卡 PNG）。');
  const data = card.data && typeof card.data === 'object' ? card.data : card;
  if (!data || typeof data.name !== 'string' || !data.name.trim()) throw new Error('角色卡数据缺少角色名称。');
  const spec = String(card.spec || '').trim();
  return {
    ...data,
    character_book: data.character_book || card.character_book || null,
    spec,
    spec_version: String(card.spec_version || '').trim(),
    _spec: spec,
  };
}

export function fillCardMacros(text, charName, userName = '你') {
  return String(text || '')
    .replace(/\{\{char\}\}/gi, charName || '角色')
    .replace(/\{\{user\}\}/gi, userName || '你')
    .replace(/<BOT>/gi, charName || '角色')
    .replace(/<USER>/gi, userName || '你');
}

/** 只把 <BOT>/<USER> 统一成 {{char}}/{{user}}，真正的替换留到每次发送时用当前用户名进行。 */
function normalizeCardMacros(text) {
  return String(text || '')
    .replace(/<BOT>/gi, '{{char}}')
    .replace(/<USER>/gi, '{{user}}');
}

function buildSystemPrompt(card, name) {
  const baseParts = [];
  if (card.description) baseParts.push(String(card.description).trim());
  if (card.personality) baseParts.push(`【性格与演绎风格】\n${String(card.personality).trim()}`);
  if (card.scenario) baseParts.push(`【场景设定】\n${String(card.scenario).trim()}`);
  const base = baseParts.join('\n\n');
  const rawSystem = String(card.system_prompt || '').trim();
  let main = '';
  if (rawSystem) {
    main = /\{\{original\}\}/i.test(rawSystem) ? rawSystem.replace(/\{\{original\}\}/gi, base) : `${base}\n\n${rawSystem}`;
  } else {
    main = base;
  }
  return normalizeCardMacros(main);
}

function parseExamples(raw, name) {
  const out = [];
  for (const block of String(raw || '').split(/<START>/i)) {
    let current = null;
    for (const line of block.split('\n')) {
      const match = line.match(/^\s*(\{\{user\}\}|<USER>|\{\{char\}\}|<BOT>)\s*[:：]\s*(.*)$/i);
      if (match) {
        if (current) out.push(current);
        const isUser = /\{\{user\}\}|<USER>/i.test(match[1]);
        current = { role: isUser ? 'user' : 'assistant', content: match[2] };
      } else if (current && line.trim()) {
        current.content += `\n${line}`;
      }
    }
    if (current) out.push(current);
  }
  return out.map((item) => ({ role: item.role, content: normalizeCardMacros(item.content).trim() })).filter((item) => item.content);
}

function deriveTags(card) {
  if (Array.isArray(card.tags) && card.tags.length) return card.tags.map(String).map((tag) => tag.trim()).filter(Boolean).slice(0, 6);
  const tags = [];
  for (const line of String(card.personality || '').split('\n')) {
    const match = line.match(/^\s*[-*·]\s*([^：:]{1,12})[：:]/);
    if (match) tags.push(match[1].trim());
    if (tags.length >= 4) break;
  }
  return tags;
}

function summarize(card, name) {
  const text = fillCardMacros(String(card.description || card.scenario || '').replace(/\s+/g, ' ').trim(), name);
  return text.length > 96 ? `${text.slice(0, 96)}…` : text;
}

function pickColor(name) {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) % 9973;
  return CHARACTER_COLORS[hash % CHARACTER_COLORS.length];
}

/** 把解析出的角色卡转换成 Mingle 的角色数据（同步核心映射，图片原样带入）。 */
export function cardToPersona(card, avatarDataUrl = '') {
  const c = unwrapCard(card);
  const name = String(c.name || '').trim() || '未命名角色';
  const greetings = [c.first_mes, ...(Array.isArray(c.alternate_greetings) ? c.alternate_greetings : [])]
    .map((text) => normalizeCardMacros(String(text || '').trim()))
    .filter(Boolean);
  const assets = extractCardAssets(c);
  const explicitAvatar = typeof avatarDataUrl === 'string' ? avatarDataUrl.trim() : '';
  return {
    name,
    avatar: explicitAvatar || assets.icon || '',
    color: pickColor(name),
    category: '角色卡',
    description: summarize(c, name),
    personality: deriveTags(c),
    systemPrompt: buildSystemPrompt(c, name),
    postHistoryInstructions: normalizeCardMacros(String(c.post_history_instructions || '').replace(/\{\{original\}\}/gi, '').trim()),
    greetings,
    exampleMessages: parseExamples(c.mes_example, name),
    emotions: assets.emotions,
    defaultEmotion: pickDefaultEmotion(assets.emotions, assets.preferredDefault),
    background: assets.background || '',
  };
}

/** 把角色卡内置的 character_book 转换成 Mingle 的世界书（可直接保存/启用）。 */
export function cardToWorldBook(card, personaName = '') {
  const c = unwrapCard(card);
  const book = c.character_book;
  if (!book || typeof book !== 'object') return null;
  const rawEntries = Array.isArray(book.entries)
    ? book.entries
    : (book.entries && typeof book.entries === 'object' ? Object.values(book.entries) : []);
  if (!rawEntries.length) return null;
  const asList = (value) => {
    if (Array.isArray(value)) return value.map((item) => String(item ?? '').trim()).filter(Boolean);
    if (typeof value === 'string' && value.trim()) return value.split(/[,，]/).map((item) => item.trim()).filter(Boolean);
    return [];
  };
  const entries = rawEntries.map((rawEntry, index) => {
    const entry = rawEntry && typeof rawEntry === 'object' ? rawEntry : {};
    const keywords = asList(entry.keys ?? entry.key ?? entry.keywords ?? entry.keyword);
    const mapped = {
      name: String(entry.comment || entry.name || entry.title || `条目 ${index + 1}`).trim() || `条目 ${index + 1}`,
      content: normalizeCardMacros(String(entry.content ?? entry.text ?? '').trim()),
      keywords,
      secondaryKeys: entry.selective === false ? [] : asList(entry.secondary_keys ?? entry.secondaryKeys ?? entry.keysecondary ?? entry.keySecondary),
      constant: Boolean(entry.constant),
      enabled: entry.enabled !== undefined ? Boolean(entry.enabled) : entry.disable !== undefined ? !Boolean(entry.disable) : entry.disabled !== undefined ? !Boolean(entry.disabled) : true,
      priority: Number(entry.insertion_order ?? entry.order ?? entry.priority ?? 0) || 0,
    };
    // V2/V3 的附加定位信息：存在才保留，不强制
    const position = entry.position ?? entry.extensions?.position;
    if (position !== undefined && position !== null) mapped.position = position;
    const depth = entry.depth ?? entry.extensions?.depth;
    if (depth !== undefined && depth !== null && Number.isFinite(Number(depth))) mapped.depth = Number(depth);
    const role = entry.role ?? entry.extensions?.role;
    if (role !== undefined && role !== null) mapped.role = role;
    return mapped;
  }).filter((entry) => entry.content);
  if (!entries.length) return null;
  const name = String(book.name || `${personaName || c.name || '角色'} · 世界书`).trim();
  const enabledCount = entries.filter((entry) => entry.enabled).length;
  const result = {
    name,
    description: `导入自角色卡「${personaName || c.name || '角色'}」的内置世界书，共 ${entries.length} 个条目（启用 ${enabledCount} 条）。`,
    enabled: book.enabled !== undefined ? Boolean(book.enabled) : book.disable !== undefined ? !Boolean(book.disable) : true,
    entries,
  };
  const scanDepthRaw = book.scan_depth ?? book.scanDepth;
  if (scanDepthRaw !== undefined && scanDepthRaw !== null && scanDepthRaw !== '' && Number.isFinite(Number(scanDepthRaw))) result.scanDepth = Number(scanDepthRaw);
  const recursiveRaw = book.recursive_scanning ?? book.recursiveScanning;
  if (recursiveRaw !== undefined && recursiveRaw !== null) result.recursiveScanning = Boolean(recursiveRaw);
  const tokenBudgetRaw = book.token_budget ?? book.tokenBudget;
  if (tokenBudgetRaw !== undefined && tokenBudgetRaw !== null && tokenBudgetRaw !== '' && Number.isFinite(Number(tokenBudgetRaw))) result.tokenBudget = Number(tokenBudgetRaw);
  return result;
}

function uniqueList(value) {
  const list = Array.isArray(value) ? value : [];
  return Array.from(new Set(list.map((item) => String(item ?? '').trim()).filter(Boolean)));
}

function trimReportList(list, max = MAX_REPORT_ITEMS) {
  const unique = uniqueList(list);
  if (unique.length <= max) return unique;
  return [...unique.slice(0, max - 1), `…另有 ${unique.length - (max - 1)} 项`];
}

/** 生成紧凑的导入报告：{ spec, kept, unsupported, warnings }，可挂到 persona.importReport 或用于 toast。 */
export function describeCardImport(card, persona, worldBook) {
  const c = unwrapCard(card);
  const p = persona && typeof persona === 'object' ? persona : cardToPersona(c, '');
  const assets = extractCardAssets(c);
  const specRaw = String(c.spec || c._spec || c.data?.spec || '').trim().toLowerCase();
  const rawAssets = c.assets ?? c.data?.assets;
  const hasAssets = Array.isArray(rawAssets) ? rawAssets.length > 0 : Boolean(rawAssets);
  let spec = specRaw;
  if (!spec) spec = hasAssets ? 'chara_card_v3' : 'chara_card_v2';
  else if (spec.includes('v3')) spec = 'chara_card_v3';
  else if (spec.includes('v2')) spec = 'chara_card_v2';
  else if (spec.includes('v1')) spec = 'chara_card_v1';

  const kept = [];
  if (p.name) kept.push('名称');
  if (p.description) kept.push('简介');
  if (Array.isArray(p.personality) && p.personality.length) kept.push(`性格标签 ${p.personality.length} 个`);
  if (p.systemPrompt) kept.push('角色指令');
  if (Array.isArray(p.greetings) && p.greetings.length) kept.push(`开场白 ${p.greetings.length} 条`);
  if (Array.isArray(p.exampleMessages) && p.exampleMessages.length) kept.push(`示例对话 ${p.exampleMessages.length} 条`);
  if (p.avatar) kept.push('头像');
  const finalEmotions = Array.isArray(p.emotions)
    ? p.emotions.filter((item) => item && typeof item.image === 'string' && DATA_IMAGE_RE.test(item.image) && String(item.label || '').trim())
    : [];
  if (finalEmotions.length) kept.push(`表情差分 ${finalEmotions.length} 张`);
  if (p.background) kept.push('背景图');
  if (worldBook && Array.isArray(worldBook.entries) && worldBook.entries.length) kept.push(`世界书 ${worldBook.entries.length} 条`);

  const warnings = [...assets.warnings];
  if (assets.emotions.length && assets.emotions.length > finalEmotions.length) {
    warnings.push(`有 ${assets.emotions.length - finalEmotions.length} 张表情因体积过大或格式限制未能保留`);
  }
  if (assets.background && !p.background) warnings.push('背景图片未能保留（体积过大或格式不支持）');
  const rawBook = c.character_book || c.data?.character_book;
  if (rawBook && Array.isArray(rawBook.entries) && rawBook.entries.length && !worldBook) warnings.push('角色卡世界书条目为空或无效，未创建世界书');

  return {
    spec,
    kept,
    unsupported: trimReportList(assets.unsupported),
    warnings: trimReportList(warnings),
  };
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片解码失败'));
    img.src = src;
  });
}

function drawToCanvas(img, width, height, fillWhite) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  if (fillWhite) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
  } else {
    ctx.clearRect(0, 0, width, height);
  }
  ctx.drawImage(img, 0, 0, width, height);
  return canvas;
}

function imageHasAlpha(image) {
  // 采样小画布检测透明像素，避免对整张大图 getImageData
  try {
    const probe = document.createElement('canvas');
    probe.width = 64;
    probe.height = 64;
    const ctx = probe.getContext('2d', { willReadFrequently: true });
    if (!ctx) return true;
    ctx.clearRect(0, 0, 64, 64);
    ctx.drawImage(image, 0, 0, 64, 64);
    const pixels = ctx.getImageData(0, 0, 64, 64).data;
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] < 250) return true;
    }
    return false;
  } catch { return true; }
}

/**
 * 在浏览器里把图片缩放到最长边 ≤ maxEdge：
 * - 不透明图输出 JPEG（默认 quality 0.86）
 * - 透明图输出 WebP（保留 alpha，浏览器不支持时回退 PNG）
 * - 已经足够小且格式合适的图原样返回；canvas 不可用 / 解码失败也原样返回
 */
export async function shrinkEmotionImage(dataUrl, options = {}) {
  const source = typeof dataUrl === 'string' ? dataUrl.trim() : '';
  if (!DATA_IMAGE_RE.test(source)) return source;
  if (typeof document === 'undefined' || typeof Image === 'undefined') return source;
  const maxEdge = Math.max(64, Number(options.maxEdge) || EMOTION_IMAGE_MAX_EDGE);
  const quality = Math.min(1, Math.max(0.3, Number(options.quality) || EMOTION_IMAGE_QUALITY));
  const maxBytes = Math.max(64 * 1024, Number(options.maxBytes) || EMOTION_IMAGE_MAX_BYTES);
  const sourceMime = mimeFromDataUrl(source);
  const simpleType = ['image/jpeg', 'image/png', 'image/webp'].includes(sourceMime);
  try {
    const img = await loadImageElement(source);
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (!width || !height) return source;
    const longest = Math.max(width, height);
    if (simpleType && longest <= maxEdge && dataUrlBytes(source) <= maxBytes) return source;
    const scale = longest > maxEdge ? maxEdge / longest : 1;
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));
    const alphaCandidate = ['image/png', 'image/webp', 'image/gif', 'image/avif'].includes(sourceMime);
    const hasAlpha = alphaCandidate && imageHasAlpha(img);
    let output = '';
    if (!hasAlpha) {
      const canvas = drawToCanvas(img, targetW, targetH, true);
      if (!canvas) return source;
      output = canvas.toDataURL('image/jpeg', quality);
      if (dataUrlBytes(output) > maxBytes) {
        const smaller = drawToCanvas(img, Math.max(1, Math.round(targetW * 0.75)), Math.max(1, Math.round(targetH * 0.75)), true);
        if (smaller) {
          const retry = smaller.toDataURL('image/jpeg', Math.min(quality, 0.75));
          if (retry && dataUrlBytes(retry) < dataUrlBytes(output)) output = retry;
        }
      }
    } else {
      const canvas = drawToCanvas(img, targetW, targetH, false);
      if (!canvas) return source;
      try { output = canvas.toDataURL('image/webp', quality); } catch { output = ''; }
      if (!/^data:image\/webp/i.test(output)) output = canvas.toDataURL('image/png');
      if (dataUrlBytes(output) > maxBytes) {
        const smaller = drawToCanvas(img, Math.max(1, Math.round(targetW * 0.75)), Math.max(1, Math.round(targetH * 0.75)), false);
        if (smaller) {
          let retry = '';
          try { retry = smaller.toDataURL('image/webp', Math.min(quality, 0.8)); } catch { retry = ''; }
          if (!/^data:image\/webp/i.test(retry)) retry = smaller.toDataURL('image/png');
          if (retry && dataUrlBytes(retry) < dataUrlBytes(output)) output = retry;
        }
      }
    }
    return DATA_IMAGE_RE.test(output) ? output : source;
  } catch { return source; }
}

/**
 * 异步压缩角色上的表情立绘与背景图，并按 1.5MB 上限丢弃无法压缩的图片。
 * 返回 { persona, warnings }；不修改入参对象。
 */
export async function normalizeEmotionAssets(persona, options = {}) {
  const source = persona && typeof persona === 'object' ? persona : {};
  const warnings = [];
  const maxEdge = Number(options.maxEdge) || EMOTION_IMAGE_MAX_EDGE;
  const quality = Number(options.quality) || EMOTION_IMAGE_QUALITY;
  const maxBytes = Number(options.maxBytes) || EMOTION_IMAGE_MAX_BYTES;
  const emotions = [];
  const seen = new Set();
  for (const item of Array.isArray(source.emotions) ? source.emotions : []) {
    if (emotions.length >= MAX_EMOTIONS) {
      warnings.push(`表情数量超过 ${MAX_EMOTIONS} 张，已忽略多余项`);
      break;
    }
    if (!item || typeof item !== 'object') continue;
    const rawImage = typeof item.image === 'string' ? item.image.trim() : '';
    let label = String(item.label || '').trim().replace(/\s+/g, ' ').slice(0, EMOTION_LABEL_MAX);
    if (!label) label = `emotion-${emotions.length + 1}`;
    if (!DATA_IMAGE_RE.test(rawImage)) {
      warnings.push(`表情「${label}」图片格式不支持，已跳过`);
      continue;
    }
    const key = label.toLowerCase();
    if (seen.has(key)) {
      warnings.push(`表情标签「${label}」重复，已忽略`);
      continue;
    }
    let image = rawImage;
    try { image = await shrinkEmotionImage(rawImage, { maxEdge, quality, maxBytes }); } catch { image = rawImage; }
    if (!DATA_IMAGE_RE.test(image)) {
      warnings.push(`表情「${label}」压缩失败，已跳过`);
      continue;
    }
    if (dataUrlBytes(image) > maxBytes) {
      const limitMb = Math.round((maxBytes / 1024 / 1024) * 10) / 10;
      warnings.push(`表情「${label}」图片压缩后仍超过 ${limitMb}MB，已跳过`);
      continue;
    }
    seen.add(key);
    emotions.push({ id: typeof item.id === 'string' && item.id ? item.id : newEmotionId(), label, image });
  }

  let background = typeof source.background === 'string' && DATA_IMAGE_RE.test(source.background.trim()) ? source.background.trim() : '';
  if (background) {
    try {
      background = await shrinkEmotionImage(background, { maxEdge: BACKGROUND_MAX_EDGE, quality: BACKGROUND_QUALITY, maxBytes: BACKGROUND_MAX_BYTES });
    } catch { /* 保留原图，下面按大小判断 */ }
    if (!DATA_IMAGE_RE.test(background) || dataUrlBytes(background) > BACKGROUND_MAX_BYTES) {
      warnings.push('背景图片过大或格式不支持，已跳过');
      background = '';
    }
  }

  return {
    persona: {
      ...source,
      emotions,
      defaultEmotion: pickDefaultEmotion(emotions, source.defaultEmotion),
      background,
    },
    warnings,
  };
}

/**
 * 角色卡导入的异步入口：同步映射 → 压缩表情/背景 → 生成世界书与导入报告。
 * 返回 { persona, worldBook, report }，其中 persona.importReport 也会写入 report（紧凑，最多 12 条列表）。
 */
export async function prepareCardPersona(card, avatarDataUrl = '') {
  const base = cardToPersona(card, avatarDataUrl);
  const { persona: rawPersona, warnings: assetWarnings } = await normalizeEmotionAssets(base);
  const rawWorldBook = cardToWorldBook(card, rawPersona.name);
  // 角色卡统一按简体导入（界面为简体中文；避免卡自带的繁体模板/提示词导致整段回复繁体）。
  const persona = simplifyPersona(rawPersona);
  const worldBook = rawWorldBook ? simplifyWorldBook(rawWorldBook) : rawWorldBook;
  const report = describeCardImport(card, persona, worldBook);
  report.warnings = trimReportList([...report.warnings, ...assetWarnings]);
  persona.importReport = report;
  return { persona, worldBook, report };
}
