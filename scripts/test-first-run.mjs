import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  FIRST_RUN_PROVIDER_PRESETS, FIRST_RUN_STEPS, SAMPLE_CHARACTERS, SAMPLE_CHARACTER_SPECS,
  buildDefaultPersonaGreeting, buildDefaultPersonaPrompt, buildProviderDraft, buildProviderPayload,
  buildQuickPersona, buildSamplePersona, canAdvanceFromCharacter, canAdvanceFromConnect, canTestProvider,
  createFirstRunFlow, firstRunReducer, firstRunStepStates, friendlyProviderTestError,
  isLocalFirstRunKind, needsFirstRunSetup, normalizeFirstRunStep, suggestedFirstLine, validateFirstRunProvider,
} from '../src/firstRun.js';

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    console.error(`FAIL  ${name}`);
    throw error;
  }
}

test('T37 推荐接口：3 个在线 + Ollama 本地，字段完整且本地不需要 Key', () => {
  assert.equal(FIRST_RUN_PROVIDER_PRESETS.length, 4);
  const online = FIRST_RUN_PROVIDER_PRESETS.filter((item) => !item.local);
  const local = FIRST_RUN_PROVIDER_PRESETS.filter((item) => item.local);
  assert.equal(online.length, 3);
  assert.equal(local.length, 1);
  assert.ok(online.every((item) => item.id && item.label && item.badge && item.description && item.keyUrl));
  assert.ok(online.every((item) => item.provider && item.provider.kind && item.provider.baseUrl && item.provider.model));
  const ollama = online.concat(local).find((item) => item.id === 'ollama') || local[0];
  assert.equal(ollama.id, 'ollama');
  assert.equal(ollama.provider.kind, 'ollama');
  assert.equal(isLocalFirstRunKind('ollama'), true);
  assert.equal(isLocalFirstRunKind('openai'), false);
  assert.ok(FIRST_RUN_PROVIDER_PRESETS.some((item) => item.id === 'deepseek'));
  assert.ok(FIRST_RUN_PROVIDER_PRESETS.some((item) => item.id === 'gemini'));
});

test('T37 草稿与保存 payload：字段归一、去 UI 字段、保留已有 id', () => {
  const draft = buildProviderDraft('deepseek');
  assert.equal(draft.type, 'chat');
  assert.equal(draft.kind, 'openai');
  assert.equal(draft.name, 'DeepSeek');
  assert.equal(draft.baseUrl, 'https://api.deepseek.com/v1');
  assert.equal(draft.model, 'deepseek-chat');
  assert.equal(draft.apiKey, '');
  assert.equal(draft.presetId, 'deepseek');

  const reused = buildProviderDraft('gemini', draft.id);
  assert.equal(reused.id, draft.id);
  assert.equal(reused.kind, 'gemini');

  const payload = buildProviderPayload({ ...draft, apiKey: '  sk-test  ', name: ' 测试接口 ', model: ' deepseek-chat ' });
  assert.deepEqual(payload, {
    id: draft.id,
    type: 'chat',
    kind: 'openai',
    name: '测试接口',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    chatPath: '/v1/chat/completions',
    apiKey: 'sk-test',
  });
  assert.equal('presetId' in payload, false);
  assert.equal(buildProviderPayload({ ...buildProviderDraft('ollama') }).baseUrl, 'http://localhost:11434');
  assert.equal(buildProviderPayload({ ...buildProviderDraft('deepseek'), baseUrl: 'https://api.example.com' }).baseUrl, 'https://api.example.com/v1');
});

