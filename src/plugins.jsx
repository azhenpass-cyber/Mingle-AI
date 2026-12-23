import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, Download, FolderOpen, LoaderCircle, Plus, Puzzle, RefreshCw, Save, Search, Trash2, Upload, X } from 'lucide-react';
import { pluginHost, loadPluginI18n, computePluginConfig } from './pluginRuntime.js';
import { confirmDialog } from './confirm.js';
import {
  getPermissionInfo,
  getPluginPermissionStatus,
  permissionLabel,
  revokePluginGrant,
  setPluginGrant,
} from './pluginPermissions.js';
import './pluginPermissions.css';

export function usePluginRuntimeVersion() {
  return useSyncExternalStore(pluginHost.subscribe, pluginHost.getVersion, () => 0);
}

/** 挂载其中一个挂载点上的全部插件 HTML 片段。 */
export function PluginFragmentMount({ mount, message = null, isFirst = false, isLast = false }) {
  const hostRef = useRef(null);
  const version = usePluginRuntimeVersion();
  // epoch 只在插件运行时真正重建后变化；普通错误/配置通知只触发重渲染，不重挂片段 DOM。
  const epoch = pluginHost.getRuntimeEpoch();
  const role = message?.role || '';
  const defs = pluginHost.getFragmentsForMount(mount, { role, isFirst, isLast });
  const key = defs.map((def) => `${def.pluginId}:${def.fragmentId}`).join('|');
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const controller = new AbortController();
    let cancelled = false;
    host.innerHTML = '';
    (async () => {
      for (const def of defs) {
        if (cancelled || controller.signal.aborted) break;
        const wrap = document.createElement('div');
        wrap.className = 'plugin-fragment';
        wrap.dataset.pluginId = def.pluginId;
        wrap.dataset.fragmentId = def.fragmentId;
        host.appendChild(wrap);
        try { await pluginHost.mountFragment(def, wrap, { messageId: message?.id || null, signal: controller.signal }); }
        catch (error) { console.error(`[plugin:${def.pluginId}] fragment mount failed`, error); }
      }
    })();
    return () => { cancelled = true; controller.abort(); host.innerHTML = ''; };
  }, [mount, key, epoch, message?.id, role, isFirst, isLast]);
  // version 仅用于让挂载点在插件重新加载后刷新一次
  void version;
  return <div ref={hostRef} className={`plugin-fragments plugin-fragments-${String(mount).replace(/[^a-z0-9]+/gi, '-')}`} data-mount={mount} />;
}

function pluginCoverUrl(descriptor) {
  const cover = descriptor?.manifest?.cover;
  if (!cover) return '';
  const rel = String(cover).replace(/\\/g, '/').replace(/^\/+/, '').split('/').filter((part) => part && part !== '.' && part !== '..').map(encodeURIComponent).join('/');
  return `mingle-plugin://${descriptor.id}/${rel}`;
}

function localizedText(value, i18n) {
  if (value && typeof value === 'object' && typeof value.$t === 'string') {
    return i18n && typeof i18n.t === 'function' ? i18n.t(value.$t, value.params || {}) : String(value.$t);
  }
  return typeof value === 'string' ? value : String(value ?? '');
}

/** 列表展示用的本地化取值：未知对象返回空串，避免渲染 [object Object]。 */
function localizedDisplay(value, i18n) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && typeof value.$t === 'string') {
    return i18n && typeof i18n.t === 'function' ? i18n.t(value.$t, value.params || {}) : '';
  }
  return '';
}

function pluginDisplayName(plugin, i18nMap) {
  const raw = plugin?.manifest?.name;
  const name = localizedDisplay(raw, i18nMap[plugin?.id]);
  if (name) return name;
  if (typeof raw === 'string' && raw) return raw;
  return plugin?.id || '';
}

function pluginDisplayDescription(plugin, i18nMap) {
  const raw = plugin?.manifest?.description;
  const description = localizedDisplay(raw, i18nMap[plugin?.id]);
  if (description) return description;
  if (typeof raw === 'string' && raw) return raw;
  return '';
}

function pluginDisplayAuthor(plugin, i18nMap) {
  const author = plugin?.manifest?.author;
  const i18n = i18nMap[plugin?.id];
  const text = localizedDisplay(author, i18n);
  if (text) return text;
  if (author && typeof author === 'object') {
    if (typeof author.name === 'string') return author.name;
    if (author.name && typeof author.name === 'object') return localizedDisplay(author.name, i18n);
  }
  return '';
}

