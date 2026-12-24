import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Copy, Dices, Download, ImagePlus, Info, LoaderCircle, Maximize2, Minimize2, Minus, Plus, RefreshCw, Save, Search, Send, SlidersHorizontal, Smile, Trash2, UserRound, Users, Wallpaper, X } from 'lucide-react';
import { SmoothImage } from './SmoothImage.jsx';
import { DEFAULT_PRESET_ID, DEFAULT_PRESET_NAME, resolveSessionPreset } from './library.js';
import { useModalA11y } from './modalA11y.js';

/* ---------- 模型列表缓存（按接口配置缓存 5 分钟，ModelPicker 与 SessionSettingsModal 共用） ---------- */
const MODEL_CACHE_TTL_MS = 5 * 60 * 1000;
const modelListCache = new Map();
const modelRequests = new Map();
const EMPTY_LIST = [];

function providerCacheKey(provider) {
  if (!provider) return '';
  return [provider.id || '', provider.baseUrl || '', provider.kind || '', provider.modelsPath || ''].join('\u0001');
}

function readCachedModels(provider, options = {}) {
  const { allowStale = false } = options;
  const entry = modelListCache.get(providerCacheKey(provider));
  if (!entry) return null;
  if (!allowStale && Date.now() - entry.fetchedAt > MODEL_CACHE_TTL_MS) return null;
  return entry.models;
}

function normalizeModelList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const result = [];
  for (const item of list) {
    const name = typeof item === 'string' ? item.trim() : '';
    if (!name || seen.has(name)) continue;
    seen.add(name);
    result.push(name);
  }
  return result;
}

function requestProviderModels(provider, options = {}) {
  const { force = false } = options;
  const key = providerCacheKey(provider);
  if (!force) {
    const cached = readCachedModels(provider);
    if (cached) return Promise.resolve(cached);
  }
  const pending = modelRequests.get(key);
  if (pending) return pending;
  const request = Promise.resolve()
    .then(() => {
      if (!window.mingle?.listModels) throw new Error('当前环境不支持获取模型列表。');
      return window.mingle.listModels(provider);
    })
    .then((list) => {
      const models = normalizeModelList(list);
      modelListCache.set(key, { models, fetchedAt: Date.now() });
      return models;
    })
    .finally(() => {
      if (modelRequests.get(key) === request) modelRequests.delete(key);
    });
  // 共享请求可能暂时没有调用方接收（例如组件卸载后），这里兜底避免未处理的 Promise 拒绝。
  request.catch(() => {});
  modelRequests.set(key, request);
  return request;
}

function initialModelState(provider, previous) {
  const key = providerCacheKey(provider);
  if (!provider?.baseUrl) return { key, models: [], loading: false, error: '未填写接口地址' };
  const fresh = readCachedModels(provider);
  if (fresh) return { key, models: fresh, loading: false, error: '' };
  const stale = readCachedModels(provider, { allowStale: true });
  return {
    key,
    models: previous && previous.key === key ? previous.models : (stale || []),
    loading: true,
    error: '',
  };
}

function buildModelStates(providers) {
  const next = {};
  for (const provider of providers) next[provider.id] = initialModelState(provider);
  return next;
}

