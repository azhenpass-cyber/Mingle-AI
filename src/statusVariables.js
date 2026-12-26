import { toSimplifiedChinese, simplifyDeep } from './chineseConvert.js';

/**
 * 兼容 SillyTavern 变量卡（MVU）的状态变量解析：
 * - 从世界书 [InitVar] 条目读取初始 stat_data（即使该条目在提示词中停用）；
 * - 按消息顺序解析 <UpdateVariable> 中的 _.set / _.add / _.insert / _.remove；
 * - 生成当前 stat_data，供状态栏 HTML 卡片注入使用。
 * 纯函数，不依赖 React/Electron/DOM，不执行模型输出中的任何 JS。
 * 只应在该卡自带 <StatusPlaceHolderImpl/> 占位符 / [InitVar] 时使用，不影响其它角色卡格式。
 */

function splitTopLevel(text, separator = ',') {
  const out = [];
  let current = '';
  let quote = '';
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      current += ch;
      if (ch === '\\' && i + 1 < text.length) { current += text[++i]; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; current += ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') { depth += 1; current += ch; continue; }
    if (ch === ')' || ch === ']' || ch === '}') { depth = Math.max(0, depth - 1); current += ch; continue; }
    if (ch === separator && depth === 0) { out.push(current); current = ''; continue; }
    current += ch;
  }
  out.push(current);
  return out;
}

function findTopLevelColon(text) {
  let quote = '';
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') { depth += 1; continue; }
    if (ch === ')' || ch === ']' || ch === '}') { depth = Math.max(0, depth - 1); continue; }
    if (ch === ':' && depth === 0) return i;
  }
  return -1;
}

function decodeString(inner) {
  return String(inner).replace(/\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g, (_, esc) => {
    if (esc[0] === 'u' && esc.length === 5) return String.fromCharCode(parseInt(esc.slice(1), 16));
    if (esc[0] === 'x' && esc.length === 3) return String.fromCharCode(parseInt(esc.slice(1), 16));
    if (esc === 'n') return '\n';
    if (esc === 'r') return '\r';
    if (esc === 't') return '\t';
    if (esc === 'b') return '\b';
    if (esc === 'f') return '\f';
    return esc;
  });
}

/** 安全解析模型输出的字面量：字符串/数字/布尔/null/数组/对象；解析失败时退化为原始文本。 */
export function parseVariableLiteral(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  const first = text[0];
  const last = text[text.length - 1];
  if ((first === "'" || first === '"' || first === '`') && last === first && text.length >= 2) {
    return decodeString(text.slice(1, -1));
  }
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (text === 'null') return null;
  if (text === 'undefined') return undefined;
  if (/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(text)) return Number(text);
  if (first === '[' && last === ']') {
    const inner = text.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevel(inner).map((part) => parseVariableLiteral(part));
  }
  if (first === '{' && last === '}') {
    const inner = text.slice(1, -1).trim();
    const obj = {};
    if (!inner) return obj;
    for (const part of splitTopLevel(inner)) {
      if (!part.trim()) continue;
      const colon = findTopLevelColon(part);
      if (colon < 0) continue;
      const keyRaw = part.slice(0, colon).trim();
      const key = parseVariableLiteral(keyRaw);
      obj[String(key)] = parseVariableLiteral(part.slice(colon + 1));
    }
    return obj;
  }
  return text;
}

function stripJsComments(text) {
  const src = String(text ?? '');
  let out = '';
  let quote = '';
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < src.length) { out += src[++i]; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; out += ch; continue; }
    if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i += 1;
      out += '\n';
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 1;
      out += ' ';
      continue;
    }
    out += ch;
  }
  return out;
}

/** 从一段文本中提取 _.method(args) 调用（只在引号外识别，括号按层级配对）。 */
export function extractVariableCalls(text) {
  const src = stripJsComments(text);
  const calls = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < src.length) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === quote) { i += 1; break; }
        i += 1;
      }
      continue;
    }
    if (ch !== '_' || src[i + 1] !== '.') { i += 1; continue; }
    let j = i + 2;
    while (j < src.length && /[A-Za-z0-9_$]/.test(src[j])) j += 1;
    const name = src.slice(i + 2, j);
    while (j < src.length && /\s/.test(src[j])) j += 1;
    if (!name || src[j] !== '(') { i = Math.max(i + 1, j); continue; }
    const start = j + 1;
    let depth = 1;
    let k = start;
    let quote = '';
    while (k < src.length && depth > 0) {
      const c = src[k];
      if (quote) {
        if (c === '\\') { k += 2; continue; }
        if (c === quote) quote = '';
        k += 1;
        continue;
      }
      if (c === "'" || c === '"' || c === '`') { quote = c; k += 1; continue; }
      if (c === '(') depth += 1;
      else if (c === ')') depth -= 1;
      k += 1;
    }
    if (depth !== 0) break;
    const argText = src.slice(start, k - 1);
    const args = splitTopLevel(argText).map(parseVariableLiteral);
    calls.push({ name: name.toLowerCase(), args });
    i = k;
  }
  return calls;
}

