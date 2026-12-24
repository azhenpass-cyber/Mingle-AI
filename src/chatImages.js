import { buildRealismInstruction } from './imageRealism.js';
import { DEFAULT_IMAGE_RULE, normalizeImageRule, normalizeImageRuleSource } from './imageRule.js';
import { STORY_STAGE_MAP, buildStoryStageConstraint, buildStoryStageRulebook, normalizeStoryStage } from './storyState.js';
import { buildAppearanceImageConstraint } from './appearanceArchive.js';

/**
 * 聊天配图：解析 AI 回复中的图片请求块，并支持在正文任意位置插入。
 *
 * 新格式（推荐）：正文段落之间放一个 ```img 围栏块，内容是 JSON：
 *   ```img
 *   {"title":"傍晚校门","prompt":"photorealistic ..."}
 *   ```
 * 位置就是围栏块在正文中的位置。
 *
 * 旧格式（仅兼容历史消息）：<image>…image###提示词###</image>
 *
 * T35：App 默认传 imageRuleSource:'worldbook'，走 buildWorldbookImageInstruction /
 * buildWorldbookImageFillInstruction（世界书优先，只补新格式/数量/位置/characters/档案约束）；
 * 不传或传 'software' 时保持旧 T29 全局规则 + T33 阶段规则行为（兼容/回退/测试）。
 */

const LEGACY_BLOCK_RE = /<image(?:\s[^>]*)?>([\s\S]*?)<\/image>/gi;

function cleanText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

/** 解析旧格式 <image> 块内部文本。 */
export function parseImageBlockBody(body) {
  let rest = String(body || '');
  let title = '';
  const titleMatch = rest.match(/【\s*(?:标题|Title)\s*[：:]\s*([^】]+?)\s*】/i) || rest.match(/【\s*([^】]{1,40}?)\s*】/);
  if (titleMatch) { title = cleanText(titleMatch[1]); rest = rest.replace(titleMatch[0], ' '); }
  let think = '';
  const thinkMatch = rest.match(/<image_think>([\s\S]*?)<\/image_think>/i);
  if (thinkMatch) { think = cleanText(thinkMatch[1]); rest = rest.replace(thinkMatch[0], ' '); }
  rest = rest.replace(/<\/?image_think>/gi, ' ');
  let prompt = '';
  const promptMatch = rest.match(/image\s*###([\s\S]*?)###/i);
  if (promptMatch) prompt = cleanText(promptMatch[1]);
  else if (rest.trim()) prompt = cleanText(rest);
  return { title, think, prompt };
}

/** 解析 img JSON 的 characters 字段：数组或逗号分隔字符串，去重、限长、最多 8 个。 */
function cleanCharacters(value) {
  const list = Array.isArray(value) ? value : (typeof value === 'string' ? value.split(/[，,、;；]/) : []);
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const name = cleanText(raw).slice(0, 40);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length >= 8) break;
  }
  return out;
}

/** 解析 img JSON 的可选 stage 字段：只接受字符串（中文/英文阶段名均可），限制长度；非法类型忽略。 */
function cleanStage(value) {
  if (typeof value !== 'string') return '';
  return cleanText(value).slice(0, 24);
}

/** 解析 ```img 围栏块里的 JSON（容忍纯文本提示词或残缺 JSON）。 */
function parseFenceBody(body) {
  const raw = String(body || '').trim();
  if (!raw) return null;
  let data = null;
  try { data = JSON.parse(raw); } catch { /* 继续尝试宽松解析 */ }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    const promptMatch = raw.match(/"prompt"\s*:\s*"((?:[^"\\]|\\.)*)"/i);
    if (promptMatch) {
      data = {};
      try { data.prompt = JSON.parse(`"${promptMatch[1]}"`); } catch { data.prompt = promptMatch[1]; }
      const titleMatch = raw.match(/"title"\s*:\s*"((?:[^"\\]|\\.)*)"/i);
      if (titleMatch) { try { data.title = JSON.parse(`"${titleMatch[1]}"`); } catch { data.title = titleMatch[1]; } }
      const stageMatch = raw.match(/"stage"\s*:\s*"((?:[^"\\]|\\.)*)"/i);
      if (stageMatch) { try { data.stage = JSON.parse(`"${stageMatch[1]}"`); } catch { data.stage = stageMatch[1]; } }
    } else if (!raw.startsWith('{') && !raw.startsWith('[')) {
      data = { prompt: raw };
    }
  }
  if (!data || typeof data !== 'object') return null;
  const prompt = cleanText(data.prompt || data.text || data.image_prompt || data.description || '');
  if (!prompt) return null;
  const title = cleanText(data.title || data.caption || '').slice(0, 40);
  // 本图出场角色（左→右），供后台确定性拼接固定外观
  const characters = cleanCharacters(data.characters ?? data.chars ?? []);
  // 可选剧情阶段（中文/英文阶段名均可）：只用于选词约束，不影响其它字段解析
  const stage = cleanStage(data.stage ?? data.storyStage ?? '');
  // 可选的画面参数：AI 只允许提供负向词 / 宽高 / seed；接口和 workflow 始终由用户设置决定
  const negativePrompt = cleanText(data.negativePrompt ?? data.negative_prompt ?? '').slice(0, 600);
  const safeDimension = (value) => {
    if (value === undefined || value === null || value === '') return undefined;
    const numeric = Number(value);
    if (!Number.isFinite(numeric) || numeric <= 0) return undefined;
    return Math.min(4096, Math.max(64, Math.round(numeric / 8) * 8));
  };
  const width = safeDimension(data.width);
  const height = safeDimension(data.height);
  let seed;
  if (data.seed !== undefined && data.seed !== null && data.seed !== '' && data.seed !== -1) {
    const numericSeed = Number(data.seed);
    if (Number.isInteger(numericSeed) && numericSeed >= 0 && numericSeed <= 4294967295) seed = numericSeed;
  }
  return {
    title, think: '', prompt,
    ...(characters.length ? { characters } : {}),
    ...(stage ? { stage } : {}),
    ...(negativePrompt ? { negativePrompt } : {}),
    ...(width && height ? { width, height } : {}),
    ...(seed !== undefined ? { seed } : {}),
  };
}

/** 把任意解析出的图片对象整理成生图块（宽松补图解析共用）。 */
function blockFromImageObject(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const prompt = cleanText(data.prompt || data.text || data.image_prompt || data.description || '');
  if (!prompt) return null;
  const title = cleanText(data.title || data.caption || '').slice(0, 40);
  const characters = cleanCharacters(data.characters ?? data.chars ?? []);
  const stage = cleanStage(data.stage ?? data.storyStage ?? '');
  const negativePrompt = cleanText(data.negativePrompt ?? data.negative_prompt ?? '').slice(0, 600);
  const safeDimension = (value) => {
    if (value === undefined || value === null || value === '') return undefined;
    const numeric = Number(value);
    if (!Number.isFinite(numeric) || numeric <= 0) return undefined;
    return Math.min(4096, Math.max(64, Math.round(numeric / 8) * 8));
  };
  const width = safeDimension(data.width);
  const height = safeDimension(data.height);
  let seed;
  if (data.seed !== undefined && data.seed !== null && data.seed !== '' && data.seed !== -1) {
    const numericSeed = Number(data.seed);
    if (Number.isInteger(numericSeed) && numericSeed >= 0 && numericSeed <= 4294967295) seed = numericSeed;
  }
  return {
    title, think: '', prompt,
    ...(characters.length ? { characters } : {}),
    ...(stage ? { stage } : {}),
    ...(negativePrompt ? { negativePrompt } : {}),
    ...(width && height ? { width, height } : {}),
    ...(seed !== undefined ? { seed } : {}),
  };
}

