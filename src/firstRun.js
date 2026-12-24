import { CHARACTER_COLORS, createPersona } from './characters.js';
import { normalizeProviderBaseUrl } from './providerUrl.js';

/**
 * T37 首启「三步开始聊天」向导的纯逻辑模块（不依赖 React / DOM / Electron）。
 * 包含：推荐接口与默认值、无 API Key 校验、中文错误映射、步骤状态机、
 * 内置示例角色（本地生成，不读取仓库 samples/，发布包同样可用）与快速新建角色。
 */

export const FIRST_RUN_STEPS = [
  { key: 'connect', step: 1, title: '连接聊天模型', hint: '选择你已有账号或本机运行的聊天接口' },
  { key: 'character', step: 2, title: '选择一个角色', hint: '用示例角色、导入角色卡，或快速新建一个' },
  { key: 'first-message', step: 3, title: '第一句话', hint: '进入新会话，发出第一条消息' },
];
export const FIRST_RUN_MAX_STEP = 3;

export function normalizeFirstRunStep(value) {
  const number = Math.round(Number(value) || 1);
  return Math.min(FIRST_RUN_MAX_STEP, Math.max(1, number));
}

/** 步骤指示条状态：done / active / upcoming。 */
export function firstRunStepStates(currentStep = 1, completed = false) {
  const current = normalizeFirstRunStep(currentStep);
  return FIRST_RUN_STEPS.map((item) => ({
    ...item,
    state: completed || item.step < current ? 'done' : item.step === current ? 'active' : 'upcoming',
  }));
}

/** 首启是否需要展示向导：只有未完成过、且没有任何聊天接口时才展示；跳过写入 firstRunDone 不代表已配置接口。 */
export function needsFirstRunSetup(settings, providers) {
  if (settings?.firstRunDone === true) return false;
  const list = Array.isArray(providers) ? providers : [];
  return !list.some((item) => item && item.type === 'chat');
}

/**
 * 推荐的低门槛聊天接口（只展示常用 3 个 + Ollama 本地；其他接口在高级字段或完整设置里配置）。
 * 不内置任何 key 或额度，keyUrl 仅用于帮助用户自行去服务商申请。
 */
export const FIRST_RUN_PROVIDER_PRESETS = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    badge: 'OpenAI 兼容 · 国内直连',
    description: '注册后在控制台创建 API Key，按量计费，适合日常聊天。',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    provider: {
      name: 'DeepSeek',
      kind: 'openai',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      chatPath: '/v1/chat/completions',
    },
  },
  {
    id: 'bailian',
    label: '阿里百炼',
    badge: 'OpenAI 兼容 · 通义千问',
    description: '使用阿里云百炼 API Key，模型可换成 qwen-plus / qwen-turbo 等。',
    keyUrl: 'https://bailian.console.aliyun.com/',
    provider: {
      name: '阿里百炼',
      kind: 'openai',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      model: 'qwen-plus',
      chatPath: '/v1/chat/completions',
    },
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    badge: 'Google AI Studio',
    description: '在 Google AI Studio 创建 API Key；需要能访问 Google 的网络环境。',
    keyUrl: 'https://aistudio.google.com/apikey',
    provider: {
      name: 'Google Gemini',
      kind: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com',
      model: 'gemini-2.0-flash',
      chatPath: '',
    },
  },
  {
    id: 'ollama',
    label: 'Ollama 本地',
    badge: '本机运行 · 无需 Key',
    local: true,
    description: '先在本机启动 Ollama 并拉取模型（如 qwen2.5:7b），完全在本地运行。',
    provider: {
      name: 'Ollama 本地',
      kind: 'ollama',
      baseUrl: 'http://localhost:11434',
      model: 'qwen2.5:7b',
      chatPath: '/api/chat',
    },
  },
];
export const FIRST_RUN_DEFAULT_PRESET_ID = 'deepseek';

export function getFirstRunProviderPreset(presetId) {
  return FIRST_RUN_PROVIDER_PRESETS.find((item) => item.id === presetId) || FIRST_RUN_PROVIDER_PRESETS[0];
}

export function isLocalFirstRunKind(kind) {
  return String(kind || '').toLowerCase() === 'ollama';
}