test('T37 无 API Key 引导/禁用：在线接口缺 Key 不可测试，Ollama 本地可测试', () => {
  const deepseek = buildProviderDraft('deepseek');
  assert.deepEqual(validateFirstRunProvider(deepseek), ['API 密钥']);
  const check = canTestProvider(deepseek);
  assert.equal(check.ok, false);
  assert.ok(check.issues.includes('API 密钥'));
  assert.match(check.reason, /API 密钥/);
  assert.match(check.reason, /没有 API Key/);

  let state = createFirstRunFlow();
  state = firstRunReducer(state, { type: 'testStart' });
  assert.equal(state.testStatus, 'failed');
  assert.match(state.testMessage, /API 密钥/);
  assert.equal(canAdvanceFromConnect(state), false);
  assert.equal(firstRunReducer(state, { type: 'goNextConnect' }).step, 1);

  state = firstRunReducer(state, { type: 'providerField', field: 'apiKey', value: 'sk-demo' });
  assert.equal(canTestProvider(state.providerDraft).ok, true);
  state = firstRunReducer(state, { type: 'testStart' });
  assert.equal(state.testStatus, 'testing');
  state = firstRunReducer(state, { type: 'testSuccess', message: '测试通过' });
  assert.equal(state.testStatus, 'passed');
  assert.equal(canAdvanceFromConnect(state), true);
  const next = firstRunReducer(state, { type: 'goNextConnect' });
  assert.equal(next.step, 2);

  // 测试通过后再改字段（如换 Key / 模型）必须重新测试
  const edited = firstRunReducer(state, { type: 'providerField', field: 'model', value: 'deepseek-reasoner' });
  assert.equal(edited.testStatus, 'idle');
  assert.equal(canAdvanceFromConnect(edited), false);

  // 缺少模型 / 非法地址
  assert.ok(validateFirstRunProvider({ ...deepseek, apiKey: 'sk', model: '' }).includes('模型名称'));
  assert.ok(validateFirstRunProvider({ ...deepseek, apiKey: 'sk', baseUrl: 'not-a-url' }).some((item) => item.includes('http://')));
  assert.equal(canTestProvider({ ...deepseek, apiKey: 'sk', baseUrl: '' }).ok, false);

  // Ollama 本地：无 Key 可测试
  const ollama = buildProviderDraft('ollama');
  assert.deepEqual(validateFirstRunProvider(ollama), []);
  assert.equal(canTestProvider(ollama).ok, true);
  let localState = firstRunReducer(createFirstRunFlow(), { type: 'selectPreset', presetId: 'ollama' });
  localState = firstRunReducer(localState, { type: 'testStart' });
  assert.equal(localState.testStatus, 'testing');
  localState = firstRunReducer(localState, { type: 'testSuccess' });
  assert.equal(canAdvanceFromConnect(localState), true);
  assert.equal(firstRunReducer(localState, { type: 'goNextConnect' }).step, 2);
});

test('T37 测试错误中文映射：401/403/404/429/402/连接/超时/网络', () => {
  const cases = [
    ['401: {"error":{"message":"Invalid API key"}}', /密钥无效/, /401/],
    ["Error invoking remote method 'chat:complete': Error: Unauthorized", /密钥无效/],
    ['400: API key not valid. Please pass a valid API key.', /密钥无效/],
    ['403: Forbidden', /无权限/, /403/],
    ['404: The model `foo` does not exist', /模型或地址不存在/, /404/],
    ['请求过于频繁（429 限流）：上游接口暂时限制了请求频率', /429/, /限流|额度/],
    ['429 Too Many Requests', /429/, /限流|额度/],
    ['402: Insufficient Balance', /额度不足/, /402/],
    ['connect ECONNREFUSED 127.0.0.1:11434', /连接被拒绝|无法连接/],
    ['请求超时。', /超时/],
    ['getaddrinfo ENOTFOUND api.example.com', /网络连接失败/],
    ['invalid url', /接口地址无效/],
  ];
  for (const [raw, ...patterns] of cases) {
    const out = friendlyProviderTestError(raw);
    for (const pattern of patterns) assert.match(out, pattern, `raw=${raw} -> ${out}`);
  }
  assert.equal(friendlyProviderTestError('some unknown upstream failure'), 'some unknown upstream failure');
  assert.match(friendlyProviderTestError(''), /测试失败/);
  assert.match(friendlyProviderTestError(null), /测试失败/);
});