function tryParseJsonText(text) {
  try { return JSON.parse(String(text || '').trim()); } catch { return null; }
}

function collectImageObjects(value, out, depth = 0) {
  if (value === null || value === undefined || depth > 6) return;
  if (Array.isArray(value)) {
    for (const item of value) collectImageObjects(item, out, depth + 1);
    return;
  }
  if (typeof value !== 'object') return;
  const block = blockFromImageObject(value);
  if (block) { out.push(block); return; }
  for (const child of Object.values(value)) collectImageObjects(child, out, depth + 1);
}

/** 从文本中扫描顶层平衡的 JSON 对象（处理模型把 JSON 夹在解释文字里的情况）。 */
function extractBalancedJsonObjects(text) {
  const raw = String(text || '');
  const out = [];
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] !== '{') continue;
    let depth = 0;
    let inString = false;
    let escape = false;
    for (let j = i; j < raw.length; j += 1) {
      const ch = raw[j];
      if (inString) {
        if (escape) escape = false;
        else if (ch === '\\') escape = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') { inString = true; continue; }
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          out.push(raw.slice(i, j + 1));
          i = j;
          break;
        }
      }
    }
  }
  return out;
}

/** 补图专用的宽松解析：标准 img 围栏之外，也接受 ```json、裸 JSON、解释文字中的 JSON 对象。 */
export function parseImageFillBlocks(content) {
  const raw = String(content || '');
  const standard = parseImageBlocks(raw);
  if (standard.length) return standard;
  const blocks = [];
  const pushBlocks = (value) => {
    const found = [];
    collectImageObjects(value, found);
    for (const block of found) {
      if (block && !blocks.some((item) => item.prompt === block.prompt && item.title === block.title)) blocks.push(block);
    }
  };
  // 任意 ```xxx 代码块里的 JSON（模型常把 img 写成 json）
  for (const match of raw.matchAll(/```[^\n]*\n?([\s\S]*?)```/g)) {
    const parsed = tryParseJsonText(match[1]);
    if (parsed) pushBlocks(parsed);
  }
  // 整段就是 JSON
  const whole = tryParseJsonText(raw);
  if (whole) pushBlocks(whole);
  // 夹在解释文字里的平衡 JSON 对象
  for (const jsonText of extractBalancedJsonObjects(raw)) {
    const parsed = tryParseJsonText(jsonText);
    if (parsed) pushBlocks(parsed);
  }
  // 最后兜底：直接找 "prompt": "..."（容忍字段前后有普通文本）
  if (!blocks.length) {
    for (const match of raw.matchAll(/"prompt"\s*:\s*"((?:[^"\\]|\\.)*)"/gi)) {
      let prompt = '';
      try { prompt = JSON.parse(`"${match[1]}"`); } catch { prompt = match[1]; }
      if (!prompt.trim()) continue;
      const titleMatch = raw.slice(Math.max(0, match.index - 160), match.index).match(/"title"\s*:\s*"((?:[^"\\]|\\.)*)"/i);
      let title = '';
      if (titleMatch) { try { title = JSON.parse(`"${titleMatch[1]}"`); } catch { title = titleMatch[1]; } }
      const stageMatch = raw.slice(Math.max(0, match.index - 200), match.index).match(/"stage"\s*:\s*"((?:[^"\\]|\\.)*)"/i);
      let stage = '';
      if (stageMatch) { try { stage = JSON.parse(`"${stageMatch[1]}"`); } catch { stage = stageMatch[1]; } }
      const stageValue = cleanStage(stage);
      pushBlocks({ title, prompt, ...(stageValue ? { stage: stageValue } : {}) });
    }
  }
  return blocks;
}

