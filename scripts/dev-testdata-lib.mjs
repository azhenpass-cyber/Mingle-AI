// D04：测试数据准备的纯逻辑（不读写文件时也可单测）。
// 约定：只改传入 state 的副本；绝不改动源 state；不打印/不改写 API Key。

const CHAT_IMAGE_COUNTS = ['off', 'story', 'auto'];

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function pickProvider(providers, wanted) {
  const list = (Array.isArray(providers) ? providers : []).filter((item) => item && item.type === 'chat');
  const key = String(wanted || '').trim();
  if (key) {
    return list.find((item) => item.id === key)
      || list.find((item) => String(item.name || '').includes(key))
      || null;
  }
  return null;
}

/**
 * 生成一份用于调试/验收的 state 副本。
 * @param {object} sourceState 源 state（只读）
 * @param {{sessions?:'clear'|'keep',images?:'clear'|'keep',archives?:'clear'|'keep',worldbooks?:'keep'|'only',worldbook?:object|null,provider?:string,model?:string,maxTokens?:number,chatImageCount?:string,imageRuleSource?:'worldbook'|'software',imageDryRun?:boolean,imagePromptConfirm?:boolean,disclaimerAccepted?:boolean}} options
 */
export function prepareTestDataState(sourceState, options = {}) {
  if (!sourceState || typeof sourceState !== 'object' || Array.isArray(sourceState)) {
    throw new Error('源 state 不是有效对象。');
  }
  const state = clone(sourceState);
  const summary = { cleared: [], kept: [], warnings: [] };

  state.providers = Array.isArray(state.providers) ? state.providers : [];
  state.personas = Array.isArray(state.personas) ? state.personas : [];
  state.sessions = Array.isArray(state.sessions) ? state.sessions : [];
  state.settings = { ...(state.settings && typeof state.settings === 'object' ? state.settings : {}) };

  if (options.sessions === 'keep') {
    summary.kept.push(`会话 ${state.sessions.length} 个`);
  } else {
    summary.cleared.push(`会话 ${state.sessions.length} 个`);
    state.sessions = [];
    state.lastSessionId = '';
  }

  if (options.images === 'keep') {
    summary.kept.push(`图片 ${(Array.isArray(state.images) ? state.images : []).length} 张`);
  } else {
    summary.cleared.push(`图片 ${(Array.isArray(state.images) ? state.images : []).length} 张`);
    state.images = [];
  }

  summary.cleared.push(`生图任务 ${(Array.isArray(state.imageTasks) ? state.imageTasks.length : 0)} 个`);
  state.imageTasks = [];

  if (options.archives === 'keep') {
    summary.kept.push(`外观档案 ${Object.keys(state.appearanceArchives || {}).length} 个`);
  } else {
    summary.cleared.push(`外观档案 ${Object.keys(state.appearanceArchives || {}).length} 个`);
    state.appearanceArchives = {};
  }

  // 世界书：默认保留；--worldbook 可注入 v2 新格式。worldbooks=only 时只留注入的那本（没注入则清空）。
  const keptBooks = Array.isArray(state.worldBooks) ? state.worldBooks : [];
  if (options.worldbook && typeof options.worldbook === 'object') {
    const book = clone(options.worldbook);
    if (!book.name) throw new Error('注入的世界书缺少 name。');
    const injected = { ...book, enabled: book.enabled !== false };
    const books = options.worldbooks === 'only' ? [] : keptBooks.slice();
    const sameNameIndex = books.findIndex((item) => item && (item.name === injected.name || (injected.id && item.id === injected.id)));
    if (sameNameIndex >= 0) books[sameNameIndex] = injected;
    else books.push(injected);
    state.worldBooks = books;
    summary.kept.push(`世界书 ${books.length} 本（含注入：${injected.name}）`);
  } else if (options.worldbooks === 'only') {
    summary.cleared.push(`世界书 ${keptBooks.length} 本`);
    state.worldBooks = [];
    summary.warnings.push('worldbooks=only 但没有注入世界书（--worldbook）：已清空全部世界书。');
  } else {
    state.worldBooks = keptBooks;
    summary.kept.push(`世界书 ${keptBooks.length} 本`);
  }

  const providers = state.providers.filter((item) => item && item.type === 'chat');
  const wantedProvider = String(options.provider || '').trim();
  const matchedProvider = wantedProvider ? pickProvider(state.providers, wantedProvider) : null;
  const provider = matchedProvider
    || providers.find((item) => item.id === state.settings.activeProviderId)
    || providers[0]
    || null;
  if (!provider) {
    summary.warnings.push('没有可用的聊天接口：测试前请先在设置里添加接口。');
  } else {
    if (wantedProvider && !matchedProvider) summary.warnings.push(`没有找到接口「${wantedProvider}」，已改用「${provider.name || provider.id}」。`);
    state.settings.activeProviderId = provider.id;
    summary.providers = [{ id: provider.id, name: provider.name || provider.id, model: provider.model || '' }];
  }

  if (options.model) {
    const model = String(options.model).trim();
    if (model) {
      if (provider) provider.model = model;
      if (options.sessions === 'keep') state.sessions.forEach((session) => { session.model = model; });
      summary.model = model;
    }
  }

  if (options.maxTokens !== undefined && options.maxTokens !== null) {
    const rawMaxTokens = Number(options.maxTokens);
    if (!Number.isFinite(rawMaxTokens) || rawMaxTokens <= 0) throw new Error(`maxTokens 非法：${options.maxTokens}（需为正数）。`);
    const maxTokens = Math.max(1, Math.min(200000, Math.round(rawMaxTokens)));
    state.settings.maxTokens = maxTokens;
    summary.maxTokens = maxTokens;
  }

  if (options.chatImageCount !== undefined && options.chatImageCount !== null) {
    const raw = String(options.chatImageCount).trim();
    const valid = CHAT_IMAGE_COUNTS.includes(raw) || /^\d+$/.test(raw) || /^soft:\d+$/i.test(raw);
    if (!valid) throw new Error(`chatImageCount 非法：${raw}（允许 off/story/auto、固定张数或 soft:N）。`);
    state.settings.chatImageCount = raw;
    summary.chatImageCount = raw;
  }

  if (options.imageRuleSource !== undefined && options.imageRuleSource !== null) {
    const source = String(options.imageRuleSource) === 'software' ? 'software' : 'worldbook';
    state.settings.imageRuleSource = source;
    summary.imageRuleSource = source;
  }

  state.settings.imageDryRun = options.imageDryRun !== false;
  state.settings.imagePromptConfirm = options.imagePromptConfirm === true;
  state.settings.disclaimerAccepted = options.disclaimerAccepted !== false;
  summary.imageDryRun = state.settings.imageDryRun;
  summary.imagePromptConfirm = state.settings.imagePromptConfirm;
  summary.disclaimerAccepted = state.settings.disclaimerAccepted;

  summary.counts = {
    providers: state.providers.length,
    personas: state.personas.length,
    sessions: state.sessions.length,
    images: state.images.length,
    imageTasks: state.imageTasks.length,
    worldBooks: state.worldBooks.length,
    appearanceArchives: Object.keys(state.appearanceArchives || {}).length,
  };
  return { state, summary };
}
