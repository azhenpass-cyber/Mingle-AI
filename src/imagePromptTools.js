/* 生图提示词辅助工具：纯函数与常量，供 ImagePromptTools 组件和 App 复用。 */

export const CUSTOM_SNIPPET_GROUP = '自定义';
export const CUSTOM_SNIPPET_LIMIT = 50;

/** 片段分类（顺序即 UI 下拉顺序；custom 分类只展示自定义片段）。 */
export const PROMPT_SNIPPET_GROUPS = [
  { id: 'style', label: '画风' },
  { id: 'moss', label: 'Moss 自然语言' },
  { id: 'camera', label: '镜头' },
  { id: 'lighting', label: '光线' },
  { id: 'quality', label: '质量' },
  { id: 'atmosphere', label: '氛围材质' },
  { id: 'negative', label: '负面' },
  { id: 'custom', label: CUSTOM_SNIPPET_GROUP },
];

function builtInGroup(groupId, groupLabel, target, entries) {
  return entries.map(([suffix, text, label]) => ({
    id: `${groupId}-${suffix}`,
    label,
    text,
    target,
    group: groupLabel,
  }));
}

/** 内置片段：每项 { id, label, text, target, group }。 */
export const builtInPromptSnippets = [
  ...builtInGroup('style', '画风', 'positive', [
    ['photorealistic', 'photorealistic', '照片写实'],
    ['cinematic-film-still', 'cinematic film still', '电影剧照'],
    ['anime-illustration', 'anime illustration', '动漫插画'],
    ['oil-painting', 'oil painting', '油画'],
    ['watercolor', 'watercolor', '水彩'],
    ['3d-render', '3D render', '3D 渲染'],
  ]),
  ...builtInGroup('camera', '镜头', 'positive', [
    ['close-up-portrait', 'close-up portrait', '特写人像'],
    ['medium-shot', 'medium shot', '中景'],
    ['wide-shot', 'wide shot', '远景'],
    ['full-body', 'full body', '全身'],
    ['35mm-lens', '35mm lens', '35mm 镜头'],
    ['shallow-depth-of-field', 'shallow depth of field', '浅景深'],
  ]),
  ...builtInGroup('lighting', '光线', 'positive', [
    ['soft-natural-daylight', 'soft natural daylight', '柔和自然日光'],
    ['golden-hour', 'golden hour', '黄金时刻'],
    ['neon-lighting', 'neon lighting', '霓虹灯光'],
    ['dramatic-rim-light', 'dramatic rim light', '戏剧轮廓光'],
    ['overcast-soft-light', 'overcast soft light', '阴天柔光'],
  ]),
  ...builtInGroup('moss', 'Moss 自然语言', 'positive', [
    ['moss-window-light', 'soft natural window light from the left', '左侧自然窗光'],
    ['moss-candid', 'candid moment, natural expressions', '抓拍瞬间·自然表情'],
    ['moss-film', '35mm lens, shallow depth of field, fine film grain', '35mm 浅景深·胶片颗粒'],
    ['moss-low-angle', 'shot from a slightly low angle', '轻微仰拍'],
    ['moss-skin', 'clean composition, realistic skin texture', '干净构图·真实肤质'],
    ['moss-grading', 'cinematic color grading, gentle contrast', '电影调色·柔和对比'],
  ]),
  ...builtInGroup('quality', '质量', 'positive', [
    ['masterpiece', 'masterpiece', '杰作（老 SD 常用）'],
    ['best-quality', 'best quality', '最佳质量（老 SD 常用）'],
    ['highly-detailed', 'highly detailed', '高细节'],
    ['sharp-focus', 'sharp focus', '锐利对焦'],
    ['8k', '8k', '8K 画质（老 SD 常用）'],
  ]),
  ...builtInGroup('atmosphere', '氛围材质', 'positive', [
    ['cosy-atmosphere', 'cosy atmosphere', '温馨氛围'],
    ['moody-atmosphere', 'moody atmosphere', '情绪氛围'],
    ['wet-asphalt-reflections', 'wet asphalt reflections', '湿沥青反光'],
    ['detailed-fabric-texture', 'detailed fabric texture', '细腻织物纹理'],
  ]),
  ...builtInGroup('negative', '负面', 'negative', [
    ['worst-quality', 'worst quality', '最差质量'],
    ['low-quality', 'low quality', '低质量'],
    ['lowres', 'lowres', '低分辨率'],
    ['blurry', 'blurry', '模糊'],
    ['bad-anatomy', 'bad anatomy', '人体结构错误'],
    ['extra-fingers', 'extra fingers', '多余手指'],
    ['text', 'text', '文字'],
    ['watermark', 'watermark', '水印'],
    ['signature', 'signature', '签名'],
    ['jpeg-artifacts', 'jpeg artifacts', 'JPEG 压缩伪影'],
  ]),
];