function SchemaField({ item, value, onChange, i18n }) {
  const type = item.type || 'text';
  const label = localizedText(item.label, i18n);
  const description = localizedText(item.description, i18n);
  if (type === 'info') return <div className="plugin-schema-info">{localizedText(item.text, i18n)}</div>;
  if (type === 'divider') return <hr className="plugin-schema-divider" />;
  if (type === 'break') return <div className="plugin-schema-break" />;
  if (type === 'switch') {
    return <div className="plugin-schema-row">
      <div><b>{label}</b>{description && <small>{description}</small>}</div>
      <button type="button" className={`toggle-switch ${value ? 'on' : ''}`} aria-pressed={Boolean(value)} onClick={() => onChange(!value)}><span /></button>
    </div>;
  }
  if (type === 'select') {
    const options = Array.isArray(item.options) ? item.options : [];
    const current = value === undefined || value === null ? '' : String(value);
    return <label className="plugin-schema-field">{label}
      <select value={current} onChange={(event) => onChange(event.target.value)}>
        {options.map((option, index) => {
          if (option && typeof option === 'object') {
            const optionValue = String(option.value ?? '');
            return <option key={`${optionValue}-${index}`} value={optionValue}>{localizedText(option.label, i18n) || optionValue}</option>;
          }
          return <option key={`${option}-${index}`} value={String(option)}>{String(option)}</option>;
        })}
      </select>
      {description && <small>{description}</small>}
    </label>;
  }
  if (type === 'slider') {
    const numeric = Number(value);
    return <div className="plugin-schema-field">{label}
      <div className="plugin-schema-slider">
        <input type="range" min={item.min ?? 0} max={item.max ?? 100} step={item.step ?? 1} value={Number.isFinite(numeric) ? numeric : Number(item.default) || 0} onChange={(event) => onChange(Number(event.target.value))} />
        <b>{Number.isFinite(numeric) ? numeric : (item.default ?? '')}</b>
      </div>
      {description && <small>{description}</small>}
    </div>;
  }
  if (type === 'textarea') {
    return <label className="plugin-schema-field">{label}
      <textarea rows={5} value={value ?? ''} onChange={(event) => onChange(event.target.value)} />
      {description && <small>{description}</small>}
    </label>;
  }
  if (type === 'list') {
    const items = Array.isArray(value) ? value : [];
    const fields = Array.isArray(item.items?.fields) ? item.items.fields : [];
    const titleKey = item.items?.titleKey || fields[0]?.key || 'name';
    const updateItem = (index, field, nextValue) => onChange(items.map((row, i) => (i === index ? { ...(row || {}), [field]: nextValue } : row)));
    const move = (index, delta) => {
      const target = index + delta;
      if (target < 0 || target >= items.length) return;
      const next = items.slice();
      [next[index], next[target]] = [next[target], next[index]];
      onChange(next);
    };
    return <div className="plugin-schema-field plugin-schema-list">
      <div className="plugin-schema-list-head"><b>{label}</b><button type="button" className="text-action" onClick={() => onChange([...items, Object.fromEntries(fields.map((field) => [field.key, field.default ?? '']))])}><Plus size={13} />添加</button></div>
      {description && <small>{description}</small>}
      {items.map((rowValue, index) => {
        const row = rowValue && typeof rowValue === 'object' ? rowValue : {};
        return <div className="plugin-schema-list-item" key={index}>
          <div className="plugin-schema-list-title">
            <span>{localizedText(row[titleKey], i18n) || `${label} ${index + 1}`}</span>
            <div>
              <button type="button" title="上移" disabled={index === 0} onClick={() => move(index, -1)}><ChevronUp size={14} /></button>
              <button type="button" title="下移" disabled={index === items.length - 1} onClick={() => move(index, 1)}><ChevronDown size={14} /></button>
              <button type="button" title="删除" onClick={() => onChange(items.filter((_, i) => i !== index))}><Trash2 size={14} /></button>
            </div>
          </div>
          {fields.map((field) => {
            const fieldLabel = localizedText(field.label, i18n) || field.key;
            const fieldValue = row[field.key] ?? field.default ?? '';
            if (field.type === 'textarea') return <label key={field.key} className="plugin-schema-field">{fieldLabel}<textarea rows={3} value={fieldValue} onChange={(event) => updateItem(index, field.key, event.target.value)} /></label>;
            return <label key={field.key} className="plugin-schema-field">{fieldLabel}<input value={fieldValue} onChange={(event) => updateItem(index, field.key, event.target.value)} /></label>;
          })}
        </div>;
      })}
      {!items.length && <div className="plugin-schema-empty">还没有条目。</div>}
    </div>;
  }
  return <label className="plugin-schema-field">{label}
    <input value={value ?? ''} onChange={(event) => onChange(event.target.value)} placeholder={description || ''} />
    {description && <small>{description}</small>}
  </label>;
}

function pluginDraftBaseline(plugin, i18n) {
  let configKey = '';
  try { configKey = JSON.stringify(plugin?.config || {}); } catch { configKey = String(plugin?.updatedAt || ''); }
  return `${plugin?.updatedAt || ''}|${plugin?.manifest?.version || ''}|${configKey}|${i18n ? 'i18n' : 'raw'}`;
}

function pluginErrorSummary(value, max = 220) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '未知错误';
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/* ---------------- 权限展示辅助 ---------------- */
function formatGrantTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  try { return date.toLocaleString('zh-CN', { hour12: false }); } catch { return date.toISOString(); }
}

function permissionBadgeText(info) {
  if (!info || info.granted) return '';
  return info.reason === 'revoked' ? '已撤销' : '待授权';
}

function permissionHintText(info) {
  if (!info || info.granted) return '';
  if (info.reason === 'version-changed') return '插件版本已更新，需要重新同意权限后才会运行';
  if (info.reason === 'permissions-changed') return '权限声明已变更，需要重新同意权限后才会运行';
  if (info.reason === 'revoked') return '授权已撤销，需要重新同意权限后才会运行';
  return '尚未授权，同意权限后才会运行';
}

function permissionStatusText(info) {
  if (!info) return '';
  if (info.granted) return '已授权';
  if (info.reason === 'version-changed') return '需重新授权（版本已更新）';
  if (info.reason === 'permissions-changed') return '需重新授权（权限已变更）';
  if (info.reason === 'revoked') return '已撤销';
  return '待授权';
}

function permissionStatusTone(info) {
  if (info?.granted) return 'is-granted';
  if (info?.reason === 'revoked') return 'is-revoked';
  return 'is-pending';
}

function missingPermissionLabels(info) {
  const missing = Array.isArray(info?.missingPermissions) ? info.missingPermissions : [];
  const labels = [];
  for (const id of missing) {
    if (id === 'legacy') continue;
    const label = permissionLabel(id);
    if (!labels.includes(label)) labels.push(label);
  }
  if (missing.includes('legacy') && !labels.length) labels.push('兼容模式');
  return labels.join('、');
}