test('T37 步骤状态流转：1 连接 → 2 选角色（示例/导入/新建）→ 3 第一句话 → 完成', () => {
  assert.equal(FIRST_RUN_STEPS.length, 3);
  assert.equal(normalizeFirstRunStep(0), 1);
  assert.equal(normalizeFirstRunStep(99), 3);
  assert.equal(normalizeFirstRunStep('2'), 2);

  let state = createFirstRunFlow();
  assert.equal(state.step, 1);
  assert.deepEqual(firstRunStepStates(1).map((item) => item.state), ['active', 'upcoming', 'upcoming']);
  assert.equal(firstRunReducer(state, { type: 'goNextConnect' }).step, 1);
  assert.equal(firstRunReducer(state, { type: 'beginChat' }).step, 1);
  assert.equal(firstRunReducer(state, { type: 'firstMessageSent' }).completed, false);

  // 第 1 步：连接通过并前进
  state = firstRunReducer(state, { type: 'providerField', field: 'apiKey', value: 'sk-demo' });
  state = firstRunReducer(state, { type: 'testStart' });
  state = firstRunReducer(state, { type: 'testSuccess' });
  state = firstRunReducer(state, { type: 'goNextConnect' });
  assert.equal(state.step, 2);
  assert.deepEqual(firstRunStepStates(2).map((item) => item.state), ['done', 'active', 'upcoming']);
  assert.equal(canAdvanceFromCharacter(state), false);
  assert.equal(firstRunReducer(state, { type: 'beginChat' }).step, 2);
  assert.match(firstRunReducer(state, { type: 'beginChat' }).actionError, /角色/);

  // 返回第 1 步再前进（测试状态保留）
  const back = firstRunReducer(state, { type: 'goBack' });
  assert.equal(back.step, 1);
  assert.equal(back.testStatus, 'passed');
  assert.equal(firstRunReducer(back, { type: 'goNextConnect' }).step, 2);

  // 示例角色路径
  let sample = firstRunReducer(state, { type: 'selectCharacter', character: { type: 'sample', key: 'linxia' } });
  assert.equal(canAdvanceFromCharacter(sample), true);
  sample = firstRunReducer(sample, { type: 'beginChat' });
  assert.equal(sample.step, 3);
  assert.equal(sample.enteredChat, true);
  assert.deepEqual(firstRunStepStates(3).map((item) => item.state), ['done', 'done', 'active']);
  const done = firstRunReducer(sample, { type: 'firstMessageSent' });
  assert.equal(done.completed, true);
  assert.deepEqual(firstRunStepStates(3, true).map((item) => item.state), ['done', 'done', 'done']);

  // 已有角色路径
  let existing = firstRunReducer(state, { type: 'selectCharacter', character: { type: 'existing', id: 'p1' } });
  assert.equal(canAdvanceFromCharacter(existing), true);

  // 新建角色：只填名称即可；空名称不行
  let created = firstRunReducer(state, { type: 'setCharacterTab', tab: 'new' });
  assert.equal(canAdvanceFromCharacter(created), false);
  assert.equal(firstRunReducer(created, { type: 'beginChat' }).step, 2);
  created = firstRunReducer(created, { type: 'newField', field: 'name', value: '  小夏  ' });
  assert.equal(canAdvanceFromCharacter(created), true);
  created = firstRunReducer(created, { type: 'beginChat' });
  assert.equal(created.step, 3);

  // 导入角色：导入完成前不能下一步，完成后可以
  let imported = firstRunReducer(state, { type: 'setCharacterTab', tab: 'import' });
  assert.equal(canAdvanceFromCharacter(imported), false);
  imported = firstRunReducer(imported, { type: 'importReady', ready: true });
  assert.equal(canAdvanceFromCharacter(imported), true);
  imported = firstRunReducer(imported, { type: 'beginChat' });
  assert.equal(imported.step, 3);

  // 切换标签会清空选择/导入状态
  const switched = firstRunReducer(imported, { type: 'setCharacterTab', tab: 'sample' });
  assert.equal(switched.importedReady, false);
  assert.equal(switched.selectedCharacter, null);
});

