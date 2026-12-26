/**
 * 角色卡作用域隔离：
 * - 把角色卡导入的世界书/正则绑定到 personaId；旧数据按名称与 [InitVar] 变量名推断归属；
 * - 每个会话只应用自己的卡世界书 + 无归属共享世界书，只应用自己的卡正则 + 全局正则；
 * - 避免多张卡都用 <StatusPlaceHolderImpl/> / [InitVar] 时互相串状态栏与变量。
 */
import { toSimplifiedChinese } from './chineseConvert.js';

export function normalizeScopeName(value) {
  return toSimplifiedChinese(String(value ?? '')).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

function longestCommonSubstring(a, b) {
  if (!a || !b) return 0;
  const prev = new Array(b.length + 1).fill(0);
  let best = 0;
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = 0;
    for (let j = 1; j <= b.length; j += 1) {
      const temp = prev[j];
      if (a[i - 1] === b[j - 1]) {
        prev[j] = diagonal + 1;
        if (prev[j] > best) best = prev[j];
      } else {
        prev[j] = 0;
      }
      diagonal = temp;
    }
  }
  return best;
}

function worldBookScoreForPersona(book, persona) {
  const bookName = normalizeScopeName(book?.name);
  const personaName = normalizeScopeName(persona?.name);
  if (!bookName || !personaName) return 0;
  if (bookName === personaName || bookName.includes(personaName) || personaName.includes(bookName)) return 1000 + Math.min(bookName.length, personaName.length);
  const lcs = longestCommonSubstring(bookName, personaName);
  if (lcs >= 3) return lcs;
  // 书名去掉“世界书/角色卡/优化版”等后缀后也可能与角色名重叠
  const trimmed = bookName.replace(/(世界书|角色卡|合并|优化|新版|v\d+|核心|卡|书)+/g, '');
  if (trimmed && trimmed !== bookName && (trimmed === personaName || personaName.includes(trimmed) || trimmed.includes(personaName))) return 900 + trimmed.length;
  return 0;
}

export function inferWorldBookOwnerId(book, personas) {
  if (typeof book?.personaId === 'string' && book.personaId) {
    const list = Array.isArray(personas) ? personas : [];
    if (!list.length || list.some((persona) => persona?.id === book.personaId)) return book.personaId;
  }
  const list = Array.isArray(personas) ? personas : [];
  let bestId = '';
  let bestScore = 0;
  let tied = false;
  for (const persona of list) {
    const score = worldBookScoreForPersona(book, persona);
    if (score > bestScore) { bestScore = score; bestId = persona?.id || ''; tied = false; }
    else if (score > 0 && score === bestScore) tied = true;
  }
  return bestScore >= 3 && !tied ? bestId : '';
}

/** 返回当前角色可用的世界书：自己的卡世界书 + 未归属任何卡的共享世界书；不包含其它角色卡的。 */
export function scopedWorldBooksForPersona(worldBooks, persona, personas) {
  const list = (Array.isArray(worldBooks) ? worldBooks : []).filter((book) => book && typeof book === 'object');
  const personaId = persona?.id || '';
  if (!personaId) return list;
  return list.filter((book) => {
    const ownerId = inferWorldBookOwnerId(book, personas);
    return !ownerId || ownerId === personaId;
  });
}

/** 只应用当前角色卡的正则规则 + 无归属的全局规则（不串其它卡的状态栏模板）。 */
export function regexRulesForPersona(rules, personaId = '') {
  const list = Array.isArray(rules) ? rules : [];
  return list.filter((rule) => rule && typeof rule === 'object' && (!rule.personaId || rule.personaId === personaId));
}

function initVarTokensOfBook(book) {
  const tokens = new Set();
  if (!book || typeof book !== 'object') return tokens;
  for (const entry of Array.isArray(book.entries) ? book.entries : []) {
    const name = String(entry?.name || entry?.comment || '').trim();
    if (!/^\[?\s*init\s*var(?:s|iables)?\s*\]?$/i.test(name) && !/\[initvar\]/i.test(name)) continue;
    const content = String(entry?.content || '').trim();
    try {
      const start = content.indexOf('{');
      const end = content.lastIndexOf('}');
      const parsed = start >= 0 && end > start ? JSON.parse(content.slice(start, end + 1)) : null;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const key of Object.keys(parsed)) {
          const clean = String(key || '').trim();
          if (clean && !clean.startsWith('$') && !['世界', '系统', '世界书'].includes(clean)) tokens.add(toSimplifiedChinese(clean));
        }
      }
    } catch { /* ignore invalid initvar */ }
  }
  return tokens;
}