function buildPermissionConfirmMessage(name, info, options = {}) {
  const lines = [];
  if (info.legacy) lines.push('⚠ 该插件未声明权限，将按兼容模式请求全部权限。');
  if (info.reason === 'version-changed') lines.push('插件版本已更新，需要重新同意权限。');
  else if (info.reason === 'permissions-changed') lines.push('插件权限声明已变更，需要重新同意权限。');
  lines.push(`插件「${name}」请求以下权限：`);
  const items = info.requested.filter((id) => id !== 'legacy');
  if (!items.length) lines.push('（未请求任何权限）');
  for (const id of items) {
    const meta = getPermissionInfo(id);
    lines.push(`${meta.highRisk ? '⚠' : '•'} ${meta.label}（${id}）${meta.description ? `—— ${meta.description}` : ''}`);
  }
  lines.push('');
  lines.push('注意：插件代码与宿主页面同权限运行，可访问本机数据与已保存的接口密钥；请只安装可信来源的插件。');
  if (options.enabled) lines.push('同意后才会加载并运行该插件；可随时在插件详情里撤销授权。');
  else lines.push('同意后会保存授权；启用插件后才会加载运行，可随时在插件详情里撤销授权。');
  return lines.join('\n');
}

function PluginPermissionPanel({ plugin, info, busy, onApprove, onReject, onRevoke }) {
  if (!info) return null;
  const items = info.requested.filter((id) => id !== 'legacy');
  const grant = info.grant;
  const grantSet = new Set(info.granted && grant ? grant.permissions : []);
  const grantedCount = grant ? grant.permissions.filter((id) => id !== 'legacy').length : 0;
  const missingText = missingPermissionLabels(info);
  return <div className={`tavo-plugin-perm-card ${plugin.enabled && !info.granted ? 'is-blocked' : ''}`}>
    <div className="tavo-plugin-perm-head">
      <div className="tavo-plugin-perm-heading">
        <b>权限</b>
        <span className={`tavo-plugin-perm-status ${permissionStatusTone(info)}`}>{permissionStatusText(info)}</span>
      </div>
      <span className="tavo-plugin-perm-count">{plugin.enabled ? '已启用' : '未启用'} · 请求 {items.length} 项{grant ? ` · 已授权 ${grantedCount} 项` : ''}</span>
    </div>
    {info.legacy && <div className="tavo-plugin-perm-legacy">
      <AlertTriangle size={14} aria-hidden="true" />
      <span>该插件未声明权限，将按兼容模式请求全部权限。</span>
    </div>}
    {plugin.enabled && !info.granted && <div className="tavo-plugin-perm-notice">
      {permissionHintText(info)}。请在下方同意授权；不同意可直接拒绝并停用。
    </div>}
    {items.length > 0 ? <ul className="tavo-plugin-perm-list">
      {items.map((id) => {
        const meta = getPermissionInfo(id);
        const covered = grantSet.has(id);
        return <li key={id} className={`tavo-plugin-perm-item ${meta.highRisk ? 'is-risk' : ''}`}>
          <div className="tavo-plugin-perm-item-head">
            <span className="tavo-plugin-perm-name">{meta.label}</span>
            <code className="tavo-plugin-perm-id">{meta.id}</code>
            {meta.highRisk && <span className="tavo-plugin-perm-risk">⚠ 高危</span>}
            {info.granted && <span className="tavo-plugin-perm-covered">已授权</span>}
            {!info.granted && covered && <span className="tavo-plugin-perm-covered is-stale">此前已授权</span>}
          </div>
          {meta.description && <span className="tavo-plugin-perm-desc">{meta.description}</span>}
        </li>;
      })}
    </ul> : <p className="tavo-plugin-perm-empty">未请求任何权限。</p>}
    {grant && <div className="tavo-plugin-perm-grant-meta">
      {info.granted ? '已授权' : (info.reason === 'version-changed' ? '旧授权' : '已有授权')}：v{grant.version || '0.0.0'} · 授权时间 {formatGrantTime(grant.grantedAt) || '未知'}
      {missingText ? ` · 缺少权限：${missingText}` : ''}
    </div>}
    {!grant && missingText && <div className="tavo-plugin-perm-grant-meta">待授权：{missingText}</div>}
    <div className="tavo-plugin-perm-actions">
      {!info.granted && <>
        <button type="button" className="tavo-plugin-btn tavo-plugin-btn-primary" disabled={busy} onClick={onApprove}>{busy ? <LoaderCircle className="spin" size={14} /> : null}同意并授权</button>
        <button type="button" className="tavo-plugin-btn" disabled={busy} onClick={onReject}>拒绝</button>
      </>}
      {info.granted && <button type="button" className="tavo-plugin-btn tavo-plugin-btn-danger" disabled={busy} onClick={onRevoke}>{busy ? <LoaderCircle className="spin" size={14} /> : null}撤销授权</button>}
    </div>
  </div>;
}