test('T37 示例角色：程序本地生成 3 个可用角色，不依赖 samples/ 或文件读取', () => {
  assert.equal(SAMPLE_CHARACTER_SPECS.length, 3);
  assert.equal(SAMPLE_CHARACTERS.length, 3);
  const ids = new Set();
  const keys = new Set();
  for (const persona of SAMPLE_CHARACTERS) {
    assert.ok(persona.id && !ids.has(persona.id));
    assert.ok(persona.sampleKey && !keys.has(persona.sampleKey));
    ids.add(persona.id);
    keys.add(persona.sampleKey);
    assert.ok(persona.name);
    assert.ok(persona.description);
    assert.ok(persona.systemPrompt.length > 20);
    assert.ok(Array.isArray(persona.greetings) && persona.greetings.length >= 1);
    assert.ok(persona.greetings[0].includes('{{char}}'));
    assert.ok(Array.isArray(persona.personality) && persona.personality.length > 0);
    assert.equal(persona.builtin, false);
    assert.equal(persona.avatar, '');
  }
  const linxia = buildSamplePersona('linxia');
  assert.equal(linxia.id, 'sample-linxia');
  assert.equal(linxia.sampleKey, 'linxia');
  assert.equal(linxia.name, '林夏');
  assert.equal(buildSamplePersona('unknown'), null);
  assert.notEqual(buildSamplePersona('linxia'), linxia, '每次生成新的规范化对象，避免共享可变引用');

  const source = fs.readFileSync(new URL('../src/firstRun.js', import.meta.url), 'utf8');
  assert.ok(source.includes('SAMPLE_CHARACTER_SPECS'));
  assert.equal(source.includes('../samples'), false, '示例角色不得依赖仓库 samples/ 目录');
  assert.equal(/from ['"](?:node:)?fs['"]/.test(source), false, 'firstRun.js 纯逻辑不得读文件');
  assert.equal(source.includes('readFileSync'), false, '示例角色必须由代码内置生成');
});

test('T37 快速新建角色：只填名称也有开场白与角色指令', () => {
  assert.equal(buildQuickPersona({}), null);
  assert.equal(buildQuickPersona({ name: '   ' }), null);

  const onlyName = buildQuickPersona({ name: '小夏' });
  assert.equal(onlyName.name, '小夏');
  assert.equal(onlyName.category, '通用');
  assert.equal(onlyName.description, '');
  assert.ok(onlyName.systemPrompt.includes('{{char}}'));
  assert.ok(onlyName.systemPrompt.length > 20);
  assert.equal(onlyName.greetings.length, 1);
  assert.ok(onlyName.greetings[0].includes('{{char}}'));
  assert.ok(onlyName.greetings[0].includes('小夏') || onlyName.greetings[0].includes('{{char}}'));
  assert.ok(['#337f74', '#ca7158', '#5576ad', '#9368a4', '#a77a36', '#52616b'].includes(onlyName.color));
  assert.equal(onlyName.builtin, false);

  const explained = buildQuickPersona({
    name: '顾言', description: '深夜书店店主。', speakingStyle: '理性，毒舌，说话简短',
  });
  assert.deepEqual(explained.personality, ['理性', '毒舌', '说话简短']);
  assert.ok(explained.systemPrompt.includes('角色设定：深夜书店店主。'));
  assert.ok(explained.systemPrompt.includes('说话风格：理性，毒舌，说话简短。'));
  assert.ok(explained.greetings[0].includes('深夜书店店主'));

  const custom = buildQuickPersona({ name: '阿澈', systemPrompt: '自定义指令', greeting: '自定义开场白', color: '#5576ad' });
  assert.equal(custom.systemPrompt, '自定义指令');
  assert.deepEqual(custom.greetings, ['自定义开场白']);
  assert.equal(custom.color, '#5576ad');

  const prompt = buildDefaultPersonaPrompt({ name: '甲', description: '描述。', personality: ['冷静'] });
  assert.ok(prompt.includes('{{char}}') && prompt.includes('角色设定：描述。') && prompt.includes('说话风格：冷静。'));
  const greeting = buildDefaultPersonaGreeting({ name: '甲', description: '描述。' });
  assert.ok(greeting.includes('{{char}}') && greeting.includes('描述。'));
  assert.match(suggestedFirstLine({ name: '林夏' }), /林夏/);
  assert.match(suggestedFirstLine(null), /开始聊天/);
});

test('T37 needsFirstRunSetup：无聊天接口才展示，跳过/已有接口不会反复弹或伪造配置', () => {
  assert.equal(needsFirstRunSetup({}, []), true);
  assert.equal(needsFirstRunSetup({ firstRunDone: false }, [{ id: 'img', type: 'image' }]), true, '只有生图接口仍缺聊天接口');
  assert.equal(needsFirstRunSetup({ firstRunDone: false }, [{ id: 'chat', type: 'chat' }]), false);
  assert.equal(needsFirstRunSetup({ firstRunDone: true }, []), false, '跳过/完成后退出，但不会创建假接口');
  assert.equal(needsFirstRunSetup({}, null), true);
});

test('T37 源码检查：三步向导、ComfyUI 移出首屏、跳过与残留修复、新建角色基础/高级分组', () => {
  const read = (relative) => fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');
  const setup = read('src/FirstRunSetup.jsx');
  const css = read('src/firstRun.css');
  const app = read('src/App.jsx');
  const start = read('src/CharacterStartScreen.jsx');
  const characters = read('src/characters.jsx');
  const settings = read('src/settings.jsx');

  // 第 1/2/3 步与三条角色路径
  for (const text of ['连接聊天模型', '选择一个角色', '第一句话', '下一步：选角色', '下一步：第一句话', '没有 API Key？', '先看看 / 跳过', 'Ollama 本地']) {
    assert.ok(setup.includes(text), `FirstRunSetup 缺少文案：${text}`);
  }
  for (const text of ['用示例角色开始', '导入角色卡', '新建角色', '只填角色名称也能保存', '只聊天不需要 ComfyUI']) {
    assert.ok(setup.includes(text), `FirstRunSetup 缺少文案：${text}`);
  }
  assert.ok(setup.includes('completeChat'), '测试按钮必须发送真实聊天请求（completeChat）');
  assert.ok(setup.includes('friendlyProviderTestError'));
  assert.ok(setup.includes('buildSamplePersona'));
  assert.ok(setup.includes('buildQuickPersona'));
  assert.ok(setup.includes('onOpenSettings'));

  // 首屏不再包含数据目录 / ComfyUI 检测 / 导入工作流
  for (const banned of ['dataDirectoryInfo', 'detectComfyUI', 'ComfyUI 本地', 'customUrl', '导入工作流（可选）', 'onOpenWorkflows', 'onDetected']) {
    assert.equal(setup.includes(banned), false, `FirstRunSetup 不应再包含：${banned}`);
  }
  // 旧右下角固定卡片样式已移除，改为全屏遮罩向导
  assert.equal(css.includes('.first-run-card'), false);
  assert.equal(css.includes('right:22px;bottom:18px'), false);
  assert.ok(css.includes('.first-run-backdrop') && css.includes('.first-run-wizard'));

  // App 接线：免责声明之后显示、跳过/完成写入 firstRunDone、第 3 步提示与成功卡片、无 ComfyUI 残留
  assert.ok(app.includes("from './firstRun.js'"));
  assert.ok(app.includes('needsFirstRunSetup(next.settings, next.providers)'));
  assert.ok(app.includes('firstRunOpen && state.settings?.disclaimerAccepted === true'));
  assert.ok(app.includes('handleFirstRunStartChat'));
  assert.ok(app.includes('completeFirstRunChat'));
  assert.ok(app.includes('firstRunChatActive'));
  assert.ok(app.includes('firstRunSuccess'));
  assert.ok(app.includes('试试图片创作'));
  assert.ok(app.includes('试试群聊'));
  assert.ok(app.includes('导入自己的角色'));
  assert.ok(app.includes("firstRunDone: true"));
  assert.ok(app.includes('completeFirstRunChat();'));
  assert.equal(app.includes('handleFirstRunComfyDetected'), false, '首启 ComfyUI 自动检测处理已移出 App');
  assert.equal(app.includes('handleFirstRunCustomUrl'), false);
  assert.equal(app.includes('onOpenWorkflows'), false);
  // 打开设置时若首启仍在，自动结束首启，关闭设置后不再残留
  assert.ok(app.includes('if (!firstRunOpen || !settingsTarget.open) return;'));

  // 起始页提供本地示例角色，跳过向导后不卡在空白
  assert.ok(start.includes("from './firstRun.js'"));
  assert.ok(start.includes('SAMPLE_CHARACTERS'));
  assert.ok(start.includes('buildSamplePersona'));
  assert.ok(start.includes('先用示例角色开始'));

  // 角色编辑器：新建默认基础项 + 高级折叠；只填名字也自动补开场白/指令
  assert.ok(characters.includes("from './firstRun.js'"));
  assert.ok(characters.includes('buildDefaultPersonaPrompt'));
  assert.ok(characters.includes('buildDefaultPersonaGreeting'));
  assert.ok(characters.includes('const [advancedOpen, setAdvancedOpen] = useState(Boolean(persona));'));
  assert.ok(characters.includes('cc-basic-fields'));
  assert.ok(characters.includes('cc-advanced-fields'));
  assert.ok(characters.includes('只填角色名称也可以保存'));
  assert.ok(characters.includes('cc-advanced-toggle'));

  // 设置页保留数据目录/旧数据迁移/ComfyUI 检测，并注明只聊天不需要 ComfyUI
  assert.ok(settings.includes('dataDirectoryInfo'));
  assert.ok(settings.includes('migrateLegacyData'));
  assert.ok(settings.includes('detectComfyUI'));
  assert.ok(settings.includes('本机 ComfyUI 检测（可选）'));
  assert.ok(settings.includes('只聊天不需要 ComfyUI'));
});

console.log(`\n${passed} first-run tests passed.`);
