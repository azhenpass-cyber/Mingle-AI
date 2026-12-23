/**
 * 聊天选项提取（纯函数，无第三方依赖）。
 *
 * 兼容两种来源：
 * 1. <Options> 面板：extractPresetPanels 会把面板正文放进 panels 中，由本模块解析；
 * 2. 正文末尾直接输出的选项列表：例如
 *      你想怎么做？
 *      1) 仔细翻阅规矩清单...
 *      2) 顺势接话...
 *      3) 合上文件夹...
 *      4) (自定义行动)
 *    识别后从展示正文中移除这些选项行，避免正文和选项按钮重复显示。
 */

// 尾部识别最多允许的连续选项行数。超过上限时整块不识别、不删除，避免把正文里的长编号列表误当选项。
const MAX_TRAILING_OPTIONS = 12;

// 含“自定义”且去掉包裹符号后不超过该长度，才标记为自定义行动。
const CUSTOM_HINT = '自定义';
const CUSTOM_SHORT_LIMIT = 20;

// 带圈数字：①-⑳、㉑-㉟、㊱-㊿。
const CIRCLED_OPTION_RE = /^([①-⑳㉑-㉟㊱-㊿])\s*[、.．:：]?\s*(.+)$/u;

// 只做锚定匹配，每一条都是线性扫描，不含嵌套量词，避免正则回溯。
const BRACKETED_OR_PREFIXED_O_RE = /^(?:[〔\[【（(]\s*([Oo]\s*\d{1,3})\s*[〕\]】）)]|([Oo]\s*\d{1,3})\s*[)）\.．、:：])\s*(.+)$/u;
const BRACKETED_NUMBER_RE = /^[（(]\s*(\d{1,3})\s*[)）]\s*(.+)$/u;
const NUMBER_RE = /^(\d{1,3})\s*(?:[)）、]|[.．](?!\d))\s*(.+)$/u;
const LETTER_RE = /^([A-Za-z])\s*[)）.．、]\s*(.+)$/u;
const BRACKETED_LETTER_RE = /^[（(]\s*([A-Za-z])\s*[)）]\s*(.+)$/u;

/**
 * 判断选项文本是否属于“自定义行动”：
 * - 形如 `(自定义行动)` / `（自定义）`；
 * - 或包含“自定义”且整体很短，避免普通长段落里偶然出现该词被误标。
 */
function isCustomOptionText(optionText) {
  if (!optionText || !optionText.includes(CUSTOM_HINT)) return false;
  const compact = optionText.replace(/[\s()（）\[\]〔〕【】]/g, '');
  return compact.length > 0 && compact.length <= CUSTOM_SHORT_LIMIT;
}

/**
 * 解析单行选项。成功返回 `{ label, text, custom }`，不是选项行则返回 null。
 * text 保留前缀之后的原始内容（包括外层括号），不丢普通选项里的括号。
 */
function parseOptionLine(rawLine) {
  const line = String(rawLine ?? '').replace(/^\s+|\s+$/g, '');
  if (!line) return null;

  let match;

  // 〔O1〕 (...) / [O1] ... / O1) ... / O1）...（必须先于单字母规则，否则 O1 会被拆成字母 O）
  match = BRACKETED_OR_PREFIXED_O_RE.exec(line);
  if (match) {
    const label = (match[1] || match[2] || '').replace(/\s+/g, '');
    const text = match[3].trim();
    if (!label || !text) return null;
    return { label, text, custom: isCustomOptionText(text) };
  }

  // (1) ... / （1） ...
  match = BRACKETED_NUMBER_RE.exec(line);
  if (match) {
    const label = match[1];
    const text = match[2].trim();
    if (!label || !text) return null;
    return { label, text, custom: isCustomOptionText(text) };
  }

  // (A) ... / （A） ...（宽松兼容）
  match = BRACKETED_LETTER_RE.exec(line);
  if (match) {
    const label = match[1];
    const text = match[2].trim();
    if (!label || !text) return null;
    return { label, text, custom: isCustomOptionText(text) };
  }

  // 1) / 1） / 1、 / 1. ...；其中 1.5 这类小数不会被当作选项。
  match = NUMBER_RE.exec(line);
  if (match) {
    const label = match[1];
    const text = match[2].trim();
    if (!label || !text) return null;
    return { label, text, custom: isCustomOptionText(text) };
  }

  // A) / A. / A、...；（已验证 O1 形式在前，不会误入这里）
  match = LETTER_RE.exec(line);
  if (match) {
    const label = match[1];
    const text = match[2].trim();
    if (!label || !text) return null;
    return { label, text, custom: isCustomOptionText(text) };
  }

  // ① ... / ①、...
  match = CIRCLED_OPTION_RE.exec(line);
  if (match) {
    const label = match[1];
    const text = match[2].trim();
    if (!label || !text) return null;
    return { label, text, custom: isCustomOptionText(text) };
  }

  return null;
}

