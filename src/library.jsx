import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, Check, ChevronDown, ChevronLeft, ChevronUp, Code, Copy, Download, MoreHorizontal, Pencil, Plus, Save, Search, Sparkles, Trash2, Upload } from 'lucide-react';
import { normalizePreset, normalizeWorldBook, normalizeSelectiveLogic, presetPromptOf, buildWorldInfoDetailed, DEFAULT_PRESET_ID, DEFAULT_PRESET_NAME } from './library.js';
import { formatPresetSizeText, formatWorldBookSizeText, summarizePresetSize, summarizeWorldBookSize } from './tokenEstimate.js';
import { TickCheck } from './TickCheck.jsx';
import { confirmDialog } from './confirm.js';
import { emitDirtyState } from './dirtyBus.js';

const WORLDINFO_GLOBAL_SCAN_DEPTH = 6;

function splitKeywordText(value) {
  return String(value ?? '').split(/[,，、\n]/).map((item) => item.trim()).filter(Boolean);
}

function keywordArray(value) {
  return Array.isArray(value)
    ? value.map((item) => String(item ?? '').trim()).filter(Boolean)
    : splitKeywordText(value);
}

function entryKeywordsOf(entry) {
  return entry?.keywordsText !== undefined ? splitKeywordText(entry.keywordsText) : keywordArray(entry?.keywords);
}

function entrySecondaryKeysOf(entry) {
  return entry?.secondaryKeysText !== undefined ? splitKeywordText(entry.secondaryKeysText) : keywordArray(entry?.secondaryKeys);
}

function scanDepthDraftValue(value) {
  if (value === '' || value === null || value === undefined) return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  return Math.min(50, Math.max(1, Math.round(number)));
}

function tokenBudgetDraftValue(value) {
  if (value === '' || value === null || value === undefined) return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.max(0, Math.round(number));
}

function makeDraft(kind, item) {
  if (!item) return null;
  if (kind === 'presets') {
    const preset = normalizePreset(item);
    return { ...preset, temperature: preset.temperature ?? '', maxTokens: preset.maxTokens ?? '' };
  }
  const book = normalizeWorldBook(item);
  return {
    ...book,
    scanDepth: book.scanDepth ?? '',
    recursiveScanning: book.recursiveScanning === null || book.recursiveScanning === undefined ? '' : book.recursiveScanning,
    tokenBudget: book.tokenBudget ?? '',
    entries: book.entries.map((entry) => ({
      ...entry,
      keywordsText: entry.keywords.join('，'),
      secondaryKeysText: (entry.secondaryKeys || []).join('，'),
    })),
  };
}

