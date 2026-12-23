/**
 * 聊天元信息工具（纯函数，无第三方依赖）：
 * - extractChapterInfo：从 <tuiyan>/<ztl> 或通用章节标题中解析卷、节、场景、时间、地点；
 * - unclosedAuxTag / stripIncompleteAuxTail：判断并清理“尾部停在未闭合辅助标签里”的内容；
 * - hasCompleteZw / stripOldPartialAfterLastZw：处理正文 <zw> 块与旧手机块残余。
 */

const AUX_TAG_SET = new Set(['tuiyan', 'ztl', 'mph_actor_v1', 'options']);

// 结构化标签扫描：只匹配预设里的六个标签，忽略大小写，允许属性。
// 这里保留 zw 是为了把它当作正文边界，但 unclosedAuxTag 永远不会返回 'zw'。
const STRUCTURAL_TAG_RE = /<(\/?)\s*(tuiyan|ztl|mph_actor_v1|options|zw)\b([^>]*)>/gi;

function toSafeText(rawContent) {
  if (rawContent === null || rawContent === undefined) return '';
  try {
    return String(rawContent);
  } catch {
    return '';
  }
}

/**
 * 扫描所有结构性标签（辅助标签 + zw），按出现顺序返回 token。
 * kind: 'open' | 'close' | 'self'（自闭合标签不视为未闭合）。
 */
function scanStructuralTags(content) {
  const tokens = [];
  if (!content) return tokens;

  STRUCTURAL_TAG_RE.lastIndex = 0;
  for (const match of content.matchAll(STRUCTURAL_TAG_RE)) {
    const slash = match[1] === '/';
    const attrs = match[3] || '';
    const selfClosing = !slash && /\/\s*$/.test(attrs);
    tokens.push({
      tag: match[2].toLowerCase(),
      kind: slash ? 'close' : (selfClosing ? 'self' : 'open'),
      index: match.index,
      end: match.index + match[0].length,
    });
  }
  STRUCTURAL_TAG_RE.lastIndex = 0;
  return tokens;
}

/**
 * 找到“尾部当前所处的未闭合辅助标签”的起始位置。
 *
 * 语义（按最终约定）：只看内容末尾是否仍处在一个未闭合的辅助标签里。
 * 从尾部向前看最近的结构化标签：
 * - 若它是辅助开标签（tuiyan / ztl / mph_actor_v1 / options）→ 就是它，返回 { tag, index }；
 * - 若它是辅助闭标签 → 尾部已经走出辅助标签，返回 null；
 * - 若它是 <zw> 开/闭标签 → 尾部属于正文块（或被正文块截断的旧辅助块），不算辅助标签未闭合，返回 null。
 *
 * 因此：
 * `<mph>旧块...<tuiyan>新沙盘</tuiyan>` 的最近标签是 </tuiyan>，返回 null；
 * `<mph>旧块...<tuiyan>新沙盘` 的最近标签是 <tuiyan>，返回 'tuiyan'；
 * 内容以未闭合的 <mph_actor_v1 ...> 结束时，返回 'mph_actor_v1'。
 */
function findTrailingAuxOpen(content) {
  if (!content) return null;
  const tokens = scanStructuralTags(content);
  if (tokens.length === 0) return null;

  const last = tokens[tokens.length - 1];
  if (last.kind !== 'open') return null;
  if (last.tag === 'zw' || !AUX_TAG_SET.has(last.tag)) return null;
  return { tag: last.tag, index: last.index };
}

/**
 * 尾部是否停在未闭合辅助标签里；是则返回小写标签名，否则返回 null。
 * 只针对 tuiyan / ztl / mph_actor_v1 / options；<zw> 是正文标签，绝不返回。
 *
 * @param {string} rawContent
 * @returns {'tuiyan'|'ztl'|'mph_actor_v1'|'options'|null}
 */
export function unclosedAuxTag(rawContent) {
  const tail = findTrailingAuxOpen(toSafeText(rawContent));
  return tail ? tail.tag : null;
}

/**
 * 若尾部停在未闭合辅助标签里，切掉从该开标签到结尾的部分；否则保留原内容。
 * 两种情况都会 trimEnd()，去掉尾部空白。
 *
 * @param {string} rawContent
 * @returns {string}
 */