export const DEFAULT_CUSTOM_SNIPPETS = [];

function fnv1a(value) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function makeCustomSnippetId(text, target, usedIds) {
  const base = `custom-${target === 'negative' ? 'neg' : 'pos'}-${fnv1a(`${target}\u0000${text.toLowerCase()}`)}`;
  let candidate = base;
  let suffix = 2;
  while (usedIds.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

function customSnippetKey(text, target) {
  return `${target}\u0000${text.replace(/\s+/g, ' ').toLowerCase()}`;
}

/**
 * 规范化自定义片段列表：去空、按「目标 + 文本」去重、最多 50 条。
 * 每项固定为 { id, label, text, target: 'positive' | 'negative', group: '自定义' }。
 */
export function normalizePromptSnippets(list) {
  const source = Array.isArray(list) ? list : [];
  const result = [];
  const seen = new Set();
  const usedIds = new Set();

  for (const raw of source) {
    if (result.length >= CUSTOM_SNIPPET_LIMIT) break;
    if (!raw || typeof raw !== 'object') continue;

    const text = String(raw.text ?? '').trim();
    if (!text) continue;

    const target = raw.target === 'negative' ? 'negative' : 'positive';
    const key = customSnippetKey(text, target);
    if (seen.has(key)) continue;
    seen.add(key);

    const label = String(raw.label ?? '').trim() || text;
    let id = String(raw.id ?? '').trim();
    if (!id || usedIds.has(id)) id = makeCustomSnippetId(text, target, usedIds);
    usedIds.add(id);

    result.push({ id, label, text, target, group: CUSTOM_SNIPPET_GROUP });
  }

  return result;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 判断 prompt 中是否已有完整片段：忽略大小写与空白差异，并要求词边界，
 * 避免把 "texture" 里的 "text" 或 "18k" 里的 "8k" 误判为已包含。
 */
function includesPromptFragment(promptText, fragmentText) {
  const tokens = fragmentText.trim().split(/\s+/).filter(Boolean).map(escapeRegExp);
  if (!tokens.length) return false;
  const pattern = tokens.join('\\s+');
  const startIsWord = /^[\p{L}\p{N}_]/u.test(fragmentText);
  const endIsWord = /[\p{L}\p{N}_]$/u.test(fragmentText);
  const leftBoundary = startIsWord ? '(?:^|[^\\p{L}\\p{N}_])' : '';
  const rightBoundary = endIsWord ? '(?![\\p{L}\\p{N}_])' : '';
  return new RegExp(`${leftBoundary}${pattern}${rightBoundary}`, 'iu').test(promptText);
}

// 仅清理行尾的水平空白和分隔符；不能用 \s，否则会把行尾换行一并吃掉。
const TRAILING_SEPARATOR_PATTERN = /(?:[^\S\r\n]|[,\uFF0C\u3001;\uFF1B])+$/u;

/**
 * 在提示词末尾追加片段。
 * - current 为空（含纯空白）时直接返回 fragment；
 * - 已包含相同片段（忽略大小写和空白差异）时原样返回 current；
 * - 自动清理末尾多余的分隔符/空格，再按 separator 连接；
 * - 保留原文换行；若原文以换行结尾，直接在新行续写片段。
 */
export function insertPromptFragment(current, fragment, { separator = ', ' } = {}) {
  const base = current == null ? '' : String(current);
  const piece = fragment == null ? '' : String(fragment).trim();
  if (!piece) return base;
  if (!base.trim()) return piece;
  if (includesPromptFragment(base, piece)) return base;

  const sep = separator == null ? ', ' : String(separator);
  const sepCore = sep.trim();
  const sepTrail = sep.slice(sep.trimEnd().length);

  const trailingWhitespace = base.match(/\s+$/u);
  const trailing = trailingWhitespace ? trailingWhitespace[0] : '';
  if (/[\r\n]/.test(trailing)) return `${base}${piece}`;

  const head = trailing ? base.slice(0, base.length - trailing.length) : base;

  if (TRAILING_SEPARATOR_PATTERN.test(head)) {
    const cleaned = head.replace(TRAILING_SEPARATOR_PATTERN, '');
    return cleaned.trim() ? `${cleaned}${sep}${piece}` : piece;
  }

  if (sepCore && head.endsWith(sepCore)) {
    return `${head}${sepTrail}${piece}`;
  }

  return `${head}${sep}${piece}`;
}

export const AI_PROMPT_ACTIONS = [
  { id: 'polish_en', label: '润色英文' },
  { id: 'shorten', label: '缩短' },
  { id: 'expand', label: '扩写' },
  { id: 'rewrite', label: '重写' },
];

const AI_PROMPT_BASE_INSTRUCTION = [
  '你是专业的 AI 绘画提示词编辑。请把用户给出的画面描述改写为适合生图模型的英文提示词。',
  '只输出改写后的英文生图提示词：不要解释、不要标题、不要编号、不要引号、不要前缀、不要 Markdown 代码块，也不要输出中文说明；最终只输出一行英文提示词。',
  '保留原描述中的主体、人物数量、外貌、服装、场景、构图与核心意图，不要添加与原意冲突的内容；多个画面要素用英文逗号分隔。',
  '若原文包含 {{char}}、{{user}}、{{appearance:角色名}} 等 {{...}} 占位符，请原样保留，不要替换或删除；不要编造新的占位符。',
  '如果原提示词已经是标签风格（逗号分隔），保持标签风格；如果是自然语言，保持自然语言；不要强行改写画风或添加与当前工作流冲突的风格词。',
].join('\n');

const AI_PROMPT_MODE_RULES = {
  polish_en: '当前任务：润色英文。把原提示词润色为更自然、准确、地道的英文生图提示词，修正语法、拼写和语序，替换重复或含糊的用词；在不改变原意的前提下让表达更清晰、更有画面感，信息量与原文大致相当，不要大幅扩写或删减。',
  shorten: '当前任务：缩短。把原提示词压缩为更精炼的英文生图提示词，保留主体、关键外观、场景、构图、风格以及最重要的光线和氛围，删除重复、空泛和次要修饰，尽量控制在 50 个英文单词以内。',
  expand: '当前任务：扩写。在保留原意的前提下，把原提示词扩写为更完整、更有画面感的英文生图提示词，补充合理的光线、镜头、色彩、材质、背景与氛围细节；不要改变核心主体、人物数量和构图意图，不要堆砌互相矛盾的描述。',
  rewrite: '当前任务：重写。在保留核心主体、人物数量、场景和构图意图的前提下，重新组织表达，把原提示词改写为更清晰、更有画面感、更适合生图模型的英文提示词；可以调整句式、语序和用词，并补充恰当的光线、镜头、材质与氛围细节，但不能偏离原意。',
};

/** 返回供对话模型使用的 system 指令；未知 mode 按 rewrite 处理。 */
export function aiPromptInstruction(mode) {
  const key = typeof mode === 'string' ? mode.trim() : '';
  const rule = AI_PROMPT_MODE_RULES[key] || AI_PROMPT_MODE_RULES.rewrite;
  return `${AI_PROMPT_BASE_INSTRUCTION}\n${rule}`;
}
