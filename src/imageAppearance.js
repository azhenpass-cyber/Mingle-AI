/**
 * 生图角色外观：从世界书条目与用户外观设置读取固定的通用标签外观，
 * 按左到右顺序确定性地拼到生图提示词最前面（最高优先级）。
 * T32 起出图提示词统一为标签（tags）风格，旧的 Moss 自然语言模式已移除。
 */

export const IMAGE_PROMPT_MODES = [
  { id: 'tags', label: '通用标签（逗号分隔）' },
];

/** 旧数据里的 moss / 空值统一归一到 tags；保留函数签名兼容旧调用。 */
export function normalizeImagePromptMode(_value) {
  return 'tags';
}

function textOf(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function uniqueList(list) {
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const value = textOf(raw);
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

function characterNameOf(entry) {
  const raw = textOf(entry?.name);
  // 世界书条目常命名为「NPC｜示例角色｜核心卡（完整）」，取中间的角色名作为展示名
  const parts = raw.split(/[｜|]/).map((part) => part.trim()).filter(Boolean);
  if (parts.length >= 2) return parts[1];
  return raw || textOf((Array.isArray(entry?.keywords) ? entry.keywords : [])[0]) || '角色';
}

/**
 * 从用户外观设置与已启用的世界书/条目中收集带固定外观的角色。
 * 用户固定外观（settings.userAppearanceTags）作为 synthetic user 放在最前；
 * 不传 settings 或用户外观为空时，行为与旧版一致。
 */
export function collectCharacterAppearances(worldBooks, settings = {}) {
  const out = [];
  const userTags = textOf(settings?.userAppearanceTags);
  if (userTags) {
    const userName = textOf(settings?.userName) || '你';
    out.push({
      id: 'user',
      name: userName,
      aliases: uniqueList([userName, '你', '用户', '主角']),
      tags: userTags,
      moss: userTags,
      isUser: true,
    });
  }
  for (const book of Array.isArray(worldBooks) ? worldBooks : []) {
    if (!book || book.enabled === false) continue;
    for (const entry of Array.isArray(book.entries) ? book.entries : []) {
      if (!entry || entry.enabled === false) continue;
      const moss = textOf(entry.appearanceMoss);
      const tags = textOf(entry.appearanceTags);
      if (!moss && !tags) continue;
      const name = characterNameOf(entry);
      const aliases = uniqueList([name, entry.name, ...(Array.isArray(entry.keywords) ? entry.keywords : [])]);
      out.push({
        id: String(entry.id || ''),
        name,
        aliases,
        moss: moss || tags,
        tags: tags || moss,
      });
    }
  }
  return out;
}

export function findAppearanceByToken(token, appearances) {
  const wanted = textOf(token).toLowerCase();
  if (!wanted) return null;
  for (const item of Array.isArray(appearances) ? appearances : []) {
    if (!item) continue;
    if (item.name.toLowerCase() === wanted) return item;
    if (item.aliases.some((alias) => alias.toLowerCase() === wanted)) return item;
  }
  return null;
}

/** 确定本图出场角色：优先 img 块的 characters 字段，其次从标题/提示词扫描角色名或别名。 */
export function resolveCharactersForBlock(block, appearances) {
  const list = Array.isArray(appearances) ? appearances : [];
  const raw = block?.characters;
  const tokens = Array.isArray(raw)
    ? raw
    : (typeof raw === 'string' ? raw.split(/[，,、;；]/) : []);
  const resolved = [];
  for (const token of tokens) {
    const hit = findAppearanceByToken(token, list);
    if (hit && !resolved.includes(hit)) resolved.push(hit);
  }
  if (resolved.length) return resolved;
  // 兼容旧块/手动提示词：扫描标题和提示词中出现的角色名/别名，按首次出现顺序
  const haystack = `${textOf(block?.title)}\n${textOf(block?.prompt)}`;
  if (!haystack.trim()) return [];
  const lowerHaystack = haystack.toLowerCase();
  const found = [];
  for (const item of list) {
    let best = -1;
    for (const alias of [item.name, ...item.aliases]) {
      const aliasLower = alias.toLowerCase();
      if (!aliasLower) continue;
      const idx = lowerHaystack.indexOf(aliasLower);
      if (idx >= 0 && (best < 0 || idx < best)) best = idx;
    }
    if (best >= 0) found.push({ item, index: best });
  }
  found.sort((a, b) => a.index - b.index);
  return found.map((entry) => entry.item);
}

function appearanceText(item) {
  // 统一使用通用标签；旧数据 appearanceMoss 仅在 tags 为空时作为兼容 fallback
  return textOf(item?.tags || item?.moss);
}

/** 拼角色外观前缀：通用标签（左→右，按角色分组，逗号分隔）。 */
export function buildAppearancePrefix(appearances, _mode = 'tags', maxCharacters = 4) {
  const chars = (Array.isArray(appearances) ? appearances : []).filter(Boolean).slice(0, maxCharacters);
  if (!chars.length) return '';
  const groups = chars
    .map((item) => appearanceText(item).split(',').map((part) => part.trim()).filter(Boolean).join(', '))
    .filter(Boolean);
  if (!groups.length) return '';
  if (groups.length === 1) return groups[0];
  // 多人标签不要平铺合并，否则眼镜/开衫等属性会串到所有角色；按左到右分组
  return `left to right: ${groups.join('; ')}`;
}

/** 解析生图提示词里的宏：{{char}}、{{user}}、{{appearance:角色名}}、{{appearance}}。 */
export function resolveImagePromptMacros(text, {
  appearances = [],
  mode = 'tags',
  charName = '',
  userName = '你',
} = {}) {
  let out = String(text ?? '');
  out = out.replace(/\{\{user\}\}/gi, userName || '你');
  out = out.replace(/\{\{char\}\}/gi, charName || '角色');
  out = out.replace(/\{\{appearance(?::([^}]+))?\}\}/gi, (_match, rawName) => {
    const token = textOf(rawName);
    if (token) {
      const hit = findAppearanceByToken(token, appearances);
      return hit ? buildAppearancePrefix([hit], mode) : '';
    }
    return buildAppearancePrefix(appearances, mode);
  });
  out = out.replace(/\{\{setvar::[^}]*\}\}/gi, '')
    .replace(/\{\{getvar::[^}]*\}\}/gi, '')
    .replace(/\{\{\/\/[\s\S]*?\}\}/g, '');
  return out.replace(/[ \t]+\n/g, '\n').replace(/\s+,/g, ',').replace(/,\s*,/g, ', ').trim();
}