export function stripIncompleteAuxTail(rawContent) {
  const content = toSafeText(rawContent);
  if (!content) return '';
  const tail = findTrailingAuxOpen(content);
  if (!tail) return content.trimEnd();
  return content.slice(0, tail.index).trimEnd();
}

/**
 * 找到最后一个“完整配对”的 <zw>...</zw> 的闭合标签结束位置（不含未闭合的 <zw>）。
 * 返回结束下标（已包含 </zw>），找不到返回 -1。
 */
function findLastCompleteZwEnd(tokens) {
  let zwOpen = false;
  let lastEnd = -1;
  for (const token of tokens) {
    if (token.tag !== 'zw') continue;
    if (token.kind === 'open') {
      zwOpen = true;
    } else if (token.kind === 'close' && zwOpen) {
      zwOpen = false;
      lastEnd = token.end;
    }
  }
  return lastEnd;
}

/**
 * 是否包含完整 <zw>...</zw>（不区分大小写，允许开标签带属性；自闭合 <zw/> 不算）。
 *
 * @param {string} rawContent
 * @returns {boolean}
 */
export function hasCompleteZw(rawContent) {
  const content = toSafeText(rawContent);
  if (!content) return false;
  return findLastCompleteZwEnd(scanStructuralTags(content)) >= 0;
}

/**
 * 用于合并“模型重新输出整套格式”时的旧块清理：
 * 若存在完整 </zw> 且其后仍有未闭合辅助标签尾部，则截到最后一个完整 </zw>（含闭合标签）；
 * 否则返回原文本（trimEnd）。
 *
 * 注意：如果旧未闭合块后面已经出现并闭合了新的顶层块（例如新的 <tuiyan>...</tuiyan>、
 * <ztl>...</ztl>、<zw>新正文</zw>），此时尾部并不在未闭合辅助标签里，本函数不会误截新内容。
 *
 * @param {string} rawContent
 * @returns {string}
 */
export function stripOldPartialAfterLastZw(rawContent) {
  const content = toSafeText(rawContent);
  if (!content) return '';

  const tokens = scanStructuralTags(content);
  const trailing = findTrailingAuxOpen(content);
  if (!trailing) return content.trimEnd();

  const lastZwEnd = findLastCompleteZwEnd(tokens);
  if (lastZwEnd < 0 || lastZwEnd > trailing.index) return content.trimEnd();

  return content.slice(0, lastZwEnd).trimEnd();
}

// ---------------------------------------------------------------------------
// 章节信息提取
// ---------------------------------------------------------------------------

const LABEL_MAX_LENGTH = 48;
const TITLE_MAX_LENGTH = 36;

const EMPTY_CHAPTER_FIELDS = ['volume', 'chapter', 'scene', 'time', 'location', 'title', 'label'];

function createEmptyChapterInfo() {
  const info = {};
  for (const key of EMPTY_CHAPTER_FIELDS) info[key] = '';
  return info;
}

function truncateText(value, maxLength) {
  const text = String(value ?? '').trim();
  if (text.length <= maxLength) return text;
  const cut = text.slice(0, Math.max(0, maxLength - 1)).replace(/[\s·\-—:：]+$/u, '');
  return `${cut}…`;
}

// 去掉行内的预设标签/普通 XML 标签，避免 `</tuiyan>` 一类尾巴混进解析结果。
const LINE_TAG_RE = /<\/?[A-Za-z_][^>]*>/g;

