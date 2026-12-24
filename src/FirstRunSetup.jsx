import React, { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  ArrowLeft, ArrowRight, Check, ChevronDown, CircleAlert, Eye, EyeOff,
  Link2, LoaderCircle, Plus, Sparkles, Upload, UserRound,
} from 'lucide-react';
import {
  FIRST_RUN_PROVIDER_PRESETS, SAMPLE_CHARACTERS, buildProviderPayload, buildQuickPersona, buildSamplePersona,
  canAdvanceFromCharacter, canAdvanceFromConnect, canTestProvider, createFirstRunFlow, firstRunReducer,
  firstRunStepStates, friendlyProviderTestError, getFirstRunProviderPreset, isLocalFirstRunKind,
} from './firstRun.js';
import { CHARACTER_COLORS, normalizePersona } from './characters.js';
import { normalizeProviderBaseUrl } from './providerUrl.js';
import './firstRun.css';

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取图片文件失败。'));
    reader.readAsDataURL(file);
  });
}

/** 解析本地选择的 PNG / JSON / CHARX 角色卡为可保存的角色 + 可选世界书。 */
async function parseCharacterCardFile(file) {
  if (!file) throw new Error('请选择角色卡文件。');
  // 角色卡解析器按需加载，避免把导入相关代码提前打进所有用户的初始包。
  const { isCharacterCardPayload, parseCharxCharacterCard, parsePngCharacterCard, prepareCardPersona } = await import('./cardimport.js');
  if (file.type === 'image/png' || /\.png$/i.test(file.name)) {
    const card = await parsePngCharacterCard(await file.arrayBuffer());
    const prepared = await prepareCardPersona(card, await readFileAsDataUrl(file));
    return {
      persona: normalizePersona({ ...prepared.persona, id: '', builtin: false }),
      worldBook: prepared.worldBook,
      report: prepared.report,
      card,
    };
  }
  if (/\.charx$/i.test(file.name) || file.type === 'application/zip') {
    const card = await parseCharxCharacterCard(await file.arrayBuffer());
    const prepared = await prepareCardPersona(card, '');
    return {
      persona: normalizePersona({ ...prepared.persona, id: '', builtin: false }),
      worldBook: prepared.worldBook,
      report: prepared.report,
      card,
    };
  }
  let raw;
  try { raw = JSON.parse(await file.text()); } catch { throw new Error('角色卡 JSON 解析失败，请确认文件内容有效。'); }
  const list = Array.isArray(raw) ? raw : [raw];
  if (!list.length) throw new Error('角色卡文件为空。');
  const entry = list[0];
  if (isCharacterCardPayload(entry) || (entry && entry.data && typeof entry.data === 'object' && typeof entry.data.name === 'string')) {
    const avatarRaw = entry.avatar ?? entry.data?.avatar;
    const avatar = typeof avatarRaw === 'string' && avatarRaw.startsWith('data:') ? avatarRaw : '';
    const prepared = await prepareCardPersona(entry, avatar);
    const report = prepared.report || { kept: [], unsupported: [], warnings: [] };
    if (list.length > 1) {
      report.warnings = [...(report.warnings || []), `文件包含 ${list.length} 个角色，本次先使用第一个；其余可在角色中心继续导入。`];
    }
    return {
      persona: normalizePersona({ ...prepared.persona, id: '', builtin: false }),
      worldBook: prepared.worldBook,
      report,
      card: entry,
    };
  }
  if (entry && typeof entry === 'object' && !Array.isArray(entry) && entry.name) {
    return {
      persona: normalizePersona({ ...entry, id: '', builtin: false }),
      worldBook: null,
      report: { kept: [], unsupported: [], warnings: [] },
      card: entry,
    };
  }
  throw new Error('角色卡格式不正确，支持 PNG / JSON / CHARX。');
}

function AvatarBadge({ name, avatar, color }) {
  if (avatar) return <span className="first-run-avatar"><img src={avatar} alt="" /></span>;
  return <span className="first-run-avatar" style={{ background: color || '#337f74' }}>{String(name || '?').trim().slice(0, 1) || '?'}</span>;
}