export function SessionSettingsModal({ session, providers, presets = [], settings, onClose, onSave, onSettings }) {
  const providerList = Array.isArray(providers) ? providers : [];
  const chatProviders = providerList.filter((item) => item.type === 'chat');
  const [providerId, setProviderId] = useState(session.providerId || '');
  const [model, setModel] = useState(session.model || '');
  const [presetId, setPresetId] = useState(() => resolveSessionPreset(presets, session.presetId)?.id || '');
  const [models, setModels] = useState([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsError, setModelsError] = useState('');
  const [manualModelMode, setManualModelMode] = useState(false);
  const [temperature, setTemperature] = useState(session.temperature ?? '');
  const [maxTokens, setMaxTokens] = useState(session.maxTokens ?? '');
  const [ttsRate, setTtsRate] = useState(settings.ttsRate ?? 1);
  const [error, setError] = useState('');
  const requestIdRef = useRef(0);
  const mountedRef = useRef(true);
  const dialogRef = useRef(null);
  const firstFieldRef = useRef(null);

  // Esc 由 App.jsx 的全局弹窗关闭逻辑统一处理（避免一次 Esc 触发两次 onClose）；这里负责初始焦点、焦点陷阱与关闭后恢复。
  useModalA11y({ onClose, containerRef: dialogRef, initialFocusRef: firstFieldRef, closeOnEscape: false });

  const selectedProvider = chatProviders.find((item) => item.id === providerId);
  const selectedProviderKey = providerCacheKey(selectedProvider);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
    };
  }, []);

  function fetchModels(provider, options = {}) {
    const { force = false } = options;
    if (!provider?.baseUrl) {
      requestIdRef.current += 1;
      setModels([]);
      setLoadingModels(false);
      setModelsError(provider ? '该接口未填写接口地址。' : '');
      return;
    }
    const requestId = ++requestIdRef.current;
    setLoadingModels(true);
    setModelsError('');
    requestProviderModels(provider, { force })
      .then((list) => {
        if (!mountedRef.current || requestIdRef.current !== requestId) return;
        setModels(list);
        setModelsError('');
      })
      .catch((err) => {
        if (!mountedRef.current || requestIdRef.current !== requestId) return;
        setModelsError(err?.message || String(err) || '未知错误');
      })
      .finally(() => {
        if (!mountedRef.current || requestIdRef.current !== requestId) return;
        setLoadingModels(false);
      });
  }

  useEffect(() => {
    if (!selectedProvider?.baseUrl) {
      requestIdRef.current += 1;
      setModels([]);
      setLoadingModels(false);
      setModelsError(selectedProvider ? '该接口未填写接口地址。' : '');
      return undefined;
    }
    const cached = readCachedModels(selectedProvider);
    if (cached) {
      requestIdRef.current += 1;
      setModels(cached);
      setLoadingModels(false);
      setModelsError('');
      return undefined;
    }
    const stale = readCachedModels(selectedProvider, { allowStale: true });
    setModels(stale || []);
    fetchModels(selectedProvider, { force: false });
    return undefined;
  }, [selectedProviderKey]);

  function save() {
    const temp = temperature === '' ? null : Number(temperature);
    const tokens = maxTokens === '' ? null : Number(maxTokens);
    if (temp !== null && (Number.isNaN(temp) || temp < 0 || temp > 2)) { setError('温度需要在 0 到 2 之间。'); return; }
    if (tokens !== null && (Number.isNaN(tokens) || tokens < 64 || tokens > 200000)) { setError('最大输出长度需要在 64 到 200000 之间。'); return; }
    const rate = Number(ttsRate) || 1;
    const chosenPresetId = resolveSessionPreset(presets, presetId)?.id || DEFAULT_PRESET_ID;
    onSave({ providerId, model: model.trim(), presetId: chosenPresetId, temperature: temp, maxTokens: tokens });
    onSettings({ ttsRate: Math.min(2, Math.max(0.5, rate)) });
    onClose();
  }

  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={dialogRef} tabIndex={-1} className="persona-dialog session-dialog" role="dialog" aria-modal="true" aria-label="模型与参数">
      <header className="dialog-head"><div className="dialog-icon"><SlidersHorizontal size={18} /></div><div><h2>模型与参数</h2><p>只对当前会话生效；留空则跟随全局设置。</p></div><button type="button" className="icon-button" onClick={onClose} title="关闭" aria-label="关闭"><X size={18} /></button></header>
      <div className="persona-form">
        <label>模型接口
          <select ref={firstFieldRef} value={providerId} onChange={(event) => { setProviderId(event.target.value); setModel(''); }}>
            <option value="">跟随默认接口</option>
            {chatProviders.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.model}</option>)}
          </select>
        </label>
        <div className="session-preset-field">
          <div className="session-preset-head">
            <span>对话预设 <em>必选</em></span>
            <small>打勾选择一个预设；未选时默认使用「{DEFAULT_PRESET_NAME}」</small>
          </div>
          <div className="session-preset-list" role="radiogroup" aria-label="对话预设（必选）">
            {presets.map((item) => {
              const checked = presetId === item.id;
              return <label className={`session-preset-option ${checked ? 'active' : ''}`} key={item.id}>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => setPresetId(item.id)}
                  aria-label={`选择预设 ${item.name}`}
                />
                <span className="tick-box" aria-hidden="true"><Check size={12} strokeWidth={3.2} /></span>
                <span className="session-preset-copy">
                  <b>{item.name}{item.temperature !== null && item.temperature !== undefined ? <i> · 温度 {item.temperature}</i> : null}</b>
                  <small>{item.description || `${(item.entries || []).length} 条条目`}</small>
                </span>
                {item.id === DEFAULT_PRESET_ID && <em className="session-preset-tag">默认</em>}
                {item.id === session.presetId && <em className="session-preset-tag ghost">当前</em>}
              </label>;
            })}
          </div>
        </div>
        <div className="session-model-field">
          <div className="session-model-head">
            <label htmlFor="session-model-name">模型名称{loadingModels ? '（正在获取模型列表…）' : ''}</label>
            {manualModelMode && models.length > 0 && <button type="button" className="session-model-refresh" onClick={() => setManualModelMode(false)}>从列表选择</button>}
            {selectedProvider?.baseUrl && <button type="button" className="session-model-refresh" onClick={() => fetchModels(selectedProvider, { force: true })} disabled={loadingModels} title="重新获取模型列表"><RefreshCw size={12} className={loadingModels ? 'spin' : ''} />刷新列表</button>}
          </div>
          {manualModelMode ? (
            <input id="session-model-name" value={model} onChange={(event) => setModel(event.target.value)} placeholder={(selectedProvider || chatProviders.find((item) => item.id === settings.activeProviderId))?.model || '留空跟随接口默认模型'} />
          ) : (
            <select
              id="session-model-name"
              className="session-model-select"
              value={model}
              onChange={(event) => {
                const value = event.target.value;
                if (value === '__manual__') { setManualModelMode(true); return; }
                setModel(value);
              }}
            >
              <option value="">跟随接口默认模型</option>
              {model && !models.includes(model) && <option value={model}>{model}（当前）</option>}
              {models.map((item) => <option key={item} value={item}>{item}</option>)}
              <option value="__manual__">手动输入模型…</option>
            </select>
          )}
          {modelsError && <div className="session-model-error" role="alert">
            <span>获取模型列表失败：{modelsError}</span>
            {selectedProvider?.baseUrl && <button type="button" onClick={() => fetchModels(selectedProvider, { force: true })} disabled={loadingModels}><RefreshCw size={12} className={loadingModels ? 'spin' : ''} />重试</button>}
          </div>}
        </div>
        <div className="session-param-row">
          <label>温度（0-2）<input type="number" step="0.1" min="0" max="2" value={temperature} onChange={(event) => setTemperature(event.target.value)} placeholder={String(settings.temperature ?? 0.7)} /></label>
          <label>最大输出长度<input type="number" step="128" min="64" value={maxTokens} onChange={(event) => setMaxTokens(event.target.value)} placeholder={String(settings.maxTokens ?? 2048)} /></label>
        </div>
        <label>朗读语速（0.5-2）
          <input type="number" step="0.1" min="0.5" max="2" value={ttsRate} onChange={(event) => setTtsRate(event.target.value)} />
        </label>
        {error && <div className="form-error">{error}</div>}
      </div>
      <footer className="persona-actions">
        <button className="cancel-button" onClick={onClose}>取消</button>
        <button className="save-button" onClick={save}><Save size={15} />保存设置</button>
      </footer>
    </section>
  </div>;
}