function decorateLine(rawLine) {
  let line = String(rawLine ?? '').replace(LINE_TAG_RE, '').trim();
  // Markdown 标题、加粗包裹（如 `## 第3章 标题`、`**第3章：标题**`）。
  line = line.replace(/^#{1,6}\s*/, '');
  line = line.replace(/\s+#+\s*$/, '');
  line = line.replace(/^\*\*\s*/, '').replace(/\s*\*\*\s*$/, '');
  line = line.replace(/^__\s*/, '').replace(/\s*__\s*$/, '');
  return line.trim();
}

const PROGRESS_RE = /[\[【]\s*长篇进度\s*[\]】]\s*[:：]\s*(.+)$/;
const PLAIN_VOLUME_RE = /^(?:📚\s*)?第\s*\d+\s*卷(?:\s*[-—:：·]\s*|\s+|$)/;

// 章节行：`→ [第3.1节：场景标题]`；也兼容 `## 第X章 标题`、`第X章：标题`、`第3章 标题`。
const CHAPTER_LINE_RE = /^(?:[▶➤➜→]\ufe0f?\s*)?(?:[\[【]\s*)?第\s*(\d+(?:\.\d+)*)\s*([章节])(?=\s|[:：·\-—\]】]|$)\s*(?:[:：·\-—]\s*)?(.*?)\s*[\]】]?\s*$/u;
// 同一行/显式“当前章”标记后的内联章节写法。
const INLINE_CHAPTER_RE = /第\s*(\d+(?:\.\d+)*)\s*([章节])(?=\s|[:：·\-—\]】]|$)\s*(?:[:：·\-—]\s*)?(.*)$/u;
const CURRENT_COORD_RE = /当前坐标/u;
const CURRENT_MARKER_RE = /当前章|本章/u;
// 这些区块是回忆或未来推演，绝不能当成本轮“当前章节”；遇到它们时跳过其中的章节行。
const SKIP_SECTION_RE = /宏观推演|未来.{0,16}(?:预告|走向|推演)|后续.{0,12}(?:预告|走向|推演)|剧情预告|记忆锚点/u;
// 出现这些新的非跳过区块时，结束上面的跳过状态。
const NON_SKIP_SECTION_RE = /[\[【]\s*(?:长篇进度|本卷终点锚定|目前整卷阶段)/u;

function normalizeScene(rawScene) {
  return String(rawScene ?? '')
    .replace(/[\]】]\s*$/u, '')
    .replace(/\s+$/u, '')
    .trim();
}

function parseChapterLine(line) {
  const match = CHAPTER_LINE_RE.exec(line);
  if (!match) return null;
  return {
    chapter: match[1],
    unit: match[2],
    scene: normalizeScene(match[3]),
  };
}

function parseChapterInline(text) {
  const match = INLINE_CHAPTER_RE.exec(text);
  if (!match) return null;
  return {
    chapter: match[1],
    unit: match[2],
    scene: normalizeScene(match[3]),
  };
}

// 取 `[当前坐标 (...)]：` 括号/标题之后的部分，用于支持“当前坐标：→ [第X.Y节...]”同一行写法。
function getCurrentCoordRemainder(line) {
  const markerIndex = line.indexOf('当前坐标');
  if (markerIndex < 0) return '';
  const afterMarker = line.slice(markerIndex + 4);
  const closeBracket = afterMarker.search(/[\]】]/u);
  return closeBracket >= 0 ? afterMarker.slice(closeBracket + 1) : afterMarker;
}

// 解析显式“当前章/本章”标记行；支持 `当前章：第3章 标题`、`[本章] 第3.1节：标题` 等。
function parseCurrentMarkerLine(line) {
  const marker = CURRENT_MARKER_RE.exec(line);
  if (!marker) return null;
  const rest = line
    .slice(marker.index + marker[0].length)
    .replace(/^[\s\]】）):：·\-—→➤➜>]+/u, '');

  const inline = parseChapterInline(rest);
  if (inline) return inline;

  // 兼容 `当前章：3.1 标题` 这种省略“第/章”的写法。
  const bare = /^(\d+(?:\.\d+)*)(?=\s|[:：·\-—]|$)\s*(?:[:：·\-—]\s*)?(.*)$/u.exec(rest);
  if (bare) {
    return {
      chapter: bare[1],
      unit: bare[1].includes('.') ? '节' : '章',
      scene: normalizeScene(bare[2]),
    };
  }
  return null;
}

// 状态栏：`⏰[时间]：...` / `时间：...`；若同一行还有地点（可带 emoji），则在“地点”前停下。
const TIME_RE = /(?:[\[【]\s*时间\s*[\]】]|时间)\s*[:：]\s*(.*?)(?=\s*(?:⛰️?\ufe0f?|🏔️?\ufe0f?|📍|🗺️?\ufe0f?)?\s*(?:[\[【]\s*地点\s*[\]】]|地点\s*[:：])|\s*$)/u;
const LOCATION_RE = /(?:[\[【]\s*地点\s*[\]】]|地点)\s*[:：]\s*(.+)$/u;