/** 校验补图块：过滤空标题、HTML 残片、过短或只有风格词的无效提示词，并保证有标题。 */
export function sanitizeImageFillBlock(block) {
  if (!block || typeof block !== 'object') return null;
  const prompt = cleanText(block.prompt || '');
  if (!prompt) return null;
  if (/<\/?[a-z][^>]*>/i.test(prompt)) return null;
  if (/^\s*[{[]/.test(prompt)) return null;
  const stripped = prompt
    .replace(/\b(photorealistic|realistic photo|real person|natural skin texture|cinematic lighting|35mm lens|shallow depth of field|film grain|best quality|high quality)\b/gi, ' ')
    .replace(/\b(close-up|portrait|headshot|selfie)\b/gi, ' ')
    .replace(/[,\s]+/g, ' ')
    .trim();
  const words = stripped.split(/\s+/).filter(Boolean);
  if (words.length < 8) return null;
  const sceneAction = /\b(standing|sitting|walking|running|holding|hugging|kissing|looking|smiling|talking|speaking|greeting|meeting|opening|entering|leaving|returning|waiting|offering|inviting|handing|taking|giving|eating|drinking|cooking|serving|reaching|leaning|turning|pointing|waving|dancing|singing|reading|writing|playing|studying|working|cleaning|washing|wearing|dressing|sleeping|waking|kneeling|bending|pushing|pulling|carrying|putting|picking|strolling|chatting|conversing|arguing|teasing|laughing|crying|blushing|room|corridor|hall|hallway|table|window|door|kitchen|classroom|library|campus|dorm|living|bedroom|bathroom|outdoor|indoor|street|garden|park|bed|chair|sofa|desk|floor|wall|night|morning|afternoon|evening|sunlight|lens|shot)\w*/i;
  const hasAction = sceneAction.test(stripped);
  const startsPortrait = /^(a\s+)?(portrait|headshot|close-up portrait|closeup|selfie)\b/i.test(stripped);
  if (!hasAction && startsPortrait) return null;
  const title = cleanText(block.title || '').slice(0, 40);
  const characters = cleanCharacters(block.characters ?? block.chars ?? []);
  const fallbackTitle = characters.length ? `${characters.slice(0, 2).join('、')}的画面` : '剧情画面';
  return { ...block, title: title || fallbackTitle, prompt };
}

/** 扫描 ```img / ```image 围栏块，返回字符区间。 */
function scanFenceBlocks(text) {
  const lines = text.split('\n');
  const starts = [];
  let pos = 0;
  for (const line of lines) { starts.push(pos); pos += line.length + 1; }
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const open = lines[i].match(/^\s*```+\s*(?:img|image)\b\s*(.*)$/i);
    if (!open) { i += 1; continue; }
    const start = starts[i];
    const trailing = (open[1] || '').trim();
    const inlineClose = trailing.match(/^(.*?)```+\s*$/);
    if (inlineClose) {
      blocks.push({ start, end: start + lines[i].length, body: inlineClose[1].trim(), closed: true });
      i += 1;
      continue;
    }
    const bodyLines = trailing ? [trailing] : [];
    let j = i + 1;
    let closed = false;
    while (j < lines.length) {
      if (/^\s*```+\s*$/.test(lines[j])) { closed = true; break; }
      bodyLines.push(lines[j]);
      j += 1;
    }
    const end = closed ? starts[j] + lines[j].length : text.length;
    blocks.push({ start, end, body: bodyLines.join('\n').trim(), closed });
    i = closed ? j + 1 : lines.length;
  }
  return blocks;
}

/** 普通 Markdown 代码块区间：用于避免把代码示例里的 <image> 当成配图请求。 */
function scanCodeRanges(text) {
  const lines = text.split('\n');
  const starts = [];
  let pos = 0;
  for (const line of lines) { starts.push(pos); pos += line.length + 1; }
  const ranges = [];
  let i = 0;
  while (i < lines.length) {
    // ```img 是配图围栏，不是普通 Markdown 代码块；跳过它，避免与其内部的 ``` 混淆
    if (/^\s*```+\s*(?:img|image)\b/i.test(lines[i])) {
      let j = i + 1;
      while (j < lines.length && !/^\s*```+\s*$/.test(lines[j])) j += 1;
      i = j < lines.length ? j + 1 : lines.length;
      continue;
    }
    const open = lines[i].match(/^\s*(`{3,}|~{3,})/);
    if (!open) { i += 1; continue; }
    const fence = open[1];
    const closeRe = new RegExp(`^\\s*${fence[0] === '`' ? '`' : '~'}{${fence.length},}\\s*$`);
    let j = i + 1;
    while (j < lines.length && !closeRe.test(lines[j])) j += 1;
    if (j < lines.length) {
      ranges.push([starts[i], starts[j] + lines[j].length]);
      i = j + 1;
    } else {
      ranges.push([starts[i], text.length]);
      break;
    }
  }
  return ranges;
}

/** 汇总所有图片块（新围栏格式 + 旧 <image> 格式），按在正文中的位置排序。 */
function collectBlocks(text) {
  const items = [];
  const codeRanges = scanCodeRanges(text);
  const inCode = (position) => codeRanges.some(([start, end]) => position >= start && position < end);
  for (const fence of scanFenceBlocks(text)) {
    // 普通 Markdown 代码示例里的 ```img 不应被当成真实配图请求
    if (inCode(fence.start)) continue;
    items.push({ start: fence.start, end: fence.end, closed: fence.closed, parsed: parseFenceBody(fence.body) });
  }
  LEGACY_BLOCK_RE.lastIndex = 0;
  let match;
  while ((match = LEGACY_BLOCK_RE.exec(text))) {
    if (inCode(match.index)) continue;
    const parsed = parseImageBlockBody(match[1]);
    items.push({ start: match.index, end: match.index + match[0].length, closed: true, parsed: parsed.prompt ? parsed : null });
  }
  for (const openMatch of text.matchAll(/<image(?:\s[^>]*)?>/gi)) {
    const index = openMatch.index ?? 0;
    const insideItem = items.some((item) => item.start <= index && item.end > index);
    if (insideItem || inCode(index)) continue;
    const parsed = parseImageBlockBody(text.slice(index).replace(/<image(?:\s[^>]*)?>/i, ''));
    items.push({ start: index, end: text.length, closed: false, parsed: parsed.prompt ? parsed : null });
    break;
  }
  items.sort((a, b) => a.start - b.start);
  return items;
}

/** 解析完整图片块，返回 [{ index, title, think, prompt, negativePrompt?, width?, height?, seed? }]（顺序与渲染一致）。 */
export function parseImageBlocks(content) {
  const text = String(content || '');
  const blocks = [];
  for (const item of collectBlocks(text)) {
    if (!item.parsed) continue;
    blocks.push({ index: blocks.length, ...item.parsed });
  }
  return blocks;
}

/**
 * 把新增 img 块插入已有回复的剧情段落中，并返回重建后的 content 与块顺序。
 * order 里的 'existing:i' 对应原 content 的第 i 个 img 块，'new:j' 对应 newRawBlocks[j]；
 * 选项列表 / NPC 状态栏等尾部内容保持在所有剧情与图片之后。
 */
export function mergeBlocksIntoStory(content, newRawBlocks) {
  const text = String(content || '');
  const news = (Array.isArray(newRawBlocks) ? newRawBlocks : []).map((item) => String(item || '').trim()).filter(Boolean);
  if (!news.length) return { content: text, order: [] };
  if (text.includes('<image')) {
    return { content: [text, ...news].filter(Boolean).join('\n\n'), order: [] };
  }
  const allItems = collectBlocks(text).filter((item) => item.parsed && item.closed && text.slice(item.start, item.start + 3) === '```');
  const chunks = [];
  const sepRe = /\n{2,}/g;
  let cursor = 0;
  let sep;
  while ((sep = sepRe.exec(text))) {
    if (sep.index > cursor) chunks.push({ start: cursor, end: sep.index, text: text.slice(cursor, sep.index) });
    cursor = sep.index + sep[0].length;
  }
  if (cursor < text.length) chunks.push({ start: cursor, end: text.length, text: text.slice(cursor) });
  const tailRe = /(?:^|\n)[ \t]*(?:你想怎么做[？?]?|你打算怎么做[？?]?|接下来(?:你)?(?:想|要)怎么做[？?]?|行动选项|可选行动|选项[：:]|<details\b)/m;
  let tailChunkIndex = chunks.findIndex((chunk) => tailRe.test(chunk.text));
  if (tailChunkIndex < 0) tailChunkIndex = chunks.length;
  const storyChunks = chunks.slice(0, tailChunkIndex).map((chunk) => ({ ...chunk, plain: chunk.text, existing: [], added: [] }));
  const tailChunks = chunks.slice(tailChunkIndex);
  const removeRawsFromChunk = (chunk) => {
    let out = chunk.text;
    const inside = allItems.filter((item) => item.start >= chunk.start && item.start < chunk.end);
    for (const item of inside.slice().sort((a, b) => b.start - a.start)) {
      const from = item.start - chunk.start;
      const to = item.end - chunk.start;
      out = out.slice(0, from) + out.slice(to);
    }
    return { out, inside };
  };
  for (const chunk of storyChunks) {
    const { out, inside } = removeRawsFromChunk(chunk);
    chunk.plain = out.trim();
    chunk.existing = inside.map((item) => ({ raw: text.slice(item.start, item.end), label: `existing:${allItems.indexOf(item)}` }));
  }
  const tailExisting = [];
  const tailText = tailChunks.map((chunk) => {
    const { out, inside } = removeRawsFromChunk(chunk);
    for (const item of inside) tailExisting.push({ raw: text.slice(item.start, item.end), label: `existing:${allItems.indexOf(item)}` });
    return out.trim();
  }).filter(Boolean).join('\n\n');
  const candidates = storyChunks.filter((chunk) => chunk.plain);
  if (!candidates.length) {
    return { content: [text, ...news].filter(Boolean).join('\n\n'), order: [] };
  }
  if (tailExisting.length) {
    const lastChunk = storyChunks.filter((chunk) => chunk.plain).slice(-1)[0] || candidates[candidates.length - 1];
    lastChunk.existing.push(...tailExisting);
  }
  news.forEach((raw, newIndex) => {
    const parsed = parseImageBlocks(raw)[0] || {};
    let best = candidates[0];
    let bestScore = -Infinity;
    for (const chunk of candidates) {
      let score = 0;
      for (const name of Array.isArray(parsed.characters) ? parsed.characters : []) {
        if (name && chunk.plain.includes(name)) score += 6;
      }
      const titleChars = [...new Set(String(parsed.title || '').replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, '').split(''))];
      for (const ch of titleChars) if (ch && chunk.plain.includes(ch)) score += 0.4;
      if (chunk.plain === candidates[0].plain && candidates.length > 1 && /^\d{4}年|月.*日|星期/.test(chunk.plain)) score -= 2;
      const chunkIndex = candidates.indexOf(chunk);
      score -= Math.abs((chunkIndex + 1) / (candidates.length + 1) - (newIndex + 1) / (news.length + 1)) * 0.5;
      if (score > bestScore) { bestScore = score; best = chunk; }
    }
    best.added.push({ raw, label: `new:${newIndex}` });
  });
  const parts = [];
  const order = [];
  for (const chunk of storyChunks) {
    const labels = [...chunk.existing, ...chunk.added];
    if (!chunk.plain && !labels.length) continue;
    if (chunk.plain) parts.push(chunk.plain);
    for (const item of labels) {
      if (!item?.raw) continue;
      parts.push(item.raw);
      order.push(item.label);
    }
  }
  if (tailText) parts.push(tailText);
  return { content: parts.filter(Boolean).join('\n\n'), order };
}

/**
 * 保守修复“img 块堆在末尾/选项后”问题：
 * 仅当所有 img 块连续堆叠，或全部出现在选项列表之后时才重新插入到剧情段落之间；
 * 已正确插入的回复原样返回。按标题/角色名与段落匹配，匹配不到时按顺序均匀分布。
 */
export function repairImageBlockPlacement(content) {
  const text = String(content || '');
  if (!text || text.includes('<image')) return text;
  const items = collectBlocks(text).filter((item) => item.parsed && item.closed);
  if (!items.length) return text;
  if (items.some((item) => text.slice(item.start, item.start + 3) !== '```')) return text;
  const blocks = items.map((item) => ({ start: item.start, end: item.end, raw: text.slice(item.start, item.end), parsed: item.parsed }));
  const optionsRe = /(?:^|\n)[ \t]*(?:你想怎么做[？?]?|你打算怎么做[？?]?|接下来(?:你)?(?:想|要)怎么做[？?]?|行动选项|可选行动|选项[：:])/m;
  const optionsMatch = optionsRe.exec(text);
  const optionsIndex = optionsMatch ? optionsMatch.index : -1;
  const allAfterOptions = optionsIndex >= 0 && blocks.every((block) => block.start > optionsIndex);
  let consecutive = blocks.length >= 2;
  for (let i = 1; i < blocks.length; i += 1) {
    const gap = text.slice(blocks[i - 1].end, blocks[i].start).replace(/\s+/g, '');
    if (gap.length >= 80) { consecutive = false; break; }
  }
  const bad = allAfterOptions || consecutive || (blocks.length === 1 && optionsIndex >= 0 && blocks[0].start > optionsIndex);
  if (!bad) return text;
  let plain = text;
  for (let i = blocks.length - 1; i >= 0; i -= 1) plain = plain.slice(0, blocks[i].start) + plain.slice(blocks[i].end);
  let tailStart = plain.length;
  const plainOptions = optionsRe.exec(plain);
  if (plainOptions && plainOptions.index < tailStart) tailStart = plainOptions.index;
  const detailsMatch = /(?:^|\n)[ \t]*<details\b/i.exec(plain);
  if (detailsMatch && detailsMatch.index < tailStart) tailStart = detailsMatch.index;
  const story = plain.slice(0, tailStart).trim();
  const tail = plain.slice(tailStart).trim();
  if (!story) return text;
  const paragraphs = story.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  if (!paragraphs.length) return text;
  const scoreOf = (paragraph, block) => {
    let score = 0;
    const chars = Array.isArray(block.parsed.characters) ? block.parsed.characters : [];
    for (const name of chars) if (name && paragraph.includes(name)) score += 6;
    const titleChars = [...new Set(String(block.parsed.title || '').replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, '').split(''))];
    for (const ch of titleChars) if (ch && paragraph.includes(ch)) score += 0.4;
    return score;
  };
  const used = new Set();
  const placements = [];
  let lastTarget = -1;
  const total = blocks.length;
  const count = paragraphs.length;
  for (let i = 0; i < total; i += 1) {
    const block = blocks[i];
    let best = -1;
    let bestScore = -Infinity;
    for (let j = Math.max(lastTarget + 1, 0); j < count; j += 1) {
      if (used.has(j)) continue;
      let score = scoreOf(paragraphs[j], block);
      if (j === 0 && count > 1 && /^\d{4}年|月.*日|星期/.test(paragraphs[j])) score -= 2;
      score -= Math.abs((j + 1) / (count + 1) - (i + 1) / (total + 1)) * 0.5;
      if (score > bestScore) { bestScore = score; best = j; }
    }
    if (best < 0) {
      best = Math.min(count - 1, Math.max(0, Math.floor(((i + 1) * count) / (total + 1))));
      let probe = best;
      while (used.has(probe) && probe < count - 1) probe += 1;
      if (used.has(probe)) { probe = best; while (used.has(probe) && probe > 0) probe -= 1; }
      best = probe;
    }
    placements.push({ index: best, block });
    used.add(best);
    lastTarget = best;
  }
  const byParagraph = new Map();
  for (const { index, block } of placements) {
    if (!byParagraph.has(index)) byParagraph.set(index, []);
    byParagraph.get(index).push(block.raw);
  }
  const rebuilt = paragraphs.map((paragraph, index) => {
    const add = byParagraph.get(index);
    return add ? `${paragraph}\n\n${add.join('\n\n')}` : paragraph;
  }).join('\n\n');
  return tail ? `${rebuilt}\n\n${tail}` : rebuilt;
}

