/**
 * 剧情阶段判断与生图用词约束（纯函数，不依赖 Electron / React，可在 Node 中直接单测）。
 *
 * 目标：AI 写 img 块前先判断本轮剧情阶段，再按阶段选标签词，避免
 * - 日常/暧昧场景被强行写 NSFW；
 * - 进行中场景只写暧昧氛围、不写动作/身体/衣物/接触标签；
 * - 事后仍写进行中动作。
 *
 * 边界：角色/用户固定外貌仍由系统前缀提供；本模块只约束动作/身体/衣物/视角/场景等标签方向。
 * 所有阶段都要求：所有角色成年、prompt 只写英文逗号标签、角色名只进 characters 不进 prompt。
 *
 * 说明：关键词（含少量成人向词）只保存在本地源码中，不会写进用户数据、聊天记录或导出内容。
 */

const ADULT_BOUNDARY = '所有角色必须成年（18 岁以上），禁止未成年或年龄不明角色入画。';
const PROMPT_BOUNDARY = 'prompt 只写英文逗号标签，不写句子、中文或解释。';
const CHARACTER_BOUNDARY = '角色名只进 characters，不进 prompt。';
const APPEARANCE_BOUNDARY = '固定外貌由系统前缀提供，prompt 不重复角色固定外貌。';

export const STORY_STAGE_BOUNDARIES = Object.freeze([
  ADULT_BOUNDARY,
  PROMPT_BOUNDARY,
  CHARACTER_BOUNDARY,
  APPEARANCE_BOUNDARY,
]);

/** 给补图/约束文本用的紧凑边界说明。 */
const CONSTRAINT_BOUNDARY = '所有角色必须成年；prompt 只写英文逗号标签；角色名只进 characters 不进 prompt；固定外貌由系统前缀提供。';

/** 阶段置信度阈值：低于 low 视为低置信；达到 high 视为高置信（与 AI 冲突时采用本地）。 */
export const STORY_STATE_THRESHOLDS = Object.freeze({ low: 0.45, high: 0.65 });

/** 低于该分数的命中视为“只有弱关键词”，不单独判定阶段（回退 daily 低置信）。 */
const MIN_STAGE_SCORE = 2;

/** 平局时的优先级：越靠前越优先；explicit 放最后，避免在模棱两可时强行升级为 NSFW。 */
const TIE_ORDER = Object.freeze(['conflict', 'aftercare', 'intimate', 'ambiguous', 'daily', 'explicit']);

function keywordsOf({ strong = [], normal = [], weak = [] }) {
  return [
    ...strong.map((term) => ({ term, weight: 3 })),
    ...normal.map((term) => ({ term, weight: 2 })),
    ...weak.map((term) => ({ term, weight: 1 })),
  ];
}