export function ModelPicker({ providers = [], defaultProviderId, currentProviderId, currentModel, onClose, onSelect }) {
  const providerList = Array.isArray(providers) ? providers : [];
  const [modelStates, setModelStates] = useState(() => buildModelStates(providerList));
  const [query, setQuery] = useState('');
  const [manualModel, setManualModel] = useState('');
  const [manualProviderId, setManualProviderId] = useState('');
  const mountedRef = useRef(true);
  const requestIdsRef = useRef({});
  const activeKeysRef = useRef(new Map());
  const dialogRef = useRef(null);
  const providerKey = providerList.map((item) => providerCacheKey(item)).join('\u0002');

  // Esc 由 App.jsx 的全局弹窗关闭逻辑统一处理；这里负责初始焦点（搜索框 autoFocus 会被保留）、焦点陷阱与关闭后恢复。
  useModalA11y({ onClose, containerRef: dialogRef, closeOnEscape: false });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeKeysRef.current = new Map();
    };
  }, []);

  function loadGroup(provider, force = false) {
    if (!provider?.baseUrl) return;
    const id = provider.id;
    const key = providerCacheKey(provider);
    const requestId = (requestIdsRef.current[id] || 0) + 1;
    requestIdsRef.current[id] = requestId;
    setModelStates((prev) => {
      const old = prev[id];
      const stale = readCachedModels(provider, { allowStale: true });
      return {
        ...prev,
        [id]: {
          key,
          models: old && old.key === key ? old.models : (stale || []),
          loading: true,
          error: '',
        },
      };
    });
    requestProviderModels(provider, { force })
      .then((models) => {
        if (!mountedRef.current || requestIdsRef.current[id] !== requestId) return;
        if (activeKeysRef.current.get(id) !== key) return;
        setModelStates((prev) => ({ ...prev, [id]: { key, models, loading: false, error: '' } }));
      })
      .catch((err) => {
        if (!mountedRef.current || requestIdsRef.current[id] !== requestId) return;
        if (activeKeysRef.current.get(id) !== key) return;
        const message = err?.message || String(err) || '未知错误';
        setModelStates((prev) => {
          const old = prev[id];
          return { ...prev, [id]: { key, models: old && old.key === key ? old.models : [], loading: false, error: message } };
        });
      });
  }

  useEffect(() => {
    const keys = new Map();
    for (const provider of providerList) keys.set(provider.id, providerCacheKey(provider));
    activeKeysRef.current = keys;
    setModelStates((prev) => {
      const next = {};
      for (const provider of providerList) {
        const key = providerCacheKey(provider);
        const old = prev[provider.id];
        if (!provider.baseUrl) { next[provider.id] = { key, models: [], loading: false, error: '未填写接口地址' }; continue; }
        const fresh = readCachedModels(provider);
        if (fresh) { next[provider.id] = { key, models: fresh, loading: false, error: '' }; continue; }
        if (old && old.key === key && old.loading) { next[provider.id] = old; continue; }
        const stale = readCachedModels(provider, { allowStale: true });
        next[provider.id] = { key, models: old && old.key === key ? old.models : (stale || []), loading: true, error: '' };
      }
      return next;
    });
    for (const provider of providerList) {
      if (!provider.baseUrl) continue;
      if (readCachedModels(provider)) {
        // 缓存仍新鲜：作废该接口可能残留的旧请求回调，不再发起网络请求。
        requestIdsRef.current[provider.id] = (requestIdsRef.current[provider.id] || 0) + 1;
        continue;
      }
      loadGroup(provider, false);
    }
    return () => { activeKeysRef.current = new Map(); };
  }, [providerKey]);

  const q = query.trim().toLowerCase();
  const activeProviderId = currentProviderId || defaultProviderId;
  const followingDefault = !currentProviderId && !currentModel;
  function groupStateFor(provider) {
    const key = providerCacheKey(provider);
    const stored = modelStates[provider.id];
    return stored && stored.key === key ? stored : initialModelState(provider);
  }
  const totalModels = providerList.reduce((sum, provider) => sum + (groupStateFor(provider).models?.length || 0), 0);
  const matchedCount = providerList.reduce((sum, provider) => {
    const models = groupStateFor(provider).models || [];
    return sum + (q ? models.filter((item) => item.toLowerCase().includes(q)).length : models.length);
  }, 0);
  const manualProvider = providerList.find((item) => manualProviderId && item.id === manualProviderId)
    || providerList.find((item) => currentProviderId && item.id === currentProviderId)
    || providerList.find((item) => defaultProviderId && item.id === defaultProviderId)
    || providerList.find((item) => item.baseUrl)
    || providerList[0]
    || null;
  const trimmedManualModel = manualModel.trim();
  const hasRefreshable = providerList.some((item) => item.baseUrl);
  const anyLoading = providerList.some((item) => item.baseUrl && modelStates[item.id]?.loading);

  function refreshAll() {
    for (const provider of providerList) {
      if (provider.baseUrl) loadGroup(provider, true);
    }
  }

  function submitManualModel(event) {
    event.preventDefault();
    if (!manualProvider || !trimmedManualModel) return;
    onSelect?.({ providerId: manualProvider.id, model: trimmedManualModel });
  }

  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={dialogRef} tabIndex={-1} className="persona-dialog model-picker-dialog" role="dialog" aria-modal="true" aria-label="选择模型">
      <header className="dialog-head">
        <div className="dialog-icon"><SlidersHorizontal size={18} /></div>
        <div><h2>选择模型</h2><p>共 {providerList.length} 个聊天接口 · 选择结果只对当前会话生效</p></div>
        <button type="button" className="icon-button" onClick={onClose} title="关闭" aria-label="关闭"><X size={18} /></button>
      </header>
      <div className="model-picker-tools">
        <div className="model-picker-search"><Search size={14} aria-hidden="true" /><input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索模型名称，例如 gemini / 备用" aria-label="搜索模型" /></div>
        <button type="button" className="model-picker-refresh-all" onClick={refreshAll} disabled={!hasRefreshable || anyLoading} title="强制刷新全部接口的模型列表"><RefreshCw size={13} className={anyLoading ? 'spin' : ''} />刷新全部</button>
      </div>
      <form className="model-picker-manual" onSubmit={submitManualModel}>
        <div className="model-picker-manual-head">
          <b>手动指定模型</b>
          <span>{manualProvider ? `将用于：${manualProvider.name || manualProvider.id || '当前接口'}` : '没有可用的聊天接口，请先在设置中添加接口。'}</span>
        </div>
        <div className="model-picker-manual-row">
          <select
            className="model-picker-manual-provider"
            value={manualProvider?.id || ''}
            onChange={(event) => setManualProviderId(event.target.value)}
            disabled={!providerList.length}
            aria-label="手动模型使用的接口"
          >
            {!providerList.length && <option value="">无接口</option>}
            {providerList.map((provider) => <option key={provider.id} value={provider.id}>{provider.name || provider.id}</option>)}
          </select>
          <input value={manualModel} onChange={(event) => setManualModel(event.target.value)} placeholder={manualProvider ? '输入模型名称，例如 gpt-4.1-mini' : '请先添加聊天接口'} disabled={!manualProvider} aria-label="手动指定模型名称" />
          <button type="submit" disabled={!manualProvider || !trimmedManualModel} title={manualProvider ? '使用手动输入的模型' : '没有可用的聊天接口'}>使用</button>
        </div>
      </form>
      <div className="model-picker-list">
        <button className={`model-picker-item ${followingDefault ? 'active' : ''}`} onClick={() => onSelect({ providerId: '', model: '' })}>
          <span><b>跟随默认接口与模型</b><small>使用设置里当前启用的接口</small></span>
          {followingDefault && <Check size={15} />}
        </button>
        {providerList.map((provider) => {
          const group = groupStateFor(provider);
          const groupModels = group.models || [];
          const visible = q ? groupModels.filter((item) => item.toLowerCase().includes(q)) : groupModels;
          if (q && !visible.length && !group.loading && !group.error) return null;
          const isActiveProvider = provider.id === activeProviderId;
          return <div className="model-picker-group" key={provider.id}>
            <div className="model-picker-group-head">
              <span>{provider.name}</span>
              {isActiveProvider && <em>当前接口</em>}
              <small>{groupModels.length} 个模型</small>
              {provider.baseUrl && <button type="button" className="model-picker-group-refresh" onClick={() => loadGroup(provider, true)} disabled={group.loading} title="刷新该接口的模型列表" aria-label={`刷新 ${provider.name || '接口'} 的模型列表`}><RefreshCw size={12} className={group.loading ? 'spin' : ''} />刷新</button>}
            </div>
            {group.loading && <div className="model-picker-state"><LoaderCircle className="spin" size={15} />正在获取模型列表…</div>}
            {group.error && <div className="model-picker-error" role="alert">
              <span>获取模型列表失败：{group.error}</span>
              {provider.baseUrl && <button type="button" className="model-picker-retry" onClick={() => loadGroup(provider, true)} disabled={group.loading}><RefreshCw size={12} className={group.loading ? 'spin' : ''} />重试</button>}
            </div>}
            {!group.loading && !group.error && !visible.length && <div className="model-picker-state">没有匹配的模型</div>}
            {visible.map((item) => {
              const active = !followingDefault && isActiveProvider && (currentModel ? currentModel === item : provider.model === item);
              return <button key={`${provider.id}-${item}`} className={`model-picker-item ${active ? 'active' : ''}`} onClick={() => onSelect({ providerId: provider.id === defaultProviderId && !currentProviderId ? '' : provider.id, model: item })}>
                <span><b>{item}</b>{provider.model === item && <small>接口默认模型</small>}</span>
                {active && <Check size={15} />}
              </button>;
            })}
          </div>;
        })}
      </div>
      <footer className="model-picker-foot"><span>共 {totalModels} 个模型{q ? `，匹配 ${matchedCount} 个` : ''}</span><span>点击即可切换</span></footer>
    </section>
  </div>;
}

