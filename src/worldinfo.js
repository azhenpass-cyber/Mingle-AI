/**
 * 世界书触发增强（纯函数、无外部依赖）。
 *
 * 与 library.js 解耦：不 import 任何模块，宏替换通过 options.resolveContent 回调完成；
 * 未提供回调时使用内置的简易宏替换（char / user / random / setvar / getvar / 注释）。
 */

import { estimateTokens } from './tokenEstimate.js';

export const DEFAULT_WORLDINFO_SCAN_DEPTH = 6;
export const DEFAULT_WORLDINFO_TOKEN_BUDGET = 0;
export const SELECTIVE_LOGICS = ['AND_ANY', 'AND_ALL', 'NOT_ANY', 'NOT_ALL'];
const MAX_RECURSIVE_ROUNDS = 3;
const KEYWORD_SPLIT = /[,，、\n]/;
// SillyTavern 的 selectiveLogic 数值映射：0=AND_ANY、1=NOT_ALL、2=NOT_ANY、3=AND_ALL。
const SELECTIVE_LOGIC_BY_NUMBER = { 0: 'AND_ANY', 1: 'NOT_ALL', 2: 'NOT_ANY', 3: 'AND_ALL' };

/** 把 SillyTavern 的数值/字符串 selectiveLogic 归一化为 Mingle 的四种字符串枚举。 */
export function normalizeSelectiveLogic(value, fallback = 'AND_ANY') {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'number' && Number.isFinite(value)) return SELECTIVE_LOGIC_BY_NUMBER[Math.trunc(value)] || fallback;
  const text = String(value).trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (SELECTIVE_LOGICS.includes(text)) return text;
  if (/^\d+$/.test(text)) return SELECTIVE_LOGIC_BY_NUMBER[Number(text)] || fallback;
  return fallback;
}

function isObject(value) {
  return value !== null && typeof value === 'object';
}

function toPositiveInt(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return fallback;
  return Math.max(1, Math.round(number));
}

function toOptionalBoolean(value, fallback) {
  if (typeof value === 'boolean') return value;
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'number') return value !== 0;
  const text = String(value).trim().toLowerCase();
  if (text === 'true' || text === '1' || text === 'on' || text === 'yes') return true;
  if (text === 'false' || text === '0' || text === 'off' || text === 'no') return false;
  return fallback;
}

function toBudget(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(0, Math.round(number));
}

function toKeywordList(value) {
  let list;
  if (Array.isArray(value)) list = value;
  else if (isObject(value)) list = Object.values(value);
  else if (value === null || value === undefined) list = [];
  else list = String(value).split(KEYWORD_SPLIT);
  return list.map((item) => String(item ?? '').trim()).filter(Boolean);
}

function pickKeywordsRaw(entry) {
  if (entry.keywords !== undefined && entry.keywords !== null) return entry.keywords;
  if (entry.keys !== undefined && entry.keys !== null) return entry.keys;
  if (entry.key !== undefined && entry.key !== null) return entry.key;
  return [];
}

function pickSecondaryRaw(entry) {
  if (entry.secondaryKeys !== undefined && entry.secondaryKeys !== null) return entry.secondaryKeys;
  if (entry.secondary_keys !== undefined && entry.secondary_keys !== null) return entry.secondary_keys;
  if (entry.keysecondary !== undefined && entry.keysecondary !== null) return entry.keysecondary;
  return [];
}

function pickSelectiveLogicRaw(entry) {
  if (entry.selectiveLogic !== undefined && entry.selectiveLogic !== null) return entry.selectiveLogic;
  if (entry.selective_logic !== undefined && entry.selective_logic !== null) return entry.selective_logic;
  return undefined;
}

function pickCaseSensitiveRaw(entry) {
  if (entry.caseSensitive !== undefined && entry.caseSensitive !== null) return entry.caseSensitive;
  if (entry.case_sensitive !== undefined && entry.case_sensitive !== null) return entry.case_sensitive;
  return false;
}