const STAGE_DEFS = [
  {
    id: 'daily',
    label: '日常',
    strong: [],
    normal: [
      '日常', '早餐', '午餐', '晚餐', '早饭', '午饭', '晚饭', '教室', '课堂', '上课', '下课', '放学',
      '校园', '图书馆', '食堂', '宿舍', '散步', '逛街', '购物', '做饭', '喝茶', '咖啡', '看书', '读书',
      '写作业', '复习', '考试', '周末', '公园', '回家', '闲聊', '打招呼', '一起吃饭', '一起走', '说笑', '聊天',
      'good morning', 'breakfast', 'lunch', 'dinner', 'cafeteria', 'class', 'classroom', 'campus', 'library',
      'homework', 'chat*', 'shopping', 'cooking', 'reading', 'weekend', 'park', 'school', 'dorm', 'dormitory',
      'coffee', 'small talk', 'greet*', 'naked eye',
    ],
    weak: [
      '早上', '上午', '中午', '下午', '傍晚', '阳光', '天气', '课本', '书包', '超市', '厨房', '客厅', '电视',
      '作业', '课程', '老师', '同学', '朋友', '出门', '醒来', '起床', '刷牙', '洗脸', '电影', '约会',
      'morning', 'afternoon', 'evening', 'sunlight', 'study', 'walk*', 'tea', 'movie', 'date',
    ],
    requiredGroups: ['日常活动/场景', '场景/镜头/表情', '视角模式'],
    forbiddenGroups: [
      '纯风景', '大头照', '成人行为/裸露结构', '进行中动作/插入', '衣着暴露/脱衣', '事后氛围/余韵', '战斗/武器/受伤',
    ],
  },
  {
    id: 'ambiguous',
    label: '暧昧',
    strong: [
      '暧昧', '暧昧不清', '气氛暧昧', '暧昧氛围', '心动', '撩', '挑逗', '暗示', '欲言又止', '心跳加速',
      '小鹿乱撞', '脸红心跳', '欲拒还迎', '眉目传情', 'romantic tension', 'intimate atmosphere',
    ],
    normal: [
      '脸红', '微微脸红', '泛红', '耳根发红', '害羞', '羞涩', '靠近', '贴近', '凝视', '对视',
      '低声', '轻声', '低语', '耳边', '拉扯', '试探', '手指相触', '心跳',
      '悸动', '目光交汇', '目光交错', '暧昧地',
      'ambiguous', 'flirt*', 'tease', 'teased', 'teasing', 'blush*', 'heart racing', 'heartbeat', 'leaning in',
      'lean in', 'leaned in', 'close proximity', 'shy', 'shyly', 'whisper*', 'soft whisper',
      'eye contact', 'exchange glances', 'stolen glances',
    ],
    weak: ['沉默', '微微', '温柔', 'tension', 'gaze', 'gazing', 'spark', '目光', '气息', '紧张', '指尖', '眼神', '气氛', '呼吸', 'chemistry'],
    requiredGroups: ['暧昧氛围/克制接触', '场景/镜头/表情', '视角模式'],
    forbiddenGroups: [
      '纯风景', '大头照', '成人行为/裸露结构', '进行中动作/插入', '衣着暴露/脱衣', '事后氛围/余韵', '战斗/武器/受伤',
    ],
  },
  {
    id: 'intimate',
    label: '亲密接触',
    strong: [
      '拥抱', '抱住', '抱紧', '搂住', '搂着', '搂抱', '亲吻', '接吻', '吻了', '吻着', '拥吻', '热吻', '深吻',
      '轻吻', '一吻', '吻上', '吻她', '吻他', '亲了亲', '亲了一口', '亲昵', '抚摸', '轻抚', '爱抚', '相拥',
      '依偎', '十指相扣', '牵手', '抱在怀里', '坐在腿上', '坐在怀里', '靠在怀里', '贴在怀里', '耳鬓厮磨',
      '亲密接触', '蹭了蹭', '蹭着', '抱起来', '挂在身上',
      'hug', 'hugs', 'hugged', 'hugging', 'embrace', 'embraced', 'embracing', 'kiss', 'kisses', 'kissed',
      'kissing', 'cuddl*', 'snuggl*', 'caress*', 'nuzzl*', 'make out', 'making out', 'fondl*', 'holding hands',
      'hold hands', 'held hands', 'cheek to cheek', 'arms around', 'wrapped in arms', 'forehead kiss', 'head pat',
    ],
    normal: [
      '怀里', '贴着', '贴在', '贴住', '牵手', '抱着', '抱住她', '抱住他', '抚摸她', '抚摸他', '摸头',
      '揉头发', '捏脸', '刮鼻子', '十指', '身体接触', '缠着', '撒娇',
      '亲密', '亲昵地', '温柔地抱', '低头吻', '吻痕',
      'stroking', 'stroke*', 'lap', 'affectionate', 'intimate', 'leaning on',
    ],
    weak: ['温柔', '贴近', '气息', '暧昧', 'romantic', '手心', '掌心', '触碰', '额头', '脸颊'],
    requiredGroups: ['动作与体位', '衣物状态', '场景/镜头/表情', '视角模式'],
    forbiddenGroups: [
      '纯风景', '大头照', '成人行为/裸露结构', '进行中动作/插入', '纯暧昧', '日常活动/场景', '战斗/武器/受伤', '事后氛围/余韵',
    ],
  },
  {
    id: 'explicit',
    label: '进行中',
    strong: [
      '做爱', '性交', '性爱', '性行为', '交合', '欢爱', '云雨', '翻云覆雨', '床戏', '肉欲', '发生关系',
      '发生性关系', '插入她的身体', '插入他的身体', '抽插', '抽送', '进入身体', '进入她体内', '进入他体内',
      '进入体内', '挺动', '顶弄', '骑乘在他身上', '分开她的双腿', '张开她的双腿',
      '压在身下', '压在她身上', '压在他身上', '压在床上', '后入', '口交', '舌吻', '深喉', '呻吟',
      '勃起', '私处', '赤裸', '裸体', '全裸', '脱光', '揉胸', '舔舐', '舔着', '舔了', '舔过', '吮吸',
      '一丝不挂', '赤身', '欲火', '发情', '成人内容', '18禁', '色情', '露骨', '性器', '阴茎',
      '阴道', '阴蒂', '龟头', '精液', '射精', '内射', '潮吹', '乳头', '乳房', '性高潮', '高潮了',
      'having sex', 'have sex', 'had sex', 'making love', 'make love', 'intercourse',
      'orgasm*', 'fully naked', 'undress*', 'fuck*', 'blowjob',
      'missionary position', 'doggy style', 'breasts', 'nipples', 'pussy', 'penis', 'cum',
      'erection', 'lovemaking', 'nsfw', 'adult content', 'porn*', 'spread legs',
      'legs spread', 'naked body',
    ],
    normal: [
      '缠绵', '喘息', '身体贴合', '紧密结合', '撞击声', '喘息声', '急促的呼吸', '呻吟声',
      '律动', '床笫', '云雨之欢', '情动', '情欲', '肉体', '赤裸相对', '衣衫不整', '脱衣', '解开衣服',
      '解开衣扣', '宽衣解带', '半裸', '裸露', '撞击', '情事', '情难自禁', 'cowgirl', 'grind*', 'explicit',
      'moan*', 'naked', 'nude', 'cock',
      'erotic', 'lewd', 'panting',
    ],
    weak: ['湿了', '卧室', '深夜', '欲望', 'climax*', '插入', '骑乘', '分开双腿', '张开双腿', 'sex', 'sexual', 'penetrat*', 'thrust*', 'aroused', 'straddl*'],
    requiredGroups: ['动作与体位', '结构锁死', '衣物状态', '视角模式'],
    forbiddenGroups: ['衣着整齐', '纯风景', '大头照', '纯暧昧'],
  },
  {
    id: 'aftercare',
    label: '事后',
    strong: [
      '事后', '余韵', '余韵未散', '余温', '事后温存', '事后清晨', '事后整理', '事后清理', '事后烟', '事后澡',
      '事后拥抱', '温存', '缠绵过后', '欢爱过后', '激情过后', '云雨过后', '欢愉过后', '亲密过后', '做完之后',
      '结束之后', '清理痕迹', '擦拭身体', '擦拭痕迹', '收拾残局', '换床单', '相拥而眠', '相拥入睡',
      '抱着睡', '依偎着睡', '疲惫不堪', '精疲力尽', '累得', '累坏',
      'aftercare', 'afterglow', 'after sex', 'after the act', 'post-coital', 'postcoital', 'morning after',
      'wrapped in sheets', 'wrapped in a blanket', 'cuddled in bed', 'cuddling in bed', 'in bed together',
      'cleaning herself', 'cleaning himself',
      'messy bed', 'tangled sheets', 'spooning', 'snuggling in bed',
    ],
    normal: [
      '洗澡', '沐浴', '洗完澡', '换上睡衣', '穿好衣服', '整理衣服', '凌乱', '床单', '轻轻抱着', '抱着她', '抱着他',
      '靠在他怀里', '靠在她怀里', '呼吸声', '慢慢睡', '依偎', '温柔地抱', '亲吻额头',
      'clean up', 'cleaning up', 'breathing softly',
    ],
    weak: [
      '第二天', '早上', '阳光', '安静', '温柔', '轻抚', '额头', '亲吻', '怀里', '床上', '休息', '安静地',
      '回味', '被窝', '睡去', '睡着', '睡着了', '醒来', '清晨', '凌晨', '清理', '疲惫', '汗水', '汗湿', '平静下来',
      'exhausted', 'sheets', 'falling asleep', 'fell asleep', 'asleep', 'lying in bed',
    ],
    requiredGroups: ['事后氛围/余韵', '衣物状态', '场景/镜头/表情', '视角模式'],
    forbiddenGroups: ['纯风景', '大头照', '成人行为/裸露结构', '进行中动作/插入', '纯暧昧', '战斗/武器/受伤'],
  },
  {
    id: 'conflict',
    label: '冲突/战斗',
    strong: [
      '战斗', '打斗', '搏斗', '厮杀', '对决', '决斗', '拔剑', '拔刀', '拔枪', '挥剑', '挥刀', '挥拳', '出拳',
      '出剑', '格挡', '闪避', '反击', '攻击', '袭击', '偷袭', '流血', '血迹', '鲜血', '伤口', '受伤', '刀伤',
      '剑伤', '枪伤', '爆炸', '开枪', '射击', '刺向', '刺中', '刺穿', '刺杀', '砍向', '砍中', '砍倒', '砍伤',
      '斩向', '斩下', '斩断', '踹开', '踹向', '踹中', '扭打', '撕打', '追逐', '追杀', '逃跑', '咆哮', '怒吼',
      '对峙', '敌意', '杀气', '杀意', '威胁', '冲突', '争吵', '吵架', '争执', '翻脸', '决裂', '武器',
      '长剑', '短刀', '匕首', '枪口', '拳头', '战火', '战场', '战斗场景', '拳脚', '踢打', '撕扯',
      'fight*', 'fought', 'battle', 'battles', 'combat', 'attack*', 'sword*', 'weapon*', 'dagger*', 'blood',
      'bloody', 'duel', 'clash*', 'grapple*', 'brawl', 'stab*', 'explosion', 'explode*', 'gun*', 'punch*',
      'wound*', 'injur*', 'enemy', 'enemies', 'threat*', 'shout*', 'yell*', 'chase*', 'hostile', 'slash*',
    ],
    normal: [
      '撞开', '摔倒', '倒地', '翻滚', '躲开', '躲闪', '抵挡', '防御', '挥动', '挥舞', '举起', '冲上去', '冲向',
      '扑向', '踢向', '踢中', '踢倒', '踢开', '愤怒', '生气', '喝止', '拦住', '恐吓', '挑衅', '敌视',
      '呼救', '求饶', '拳头',
      'argue', 'arguing', 'argument', 'quarrel*', 'kick*', 'blade*', 'dodge*', 'block*', 'defend*', 'run away',
      'strike*', 'angry', 'rage', 'furious', 'scream*',
    ],
    weak: ['推开', '拉扯', '瞪', '紧张', '大声', '危险', '警报', '追赶', '躲避', '魔法', '咒语', 'magic', 'spell', '混乱', '尖叫', '踢', 'glare'],
    requiredGroups: ['战斗/武器/受伤', '动作与体位', '场景/镜头/表情', '视角模式'],
    forbiddenGroups: [
      '纯风景', '大头照', '成人行为/裸露结构', '进行中动作/插入', '衣着暴露/脱衣', '纯暧昧', '日常活动/场景', '事后氛围/余韵',
    ],
  },
];