export function PersonaPicker({ personas = EMPTY_LIST, currentPersonaId = '', onSelect, onClose, onManage }) {
  const [query, setQuery] = useState('');
  const dialogRef = useRef(null);
  // Esc 由 App.jsx 的全局弹窗关闭逻辑统一处理（原组件自带的 window 监听已移除以避免重复触发）。
  useModalA11y({ onClose, containerRef: dialogRef, closeOnEscape: false });
  const source = Array.isArray(personas) ? personas : EMPTY_LIST;
  const personaList = source.filter((item) => item && typeof item === 'object');
  const q = query.trim().toLowerCase();
  const filtered = q
    ? personaList.filter((persona) => {
      const tags = [
        ...(Array.isArray(persona.personality) ? persona.personality : []),
        ...(Array.isArray(persona.tags) ? persona.tags : []),
      ];
      return [persona.name, persona.description, persona.category, ...tags]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q);
    })
    : personaList;

  function renderAvatar(persona) {
    const name = String(persona?.name || '?');
    const initial = Array.from(name.trim())[0] || '?';
    if (persona?.avatar) {
      return <span className="persona-pick-avatar"><img src={persona.avatar} alt="" loading="lazy" /></span>;
    }
    const style = /^#[0-9a-f]{6}$/i.test(String(persona?.color || ''))
      ? { background: persona.color, color: '#fff' }
      : { background: 'var(--t-accent, #337f74)', color: 'var(--t-accent-ink, #fff)' };
    return <span className="persona-pick-avatar persona-pick-avatar-fallback" style={style} aria-hidden="true">{initial}</span>;
  }

  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}>
    <section ref={dialogRef} tabIndex={-1} className="persona-dialog persona-picker-dialog" role="dialog" aria-modal="true" aria-label="切换角色">
      <header className="dialog-head">
        <div className="dialog-icon"><UserRound size={18} /></div>
        <div><h2>切换角色</h2><p>切换后当前会话将使用所选角色卡继续对话</p></div>
        <button type="button" className="icon-button" onClick={() => onClose?.()} title="关闭" aria-label="关闭"><X size={18} /></button>
      </header>
      <div className="persona-pick-search">
        <Search size={14} aria-hidden="true" />
        <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索角色名称、简介、分类或标签" aria-label="搜索角色" />
        {query && <button type="button" className="persona-pick-clear" onClick={() => setQuery('')} title="清空搜索" aria-label="清空搜索"><X size={13} /></button>}
      </div>
      <div className="persona-pick-list">
        {!personaList.length ? <div className="persona-pick-empty">
          <div className="persona-pick-empty-icon"><Users size={22} /></div>
          <b>还没有角色卡</b>
          <span>创建或导入角色卡后，就可以在这里为当前会话切换角色。</span>
          <button type="button" className="persona-pick-manage primary" onClick={() => onManage?.()}><Users size={14} />管理角色卡</button>
        </div> : !filtered.length ? <div className="persona-pick-empty">
          <div className="persona-pick-empty-icon"><Search size={20} /></div>
          <b>没有找到匹配的角色</b>
          <span>没有角色匹配“{query.trim()}”，换个关键词或清空搜索试试。</span>
          <button type="button" className="persona-pick-manage" onClick={() => setQuery('')}>清空搜索</button>
        </div> : filtered.map((persona) => {
          const isCurrent = Boolean(currentPersonaId) && persona.id === currentPersonaId;
          const tags = [
            ...(Array.isArray(persona.personality) ? persona.personality : []),
            ...(Array.isArray(persona.tags) ? persona.tags : []),
          ].filter(Boolean);
          return <button type="button" key={persona.id || persona.name} className={`persona-pick-item ${isCurrent ? 'active' : ''}`} onClick={() => onSelect?.(persona)} aria-current={isCurrent ? 'true' : undefined}>
            {renderAvatar(persona)}
            <span className="persona-pick-copy">
              <span className="persona-pick-title"><b>{persona.name || '未命名角色'}</b>{isCurrent && <em>当前角色</em>}</span>
              <small>{persona.description || '暂无简介'}</small>
              {(persona.category || tags.length > 0) && <span className="persona-pick-meta">
                {persona.category && <span className="persona-pick-chip">{persona.category}</span>}
                {tags.slice(0, 2).map((tag, index) => <span className="persona-pick-tag" key={`${tag}-${index}`}>{tag}</span>)}
              </span>}
            </span>
            {isCurrent && <Check size={15} className="persona-pick-check" />}
          </button>;
        })}
      </div>
      <footer className="persona-pick-foot">
        <span>{personaList.length ? `共 ${personaList.length} 个角色${q ? `，匹配 ${filtered.length} 个` : ''}` : '暂无角色'}</span>
        <div className="persona-pick-actions">
          {personaList.length > 0 && <button type="button" className="persona-pick-manage" onClick={() => onManage?.()}><Users size={13} />管理角色卡</button>}
          <button type="button" className="cancel-button" onClick={() => onClose?.()}>关闭</button>
        </div>
      </footer>
    </section>
  </div>;
}