/**
 * 把回复拆成文本段与图片块（按出现位置交替），供界面按顺序渲染。
 * streaming 时隐藏末尾尚未闭合的图片块；结束后尝试把未闭合块也解析出来。
 */
export function splitImageContent(content, streaming = false) {
  const text = String(content || '');
  const items = collectBlocks(text);
  const segments = [];
  let cursor = 0;
  let index = 0;
  for (const item of items) {
    if (item.start < cursor) continue;
    const before = text.slice(cursor, item.start);
    if (before) segments.push({ type: 'text', text: before });
    if (!item.closed && streaming) { cursor = text.length; break; }
    if (item.parsed) {
      segments.push({ type: 'image', index, block: { ...item.parsed } });
      index += 1;
    }
    cursor = item.end;
  }
  if (cursor < text.length) {
    const tail = text.slice(cursor);
    if (tail) segments.push({ type: 'text', text: tail });
  }
  return segments;
}

/**
 * 取最近若干条消息的正文（去掉 img 块）作为剧情阶段判断上下文，并截断到合理长度。
 * 供 App 主配图/补图阶段检测使用；去掉 img 块可避免英文提示词标签干扰本地阶段判断。
 */
export function storyContextTextOf(history, maxMessages = 6, maxChars = 2400) {
  const list = Array.isArray(history) ? history : [];
  const messageLimit = Math.max(1, Math.round(Number(maxMessages) || 6));
  const charLimit = Math.max(0, Math.round(Number(maxChars) || 0));
  const text = list.slice(-messageLimit)
    .map((item) => stripImageBlocks(String(item?.content || '')))
    .filter(Boolean)
    .join('\n');
  return charLimit > 0 ? text.slice(-charLimit) : '';
}