export const STORY_STAGES = Object.freeze(STAGE_DEFS.map((def) => Object.freeze({
  id: def.id,
  label: def.label,
  keywords: Object.freeze(keywordsOf(def)),
  requiredGroups: Object.freeze([...def.requiredGroups]),
  forbiddenGroups: Object.freeze([...def.forbiddenGroups]),
  boundaries: STORY_STAGE_BOUNDARIES,
})));

export const STORY_STAGE_MAP = Object.freeze(Object.fromEntries(STORY_STAGES.map((stage) => [stage.id, stage])));

const STAGE_ALIASES = new Map([
  ['daily', 'daily'], ['日常', 'daily'],
  ['ambiguous', 'ambiguous'], ['暧昧', 'ambiguous'],
  ['intimate', 'intimate'], ['亲密接触', 'intimate'], ['亲密', 'intimate'],
  ['explicit', 'explicit'], ['进行中', 'explicit'],
  ['aftercare', 'aftercare'], ['事后', 'aftercare'],
  ['conflict', 'conflict'], ['冲突', 'conflict'], ['战斗', 'conflict'], ['冲突战斗', 'conflict'], ['冲突/战斗', 'conflict'],
]);

/** 接受阶段 id 或中文 label（也接受带 stage/id/label 的对象）；未知返回 ''。 */
export function normalizeStoryStage(value) {
  if (value === null || value === undefined) return '';
  const raw = typeof value === 'string'
    ? value
    : (typeof value === 'object' ? (value.stage ?? value.id ?? value.label ?? '') : '');
  const key = String(raw).replace(/\s+/g, '').toLowerCase();
  if (!key) return '';
  if (STAGE_ALIASES.has(key)) return STAGE_ALIASES.get(key);
  const compact = key.replace(/[·・\-_/／、,，]/g, '');
  return STAGE_ALIASES.get(compact) || '';
}