function imageDetailTime(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('zh-CN');
}

function hasImageValue(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

export function ImageDetailModal({
  image,
  onClose,
  onSave,
  onDelete,
  onRedrawSame,
  onRedrawNewSeed,
  onUseAsReference,
  onLoadParams,
  onSendToChat,
  onSetAsAvatar,
  onSetAsEmotion,
  onSetAsBackground,
  onPrev = null,
  onNext = null,
  positionText = '',
}) {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [naturalSize, setNaturalSize] = useState(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const copyTimerRef = useRef(null);
  const stageRef = useRef(null);
  const dialogRef = useRef(null);
  const zoomRef = useRef(1);
  const panRef = useRef({ x: 0, y: 0 });
  const dragRef = useRef(null);
  const fullscreenRef = useRef(false);
  const src = image.dataUrl || (image.file ? `mingle-image://images/${encodeURIComponent(image.file)}?v=3` : image.url || '');
  const promptText = String(image.prompt || '');
  const hasPrompt = promptText.trim().length > 0;
  const negativeText = String(image.negativePrompt || '');
  const hasNegative = negativeText.trim().length > 0;
  const titleText = hasImageValue(image.title) ? String(image.title) : '';
  const createdText = imageDetailTime(image.createdAt) || (hasImageValue(image.generationTime) ? String(image.generationTime) : '');
  const naturalWidth = naturalSize?.src === src ? naturalSize.width : '';
  const naturalHeight = naturalSize?.src === src ? naturalSize.height : '';
  const width = image.width || naturalWidth || '';
  const height = image.height || naturalHeight || '';
  const sizeText = width || height ? `${width || '—'}×${height || '—'}` : '';
  const longPrompt = promptText.length > 100 || promptText.split(/\r?\n/).length > 4;
  const gridItems = [];
  if (sizeText) gridItems.push(['尺寸', sizeText]);
  if (hasImageValue(image.providerName)) gridItems.push(['接口', image.providerName]);
  if (hasImageValue(image.model)) gridItems.push(['模型', image.model]);
  if (hasImageValue(image.workflowName)) gridItems.push(['工作流', image.workflowName]);
  if (Array.isArray(image.characters) && image.characters.length) gridItems.push(['角色', image.characters.join('、')]);
  // T34 角色外观档案：记录本图引用的档案角色（旧图片没有该字段时不显示）
  if (Array.isArray(image.appearanceNames) && image.appearanceNames.length) gridItems.push(['角色外观', image.appearanceNames.join('、')]);
  // T32 起出图提示词统一为标签风格；旧图片数据里的 moss 也按通用标签展示，不再出现 Moss 自然语言
  if (hasImageValue(image.promptMode)) gridItems.push(['提示词风格', '通用标签']);
  // T33 剧情阶段：只在有记录时显示（旧图片/图片工作室手动生成没有该字段）
  if (image.storyStage && hasImageValue(image.storyStage.label)) gridItems.push(['剧情阶段', String(image.storyStage.label)]);
  if (image.upscaleEnabled !== undefined) gridItems.push(['放大', image.upscaleEnabled === false ? '关闭（基准尺寸）' : '开启']);
  if (hasImageValue(image.steps)) gridItems.push(['步数', image.steps]);
  if (hasImageValue(image.cfg)) gridItems.push(['CFG', image.cfg]);
  if (hasImageValue(image.sampler)) gridItems.push(['采样器', image.sampler]);
  if (hasImageValue(image.scheduler)) gridItems.push(['调度器', image.scheduler]);
  if (hasImageValue(image.seed)) gridItems.push(['种子', image.seed]);
  if (hasImageValue(image.denoise)) gridItems.push(['降噪', image.denoise]);
  if (createdText) gridItems.push(['生成时间', createdText]);

  const syncView = (nextZoom, nextPan) => {
    zoomRef.current = nextZoom;
    panRef.current = nextPan;
    setZoom(nextZoom);
    setPan(nextPan);
  };
  const resetView = () => syncView(1, { x: 0, y: 0 });
  const clampPan = (x, y, scale) => {
    const rect = stageRef.current?.getBoundingClientRect();
    const maxX = rect ? (rect.width * (scale - 1)) / 2 : 0;
    const maxY = rect ? (rect.height * (scale - 1)) / 2 : 0;
    return { x: Math.max(-maxX, Math.min(maxX, x)), y: Math.max(-maxY, Math.min(maxY, y)) };
  };
  /** 以鼠标位置为锚点缩放；scale=1 为适应屏幕，最大 8 倍。 */
  const applyZoom = (nextScale, clientX, clientY) => {
    const current = zoomRef.current;
    const clamped = Math.min(8, Math.max(1, nextScale));
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) { syncView(clamped, { x: 0, y: 0 }); return; }
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const px = (clientX === undefined ? cx : clientX) - cx;
    const py = (clientY === undefined ? cy : clientY) - cy;
    const ratio = clamped / current;
    let nextPan = clamped <= 1.0001
      ? { x: 0, y: 0 }
      : clampPan(px - ratio * (px - panRef.current.x), py - ratio * (py - panRef.current.y), clamped);
    syncView(clamped, nextPan);
  };

  useEffect(() => {
    setCopied(false);
    setCopyFailed(false);
    setExpanded(false);
    setInfoOpen(false);
    resetView();
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [image?.id, src]);

  useEffect(() => {
    fullscreenRef.current = fullscreen;
  }, [fullscreen]);

  // 全屏图片时隐藏应用顶部导航，并把遮罩提到最上层，避免顶部标签栏盖在全屏图上。
  useEffect(() => {
    const backdrop = dialogRef.current?.closest('.modal-backdrop');
    if (backdrop) backdrop.classList.toggle('is-image-fullscreen', fullscreen);
    document.body.classList.toggle('image-fullscreen-open', fullscreen);
    return () => {
      if (backdrop) backdrop.classList.remove('is-image-fullscreen');
      document.body.classList.remove('image-fullscreen-open');
    };
  }, [fullscreen]);

  useEffect(() => {
    if (!fullscreen) return undefined;
    // 全屏是纯图片模式：Esc / 双击图片退出全屏（不直接关闭查看器）
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      toggleFullscreen();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [fullscreen]);

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    if (fullscreenRef.current) {
      fullscreenRef.current = false;
      try { window.mingle?.setFullscreen?.(false); } catch { /* ignore */ }
    }
  }, []);

  // 左右方向键快捷切换上一张 / 下一张（全屏时也可用）
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'ArrowLeft' && onPrev) {
        event.preventDefault();
        event.stopImmediatePropagation();
        onPrev();
      } else if (event.key === 'ArrowRight' && onNext) {
        event.preventDefault();
        event.stopImmediatePropagation();
        onNext();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onPrev, onNext]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    const onWheel = (event) => {
      event.preventDefault();
      applyZoom(zoomRef.current * (event.deltaY < 0 ? 1.12 : 1 / 1.12), event.clientX, event.clientY);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [image?.id, src, fullscreen, infoOpen]);

  // Esc（退出全屏/关闭查看器）与 ←/→ 已由本组件及 App.jsx 处理，这里不重复绑定 Esc；
  // 仅补充焦点陷阱、初始聚焦容器与关闭后恢复触发元素。
  useModalA11y({ onClose: closeViewer, containerRef: dialogRef, initialFocus: 'container', closeOnEscape: false });

  async function toggleFullscreen() {
    const next = !fullscreen;
    fullscreenRef.current = next;
    setFullscreen(next);
    setInfoOpen(false);
    resetView();
    try { await window.mingle?.setFullscreen?.(next); } catch { /* ignore */ }
  }
  function closeViewer() {
    if (fullscreenRef.current) {
      fullscreenRef.current = false;
      try { window.mingle?.setFullscreen?.(false); } catch { /* ignore */ }
    }
    onClose?.();
  }
  function onStagePointerDown(event) {
    if (event.button !== 0 || zoomRef.current <= 1) return;
    event.preventDefault();
    dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, panX: panRef.current.x, panY: panRef.current.y };
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* ignore */ }
  }
  function onStagePointerMove(event) {
    const drag = dragRef.current;
    if (!drag) return;
    const next = clampPan(drag.panX + event.clientX - drag.x, drag.panY + event.clientY - drag.y, zoomRef.current);
    syncView(zoomRef.current, next);
  }
  function onStagePointerEnd(event) {
    if (!dragRef.current) return;
    dragRef.current = null;
    try { event?.currentTarget?.releasePointerCapture?.(event.pointerId); } catch { /* ignore */ }
  }

  async function handleCopyPrompt() {
    if (!hasPrompt) return;
    let ok = false;
    try {
      if (window.mingle?.copyText) {
        await window.mingle.copyText(promptText);
        ok = true;
      }
    } catch { ok = false; }
    if (!ok) {
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(promptText);
          ok = true;
        }
      } catch { ok = false; }
    }
    setCopied(ok);
    setCopyFailed(!ok);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      setCopied(false);
      setCopyFailed(false);
      copyTimerRef.current = null;
    }, 1600);
  }

  const runAction = (callback) => (event) => {
    event.stopPropagation();
    if (typeof callback === 'function') callback(image);
  };

  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) closeViewer(); }}>
    <section ref={dialogRef} tabIndex={-1} className={`image-detail-dialog${fullscreen ? ' is-fullscreen' : ''}${infoOpen ? ' info-open' : ''}`} role="dialog" aria-modal="true" aria-label="图片详情" onMouseDown={(event) => event.stopPropagation()}>
      {fullscreen && <div className="image-detail-fullscreen-controls" role="group" aria-label="全屏窗口控制">
        <button type="button" className="image-detail-win-btn" title="最小化窗口" aria-label="最小化窗口" onClick={() => { try { window.mingle?.minimizeWindow?.(); } catch { /* ignore */ } }}><Minus size={16} /></button>
        <button type="button" className="image-detail-win-btn" title="还原窗口（退出全屏）" aria-label="还原窗口（退出全屏）" onClick={() => { void toggleFullscreen(); }}><Minimize2 size={15} /></button>
        <button type="button" className="image-detail-win-btn close" title="关闭图片查看" aria-label="关闭图片查看" onClick={closeViewer}><X size={16} /></button>
      </div>}
      <header className="dialog-head image-detail-head">
        <div className="dialog-icon"><Download size={18} /></div>
        <div className="image-detail-head-copy"><h2>图片详情</h2><p>{createdText || '—'}{positionText ? ` · ${positionText}` : ''}</p></div>
        <div className="image-detail-head-actions">
          <button type="button" className={`image-detail-info-toggle${infoOpen ? ' is-active' : ''}`} onClick={() => { setInfoOpen((value) => !value); resetView(); }} title={infoOpen ? '收起图片信息' : '显示图片信息'} aria-label={infoOpen ? '收起图片信息' : '显示图片信息'} aria-pressed={infoOpen}><Info size={15} /><span>{infoOpen ? '收起信息' : '图片信息'}</span></button>
          <button type="button" className="image-detail-info-toggle image-detail-fullscreen-toggle" onClick={toggleFullscreen} title={fullscreen ? '退出全屏（Esc 也可关闭查看器）' : '全屏显示'} aria-label={fullscreen ? '退出全屏' : '全屏显示'}><Minimize2 size={15} style={{ display: fullscreen ? 'block' : 'none' }} /><Maximize2 size={15} style={{ display: fullscreen ? 'none' : 'block' }} /><span>{fullscreen ? '退出全屏' : '全屏'}</span></button>
          <button type="button" className="icon-button" onClick={closeViewer} title="关闭" aria-label="关闭"><X size={18} /></button>
        </div>
      </header>
      <div className="image-detail-body">
        <div
          ref={stageRef}
          className={`image-detail-stage${zoom > 1 ? ' is-zoomed' : ''}`}
          onDoubleClick={(event) => { if (!event.target.closest?.('.image-detail-zoom-bar')) toggleFullscreen(); }}
          onPointerDown={onStagePointerDown}
          onPointerMove={onStagePointerMove}
          onPointerUp={onStagePointerEnd}
          onPointerCancel={onStagePointerEnd}
          title={zoom > 1 ? '滚轮缩放，按住拖动平移，双击切换全屏' : '滚轮放大，双击切换全屏'}
        >
          <SmoothImage
            src={src}
            alt={titleText || promptText || '图片详情'}
            draggable={false}
            style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, transition: dragRef.current ? 'none' : 'transform .14s ease' }}
            onLoad={(event) => {
              const el = event.currentTarget;
              if (el?.naturalWidth && el?.naturalHeight) setNaturalSize({ src, width: el.naturalWidth, height: el.naturalHeight });
            }}
          />
          {onPrev && <button type="button" className="image-detail-nav prev" title="上一张（←）" aria-label="上一张" onClick={(event) => { event.stopPropagation(); onPrev(); }} onPointerDown={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}><ChevronLeft size={24} /></button>}
          {onNext && <button type="button" className="image-detail-nav next" title="下一张（→）" aria-label="下一张" onClick={(event) => { event.stopPropagation(); onNext(); }} onPointerDown={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}><ChevronRight size={24} /></button>}
          <div className="image-detail-zoom-bar" onPointerDown={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>
            <button type="button" onClick={() => applyZoom(zoomRef.current / 1.25)} disabled={zoom <= 1.0001} title="缩小" aria-label="缩小"><Minus size={14} /></button>
            <button type="button" className="zoom-value" onClick={resetView} title="点击适应屏幕" aria-label={`当前缩放 ${Math.round(zoom * 100)}%，点击适应屏幕`}>{Math.round(zoom * 100)}%</button>
            <button type="button" onClick={() => applyZoom(zoomRef.current * 1.25)} disabled={zoom >= 7.999} title="放大" aria-label="放大"><Plus size={14} /></button>
            <button type="button" className="zoom-fit" onClick={resetView} title="适应屏幕" aria-label="适应屏幕">适应</button>
          </div>
        </div>
        {infoOpen && !fullscreen && <aside className="image-detail-meta" aria-label="图片信息">
          {titleText && <div className="image-detail-title-row"><b>标题</b><span className="image-detail-title">{titleText}</span></div>}
          {hasPrompt && <div className="image-detail-prompt">
            <div className="image-detail-prompt-head">
              <b>提示词</b>
              <div className="image-detail-prompt-tools">
                {longPrompt && <button type="button" className="image-detail-text-toggle" onClick={(event) => { event.stopPropagation(); setExpanded((value) => !value); }}>{expanded ? '收起' : '展开'}</button>}
                <button type="button" className={`image-detail-copy-button${copied ? ' copied' : ''}${copyFailed ? ' failed' : ''}`} onClick={handleCopyPrompt} title="复制提示词">
                  {copied ? <><Check size={12} />已复制</> : copyFailed ? <><X size={12} />复制失败</> : <><Copy size={12} />复制提示词</>}
                </button>
              </div>
            </div>
            <p className={`image-detail-prompt-text${expanded ? ' is-expanded' : ''}`}>{promptText}</p>
          </div>}
          {hasNegative && <div className="image-detail-negative">
            <b>负向提示词</b>
            <p className="image-detail-negative-text">{negativeText}</p>
          </div>}
          {gridItems.length > 0 && <div className="image-detail-grid">
            {gridItems.map(([label, value]) => <div key={label}><b>{label}</b><span>{String(value)}</span></div>)}
          </div>}
        </aside>}
      </div>
      <footer className="persona-actions image-detail-actions">
        <div className="image-detail-action-groups">
          {(onRedrawSame || onRedrawNewSeed || onUseAsReference || onLoadParams) && <div className="image-detail-action-group image-detail-action-primary-group">
            {onRedrawSame && <button type="button" className="image-detail-action primary" onClick={runAction(onRedrawSame)}><RefreshCw size={13} />用相同参数再画</button>}
            {onRedrawNewSeed && <button type="button" className="image-detail-action primary" onClick={runAction(onRedrawNewSeed)}><Dices size={13} />换种子重画</button>}
            {onUseAsReference && <button type="button" className="image-detail-action primary" onClick={runAction(onUseAsReference)}><ImagePlus size={13} />作为参考图</button>}
            {onLoadParams && <button type="button" className="image-detail-action primary" onClick={runAction(onLoadParams)}><SlidersHorizontal size={13} />载入参数到工作室</button>}
          </div>}
          {(onSendToChat || onSetAsAvatar || onSetAsEmotion || onSetAsBackground) && <div className="image-detail-action-group image-detail-action-optional-group">
            {onSendToChat && <button type="button" className="image-detail-action" onClick={runAction(onSendToChat)}><Send size={13} />发送到聊天</button>}
            {onSetAsAvatar && <button type="button" className="image-detail-action" onClick={runAction(onSetAsAvatar)}><UserRound size={13} />设为角色头像</button>}
            {onSetAsEmotion && <button type="button" className="image-detail-action" onClick={runAction(onSetAsEmotion)}><Smile size={13} />设为表情</button>}
            {onSetAsBackground && <button type="button" className="image-detail-action" onClick={runAction(onSetAsBackground)}><Wallpaper size={13} />设为聊天背景</button>}
          </div>}
        </div>
        <div className="image-detail-action-group image-detail-action-secondary-group">
          {onDelete && <button type="button" className="cancel-button danger image-delete-button image-detail-action" onClick={runAction(onDelete)}><Trash2 size={14} />删除图片</button>}
          <button type="button" className="cancel-button image-detail-action" onClick={closeViewer}>关闭</button>
          {onSave && <button type="button" className="save-button image-detail-save image-detail-action" onClick={runAction(onSave)}><Download size={15} />保存图片</button>}
        </div>
      </footer>
    </section>
  </div>;
}
