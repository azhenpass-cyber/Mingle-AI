/**
 * 世界书触发增强（纯函数、无外部依赖）。
 *
 * 与 library.js 解耦：不 import 任何模块，宏替换通过 options.resolveContent 回调完成；
 * 未提供回调时使用内置的简易宏替换（char / user / random / setvar / getvar / 注释）。
 */

export const DEFAULT_WORLDINFO_SCAN_DEPTH = 6;
export const DEFAULT_WORLDINFO_TOKEN_BUDGET = 0;
const MAX_RECURSIVE_ROUNDS = 3;
const CHARS_PER_TOKEN = 1.6;
const KEYWORD_SPLIT = /[,，、\n]/;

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

function parseRegexKeyword(keyword) {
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
  // 关键词匹配统一大小写不敏感：用户漏写 i 时自动补上
  const flags = rawFlags.includes('i') ? rawFlags : `${rawFlags}i`;
  try {
    return new RegExp(source, flags);
  } catch {
    // 非法正则按普通字符串处理
    return null;
  }
}

function buildKeywordMatcher(rawKeyword) {
  const raw = String(rawKeyword ?? '').trim();
  if (!raw) return null;
  const regex = parseRegexKeyword(raw);
  if (regex) return { raw, regex };
  return { raw, plain: raw.toLowerCase() };
}

function compileMatchers(list) {
  return list.map(buildKeywordMatcher).filter(Boolean);
}

function testMatcher(matcher, text, lowerText) {
  if (matcher.regex) {
    matcher.regex.lastIndex = 0;
    return matcher.regex.test(text);
  }
  return lowerText.includes(matcher.plain);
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
      if (!isObject(entry) || entry.enabled === false) return;
      const entryId = entry.id !== undefined && entry.id !== null && entry.id !== '' ? String(entry.id) : `entry-${entryIndex}`;
      const entryName = String(entry.name || '未命名条目');
      const content = String(entry.content ?? '');
      if (!content.trim()) {
        bookBaseSkips.push({ bookId, bookName, entryId, entryName, reason: 'empty' });
        return;
      }
      const constant = Boolean(entry.constant);
      const keywordList = toKeywordList(pickKeywordsRaw(entry));
      const secondaryList = toKeywordList(pickSecondaryRaw(entry));
      if (!constant && !keywordList.length) {
        bookBaseSkips.push({ bookId, bookName, entryId, entryName, reason: 'no-keyword' });
        return;
      }
      states.push({
        entry,
        entryIndex,
        entryId,
        entryName,
        constant,
        priority: Number.isFinite(Number(entry.priority)) ? Number(entry.priority) : 0,
        keywords: compileMatchers(keywordList),
        secondary: compileMatchers(secondaryList),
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
      if (!secondaryKeys.length) return { blocked: true, keywords, keywordMatchers, secondaryKeys: [] };
      return { keywords, keywordMatchers, secondaryKeys };
    };

    // 第 0 轮：最近 scanDepth 条消息
    const initialHits = [];
    for (const state of ordered) {
      if (state.constant) {
        matchedMap.set(state.entryIndex, { state, mode: 'constant', keywords: [], secondaryKeys: [] });
        initialHits.push(state);
        continue;
      }
      const result = evaluate(state, scanText, lowerScanText);
      if (!result) continue;
      if (result.blocked) {
        secondaryMisses.set(state.entryIndex, { state, keywords: result.keywords });
        continue;
      }
      matchedMap.set(state.entryIndex, { state, mode: 'keyword', keywords: result.keywords, secondaryKeys: result.secondaryKeys });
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
            if (!secondaryMisses.has(state.entryIndex)) secondaryMisses.set(state.entryIndex, { state, keywords: result.keywords });
            continue;
          }
          const via = findVia(activeSources, result.keywordMatchers);
          matchedMap.set(state.entryIndex, {
            state,
            mode: 'recursive',
            keywords: result.keywords,
            secondaryKeys: result.secondaryKeys,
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
    for (const { state, keywords } of secondaryMisses.values()) {
      if (matchedMap.has(state.entryIndex)) continue;
      bookSkips.push({
        bookId,
        bookName,
        entryId: state.entryId,
        entryName: state.entryName,
        reason: 'secondary-missing',
        detail: `主关键词命中（${keywords.join('、')}），但次要关键词未命中`,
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
      const tokens = Math.ceil(chars / CHARS_PER_TOKEN);
      // 书级 tokenBudget 覆盖全局默认：设置了就按该书自己的预算（0 = 不限制）；
      // 未设置的书共用全局预算（options.tokenBudget；0 = 不限制）
      const overBudget = hasOwnBudget
        ? (bookTokenBudget > 0 && bookUsedTokens + tokens > bookTokenBudget)
        : (baseTokenBudget > 0 && sharedBudgetUsedTokens + tokens > baseTokenBudget);
      if (overBudget) {
        bookBudgetSkips.push({ bookId, bookName, entryId: state.entryId, entryName: state.entryName, reason: 'budget', tokens });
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
        keywords: hit.keywords,
        secondaryKeys: hit.secondaryKeys,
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