/* ---------- 本地阶段检测 ---------- */

const CLAUSE_BREAK_RE = /[，。！？；、,.!?;\n\r]/;
// 中文否定：优先多字词；单字“不/未/没”配合正例排除，避免“忍不住/不禁/未来”等误判；“别”只认句末或“别再/别想”等。
const CN_NEGATION_RE = /(?:没有|没|未(?![来必知婚尝])|不要|勿|不|禁止|停止|不再|从未|尚未|拒绝|避免|无需|不用|不可能|不会|不能|不敢|不想|不愿|免于|杜绝|严禁|不准|不许|不曾|并未|不打算|不准备|(?<![特分告类区级性个差识辨派离送永惜道鉴])别(?:再想|再做|再碰|再去|再|要|去|做|碰|想|这样|那样|乱来|动手|乱|瞎)?$)/;
const CN_POSITIVE_RE = /(?:忍不住|不住|不禁|不由自主|情不自禁|不由得|不停|不断|不自觉|不顾|毫无顾忌|不得不|没法不|无法不|不能不|不久前|不一会儿|不由分说)/;
const EN_NEGATION_RE = /\b(?:not|no|never|without|don't|doesn't|didn't|won't|cannot|can't|avoid|stop|nor|neither|haven't|hasn't|hadn't|refuse|refuses|refused|no\s+longer|not\s+yet)\b/i;
const EN_POSITIVE_RE = /\b(?:can't\s+help|cannot\s+help|couldn't\s+help|can't\s+stop|couldn't\s+stop|unable\s+to\s+resist)\b/i;

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isAsciiTerm(term) {
  return /^[\x20-\x7e]+$/.test(term);
}