export function LibraryCenter({ presets, worldBooks, sessions = [], activePresetId = DEFAULT_PRESET_ID, onSetActivePreset, onSavePreset, onDeletePreset, onImportPreset, onSaveWorldBook, onDeleteWorldBook, onImportWorldBook, onExportPreset, onExportWorldBook, onToast, initialTab = 'presets', embedded = false }) {
  const [tab, setTab] = useState(initialTab === 'worldbooks' ? 'worldbooks' : 'presets');
  const [selectedId, setSelectedId] = useState((initialTab === 'worldbooks' ? worldBooks : presets)[0]?.id || '');
  const [draft, setDraft] = useState(null);
  const [expandedEntryId, setExpandedEntryId] = useState('');
  const [allExpanded, setAllExpanded] = useState(false);
  const [entryQuery, setEntryQuery] = useState('');
  const [onlyEnabled, setOnlyEnabled] = useState(false);
  const [worldTestText, setWorldTestText] = useState('');
  const [editing, setEditing] = useState(false);
  const [query, setQuery] = useState('');
  const [menu, setMenu] = useState(null);
  const dirtyRef = useRef(false);
  const fileRef = useRef(null);

  const isPresets = tab === 'presets';
  const noun = isPresets ? '预设' : '世界书';
  const items = isPresets ? presets : worldBooks;
  const selected = items.find((item) => item.id === selectedId) || items[0] || null;
  const keyword = query.trim().toLowerCase();
  const filteredItems = keyword
    ? items.filter((item) => `${item.name || ''} ${item.description || ''}`.toLowerCase().includes(keyword))
    : items;

  useEffect(() => {
    const list = tab === 'presets' ? presets : worldBooks;
    if (!list.some((item) => item.id === selectedId)) setSelectedId(list[0]?.id || '');
  }, [tab, presets, worldBooks]);

  useEffect(() => {
    if (!selected) { dirtyRef.current = false; setDraft(null); return; }
    setExpandedEntryId('');
    let restored = null;
    try {
      const raw = sessionStorage.getItem(`mingle:lib-draft:${tab}:${selected.id}`);
      if (raw) {
        const savedDraft = JSON.parse(raw);
        if (savedDraft && savedDraft.savedStamp === (selected.updatedAt || '') && savedDraft.draft) restored = savedDraft.draft;
      }
    } catch { /* ignore */ }
    dirtyRef.current = Boolean(restored);
    setDraft(restored || makeDraft(tab, selected));
  }, [tab, selected?.id, selected?.updatedAt]);

  // 未保存的编辑草稿保留在当前窗口会话中，切到其他设置页再回来不会丢失
  useEffect(() => {
    if (!editing || !draft?.id || !dirtyRef.current) return;
    try {
      sessionStorage.setItem(`mingle:lib-draft:${tab}:${draft.id}`, JSON.stringify({ savedStamp: selected?.updatedAt || '', draft }));
    } catch { /* ignore */ }
  }, [draft, editing, tab, selected?.updatedAt]);

  useEffect(() => {
    emitDirtyState('library', tab === 'presets' ? '预设草稿' : '世界书草稿', Boolean(editing && dirtyRef.current));
  }, [draft, editing, tab]);
  useEffect(() => () => emitDirtyState('library', '预设/世界书草稿', false), []);

  useEffect(() => {
    if (!menu) return undefined;
    function closeOutside(event) {
      if (!event.target?.closest?.('.lib-row-menu-wrap, .lib-row-menu')) setMenu(null);
    }
    function closeOnKey(event) { if (event.key === 'Escape') setMenu(null); }
    function closeOnResize() { setMenu(null); }
    function closeOnScroll() { setMenu(null); }
    document.addEventListener('mousedown', closeOutside);
    document.addEventListener('keydown', closeOnKey);
    window.addEventListener('resize', closeOnResize);
    window.addEventListener('scroll', closeOnScroll, true);
    return () => {
      document.removeEventListener('mousedown', closeOutside);
      document.removeEventListener('keydown', closeOnKey);
      window.removeEventListener('resize', closeOnResize);
      window.removeEventListener('scroll', closeOnScroll, true);
    };
  }, [menu]);

  function switchTab(next) {
    if (next === tab) return;
    const nextItems = next === 'presets' ? presets : worldBooks;
    dirtyRef.current = false;
    setTab(next);
    setSelectedId(nextItems[0]?.id || '');
    setDraft(makeDraft(next, nextItems[0] || null));
    setEditing(false);
    setQuery('');
    setMenu(null);
    setExpandedEntryId('');
    setAllExpanded(false);
    setEntryQuery('');
    setOnlyEnabled(false);
    setWorldTestText('');
  }

  function draftForItem(tabKey, item) {
    if (!item) return null;
    try {
      const raw = sessionStorage.getItem(`mingle:lib-draft:${tabKey}:${item.id}`);
      if (raw) {
        const saved = JSON.parse(raw);
        if (saved && saved.savedStamp === (item.updatedAt || '') && saved.draft) return saved.draft;
      }
    } catch { /* ignore */ }
    return makeDraft(tabKey, item);
  }

  function openEditor(itemId) {
    setMenu(null);
    const item = items.find((entry) => entry.id === itemId) || null;
    if (itemId !== selected?.id) {
      setDraft(draftForItem(tab, item));
      dirtyRef.current = Boolean(item && sessionStorage.getItem(`mingle:lib-draft:${tab}:${item.id}`));
    }
    setSelectedId(itemId);
    setEditing(true);
    setEntryQuery('');
    setOnlyEnabled(false);
    setAllExpanded(false);
    setExpandedEntryId('');
    setWorldTestText('');
  }

  function backToList() {
    setEditing(false);
    setMenu(null);
    setEntryQuery('');
    setOnlyEnabled(false);
    setAllExpanded(false);
    setExpandedEntryId('');
    setWorldTestText('');
  }

  function patch(value) { dirtyRef.current = true; setDraft((current) => (current ? { ...current, ...value } : current)); }

  function createNew() {
    setMenu(null);
    setQuery('');
    if (tab === 'presets') {
      const created = normalizePreset({ name: '新预设', description: '自定义预设', temperature: 0.7, maxTokens: 2048 });
      onSavePreset(created);
      setSelectedId(created.id);
      setDraft(makeDraft('presets', created));
      setEditing(true);
      onToast('已创建预设，修改后记得保存。', 'warning');
    } else {
      const created = normalizeWorldBook({ name: '新世界书', description: '自定义世界书', enabled: false, entries: [] });
      onSaveWorldBook(created);
      setSelectedId(created.id);
      setDraft(makeDraft('worldbooks', created));
      setEditing(true);
      onToast('已创建世界书，修改后记得保存。', 'warning');
    }
  }

  async function importFile(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const bareEntryArray = tab === 'worldbooks'
        && Array.isArray(data) && data.length > 0
        && data.every((item) => item && typeof item === 'object' && !Array.isArray(item))
        && data.some((item) => ['content', 'keys', 'key', 'comment'].some((key) => key in item))
        && !data.some((item) => item.entries || item.character_book);
      const list = bareEntryArray
        ? [{ name: String(file.name || '').replace(/\.json$/i, '').trim() || '导入的世界书', entries: data }]
        : (Array.isArray(data) ? data : [data]);
      let last = null;
      for (const raw of list) {
        const imported = tab === 'presets' ? await onImportPreset(raw, file.name) : await onImportWorldBook(raw, file.name);
        if (imported) last = imported;
      }
      setMenu(null);
      if (last) {
        setSelectedId(last.id);
        setQuery('');
        setEditing(false);
      }
    } catch (error) { onToast(`导入失败：${error.message}`, 'error'); }
  }

  function toggleMenu(event, item) {
    if (menu?.id === item.id) { setMenu(null); return; }
    const rect = event.currentTarget.getBoundingClientRect();
    const width = 140;
    const height = item.builtin ? 82 : 114;
    const gap = 6;
    let left = rect.right - width;
    left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
    let top = rect.bottom + gap;
    if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - gap - height);
    setMenu({ id: item.id, top, left });
  }

  function exportListItem(item) {
    setMenu(null);
    if (tab === 'presets') onExportPreset(item); else onExportWorldBook(item);
  }

  function exportWorldBookDraft() {
    if (!draft) return draft;
    return {
      ...draft,
      entries: (draft.entries || []).map(({ keywordsText, secondaryKeysText, ...entry }) => ({
        ...entry,
        keywords: entryKeywordsOf({ keywordsText, keywords: entry.keywords }),
        secondaryKeys: entrySecondaryKeysOf({ secondaryKeysText, secondaryKeys: entry.secondaryKeys }),
      })),
    };
  }

  function save() {
    if (!draft) return;
    if (!String(draft.name || '').trim()) { onToast('请填写名称。', 'warning'); return; }
    if (tab === 'presets') {
      const temp = draft.temperature === '' || draft.temperature === null ? null : Number(draft.temperature);
      const tokens = draft.maxTokens === '' || draft.maxTokens === null ? null : Number(draft.maxTokens);
      if (temp !== null && (Number.isNaN(temp) || temp < 0 || temp > 2)) { onToast('温度需要在 0 到 2 之间。', 'warning'); return; }
      if (tokens !== null && (Number.isNaN(tokens) || tokens < 64 || tokens > 200000)) { onToast('最大输出长度需要在 64 到 200000 之间。', 'warning'); return; }
      const entries = (draft.entries || []).map((entry) => ({ id: entry.id, name: String(entry.name || '').trim() || '未命名条目', content: String(entry.content || ''), enabled: entry.enabled !== false, role: entry.role || 'system', position: entry.position || 'system' }));
      const saved = normalizePreset({ ...draft, entries, systemPrompt: presetPromptOf({ entries }), temperature: temp, maxTokens: tokens, updatedAt: new Date().toISOString() });
      dirtyRef.current = false;
      try { sessionStorage.removeItem(`mingle:lib-draft:${tab}:${saved.id}`); } catch { /* ignore */ }
      onSavePreset(saved); onToast(`预设「${saved.name}」已保存。`);
    } else {
      const entries = (draft.entries || []).map((entry) => ({
        ...entry,
        id: entry.id, name: entry.name, content: entry.content, constant: Boolean(entry.constant),
        enabled: entry.enabled !== false, priority: Number(entry.priority) || 0,
        keywords: entryKeywordsOf(entry),
        secondaryKeys: entrySecondaryKeysOf(entry),
        selective: entry.selective !== false,
        selectiveLogic: normalizeSelectiveLogic(entry.selectiveLogic, 'AND_ANY'),
        caseSensitive: entry.caseSensitive === true,
        matchWholeWords: entry.matchWholeWords === true,
        appearanceMoss: String(entry.appearanceMoss || '').trim(),
        appearanceTags: String(entry.appearanceTags || '').trim(),
      }));
      const saved = normalizeWorldBook({
        ...draft,
        scanDepth: scanDepthDraftValue(draft.scanDepth),
        recursiveScanning: draft.recursiveScanning === '' || draft.recursiveScanning === undefined ? null : draft.recursiveScanning,
        tokenBudget: tokenBudgetDraftValue(draft.tokenBudget),
        entries,
        updatedAt: new Date().toISOString(),
      });
      dirtyRef.current = false;
      try { sessionStorage.removeItem(`mingle:lib-draft:${tab}:${saved.id}`); } catch { /* ignore */ }
      onSaveWorldBook(saved); onToast(`世界书「${saved.name}」已保存。`);
    }
  }

  /* ---------- 预设条目操作 ---------- */
  function addPresetEntry() {
    const entry = { id: crypto.randomUUID(), name: '新条目', content: '', enabled: false, role: 'system', position: 'system' };
    patch({ entries: [...(draft.entries || []), entry] });
    setExpandedEntryId(entry.id);
  }
  function patchPresetEntry(entryId, change) { patch({ entries: (draft.entries || []).map((entry) => (entry.id === entryId ? { ...entry, ...change } : entry)) }); }
  function removePresetEntry(entryId) { patch({ entries: (draft.entries || []).filter((entry) => entry.id !== entryId) }); if (expandedEntryId === entryId) setExpandedEntryId(''); }
  function duplicatePresetEntry(entryId) {
    const list = draft.entries || [];
    const index = list.findIndex((entry) => entry.id === entryId);
    if (index < 0) return;
    const copy = { ...list[index], id: crypto.randomUUID(), name: `${list[index].name} 副本` };
    patch({ entries: [...list.slice(0, index + 1), copy, ...list.slice(index + 1)] });
  }
  function movePresetEntry(entryId, direction) {
    const list = draft.entries || [];
    const index = list.findIndex((entry) => entry.id === entryId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= list.length) return;
    const entries = [...list];
    [entries[index], entries[target]] = [entries[target], entries[index]];
    patch({ entries });
  }

  /* ---------- 世界书条目操作 ---------- */
  function addEntry() {
    patch({ entries: [...(draft.entries || []), { id: crypto.randomUUID(), name: '新条目', keywordsText: '', secondaryKeysText: '', content: '', constant: false, enabled: false, priority: 0, selective: true, selectiveLogic: 'AND_ANY', caseSensitive: false, matchWholeWords: false }] });
  }
  function patchEntry(index, value) { patch({ entries: (draft.entries || []).map((entry, i) => (i === index ? { ...entry, ...value } : entry)) }); }
  function removeEntry(index) { patch({ entries: (draft.entries || []).filter((_, i) => i !== index) }); }
  function moveWorldEntry(visibleIndex, delta) {
    const target = visibleWorldEntries[visibleIndex + delta];
    const current = visibleWorldEntries[visibleIndex];
    if (!target || !current) return;
    const list = [...(draft.entries || [])];
    const from = current.index;
    const to = target.index;
    [list[from], list[to]] = [list[to], list[from]];
    patch({ entries: list });
  }
  function duplicateEntry(index) {
    const list = draft.entries || [];
    const entry = list[index];
    if (!entry) return;
    const copy = { ...entry, id: crypto.randomUUID(), name: `${entry.name} 副本` };
    patch({ entries: [...list.slice(0, index + 1), copy, ...list.slice(index + 1)] });
  }

  function setAllPresetEntries(enabled) {
    patch({ entries: (draft?.entries || []).map((entry) => ({ ...entry, enabled })) });
  }
  function setAllWorldEntries(enabled) {
    patch({ entries: (draft?.entries || []).map((entry) => ({ ...entry, enabled })) });
  }
  const entryQueryNorm = entryQuery.trim().toLowerCase();
  const matchesEntryQuery = (entry, extra = '') => !entryQueryNorm || `${entry?.name || ''}\n${entry?.content || ''}\n${extra}`.toLowerCase().includes(entryQueryNorm);
  const presetEntriesAll = draft?.entries || [];
  const visiblePresetEntries = presetEntriesAll
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => matchesEntryQuery(entry) && (!onlyEnabled || entry.enabled !== false));
  const visibleWorldEntries = (draft?.entries || [])
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => matchesEntryQuery(entry, `${entry.keywordsText || ''}\n${entry.secondaryKeysText || ''}`) && (!onlyEnabled || entry.enabled !== false));
  const worldTest = (() => {
    const input = worldTestText.trim();
    if (!input) return null;
    const scanDepth = scanDepthDraftValue(draft?.scanDepth) ?? WORLDINFO_GLOBAL_SCAN_DEPTH;
    const bookTemplate = {
      id: draft?.id || 'draft-worldbook',
      name: draft?.name || '当前世界书',
      enabled: true,
      scanDepth,
      entries: (draft?.entries || []).map((entry) => ({
        ...entry,
        id: entry.id,
        name: entry.name,
        content: entry.content,
        constant: Boolean(entry.constant),
        enabled: entry.enabled !== false,
        priority: Number(entry.priority) || 0,
        keywords: entryKeywordsOf(entry),
        secondaryKeys: entrySecondaryKeysOf(entry),
        selective: entry.selective !== false,
        selectiveLogic: normalizeSelectiveLogic(entry.selectiveLogic, 'AND_ANY'),
        caseSensitive: entry.caseSensitive === true,
        matchWholeWords: entry.matchWholeWords === true,
      })),
    };
    const testMessages = [{ role: 'user', content: input }];
    const baseResult = buildWorldInfoDetailed([{ ...bookTemplate, recursiveScanning: false }], testMessages, {}, { scanDepth, recursiveScanning: false, tokenBudget: 0 });
    const recursiveResult = buildWorldInfoDetailed([{ ...bookTemplate, recursiveScanning: true }], testMessages, {}, { scanDepth, recursiveScanning: true, tokenBudget: 0 });
    const recursiveExtraHits = recursiveResult.matches.filter((item) => item.mode === 'recursive');
    const recursionOn = draft?.recursiveScanning === true;
    const activeResult = recursionOn ? recursiveResult : baseResult;
    return {
      recursionOn,
      activeHits: activeResult.matches,
      baseHits: baseResult.matches,
      recursiveExtraCount: recursiveExtraHits.length,
      secondaryMisses: activeResult.skipped.filter((item) => item.reason === 'secondary-missing'),
      primaryMisses: activeResult.skipped.filter((item) => item.reason === 'primary-missing'),
      budgetSkips: activeResult.skipped.filter((item) => item.reason === 'budget'),
    };
  })();

  function onDeletePresetOrBook(kind, id) {
    if (kind === 'presets') onDeletePreset(id); else onDeleteWorldBook(id);
    onToast('已删除。');
  }

  function togglePreset(item, checked) {
    // 预设必须有一个被勾选：取消当前预设的勾无效，点另一个则切换过去
    if (!checked || activePresetId === item.id) return;
    onSetActivePreset?.(item.id);
  }

  function toggleWorldBook(item, checked) {
    const saved = normalizeWorldBook({ ...item, enabled: checked, updatedAt: new Date().toISOString() });
    onSaveWorldBook?.(saved);
    onToast?.(`世界书「${item.name}」已${checked ? '打勾启用' : '取消勾选并停用'}。`, checked ? 'success' : 'info');
  }

  async function removeItem(target) {
    if (!target || target.builtin) return;
    setMenu(null);
    const presetUsage = tab === 'presets' ? (sessions || []).filter((session) => session.presetId === target.id).length : 0;
    const confirmText = presetUsage
      ? `删除预设「${target.name}」？\n\n有 ${presetUsage} 个对话正在使用此预设，删除后这些对话将改用默认预设「${DEFAULT_PRESET_NAME}」。`
      : `删除「${target.name}」？`;
    if (!(await confirmDialog({ title: tab === 'presets' ? '删除预设' : '删除世界书', message: confirmText, confirmLabel: '删除', danger: true }))) return;
    dirtyRef.current = false;
    try { sessionStorage.removeItem(`mingle:lib-draft:${tab}:${target.id}`); } catch { /* ignore */ }
    onDeletePresetOrBook(tab, target.id);
    if (editing) setEditing(false);
  }

  const presetEntries = draft?.entries || [];
  // T39 体积可见：预设在列表/编辑页显示启用条目数、字符与估算 token（估算，不是账单）。
  const draftPresetSize = summarizePresetSize(draft || {});
  const draftWorldSize = summarizeWorldBookSize(draft || {});
  const draftSizeText = isPresets ? formatPresetSizeText(draftPresetSize) : formatWorldBookSizeText(draftWorldSize);
  const draftSizeStatus = isPresets ? draftPresetSize.status : draftWorldSize.status;
  const showEditor = editing && Boolean(draft);
  const menuItem = menu ? items.find((entry) => entry.id === menu.id) : null;
  const moreMenu = menu && menuItem ? (
    <div className="lib-row-menu" role="menu" style={{ top: menu.top, left: menu.left }} onContextMenu={(event) => event.preventDefault()}>
      {isPresets && <button
        type="button"
        role="menuitem"
        disabled={activePresetId === menuItem.id}
        title={activePresetId === menuItem.id ? '当前默认预设' : '设为默认预设（当前对话与新对话都会使用）'}
        onClick={() => { setMenu(null); if (activePresetId !== menuItem.id) onSetActivePreset?.(menuItem.id); }}
      ><Check size={14} />{activePresetId === menuItem.id ? '当前默认' : '设为默认'}</button>}
      <button type="button" role="menuitem" onClick={() => openEditor(menuItem.id)}><Pencil size={14} />编辑</button>
      <button type="button" role="menuitem" onClick={() => exportListItem(menuItem)}><Download size={14} />导出</button>
      {!menuItem.builtin && <button type="button" role="menuitem" className="danger" onClick={() => removeItem(menuItem)}><Trash2 size={14} />删除</button>}
    </div>
  ) : null;

  return <main className={`main-panel full-panel character-center library-center lib-tavo ${embedded ? 'is-embedded' : ''}`}>
    <div className="lib-tavo-scroll" onScroll={() => { if (menu) setMenu(null); }}>
      <div className="lib-tavo-container">
        {!embedded && <header className="lib-standalone-head">
          <div className="lib-standalone-title">
            <span className="eyebrow">PRESETS & LORE</span>
            <h1>预设与世界书</h1>
          </div>
          <div className="lib-tabs">
            <button type="button" className={tab === 'presets' ? 'active' : ''} onClick={() => switchTab('presets')}>预设 <span>{presets.length}</span></button>
            <button type="button" className={tab === 'worldbooks' ? 'active' : ''} onClick={() => switchTab('worldbooks')}>世界书 <span>{worldBooks.length}</span></button>
          </div>
        </header>}

        {showEditor ? <>
          <div className="lib-edit-top">
            <button type="button" className="lib-back-btn" onClick={backToList}><ChevronLeft size={16} />返回列表</button>
          </div>
          <div className="cc-detail-body lib-body lib-edit-body">
            <div className="lib-head">
              <div className="lib-head-fields">
                <label>名称<input value={draft.name} onChange={(event) => patch({ name: event.target.value })} /></label>
                <label>简介<input value={draft.description} onChange={(event) => patch({ description: event.target.value })} /></label>
              </div>
              <div className="cc-actions">
                <button className="save-button" onClick={save}><Save size={15} />保存</button>
                <button className="test-button" onClick={() => (tab === 'presets' ? onExportPreset(draft) : onExportWorldBook(exportWorldBookDraft()))}><Download size={14} />导出 JSON</button>
                {tab === 'worldbooks' && <TickCheck className="lib-book-enable" checked={draft.enabled !== false} onChange={(checked) => patch({ enabled: checked })} label="启用这本世界书" title="打勾后这本世界书才会注入设定" />}
                {!draft.builtin && <button className="cc-danger" onClick={() => removeItem(draft)}><Trash2 size={14} />删除</button>}
              </div>
            </div>

            {tab === 'presets' ? <>
              <section className="cc-section">
                <div className="lib-entries-head">
                  <h3>预设条目 <span>{presetEntries.filter((entry) => entry.enabled !== false).length} / {presetEntries.length} 已勾选 · 只有打勾的条目会按顺序拼进提示词</span></h3>
                  <button className="text-action" onClick={addPresetEntry}><Plus size={13} />添加条目</button>
                </div>
                <p className={`lib-size-summary is-${draftSizeStatus}`}>
                  {draftSizeText}
                  {draftPresetSize.overWarn ? ` · ${draftPresetSize.statusLabel}（超过 ${draftPresetSize.warnThreshold} token 提醒线${draftPresetSize.overDanger ? ` / ${draftPresetSize.dangerThreshold} token 警戒线` : ''}），可能挤占上下文，建议停用部分条目或换轻量预设` : ''}
                </p>
                <div className="lib-entry-tools">
                  <input className="lib-entry-search" type="search" value={entryQuery} onChange={(event) => setEntryQuery(event.target.value)} placeholder="搜索条目名称或内容" />
                  <label className="lib-check"><input type="checkbox" checked={onlyEnabled} onChange={(event) => setOnlyEnabled(event.target.checked)} />只看已勾选</label>
                  <div className="lib-entry-bulk">
                    <button type="button" className="text-action" onClick={() => setAllPresetEntries(true)}>全部勾选</button>
                    <button type="button" className="text-action" onClick={() => setAllPresetEntries(false)}>全部取消</button>
                    <button type="button" className="text-action" onClick={() => { setAllExpanded(!allExpanded); setExpandedEntryId(''); }}>{allExpanded ? '全部收起' : '全部展开'}</button>
                  </div>
                </div>
                <div className="lib-prompt-list">
                  {visiblePresetEntries.map(({ entry, index }) => {
                    const enabled = entry.enabled !== false;
                    const expanded = allExpanded || expandedEntryId === entry.id;
                    return <div className={`lib-prompt-card ${enabled ? '' : 'disabled'} ${expanded ? 'expanded' : ''}`} key={entry.id}>
                      <div className="lib-prompt-head">
                        <button type="button" className="lib-prompt-star" title={expanded ? '收起' : '展开编辑'} onClick={() => { if (allExpanded) { setAllExpanded(false); setExpandedEntryId(entry.id); } else setExpandedEntryId(expanded ? '' : entry.id); }}><Sparkles size={14} /></button>
                        <input className="lib-prompt-name" value={entry.name} onChange={(event) => patchPresetEntry(entry.id, { name: event.target.value })} placeholder="条目名称" onFocus={() => { if (!allExpanded) setExpandedEntryId(entry.id); }} />
                        <div className="lib-prompt-actions">
                          <button type="button" title="上移" disabled={index === 0} onClick={() => movePresetEntry(entry.id, -1)}><ChevronUp size={15} /></button>
                          <button type="button" title="下移" disabled={index === presetEntries.length - 1} onClick={() => movePresetEntry(entry.id, 1)}><ChevronDown size={15} /></button>
                          <button type="button" title={expanded ? '收起' : '编辑'} onClick={() => { if (allExpanded) { setAllExpanded(false); setExpandedEntryId(entry.id); } else setExpandedEntryId(expanded ? '' : entry.id); }}><Pencil size={14} /></button>
                          <button type="button" title="复制条目" onClick={() => duplicatePresetEntry(entry.id)}><Copy size={14} /></button>
                          <button type="button" title="删除条目" onClick={() => removePresetEntry(entry.id)}><Trash2 size={14} /></button>
                          <TickCheck checked={enabled} onChange={(checked) => patchPresetEntry(entry.id, { enabled: checked })} label="生效" title="打勾后此条目才会拼进系统提示词" />
                        </div>
                      </div>
                      {expanded
                        ? <div className="lib-prompt-body">
                          <div className="lib-param-grid">
                            <label>条目角色
                              <select value={entry.role || 'system'} onChange={(event) => {
                                const role = event.target.value;
                                patchPresetEntry(entry.id, { role, ...(role === 'system' ? {} : { position: 'system' }) });
                              }}>
                                <option value="system">系统提示词</option>
                                <option value="user">用户示例（user）</option>
                                <option value="assistant">助手示例（assistant）</option>
                              </select>
                            </label>
                            <label>插入位置
                              <select value={entry.position || 'system'} disabled={(entry.role || 'system') !== 'system'} onChange={(event) => patchPresetEntry(entry.id, { position: event.target.value })}>
                                <option value="system">系统提示词内</option>
                                <option value="authorNote">作者注（历史前）</option>
                                <option value="postHistory">Post-History（历史后）</option>
                              </select>
                            </label>
                          </div>
                          <p className="lib-prompt-meta">用户/助手条目作为 few-shot 示例；作者注放在聊天历史前，Post-History 放在历史后、平台身份锁前。</p>
                          <textarea className="lib-textarea" rows={Math.min(16, Math.max(4, Math.ceil((entry.content || '').length / 60)))} value={entry.content} onChange={(event) => patchPresetEntry(entry.id, { content: event.target.value })} placeholder="这条预设提示词的内容……" />
                        </div>
                        : <p className="lib-prompt-preview" onClick={() => { if (!allExpanded) setExpandedEntryId(entry.id); }}>{String(entry.content || '').replace(/\s+/g, ' ').trim().slice(0, 100) || '（空条目，点击编辑）'}</p>}
                    </div>;
                  })}
                  {!presetEntries.length && <p className="cc-empty-text">还没有条目，点击右上角「添加条目」。</p>}
                  {presetEntries.length > 0 && !visiblePresetEntries.length && <p className="cc-empty-text">没有匹配当前搜索/筛选条件的条目。</p>}
                </div>
              </section>
              <section className="cc-section">
                <h3>采样参数 <span>留空则跟随会话/全局设置</span></h3>
                <div className="lib-param-grid">
                  <label>温度（0-2）<input type="number" step="0.1" min="0" max="2" value={draft.temperature} onChange={(event) => patch({ temperature: event.target.value })} placeholder="跟随全局" /></label>
                  <label>最大输出长度<input type="number" step="128" min="64" value={draft.maxTokens} onChange={(event) => patch({ maxTokens: event.target.value })} placeholder="跟随全局" /></label>
                </div>
              </section>
            </> : <>
              <section className="cc-section">
                <h3>世界书说明 <span>{draft.entries?.length || 0} 个条目</span></h3>
                <p className="cc-empty-text">只有打勾启用的世界书才会在聊天时扫描：打勾的常驻条目始终生效；打勾的关键词条目在最近若干条消息（默认最近 6 条）中出现关键词时注入系统提示词。次要关键词支持 AND_ANY / AND_ALL / NOT_ANY / NOT_ALL 逻辑，并可启用区分大小写与全词匹配。未打勾的世界书或条目不会生效。</p>
                <p className={`lib-size-summary is-${draftSizeStatus}`}>
                  {draftSizeText}
                  {draftWorldSize.overWarn ? ` · ${draftWorldSize.statusLabel}（超过 ${draftWorldSize.warnThreshold} token 提醒线${draftWorldSize.overDanger ? ` / ${draftWorldSize.dangerThreshold} token 警戒线` : ''}），可能挤占上下文，建议停用部分条目或调低 Token 预算` : ''}
                </p>
              </section>
              <section className="cc-section">
                <h3>触发与预算 <span>留空则跟随全局设置</span></h3>
                <div className="lib-param-grid">
                  <label>扫描深度（1-50）<input type="number" min="1" max="50" step="1" value={draft.scanDepth ?? ''} onChange={(event) => {
                    const raw = event.target.value;
                    if (raw === '') { patch({ scanDepth: null }); return; }
                    const value = Number(raw);
                    if (Number.isFinite(value)) patch({ scanDepth: value });
                  }} placeholder="跟随全局（6 条）" /><small className="cc-empty-text" style={{ fontWeight: 400 }}>留空跟随全局（6 条）；只扫描最近这么多条消息。</small></label>
                  <label>递归触发<select value={draft.recursiveScanning === true ? 'true' : draft.recursiveScanning === false ? 'false' : ''} onChange={(event) => {
                    const raw = event.target.value;
                    patch({ recursiveScanning: raw === '' ? null : raw === 'true' });
                  }} style={{ minHeight: 33, padding: '7px 9px', border: '1px solid var(--t-line,#e1e7e4)', borderRadius: 8, background: 'var(--t-input,#fff)', color: 'var(--t-ink,#33424a)', fontSize: 11, fontFamily: 'inherit' }}>
                    <option value="">跟随全局</option>
                    <option value="true">开启</option>
                    <option value="false">关闭</option>
                  </select><small className="cc-empty-text" style={{ fontWeight: 400 }}>开启后，已命中条目的正文可继续触发其他条目（最多 3 轮）。</small></label>
                  <label>Token 预算<input type="number" min="0" step="64" value={draft.tokenBudget ?? ''} onChange={(event) => {
                    const raw = event.target.value;
                    if (raw === '') { patch({ tokenBudget: null }); return; }
                    const value = Number(raw);
                    if (Number.isFinite(value)) patch({ tokenBudget: Math.max(0, Math.round(value)) });
                  }} placeholder="不限制" /><small className="cc-empty-text" style={{ fontWeight: 400 }}>空或 0 = 不限制；按统一估算 token（中文约 1.6 字/token、英文约 4 字符/token；估算，不是账单）裁剪超预算条目。</small></label>
                </div>
              </section>
              <section className="cc-section">
                <div className="lib-entries-head"><h3>条目列表 <span>{draft.entries?.filter((entry) => entry.enabled !== false).length || 0} / {draft.entries?.length || 0} 已勾选</span></h3><button className="text-action" onClick={addEntry}><Plus size={13} />添加条目</button></div>
                <div className="lib-entry-tools">
                  <input className="lib-entry-search" type="search" value={entryQuery} onChange={(event) => setEntryQuery(event.target.value)} placeholder="搜索条目名称、关键词或内容" />
                  <label className="lib-check"><input type="checkbox" checked={onlyEnabled} onChange={(event) => setOnlyEnabled(event.target.checked)} />只看已勾选</label>
                  <div className="lib-entry-bulk">
                    <button type="button" className="text-action" onClick={() => setAllWorldEntries(true)}>全部勾选</button>
                    <button type="button" className="text-action" onClick={() => setAllWorldEntries(false)}>全部取消</button>
                  </div>
                </div>
                <div className="lib-order-hint">世界书条目按列表从上到下依次发送：越靠上的条目越先注入系统提示词；可用「上移 / 下移」调整顺序。</div>
                {visibleWorldEntries.map(({ entry, index }, visibleIndex) => <div className={`lib-entry ${entry.enabled === false ? 'disabled' : ''}`} key={entry.id}>
                  <div className="lib-entry-top">
                    <button className="icon-button small" title="上移（更先发送）" disabled={visibleIndex === 0} onClick={() => moveWorldEntry(visibleIndex, -1)}><ChevronUp size={14} /></button>
                    <button className="icon-button small" title="下移（更后发送）" disabled={visibleIndex === visibleWorldEntries.length - 1} onClick={() => moveWorldEntry(visibleIndex, 1)}><ChevronDown size={14} /></button>
                    <input className="lib-entry-name" value={entry.name} onChange={(event) => patchEntry(index, { name: event.target.value })} placeholder="条目名称" />
                    <label className="lib-check"><input type="checkbox" checked={Boolean(entry.constant)} onChange={(event) => patchEntry(index, { constant: event.target.checked })} />常驻</label>
                    <button className="icon-button small" title="复制条目" onClick={() => duplicateEntry(index)}><Copy size={14} /></button>
                    <button className="icon-button small danger" title="删除条目" onClick={() => removeEntry(index)}><Trash2 size={14} /></button>
                    <TickCheck checked={entry.enabled !== false} onChange={(checked) => patchEntry(index, { enabled: checked })} label="启用" title="打勾后此条目才会生效" />
                  </div>
                  <label className="lib-entry-keywords">触发关键词（用逗号分隔，常驻条目可留空）<input value={entry.keywordsText} onChange={(event) => patchEntry(index, { keywordsText: event.target.value })} placeholder="例如：魔法学院，咒语，院长" /></label>
                  <label className="lib-entry-keywords">次要关键词（可选，按下方逻辑判定）<input value={entry.secondaryKeysText ?? ''} onChange={(event) => patchEntry(index, { secondaryKeysText: event.target.value })} placeholder="例如：院长，魔法" /></label>
                  <div className="lib-entry-match-options" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, margin: '4px 0 2px' }}>
                    <label className="lib-check"><input type="checkbox" checked={entry.caseSensitive === true} onChange={(event) => patchEntry(index, { caseSensitive: event.target.checked })} />区分大小写</label>
                    <label className="lib-check"><input type="checkbox" checked={entry.matchWholeWords === true} onChange={(event) => patchEntry(index, { matchWholeWords: event.target.checked })} />全词匹配（英文按词边界）</label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--t-ink-2,#52645f)' }}>次要关键词逻辑
                      <select value={normalizeSelectiveLogic(entry.selectiveLogic, 'AND_ANY')} onChange={(event) => patchEntry(index, { selectiveLogic: event.target.value })} style={{ minHeight: 30, padding: '4px 8px', border: '1px solid var(--t-line,#e1e7e4)', borderRadius: 7, background: 'var(--t-input,#fff)', color: 'var(--t-ink,#33424a)', fontSize: 11.5, fontFamily: 'inherit' }}>
                        <option value="AND_ANY">AND ANY（任一命中）</option>
                        <option value="AND_ALL">AND ALL（全部命中）</option>
                        <option value="NOT_ANY">NOT ANY（全部不命中）</option>
                        <option value="NOT_ALL">NOT ALL（至少一个不命中）</option>
                      </select>
                    </label>
                  </div>
                  <textarea className="lib-textarea" rows={3} value={entry.content} onChange={(event) => patchEntry(index, { content: event.target.value })} placeholder="命中关键词时注入给模型的设定内容" />
                  <label className="lib-entry-keywords">角色外观 · 通用标签（用于生成外观档案种子，英文逗号标签）
                    <input value={entry.appearanceTags || ''} onChange={(event) => patchEntry(index, { appearanceTags: event.target.value })} placeholder="例如：1girl, long black hair, high ponytail, glasses, white shirt, dark pleated skirt" />
                    <small className="field-hint">这里只用于首次生成角色外观档案（眼睛/脸型/头发/体型/衣服/配饰/特征等）；之后由每轮 AI 的 &lt;appearance&gt; 数据块更新档案并用于配图约束，不再直接拼进提示词。旧版 Moss 自然语言外观字段仅作兼容保留，仅在通用标签留空时回退读取。</small>
                  </label>
                </div>)}
                {!(draft.entries || []).length && <p className="cc-empty-text">还没有条目，点击右上角「添加条目」。</p>}
                {(draft.entries || []).length > 0 && !visibleWorldEntries.length && <p className="cc-empty-text">没有匹配当前搜索/筛选条件的条目。</p>}
                <div className="lib-world-test">
                  <label>关键词命中测试（输入一段文字，看看会触发哪些已启用的世界书条目）
                    <textarea rows={2} value={worldTestText} onChange={(event) => setWorldTestText(event.target.value)} placeholder="例如：我走进魔法学院的院长办公室，墙上挂着一幅古老画像……" />
                  </label>
                  {worldTest && <div className="lib-world-hits">
                    {worldTest.activeHits.length
                      ? <>
                        {worldTest.recursionOn
                          ? `预计命中 ${worldTest.activeHits.length} 条（直接命中 ${worldTest.baseHits.length} 条，递归触发 ${worldTest.recursiveExtraCount} 条）：`
                          : `预计命中 ${worldTest.baseHits.length} 条${worldTest.recursiveExtraCount > 0 ? `；启用递归时可能继续触发 ${worldTest.recursiveExtraCount} 条` : ''}：`}
                        {worldTest.activeHits.map((hit) => <em key={hit.entryId} title={`主关键词：${hit.keywords.join('、') || '无（常驻）'}${hit.secondaryKeys.length ? `；次要关键词：${hit.secondaryKeys.join('、')}` : ''}${hit.selectiveLogic ? `；逻辑：${hit.selectiveLogic}` : ''}${hit.reason ? `；原因：${hit.reason}` : ''}`}>
                          {hit.entryName}{hit.mode === 'constant' ? '（常驻）' : hit.mode === 'recursive' ? `（递归触发${hit.via ? ` ← ${hit.via}` : ''}）` : ''}
                        </em>)}
                      </>
                      : <>没有命中的已启用条目（常驻条目会始终生效）。{worldTest.recursiveExtraCount > 0 ? `启用递归时可能继续触发 ${worldTest.recursiveExtraCount} 条。` : ''}</>}
                    {worldTest.secondaryMisses.length > 0 && <span>次关键词逻辑未通过 {worldTest.secondaryMisses.length} 条：{worldTest.secondaryMisses.map((item, idx) => <span key={item.entryId} title={item.detail || ''}>{idx ? '、' : ''}{item.entryName}</span>)}</span>}
                    {worldTest.primaryMisses.length > 0 && <span>主关键词未命中 {worldTest.primaryMisses.length} 条</span>}
                    {worldTest.budgetSkips.length > 0 && <span>超出 Token 预算 {worldTest.budgetSkips.length} 条</span>}
                  </div>}
                </div>
              </section>
            </>}
          </div>
        </> : <>
          <div className="lib-toolbar">
            <label className="lib-search">
              <Search size={16} aria-hidden="true" />
              <input type="search" value={query} onChange={(event) => { setQuery(event.target.value); setMenu(null); }} placeholder={`搜索${noun}`} aria-label={`搜索${noun}`} autoComplete="off" />
            </label>
            <div className="lib-toolbar-actions">
              <button type="button" className="lib-pill-btn primary" onClick={createNew}><Plus size={16} />新建</button>
              <button type="button" className="lib-pill-btn" onClick={() => { setMenu(null); fileRef.current?.click(); }}><Upload size={15} />导入</button>
            </div>
          </div>

          {filteredItems.length ? <div className="lib-row-list" role="list">
            {filteredItems.map((item) => {
              const menuOpen = menu?.id === item.id;
              const off = tab === 'worldbooks' && item.enabled === false;
              const Icon = isPresets ? Code : BookOpen;
              const ticked = isPresets ? activePresetId === item.id : item.enabled !== false;
              const itemSize = isPresets ? summarizePresetSize(item) : summarizeWorldBookSize(item);
              const itemSizeText = isPresets ? formatPresetSizeText(itemSize) : formatWorldBookSizeText(itemSize);
              return <div role="listitem" key={item.id} className={`lib-row ${off ? 'is-off' : ''} ${menuOpen ? 'menu-open' : ''}`}>
                <TickCheck
                  className="lib-row-tick"
                  checked={ticked}
                  onChange={(checked) => { if (isPresets) togglePreset(item, checked); else toggleWorldBook(item, checked); }}
                  title={isPresets ? '打勾启用此预设（预设必选；当前对话与新对话默认都会使用）' : '打勾后这本世界书才会生效'}
                />
                <button type="button" className="lib-row-main" onClick={() => openEditor(item.id)}>
                  <span className={`lib-row-icon ${isPresets ? 'preset' : 'worldbook'}`}><Icon size={19} /></span>
                  <span className="lib-row-copy">
                    <span className="lib-row-title">
                      <b>{item.name}</b>
                      {isPresets && item.id === DEFAULT_PRESET_ID && <em className="lib-row-flag">内置</em>}
                      {isPresets && ticked && <em className="lib-row-flag default">已启用</em>}
                      {!isPresets && item.builtin && <em className="lib-row-flag">内置</em>}
                      {off && <em className="lib-row-flag off">未打勾</em>}
                      {tab === 'worldbooks' && !off && <em className="lib-row-flag ok">已勾选</em>}
                      {itemSize.overWarn && <em className={`lib-row-flag size-${itemSize.status}`}>{itemSize.statusLabel}</em>}
                    </span>
                    <small>{item.description || (isPresets ? '自定义预设' : `${item.entries?.length || 0} 个条目`)}</small>
                    <small className={`lib-size-line is-${itemSize.status}`} title="估算，不是账单">{itemSizeText}</small>
                  </span>
                </button>
                {!item.builtin && <button type="button" className="lib-row-delete" title={`删除${noun}「${item.name}」`} aria-label={`删除${noun} ${item.name}`} onClick={(event) => { event.stopPropagation(); removeItem(item); }}><Trash2 size={15} /></button>}
                <div className="lib-row-menu-wrap">
                  <button type="button" className="lib-row-more" title="更多" aria-label={`${item.name} 更多操作`} aria-haspopup="menu" aria-expanded={menuOpen} onClick={(event) => toggleMenu(event, item)}><MoreHorizontal size={18} /></button>
                </div>
              </div>;
            })}
          </div> : <div className="lib-empty">
            {keyword ? <Search size={24} /> : (isPresets ? <Code size={24} /> : <BookOpen size={24} />)}
            <b>{keyword ? `没有找到匹配的${noun}` : `还没有${noun}`}</b>
            <span>{keyword ? '换一个关键词试试。' : '点击上方「新建」或「导入」开始。'}</span>
          </div>}
        </>}
      </div>
    </div>
    {moreMenu}
    <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={importFile} />
  </main>;
}