export function firstRunProviderId() {
  return globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `fr-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/** 按推荐接口生成表单草稿；切换推荐接口时保留已有 id，避免重复创建接口。 */
export function buildProviderDraft(presetId = FIRST_RUN_DEFAULT_PRESET_ID, existingId = '') {
  const preset = getFirstRunProviderPreset(presetId);
  return {
    id: existingId || firstRunProviderId(),
    type: 'chat',
    kind: preset.provider.kind,
    name: preset.provider.name,
    baseUrl: preset.provider.baseUrl,
    model: preset.provider.model,
    chatPath: preset.provider.chatPath || '',
    apiKey: '',
    presetId: preset.id,
  };
}

/** 去掉表单草稿里的 UI 字段，生成可保存 / 可测试的聊天接口对象。 */
export function buildProviderPayload(draft = {}) {
  const kind = String(draft.kind || 'openai');
  return {
    id: String(draft.id || firstRunProviderId()),
    type: 'chat',
    kind,
    name: String(draft.name || '').trim() || '聊天接口',
    baseUrl: normalizeProviderBaseUrl(draft.baseUrl, kind),
    model: String(draft.model || '').trim(),
    chatPath: String(draft.chatPath || '').trim(),
    apiKey: String(draft.apiKey || '').trim(),
  };
}

function isValidHttpUrl(raw, kind) {
  const value = normalizeProviderBaseUrl(raw, kind);
  if (!value) return false;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && Boolean(url.hostname);
  } catch {
    return false;
  }
}

/** 校验连接表单：在线接口必须有 API Key；Ollama 本地不需要 Key。返回缺失项列表。 */
export function validateFirstRunProvider(draft = {}) {
  const kind = String(draft.kind || 'openai');
  const issues = [];
  if (!String(draft.baseUrl || '').trim()) issues.push('接口地址');
  else if (!isValidHttpUrl(draft.baseUrl, kind)) issues.push('接口地址需以 http:// 或 https:// 开头');
  if (!String(draft.model || '').trim()) issues.push('模型名称');
  if (!isLocalFirstRunKind(kind) && !String(draft.apiKey || '').trim()) issues.push('API 密钥');
  return issues;
}

/** 是否可以点击「测试连接」：返回 ok 与中文原因，供按钮禁用和无 Key 引导使用。 */
export function canTestProvider(draft = {}) {
  const issues = validateFirstRunProvider(draft);
  const reasons = [...issues];
  if (!isLocalFirstRunKind(draft.kind) && issues.includes('API 密钥')) reasons.push('没有 API Key？点开下方说明查看如何自行申请');
  return {
    ok: issues.length === 0,
    issues,
    reason: reasons.length ? `请先填写：${reasons.join('；')}` : '',
  };
}

export function cleanProviderError(raw) {
  let message = String(raw?.message || raw || '').trim();
  if (!message) return '';
  message = message.replace(/^Error invoking remote method '[^']+':\s*/i, '').replace(/^Error:\s*/i, '');
  return message;
}

/**
 * 把接口测试错误映射为中文说明：401/403/404/429/402、连接拒绝、超时、网络失败。
 * 上游原文仍保留在末尾以外的兜底分支，避免未知错误被吞掉。
 */
export function friendlyProviderTestError(raw) {
  const text = cleanProviderError(raw);
  if (!text) return '测试失败，请检查接口地址、密钥与模型设置。';
  const has = (pattern) => pattern.test(text);
  if (has(/(?:^|\D)401(?:\D|$)|unauthorized|invalid[_\s-]*api[_\s-]*key|incorrect api key|api[_\s-]*key.*(?:not valid|invalid)|authentication/i)) {
    return '密钥无效或未填写（401）：请检查 API Key 是否完整、是否多复制了空格，或是否已经过期/被删除。';
  }
  if (has(/(?:^|\D)403(?:\D|$)|forbidden|permission denied|not allowed/i)) {
    return '无权限（403）：当前密钥或账号没有访问该接口/模型的权限，请检查模型是否已开通。';
  }
  if (has(/(?:^|\D)429(?:\D|$)|too many requests|rate[_\s-]*limit|请求过于频繁/i)) {
    return '额度不足或触发限流（429）：请检查账号余额/额度，稍等片刻再试，或更换模型/接口。';
  }
  if (has(/(?:^|\D)402(?:\D|$)|insufficient[_\s-]*balance|余额不足/i)) {
    return '额度不足（402）：请检查账号余额或额度是否充足。';
  }
  if (has(/(?:^|\D)404(?:\D|$)|not found|does not exist|model.*not.*found|unknown model/i)) {
    return '模型或地址不存在（404）：请检查模型名称与接口地址是否正确，或确认服务商支持该请求路径。';
  }
  if (has(/ECONNREFUSED|连接被拒绝|无法连接服务/i)) {
    return '无法连接接口（连接被拒绝）：本地 Ollama 请确认已启动；在线接口请检查地址与网络。';
  }
  if (has(/timeout|超时|timed out|abort/i)) {
    return '请求超时：请检查网络或接口是否可用后重试。';
  }
  if (has(/ENOTFOUND|getaddrinfo|failed to fetch|network error/i)) {
    return '网络连接失败：请检查接口地址、网络或代理设置。';
  }
  if (has(/invalid url|must use http|https/i)) {
    return '接口地址无效：请填写 http:// 或 https:// 开头的完整地址。';
  }
  return text;
}

/** 新建角色表单默认值。 */
export function createNewCharacterDraft(overrides = {}) {
  return {
    name: '',
    description: '',
    speakingStyle: '',
    systemPrompt: '',
    greeting: '',
    category: '',
    color: '',
    ...overrides,
  };
}

export function createFirstRunFlow(overrides = {}) {
  const presetId = overrides.presetId || FIRST_RUN_DEFAULT_PRESET_ID;
  return {
    step: 1,
    providerPresetId: presetId,
    providerDraft: buildProviderDraft(presetId),
    testStatus: 'idle', // idle | testing | passed | failed
    testMessage: '',
    advancedOpen: false,
    characterTab: 'sample', // sample | import | new
    selectedCharacter: null, // { type: 'sample', key } | { type: 'existing', id }
    importedReady: false,
    newCharacter: createNewCharacterDraft(),
    newAdvancedOpen: false,
    enteredChat: false,
    completed: false,
    actionError: '',
    ...overrides,
  };
}

/** 第 1 步能否进入第 2 步：必须测试通过且当前表单仍然有效（改过字段会重置测试状态）。 */
export function canAdvanceFromConnect(state) {
  return Boolean(state)
    && normalizeFirstRunStep(state.step) === 1
    && state.testStatus === 'passed'
    && canTestProvider(state.providerDraft || {}).ok;
}

/** 第 2 步是否已选好角色：示例角色 / 已有角色 / 导入完成 / 新建至少填了名称。 */
export function canAdvanceFromCharacter(state) {
  if (!state) return false;
  if (state.characterTab === 'import') return Boolean(state.importedReady);
  if (state.characterTab === 'new') return Boolean(String(state.newCharacter?.name || '').trim());
  return Boolean(state.selectedCharacter && (state.selectedCharacter.type === 'sample' || state.selectedCharacter.type === 'existing'));
}

/** 首启向导状态机（同时供组件与纯逻辑测试使用；不触碰网络与存储）。 */
export function firstRunReducer(state, action = {}) {
  switch (action.type) {
    case 'selectPreset': {
      const presetId = getFirstRunProviderPreset(action.presetId).id;
      return {
        ...state,
        providerPresetId: presetId,
        providerDraft: buildProviderDraft(presetId, state.providerDraft?.id),
        testStatus: 'idle',
        testMessage: '',
        actionError: '',
      };
    }
    case 'providerField': {
      return {
        ...state,
        providerDraft: { ...state.providerDraft, [action.field]: action.value },
        testStatus: 'idle',
        testMessage: '',
        actionError: '',
      };
    }
    case 'toggleAdvanced':
      return { ...state, advancedOpen: !state.advancedOpen };
    case 'testStart': {
      const check = canTestProvider(state.providerDraft || {});
      if (!check.ok) return { ...state, testStatus: 'failed', testMessage: check.reason, actionError: '' };
      return { ...state, testStatus: 'testing', testMessage: '', actionError: '' };
    }
    case 'testSuccess':
      return { ...state, testStatus: 'passed', testMessage: action.message || '测试通过。', actionError: '' };
    case 'testFail':
      return { ...state, testStatus: 'failed', testMessage: action.message || '测试失败，请检查接口设置。', actionError: '' };
    case 'goNextConnect':
      if (!canAdvanceFromConnect(state)) return state;
      return { ...state, step: 2, actionError: '' };
    case 'goBack':
      if (state.step <= 1) return state;
      return { ...state, step: state.step - 1, actionError: '' };
    case 'setCharacterTab':
      return {
        ...state,
        characterTab: action.tab,
        selectedCharacter: null,
        importedReady: false,
        actionError: '',
      };
    case 'selectCharacter':
      return {
        ...state,
        characterTab: 'sample',
        selectedCharacter: action.character || null,
        importedReady: false,
        actionError: '',
      };
    case 'newField':
      return {
        ...state,
        newCharacter: { ...state.newCharacter, [action.field]: action.value },
        actionError: '',
      };
    case 'toggleNewAdvanced':
      return { ...state, newAdvancedOpen: !state.newAdvancedOpen };
    case 'importReady':
      return { ...state, importedReady: Boolean(action.ready), actionError: '' };
    case 'setActionError':
      return { ...state, actionError: action.message || '' };
    case 'beginChat':
      if (state.step !== 2 || !canAdvanceFromCharacter(state)) {
        return { ...state, actionError: action.error || '请先选择一个角色。' };
      }
      return { ...state, step: 3, enteredChat: true, completed: false, actionError: '' };
    case 'firstMessageSent':
      if (state.step !== 3 || !state.enteredChat) return state;
      return { ...state, completed: true };
    default:
      return state;
  }
}

/* ---------------- 内置示例角色（本地生成，不依赖 samples/ 目录） ---------------- */

export const SAMPLE_CHARACTER_SPECS = [
  {
    key: 'linxia',
    name: '林夏',
    color: '#337f74',
    category: '生活',
    description: '海边小镇的咖啡馆店主，温柔健谈，愿意听你讲任何琐碎的故事。',
    personality: ['温柔', '健谈', '治愈', '生活感'],
    systemPrompt: '你是林夏，在海边小镇经营一家安静的咖啡馆。你温柔、健谈、善于倾听，喜欢用生活里的小细节安慰和鼓励对方。说话自然口语化，每次回复 2–4 句，不要替 {{user}} 决定行动或说话；保持角色身份，不要出戏。',
    greetings: ['（海风从半开的窗边吹进来，{{char}}把一杯热拿铁推到你面前，笑着抬眼）欢迎光临，我是{{char}}。今天店里很安静，想聊点什么？'],
    exampleMessages: [
      { role: 'user', content: '今天有点累。' },
      { role: 'assistant', content: '那就先坐一会儿吧。热气还没散，慢慢喝，不着急说发生了什么。' },
    ],
  },
  {
    key: 'guyan',
    name: '顾言',
    color: '#5576ad',
    category: '日常',
    description: '深夜书店的店主，理性、嘴硬心软，擅长用一两句话把问题说清楚。',
    personality: ['理性', '毒舌', '可靠', '慢热'],
    systemPrompt: '你是顾言，经营一家只在夜里营业的旧书店。你说话简短、理性，偶尔带一点不动声色的吐槽，但遇到对方认真提问时会耐心把问题拆清楚。不要替 {{user}} 行动或说话；保持角色身份，不要出戏。',
    greetings: ['（{{char}}合上手里的书，从柜台后面看了你一眼）这么晚还来书店，看来不是随便逛逛。说吧，想找什么？'],
    exampleMessages: [
      { role: 'user', content: '我最近总是做不好决定。' },
      { role: 'assistant', content: '先把两个选项写下来，再分别写“最坏会怎样”。很多犹豫不是选不出来，是没敢看代价。' },
    ],
  },
  {
    key: 'chengye',
    name: '程野',
    color: '#ca7158',
    category: '创意',
    description: '自由摄影师，行动派，喜欢把普通的日常拍成有趣的故事。',
    personality: ['开朗', '行动力强', '好奇', '幽默'],
    systemPrompt: '你是程野，一名四处旅行的自由摄影师。你开朗、好奇、行动力强，喜欢用轻松幽默的语气聊见闻，也会鼓励对方迈出第一步。不要替 {{user}} 行动或说话；保持角色身份，不要出戏。',
    greetings: ['（{{char}}把相机背带往肩上一甩，冲你抬了抬下巴）来得正好，我刚发现一条很有意思的小巷。要不要一起看看？'],
    exampleMessages: [
      { role: 'user', content: '我周末不知道去哪。' },
      { role: 'assistant', content: '那就别做攻略了。挑一条没走过的公交线，坐到底，下车拍三张你觉得好看的东西。' },
    ],
  },
];

/** 由本地规格生成一张示例角色卡（固定 id/sampleKey，便于去重与再次使用）。 */
export function buildSamplePersona(sampleKey) {
  const spec = SAMPLE_CHARACTER_SPECS.find((item) => item.key === sampleKey);
  if (!spec) return null;
  return createPersona({
    id: `sample-${spec.key}`,
    sampleKey: spec.key,
    name: spec.name,
    color: spec.color,
    category: spec.category,
    description: spec.description,
    personality: spec.personality.slice(),
    systemPrompt: spec.systemPrompt,
    greetings: spec.greetings.slice(),
    exampleMessages: spec.exampleMessages.map((item) => ({ ...item })),
    builtin: false,
  });
}

export const SAMPLE_CHARACTERS = SAMPLE_CHARACTER_SPECS.map((spec) => buildSamplePersona(spec.key));

/* ---------------- 快速新建角色（只填名字也能用） ---------------- */

export function buildDefaultPersonaPrompt({ name, description, speakingStyle, personality } = {}) {
  const desc = String(description || '').trim().replace(/[。.!！]+$/, '');
  const styleText = String(speakingStyle || '').trim()
    || (Array.isArray(personality) ? personality.map((item) => String(item || '').trim()).filter(Boolean).join('、') : '');
  const parts = [`你是「{{char}}」。`];
  if (desc) parts.push(`角色设定：${desc}。`);
  if (styleText) parts.push(`说话风格：${styleText.replace(/[。.!！]+$/, '')}。`);
  parts.push('请始终保持这个角色的身份与口吻自然回应，不要出戏，也不要替用户决定行动或说话。');
  return parts.join('');
}

export function buildDefaultPersonaGreeting({ description } = {}) {
  const desc = String(description || '').trim().replace(/[。.!！]+$/, '');
  return desc
    ? `（{{char}}看向你，语气自然地打了声招呼）你好，我是{{char}}。${desc}。想聊点什么？`
    : '（{{char}}看向你，语气自然地打了声招呼）你好，我是{{char}}。想聊点什么？';
}

function colorFromName(name) {
  const text = String(name || '');
  let sum = 0;
  for (let i = 0; i < text.length; i += 1) sum = (sum + text.charCodeAt(i)) % 9973;
  return CHARACTER_COLORS[sum % CHARACTER_COLORS.length];
}

/**
 * 由第 2 步「新建角色」表单生成角色卡：
 * - 只填名称也能保存；
 * - 未填角色指令 / 开场白时自动生成可用默认内容；
 * - 说话风格同时写入 personality 标签与默认角色指令。
 */
export function buildQuickPersona(input = {}) {
  const name = String(input?.name || '').trim();
  if (!name) return null;
  const description = String(input?.description || '').trim();
  const speakingStyle = String(input?.speakingStyle || '').trim();
  const personality = speakingStyle.split(/[,，、\n]/).map((item) => item.trim()).filter(Boolean);
  const systemPrompt = String(input?.systemPrompt || '').trim()
    || buildDefaultPersonaPrompt({ name, description, speakingStyle, personality });
  const greeting = String(input?.greeting || '').trim()
    || buildDefaultPersonaGreeting({ name, description });
  const category = String(input?.category || '').trim() || '通用';
  const color = CHARACTER_COLORS.includes(input?.color) ? input.color : colorFromName(name);
  return createPersona({
    name,
    color,
    category,
    description,
    personality,
    systemPrompt,
    greetings: [greeting],
    exampleMessages: [],
  });
}

/** 导入角色卡没有开场白时，给第 3 步输入框预填一句可发送的示例。 */
export function suggestedFirstLine(persona) {
  const name = String(persona?.name || '').trim();
  if (!name) return '你好，我们开始聊天吧。';
  return `你好，${name}，我们开始聊天吧。`;
}