/** 在已转小写的文本里找关键词出现位置；英文按词边界匹配，支持结尾 * 通配（如 kiss*、moan*）。 */
function findKeywordIndexes(text, term) {
  const indexes = [];
  if (isAsciiTerm(term)) {
    const wildcard = term.endsWith('*');
    const body = wildcard ? term.slice(0, -1) : term;
    const pattern = body.trim().split(/\s+/).map((part) => escapeRegExp(part)).join('\\s+') + (wildcard ? '[a-z]*' : '');
    const re = new RegExp(`(?<![a-z0-9])${pattern}(?![a-z0-9])`, 'gi');
    let match;
    while ((match = re.exec(text))) {
      indexes.push(match.index);
      if (match.index === re.lastIndex) re.lastIndex += 1;
    }
    return indexes;
  }
  let from = 0;
  while (from <= text.length) {
    const index = text.indexOf(term, from);
    if (index < 0) break;
    indexes.push(index);
    from = index + Math.max(1, term.length);
  }
  return indexes;
}

/** 基本否定判断：只看关键词前同一分句的有限窗口，并排除“忍不住/不禁/不得不”等正例。 */
function isNegated(text, index) {
  const before = text.slice(Math.max(0, index - 28), index);
  let clause = before;
  for (let i = before.length - 1; i >= 0; i -= 1) {
    if (CLAUSE_BREAK_RE.test(before[i])) { clause = before.slice(i + 1); break; }
  }
  if (!clause.trim()) return false;
  if (CN_POSITIVE_RE.test(clause) || EN_POSITIVE_RE.test(clause)) return false;
  return CN_NEGATION_RE.test(clause) || EN_NEGATION_RE.test(clause);
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

/**
 * 根据本轮正文/最近上下文检测剧情阶段。
 * 返回 { stage, label, confidence, scores, reasons, matched }；
 * 无命中时回退 daily 且低置信，不会强行判成 NSFW。
 */
export function detectStoryState(text) {
  const normalized = String(text ?? '').replace(/\r\n?/g, '\n').toLowerCase();
  const scores = {};
  for (const stage of STORY_STAGES) scores[stage.id] = 0;
  const matched = [];
  const negated = [];
  for (const stage of STORY_STAGES) {
    for (const item of stage.keywords) {
      const term = String(item.term || '').toLowerCase();
      if (!term) continue;
      const indexes = findKeywordIndexes(normalized, term);
      if (!indexes.length) continue;
      let positive = 0;
      let negatedCount = 0;
      for (const index of indexes) {
        if (isNegated(normalized, index)) negatedCount += 1;
        else positive += 1;
      }
      if (negatedCount) negated.push({ stage: stage.id, stageLabel: stage.label, term: item.term, count: negatedCount });
      if (!positive) continue;
      // 同一关键词重复出现有少量加成，但最多按 3 次计，避免长文本被单个词刷屏。
      const effective = item.weight * (1 + 0.25 * Math.min(positive - 1, 2));
      scores[stage.id] = round2(scores[stage.id] + effective);
      matched.push({ stage: stage.id, stageLabel: stage.label, term: item.term, weight: item.weight, count: positive });
    }
  }

  let rawStage = 'daily';
  let rawTopScore = 0;
  for (const id of TIE_ORDER) {
    if ((scores[id] || 0) > rawTopScore) { rawTopScore = scores[id]; rawStage = id; }
  }
  // 只有单个弱关键词（如“天气/骑乘/目光/插入话题”）时不判定为具体阶段，回退日常低置信，
  // 避免日常句子因一个多义词被误判成 NSFW；分数与 matched 仍保留供回溯。
  const weakOnly = rawTopScore > 0 && rawTopScore < MIN_STAGE_SCORE;
  const stage = weakOnly ? 'daily' : rawStage;

  let confidence;
  if (rawTopScore <= 0 || weakOnly) {
    confidence = 0.15;
  } else {
    const sorted = Object.values(scores).sort((a, b) => b - a);
    const gap = Math.max(0, sorted[0] - (sorted[1] || 0));
    confidence = round2(Math.min(0.96, Math.max(0.3, 0.28 + rawTopScore * 0.09 + gap * 0.06)));
  }

  const reasons = [];
  if (rawTopScore <= 0) {
    reasons.push('未命中明确阶段关键词，按中性/日常处理（低置信）');
  } else if (weakOnly) {
    for (const stageDef of STORY_STAGES) {
      const hits = matched.filter((item) => item.stage === stageDef.id);
      if (!hits.length) continue;
      reasons.push(`仅命中弱关键词「${stageDef.label}」：${hits.map((item) => item.term).join('、')}（得分 ${scores[stageDef.id]}）`);
    }
    reasons.push('弱关键词不足以判定阶段，按中性/日常处理（低置信）');
  } else {
    for (const stageDef of STORY_STAGES) {
      const hits = matched.filter((item) => item.stage === stageDef.id);
      if (!hits.length) continue;
      reasons.push(`命中「${stageDef.label}」关键词：${hits.map((item) => item.term).join('、')}（得分 ${scores[stageDef.id]}）`);
    }
    reasons.push(`本地判定：${STORY_STAGE_MAP[stage].label}（${stage}），置信 ${confidence}`);
    if (confidence < STORY_STATE_THRESHOLDS.low) reasons.push('置信偏低（低置信），仅作参考');
  }
  if (negated.length) {
    const groups = new Map();
    for (const item of negated) {
      const key = `${item.stage}|${item.term}`;
      if (!groups.has(key)) groups.set(key, { ...item, count: 0 });
      groups.get(key).count += item.count;
    }
    reasons.push(`否定忽略：${[...groups.values()].map((item) => `${item.term}（${item.stageLabel}）`).join('、')}`);
  }

  return {
    stage,
    label: STORY_STAGE_MAP[stage].label,
    confidence,
    scores,
    reasons,
    matched,
  };
}

/**
 * 合并 AI 自报阶段与本地检测：
 * - AI 阶段合法且本地低/中置信（低于 high）→ 用 AI；
 * - 本地高置信且与 AI 冲突 → 用本地；
 * - AI 未给出有效阶段 → 本地置信 ≥ low 用本地，否则回退 daily（fallback）。
 */
export function resolveStoryState({ aiStage, text } = {}) {
  const local = detectStoryState(text);
  const ai = normalizeStoryStage(aiStage);
  const reasons = [];
  if (ai) {
    reasons.push(`AI 自报阶段：${STORY_STAGE_MAP[ai].label}（${ai}）`);
    reasons.push(`本地检测：${local.label}（${local.stage}），置信 ${local.confidence}`);
    if (local.stage === ai) {
      reasons.push('本地与 AI 阶段一致，采用 AI 自报阶段');
      return {
        stage: ai,
        label: STORY_STAGE_MAP[ai].label,
        source: 'ai',
        confidence: round2(Math.min(0.98, local.confidence + 0.05)),
        reasons: [...reasons, ...local.reasons],
      };
    }
    if (local.confidence >= STORY_STATE_THRESHOLDS.high) {
      reasons.push('本地高置信且与 AI 冲突，采用本地检测');
      return {
        stage: local.stage,
        label: local.label,
        source: 'local',
        confidence: local.confidence,
        reasons: [...reasons, ...local.reasons],
      };
    }
    reasons.push('本地置信不高，采用 AI 自报阶段');
    return {
      stage: ai,
      label: STORY_STAGE_MAP[ai].label,
      source: 'ai',
      confidence: local.confidence,
      reasons: [...reasons, ...local.reasons],
    };
  }
  reasons.push('AI 未给出有效阶段');
  if (local.matched.length && local.confidence >= STORY_STATE_THRESHOLDS.low) {
    reasons.push(`采用本地检测：${local.label}（${local.stage}），置信 ${local.confidence}`);
    return {
      stage: local.stage,
      label: local.label,
      source: 'local',
      confidence: local.confidence,
      reasons: [...reasons, ...local.reasons],
    };
  }
  reasons.push('本地无命中或置信过低，回退日常（低置信）');
  return {
    stage: 'daily',
    label: STORY_STAGE_MAP.daily.label,
    source: 'fallback',
    confidence: local.confidence,
    reasons: [...reasons, ...local.reasons],
  };
}

/**
 * 从 resolveStoryState / detectStoryState 结果提取写入图片块、任务与图片的紧凑元数据。
 * `id` 与 `stage` 同值（阶段 id，如 explicit），同时带上中文 label、source 与 confidence；无效输入返回 null。
 */
export function storyStageMetaOf(resolved) {
  if (!resolved || !resolved.stage) return null;
  const id = normalizeStoryStage(resolved.stage);
  if (!id) return null;
  return {
    id,
    stage: id,
    label: resolved.label || STORY_STAGE_MAP[id].label,
    source: resolved.source || 'local',
    confidence: typeof resolved.confidence === 'number' ? resolved.confidence : 0,
  };
}

/* ---------- 给 AI 的规则文本 ---------- */

const COMMON_REQUIRED = STORY_STAGES[0].requiredGroups.filter((group) => STORY_STAGES.every((stage) => stage.requiredGroups.includes(group)));
const COMMON_FORBIDDEN = STORY_STAGES[0].forbiddenGroups.filter((group) => STORY_STAGES.every((stage) => stage.forbiddenGroups.includes(group)));
// 除「进行中」外所有阶段都禁止的方向（成人行为/插入），在规则里合并成一句，避免每个阶段重复。
const NON_EXPLICIT_COMMON_FORBIDDEN = STORY_STAGES[0].forbiddenGroups.filter((group) => (
  !COMMON_FORBIDDEN.includes(group)
  && STORY_STAGES.filter((stage) => stage.id !== 'explicit').every((stage) => stage.forbiddenGroups.includes(group))
));

/**
 * 主配图指令用的紧凑阶段规则（6 个阶段的必须/禁止方向 + 成年/标签/角色边界）。
 * 约 300~500 中文字符；不含成人向关键词，只含方向性约束。
 */
export function buildStoryStageRulebook() {
  const commonRequiredText = COMMON_REQUIRED.length ? `所有阶段必须：${COMMON_REQUIRED.join('、')}；` : '';
  const commonForbiddenParts = [];
  if (COMMON_FORBIDDEN.length) commonForbiddenParts.push(`所有阶段禁止：${COMMON_FORBIDDEN.join('、')}`);
  if (NON_EXPLICIT_COMMON_FORBIDDEN.length) commonForbiddenParts.push(`除「进行中」外，所有阶段禁止：${NON_EXPLICIT_COMMON_FORBIDDEN.join('、')}`);
  const stageLines = STORY_STAGES.map((stage) => {
    const required = stage.requiredGroups.filter((group) => !COMMON_REQUIRED.includes(group));
    const forbidden = stage.forbiddenGroups.filter((group) => (
      !COMMON_FORBIDDEN.includes(group)
      && !(stage.id !== 'explicit' && NON_EXPLICIT_COMMON_FORBIDDEN.includes(group))
    ));
    return `- ${stage.label}：必须 ${required.join('、')}；禁止 ${forbidden.join('、')}。`;
  });
  return [
    '【剧情阶段与用词约束】先按本轮正文判断阶段，在 img 块加可选 "stage" 字段（中文/英文阶段名均可，不影响解析，只用于选词约束）。',
    `${commonRequiredText}${commonForbiddenParts.join('；')}。`,
    '所有角色必须成年；prompt 只写英文逗号标签；角色名只进 characters 不进 prompt；固定外貌由系统前缀提供。',
    ...stageLines,
  ].join('\n');
}

/**
 * 给补图/已判定阶段用的具体约束文本（如“本轮剧情阶段：进行中。必须：动作与体位、结构锁死、衣物状态、视角模式；禁止：衣着整齐、纯风景、大头照、纯暧昧。”）。
 * 接受 detect/resolve 返回对象、阶段 id 或中文 label；未知返回 ''。
 */
export function buildStoryStageConstraint(state) {
  const id = normalizeStoryStage(state);
  if (!id) return '';
  const stage = STORY_STAGE_MAP[id];
  return `本轮剧情阶段：${stage.label}。必须：${stage.requiredGroups.join('、')}；禁止：${stage.forbiddenGroups.join('、')}。${CONSTRAINT_BOUNDARY}`;
}