/**
 * 把角色固定外观确定性放到提示词最前面（最高优先级）。
 * 已包含某角色完整外观时不会重复拼接；返回最终 prompt、实际角色名和前缀。
 */
export function applyCharacterAppearanceToPrompt(prompt, block, appearances, mode = 'tags', options = {}) {
  const normalizedMode = normalizeImagePromptMode(mode);
  const list = Array.isArray(appearances) ? appearances : [];
  const resolved = resolveImagePromptMacros(prompt, {
    appearances: list,
    mode: normalizedMode,
    charName: options.charName || '',
    userName: options.userName || '你',
  });
  const chars = resolveCharactersForBlock({ ...(block || {}), prompt: resolved }, list);
  const names = chars.map((item) => item.name);
  const lowerPrompt = resolved.toLowerCase();
  const missing = chars.filter((item) => {
    const text = appearanceText(item).toLowerCase();
    return text && !lowerPrompt.includes(text);
  });
  const prefix = buildAppearancePrefix(missing, normalizedMode);
  const rest = resolved.replace(/^[\s,，;；]+/, '').trim();
  const finalPrompt = prefix ? (rest ? `${prefix}, ${rest}` : prefix) : rest;
  return { prompt: finalPrompt, characters: names, appearancePrefix: prefix };
}

/** 批量给解析出的 img 块补角色固定外观（聊天配图、补图共用）。 */
export function enrichImageBlocksWithAppearances(blocks, worldBooks, settings = {}, extra = {}) {
  const appearances = collectCharacterAppearances(worldBooks, settings);
  const mode = normalizeImagePromptMode(settings?.imagePromptMode);
  return (Array.isArray(blocks) ? blocks : []).map((item) => {
    const result = applyCharacterAppearanceToPrompt(item.prompt, item, appearances, mode, {
      charName: extra.charName || '',
      userName: extra.userName || settings?.userName || '你',
    });
    return {
      ...item,
      prompt: result.prompt,
      characters: result.characters,
      promptMode: mode,
      ...(result.appearancePrefix ? { appearancePrefix: result.appearancePrefix } : {}),
    };
  });
}
