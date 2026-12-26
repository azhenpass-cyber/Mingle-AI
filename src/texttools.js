const newId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `tt-${Date.now()}-${Math.random().toString(16).slice(2)}`);

/* ---------------- 正则规则（仅作用于聊天显示） ---------------- */

const VALID_FLAGS = /[^dgimsuvy]/g;

function cleanFlags(flags) {
  const value = String(flags || 'g').replace(VALID_FLAGS, '');
  return value.includes('g') ? value : `${value}g`;
}

export function normalizeRegexRule(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    id: typeof r.id === 'string' && r.id ? r.id : newId(),
    name: String(r.name || '').trim() || '未命名规则',
    pattern: String(r.pattern || ''),
    replacement: String(r.replacement ?? ''),
    flags: cleanFlags(r.flags),
    enabled: r.enabled === undefined ? true : Boolean(r.enabled),
    ...(typeof r.personaId === 'string' && r.personaId ? { personaId: r.personaId } : {}),
    ...(r.markdownOnly === true ? { markdownOnly: true } : {}),
    ...(r.promptOnly === true ? { promptOnly: true } : {}),
  };
}

export function regexRuleError(rule) {
  const pattern = String(rule?.pattern || '');
  if (!pattern) return '';
  try { new RegExp(pattern, cleanFlags(rule?.flags)); return ''; }
  catch (error) { return error?.message || '正则表达式无效。'; }
}

/**
 * 兼容导入正则：Mingle 导出（rules/数组）、SillyTavern regex_scripts/regexScripts、
 * 角色卡 extensions.regex_scripts，以及常见字段别名（findRegex/replaceString/disabled 等）。
 * 保留文件里的默认启用状态；无法识别时返回空数组。
 */
export function normalizeRegexImport(raw) {
  const arrays = [];
  const seenArrays = new Set();
  const addArray = (value) => {
    if (!Array.isArray(value) || seenArrays.has(value)) return;
    seenArrays.add(value);
    arrays.push(value);
  };
  const looksLikeRule = (item) => item && typeof item === 'object' && !Array.isArray(item)
    && ['pattern', 'findRegex', 'find_regex', 'regex', 'searchRegex'].some((key) => item[key] !== undefined);
  const collect = (value, depth = 0) => {
    if (depth > 4) return;
    if (Array.isArray(value)) {
      if (value.some(looksLikeRule)) { addArray(value); return; }
      for (const item of value) collect(item, depth + 1);
      return;
    }
    if (!value || typeof value !== 'object') return;
    for (const key of ['regex_scripts', 'regexScripts', 'scripts', 'rules', 'regex', 'searchRegexScripts']) {
      if (Array.isArray(value[key])) addArray(value[key]);
    }
    if (looksLikeRule(value) && !arrays.length) addArray([value]);
    for (const key of ['data', 'extensions', 'originalData', 'character_book', 'preset']) {
      if (value[key] && typeof value[key] === 'object') collect(value[key], depth + 1);
    }
  };
  collect(raw);
  const out = [];
  for (const list of arrays) {
    for (const item of list) {
      if (!looksLikeRule(item)) continue;
      let pattern = String(item.pattern ?? item.findRegex ?? item.find_regex ?? item.regex ?? item.searchRegex ?? '');
      let flags = String(item.flags ?? item.regexFlags ?? '');
      const slashMatch = pattern.match(/^\/([\s\S]*)\/([a-z]*)$/i);
      if (slashMatch) {
        pattern = slashMatch[1];
        if (!flags) flags = slashMatch[2] || 'g';
      }
      if (!pattern.trim()) continue;
      const enabled = typeof item.enabled === 'boolean'
        ? item.enabled
        : typeof item.disabled === 'boolean' ? !item.disabled : true;
      out.push(normalizeRegexRule({
        id: typeof item.id === 'string' && item.id ? item.id : undefined,
        name: item.name || item.scriptName || item.comment || item.title || '导入规则',
        pattern,
        replacement: item.replacement ?? item.replaceString ?? item.replace_string ?? item.replace ?? '',
        flags,
        enabled,
        ...(typeof item.personaId === 'string' && item.personaId ? { personaId: item.personaId } : {}),
        ...(item.markdownOnly === true ? { markdownOnly: true } : {}),
        ...(item.promptOnly === true ? { promptOnly: true } : {}),
      }));
    }
  }
  const unique = [];
  const keys = new Set();
  for (const rule of out) {
    const key = `${rule.pattern}\u0000${rule.flags}\u0000${rule.replacement}`;
    if (keys.has(key)) continue;
    keys.add(key);
    unique.push(rule);
  }
  return unique;
}

export function applyRegexRules(text, rules) {
  let out = String(text ?? '');
  if (!out || !Array.isArray(rules) || !rules.length) return out;
  for (const rule of rules) {
    if (!rule || rule.enabled === false || !rule.pattern) continue;
    if (rule.promptOnly === true && rule.markdownOnly !== true) continue;
    if (regexRuleError(rule)) continue;
    try { out = out.replace(new RegExp(rule.pattern, cleanFlags(rule.flags)), String(rule.replacement ?? '')); }
    catch { /* 无效规则直接跳过，不影响消息显示 */ }
  }
  return out;
}

/* ---------------- 长期记忆（注入系统提示词） ---------------- */

export function normalizeMemory(raw) {
  const m = raw && typeof raw === 'object' ? raw : {};
  return {
    id: typeof m.id === 'string' && m.id ? m.id : newId(),
    name: String(m.name || '').trim() || '未命名记忆',
    content: String(m.content || ''),
    enabled: m.enabled === undefined ? true : Boolean(m.enabled),
    pinned: Boolean(m.pinned),
    category: String(m.category || '').trim(),
  };
}

export function buildMemoryInfo(memories, options = {}) {
  const budget = Math.max(0, Math.round(Number(options?.tokenBudget) || 0));
  const list = (Array.isArray(memories) ? memories : [])
    .filter((item) => item && item.enabled !== false && String(item.content || '').trim())
    .map((item, index) => ({ item, index, pinned: Boolean(item.pinned) }))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.index - b.index);
  const chunks = [];
  let usedTokens = 0;
  for (const { item, pinned } of list) {
    const prefix = [pinned ? '重要' : '', String(item.category || '').trim()].filter(Boolean).join('｜');
    const name = String(item.name || '记忆').trim() || '记忆';
    const chunk = `【${prefix ? `${prefix}｜` : ''}${name}】\n${String(item.content).trim()}`;
    const cost = Math.ceil(chunk.length / 1.6);
    // 重要记忆固定保留；普通记忆在显式设置预算时按顺序填充，避免一次注入无限长内容。
    if (budget > 0 && !pinned && usedTokens + cost > budget) continue;
    chunks.push(chunk);
    usedTokens += cost;
  }
  return chunks.join('\n\n');
}
