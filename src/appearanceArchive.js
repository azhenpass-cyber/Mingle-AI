/**
 * 角色外观档案（Appearance Archive）——纯函数、可单测、不依赖 Electron / React。
 *
 * 设计目标（T34）：
 * - 从世界书 / 角色卡的 appearanceTags（旧 appearanceMoss 仅作回退）与用户外观标签生成“种子档案”；
 * - 每轮 AI 回复末尾输出 <appearance> 数据块（不是代码），由 parseAppearanceBlock 解析；
 * - 稳定特征（眼睛/脸型/头发/体型/特征）可沿用上一轮，衣服/配饰按剧情更新且不强制；
 * - 无衣物 / 裸体必须写「衣服：无」，由 normalizeClothing 归一为 'nude'，并在配图提示词里做后置清理；
 * - 档案按 persona 持久化（App 用 appearanceArchives[personaId] 保存），跨会话保留。
 *
 * 注意：档案字段值默认是简短英文标签（如 brown eyes / white shirt），便于直接进入生图 prompt；
 * 配饰里的眼镜、发饰、项链等仍允许保留，后置清理只删除衣物 / 鞋袜 / 内衣类标签。
 */

import { collectCharacterAppearances } from './imageAppearance.js';

const stamp = () => new Date().toISOString();
const cleanValue = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const trimPunct = (value) => cleanValue(value).replace(/^[\s,，;；、。]+|[\s,，;；、。]+$/g, '').trim();
const FIELD_VALUE_MAX = 240;

export const APPEARANCE_FIELD_DEFS = Object.freeze([
  Object.freeze({ key: 'eyes', label: '眼睛', stable: true }),
  Object.freeze({ key: 'face', label: '脸型', stable: true }),
  Object.freeze({ key: 'hair', label: '头发', stable: true }),
  Object.freeze({ key: 'body', label: '体型', stable: true }),
  Object.freeze({ key: 'clothing', label: '衣服', stable: false }),
  Object.freeze({ key: 'accessories', label: '配饰', stable: false }),
  Object.freeze({ key: 'marks', label: '特征', stable: true }),
]);

export const APPEARANCE_FIELDS = Object.freeze(APPEARANCE_FIELD_DEFS.map((item) => item.key));
export const APPEARANCE_FIELD_LABELS = Object.freeze(Object.fromEntries(APPEARANCE_FIELD_DEFS.map((item) => [item.key, item.label])));
export const APPEARANCE_STABLE_FIELDS = Object.freeze(APPEARANCE_FIELD_DEFS.filter((item) => item.stable).map((item) => item.key));
export const APPEARANCE_VARIABLE_FIELDS = Object.freeze(APPEARANCE_FIELD_DEFS.filter((item) => !item.stable).map((item) => item.key));

/** 无衣物统一内部值；显示时用「无衣物」。 */
export const APPEARANCE_NUDE = 'nude';
export const APPEARANCE_NUDE_LABEL = '无衣物';
export const APPEARANCE_NUDE_FORBID_LABEL = '无衣物（禁止加衣物）';

const USER_ALIASES = ['你', '用户', '主角'];

const FIELD_ALIASES = {
  eyes: ['眼睛', '眼', '瞳色', '眼眸', 'eyes', 'eye'],
  face: ['脸型', '脸', '面部', '脸型与肤色', '肤色', 'face'],
  hair: ['头发', '发型', '发色', 'hair', 'hairstyle'],
  body: ['体型', '身材', '体形', 'body', 'figure', 'build'],
  clothing: ['衣服', '服装', '衣着', '服饰', '穿着', 'clothing', 'clothes', 'outfit'],
  accessories: ['配饰', '饰品', '首饰', 'accessories', 'accessory'],
  marks: ['特征', '标记', '特殊标记', '印记', 'marks', 'mark', 'features'],
};
const FIELD_BY_TOKEN = new Map();
for (const [key, aliases] of Object.entries(FIELD_ALIASES)) {
  for (const alias of aliases) FIELD_BY_TOKEN.set(alias.toLowerCase(), key);
}
const NAME_KEYWORDS = new Set(['名字', '姓名', '角色', '角色名', 'name', 'character']);
// 常见非外观字段：避免「年龄：」这类空值行被误当成角色名标题。
const IGNORED_LABELS = new Set([
  '年龄', '身高', '体重', '性别', '身份', '职业', '性格', '表情', '动作', '场景', '时间', '地点', '关系', '心情', '状态',
  '备注', '其他', '其它', '简介', '说明', '外观', '声音', '语气', '习惯', '爱好', '弱点', '目标', '口头禅', '生日', '血型',
  '种族', '阵营', '能力', '技能', '武器', '背景', '经历', '称呼', '别名', '昵称',
  'age', 'height', 'weight', 'gender', 'sex', 'role', 'job', 'personality', 'expression', 'action', 'scene', 'time',
  'location', 'relationship', 'mood', 'status', 'note', 'notes', 'description', 'background', 'alias', 'nickname',
]);

function fieldKeyOf(token) {
  return FIELD_BY_TOKEN.get(cleanValue(token).toLowerCase()) || '';
}

/* ------------------------------------------------------------------ */
/* 无衣物归一化                                                         */
/* ------------------------------------------------------------------ */

const NUDE_EXACT = new Set([
  '无', '没有', '没穿', '未穿', '不穿', '光着', '光着身子', '光着身体', '裸体', '赤裸', '赤裸身体', '全裸', '一丝不挂',
  '无衣物', '没有衣物', '没有衣服', '没穿衣服', '未穿衣服', '不穿衣服', '未着衣物', '不着衣物', '未穿衣物', '无服装',
  'none', 'nude', 'naked', 'undressed', 'bare', 'no clothes', 'no clothing', 'without clothes', 'without clothing',
  'noclothes', 'noclothing', 'withoutclothes', 'withoutclothing',
]);
const NUDE_PHRASE_RE = /裸体|全裸|赤裸|一丝不挂|未穿衣服|不穿衣服|没穿衣服|无衣物|没有衣服|没有衣物|未着衣物/;

/**
 * 衣服值归一化：无衣物/裸体/未穿/none/nude 等统一为 'nude'；空值返回 ''；其他返回清理后的文本。
 * 不修改入参。
 */