export function personaScopeTokens(persona, worldBooks, personas) {
  const tokens = new Set();
  const name = normalizeScopeName(persona?.name);
  if (name.length >= 2) tokens.add(name);
  for (const book of scopedWorldBooksForPersona(worldBooks, persona, personas)) {
    for (const token of initVarTokensOfBook(book)) if (token.length >= 2) tokens.add(token);
  }
  return tokens;
}

function inferRegexOwnerId(rule, personas, worldBooks) {
  const text = toSimplifiedChinese(`${rule?.name || ''} ${rule?.pattern || ''} ${rule?.replacement || ''}`);
  if (!text.trim()) return '';
  let bestId = '';
  let bestScore = 0;
  let tied = false;
  for (const persona of Array.isArray(personas) ? personas : []) {
    let score = 0;
    const personaName = String(persona?.name || '').trim();
    if (personaName && text.includes(personaName)) score += 10;
    for (const token of personaScopeTokens(persona, worldBooks, personas)) {
      if (token.length >= 2 && text.includes(token)) score += token.length >= 3 ? 3 : 1;
    }
    if (score > bestScore) { bestScore = score; bestId = persona?.id || ''; tied = false; }
    else if (score > 0 && score === bestScore) tied = true;
  }
  return bestScore > 0 && !tied ? bestId : '';
}

export function inferPromptOnlyRule(rule) {
  if (!rule || typeof rule !== 'object') return rule;
  if (rule.promptOnly === true ? rule.markdownOnly !== true : false) return rule;
  const name = String(rule.name || '');
  if (String(rule.replacement ?? '') === '' && /对\s*AI|隐藏.*AI|hide\s*(from\s*)?AI/i.test(name)) {
    return { ...rule, promptOnly: true, markdownOnly: false };
  }
  return rule;
}

/** 旧数据迁移：给未绑定的角色卡世界书/正则推断归属，并把“对 AI 隐藏”从显示规则中排除。 */
export function migrateCardScopes({ personas = [], worldBooks = [], regexRules = [] } = {}) {
  const personaList = Array.isArray(personas) ? personas : [];
  const nextBooks = (Array.isArray(worldBooks) ? worldBooks : []).map((book) => {
    if (!book || typeof book !== 'object') return book;
    if (typeof book.personaId === 'string' && book.personaId) return book;
    const ownerId = inferWorldBookOwnerId(book, personaList);
    return ownerId ? { ...book, personaId: ownerId } : book;
  });
  const nextRules = (Array.isArray(regexRules) ? regexRules : []).map((rawRule) => {
    if (!rawRule || typeof rawRule !== 'object') return rawRule;
    let rule = inferPromptOnlyRule(rawRule);
    if (!rule.personaId) {
      const ownerId = inferRegexOwnerId(rule, personaList, nextBooks);
      if (ownerId) rule = { ...rule, personaId: ownerId };
    }
    return rule;
  });
  return { personas: personaList, worldBooks: nextBooks, regexRules: nextRules };
}

/**
 * 按当前聊天所属角色卡同步世界书启用状态：
 * - 当前角色卡绑定的世界书启用；
 * - 其它角色卡绑定的世界书停用（切回那张卡的聊天时会被重新启用）；
 * - 无 personaId 的共享世界书（如生图词库）保持用户原来的启用状态，不受切换影响。
 */
export function activeWorldBooksForPersona(worldBooks, personaId = '') {
  return (Array.isArray(worldBooks) ? worldBooks : []).map((book) => {
    if (!book || typeof book !== 'object' || !book.personaId) return book;
    const shouldEnable = Boolean(personaId) && book.personaId === personaId;
    return book.enabled === shouldEnable ? book : { ...book, enabled: shouldEnable };
  });
}