function pickMatchWholeWordsRaw(entry) {
  if (entry.matchWholeWords !== undefined && entry.matchWholeWords !== null) return entry.matchWholeWords;
  if (entry.match_whole_words !== undefined && entry.match_whole_words !== null) return entry.match_whole_words;
  return false;
}

function isEntryDisabled(entry) {
  if (entry.enabled === false) return true;
  if (entry.disable === true || entry.disabled === true) return true;
  return false;
}

function describeSecondaryFailure(state, keywords, secondaryKeys) {
  const logic = state.selectiveLogic || 'AND_ANY';
  const primaryText = keywords.length ? `主关键词命中（${keywords.join('、')}）` : '主关键词命中';
  if (logic === 'AND_ALL') {
    const missing = state.secondary.filter((matcher) => !secondaryKeys.includes(matcher.raw)).map((matcher) => matcher.raw);
    return `${primaryText}，但 AND_ALL 需要全部次要关键词命中；缺少：${missing.join('、') || '（未知）'}`;
  }
  if (logic === 'NOT_ANY') {
    return `${primaryText}，但 NOT_ANY 要求次要关键词全部不命中；实际命中：${secondaryKeys.join('、')}`;
  }
  if (logic === 'NOT_ALL') {
    return `${primaryText}，但 NOT_ALL 要求至少一个次要关键词不命中；实际全部命中：${secondaryKeys.join('、')}`;
  }
  return `${primaryText}，但次要关键词未命中（AND_ANY）`;
}

function parseRegexKeyword(keyword, caseSensitive = false) {
  if (keyword.length < 3 || keyword[0] !== '/') return null;
  let lastSlash = -1;
  for (let i = keyword.length - 1; i > 0; i -= 1) {
    if (keyword[i] !== '/') continue;
    let backslashes = 0;
    for (let j = i - 1; j >= 0 && keyword[j] === '\\'; j -= 1) backslashes += 1;
    if (backslashes % 2 === 0) {
      lastSlash = i;
      break;
    }
  }
  if (lastSlash <= 0) return null;
  const source = keyword.slice(1, lastSlash);
  const rawFlags = keyword.slice(lastSlash + 1);
  if (!source || !/^[a-z]*$/.test(rawFlags)) return null;
  // 默认大小写不敏感（沿用旧行为）；条目显式 caseSensitive=true 时不再自动补 i，
  // 但仍尊重用户自己写出的 /.../i 标志。
  const flags = caseSensitive || rawFlags.includes('i') ? rawFlags : `${rawFlags}i`;
  try {
    return new RegExp(source, flags);
  } catch {
    // 非法正则按普通字符串处理
    return null;
  }
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 全词匹配：仅对 ASCII 词字符边界做约束；中文等非 ASCII 关键词仍按包含匹配，避免误伤中文分词。 */
function wholeWordIncludes(haystack, needle) {
  if (!needle) return false;
  const left = /^[A-Za-z0-9_]/.test(needle) ? '(?<![A-Za-z0-9_])' : '';
  const right = /[A-Za-z0-9_]$/.test(needle) ? '(?![A-Za-z0-9_])' : '';
  try {
    return new RegExp(`${left}${escapeRegExp(needle)}${right}`).test(haystack);
  } catch {
    return haystack.includes(needle);
  }
}

function buildKeywordMatcher(rawKeyword, options = {}) {
  const raw = String(rawKeyword ?? '').trim();
  if (!raw) return null;
  const caseSensitive = options.caseSensitive === true;
  const matchWholeWords = options.matchWholeWords === true;
  const regex = parseRegexKeyword(raw, caseSensitive);
  if (regex) return { raw, regex, caseSensitive, wholeWord: matchWholeWords };
  return {
    raw,
    plain: caseSensitive ? raw : raw.toLowerCase(),
    caseSensitive,
    wholeWord: matchWholeWords,
  };
}

function compileMatchers(list, options = {}) {
  return list.map((item) => buildKeywordMatcher(item, options)).filter(Boolean);
}

function testMatcher(matcher, text, lowerText) {
  if (matcher.regex) {
    matcher.regex.lastIndex = 0;
    return matcher.regex.test(text);
  }
  const haystack = matcher.caseSensitive ? text : lowerText;
  if (matcher.wholeWord) return wholeWordIncludes(haystack, matcher.plain);
  return haystack.includes(matcher.plain);
}

function defaultResolveContent(content, charName, userName) {
  return String(content ?? '')
    .replace(/\{\{user\}\}/gi, userName)
    .replace(/\{\{char\}\}/gi, charName)
    .replace(/\{\{random::([\s\S]*?)\}\}/gi, (_match, options) => {
      const list = String(options).split('::');
      return list[Math.floor(Math.random() * list.length)] || '';
    })
    .replace(/\{\{setvar::[^}]*\}\}/gi, '')
    .replace(/\{\{getvar::[^}]*\}\}/gi, '')
    .replace(/\{\{\/\/[\s\S]*?\}\}/g, '');
}