/**
 * 解析 <Options> 面板正文：逐行识别选项，忽略说明性文字和空行。
 * 面板是显式声明的选项区，因此只有 1 条也接受。
 */
function parseOptionsFromPanelBody(body) {
  const lines = String(body ?? '').replace(/\r\n?/g, '\n').split('\n');
  const options = [];
  for (const line of lines) {
    const parsed = parseOptionLine(line);
    if (parsed) options.push(parsed);
  }
  return options;
}

/**
 * 从正文末尾向上收集连续的选项行（允许中间夹空行）。
 * - 遇到空行继续向上；
 * - 遇到非选项正文行立即停止；
 * - 少于 2 条不认定；
 * - 超过 MAX_TRAILING_OPTIONS 条则整块放弃（removeFromLine = -1），不误删正文。
 */
function collectTrailingOptions(lines) {
  const collected = [];
  let firstOptionLine = -1;

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line.trim()) continue;

    const parsed = parseOptionLine(line);
    if (!parsed) break;

    collected.push(parsed);
    firstOptionLine = i;

    if (collected.length > MAX_TRAILING_OPTIONS) {
      return { options: [], removeFromLine: -1, overflow: true };
    }
  }

  if (collected.length < 2) {
    return { options: [], removeFromLine: -1, overflow: false };
  }

  collected.reverse(); // 恢复成正文中的从上到下顺序
  return { options: collected, removeFromLine: firstOptionLine, overflow: false };
}

function withOptionIds(options) {
  return options.map((option, index) => ({
    id: `opt-${index}`,
    label: option.label,
    text: option.text,
    custom: Boolean(option.custom),
  }));
}

/**
 * 从聊天内容中提取可点击选项，并返回清理后的展示正文。
 *
 * @param {string} text 展示正文（通常来自 extractPresetPanels().text，也兼容原始文本）
 * @param {Array<{tag?: string, title?: string, body?: string, partial?: boolean}>} panels
 *        extractPresetPanels 返回的面板数组
 * @returns {{ text: string, options: Array<{id: string, label: string, text: string, custom: boolean}>, consumeOptionsPanel: boolean }}
 */
export function extractChatOptions(text, panels = []) {
  const sourceText = String(text ?? '');
  const normalizedText = sourceText.replace(/\r\n?/g, '\n');
  const lines = normalizedText.split('\n');

  // 面板优先：只认 tag === 'options'（大小写不敏感），并通知调用方消费掉该面板，不再作为普通折叠面板显示。
  let optionsPanel = null;
  if (Array.isArray(panels)) {
    for (const panel of panels) {
      if (panel && String(panel.tag ?? '').toLowerCase() === 'options') {
        optionsPanel = panel;
      }
    }
  }
  const consumeOptionsPanel = Boolean(optionsPanel);
  const panelOptions = optionsPanel ? parseOptionsFromPanelBody(optionsPanel.body) : [];

  // 即使有面板，也顺便清理正文里重复输出的尾部选项，避免同一组选项出现两遍。
  const trailing = collectTrailingOptions(lines);

  // 面板解析出选项时以面板为准；面板为空或无法解析时回退到正文尾部选项。
  const chosenOptions = panelOptions.length > 0 ? panelOptions : trailing.options;
  const options = withOptionIds(chosenOptions);

  let cleanedText = normalizedText;
  if (trailing.removeFromLine >= 0) {
    // 保留问题行和前面的正文；选项前的空行会在 trimEnd 时一并清掉。
    cleanedText = lines.slice(0, trailing.removeFromLine).join('\n');
  }
  // 压缩末尾空白/空行；不触碰正文内部内容。
  cleanedText = cleanedText.trimEnd();

  return { text: cleanedText, options, consumeOptionsPanel };
}