/** 去掉所有图片块，用于朗读与导出。 */
export function stripImageBlocks(content) {
  const text = String(content || '');
  const items = collectBlocks(text);
  if (!items.length) return text.trim();
  let output = '';
  let cursor = 0;
  for (const item of items) {
    if (item.start < cursor) continue;
    output += text.slice(cursor, item.start);
    cursor = item.end;
  }
  output += text.slice(cursor);
  return output.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 解析聊天配图数量策略：
 * - 'off'：关闭
 * - 'auto'：按篇幅自动（旧默认行为）
 * - 'story'：仅剧情模式（普通问答/短回复不配图）
 * - 'soft:N'：最多 N 张，短回复/普通问答允许减少甚至 0 张
 * - 数字（含旧数据 '3'）：严格固定 N 张（保留原有行为）
 */
export function parseImageCountPolicy(value = 'auto') {
  const raw = String(value ?? 'auto').trim();
  if (raw === 'off' || raw === '0') return { mode: 'off', count: 0 };
  if (!raw || raw === 'auto') return { mode: 'auto', count: 0 };
  if (raw === 'story') return { mode: 'story', count: 0 };
  const soft = raw.match(/^soft:(\d+)$/i);
  if (soft) return { mode: 'soft', count: Math.max(1, Math.round(Number(soft[1]) || 3)) };
  const numeric = Number(raw);
  if (Number.isFinite(numeric) && numeric >= 1) return { mode: 'fixed', count: Math.round(numeric) };
  return { mode: 'auto', count: 0 };
}

/** 仅严格固定模式返回正整数（用于补图/缺失校验）；其他模式返回 0，不强制凑图。 */
export function fixedImageCount(value = 'auto') {
  const policy = parseImageCountPolicy(value);
  return policy.mode === 'fixed' ? policy.count : 0;
}

/**
 * 根据设置生成“聊天配图”的系统提示词。count 支持 off/auto/story/soft:N/数字。
 * T32 起提示词统一为标签（tags）风格，旧 promptMode 参数一律忽略。
 */
function promptModeOption(options) {
  const appearances = options && Array.isArray(options.appearances) ? options.appearances : [];
  const names = appearances.map((item) => String(item?.name || '').trim()).filter(Boolean);
  const realism = Boolean(options && options.realism);
  const userItem = appearances.find((item) => item && item.isUser);
  // 兼容直接传入 userName 的调用；App 正常路径由 synthetic user（isUser）提供名字
  const explicitUserName = cleanText(options && options.userName);
  const userName = cleanText(userItem?.name) || explicitUserName;
  return { mode: 'tags', names, realism, userName };
}

/** T34：档案模式下替换 T33 阶段规则里“固定外貌由系统前缀提供”的旧边界，避免与档案约束冲突；无档案时原样保留。 */
function adaptStoryAppearanceText(text) {
  return String(text || '')
    .replace(/固定外貌由系统前缀提供，prompt 不重复角色固定外貌。?/g, '角色外观以【角色外观档案约束】为准，prompt 写当前在场角色的稳定特征与当前衣服/配饰。')
    .replace(/固定外貌由系统前缀提供/g, '角色外观以档案约束为准');
}

/** 用户/主角入画时的强制 characters 规则；没有用户外观或未传 userName 时为空。 */
function userPresenceLine(userName, archiveMode = false) {
  if (!userName) return '';
  return archiveMode
    ? `- 用户/主角「${userName}」如入画，characters 必须包含「${userName}」，并按实际左右位置排列；其外观以【角色外观档案约束】为准。`
    : `- 用户/主角「${userName}」如入画，characters 必须包含「${userName}」，并按实际左右位置排列；其固定外观由后台自动拼接。`;
}

/* ------------------------------------------------------------------ */
/* T35 世界书优先生图指令（worldbook 模式）                              */
/* ------------------------------------------------------------------ */

/** 世界书模式可用的角色名：优先当前 persona 的外观档案，其次世界书/用户外观。 */
function worldbookUsableNames(options, archiveMode) {
  const appearances = options && Array.isArray(options.appearances) ? options.appearances : [];
  const names = appearances.map((item) => String(item?.name || '').trim()).filter(Boolean);
  const archiveNames = archiveMode ? Object.keys(options?.appearanceArchive?.characters || {}) : [];
  return archiveNames.length ? archiveNames : names;
}

/** 世界书模式只保留数量要求（沿用 chatImageCount 手动设置语义），不再使用 T29/T33 规则。 */
function worldbookCountRule(policy) {
  if (policy.mode === 'fixed') {
    return `硬性要求：本轮回复正文中必须插入 ${policy.count} 个 \`\`\`img 代码块，一个都不能少。`;
  }
  if (policy.mode === 'soft') {
    return `本轮最多配 ${policy.count} 张图；按剧情自然决定，普通问答、短回复可以少配甚至 0 张，不要硬凑。`;
  }
  if (policy.mode === 'story') {
    return '仅剧情画面配图：普通问答、解释、确认、闲聊、选项或极短回复不配图（0 个 img 块）；有剧情画面时按篇幅自然配图，最多 6 张，不要为了凑数强行配图。';
  }
  return '本轮配图数量根据篇幅和剧情自行决定：约每 150~250 字 1 张，最多 6 张；普通短问答可以少配或不配，不要为了凑数强行配图。';
}

function worldbookOpening(policy) {
  return policy.mode === 'fixed'
    ? '你必须在回复正文中直接配图：在需要配图的位置（两个段落之间）单独放一个 ```img 代码块，块内是一行 JSON：'
    : '在回复正文中需要配图的位置（两个段落之间）直接插入 ```img 代码块，块内是一行 JSON：';
}

const WORLDBOOK_POSITION_LINE = '- 位置：每个 img 块必须紧跟它所描写的那个剧情段落之后、下一个剧情段落之前，形成「剧情段落 → img 块 → 下一段剧情」；禁止把两个以上 img 块连续堆在一起，禁止把 img 块集中放在回复末尾、选项列表之后或 NPC 状态栏之前；你想怎么做/选项列表、NPC状态栏、其他代码块必须排在所有剧情与 img 块之后。';

const WORLDBOOK_CHARACTERS_LINE = '- characters：按本图人物从左到右列出实际出场的角色名（可用别名），只列本图出现的角色；没有人物写 []；角色名只写进 characters，不写进 prompt。';

const WORLDBOOK_PROMPT_LINE = '- 提示词：prompt 用英文逗号分隔的标签（tag 风格）；画面内容、动作、表情、互动、场景、镜头、光线、词序与质量要求按世界书中的设定与生图词库来写。';

/** 世界书模式的外观约束：只负责当前在场角色的长相/衣服，不参与动作/格式/张数。 */
function worldbookAppearanceBlock(archive, archiveConstraint) {
  if (!archiveConstraint) return '';
  return `- 角色外观（最高优先级）：以【角色外观档案约束】为准；prompt 必须写当前在场角色的稳定特征（眼睛/脸型/头发/体型）、当前衣服与配饰；无衣物角色禁止任何衣物/鞋袜/内衣标签。\n${archiveConstraint}\n`;
}

function worldbookAvailableLine(usableNames, archiveMode) {
  return usableNames.length
    ? `- 可用角色（按${archiveMode ? '角色外观档案' : '世界书/角色卡/用户外观'}）：${usableNames.join('、')}。`
    : '- 可用角色：按世界书/角色卡中实际出场的角色名填写。';
}

/**
 * T35 世界书优先模式的主配图指令（纯文本，不含 T29 全局规则 / T33 阶段规则 / 用户入画强制 / 旧外观前缀）。
 * 只规定新 img JSON 格式、数量（沿用 chatImageCount）、位置、characters 与 T34 外观档案约束；
 * 内容/动作/词序/质量规则交给世界书；用户明确要求优先。
 */
export function buildWorldbookImageInstruction(count = 'auto', options = {}) {
  const policy = parseImageCountPolicy(count);
  const archive = options?.appearanceArchive;
  const archiveMode = Boolean(archive && typeof archive === 'object' && Object.keys(archive.characters || {}).length > 0);
  const archiveConstraint = buildAppearanceImageConstraint(archive);
  const usableNames = worldbookUsableNames(options, archiveMode);
  const selfCheck = policy.mode === 'fixed'
    ? '输出前自查：数一遍正文里的 ```img 代码块数量，必须符合上面的数量要求，不足就补齐后再输出。'
    : '输出前自查：图片数量与剧情篇幅匹配，不要重复画面或强行凑数；每个 img 块是否都放在对应剧情段落之后。';
  return `【本轮配图要求（必须遵守）】
${worldbookOpening(policy)}
\`\`\`img
{"title":"5-12字中文画面标题","characters":["角色名A","角色名B"],"prompt":"英文逗号标签"}
\`\`\`
- 数量：${worldbookCountRule(policy)}如果用户在本轮消息里明确说了要几张图或说了不要配图，以用户说的为准。
${WORLDBOOK_POSITION_LINE}
${WORLDBOOK_CHARACTERS_LINE}
${worldbookAvailableLine(usableNames, archiveMode)}
${worldbookAppearanceBlock(archive, archiveConstraint)}${WORLDBOOK_PROMPT_LINE}
- 正文照常写故事，不要提到“提示词”“生成”“标签”“代码块”等机制。
- ${selfCheck}`;
}

/**
 * T35 世界书优先模式的补图指令：只补 missing 个新格式 img 块；
 * 同样只用数量、位置、characters 与 T34 外观档案约束，不带 T29/T33/customInstruction。
 */
export function buildWorldbookImageFillInstruction(options = {}) {
  const {
    missing = 1, expected = 0, actual = 0, appearances = [], appearanceArchive = null,
  } = options || {};
  const archive = appearanceArchive;
  const archiveMode = Boolean(archive && typeof archive === 'object' && Object.keys(archive.characters || {}).length > 0);
  const archiveConstraint = buildAppearanceImageConstraint(archive);
  const usableNames = worldbookUsableNames({ appearances, appearanceArchive }, archiveMode);
  const missingCount = Math.max(1, Math.round(Number(missing) || 1));
  const expectedText = expected ? `要求配 ${expected} 张图，目前只有 ${actual} 张` : `目前还缺 ${missingCount} 张图`;
  return `上一轮${expectedText}。请不要再写剧情正文，只补输出 ${missingCount} 个独立的 \`\`\`img 代码块，每个代码块一行 JSON：
\`\`\`img
{"title":"5-12字中文画面标题","characters":["角色名A","角色名B"],"prompt":"英文逗号标签"}
\`\`\`
- 数量：只补 ${missingCount} 个 img 块，不要多补或少补；如果用户在本轮消息里明确说了要几张图或说了不要配图，以用户说的为准。
- 位置：按剧情先后顺序输出，每个 img 块对应一个剧情段落，后台会把块紧跟对应剧情段落插入；不要堆叠、不要堆在末尾或选项之后，不要重复已有图片画面。
${WORLDBOOK_CHARACTERS_LINE}
${worldbookAvailableLine(usableNames, archiveMode)}
${worldbookAppearanceBlock(archive, archiveConstraint)}${WORLDBOOK_PROMPT_LINE}
- 只输出代码块，不要解释。`;
}

/** 只给补图请求用的轻量指令：模型只输出 img 代码块，不写正文。 */
export function buildImageFillInstruction(options = {}) {
  if (options && options.imageRuleSource === 'worldbook') return buildWorldbookImageFillInstruction(options);
  const { missing = 1, expected = 0, actual = 0, appearances = [], realism = false, styleExamples = [], rule, userName = '', storyState = null, storyStagesEnabled = true, appearanceArchive = null } = options || {};
  const { names, userName: userLabel } = promptModeOption({ appearances, realism, userName });
  const normalizedRule = normalizeImageRule(rule);
  const storyEnabled = storyStagesEnabled !== false;
  // T34：传入角色外观档案时，以档案约束替代旧的固定外观前缀（旧前缀不再拼接）。
  // 档案里已有角色（即使字段暂缺）也走档案模式，避免旧文案声称后台会拼固定外观。
  const archiveConstraint = buildAppearanceImageConstraint(appearanceArchive);
  const archiveMode = Boolean(appearanceArchive && typeof appearanceArchive === 'object' && Object.keys(appearanceArchive.characters || {}).length > 0);
  const archiveNames = archiveMode ? Object.keys(appearanceArchive?.characters || {}) : [];
  const usableNames = archiveNames.length ? archiveNames : names;
  const rawStoryConstraint = storyEnabled ? buildStoryStageConstraint(storyState) : '';
  const storyConstraint = archiveMode ? adaptStoryAppearanceText(rawStoryConstraint) : rawStoryConstraint;
  const storyRefStage = storyEnabled ? normalizeStoryStage(storyState) : '';
  const exampleStageLabel = storyRefStage ? STORY_STAGE_MAP[storyRefStage].label : '日常';
  const storyRule = storyEnabled
    ? (storyConstraint
      ? `- ${storyConstraint}\n- 补图优先按上面的阶段约束选词；如本轮正文阶段与约束不同，可在 img 块加可选 "stage" 字段（中文/英文阶段名均可，不影响 title/characters/prompt 解析）说明实际阶段。`
      : '- 先根据上下文判断本轮剧情阶段，并在 img 块加可选 "stage" 字段（中文/英文阶段名均可，不影响 title/characters/prompt 解析，只用于选词约束）；按该阶段选择动作/身体/衣物/视角/场景标签，避免日常或暧昧写成露骨内容、进行中只写暧昧、事后仍写进行中动作。')
    : '';
  const stageFieldLine = storyEnabled
    ? '每个代码块必须包含非空 title（短中文标题）和 prompt（至少 10 个英文标签）；禁止输出 HTML/XML 标签、解释文字或其他无关字段；"stage" 为可选字段。'
    : '每个代码块必须包含非空 title（短中文标题）和 prompt（至少 10 个英文标签）；禁止输出 HTML/XML 标签、解释文字或其他字段。';
  const formatRule = 'prompt 用英文逗号分隔标签（通用 tag 风格），简短明确';
  const realismRule = buildRealismInstruction(realism);
  const examples = (Array.isArray(styleExamples) ? styleExamples : [])
    .map((item) => cleanText(item))
    .filter(Boolean)
    .slice(-3);
  const styleRule = examples.length
    ? `- 必须按照之前已有图片的提示词格式/风格来写（标签写法、词序、镜头与光线表达都保持一致，不要突然换风格）：\n${examples.map((item) => `  · ${item.slice(0, 400)}`).join('\n')}`
    : '- 若上下文里已有图片，必须按照之前图片的提示词格式/风格来写，不要突然换写法。';
  const archiveImmediateRule = '角色外观以【角色外观档案约束】为准（最高优先级）：prompt 必须写当前在场角色的稳定特征（眼睛/脸型/头发/体型）、当前衣服与配饰；无衣物角色禁止任何衣物/鞋袜/内衣标签；后台不再拼接旧固定外观前缀，也不得改用旧外观标签。';
  const immediateAppearanceRule = archiveMode
    ? archiveImmediateRule
    : (normalizedRule.forbidFixedAppearance
      ? '角色固定外观由系统自动拼在 prompt 最前面（最高优先级，后台会强制注入）；prompt 只写动作、表情、互动、场景、光线、镜头、构图、道具，不要重复角色固定外貌；如本图需要换装，再在 prompt 里补充换装描述。'
      : '角色固定外观由系统自动拼在 prompt 最前面（最高优先级，后台会强制注入）；prompt 只写动作、表情、互动、场景、光线、镜头、构图、道具；如本图需要换装，再在 prompt 里补充换装描述。');
  const customRule = normalizedRule.customInstruction
    ? `\n- 全局补充规则（不得违反上面的格式、数量和角色规则）：${normalizedRule.customInstruction}`
    : '';
  const userLine = userPresenceLine(userLabel, archiveMode);
  const expectedText = expected ? `要求配 ${expected} 张图，目前只有 ${actual} 张` : `目前还缺 ${missing} 张图`;
  return `上一轮${expectedText}。请不要再写剧情正文，只补输出 ${missing} 个独立的 \`\`\`img 代码块，每个代码块一行 JSON：
{"title":"短标题",${storyEnabled ? `"stage":"${exampleStageLabel}",` : ''}"characters":["角色名"],"prompt":"英文画面提示词"}
- characters：按本图人物从左到右列出实际出场的角色名（可用别名）；没有人物写 []。
${userLine ? `${userLine}\n` : ''}${archiveMode ? `- ${archiveImmediateRule}\n${archiveConstraint}\n` : `- ${immediateAppearanceRule}\n`}${storyRule ? `${storyRule}\n` : ''}- ${formatRule}；控制在约 ${normalizedRule.minWords}~${normalizedRule.maxWords} 个英文标签，不要过长；画面承接最新剧情且彼此不同。
- 每张必须是完整剧情画面：人物 + 具体动作/互动 + 场景 + 景别；不要只写大头照、正面证件照、纯单人肖像；除非剧情明确要求特写，默认用 medium shot / two-shot / full scene。
- ${stageFieldLine}
${styleRule}
${realismRule ? `- ${realismRule}` : ''}
${usableNames.length ? `- 可用角色：${usableNames.join('、')}` : ''}
只输出代码块，不要解释。${customRule}`;
}

export function buildImageInstruction(count = 'auto', options = {}) {
  if (options && options.imageRuleSource === 'worldbook') return buildWorldbookImageInstruction(count, options);
  const policy = parseImageCountPolicy(count);
  const { names, realism, userName } = promptModeOption(options);
  const rule = normalizeImageRule(options?.rule);
  const storyEnabled = options?.storyStagesEnabled !== false;
  const storyRefStage = storyEnabled ? normalizeStoryStage(options?.storyState) : '';
  const storyRefLabel = storyRefStage ? STORY_STAGE_MAP[storyRefStage].label : '';
  const exampleStageLabel = storyRefLabel || '日常';
  // T34：传入角色外观档案时，以档案约束替代旧的固定外观前缀（旧前缀不再拼接）。
  // 档案里已有角色（即使字段暂缺）也走档案模式，避免旧文案声称后台会拼固定外观。
  const archiveConstraint = buildAppearanceImageConstraint(options?.appearanceArchive);
  const archiveMode = Boolean(options?.appearanceArchive && typeof options.appearanceArchive === 'object' && Object.keys(options.appearanceArchive.characters || {}).length > 0);
  const archiveNames = archiveMode ? Object.keys(options?.appearanceArchive?.characters || {}) : [];
  const usableNames = archiveNames.length ? archiveNames : names;
  const rawStoryRulebook = storyEnabled ? buildStoryStageRulebook() : '';
  const storyRulebook = archiveMode ? adaptStoryAppearanceText(rawStoryRulebook) : rawStoryRulebook;
  const storyStageLine = storyEnabled
    ? `- ${storyRefLabel ? `当前参考阶段：${storyRefLabel}（以本轮正文为准，可变化）。` : ''}先根据本轮正文判断阶段，在 img 块增加可选 "stage" 字段（中文/英文阶段名均可）；stage 不影响 title/characters/prompt 解析，只用于选词约束。`
    : '';
  let countRule = '';
  let opening = '';
  let closing = '';
  if (policy.mode === 'fixed') {
    const n = policy.count;
    opening = '你必须在回复正文中直接配图：在需要配图的位置（两个段落之间）单独放一个 \`\`\`img 代码块，块内是一行 JSON：';
    countRule = `硬性要求：本轮回复正文中必须插入 ${n} 个 \`\`\`img 代码块，一个都不能少。不管本轮是长剧情、短对话还是选项，都要按当前场景与出场人物配满 ${n} 张图；即使用户只回复了数字、选项或一两个字的短句，也要照常配满 ${n} 张。`;
    closing = '输出前自查：数一遍正文里的 \`\`\`img 代码块数量，必须符合上面的数量要求，不足就补齐后再输出。';
  } else if (policy.mode === 'soft') {
    const n = policy.count;
    opening = '本轮需要配图时，在回复正文中直接插入 \`\`\`img 代码块（两个段落之间），块内是一行 JSON：';
    const stackComplaint = rule.forbidStacking ? '或把所有图堆在一起' : '';
    countRule = `本轮最多配 ${n} 张图。普通问答、解释、确认、选项、闲聊或极短回复可以少配甚至 0 张，不要硬凑；但只要回复进入剧情（约 300 字以上）或出现多个画面，就要尽量配满 ${n} 张：约每 250~350 字至少 1 张，长剧情（约 800 字以上）至少配到 ${Math.max(1, n - 1)} 张（最多 ${n} 张），不要偷懒只给 1~3 张${stackComplaint}。每张图必须对应不同画面。`;
    closing = '输出前自查：长剧情是否配足张数（不超过上限、不少于长剧情下限），每张图是否都放在对应剧情段落之后；不合格就调整后再输出。';
  } else if (policy.mode === 'story') {
    opening = '仅当本轮回复包含明确的剧情/场景/人物画面描写时，才在正文中直接插入 \`\`\`img 代码块（两个段落之间），块内是一行 JSON：';
    countRule = '仅剧情配图：普通问答、解释、确认、闲聊、选项、极短回复或没有画面感的内容，不要配图（0 个 img 块）；只有剧情推进、场景切换、人物亮相、情绪转折等有画面的内容才配图。数量按剧情篇幅自然决定：约每 150~250 字 1 张，最多 6 张；不要为了凑数强行配图。';
    closing = '输出前自查：如果本轮没有剧情画面，正文里不应出现任何 \`\`\`img 块；有剧情画面时再核对数量与提示词。';
  } else {
    opening = '在回复正文中需要配图的位置直接插入 \`\`\`img 代码块（两个段落之间），块内是一行 JSON：';
    countRule = '本轮配图数量根据篇幅和剧情自行决定：约每 150~250 字插入 1 张，最多 6 张；篇幅较长（400 字以上）至少配 1~3 张；普通短问答可以少配或不配，不要为了凑数强行配图。';
    closing = '输出前自查：图片数量与剧情篇幅匹配，不要重复画面或强行凑数。';
  }
  const formatRule = 'prompt 用英文逗号分隔的通用标签（tag 风格），标签简短明确；写清动作、表情、互动、场景、镜头与光线，不要写成大段句子。';
  const realismRule = buildRealismInstruction(realism);
  const characterLines = usableNames.length
    ? `- 可用角色（${archiveMode ? '按角色外观档案' : '按世界书/角色卡/用户外观'}）：${usableNames.join('、')}。characters 字段只能使用这些角色名或它们的别名。`
    : '- 当前世界书没有配置固定角色外观；如画面有人物，characters 仍可按剧情角色名填写。';
  const userLine = userPresenceLine(userName, archiveMode);
  const positionLine = rule.forbidStacking
    ? '- 位置（最高优先级，必须遵守）：每个 img 块必须紧跟它所描写的那个剧情段落之后、下一个剧情段落之前，形成「剧情段落 → img 块 → 下一段剧情」；写完一个画面段落后立刻插入对应 img 块，再继续往下写。禁止两个以上 img 块连续堆在一起，禁止把 img 块集中放在回复末尾、选项列表之后或 NPC 状态栏之前；你想怎么做/选项列表、NPC状态栏、其他代码块必须排在所有剧情与 img 块之后。'
    : '- 位置：每个 img 块放在它所描写的剧情段落之后、下一个剧情段落之前，形成「剧情段落 → img 块 → 下一段剧情」；写完一个画面段落后插入对应 img 块，再继续往下写。';
  const fixedAppearanceLine = archiveMode
    ? `- 角色外观（最高优先级）：以【角色外观档案约束】为准；prompt 必须写当前在场角色的稳定特征（眼睛/脸型/头发/体型）与当前衣服/配饰；无衣物角色禁止任何衣物/鞋袜/内衣标签；后台不再拼接旧固定外观前缀，也不要改用旧外观标签。\n${archiveConstraint}`
    : (rule.forbidFixedAppearance
      ? '- 角色外观（最高优先级）：角色固定外貌由后台自动放在 prompt 最前面，你不需要在 prompt 里重复写发色/发型/瞳色/体型/常穿服饰，也不得改写这些固定特征。'
      : '- 角色外观：角色固定外貌由后台自动放在 prompt 最前面。');
  const noRepeat = archiveMode ? '；外观按【角色外观档案约束】写入' : (rule.forbidFixedAppearance ? '；不要重复固定角色外貌' : '');
  const charactersLine = archiveMode
    ? '- characters：按本图人物从左到右列出实际出场的角色名（可用别名），只列本图出现的角色；没有人物写 []。后台按此顺序与【角色外观档案约束】校验外观。'
    : '- characters：按本图人物从左到右列出实际出场的角色名（可用别名），只列本图出现的角色；没有人物写 []。后台会按这个顺序自动拼接对应固定外观。';
  const styleLine = rule.styleConsistency
    ? '- 风格一致：必须按照之前图片的提示词格式/风格来写（沿用上文已有 img 块的标签写法、词序、镜头/光线表达），不要突然换成另一种格式。'
    : '';
  const optionalLine = rule.allowOptionalFields
    ? '- 可选字段：可用 "negativePrompt" 提供负向词（如 blurry, low quality），"width"/"height" 提供 64~4096 的 8 的倍数尺寸，"seed" 提供非负整数；不要指定 providerId 或 workflowId。'
    : '- 不要指定 providerId 或 workflowId。';
  const customLine = rule.customInstruction
    ? `\n- 全局补充规则（不得违反上面的格式、数量和角色规则）：${rule.customInstruction}`
    : '';
  return `【本轮配图要求（必须遵守）】
${opening}
\`\`\`img
{"title":"5-12字的中文画面标题",${storyEnabled ? `"stage":"${exampleStageLabel}",` : ''}"characters":["角色名A","角色名B"],"prompt":"英文画面提示词"}
\`\`\`
- 数量：${countRule}如果用户在本轮消息里明确说了要几张图或说了不要配图，以用户说的为准。
${positionLine}
${fixedAppearanceLine}
${charactersLine}
${characterLines}
${userLine ? `${userLine}\n` : ''}${realismRule ? `- ${realismRule}\n` : ''}${!userLine && !realismRule ? '\n' : ''}${storyEnabled ? `${storyRulebook}\n${storyStageLine}\n` : ''}- 提示词：${formatRule} 只写动作、表情、互动、场景、光线、镜头、构图、道具等${noRepeat}；如本图有换装，再在 prompt 里补充换装描述。控制在约 ${rule.minWords}~${rule.maxWords} 个英文标签，不要太长；多张图之间要变化姿势、景别、场景或光线，不要重复。
${styleLine}
${optionalLine}
- 正文照常写故事，不要提到“提示词”“生成”“标签”“代码块”等机制。
${rule.forbidStacking ? '- 位置自查：所有 img 块必须分布在对应剧情段落之后；绝不允许把多个 img 块连续堆在一起或全部放在选项/状态栏附近。位置不合格就重新调整后再输出。' : ''}
- ${closing}${customLine}`;
}

/**
 * T40：设置页「预览当前规则文本」统一入口。
 * 按真实 imageRuleSource 分支（默认 worldbook，与 App 保存/加载归一化一致）同时生成主配图指令与自动补图指令，
 * 复用 buildImageInstruction / buildImageFillInstruction，保证预览与实际聊天配图/补图走同一分支。
 */
export function buildImageRulePreview(count = 'auto', options = {}) {
  const imageRuleSource = normalizeImageRuleSource(options?.imageRuleSource);
  const shared = { ...(options || {}), imageRuleSource };
  return {
    imageRuleSource,
    instruction: buildImageInstruction(count, shared),
    fillInstruction: buildImageFillInstruction({ missing: 1, expected: 0, actual: 0, styleExamples: [], ...shared }),
  };
}