export function normalizeClothing(value) {
  const raw = cleanValue(value);
  if (!raw) return '';
  const lower = raw.toLowerCase();
  const base = raw.replace(/[（(][^）)]*[）)]/g, ' ').trim();
  const compactBase = base.toLowerCase().replace(/[\s。.,，;；!！?？~～"'“”‘’()（）\[\]【】]/g, '');
  const compactRaw = lower.replace(/[\s。.,，;；!！?？~～"'“”‘’()（）\[\]【】]/g, '');
  if (NUDE_EXACT.has(lower) || NUDE_EXACT.has(compactRaw) || NUDE_EXACT.has(compactBase)) return APPEARANCE_NUDE;
  if (compactRaw.length <= 12 && NUDE_PHRASE_RE.test(raw)) return APPEARANCE_NUDE;
  return raw;
}

/* ------------------------------------------------------------------ */
/* 性别推断（内部元数据，供无衣物时补 nude female / nude male 标签）      */
/* ------------------------------------------------------------------ */

const FEMALE_RE = /\b(?:1girls?|girls?|female|females|women|woman|she|her|hers|lady|ladies|maid|princess|wife|mother|mom|sister|daughter|queen|witch|bride|schoolgirl|waitress|actress)\b|女|少女|女孩|女性|姑娘|小姐|姐姐|妹妹|妈妈|母亲|公主|女王|新娘/i;
const MALE_RE = /\b(?:1boys?|boys?|male|males|men|man|he|him|his|guy|guys|gentleman|prince|king|father|dad|brother|son|husband|schoolboy|waiter|actor)\b|男|少年|男孩|男性|先生|哥哥|弟弟|爸爸|父亲|王子|国王|新郎/i;

function normalizeGender(value) {
  const raw = cleanValue(value).toLowerCase();
  if (raw === 'female' || raw === 'f' || raw === '女' || raw === '女性') return 'female';
  if (raw === 'male' || raw === 'm' || raw === '男' || raw === '男性') return 'male';
  return '';
}

/** 从一段文字推断性别；同时出现男女线索且无 1girl/1boy 明确标签时返回 ''。 */
function inferGenderFromText(text) {
  const raw = String(text ?? '');
  const female = FEMALE_RE.test(raw);
  const male = MALE_RE.test(raw);
  if (!female && !male) return '';
  if (female && !male) return 'female';
  if (male && !female) return 'male';
  const hasGirlTag = /\b1girls?\b/i.test(raw);
  const hasBoyTag = /\b1boys?\b/i.test(raw);
  if (hasGirlTag && !hasBoyTag) return 'female';
  if (hasBoyTag && !hasGirlTag) return 'male';
  return '';
}

function fieldTextOf(entry) {
  return APPEARANCE_FIELDS.map((key) => cleanValue(entry?.[key])).filter(Boolean).join(', ');
}

/* ------------------------------------------------------------------ */
/* 从 appearanceTags / appearanceMoss 解析种子字段                       */
/* ------------------------------------------------------------------ */

const EYES_RE = /\b(?:eyes?|eyed|eyeballs?|irises?|iris|pupils?)\b|瞳|眼睛|眼眸/;
const HAIR_RE = /\b(?:hair|hairstyle|hairstyles|ponytail|ponytails|twin\s*tails?|twintails?|pigtails?|bangs?|fringe|braids?|braided|bun|buns|bob|hime\s*cut|ahoge|side\s*tails?|twin\s*braids?|updo|crew\s*cut|pixie\s*cut|dreadlocks?|curls?)\b|头发|发型|发色|马尾|双马尾|辫子|刘海/i;
const CLOTHING_CORE_NOUNS = 't-?shirts?|shirts?|blouses?|cardigans?|sweaters?|sweatshirts?|jumpers?|hoodies?|jackets?|coats?|overcoats?|raincoats?|blazers?|vests?|waistcoats?|suits?|tuxedos?|dress(?:es)?|sundress(?:es)?|nightdress(?:es)?|nightshirts?|skirts?|trousers?|pants?|sweatpants?|jeans|shorts|joggers?|leggings?|khakis?|slacks?|chinos?|culottes?|overalls|dungarees?|suspenders|jumpsuits?|rompers?|shoes?|boots?|sneakers?|trainers?|loafers?|slippers?|heels?|sandals?|flip-flops?|wellingtons?|socks?|stockings?|pantyhose|tights|thigh-highs?|knee-highs?|garters?|underwear|undergarments?|underpants|panties|panty|thongs?|g-strings?|boyshorts?|briefs|boxers?|bras?|lingerie|chemises?|negligees?|bloomers?|petticoats?|corsets?|bustiers?|bodices?|girdles?|camisoles?|bathrobes?|robes?|kimonos?|yukatas?|cheongsams?|qipaos?|hanfus?|sarongs?|saris?|gowns?|frocks?|smocks?|tunics?|ponchos?|shawls?|boleros?|capes?|cloaks?|parkas?|windbreakers?|anoraks?|pullovers?|turtlenecks?|pajamas?|pyjamas?|nightgowns?|uniforms?|costumes?|outfits?|clothes|clothing|swimsuits?|bikinis?|leotards?|bodysuits?|aprons?|necktie|bow\\s*ties?|bowties?|sleeves?|cuffs?|collars?|pinafores?|ties?';
const CLOTHING_NOUNS = `${CLOTHING_CORE_NOUNS}|服装|衣服|裙子|裤子|衬衫|外套|校服|内衣|袜子|鞋子`;
const CLOTHING_RE_SRC = `\\b(?:${CLOTHING_NOUNS})\\b`;
const CLOTHING_TEST_RE = new RegExp(CLOTHING_RE_SRC, 'i');
const CLOTHING_ITEM_RE = new RegExp(`\\b(?:${CLOTHING_CORE_NOUNS})\\b`, 'i');
const ACCESSORY_RE = /\b(?:glasses|eyeglasses|spectacles|sunglasses|eyewear|bows?|ribbons?|hairpins?|hair\s*clips?|hairclips?|hair\s*bands?|hairbands?|headbands?|headpieces?|earrings?|necklaces?|bracelets?|chokers?|pendants?|brooches?|tiaras?|crowns?|hats?|caps?|berets?|scarves|scarf|gloves?|mittens?|watches?|rings?|anklets?|hair\s*ornaments?|hair\s*accessor(?:y|ies))\b|眼镜|发饰|发夹|发带|蝴蝶结|丝带|耳环|项链|手链|手镯|项圈|帽子|围巾|手套/i;
const BODY_RE = /\b(?:tall|short|slender|slim|thin|petite|small|curvy|curvaceous|voluptuous|busty|large\s*breasts|big\s*breasts|soft\s*body|athletic|toned|muscular|fit|lean|plump|chubby|stocky|broad\s*shoulders|narrow\s*waist|wide\s*hips|hourglass|figure|build|physique|body|bust|chest|waist|hips|legs|thighs|skinny|well-built|broad|long)\b|体型|身材|娇小|高挑|纤细|丰满|曲线|健壮|肌肉/i;
const FACE_RE = /\b(?:face|facial|skin|complexion|jawline|cheekbones?|cheeks?|oval|round\s*face|heart-shaped|heart\s*shaped|square\s*face|sharp\s*features|soft\s*features|freckles?|pale\s*skin|fair\s*skin|tan\s*skin|dark\s*skin|olive\s*skin|porcelain)\b|脸型|脸|肤色|皮肤|鹅蛋脸|圆脸|瓜子脸|雀斑/i;
const MARKS_RE = /\b(?:marks?|moles?|tattoos?|scars?|birthmarks?|beauty\s*marks?|bandages?|piercings?)\b|特征|标记|痣|纹身|刺青|伤疤|疤痕|胎记|绷带|穿孔/i;

const BODY_GENDER_NOISE_RE = /\b(?:girls?|boys?|women|woman|men|man|females?|males?|ladies|lady|guys?|students?|teens?|teenagers?|person|people|with)\b/gi;

function splitTagFragments(raw) {
  return String(raw ?? '')
    .split(/[,\n;；、]+|\s+(?:with|and|wearing)\s+/i)
    .map((item) => trimPunct(item).replace(/^(?:a|an|the)\s+/i, ''))
    .map((item) => trimPunct(item))
    .filter(Boolean);
}

function classifyFragment(fragment) {
  const text = fragment;
  const scores = {
    eyes: EYES_RE.test(text) ? 3 : 0,
    hair: HAIR_RE.test(text) ? 2 : 0,
    clothing: CLOTHING_ITEM_RE.test(text) ? 2 : 0,
    accessories: ACCESSORY_RE.test(text) ? 2 : 0,
    body: BODY_RE.test(text) ? 2 : 0,
    face: FACE_RE.test(text) ? 2 : 0,
    marks: MARKS_RE.test(text) ? 2 : 0,
  };
  // 明确的衣服组合权重更高：bow tie 归衣服、ribbon/bow 归配饰。
  if (/\bbow\s*ties?\b|\bbowties?\b/i.test(text)) scores.clothing += 3;
  if (/\b(?:t-?shirts?|shirts?|blouses?|cardigans?|sweaters?|hoodies?|jackets?|coats?|dress(?:es)?|skirts?|trousers?|pants?|uniforms?)\b/i.test(text)) scores.clothing += 1;
  if (/\b(?:ribbons?|bows?|hairpins?|hair\s*clips?|hair\s*bands?|hairbands?)\b/i.test(text)) scores.accessories += 2;
  // 痣/纹身/伤疤等特征优先于“眼睛/脸型”里的位置词（如 mole under eye、scar on face）。
  if (/\b(?:moles?|tattoos?|scars?|birthmarks?|beauty\s*marks?|piercings?|bandages?)\b/i.test(text)) scores.marks += 2;
  if (/\b(?:1girls?|1boys?|male|female|20-year-old|18-year-old|student)\b/i.test(text)) {
    // 性别/年龄/人数标签不是外观字段
    return null;
  }
  const order = ['eyes', 'hair', 'clothing', 'accessories', 'body', 'face', 'marks'];
  let best = '';
  let bestScore = 0;
  for (const key of order) {
    if (scores[key] > bestScore) { best = key; bestScore = scores[key]; }
  }
  return best ? { key: best, score: bestScore } : null;
}

/**
 * 从 appearanceTags / appearanceMoss 文本解析外观字段。
 * 返回 { eyes, face, hair, body, clothing, accessories, marks, gender }；没有的字段为空串。
 * 仅用于种子解析；不会把旧标签直接拼进 prompt。
 */
export function parseAppearanceTags(raw) {
  const text = cleanValue(raw);
  const buckets = { eyes: [], face: [], hair: [], body: [], clothing: [], accessories: [], marks: [] };
  if (text) {
    for (const fragment of splitTagFragments(text)) {
      const hit = classifyFragment(fragment);
      if (!hit) continue;
      let value = fragment;
      if (hit.key === 'body') {
        const cleaned = trimPunct(fragment.replace(BODY_GENDER_NOISE_RE, ' '));
        if (cleaned) value = cleaned;
      }
      const list = buckets[hit.key];
      if (!list.some((item) => item.toLowerCase() === value.toLowerCase())) list.push(value);
    }
  }
  const out = {};
  for (const key of APPEARANCE_FIELDS) {
    const joined = trimPunct(buckets[key].join(', ')).slice(0, FIELD_VALUE_MAX);
    out[key] = key === 'clothing' ? normalizeClothing(joined) : joined;
  }
  out.gender = inferGenderFromText(text);
  return out;
}

/* ------------------------------------------------------------------ */
/* 档案归一化 / 种子                                                    */
/* ------------------------------------------------------------------ */

function emptyEntry(name, isUser = false) {
  return {
    name,
    isUser: Boolean(isUser),
    // T36：世界书要求男方 faceless male 时，只保留体型/衣服/配饰，不把眼睛/脸型/头发写进 prompt。
    faceless: false,
    eyes: '', face: '', hair: '', body: '', clothing: '', accessories: '', marks: '',
    gender: '',
    // 内部元数据：世界书关键词里的别名（如「书瑶」→「示例角色」），用于解析 characters / 外观块里的别名。
    aliases: [],
    source: 'worldbook',
    updatedAt: '',
  };
}

function uniqueNames(list) {
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const name = cleanValue(raw);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

/** 把任意来源的档案归一成标准结构；非法输入返回空档案。 */
export function normalizeAppearanceArchive(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const charsSrc = src.characters && typeof src.characters === 'object' && !Array.isArray(src.characters) ? src.characters : {};
  const characters = {};
  for (const [key, value] of Object.entries(charsSrc)) {
    if (!value || typeof value !== 'object') continue;
    const name = cleanValue(value.name) || cleanValue(key);
    if (!name) continue;
    const entry = emptyEntry(name, value.isUser === true);
    for (const field of APPEARANCE_FIELDS) {
      const rawValue = cleanValue(value[field]).slice(0, FIELD_VALUE_MAX);
      entry[field] = field === 'clothing' ? normalizeClothing(rawValue) : rawValue;
    }
    entry.gender = normalizeGender(value.gender) || inferGenderFromText(fieldTextOf(entry));
    entry.faceless = value.faceless === true;
    entry.aliases = uniqueNames(value.aliases);
    entry.source = value.source === 'ai' ? 'ai' : 'worldbook';
    entry.updatedAt = typeof value.updatedAt === 'string' ? value.updatedAt : '';
    characters[name] = entry;
  }
  const present = [];
  for (const rawName of Array.isArray(src.present) ? src.present : []) {
    const name = cleanValue(rawName);
    if (name && characters[name] && !present.includes(name)) present.push(name);
  }
  // T36：在场角色按会话保存，避免切换旧会话时串场。
  const presentBySession = {};
  const sessionsSrc = src.presentBySession && typeof src.presentBySession === 'object' && !Array.isArray(src.presentBySession)
    ? src.presentBySession
    : {};
  for (const [sessionId, rawNames] of Object.entries(sessionsSrc)) {
    const sid = cleanValue(sessionId);
    if (!sid) continue;
    const names = [];
    for (const rawName of Array.isArray(rawNames) ? rawNames : []) {
      const name = cleanValue(rawName);
      if (name && characters[name] && !names.includes(name)) names.push(name);
    }
    presentBySession[sid] = names;
  }
  return { characters, present, presentBySession, updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : '' };
}

function findEntryKey(characters, token) {
  const wanted = cleanValue(token);
  if (!wanted) return '';
  if (characters[wanted]) return wanted;
  const lower = wanted.toLowerCase();
  for (const key of Object.keys(characters)) {
    if (key.toLowerCase() === lower) return key;
  }
  for (const key of Object.keys(characters)) {
    const aliases = Array.isArray(characters[key]?.aliases) ? characters[key].aliases : [];
    if (aliases.some((alias) => cleanValue(alias).toLowerCase() === lower)) return key;
  }
  if (USER_ALIASES.includes(wanted)) {
    for (const key of Object.keys(characters)) {
      if (characters[key]?.isUser) return key;
    }
  }
  return '';
}

/**
 * 用当前角色卡/世界书外观 + 用户外观标签生成种子档案。
 * - 世界书 / 用户外观标签只在这里使用一次（后续以档案为准，不再直接拼 prompt）；
 * - 已有 existing 时保留已有字段（含 AI 更新过的字段），只补缺失字段；
 * - present 保留上一轮在场名单（用户改名时同步映射）。
 */
export function seedAppearanceArchive({ worldBooks, settings, existing } = {}) {
  const now = stamp();
  const base = existing && typeof existing === 'object' ? normalizeAppearanceArchive(existing) : { characters: {}, present: [], presentBySession: {}, updatedAt: '' };
  const characters = {};
  for (const [key, value] of Object.entries(base.characters)) characters[key] = { ...value };
  const appearances = collectCharacterAppearances(worldBooks, settings || {});
  // T36：世界书要求 faceless male 时，用户/男主标记无脸；外观档案仍记录，但生图不写脸/发/眼。
  const worldbookText = (Array.isArray(worldBooks) ? worldBooks : [])
    .filter((book) => book && book.enabled !== false)
    .flatMap((book) => (Array.isArray(book.entries) ? book.entries : Object.values(book.entries || {})))
    .map((entry) => String(entry?.content || ''))
    .join('\n');
  const worldbookFaceless = /faceless\s*male|无脸|不露脸/i.test(worldbookText);
  const userSeed = appearances.find((item) => item?.isUser) || null;
  const oldUserEntry = Object.values(base.characters).find((entry) => entry.isUser) || null;
  // 用户改名：把旧用户档案迁移到新名字，避免档案里出现两个“主角”。
  let renamedFrom = '';
  if (userSeed && oldUserEntry && oldUserEntry.name !== userSeed.name && !characters[userSeed.name]) {
    const nextName = cleanValue(userSeed.name) || '你';
    characters[nextName] = {
      ...oldUserEntry,
      name: nextName,
      isUser: true,
      aliases: uniqueNames([nextName, ...(Array.isArray(oldUserEntry.aliases) ? oldUserEntry.aliases : []), ...(Array.isArray(userSeed.aliases) ? userSeed.aliases : [])]),
    };
    if (oldUserEntry.name && characters[oldUserEntry.name]) {
      delete characters[oldUserEntry.name];
      renamedFrom = oldUserEntry.name;
    }
  }
  for (const item of appearances) {
    if (!item || typeof item !== 'object') continue;
    const name = cleanValue(item.name) || '角色';
    // 种子解析：优先 appearanceTags；旧 appearanceMoss 仅用于补全 tags 里缺失的字段（如体型/脸型），
    // 不会直接拼进生图 prompt。
    const parsedTags = parseAppearanceTags(item.tags || '');
    const parsedMoss = parseAppearanceTags(item.moss || '');
    const parsed = { ...parsedTags };
    for (const field of APPEARANCE_FIELDS) {
      if (!parsed[field] && parsedMoss[field]) parsed[field] = parsedMoss[field];
    }
    parsed.gender = parsedTags.gender || parsedMoss.gender || '';
    const rawTags = cleanValue(`${item.tags || ''}, ${item.moss || ''}`);
    const isUser = item.isUser === true;
    let key = findEntryKey(characters, name);
    if (!key) {
      const entry = emptyEntry(name, isUser);
      for (const field of APPEARANCE_FIELDS) entry[field] = parsed[field] || '';
      entry.gender = parsed.gender || inferGenderFromText(fieldTextOf(entry));
      entry.faceless = Boolean(isUser && worldbookFaceless);
      entry.aliases = uniqueNames([name, ...(Array.isArray(item.aliases) ? item.aliases : [])]);
      entry.source = 'worldbook';
      entry.updatedAt = now;
      characters[name] = entry;
      continue;
    }
    const entry = characters[key];
    let touched = false;
    for (const field of APPEARANCE_FIELDS) {
      if (cleanValue(entry[field]) || !parsed[field]) continue;
      entry[field] = parsed[field];
      touched = true;
    }
    if (!entry.gender) {
      const gender = parsed.gender || inferGenderFromText(fieldTextOf(entry));
      if (gender) { entry.gender = gender; touched = true; }
    }
    const nextAliases = uniqueNames([...(Array.isArray(entry.aliases) ? entry.aliases : []), ...(Array.isArray(item.aliases) ? item.aliases : [])]);
    if (nextAliases.length !== (Array.isArray(entry.aliases) ? entry.aliases.length : 0)) {
      entry.aliases = nextAliases;
      touched = true;
    }
    if (isUser && !entry.isUser) { entry.isUser = true; touched = true; }
    if (isUser && worldbookFaceless && entry.faceless !== true) { entry.faceless = true; touched = true; }
    if (touched) entry.updatedAt = now;
  }
  const present = [];
  for (const rawName of base.present || []) {
    const mapped = renamedFrom && rawName === renamedFrom ? cleanValue(userSeed?.name) || rawName : rawName;
    const key = findEntryKey(characters, mapped);
    if (key && !present.includes(key)) present.push(key);
  }
  const presentBySession = {};
  for (const [sid, rawNames] of Object.entries(base.presentBySession || {})) {
    const names = [];
    for (const rawName of Array.isArray(rawNames) ? rawNames : []) {
      const mapped = renamedFrom && rawName === renamedFrom ? cleanValue(userSeed?.name) || rawName : rawName;
      const key = findEntryKey(characters, mapped);
      if (key && !names.includes(key)) names.push(key);
    }
    presentBySession[sid] = names;
  }
  return { characters, present, presentBySession, updatedAt: now };
}

/* ------------------------------------------------------------------ */
/* <appearance> 数据块解析 / 去除                                       */
/* ------------------------------------------------------------------ */

const APPEARANCE_BLOCK_RE = /<appearance(?:\s[^>]*)?>([\s\S]*?)<\/appearance\s*>/gi;
const APPEARANCE_OPEN_RE = /<appearance(?:\s[^>]*)?>/i;
const APPEARANCE_OPEN_TAIL_RE = /<appearance(?:\s[^>]*)?>[\s\S]*$/i;

function cleanName(value) {
  return cleanValue(value).replace(/^[【\[（(]+|[】\]）)]+$/g, '').replace(/[:：]\s*$/, '').trim().slice(0, 40);
}

function splitPair(text) {
  const match = String(text ?? '').match(/^\s*([^:：=]+?)\s*[:：=]\s*(.*)$/);
  if (!match) return null;
  return { key: match[1].trim(), value: match[2].trim() };
}

function cleanFieldValue(key, value) {
  if (key === 'clothing') return normalizeClothing(value);
  return trimPunct(cleanValue(value)).slice(0, FIELD_VALUE_MAX);
}

const INLINE_FIELD_LABELS = '眼睛|眼|瞳色|眼眸|脸型|脸|面部|肤色|头发|发型|发色|体型|身材|体形|衣服|服装|衣着|服饰|穿着|配饰|饰品|首饰|特征|标记|特殊标记|印记|eyes?|face|hair|hairstyle|body|figure|build|clothing|clothes|outfit|accessories|accessory|marks?|features?';
// 单行格式：`|` 或 `;` 分隔；逗号只有在后面紧跟已知字段名时才作为分隔符（避免拆开 fair skin 这类值）。
const INLINE_FIELD_SPLIT_RE = new RegExp(`[|｜;；]|[,，](?=\\s*(?:${INLINE_FIELD_LABELS})\\s*[:：=])`, 'i');

function splitInlineFieldSegments(text) {
  return String(text ?? '').split(INLINE_FIELD_SPLIT_RE).map((part) => part.trim()).filter(Boolean);
}

function looksLikeInlineFields(value) {
  return splitInlineFieldSegments(value).some((part) => {
    const pair = splitPair(part);
    return Boolean(pair && fieldKeyOf(pair.key));
  });
}

/**
 * 解析回复末尾的 <appearance>...</appearance> 数据块（不是代码）。
 * 容错：中文/英文冒号与等号、全角/半角、字段省略、空值、`【名字】` / `名字：` 行、
 * 单行 `名字 | 眼睛=... | 衣服=...`、多角色、未知字段忽略。只解析数据，不执行任何内容。
 * 未闭合的块不解析（流式显示用 stripAppearanceBlock 去掉）。
 */
export function parseAppearanceBlock(text) {
  const source = String(text ?? '');
  const rest = stripAppearanceBlock(source);
  const entriesByKey = new Map();
  const order = [];
  let raw = '';
  const ensureEntry = (name) => {
    const key = name.toLowerCase();
    if (!entriesByKey.has(key)) {
      entriesByKey.set(key, { name, fields: {} });
      order.push(key);
    }
    return entriesByKey.get(key);
  };
  const setField = (name, key, value) => {
    if (!name || !key) return;
    const entry = ensureEntry(name);
    const cleaned = cleanFieldValue(key, value);
    if (!cleaned) return;
    entry.fields[key] = cleaned;
  };
  const applyFieldPairs = (name, text) => {
    for (const part of splitInlineFieldSegments(text)) {
      const pair = splitPair(part);
      if (!pair) continue;
      const key = fieldKeyOf(pair.key);
      if (key) setField(name, key, pair.value);
    }
  };
  const parseInner = (inner) => {
    let currentName = '';
    for (const rawLine of String(inner ?? '').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || /^```/.test(line)) continue;
      // 单行格式：名字 | 眼睛=... | 衣服=...
      if (/[|｜]/.test(line)) {
        const parts = line.split(/[|｜]/).map((part) => part.trim()).filter(Boolean);
        const firstPair = splitPair(parts[0]);
        if (parts.length >= 2 && (!firstPair || !fieldKeyOf(firstPair.key))) {
          const name = cleanName(parts[0]);
          if (name && !IGNORED_LABELS.has(name.toLowerCase())) {
            currentName = name;
            ensureEntry(name);
            applyFieldPairs(name, parts.slice(1).join(' | '));
            continue;
          }
        }
      }
      // 【名字】 / [名字] 标题（后面可跟同一行的字段）
      const bracket = line.match(/^[【\[]\s*([^】\]]+?)\s*[】\]]\s*(.*)$/);
      if (bracket) {
        const name = cleanName(bracket[1]);
        if (name) {
          currentName = name;
          ensureEntry(name);
          const tail = bracket[2].trim();
          if (tail) applyFieldPairs(name, tail);
        }
        continue;
      }
      const pair = splitPair(line);
      if (pair) {
        const key = fieldKeyOf(pair.key);
        if (key) {
          if (currentName) setField(currentName, key, pair.value);
          continue;
        }
        const lowerKey = pair.key.toLowerCase();
        if (NAME_KEYWORDS.has(lowerKey)) {
          const name = cleanName(pair.value);
          if (name) { currentName = name; ensureEntry(name); }
          continue;
        }
        if (IGNORED_LABELS.has(lowerKey)) continue;
        const nameCandidate = cleanName(pair.key);
        if (!nameCandidate || IGNORED_LABELS.has(nameCandidate.toLowerCase())) continue;
        const value = pair.value.trim();
        if (value && looksLikeInlineFields(value)) {
          currentName = nameCandidate;
          ensureEntry(nameCandidate);
          applyFieldPairs(nameCandidate, value);
          continue;
        }
        if (!value) {
          // 「示例角色：」视为角色名标题
          currentName = nameCandidate;
          ensureEntry(nameCandidate);
          continue;
        }
        // 未知字段（带值）：忽略
        continue;
      }
      // 没有冒号的单独一行：短名字标题（如「示例角色」）
      const bare = cleanName(line);
      if (bare && bare.length <= 24 && !/\s/.test(bare) && !IGNORED_LABELS.has(bare.toLowerCase()) && !CLOTHING_TEST_RE.test(bare) && !/^[<{[]/.test(bare)) {
        currentName = bare;
        ensureEntry(bare);
      }
    }
  };
  let match;
  APPEARANCE_BLOCK_RE.lastIndex = 0;
  const raws = [];
  while ((match = APPEARANCE_BLOCK_RE.exec(source))) {
    raws.push(match[1].trim());
    parseInner(match[1]);
  }
  if (!raws.length) return { entries: [], present: [], raw: '', rest };
  raw = raws.join('\n');
  const entries = order.map((key) => {
    const entry = entriesByKey.get(key);
    const out = { name: entry.name };
    for (const field of APPEARANCE_FIELDS) {
      if (entry.fields[field] !== undefined) out[field] = entry.fields[field];
    }
    return out;
  });
  return { entries, present: entries.map((entry) => entry.name), raw, rest };
}

/**
 * 去掉 <appearance>...</appearance> 数据块；未闭合时从 <appearance 到结尾全部去掉（流式显示用）。
 */
export function stripAppearanceBlock(text) {
  const source = String(text ?? '');
  if (!APPEARANCE_OPEN_RE.test(source)) return source.trim();
  let out = source.replace(APPEARANCE_BLOCK_RE, ' ');
  out = out.replace(APPEARANCE_OPEN_TAIL_RE, ' ');
  return out
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/* ------------------------------------------------------------------ */
/* 合并本轮更新                                                         */
/* ------------------------------------------------------------------ */

function buildNameResolver(archive, knownNames) {
  const map = new Map(); // lower token -> { canonical, isUser, aliases }
  const characters = archive?.characters || {};
  const add = (canonical, tokens, isUser = false, aliases = []) => {
    const name = cleanValue(canonical);
    if (!name) return;
    const normalizedAliases = uniqueNames([...(Array.isArray(aliases) ? aliases : []), ...tokens]);
    for (const token of tokens) {
      const key = cleanValue(token).toLowerCase();
      if (key && !map.has(key)) map.set(key, { canonical: name, isUser: Boolean(isUser), aliases: normalizedAliases });
    }
  };
  for (const [key, entry] of Object.entries(characters)) {
    add(key, [key, entry?.name, ...(Array.isArray(entry?.aliases) ? entry.aliases : []), ...(entry?.isUser ? USER_ALIASES : [])], entry?.isUser === true, entry?.aliases);
  }
  for (const item of Array.isArray(knownNames) ? knownNames : []) {
    if (typeof item === 'string') { add(item, [item]); continue; }
    if (!item || typeof item !== 'object' || !cleanValue(item.name)) continue;
    add(item.name, [item.name, ...(Array.isArray(item.aliases) ? item.aliases : []), ...(item.isUser ? USER_ALIASES : [])], item.isUser === true, item.aliases);
  }
  return map;
}

/**
 * 把本轮解析出的外观更新合并进档案：
 * - 只更新已知角色（archive.characters 或 knownNames；支持别名 / 用户别名）；
 * - 只覆盖本轮提供的非空字段；未提供的字段沿用上一轮；
 * - clothing 提供时 normalize；nude 会覆盖旧衣服并保持，省略时沿用（不会回退到更早的旧衣服）；
 * - present 只包含本轮 entries 中的已知角色（去重、保持顺序）；不在场角色保留档案但不出现在 present；
 * - 返回新档案，不修改入参。
 */
export function mergeAppearanceUpdate(archive, parsed, knownNames = [], options = {}) {
  const base = archive && typeof archive === 'object' ? normalizeAppearanceArchive(archive) : { characters: {}, present: [], presentBySession: {}, updatedAt: '' };
  const resolver = buildNameResolver(base, knownNames);
  const characters = {};
  for (const [key, value] of Object.entries(base.characters)) characters[key] = { ...value };
  const now = stamp();
  const entries = Array.isArray(parsed?.entries) ? parsed.entries : [];
  const present = [];
  for (const rawEntry of entries) {
    if (!rawEntry || typeof rawEntry !== 'object') continue;
    const rawName = cleanValue(rawEntry.name);
    if (!rawName) continue;
    const resolved = resolver.get(rawName.toLowerCase());
    if (!resolved) continue;
    const canonical = resolved.canonical;
    let existingKey = findEntryKey(characters, canonical);
    if (!existingKey && characters[canonical]) existingKey = canonical;
    const prev = existingKey ? characters[existingKey] : null;
    const entry = prev ? { ...prev } : emptyEntry(canonical, resolved.isUser);
    entry.name = prev?.name || canonical;
    entry.isUser = prev?.isUser ?? resolved.isUser;
    if (!prev) entry.aliases = uniqueNames([canonical, ...(Array.isArray(resolved.aliases) ? resolved.aliases : [])]);
    let touched = false;
    for (const field of APPEARANCE_FIELDS) {
      if (rawEntry[field] === undefined || rawEntry[field] === null) continue;
      const rawValue = cleanValue(rawEntry[field]);
      if (!rawValue) continue; // 空值视为未提供：沿用上一轮，不会把 nude 回退成旧衣服
      const value = cleanFieldValue(field, rawValue);
      if (!value) continue;
      if (entry[field] !== value) { entry[field] = value; touched = true; }
    }
    if (!entry.gender) {
      const gender = inferGenderFromText(fieldTextOf(entry));
      if (gender) entry.gender = gender;
    }
    entry.source = 'ai';
    entry.updatedAt = now;
    if (!touched && prev) entry.updatedAt = now;
    const finalKey = existingKey || canonical;
    characters[finalKey] = entry;
    if (!present.includes(finalKey)) present.push(finalKey);
  }
  const presentBySession = { ...(base.presentBySession || {}) };
  const sessionId = cleanValue(options?.sessionId);
  if (sessionId) presentBySession[sessionId] = [...present];
  return { ...base, characters, present, presentBySession, updatedAt: now };
}

/* ------------------------------------------------------------------ */
/* 供聊天 / 生图 / 底部小条使用的文本                                   */
/* ------------------------------------------------------------------ */

function selectEntriesForPrompt(archive, presentNames) {
  const characters = archive?.characters || {};
  const all = Object.values(characters).filter(Boolean);
  if (Array.isArray(presentNames) && presentNames.length) {
    const picked = [];
    for (const name of presentNames) {
      const key = findEntryKey(characters, name);
      if (key && characters[key] && !picked.includes(characters[key])) picked.push(characters[key]);
    }
    if (picked.length) return picked;
  }
  return all;
}

function selectEntriesForImage(archive, presentNames) {
  const characters = archive?.characters || {};
  if (Array.isArray(presentNames) && presentNames.length) {
    const picked = [];
    for (const name of presentNames) {
      const key = findEntryKey(characters, name);
      if (key && characters[key] && !picked.includes(characters[key])) picked.push(characters[key]);
    }
    if (picked.length) return picked;
  }
  const present = [];
  for (const name of Array.isArray(archive?.present) ? archive.present : []) {
    const key = findEntryKey(characters, name);
    if (key && characters[key] && !present.includes(characters[key])) present.push(characters[key]);
  }
  if (present.length) return present;
  return Object.values(characters).filter(Boolean);
}

function appearanceLineOf(entry, { nudeLabel = APPEARANCE_NUDE_LABEL, faceless = false } = {}) {
  const parts = [];
  const skipForFaceless = faceless ? new Set(['eyes', 'face', 'hair']) : null;
  for (const def of APPEARANCE_FIELD_DEFS) {
    if (skipForFaceless && skipForFaceless.has(def.key)) continue;
    if (def.key === 'clothing') {
      const value = entry.clothing === APPEARANCE_NUDE ? nudeLabel : cleanValue(entry.clothing);
      if (value) parts.push(`衣服 ${value}`);
      continue;
    }
    const value = cleanValue(entry[def.key]);
    if (value) parts.push(`${def.label} ${value}`);
  }
  return parts.join('；');
}

/**
 * 给聊天模型的固定系统块：说明每轮必须在回复末尾输出 <appearance> 块、只写在场角色、
 * 稳定字段可省略沿用、衣服按剧情不强制、无衣物必须写「衣服：无」且配图禁止衣物标签；
 * 并附当前档案摘要。没有档案时返回 ''（调用方不注入）。
 */
export function buildAppearancePromptBlock(archive, { presentNames } = {}) {
  const src = archive && typeof archive === 'object' ? archive : null;
  if (!src) return '';
  const entries = selectEntriesForPrompt(src, presentNames);
  if (!entries.length) return '';
  const summary = entries.map((entry) => {
    const line = appearanceLineOf(entry, { nudeLabel: APPEARANCE_NUDE_FORBID_LABEL });
    return `- ${entry.name}${entry.isUser ? '（用户/主角）' : ''}${entry.faceless ? '（无脸/faceless）' : ''}：${line || '暂无外观字段'}`;
  }).join('\n');
  return [
    '【角色外观档案（每轮回复必须更新）】',
    '每轮回复开头、`<Slate>` 之后、第一段正文/第一张 img 块之前，先放一个 <appearance> 数据块（放在开头是为了避免长回复被截断/过滤时丢失）；它不是代码，不要放进 ``` 代码围栏，也不要输出 HTML、脚本、界面或解释。只填字段，格式：',
    '<appearance>',
    '【角色名】',
    '眼睛：...',
    '脸型：...',
    '头发：...',
    '体型：...',
    '衣服：...',
    '配饰：',
    '特征：',
    '</appearance>',
    '规则：',
    '1. 只写本轮真正在场的角色；不在场角色不要写；角色名用【角色名】。',
    '2. 字段固定：眼睛、脸型、头发、体型、衣服、配饰、特征；未知或本轮的字段可以省略，省略即沿用档案里的上一轮值。',
    '3. 眼睛、脸型、头发、体型、特征为稳定特征，不必每轮重复写；衣服按剧情变化，不强制每轮更新；但换场景/地点/时间或新会话第一轮必须重新写当前衣服（包括「无」），不能沿用上一场景的服装。',
    '4. 无衣物/裸体剧情必须写「衣服：无」，不得给角色加衣服；配图 prompt 也不得出现任何衣物、鞋袜、内衣标签。',
    '5. faceless 角色（无脸，如世界书的 faceless male）保持无脸；配图 prompt 不写眼睛/脸型/头发/胡须/肤色，档案字段仍可照常记录。',
    '6. 字段值用简短英文标签（如 brown eyes、long dark hair、white shirt）；无配饰/无特征可留空。',
    '7. 本轮没有角色出场时输出空块 <appearance></appearance>；配图 characters 使用档案里的角色名。',
    '当前档案（沿用与更新时参考）：',
    summary,
  ].join('\n');
}

/**
 * 给配图 / 补图 / 改词重画指令的当前外观约束：只列当前在场或指定角色；
 * 衣服=nude 时明确禁止任何衣物/鞋袜/内衣标签；稳定特征按档案。
 * 没有档案或没有可用字段时返回 ''（保持旧行为兼容）。
 */
export function buildAppearanceImageConstraint(archive, { presentNames } = {}) {
  const src = archive && typeof archive === 'object' ? archive : null;
  if (!src) return '';
  const entries = selectEntriesForImage(src, presentNames).filter((entry) => appearanceLineOf(entry).length > 0);
  if (!entries.length) return '';
  const nudeNames = entries.filter((entry) => entry.clothing === APPEARANCE_NUDE).map((entry) => entry.name);
  const facelessNames = entries.filter((entry) => entry.faceless === true).map((entry) => entry.name);
  const lines = ['【角色外观档案约束（生图必须遵守）】'];
  for (const entry of entries) {
    lines.push(`- ${entry.name}${entry.isUser ? '（用户/主角）' : ''}${entry.faceless ? '（无脸/faceless）' : ''}：${appearanceLineOf(entry, { nudeLabel: '无衣物（禁止任何衣物/鞋袜/内衣标签）', faceless: entry.faceless === true })}`);
  }
  lines.push('- 只写当前在场角色；角色名只进 characters，不写进 prompt；prompt 必须写上述稳定特征（眼睛/脸型/头发/体型）与当前衣服/配饰。');
  if (facelessNames.length) {
    lines.push(`- 无脸角色：${facelessNames.join('、')}；保持 faceless male / 不露脸，prompt 不写这些角色的眼睛、脸型、头发、胡须、肤色；只写体型、衣服、配饰。`);
  }
  if (nudeNames.length) {
    lines.push(`- 当前无衣物角色：${nudeNames.join('、')}；禁止给这些角色添加任何衣物、鞋袜、内衣标签（shirt, blouse, cardigan, skirt, dress, trousers, pants, shorts, underwear, bra, panties, stockings, socks, shoes, uniform, nightgown 等），只保留 nude/naked/bare 等无衣物描述，不得给角色加衣服。`);
    if (nudeNames.length < entries.length) lines.push('- 其余穿衣角色按档案与剧情穿着，不要因为有无衣物角色就把所有角色都写成无衣物。');
  } else {
    lines.push('- 衣服按剧情更新，不强制与档案一致；可沿用档案当前衣服，也可按剧情换装。');
  }
  return lines.join('\n');
}

/* ------------------------------------------------------------------ */
/* 无衣物后置清理                                                       */
/* ------------------------------------------------------------------ */

const CLOTHING_MODIFIERS = 'wearing|dressed\\s+in|clad\\s+in|in|her|his|their|its|a|an|the|with|new|white|black|red|blue|green|yellow|pink|purple|orange|brown|grey|gray|beige|cream|navy|dark|light|pale|bright|deep|pastel|golden|silver|gold|long-sleeved|short-sleeved|sleeveless|strapless|backless|low-cut|off-shoulder|halter|long|short|pleated|ruffled|frilled|lace|lacy|knitted|knit|oversized|tight|fitted|loose|baggy|denim|leather|cotton|silk|satin|velvet|wool|wet|torn|ripped|unbuttoned|open|school|sailor|casual|formal|traditional|evening|wedding|summer|winter|autumn|spring|high-heeled|high|knee-high|thigh-high|knee|thigh|ankle|sheer|transparent|floral|striped|plaid|checkered|polka-dot|ribbed|cropped|high-waisted|collared|button-up|button-down|zip-up|lace-up';
const CLOTHING_REMOVE_NOUNS = CLOTHING_CORE_NOUNS;
const CLOTHING_REMOVE_RE = new RegExp(`(?:\\b(?:${CLOTHING_MODIFIERS})\\s+)*(?<!hair )(?<!ribbon )\\b(?:${CLOTHING_REMOVE_NOUNS})\\b`, 'gi');

function stripClothingTags(prompt) {
  const source = String(prompt ?? '');
  const probe = new RegExp(CLOTHING_REMOVE_RE.source, 'i');
  if (!probe.test(source)) return source;
  const removed = source.replace(CLOTHING_REMOVE_RE, ' ');
  const segments = removed
    .split(',')
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .map((part) => part
      .replace(/^(?:and|with|&)\s+/i, '')
      .replace(/\s+(?:and|with|&)$/i, '')
      .replace(/^[\s,;:，；：]+|[\s,;:，；：]+$/g, '')
      .trim())
    .filter(Boolean);
  return segments.join(', ');
}

function ensureNudeTags(prompt, tags) {
  let next = String(prompt ?? '');
  for (const tag of tags) {
    const tagRe = new RegExp(`\\b${tag.replace(/\s+/g, '\\s+')}\\b`, 'i');
    if (tagRe.test(next)) continue;
    if (/^nude (?:female|male)$/.test(tag) && /\bnude\b(?!\s+(?:female|male))/i.test(next)) {
      next = next.replace(/\bnude\b(?!\s+(?:female|male))/i, tag);
      continue;
    }
    if (tag === 'nude' && /\b(?:nude|naked|bare)\b/i.test(next)) continue;
    if (next) {
      // 保持世界书要求的第一标签 photorealistic；无衣物标签插在写实前缀之后。
      const lead = next.match(/^(photorealistic(?:\s*,\s*realistic photo)?(?:\s*,\s*real person)?(?:\s*,\s*natural skin texture)?)\s*,?\s*/i);
      next = lead
        ? `${lead[1]}, ${tag}, ${next.slice(lead[0].length)}`
        : `${tag}, ${next}`;
    } else {
      next = tag;
    }
  }
  return next;
}

/**
 * 无衣物后置清理（保守规则）：
 * - 只有本轮 block 涉及的角色在档案里“全部为 nude”时才删除 prompt 中的衣物/鞋袜/内衣标签；
 * - 混合 nude / 穿衣、或存在档案里查不到的角色时不全局删衣，交给 AI，避免把穿衣角色扒光；
 * - block.characters 为空时使用 archive.present；仍为空则不处理；
 * - 删除后保留 nude/naked/bare，并按档案性别（或 1girl/1boy / 文字推断）补 nude female / nude male；
 * - 返回 { prompt, changed, nudeNames }，不修改入参。
 */
export function enforceNudityInPrompt(prompt, characters, archive, options = {}) {
  const original = String(prompt ?? '');
  const untouched = { prompt: original, changed: false, nudeNames: [] };
  const src = archive && typeof archive === 'object' ? archive : null;
  if (!src || !original.trim()) return untouched;
  const charactersMap = src.characters || {};
  const rawTokens = (Array.isArray(characters) ? characters : (typeof characters === 'string' ? characters.split(/[，,、;；]/) : []))
    .map(cleanValue)
    .filter(Boolean);
  const hasPresentOverride = Array.isArray(options?.presentNames);
  const fallbackPresent = hasPresentOverride
    ? options.presentNames.map(cleanValue).filter(Boolean)
    : (Array.isArray(src.present) ? src.present.map(cleanValue).filter(Boolean) : []);
  const tokens = rawTokens.length ? rawTokens : fallbackPresent;
  if (!tokens.length) return untouched;
  const entries = [];
  let unknownCount = 0;
  for (const token of tokens) {
    const key = findEntryKey(charactersMap, token);
    if (!key) { unknownCount += 1; continue; }
    const entry = charactersMap[key];
    if (entry && !entries.includes(entry)) entries.push(entry);
  }
  if (!entries.length) return untouched;
  const nudeEntries = entries.filter((entry) => entry.clothing === APPEARANCE_NUDE);
  const nudeNames = nudeEntries.map((entry) => entry.name);
  // 保守规则：存在未解析角色或并非全部 nude → 不全局删衣
  if (unknownCount > 0 || nudeEntries.length !== entries.length) {
    return { prompt: original, changed: false, nudeNames };
  }
  let next = stripClothingTags(original);
  const entryGenders = new Set();
  for (const entry of entries) {
    const gender = normalizeGender(entry.gender) || inferGenderFromText(fieldTextOf(entry));
    if (gender) entryGenders.add(gender);
  }
  let genders = [...entryGenders];
  if (!genders.length) {
    const promptGender = inferGenderFromText(original);
    if (promptGender) genders = [promptGender];
  }
  const tags = genders.length ? genders.map((gender) => `nude ${gender}`) : ['nude'];
  next = ensureNudeTags(next, tags);
  const changed = next !== original;
  return { prompt: next, changed, nudeNames };
}

/* ------------------------------------------------------------------ */
/* 名称解析 / 底部小条摘要                                              */
/* ------------------------------------------------------------------ */

/**
 * 把一组角色名/别名解析为档案里的规范角色名（去重、保持顺序）。
 * tokens 为空时，fallbackPresent=true 才回退到 archive.present；不修改入参。
 */
export function resolveAppearanceNames(archive, tokens, { fallbackPresent = false } = {}) {
  const src = archive && typeof archive === 'object' ? archive : null;
  if (!src) return [];
  const characters = src.characters || {};
  const list = (Array.isArray(tokens) ? tokens : (typeof tokens === 'string' ? tokens.split(/[，,、;；|]/) : []))
    .map(cleanValue)
    .filter(Boolean);
  const rawList = list.length ? list : (fallbackPresent && Array.isArray(src.present) ? src.present : []);
  const out = [];
  for (const token of rawList) {
    const key = findEntryKey(characters, token);
    if (key && !out.includes(key)) out.push(key);
  }
  return out;
}

/**
 * 底部小条用的简洁摘要：只返回当前在场（或指定）角色，每个角色含 7 个字段与一行文本。
 * 衣服为 nude 时显示「无衣物」。没有在场角色时返回 []。
 * 返回：[{ name, isUser, nude, fields: [{ key, label, value, stable }], text }]
 */
export function appearanceSummary(archive, names) {
  const src = archive && typeof archive === 'object' ? archive : null;
  if (!src) return [];
  const characters = src.characters || {};
  const wanted = names === undefined || names === null
    ? (Array.isArray(src.present) ? src.present : [])
    : names;
  const resolved = resolveAppearanceNames(src, wanted, { fallbackPresent: false });
  const out = [];
  for (const key of resolved) {
    const entry = characters[key];
    if (!entry) continue;
    const fields = APPEARANCE_FIELD_DEFS.map((def) => {
      let value = cleanValue(entry[def.key]);
      if (def.key === 'clothing' && entry.clothing === APPEARANCE_NUDE) value = APPEARANCE_NUDE_LABEL;
      return { key: def.key, label: def.label, value, stable: def.stable };
    });
    const text = fields.filter((field) => field.value).map((field) => `${field.label} ${field.value}`).join(' · ');
    out.push({ name: entry.name || key, isUser: entry.isUser === true, nude: entry.clothing === APPEARANCE_NUDE, fields, text });
  }
  return out;
}