/**
 * T37 首启三步「开始聊天」向导（免责声明之后显示，替换旧的数据目录 + ComfyUI 首启卡片）：
 * 1. 连接聊天模型：3 个低门槛推荐接口 + Ollama 本地；高级字段折叠；极短真实聊天请求测试并映射中文错误；
 * 2. 选择角色：示例角色（程序本地生成）/ 导入角色卡 / 快速新建；
 * 3. 由 App 接管进入带开场白的新会话，发出第一条消息后完成向导。
 * 数据目录、旧数据迁移、ComfyUI 检测与工作流导入已统一放在设置 / 工作流中心，不再出现在首启。
 */
export function FirstRunSetup({
  personas = [],
  onSaveProvider,
  onStartChat,
  onSkip,
  onOpenSettings,
}) {
  const [state, dispatch] = useReducer(firstRunReducer, undefined, () => createFirstRunFlow());
  const [helpOpen, setHelpOpen] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState('');
  const [importedPayload, setImportedPayload] = useState(null);
  const [actionError, setActionError] = useState('');
  const fileRef = useRef(null);
  const mountedRef = useRef(true);
  const testSeqRef = useRef(0);
  const flowRef = useRef(state);
  flowRef.current = state;

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const preset = getFirstRunProviderPreset(state.providerPresetId);
  const draft = state.providerDraft || {};
  const localProvider = isLocalFirstRunKind(draft.kind);
  const testCheck = canTestProvider(draft);
  const testing = state.testStatus === 'testing';
  const stepStates = firstRunStepStates(state.step, state.completed);
  const canNextCharacter = canAdvanceFromCharacter(state);
  const existingPersonas = Array.isArray(personas) ? personas : [];

  const runProviderTest = useCallback(async () => {
    const base = flowRef.current.providerDraft || {};
    const check = canTestProvider(base);
    if (!check.ok) {
      dispatch({ type: 'testStart' });
      return;
    }
    const seq = ++testSeqRef.current;
    const draftKey = JSON.stringify(base);
    dispatch({ type: 'testStart' });
    try {
      const provider = buildProviderPayload(base);
      let message = '';
      if (typeof window.mingle?.completeChat === 'function') {
        // 极短的真实聊天请求（不是只查 /v1/models），能同时验证接口、密钥与模型名称。
        const result = await window.mingle.completeChat(provider, [{ role: 'user', content: '请只回复：OK' }], { maxTokens: 8, temperature: 0 });
        if (!result?.ok) throw new Error(result?.error || '测试请求未成功。');
        message = '测试通过：接口已返回一小段真实回复（仅极短请求，在线接口可能消耗极少量 token）。';
      } else if (typeof window.mingle?.testProvider === 'function') {
        await window.mingle.testProvider(provider, 'chat');
        message = '连接测试通过（当前版本测试的是模型列表接口，未发送聊天请求）。';
      } else {
        throw new Error('当前版本不支持接口测试，请稍后在设置中配置。');
      }
      if (!mountedRef.current || seq !== testSeqRef.current) return;
      if (JSON.stringify(flowRef.current.providerDraft || {}) !== draftKey) return;
      dispatch({ type: 'testSuccess', message });
    } catch (error) {
      if (!mountedRef.current || seq !== testSeqRef.current) return;
      if (JSON.stringify(flowRef.current.providerDraft || {}) !== draftKey) return;
      dispatch({ type: 'testFail', message: friendlyProviderTestError(error?.message || error) });
    }
  }, []);

  async function handlePrimary() {
    setActionError('');
    if (state.step === 1) {
      if (state.testStatus === 'passed') {
        if (!canAdvanceFromConnect(state) || testing) return;
        try {
          await onSaveProvider?.(buildProviderPayload(state.providerDraft));
          dispatch({ type: 'goNextConnect' });
        } catch (error) {
          setActionError(error?.message || '保存聊天接口失败，请重试。');
        }
        return;
      }
      if (!testing) void runProviderTest();
      return;
    }
    if (state.step !== 2) return;
    if (!canAdvanceFromCharacter(state)) return;
    let payload = null;
    try {
      if (state.characterTab === 'import') {
        payload = importedPayload;
      } else if (state.characterTab === 'new') {
        const persona = buildQuickPersona(state.newCharacter);
        if (!persona) { setActionError('请填写角色名称。'); return; }
        payload = { persona, source: 'new' };
      } else if (state.selectedCharacter?.type === 'existing') {
        const persona = existingPersonas.find((item) => item.id === state.selectedCharacter.id);
        if (!persona) { setActionError('找不到所选角色，请重新选择。'); return; }
        payload = { persona, source: 'existing' };
      } else if (state.selectedCharacter?.type === 'sample') {
        const sample = SAMPLE_CHARACTERS.find((item) => item.sampleKey === state.selectedCharacter.key);
        if (!sample) { setActionError('找不到所选示例角色，请重新选择。'); return; }
        const existing = existingPersonas.find((item) => item.sampleKey === sample.sampleKey || item.id === sample.id);
        payload = { persona: existing || buildSamplePersona(sample.sampleKey), source: 'sample' };
      }
      if (!payload?.persona) { setActionError('请先选择一个角色。'); return; }
      const started = await onStartChat?.(payload);
      if (started === false) { setActionError('开始聊天失败，请重试。'); return; }
      dispatch({ type: 'beginChat' });
    } catch (error) {
      setActionError(error?.message || '开始聊天失败，请重试。');
    }
  }

  function updateProviderField(field, value) {
    testSeqRef.current += 1;
    dispatch({ type: 'providerField', field, value });
  }

  function selectCharacter(character) {
    setActionError('');
    dispatch({ type: 'selectCharacter', character });
  }

  function selectTab(tab) {
    setActionError('');
    setImportError('');
    setImportedPayload(null);
    dispatch({ type: 'setCharacterTab', tab });
  }

  async function handleImportFile(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setImportBusy(true);
    setImportError('');
    setActionError('');
    setImportedPayload(null);
    dispatch({ type: 'importReady', ready: false });
    try {
      const parsed = await parseCharacterCardFile(file);
      if (!mountedRef.current) return;
      setImportedPayload(parsed);
      dispatch({ type: 'importReady', ready: true });
    } catch (error) {
      if (mountedRef.current) setImportError(error?.message || '导入角色卡失败，请检查文件格式。');
    } finally {
      if (mountedRef.current) setImportBusy(false);
    }
  }

  function handleSkip() {
    onSkip?.();
  }

  function openFullSettings() {
    onOpenSettings?.('models', 'chat-api');
  }

  const primaryDisabled = state.step === 1
    ? testing || (state.testStatus === 'passed' ? !canAdvanceFromConnect(state) : !testCheck.ok)
    : !canNextCharacter;
  const primaryLabel = state.step === 1
    ? (testing ? '正在测试…' : state.testStatus === 'passed' ? '下一步：选角色' : '测试连接')
    : '下一步：第一句话';
  const primaryTitle = state.step === 1
    ? (state.testStatus === 'passed' ? '保存当前聊天接口并进入下一步' : (testCheck.ok ? '发送一条极短的真实聊天请求并检查接口是否可用' : testCheck.reason))
    : (canNextCharacter ? '进入带开场白的新会话' : '先选择一个示例角色，或填写角色名称 / 导入角色卡');

  return <div className="first-run-backdrop">
    <section className="first-run-wizard" role="dialog" aria-modal="true" aria-labelledby="first-run-title">
      <header className="first-run-head">
        <div>
          <span className="first-run-eyebrow">欢迎使用 Mingle AI</span>
          <h2 id="first-run-title">三步开始聊天</h2>
          <p>先连接一个聊天模型，再选一个角色，然后发出第一句话。只聊天不需要 ComfyUI，数据目录保持默认即可；本软件不提供 AI 服务，接口和额度需要你自行准备。</p>
        </div>
        <button type="button" className="first-run-skip" onClick={handleSkip} title="暂不配置，先进入主界面看看">先看看 / 跳过</button>
      </header>

      <ol className="first-run-steps" aria-label="开始聊天步骤">
        {stepStates.map((item) => <li key={item.key} className={`first-run-step ${item.state}`} aria-current={item.state === 'active' ? 'step' : undefined}>
          <span className="first-run-step-dot">{item.state === 'done' ? <Check size={14} /> : item.step}</span>
          <span className="first-run-step-copy"><b>{item.title}</b><small>{item.hint}</small></span>
        </li>)}
      </ol>

      {state.step === 1 && <div className="first-run-panel" aria-label="第 1 步：连接聊天模型">
        <div className="first-run-panel-head">
          <h3><span className="first-run-step-chip">1</span>连接聊天模型</h3>
          <p>只展示常用的低门槛聊天接口和 Ollama 本地；其他服务商可在下方高级字段或“打开完整设置”里配置。测试会向接口发送一条极短的真实聊天请求，确认密钥和模型真的可用。</p>
        </div>

        <div className="first-run-provider-grid" role="group" aria-label="选择聊天接口">
          {FIRST_RUN_PROVIDER_PRESETS.map((item) => {
            const active = item.id === preset.id;
            return <button
              key={item.id}
              type="button"
              className={`first-run-provider ${active ? 'active' : ''} ${item.local ? 'local' : ''}`}
              aria-pressed={active}
              onClick={() => { testSeqRef.current += 1; setHelpOpen(false); setActionError(''); dispatch({ type: 'selectPreset', presetId: item.id }); }}
            >
              <span className="first-run-provider-top"><b>{item.label}</b><em>{item.badge}</em></span>
              <small>{item.description}</small>
              {active && <span className="first-run-provider-check"><Check size={12} />已选择</span>}
            </button>;
          })}
        </div>

        <div className="first-run-form">
          {!localProvider && <div className="first-run-field">
            <label htmlFor="first-run-api-key">API 密钥</label>
            <div className="first-run-secret">
              <input
                id="first-run-api-key"
                type={showKey ? 'text' : 'password'}
                value={draft.apiKey || ''}
                onChange={(event) => updateProviderField('apiKey', event.target.value)}
                placeholder="粘贴服务商提供的 API Key"
                autoComplete="off"
                spellCheck={false}
              />
              <button type="button" className="icon-button" title={showKey ? '隐藏密钥' : '显示密钥'} aria-label={showKey ? '隐藏密钥' : '显示密钥'} onClick={() => setShowKey((open) => !open)}>{showKey ? <EyeOff size={15} /> : <Eye size={15} />}</button>
            </div>
            <div className="first-run-key-row">
              <span className="first-run-field-hint">密钥只保存在本机，并交给系统安全存储加密；本软件不内置、不代售任何账号或额度。</span>
              <button type="button" className="first-run-link" aria-expanded={helpOpen} onClick={() => setHelpOpen((open) => !open)}>没有 API Key？</button>
            </div>
            {!testCheck.ok && testCheck.issues.includes('API 密钥') && <span className="first-run-field-hint subtle">填写 API 密钥后才能测试连接；也可以点“先看看 / 跳过”稍后在设置里配置。</span>}
          </div>}

          {localProvider && <div className="first-run-local-hint">
            <Sparkles size={15} />
            <div><b>Ollama 本地不需要 API Key</b><span>先在本机启动 Ollama 并拉取一个模型（例如在终端执行 <code>ollama pull qwen2.5:7b</code>），再点下方“测试连接”。</span></div>
          </div>}

          {helpOpen && <div className="first-run-help" role="note">
            <b>没有 API Key？需要你自己准备接口</b>
            <p>Mingle AI 不提供、不内置、不代售任何 AI 账号、模型或额度。请自行到服务商官网注册并创建 API Key，产生的费用由你自行承担。若暂时不想配置，可以点右上角“先看看 / 跳过”进入主界面，稍后在「设置 → 模型与服务」里配置。</p>
            <div className="first-run-help-links">
              {FIRST_RUN_PROVIDER_PRESETS.filter((item) => item.keyUrl).map((item) => <div key={item.id} className="first-run-help-row">
                <b>{item.label}</b>
                <span>{item.keyUrl}</span>
                <button type="button" className="first-run-link" onClick={() => { try { window.open(item.keyUrl, '_blank', 'noopener'); } catch { /* ignore */ } }}>打开页面</button>
              </div>)}
            </div>
            <p className="first-run-help-note">Ollama 本地无需 Key，但需要先自行安装并启动 Ollama；打开网页会使用系统默认浏览器。</p>
          </div>}

          <button type="button" className="first-run-advanced-toggle" aria-expanded={state.advancedOpen} onClick={() => dispatch({ type: 'toggleAdvanced' })}>
            <span>高级字段（服务名称 / 接口地址 / 模型名称 / 请求路径）</span>
            <ChevronDown size={15} style={{ transform: state.advancedOpen ? 'none' : 'rotate(-90deg)', transition: 'transform .14s' }} />
          </button>

          {state.advancedOpen && <div className="first-run-advanced">
            <div className="first-run-field-grid">
              <label className="first-run-field">服务名称
                <input value={draft.name || ''} onChange={(event) => updateProviderField('name', event.target.value)} placeholder="例如：DeepSeek" autoComplete="off" />
              </label>
              <label className="first-run-field">模型名称
                <input value={draft.model || ''} onChange={(event) => updateProviderField('model', event.target.value)} placeholder={localProvider ? '例如：qwen2.5:7b' : '例如：deepseek-chat / gpt-4o-mini'} autoComplete="off" />
              </label>
              <label className="first-run-field full">接口地址
                <input
                  value={draft.baseUrl || ''}
                  onChange={(event) => updateProviderField('baseUrl', event.target.value)}
                  onBlur={() => {
                    const next = normalizeProviderBaseUrl(draft.baseUrl, draft.kind);
                    if (next && next !== draft.baseUrl) updateProviderField('baseUrl', next);
                  }}
                  placeholder="https://api.example.com（没有写路径时自动补 /v1）"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <label className="first-run-field full">聊天请求路径
                <input value={draft.chatPath || ''} onChange={(event) => updateProviderField('chatPath', event.target.value)} placeholder={localProvider ? '/api/chat' : '/v1/chat/completions（Gemini 留空自动）'} autoComplete="off" spellCheck={false} />
              </label>
            </div>
            <p className="first-run-field-hint">高级字段通常不用改：推荐接口已填好地址与模型。Ollama 默认 http://localhost:11434 与 /api/chat。</p>
          </div>}

          <p className="first-run-test-hint">测试会向所选接口发送一条极短的真实聊天请求（例如“请只回复：OK”）。在线接口可能产生极少量 token 费用；Ollama 本地不产生费用。</p>
          {state.testStatus === 'testing' && <div className="first-run-status checking" role="status" aria-live="polite"><LoaderCircle className="spin" size={15} /><span>正在发送极短测试请求…</span></div>}
          {state.testStatus === 'passed' && <div className="first-run-status passed" role="status" aria-live="polite"><Check size={15} /><span>{state.testMessage || '测试通过。'}</span></div>}
          {state.testStatus === 'failed' && <div className="first-run-status failed" role="alert" aria-live="assertive"><CircleAlert size={15} /><span>{state.testMessage || '测试失败，请检查接口设置。'}</span></div>}
        </div>
      </div>}

      {state.step === 2 && <div className="first-run-panel" aria-label="第 2 步：选择一个角色">
        <div className="first-run-panel-head">
          <h3><span className="first-run-step-chip">2</span>选择一个角色</h3>
          <p>用内置示例角色最快；也可以导入 SillyTavern / Mingle 角色卡，或者只填名字快速新建一个。示例角色由程序本地生成，不需要下载额外文件。</p>
        </div>

        {existingPersonas.length > 0 && <div className="first-run-existing">
          <div className="first-run-existing-head"><UserRound size={14} /><b>已有角色</b><span>点击直接使用</span></div>
          <div className="first-run-character-grid">
            {existingPersonas.map((item) => {
              const active = state.characterTab === 'sample' && state.selectedCharacter?.type === 'existing' && state.selectedCharacter.id === item.id;
              return <button
                key={item.id}
                type="button"
                className={`first-run-character ${active ? 'active' : ''}`}
                aria-pressed={active}
                onClick={() => selectCharacter({ type: 'existing', id: item.id })}
              >
                <AvatarBadge name={item.name} avatar={item.avatar} color={item.color} />
                <span className="first-run-character-copy"><b>{item.name || '未命名角色'}</b><small>{item.description || item.category || '角色卡'}</small></span>
                {active && <span className="first-run-character-check"><Check size={12} /></span>}
              </button>;
            })}
          </div>
        </div>}

        <div className="first-run-path-tabs" role="tablist" aria-label="选择角色方式">
          <button type="button" role="tab" aria-selected={state.characterTab === 'sample'} className={state.characterTab === 'sample' ? 'active' : ''} onClick={() => selectTab('sample')}><Sparkles size={14} />用示例角色开始</button>
          <button type="button" role="tab" aria-selected={state.characterTab === 'import'} className={state.characterTab === 'import' ? 'active' : ''} onClick={() => selectTab('import')}><Upload size={14} />导入角色卡</button>
          <button type="button" role="tab" aria-selected={state.characterTab === 'new'} className={state.characterTab === 'new' ? 'active' : ''} onClick={() => selectTab('new')}><Plus size={14} />新建角色</button>
        </div>

        {state.characterTab === 'sample' && <div className="first-run-character-grid sample" role="group" aria-label="示例角色">
          {SAMPLE_CHARACTERS.map((item) => {
            const active = state.characterTab === 'sample' && state.selectedCharacter?.type === 'sample' && state.selectedCharacter.key === item.sampleKey;
            return <button
              key={item.id}
              type="button"
              className={`first-run-character ${active ? 'active' : ''}`}
              aria-pressed={active}
              onClick={() => selectCharacter({ type: 'sample', key: item.sampleKey })}
            >
              <AvatarBadge name={item.name} color={item.color} />
              <span className="first-run-character-copy">
                <b>{item.name}</b>
                <small>{item.description}</small>
                <span className="first-run-character-tags">{(item.personality || []).slice(0, 3).map((tag) => <em key={tag}>{tag}</em>)}<em>{item.greetings?.length || 0} 条开场白</em></span>
              </span>
              {active && <span className="first-run-character-check"><Check size={12} /></span>}
            </button>;
          })}
        </div>}

        {state.characterTab === 'import' && <div className="first-run-import">
          <input ref={fileRef} type="file" accept=".png,.json,.charx,image/png,application/json,application/zip" hidden onChange={(event) => { void handleImportFile(event); }} />
          <div className="first-run-import-card">
            <span className="first-run-import-icon"><Upload size={20} /></span>
            <div>
              <b>导入自己的角色卡</b>
              <p>支持 SillyTavern / Character Card V2、V3 的 PNG 或 JSON，以及 V3 .charx 和 Mingle JSON；角色卡自带的世界书会自动创建并启用。</p>
              <button type="button" className="save-button" onClick={() => fileRef.current?.click()} disabled={importBusy}>{importBusy ? <LoaderCircle className="spin" size={14} /> : <Upload size={14} />}{importBusy ? '正在读取角色卡…' : '选择角色卡文件'}</button>
              <span className="first-run-field-hint">不会上传到网络，只在本机读取。当前向导先使用第一个角色，多个角色可在角色中心继续导入。</span>
            </div>
          </div>
          {importError && <div className="first-run-status failed" role="alert"><CircleAlert size={15} /><span>{importError}</span></div>}
          {importedPayload && <div className="first-run-import-done">
            <div className="first-run-import-done-head"><Check size={15} /><b>已读取角色「{importedPayload.persona?.name || '未命名角色'}」</b></div>
            {importedPayload.worldBook && <p>自带世界书「{importedPayload.worldBook.name || '角色世界书'}」（{importedPayload.worldBook.entries?.length || 0} 条，将自动启用）。</p>}
            {(importedPayload.report?.warnings || []).slice(0, 3).map((item, index) => <p key={index} className="warning">{item}</p>)}
            <p>点击下方「下一步：第一句话」进入新会话。</p>
          </div>}
        </div>}

        {state.characterTab === 'new' && <div className="first-run-new">
          <div className="first-run-field-grid">
            <label className="first-run-field">角色名称（必填）
              <input value={state.newCharacter.name} onChange={(event) => dispatch({ type: 'newField', field: 'name', value: event.target.value })} placeholder="例如：林夏 / 灵感搭档" autoComplete="off" autoFocus />
            </label>
            <label className="first-run-field">一句话设定
              <input value={state.newCharacter.description} onChange={(event) => dispatch({ type: 'newField', field: 'description', value: event.target.value })} placeholder="这个角色是谁、和你是什么关系" autoComplete="off" />
            </label>
            <label className="first-run-field full">说话风格
              <input value={state.newCharacter.speakingStyle} onChange={(event) => dispatch({ type: 'newField', field: 'speakingStyle', value: event.target.value })} placeholder="用逗号分隔，例如：温柔，理性，说话简短" autoComplete="off" />
            </label>
          </div>
          <p className="first-run-new-hint">只填角色名称也能保存：没有填写开场白或角色指令时，会自动生成基础开场白和角色指令，保证进入聊天后可以直接开口。保存后可在角色中心继续编辑头像、表情、示例对话等。</p>
          <button type="button" className="first-run-advanced-toggle" aria-expanded={state.newAdvancedOpen} onClick={() => dispatch({ type: 'toggleNewAdvanced' })}>
            <span>高级选项（角色指令 / 开场白 / 分类 / 标识颜色）</span>
            <ChevronDown size={15} style={{ transform: state.newAdvancedOpen ? 'none' : 'rotate(-90deg)', transition: 'transform .14s' }} />
          </button>
          {state.newAdvancedOpen && <div className="first-run-advanced">
            <label className="first-run-field">角色指令（系统提示词，留空自动生成）
              <textarea rows={4} value={state.newCharacter.systemPrompt} onChange={(event) => dispatch({ type: 'newField', field: 'systemPrompt', value: event.target.value })} placeholder="描述角色身份、性格、知识范围和回复方式；留空会按名称、一句话设定和说话风格自动生成。" />
            </label>
            <label className="first-run-field">开场白（留空自动生成）
              <textarea rows={3} value={state.newCharacter.greeting} onChange={(event) => dispatch({ type: 'newField', field: 'greeting', value: event.target.value })} placeholder="新对话开始时角色说的第一句话；留空会生成一句通用开场白。" />
            </label>
            <div className="first-run-field-grid">
              <label className="first-run-field">分类
                <input value={state.newCharacter.category} onChange={(event) => dispatch({ type: 'newField', field: 'category', value: event.target.value })} placeholder="例如：生活 / 通用" autoComplete="off" />
              </label>
              <div className="first-run-field">
                <span>标识颜色</span>
                <div className="first-run-swatches">
                  {CHARACTER_COLORS.map((color) => <button
                    type="button"
                    key={color}
                    className={state.newCharacter.color === color ? 'picked' : ''}
                    style={{ '--swatch': color }}
                    title={`选择颜色 ${color}`}
                    aria-label={`选择颜色 ${color}`}
                    aria-pressed={state.newCharacter.color === color}
                    onClick={() => dispatch({ type: 'newField', field: 'color', value: color })}
                  />)}
                </div>
              </div>
            </div>
          </div>}
        </div>}

        {actionError && <div className="first-run-status failed" role="alert"><CircleAlert size={15} /><span>{actionError}</span></div>}
      </div>}

      {state.step === 3 && <div className="first-run-panel first-run-entering" role="status">
        <LoaderCircle className="spin" size={18} /><span>正在进入聊天并准备第一句话…</span>
      </div>}

      <footer className="first-run-foot">
        <div className="first-run-foot-left">
          {state.step > 1 && <button type="button" className="test-button" onClick={() => { setActionError(''); dispatch({ type: 'goBack' }); }}><ArrowLeft size={14} />上一步</button>}
          {state.step === 1 && <button type="button" className="first-run-link" onClick={openFullSettings}><Link2 size={13} />需要 Anthropic 或其他接口？打开完整设置</button>}
          {state.step === 2 && <span className="first-run-foot-note">选好后会进入带开场白的新会话。</span>}
        </div>
        <div className="first-run-foot-right">
          <button type="button" className="test-button" onClick={handleSkip}>暂时跳过</button>
          <button type="button" className="save-button first-run-primary" onClick={() => { void handlePrimary(); }} disabled={primaryDisabled} title={primaryTitle}>
            {testing ? <LoaderCircle className="spin" size={15} /> : state.step === 1 && state.testStatus !== 'passed' ? <Sparkles size={15} /> : <ArrowRight size={15} />}
            {primaryLabel}
          </button>
        </div>
      </footer>
    </section>
  </div>;
}

export default FirstRunSetup;