function makePreview(text) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > 80 ? `${flat.slice(0, 80)}…` : flat;
}

function findVia(activeSources, keywordMatchers) {
  for (const source of activeSources) {
    for (const matcher of keywordMatchers) {
      if (testMatcher(matcher, source.content, source.contentLower)) return source.entryName;
    }
  }
  return activeSources[0]?.entryName || '';
}

/**
 * @param {Array} worldBooks 世界书数组（不修改传入对象）
 * @param {Array} messages 聊天消息数组（取每条 content）
 * @param {object} macros 兼容 { charName, userName }
 * @param {object} options { scanDepth, recursiveScanning, tokenBudget, charName, userName, resolveContent }
 * @returns {{ text: string, matches: Array, skipped: Array, scannedDepth: number, budgetTokens: number, usedTokens: number, totalChars: number, recursiveScanning: boolean }}
 */
export function buildWorldInfoDetailed(worldBooks, messages, macros = {}, options = {}) {
  const opts = isObject(options) ? options : {};
  const macroBag = isObject(macros) ? macros : {};
  const charName = String(opts.charName || macroBag.charName || '角色');
  const userName = String(opts.userName || macroBag.userName || '你');
  const baseScanDepth = toPositiveInt(opts.scanDepth, DEFAULT_WORLDINFO_SCAN_DEPTH);
  const baseRecursive = toOptionalBoolean(opts.recursiveScanning, false);
  const baseTokenBudget = toBudget(opts.tokenBudget, DEFAULT_WORLDINFO_TOKEN_BUDGET);
  const resolveContentOption = typeof opts.resolveContent === 'function'
    ? opts.resolveContent
    : (typeof opts.resolveEntryContent === 'function' ? opts.resolveEntryContent : null);

  const resolveEntry = (entry) => {
    let resolved;
    if (resolveContentOption) {
      try {
        resolved = resolveContentOption(entry);
      } catch {
        resolved = undefined;
      }
    }
    if (resolved === undefined || resolved === null) {
      resolved = defaultResolveContent(entry?.content ?? '', charName, userName);
    }
    return String(resolved);
  };

  const messageList = Array.isArray(messages) ? messages : [];
  const books = Array.isArray(worldBooks) ? worldBooks : [];
  const matches = [];
  const skipped = [];
  const chunks = [];
  let usedTokens = 0;
  let totalChars = 0;
  let anyRecursionEnabled = false;
  // 记录每本启用书实际生效的扫描深度与预算，供预览显示真实生效值（考虑书级覆盖）
  const bookStats = [];
  // 未设置书级 tokenBudget 的书共用全局预算；显式设置了书级预算的书按自己的预算裁剪
  let sharedBudgetUsedTokens = 0;

  books.forEach((book, bookIndex) => {
    if (!isObject(book) || book.enabled === false) return;

    const bookId = book.id !== undefined && book.id !== null && book.id !== '' ? String(book.id) : `book-${bookIndex}`;
    const bookName = String(book.name || '未命名世界书');
    const rawEntries = Array.isArray(book.entries)
      ? book.entries
      : (isObject(book.entries) ? Object.values(book.entries) : []);

    const scanDepth = toPositiveInt(book.scanDepth, baseScanDepth);
    const recursion = toOptionalBoolean(book.recursiveScanning, baseRecursive);
    const hasOwnBudget = book.tokenBudget !== null && book.tokenBudget !== undefined && book.tokenBudget !== ''
      && Number.isFinite(Number(book.tokenBudget));
    const bookTokenBudget = hasOwnBudget ? toBudget(book.tokenBudget, 0) : baseTokenBudget;
    if (recursion) anyRecursionEnabled = true;
    bookStats.push({
      bookId,
      bookName,
      scanDepth: Math.min(messageList.length, scanDepth),
      budgetTokens: bookTokenBudget,
      scanDepthOverridden: Boolean(book.scanDepth !== null && book.scanDepth !== undefined && book.scanDepth !== '' && Number.isFinite(Number(book.scanDepth))),
      budgetOverridden: hasOwnBudget,
    });

    const scanText = messageList.slice(-scanDepth).map((message) => String(message?.content ?? '')).join('\n');
    const lowerScanText = scanText.toLowerCase();

    const bookBaseSkips = [];
    const states = [];

    rawEntries.forEach((entry, entryIndex) => {
      if (!isObject(entry)) {
        bookBaseSkips.push({ bookId, bookName, entryId: `entry-${entryIndex}`, entryName: '无效条目', reason: 'invalid' });
        return;
      }
      const entryId = entry.id !== undefined && entry.id !== null && entry.id !== '' ? String(entry.id) : `entry-${entryIndex}`;
      const entryName = String(entry.name || '未命名条目');
      if (isEntryDisabled(entry)) {
        bookBaseSkips.push({ bookId, bookName, entryId, entryName, reason: 'disabled' });
        return;
      }
      const content = String(entry.content ?? '');
      if (!content.trim()) {
        bookBaseSkips.push({ bookId, bookName, entryId, entryName, reason: 'empty' });
        return;
      }
      const constant = Boolean(entry.constant);
      const keywordList = toKeywordList(pickKeywordsRaw(entry));
      const selectiveEnabled = entry.selective !== false;
      const secondaryList = selectiveEnabled ? toKeywordList(pickSecondaryRaw(entry)) : [];
      if (!constant && !keywordList.length) {
        bookBaseSkips.push({ bookId, bookName, entryId, entryName, reason: 'no-keyword' });
        return;
      }
      const selectiveLogic = normalizeSelectiveLogic(pickSelectiveLogicRaw(entry), 'AND_ANY');
      const caseSensitive = toOptionalBoolean(pickCaseSensitiveRaw(entry), false);
      const matchWholeWords = toOptionalBoolean(pickMatchWholeWordsRaw(entry), false);
      const matcherOptions = { caseSensitive, matchWholeWords };
      states.push({
        entry,
        entryIndex,
        entryId,
        entryName,
        constant,
        priority: Number.isFinite(Number(entry.priority)) ? Number(entry.priority) : 0,
        selectiveLogic,
        caseSensitive,
        matchWholeWords,
        keywords: compileMatchers(keywordList, matcherOptions),
        secondary: compileMatchers(secondaryList, matcherOptions),
        resolved: undefined,
        resolvedLower: '',
      });
    });

    // 列表顺序即发送顺序：世界书条目从上到下依次注入（越靠上的条目越先发送），不再用数字 priority 打乱列表顺序
    const ordered = states.slice().sort((a, b) => (a.entryIndex - b.entryIndex));

    const matchedMap = new Map();
    const secondaryMisses = new Map();
    const activeSources = [];

    const resolveState = (state) => {
      if (state.resolved === undefined) {
        state.resolved = resolveEntry(state.entry);
        state.resolvedLower = state.resolved.toLowerCase();
      }
      return state.resolved;
    };

    const evaluate = (state, text, lowerText) => {
      if (state.constant) return { keywords: [], keywordMatchers: [], secondaryKeys: [] };
      const keywordMatchers = state.keywords.filter((matcher) => testMatcher(matcher, text, lowerText));
      if (!keywordMatchers.length) return null;
      const keywords = keywordMatchers.map((matcher) => matcher.raw);
      if (!state.secondary.length) return { keywords, keywordMatchers, secondaryKeys: [] };
      const secondaryKeys = state.secondary.filter((matcher) => testMatcher(matcher, text, lowerText)).map((matcher) => matcher.raw);
      const logic = state.selectiveLogic || 'AND_ANY';
      let satisfied = false;
      if (logic === 'AND_ALL') satisfied = secondaryKeys.length === state.secondary.length;
      else if (logic === 'NOT_ANY') satisfied = secondaryKeys.length === 0;
      else if (logic === 'NOT_ALL') satisfied = secondaryKeys.length < state.secondary.length;
      else satisfied = secondaryKeys.length > 0; // AND_ANY（默认）
      if (!satisfied) return { blocked: true, keywords, keywordMatchers, secondaryKeys, selectiveLogic: logic };
      return { keywords, keywordMatchers, secondaryKeys, selectiveLogic: logic };
    };

    // 第 0 轮：最近 scanDepth 条消息
    const initialHits = [];
    for (const state of ordered) {
      if (state.constant) {
        matchedMap.set(state.entryIndex, { state, mode: 'constant', keywords: [], secondaryKeys: [], selectiveLogic: state.selectiveLogic });
        initialHits.push(state);
        continue;
      }
      const result = evaluate(state, scanText, lowerScanText);
      if (!result) continue;
      if (result.blocked) {
        secondaryMisses.set(state.entryIndex, {
          state,
          keywords: result.keywords,
          secondaryKeys: result.secondaryKeys,
          selectiveLogic: result.selectiveLogic || state.selectiveLogic,
        });
        continue;
      }
      matchedMap.set(state.entryIndex, {
        state,
        mode: 'keyword',
        keywords: result.keywords,
        secondaryKeys: result.secondaryKeys,
        selectiveLogic: result.selectiveLogic || state.selectiveLogic,
      });
      initialHits.push(state);
    }

    // 递归扫描：最多 3 轮；只使用已命中条目的正文（宏替换后）作为缓冲，不占聊天天数
    if (recursion) {
      for (const state of initialHits) {
        const content = resolveState(state);
        activeSources.push({ entryName: state.entryName, content, contentLower: content.toLowerCase() });
      }
      let recursiveText = activeSources.map((source) => source.content).join('\n');
      for (let round = 1; round <= MAX_RECURSIVE_ROUNDS && activeSources.length; round += 1) {
        if (!recursiveText.trim()) break;
        const lowerRecursiveText = recursiveText.toLowerCase();
        const roundHits = [];
        for (const state of ordered) {
          if (matchedMap.has(state.entryIndex)) continue;
          const result = evaluate(state, recursiveText, lowerRecursiveText);
          if (!result) continue;
          if (result.blocked) {
            if (!secondaryMisses.has(state.entryIndex)) secondaryMisses.set(state.entryIndex, {
              state,
              keywords: result.keywords,
              secondaryKeys: result.secondaryKeys,
              selectiveLogic: result.selectiveLogic || state.selectiveLogic,
            });
            continue;
          }
          const via = findVia(activeSources, result.keywordMatchers);
          matchedMap.set(state.entryIndex, {
            state,
            mode: 'recursive',
            keywords: result.keywords,
            secondaryKeys: result.secondaryKeys,
            selectiveLogic: result.selectiveLogic || state.selectiveLogic,
            via,
          });
          roundHits.push(state);
        }
        if (!roundHits.length) break;
        for (const state of roundHits) {
          const content = resolveState(state);
          activeSources.push({ entryName: state.entryName, content, contentLower: content.toLowerCase() });
        }
        recursiveText = activeSources.map((source) => source.content).join('\n');
      }
    }

    const bookSkips = [...bookBaseSkips];
    for (const { state, keywords, secondaryKeys, selectiveLogic } of secondaryMisses.values()) {
      if (matchedMap.has(state.entryIndex)) continue;
      bookSkips.push({
        bookId,
        bookName,
        entryId: state.entryId,
        entryName: state.entryName,
        reason: 'secondary-missing',
        logic: selectiveLogic || state.selectiveLogic || 'AND_ANY',
        keywords,
        secondaryKeys,
        detail: describeSecondaryFailure(state, keywords, secondaryKeys || []),
      });
    }
    // 每条已启用、但未命中的关键词条目都给出明确原因，便于“本轮发送了什么”解释。
    for (const state of ordered) {
      if (matchedMap.has(state.entryIndex) || secondaryMisses.has(state.entryIndex) || state.constant) continue;
      bookSkips.push({
        bookId,
        bookName,
        entryId: state.entryId,
        entryName: state.entryName,
        reason: 'primary-missing',
        logic: state.selectiveLogic || 'AND_ANY',
        keywords: [],
        detail: `主关键词未命中（${state.keywords.map((matcher) => matcher.raw).join('、')}）`,
      });
    }

    const bookMatches = [...matchedMap.values()].sort((a, b) => (a.state.entryIndex - b.state.entryIndex));
    const bookBudgetSkips = [];
    let bookUsedTokens = 0;

    for (const hit of bookMatches) {
      const { state } = hit;
      const resolved = resolveState(state);
      const chunk = `【${bookName} · ${state.entryName}】\n${resolved}`;
      const chars = chunk.length;
      // 统一估算口径（中文/混合场景）；估算，不是账单。
      const tokens = estimateTokens(chunk);
      // 书级 tokenBudget 覆盖全局默认：设置了就按该书自己的预算（0 = 不限制）；
      // 未设置的书共用全局预算（options.tokenBudget；0 = 不限制）
      const overBudget = hasOwnBudget
        ? (bookTokenBudget > 0 && bookUsedTokens + tokens > bookTokenBudget)
        : (baseTokenBudget > 0 && sharedBudgetUsedTokens + tokens > baseTokenBudget);
      if (overBudget) {
        bookBudgetSkips.push({
          bookId,
          bookName,
          entryId: state.entryId,
          entryName: state.entryName,
          reason: 'budget',
          tokens,
          detail: `超出 Token 预算（该条约 ${tokens} tokens）`,
        });
        continue;
      }
      if (hasOwnBudget) bookUsedTokens += tokens;
      else sharedBudgetUsedTokens += tokens;
      usedTokens += tokens;
      totalChars += chars;
      chunks.push(chunk);
      const match = {
        bookId,
        bookName,
        entryId: state.entryId,
        entryName: state.entryName,
        mode: hit.mode,
        reason: hit.mode,
        keywords: hit.keywords,
        secondaryKeys: hit.secondaryKeys,
        selectiveLogic: hit.selectiveLogic || state.selectiveLogic || 'AND_ANY',
        chars,
        tokens,
        contentPreview: makePreview(resolved),
      };
      if (hit.via !== undefined) match.via = hit.via;
      matches.push(match);
    }

    skipped.push(...bookSkips, ...bookBudgetSkips);
  });

  const effectiveDepths = [...new Set(bookStats.map((item) => item.scanDepth))];
  const effectiveBudgets = [...new Set(bookStats.map((item) => item.budgetTokens))];
  const singleBook = bookStats.length <= 1;
  const allSameBudget = effectiveBudgets.length <= 1;
  return {
    text: chunks.join('\n\n'),
    matches,
    skipped,
    // 单本书或所有书覆盖一致时返回实际生效值；多本书覆盖不一致时返回全局默认并附带 bookStats 供界面逐本说明
    scannedDepth: effectiveDepths.length ? (singleBook || effectiveDepths.length === 1 ? effectiveDepths[0] : Math.min(messageList.length, baseScanDepth)) : Math.min(messageList.length, baseScanDepth),
    budgetTokens: allSameBudget ? (effectiveBudgets.length ? effectiveBudgets[0] : baseTokenBudget) : baseTokenBudget,
    bookStats,
    scanDepthMixed: effectiveDepths.length > 1,
    budgetMixed: effectiveBudgets.length > 1,
    usedTokens,
    totalChars,
    recursiveScanning: anyRecursionEnabled,
  };
}