function pathKeys(path) {
  return String(path ?? '')
    .replace(/^stat_data\./i, '')
    .split('.')
    .map((part) => part.trim().replace(/^\[['"]?|['"]?\]$/g, ''))
    .filter(Boolean);
}

function getPath(root, path) {
  const keys = pathKeys(path);
  let node = root;
  for (const key of keys) {
    if (node === null || node === undefined || typeof node !== 'object') return undefined;
    node = node[key];
  }
  return node;
}

function setPath(root, path, value) {
  const keys = pathKeys(path);
  if (!keys.length) return;
  let node = root;
  for (let i = 0; i < keys.length - 1; i += 1) {
    const key = keys[i];
    if (!node[key] || typeof node[key] !== 'object') node[key] = {};
    node = node[key];
  }
  node[keys[keys.length - 1]] = value;
}

/** 对目标对象应用一条变量操作（内部就地修改传入的副本）。 */
export function applyVariableCall(state, call) {
  const name = String(call?.name || '').toLowerCase();
  const args = Array.isArray(call?.args) ? call.args : [];
  const path = typeof args[0] === 'string' ? toSimplifiedChinese(args[0]) : '';
  if (!path) return state;
  if (name === 'set') {
    // 变量卡常见写法：_.set('path', 'old', 'new')；也兼容 _.set('path', value)。
    const value = simplifyDeep(args.length >= 3 ? args[2] : args[1]);
    setPath(state, path, value);
    return state;
  }
  if (name === 'add') {
    const delta = Number(args[1]);
    if (!Number.isFinite(delta)) return state;
    const current = Number(getPath(state, path));
    setPath(state, path, (Number.isFinite(current) ? current : 0) + delta);
    return state;
  }
  if (name === 'insert' || name === 'push') {
    if (args.length >= 3) {
      const current = getPath(state, path);
      const target = current && typeof current === 'object' && !Array.isArray(current) ? current : {};
      if (target !== current) setPath(state, path, target);
      target[toSimplifiedChinese(String(args[1]))] = simplifyDeep(args[2]);
      return state;
    }
    const current = getPath(state, path);
    if (Array.isArray(current)) current.push(simplifyDeep(args[1]));
    else setPath(state, path, [simplifyDeep(args[1])]);
    return state;
  }
  if (name === 'remove' || name === 'delete') {
    const current = getPath(state, path);
    if (Array.isArray(current)) {
      const targetItem = simplifyDeep(args[1]);
      const index = current.findIndex((item) => item === targetItem || String(item) === String(targetItem));
      if (index >= 0) current.splice(index, 1);
    } else if (current && typeof current === 'object') {
      delete current[toSimplifiedChinese(String(args[1]))];
    }
    return state;
  }
  return state;
}

export function extractUpdateVariableBlocks(text) {
  const out = [];
  const src = String(text ?? '');
  const re = /<\s*UpdateVariable\s*>([\s\S]*?)<\s*\/\s*UpdateVariable\s*>/gi;
  let match;
  while ((match = re.exec(src))) out.push(match[1]);
  return out;
}

export function applyUpdateVariableText(state, text) {
  for (const block of extractUpdateVariableBlocks(text)) {
    for (const call of extractVariableCalls(block)) applyVariableCall(state, call);
  }
  return state;
}

function cloneJsonValue(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(cloneJsonValue);
  const out = {};
  for (const [key, item] of Object.entries(value)) out[key] = cloneJsonValue(item);
  return out;
}

function deepMerge(target, source) {
  if (!source || typeof source !== 'object') return target;
  for (const [key, value] of Object.entries(source)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && target[key] && typeof target[key] === 'object' && !Array.isArray(target[key])) {
      deepMerge(target[key], value);
    } else {
      target[key] = cloneJsonValue(value);
    }
  }
  return target;
}

export function parseInitVarContent(content) {
  let text = String(content ?? '').trim();
  if (!text) return null;
  const fence = text.match(/^```[a-zA-Z0-9_-]*\s*\n?([\s\S]*?)```$/);
  if (fence) text = fence[1].trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  const body = text.slice(start, end + 1);
  try {
    const parsed = JSON.parse(body);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    const parsed = parseVariableLiteral(body);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  }
}

function isInitVarEntry(entry) {
  const name = String(entry?.name || entry?.comment || '').trim();
  return /^\[?\s*init\s*var(?:s|iables)?\s*\]?$/i.test(name) || /\[initvar\]/i.test(name);
}

/** 从已启用世界书里找 [InitVar] 条目并合并初始 stat_data（条目自身停用也生效，因为它是变量初始化数据而非提示词）。 */
export function collectInitialStatData(worldBooks) {
  let state = {};
  let found = false;
  const books = Array.isArray(worldBooks) ? worldBooks : [];
  for (const book of books) {
    if (!book || book.enabled === false) continue;
    for (const entry of Array.isArray(book.entries) ? book.entries : []) {
      if (!isInitVarEntry(entry)) continue;
      const parsed = parseInitVarContent(entry.content);
      if (!parsed) continue;
      state = deepMerge(state, simplifyDeep(parsed));
      found = true;
    }
  }
  return found ? state : null;
}

/**
 * 计算会话当前 stat_data：
 * 初始值来自 [InitVar]，再按消息顺序应用所有 <UpdateVariable>。
 * 返回值直接作为 iframe 的 stat_data；没有任何变量数据时返回 null。
 */
export function buildStatusVariables({ messages = [], worldBooks = [], messageId = '', userName = '', charName = '' } = {}) {
  const initial = collectInitialStatData(worldBooks);
  let state = initial ? cloneJsonValue(initial) : {};
  let hasOps = false;
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || typeof message.content !== 'string') continue;
    if (!/<UpdateVariable/i.test(message.content)) continue;
    const before = JSON.stringify(state);
    applyUpdateVariableText(state, message.content);
    if (JSON.stringify(state) !== before) hasOps = true;
  }
  const hasData = Boolean(initial) || hasOps;
  let finalState = simplifyDeep(state);
  if (userName || charName) {
    const replaceMacros = (value) => {
      if (typeof value === 'string') {
        return value
          .replace(/\{\{\s*user\s*\}\}/gi, () => String(userName || '你'))
          .replace(/\{\{\s*char\s*\}\}/gi, () => String(charName || '角色'));
      }
      if (Array.isArray(value)) return value.map(replaceMacros);
      if (value && typeof value === 'object') {
        const out = {};
        for (const [key, item] of Object.entries(value)) out[key] = replaceMacros(item);
        return out;
      }
      return value;
    };
    finalState = replaceMacros(finalState);
  }
  return hasData ? { stat_data: finalState, messageId: String(messageId || '') } : null;
}

/** 判断会话/角色是否使用 MVU 变量卡状态栏占位符（仅这类卡才注入变量数据与补状态栏）。 */
export function usesStatusPlaceholder(messages, persona) {
  const list = Array.isArray(messages) ? messages : [];
  if (list.some((message) => /<StatusPlaceHolderImpl\s*\/?>/i.test(String(message?.content || '')))) return true;
  const greetings = Array.isArray(persona?.greetings) ? persona.greetings : [];
  return greetings.some((greeting) => /<StatusPlaceHolderImpl\s*\/?>/i.test(String(greeting || '')));
}

/** 预览/摘要用：去掉状态卡、场景数据块、变量更新等元数据标签。 */
export function stripVariableDataTags(text) {
  return String(text ?? '')
    .replace(/<Status_block>[\s\S]*?<\/Status_block>/gi, ' ')
    .replace(/<\/?maintext[^>]*>/gi, ' ')
    .replace(/<UpdateVariable>[\s\S]*?<\/UpdateVariable>/gi, ' ')
    .replace(/<Analysis>[\s\S]*?<\/Analysis>/gi, ' ')
    .replace(/<RoundSummary>[\s\S]*?<\/RoundSummary>/gi, ' ')
    .replace(/<Slate>[\s\S]*?<\/Slate>/gi, ' ')
    .replace(/<arpg>[\s\S]*?<\/arpg>/gi, ' ')
    .replace(/<details[\s>][\s\S]*?<\/details>/gi, ' ')
    .replace(/<StatusPlaceHolderImpl\s*\/?>/gi, ' ')
    .replace(/<appearance>[\s\S]*?<\/appearance>/gi, ' ');
}