export function extractChapterInfo(rawContent) {
  const info = createEmptyChapterInfo();

  try {
    const content = toSafeText(rawContent);
    if (!content.trim()) return info;

    const normalized = content.replace(/\r\n?/g, '\n');
    const rawLines = normalized.split('\n');
    const lines = rawLines.map(decorateLine);

    let volume = '';
    let plainVolume = '';
    let time = '';
    let location = '';

    // 章节优先级：当前坐标 > 显式“当前章/本章” > 普通“第X章”标题。
    let currentCoordCandidate = null;
    let explicitCurrentCandidate = null;
    let fallbackCandidate = null;
    let skipSection = false; // 位于记忆锚点/宏观推演/未来预告区块内时为 true

    for (let i = 0; i < lines.length; i += 1) {
      const rawLine = rawLines[i];
      const line = lines[i];
      const opensTuiyan = /<tuiyan\b/i.test(rawLine);
      const closesTuiyan = /<\/tuiyan\s*>/i.test(rawLine);

      // 新的 <tuiyan> 顶层块重新开始上下文。
      if (opensTuiyan) skipSection = false;

      if (!line) {
        if (closesTuiyan) skipSection = false;
        continue;
      }

      // 卷信息优先取 `[长篇进度]：...`，否则兼容行首 `第N卷 ...`。
      const progress = PROGRESS_RE.exec(line);
      if (progress) {
        const value = progress[1].trim();
        if (value) volume = value;
      } else if (PLAIN_VOLUME_RE.test(line)) {
        plainVolume = line.trim();
      }

      if (CURRENT_COORD_RE.test(line)) {
        // 当前坐标区块：只认标题行本身或紧随其后的第一条非空行，绝不向后扫描未来章节。
        skipSection = false;
        let parsed = parseChapterInline(getCurrentCoordRemainder(line));
        if (!parsed) {
          let j = i + 1;
          while (j < lines.length && !lines[j]) j += 1;
          if (j < lines.length) parsed = parseChapterLine(lines[j]);
        }
        if (parsed) currentCoordCandidate = parsed;
      } else {
        if (SKIP_SECTION_RE.test(line)) {
          skipSection = true;
        } else if (NON_SKIP_SECTION_RE.test(line)) {
          skipSection = false;
        }

        // 显式“当前章 / 本章”标记始终优先于普通标题。
        const explicit = parseCurrentMarkerLine(line);
        if (explicit) explicitCurrentCandidate = explicit;

        // 普通 `## 第X章 标题` / `第X章：标题` 只在没有当前坐标时作为兜底；
        // 跳过记忆锚点、宏观推演等区块，避免取到旧章节或未来预告。
        if (!skipSection) {
          const lineChapter = parseChapterLine(line);
          if (lineChapter && lineChapter.unit === '章') {
            fallbackCandidate = lineChapter;
          }
        }
      }

      const timeMatch = TIME_RE.exec(line);
      if (timeMatch) {
        const value = timeMatch[1].trim();
        if (value) time = value; // 多条时间时保留最后/最新的一条
      }

      const locationMatch = LOCATION_RE.exec(line);
      if (locationMatch) {
        const value = locationMatch[1].trim();
        if (value) location = value;
      }

      if (closesTuiyan) skipSection = false;
    }

    const chosenChapter = currentCoordCandidate || explicitCurrentCandidate || fallbackCandidate;
    const chapter = chosenChapter ? chosenChapter.chapter : '';
    const chapterUnit = chosenChapter ? chosenChapter.unit : '';
    const scene = chosenChapter ? chosenChapter.scene : '';

    if (!volume && plainVolume) volume = plainVolume;

    let label = '';
    let title = '';

    if (chapter) {
      const unit = chapterUnit || (chapter.includes('.') ? '节' : '章');
      const head = `第${chapter}${unit}`;
      label = scene ? `${head} · ${scene}` : head;

      if (scene) {
        // 场景标题含 ` · ` 时，标题只取第一段，避免自动会话标题过长。
        const firstPart = scene.split(/\s+·\s+/u)[0].trim();
        title = firstPart ? `${head} · ${firstPart}` : label;
      } else {
        title = label;
      }
    } else if (volume) {
      label = volume;
      title = volume;
    }

    info.volume = volume;
    info.chapter = chapter;
    info.scene = scene;
    info.time = time;
    info.location = location;
    info.label = truncateText(label, LABEL_MAX_LENGTH);
    info.title = truncateText(title || info.label, TITLE_MAX_LENGTH);

    return info;
  } catch {
    // 纯文本解析不向上抛异常，异常时回退为空结构。
    return createEmptyChapterInfo();
  }
}