export function PluginsPanel({ plugins = [], onPluginsChange, onToast, onDirtyChange }) {
  const runtimeVersion = usePluginRuntimeVersion();
  const pageRef = useRef(null);
  const [selectedId, setSelectedId] = useState('');
  const [query, setQuery] = useState('');
  const [i18nMap, setI18nMap] = useState({});
  const [drafts, setDrafts] = useState(() => new Map());
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  const dirtyRef = useRef(new Set());
  const baselineRef = useRef(new Map());
  const pendingOpsRef = useRef(new Set());
  const [errorsOpen, setErrorsOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [grantRevision, setGrantRevision] = useState(0);
  const [permissionBusyId, setPermissionBusyId] = useState('');
  const fallbackI18n = useMemo(() => ({ t: (key) => String(key ?? '') }), []);
  const selected = plugins.find((item) => item.id === selectedId) || null;
  const runtimeStates = useMemo(() => new Map(pluginHost.getPluginStates().map((item) => [item.id, item])), [plugins, runtimeVersion]);
  const pluginErrors = useMemo(() => pluginHost.getPluginErrors(), [plugins, runtimeVersion]);
  // 授权状态存于 localStorage；grantRevision 在同意/撤销后递增，触发页面重新读取并刷新徽标/详情。
  const permissionInfoMap = useMemo(() => {
    const map = new Map();
    for (const plugin of plugins) {
      if (!plugin?.id) continue;
      try {
        map.set(plugin.id, getPluginPermissionStatus(plugin.id, plugin.manifest || {}));
      } catch (error) {
        console.error('[plugins] 读取插件权限状态失败', error);
        map.set(plugin.id, {
          pluginId: plugin.id,
          requested: [],
          declared: false,
          legacy: false,
          version: '0.0.0',
          grant: null,
          granted: false,
          missingPermissions: [],
          reason: 'missing',
          revoked: false,
        });
      }
    }
    return map;
  }, [plugins, grantRevision, runtimeVersion]);
  const normalizedQuery = query.trim().toLowerCase();

  useEffect(() => {
    if (selectedId && !plugins.some((item) => item.id === selectedId)) setSelectedId('');
  }, [plugins, selectedId]);

  useEffect(() => {
    if (!pluginErrors.length) setErrorsOpen(false);
  }, [pluginErrors.length]);

  useEffect(() => {
    onDirtyChange?.('plugins', '插件设置', dirtyRef.current.size > 0);
  }, [drafts, plugins, selectedId, onDirtyChange]);
  useEffect(() => () => { onDirtyChange?.('plugins', '插件设置', false); }, [onDirtyChange]);

  // 卸载/外部移除插件后清掉它的未保存草稿，避免重装后恢复过期内容。
  useEffect(() => {
    const ids = new Set(plugins.map((item) => item?.id).filter(Boolean));
    const stale = [...draftsRef.current.keys()].filter((id) => !ids.has(id));
    if (!stale.length) return;
    for (const id of stale) { dirtyRef.current.delete(id); baselineRef.current.delete(id); }
    setDrafts((cur) => {
      let changed = false;
      const next = new Map(cur);
      for (const id of stale) if (next.delete(id)) changed = true;
      return changed ? next : cur;
    });
  }, [plugins]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      for (const plugin of plugins) {
        if (!plugin?.manifest) continue;
        try {
          const i18n = await loadPluginI18n(plugin.id, plugin.manifest);
          if (!cancelled) setI18nMap((cur) => ({ ...cur, [plugin.id]: i18n }));
        } catch { /* ignore */ }
      }
    })();
    return () => { cancelled = true; };
  }, [plugins]);

  const selectedI18n = selected ? i18nMap[selected.id] : null;
  const draftBaseline = selected ? pluginDraftBaseline(selected, selectedI18n) : '';
  // 每个插件独立保存 draft：切换展开/收起时保留未保存修改；只有基线（已保存配置/版本/语言）变化且无未保存修改时才重建。
  useEffect(() => {
    if (!selected) return;
    const id = selected.id;
    if (dirtyRef.current.has(id)) return;
    const hasDraft = draftsRef.current.has(id);
    if (hasDraft && baselineRef.current.get(id) === draftBaseline) return;
    const next = computePluginConfig(selected.manifest, selected.config || {}, selectedI18n || fallbackI18n);
    baselineRef.current.set(id, draftBaseline);
    setDrafts((cur) => {
      const map = new Map(cur);
      map.set(id, next);
      return map;
    });
  }, [selected?.id, selected?.updatedAt, draftBaseline, selectedI18n, fallbackI18n]);

  const filteredPlugins = useMemo(() => {
    if (!normalizedQuery) return plugins;
    return plugins.filter((plugin) => {
      const haystack = [
        pluginDisplayName(plugin, i18nMap),
        pluginDisplayDescription(plugin, i18nMap),
        pluginDisplayAuthor(plugin, i18nMap),
      ].join('\n').toLowerCase();
      return haystack.includes(normalizedQuery);
    });
  }, [plugins, normalizedQuery, i18nMap]);

  const i18n = selectedI18n;
  const uiI18n = i18n || fallbackI18n;
  const manifest = selected?.manifest || {};
  const schema = Array.isArray(manifest.contributes?.settings?.schema) ? manifest.contributes.settings.schema : [];
  const selectedPermissionInfo = selected ? permissionInfoMap.get(selected.id) || null : null;
  const runtimeErrors = selected ? (runtimeStates.get(selected.id)?.errors || []) : [];
  const pluginName = (plugin) => pluginDisplayName(plugin, i18nMap);
  const draft = selected
    ? (drafts.get(selected.id) ?? computePluginConfig(selected.manifest, selected.config || {}, selectedI18n || fallbackI18n))
    : {};
  const isDirty = Boolean(selected && dirtyRef.current.has(selected.id));

  function getScroller() {
    return pageRef.current?.closest('.settings-scroll') || null;
  }
  function captureScroll() {
    const scroller = getScroller();
    return scroller ? scroller.scrollTop : null;
  }
  function restoreScroll(top) {
    if (top === null || top === undefined) return;
    const apply = () => {
      const scroller = getScroller();
      if (scroller && Math.abs(scroller.scrollTop - top) > 0.5) scroller.scrollTop = top;
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => { apply(); requestAnimationFrame(apply); });
    }
    setTimeout(apply, 80);
  }
  function updateDraftField(key, value) {
    if (!selected) return;
    const id = selected.id;
    dirtyRef.current.add(id);
    setDrafts((cur) => {
      const base = cur.get(id) ?? draft;
      const map = new Map(cur);
      map.set(id, { ...base, [key]: value });
      return map;
    });
  }
  function dropPluginDraft(id) {
    dirtyRef.current.delete(id);
    baselineRef.current.delete(id);
    setDrafts((cur) => {
      if (!cur.has(id)) return cur;
      const map = new Map(cur);
      map.delete(id);
      return map;
    });
  }
  async function refreshPluginsAndRuntime() {
    const list = await window.mingle.pluginList();
    const nextList = Array.isArray(list) ? list : [];
    onPluginsChange?.(nextList);
    try {
      await pluginHost.setPlugins(nextList);
    } catch (error) {
      console.error('[plugins] 重载插件运行时失败', error);
      onToast?.(`插件运行时刷新失败：${error?.message || error}`, 'error');
    }
    return nextList;
  }

  function toggleExpand(id) {
    const next = selectedId === id ? '' : id;
    setSelectedId(next);
    if (!next) return;
    setTimeout(() => {
      const item = [...document.querySelectorAll('.tavo-plugin-item')].find((el) => el.dataset.pluginId === id);
      const detail = item?.querySelector('.tavo-plugin-detail');
      const scroller = item?.closest('.settings-scroll');
      if (!item || !detail || !scroller) return;
      const srect = scroller.getBoundingClientRect();
      const irect = item.getBoundingClientRect();
      const drect = detail.getBoundingClientRect();
      if (drect.top > srect.bottom - 140 || irect.top < srect.top || drect.top < srect.top) {
        scroller.scrollTo({ top: scroller.scrollTop + drect.top - srect.top - 12, behavior: 'smooth' });
      }
    }, 80);
  }
  async function openDirectory() {
    try { await window.mingle.openPluginDirectory(); } catch (error) { onToast?.(`打开失败：${error.message}`, 'error'); }
  }
  async function install() {
    if (installing) return;
    const scrollTop = captureScroll();
    setInstalling(true);
    try {
      const installed = await window.mingle.pluginInstall();
      if (!installed) return;
      await refreshPluginsAndRuntime();
      restoreScroll(scrollTop);
      const installedName = installed.id ? pluginDisplayName(installed, i18nMap) || installed.id : '';
      onToast?.(installedName ? `插件「${installedName}」已安装 / 更新。` : '插件已安装 / 更新。');
    } catch (error) { onToast?.(`安装失败：${error.message}`, 'error'); }
    finally { setInstalling(false); }
  }
  async function toggleEnabled(plugin) {
    if (!plugin || pendingOpsRef.current.has(plugin.id)) return;
    pendingOpsRef.current.add(plugin.id);
    const nextEnabled = !plugin.enabled;
    const scrollTop = captureScroll();
    let newlyGranted = false;
    try {
      if (nextEnabled) {
        const name = pluginName(plugin);
        const status = getPluginPermissionStatus(plugin.id, plugin.manifest || {});
        if (!status.granted) {
          const agreed = await confirmDialog({
            title: '插件权限确认',
            message: buildPermissionConfirmMessage(name, status, { enabled: true }),
            confirmLabel: '同意并启用',
            cancelLabel: '取消',
            danger: false,
          });
          if (!agreed) {
            onToast?.(`已取消启用插件「${name}」，插件保持停用。`);
            return;
          }
          const grant = setPluginGrant(plugin.id, plugin.manifest || {}, status.requested);
          if (!grant) {
            onToast?.('无法保存授权状态（本地存储不可用），插件未启用。', 'error');
            return;
          }
          setGrantRevision((value) => value + 1);
          newlyGranted = true;
        }
      }
      await window.mingle.pluginSetEnabled(plugin.id, nextEnabled);
      await refreshPluginsAndRuntime();
      restoreScroll(scrollTop);
      if (nextEnabled && newlyGranted) onToast?.(`已授权并启用插件「${pluginName(plugin)}」。`);
      else onToast?.(`插件「${pluginName(plugin)}」已${nextEnabled ? '启用' : '停用'}。`);
    } catch (error) { onToast?.(`操作失败：${error.message}`, 'error'); }
    finally { pendingOpsRef.current.delete(plugin.id); }
  }
  async function approvePermissions(plugin) {
    if (!plugin || pendingOpsRef.current.has(plugin.id)) return;
    const name = pluginName(plugin);
    pendingOpsRef.current.add(plugin.id);
    setPermissionBusyId(plugin.id);
    const scrollTop = captureScroll();
    try {
      const status = getPluginPermissionStatus(plugin.id, plugin.manifest || {});
      if (status.granted) {
        if (plugin.enabled) {
          await refreshPluginsAndRuntime();
          restoreScroll(scrollTop);
        }
        onToast?.(`插件「${name}」已获得授权。`);
        return;
      }
      const agreed = await confirmDialog({
        title: '插件权限确认',
        message: buildPermissionConfirmMessage(name, status, { enabled: Boolean(plugin.enabled) }),
        confirmLabel: '同意并授权',
        cancelLabel: '取消',
        danger: false,
      });
      if (!agreed) {
        onToast?.(`已取消授权插件「${name}」。`);
        return;
      }
      const grant = setPluginGrant(plugin.id, plugin.manifest || {}, status.requested);
      if (!grant) {
        onToast?.('无法保存授权状态（本地存储不可用），插件未获得授权。', 'error');
        return;
      }
      setGrantRevision((value) => value + 1);
      if (plugin.enabled) {
        await refreshPluginsAndRuntime();
        restoreScroll(scrollTop);
        onToast?.(`已授权并重新加载插件「${name}」。`);
      } else {
        onToast?.(`已授权插件「${name}」，启用后生效。`);
      }
    } catch (error) {
      onToast?.(`授权失败：${error?.message || error}`, 'error');
    } finally {
      pendingOpsRef.current.delete(plugin.id);
      setPermissionBusyId((cur) => (cur === plugin.id ? '' : cur));
    }
  }
  async function rejectPermissions(plugin) {
    if (!plugin || pendingOpsRef.current.has(plugin.id)) return;
    const name = pluginName(plugin);
    pendingOpsRef.current.add(plugin.id);
    setPermissionBusyId(plugin.id);
    const scrollTop = captureScroll();
    try {
      if (plugin.enabled) {
        const agreed = await confirmDialog({
          title: '拒绝插件权限',
          message: `拒绝插件「${name}」的权限请求？该插件当前已启用，拒绝后将立即停用并停止运行。`,
          confirmLabel: '拒绝并停用',
          cancelLabel: '取消',
          danger: true,
        });
        if (!agreed) return;
      }
      let disabled = false;
      if (plugin.enabled) {
        await window.mingle.pluginSetEnabled(plugin.id, false);
        disabled = true;
      }
      revokePluginGrant(plugin.id);
      setGrantRevision((value) => value + 1);
      if (disabled) {
        await refreshPluginsAndRuntime();
        restoreScroll(scrollTop);
        onToast?.(`已拒绝授权并停用插件「${name}」。`);
      } else {
        onToast?.(`已拒绝插件「${name}」的权限请求。`);
      }
    } catch (error) {
      onToast?.(`操作失败：${error?.message || error}`, 'error');
    } finally {
      pendingOpsRef.current.delete(plugin.id);
      setPermissionBusyId((cur) => (cur === plugin.id ? '' : cur));
    }
  }
  async function revokePermissions(plugin) {
    if (!plugin || pendingOpsRef.current.has(plugin.id)) return;
    const name = pluginName(plugin);
    const suffix = plugin.enabled
      ? '该插件当前已启用，撤销后将立即停用并停止运行。'
      : '撤销后需要重新同意权限才能启用。';
    const agreed = await confirmDialog({
      title: '撤销授权',
      message: `撤销插件「${name}」的权限授权？${suffix}`,
      confirmLabel: '撤销授权',
      cancelLabel: '取消',
      danger: true,
    });
    if (!agreed) return;
    pendingOpsRef.current.add(plugin.id);
    setPermissionBusyId(plugin.id);
    const scrollTop = captureScroll();
    try {
      let disabled = false;
      if (plugin.enabled) {
        await window.mingle.pluginSetEnabled(plugin.id, false);
        disabled = true;
      }
      const revoked = revokePluginGrant(plugin.id);
      setGrantRevision((value) => value + 1);
      if (disabled) {
        await refreshPluginsAndRuntime();
        restoreScroll(scrollTop);
      }
      if (!revoked) {
        onToast?.('授权未能写入本地存储，请重试。', 'error');
      } else if (disabled) {
        onToast?.(`已撤销并停用插件「${name}」。`);
      } else {
        onToast?.(`已撤销插件「${name}」的授权。`);
      }
    } catch (error) {
      onToast?.(`撤销授权失败：${error?.message || error}`, 'error');
    } finally {
      pendingOpsRef.current.delete(plugin.id);
      setPermissionBusyId((cur) => (cur === plugin.id ? '' : cur));
    }
  }
  async function uninstall(plugin) {
    if (!plugin || pendingOpsRef.current.has(plugin.id)) return;
    if (!(await confirmDialog({ title: '卸载插件', message: `卸载插件「${pluginName(plugin)}」？插件配置和沙盒文件也会一并删除。`, confirmLabel: '卸载插件', danger: true }))) return;
    pendingOpsRef.current.add(plugin.id);
    const scrollTop = captureScroll();
    try {
      await window.mingle.pluginUninstall(plugin.id);
      // 卸载时一并清除授权，避免同 id 插件重装后继承旧授权。
      revokePluginGrant(plugin.id);
      setGrantRevision((value) => value + 1);
      setSelectedId((cur) => (cur === plugin.id ? '' : cur));
      dropPluginDraft(plugin.id);
      await refreshPluginsAndRuntime();
      restoreScroll(scrollTop);
      onToast?.(`插件「${pluginName(plugin)}」已卸载。`);
    } catch (error) { onToast?.(`卸载失败：${error.message}`, 'error'); }
    finally { pendingOpsRef.current.delete(plugin.id); }
  }
  async function saveConfig() {
    if (!selected || saving || resetting) return;
    const targetId = selected.id;
    const targetName = pluginName(selected);
    const snapshot = draft;
    const scrollTop = captureScroll();
    setSaving(true);
    try {
      await window.mingle.pluginSetConfig(targetId, snapshot);
    } catch (error) {
      onToast?.(`保存失败：${error.message}`, 'error');
      setSaving(false);
      return;
    }
    dirtyRef.current.delete(targetId);
    baselineRef.current.delete(targetId);
    pluginHost.updateConfig(targetId, snapshot);
    try {
      const list = await window.mingle.pluginList();
      const nextList = Array.isArray(list) ? list : [];
      onPluginsChange?.(nextList);
      try {
        await pluginHost.setPlugins(nextList);
      } catch (error) {
        console.error('[plugins] 重载插件运行时失败', error);
        restoreScroll(scrollTop);
        onToast?.(`设置已保存，但插件运行时刷新失败：${error?.message || error}`, 'error');
        return;
      }
      restoreScroll(scrollTop);
      onToast?.(`插件「${targetName}」设置已保存。`);
    } catch (error) {
      console.error('[plugins] 保存后刷新插件列表失败', error);
      restoreScroll(scrollTop);
      onToast?.(`设置已保存，但刷新插件列表失败：${error?.message || error}`, 'error');
    } finally {
      setSaving(false);
    }
  }
  async function resetConfig() {
    if (!selected || resetting || saving) return;
    const targetId = selected.id;
    const targetManifest = selected.manifest;
    const targetI18n = selectedI18n;
    const scrollTop = captureScroll();
    setResetting(true);
    try {
      await window.mingle.pluginResetConfig(targetId);
    } catch (error) {
      onToast?.(`恢复失败：${error.message}`, 'error');
      setResetting(false);
      return;
    }
    const nextDraft = computePluginConfig(targetManifest, {}, targetI18n || fallbackI18n);
    setDrafts((cur) => {
      const map = new Map(cur);
      map.set(targetId, nextDraft);
      return map;
    });
    dirtyRef.current.delete(targetId);
    baselineRef.current.delete(targetId);
    pluginHost.updateConfig(targetId, {});
    try {
      const list = await window.mingle.pluginList();
      const nextList = Array.isArray(list) ? list : [];
      onPluginsChange?.(nextList);
      try {
        await pluginHost.setPlugins(nextList);
      } catch (error) {
        console.error('[plugins] 重载插件运行时失败', error);
        restoreScroll(scrollTop);
        onToast?.(`已恢复默认设置，但插件运行时刷新失败：${error?.message || error}`, 'error');
        return;
      }
      restoreScroll(scrollTop);
      onToast?.('已恢复默认设置。');
    } catch (error) {
      console.error('[plugins] 恢复默认后刷新插件列表失败', error);
      restoreScroll(scrollTop);
      onToast?.(`已恢复默认设置，但刷新插件列表失败：${error?.message || error}`, 'error');
    } finally {
      setResetting(false);
    }
  }
  async function exportPlugin() {
    if (!selected) return;
    try {
      const html = [`<!-- ${pluginName(selected)} ${manifest.version || ''} 配置摘要 -->`];
      for (const key of Object.keys(draft)) html.push(`${key}: ${typeof draft[key] === 'object' ? JSON.stringify(draft[key]) : draft[key]}`);
      await window.mingle.exportConversation({ filename: `${String(selected.id).replace(/[^a-zA-Z0-9._-]/g, '_')}-config.txt`, content: html.join('\n') });
    } catch (error) { onToast?.(`导出失败：${error.message}`, 'error'); }
  }

  return <div ref={pageRef} className="tavo-plugin-page">
    <div className="tavo-plugin-topbar">
      <label className="tavo-plugin-search">
        <Search size={16} aria-hidden="true" />
        <input type="text" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索插件" aria-label="搜索插件" autoComplete="off" spellCheck={false} />
        {query && <button type="button" className="tavo-plugin-search-clear" aria-label="清空搜索" title="清空搜索" onClick={() => setQuery('')}><X size={13} /></button>}
      </label>
      <div className="tavo-plugin-top-actions">
        <button type="button" className="tavo-plugin-pill tavo-plugin-pill-primary" disabled={installing} onClick={install}>{installing ? <LoaderCircle className="spin" size={14} /> : <Upload size={14} />}安装 / 更新插件</button>
        <button type="button" className="tavo-plugin-pill" onClick={openDirectory}><FolderOpen size={14} />插件目录</button>
      </div>
    </div>
    {pluginErrors.length > 0 && <div className="tavo-plugin-error-banner" role="alert">
      <button type="button" className="tavo-plugin-error-toggle" aria-expanded={errorsOpen} onClick={() => setErrorsOpen((open) => !open)}>
        <AlertTriangle size={16} aria-hidden="true" />
        <span className="tavo-plugin-error-title">有 {pluginErrors.length} 个插件启动异常</span>
        <span className="tavo-plugin-error-action">{errorsOpen ? '收起' : '查看详情'}</span>
        {errorsOpen ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
      </button>
      {errorsOpen && <ul className="tavo-plugin-error-list">
        {pluginErrors.map((item) => {
          const visible = item.errors.slice(0, 4);
          const rest = item.errors.length - visible.length;
          return <li key={item.pluginId} className="tavo-plugin-error-item">
            <div className="tavo-plugin-error-item-head">
              <b>{item.name || item.pluginId}</b>
              {item.name && item.name !== item.pluginId && <span>{item.pluginId}</span>}
            </div>
            <div className="tavo-plugin-error-messages">
              {visible.map((message, index) => <p key={index} title={String(message ?? '')}>{pluginErrorSummary(message)}</p>)}
              {rest > 0 && <p className="tavo-plugin-error-more">另有 {rest} 条错误。</p>}
            </div>
          </li>;
        })}
      </ul>}
    </div>}
    {plugins.length > 0 && <div className="tavo-plugin-summary">
      <span>{normalizedQuery ? `找到 ${filteredPlugins.length} 个插件` : `已安装 ${plugins.length} 个插件`}</span>
      {normalizedQuery && <button type="button" className="tavo-plugin-link" onClick={() => setQuery('')}>清空搜索</button>}
    </div>}
    {!plugins.length ? <div className="tavo-plugin-empty">
      <span className="tavo-plugin-empty-icon"><Puzzle size={22} /></span>
      <b>还没有安装插件</b>
      <span>支持 Tavo 插件包（.tpg / .zip，根目录或单一嵌套目录带 manifest.json）。安装后可在设置里启用、配置；当前运行时兼容 Tavo specVersion 1/2 的常用 API。</span>
    </div> : filteredPlugins.length === 0 ? <div className="tavo-plugin-empty tavo-plugin-empty-search">
      <span className="tavo-plugin-empty-icon"><Search size={20} /></span>
      <b>没有找到匹配的插件</b>
      <span>没有名称、描述或作者包含「{query.trim()}」的插件。</span>
      <button type="button" className="tavo-plugin-pill" onClick={() => setQuery('')}>清空搜索</button>
    </div> : <div className="tavo-plugin-list">
      {filteredPlugins.map((plugin) => {
        const expanded = selected?.id === plugin.id;
        const name = pluginDisplayName(plugin, i18nMap);
        const description = pluginDisplayDescription(plugin, i18nMap);
        const author = pluginDisplayAuthor(plugin, i18nMap);
        const version = plugin.manifest?.version || '0.0.0';
        const permInfo = permissionInfoMap.get(plugin.id);
        const needsGrant = Boolean(permInfo && !permInfo.granted);
        return <div key={plugin.id} data-plugin-id={plugin.id} className={`tavo-plugin-item ${expanded ? 'expanded' : ''} ${plugin.enabled ? '' : 'disabled'}`}>
          <div
            className="tavo-plugin-row"
            role="button"
            tabIndex={0}
            aria-expanded={expanded}
            onClick={() => toggleExpand(plugin.id)}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return;
              if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggleExpand(plugin.id); }
            }}
          >
            <span className="plugin-cover tavo-plugin-cover">{plugin.manifest?.cover ? <img src={pluginCoverUrl(plugin)} alt="" /> : <Puzzle size={20} />}</span>
            <div className="tavo-plugin-main">
              <div className="tavo-plugin-title-line">
                <b>{name}</b>
                <span className="tavo-plugin-version">v{version}</span>
                {needsGrant && plugin.enabled && <span className={`tavo-plugin-perm-badge is-blocked`} title={permissionHintText(permInfo)}>{permissionBadgeText(permInfo)}</span>}
              </div>
              {author && <span className="tavo-plugin-author">{author}</span>}
              {description && <p className="tavo-plugin-desc">{description}</p>}
              {needsGrant && plugin.enabled && <span className="tavo-plugin-perm-hint">{permissionHintText(permInfo)}</span>}
            </div>
            <div className="tavo-plugin-row-actions" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
              <button type="button" className={`toggle-switch ${plugin.enabled ? 'on' : ''}`} aria-pressed={Boolean(plugin.enabled)} aria-label={plugin.enabled ? '停用插件' : '启用插件'} title={plugin.enabled ? '已启用（点击停用）' : '未启用（点击启用）'} onClick={() => toggleEnabled(plugin)}><span /></button>
              <button type="button" className="tavo-plugin-more" title={expanded ? '收起设置' : '更多'} aria-label={expanded ? '收起设置' : '更多'} aria-expanded={expanded} onClick={() => toggleExpand(plugin.id)}>⋯</button>
            </div>
          </div>
          {expanded && selected && <div className="tavo-plugin-detail">
            <div className="tavo-plugin-detail-meta">
              <span className="tavo-plugin-detail-id">{selected.id}{author ? ` · ${author}` : ''}{manifest.specVersion ? ` · spec ${manifest.specVersion}` : ''}</span>
              <button type="button" className="tavo-plugin-uninstall" title="卸载插件" onClick={() => uninstall(selected)}><Trash2 size={14} />卸载插件</button>
            </div>
            {runtimeErrors.length > 0 && <div className="form-error plugin-runtime-error">插件运行错误：{runtimeErrors.slice(0, 3).join('；')}{runtimeErrors.length > 3 ? `（共 ${runtimeErrors.length} 条）` : ''}</div>}
            <PluginPermissionPanel
              plugin={selected}
              info={selectedPermissionInfo}
              busy={permissionBusyId === selected.id}
              onApprove={() => approvePermissions(selected)}
              onReject={() => rejectPermissions(selected)}
              onRevoke={() => revokePermissions(selected)}
            />
            {i18n && manifest.releaseNotes && <details className="plugin-notes"><summary>更新说明</summary><div>{localizedText(manifest.releaseNotes, i18n)}</div></details>}
            {schema.length > 0 ? <div className="plugin-settings-form">
              {schema.map((item, index) => {
                if (!item || typeof item !== 'object') return null;
                if (!item.key) return <SchemaField key={`${item.type || 'item'}-${index}`} item={item} value={undefined} onChange={() => {}} i18n={uiI18n} />;
                return <SchemaField key={`${item.key}-${index}`} item={item} value={draft[item.key]} onChange={(value) => updateDraftField(item.key, value)} i18n={uiI18n} />;
              })}
              <div className="plugin-settings-actions">
                {isDirty && <span className="tavo-plugin-draft-hint">有未保存的修改</span>}
                <button type="button" className="tavo-plugin-btn test-button" disabled={saving || resetting} onClick={resetConfig}>{resetting ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />}恢复默认</button>
                <button type="button" className="tavo-plugin-btn test-button" onClick={exportPlugin}><Download size={14} />导出配置摘要</button>
                <button type="button" className="tavo-plugin-btn tavo-plugin-btn-primary save-button" disabled={saving || resetting} onClick={saveConfig}>{saving ? <LoaderCircle className="spin" size={15} /> : <Save size={15} />}保存插件设置</button>
              </div>
            </div> : <p className="cc-empty-text tavo-plugin-no-settings">这个插件没有设置项。</p>}
            {i18n && manifest.contributes && <details className="plugin-notes"><summary>提供的界面能力</summary><pre>{JSON.stringify({
              inputActions: (manifest.contributes.inputActions || []).map((item) => localizedText(item.label, i18n) || item.id),
              sidebar: (manifest.contributes.sidebar || []).map((item) => localizedText(item.label, i18n) || item.id),
              lastMessageActions: (manifest.contributes.lastMessageActions || []).map((item) => localizedText(item.label, i18n) || item.id),
              fragments: (manifest.contributes.htmlFragments || []).map((item) => `${item.id} → ${item.mount}`),
              fileProcessors: (manifest.contributes.fileProcessors || []).map((item) => item.id),
            }, null, 2)}</pre></details>}
          </div>}
        </div>;
      })}
    </div>}
  </div>;
}
