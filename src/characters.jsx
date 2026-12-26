import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Bot, Check, ChevronDown, Download, ImagePlus, Pencil, Plus, Search, Smile, Trash2, Upload, X } from 'lucide-react';
import { CHARACTER_CATEGORIES, CHARACTER_COLORS, MAX_EMOTIONS, createPersona, normalizePersona, pickDefaultEmotion, resolveMacros } from './characters.js';
import { buildDefaultPersonaGreeting, buildDefaultPersonaPrompt } from './firstRun.js';
import { EMOTION_IMAGE_MAX_BYTES, dataUrlBytes, isCharacterCardPayload, parseCharxCharacterCard, parsePngCharacterCard, prepareCardPersona, shrinkEmotionImage } from './cardimport.js';
import { confirmDialog } from './confirm.js';

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取图片文件失败。'));
    reader.readAsDataURL(file);
  });
}

function newEmotionId() {
  return globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `emo-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function isImageFile(file) {
  return Boolean(file && (String(file.type || '').startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(String(file.name || ''))));
}

/** 导入完成后的简短 toast：保留项数、表情张数、不支持的资产数、提示数。 */
function importToastMessage(persona, report, worldBook, savedBook) {
  const kept = Array.isArray(report?.kept) ? report.kept.length : 0;
  const emotionCount = Array.isArray(persona?.emotions) ? persona.emotions.length : 0;
  const unsupported = Array.isArray(report?.unsupported) ? report.unsupported.length : 0;
  const warnings = Array.isArray(report?.warnings) ? report.warnings.length : 0;
  const bits = [];
  if (kept) bits.push(`保留 ${kept} 项`);
  if (emotionCount) bits.push(`支持表情 ${emotionCount} 张`);
  if (unsupported) bits.push(`跳过 ${unsupported} 个暂不支持资产`);
  if (warnings) bits.push(`${warnings} 条提示`);
  let message = bits.length ? `已导入角色「${persona?.name || '未命名角色'}」：${bits.join('，')}` : `已导入角色「${persona?.name || '未命名角色'}」`;
  if (savedBook) message += `，并创建世界书「${savedBook.name}」（${worldBook?.entries?.length || 0} 条设定，已启用）。`;
  else message += '。';
  return message;
}

/** 导出下拉菜单：onPick 收到 'mingle' | 'v2' | 'v3'，由调用方转成 onExport(persona, format)。 */
function ExportMenu({ onPick, className = 'test-button', placement = 'down', label = '导出角色卡' }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event) => { if (!rootRef.current?.contains(event.target)) setOpen(false); };
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const choose = (format) => { setOpen(false); onPick?.(format); };

  return <div className={`cc-export${open ? ' open' : ''}`} ref={rootRef}>
    <button type="button" className={className} aria-haspopup="menu" aria-expanded={open} title="选择导出格式" onClick={(event) => { event.stopPropagation(); setOpen((value) => !value); }}>
      <Download size={14} />{label}<ChevronDown size={12} className="cc-export-caret" />
    </button>
    {open && <div className={`cc-export-menu ${placement}`} role="menu" aria-label="选择导出格式">
      <button type="button" role="menuitem" onClick={() => choose('mingle')}><b>导出 Mingle JSON</b><small>Mingle 私有格式，保留表情立绘、背景等完整数据</small></button>
      <button type="button" role="menuitem" onClick={() => choose('v2')}><b>导出标准 V2 JSON</b><small>Tavern / SillyTavern Character Card V2</small></button>
      <button type="button" role="menuitem" onClick={() => choose('v3')}><b>导出标准 V3 JSON</b><small>含 assets（表情 / 头像 / 背景），兼容 V3 导入器</small></button>
    </div>}
  </div>;
}

function providerName(providers, id) {
  if (!id) return '';
  return (providers || []).find((item) => item.id === id)?.name || '';
}

function initialOf(name) {
  return Array.from(String(name || '?').trim())[0] || '?';
}

function coverGradient(color) {
  const base = /^#[0-9a-f]{6}$/i.test(String(color || '')) ? color : '#337f74';
  return `linear-gradient(145deg, ${base} 0%, ${base}cc 56%, #1f2c30 100%)`;
}

function Avatar({ persona, size = 'md' }) {
  const initial = initialOf(persona?.name);
  if (persona?.avatar) {
    return <span className={`cc-avatar ${size}`}><img src={persona.avatar} alt={persona.name || 'avatar'} /></span>;
  }
  return <span className={`cc-avatar ${size}`} style={{ background: persona?.color || '#337f74', color: '#fff' }}>{initial}</span>;
}

export function CharacterCenter({ personas, providers, currentPersonaId, userName = '你', autoImport = false, onAutoImportDone, autoCreate = false, onAutoCreateDone, onStartChat, onSave, onDelete, onExport, onImport, onImportWorldBook, onImportRegex, onToast }) {
  // 默认不选中任何角色，详情以弹窗展示，只有点击卡片时才打开
  const [selectedId, setSelectedId] = useState('');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('全部');
  const [editor, setEditor] = useState(null);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef(null);
  const autoImportRef = useRef(false);
  const autoCreateRef = useRef(false);

  const selected = personas.find((item) => item.id === selectedId) || null;

  useEffect(() => {
    if (!autoImport) { autoImportRef.current = false; return undefined; }
    if (autoImportRef.current) return undefined;
    autoImportRef.current = true;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const picked = await window.mingle.pickCharacterCard?.();
        if (!cancelled && picked?.name && typeof picked.base64 === 'string') {
          const bytes = Uint8Array.from(atob(picked.base64), (ch) => ch.charCodeAt(0));
          const type = /\.png$/i.test(picked.name) ? 'image/png' : 'application/json';
          await importCardFile(new File([bytes], picked.name, { type }));
        }
      } catch (error) {
        if (!cancelled) onToast?.(`导入失败：${error.message}`, 'error');
      } finally {
        if (!cancelled) onAutoImportDone?.();
      }
    }, 180);
    return () => { cancelled = true; clearTimeout(timer); onAutoImportDone?.(); };
  }, [autoImport]);

  // 从起始页「新建角色卡」直接进入角色页并打开新建编辑器（与 autoImport 同样只触发一次）
  useEffect(() => {
    if (!autoCreate) { autoCreateRef.current = false; return undefined; }
    if (autoCreateRef.current) return undefined;
    autoCreateRef.current = true;
    setSelectedId('');
    setEditor({ persona: null });
    onAutoCreateDone?.();
    return () => { autoCreateRef.current = false; onAutoCreateDone?.(); };
  }, [autoCreate]);

  // Esc 关闭角色详情弹窗（编辑弹窗自己处理 Esc 与未保存确认）
  useEffect(() => {
    if (!selectedId || editor) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('.cc-export-menu')) return; // 先由导出菜单自己关闭
      setSelectedId('');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedId, editor]);

  const categories = useMemo(() => ['全部', ...Array.from(new Set(personas.map((item) => item.category).filter(Boolean)))], [personas]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return personas.filter((item) => {
      if (category !== '全部' && item.category !== category) return false;
      if (!q) return true;
      return [item.name, item.description, item.category, ...(item.personality || [])].join(' ').toLowerCase().includes(q);
    });
  }, [personas, category, query]);

  async function importFile(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    await importCardFile(file);
  }

  async function importCardFile(file) {
    try {
      const isPng = file.type === 'image/png' || /\.png$/i.test(file.name);
      if (isPng) {
        const card = await parsePngCharacterCard(await file.arrayBuffer());
        // prepareCardPersona：同步映射 → 浏览器 canvas 压缩表情/背景 → 生成世界书与导入报告
        const { persona, worldBook, report } = await prepareCardPersona(card, await readAsDataUrl(file));
        const imported = await onImport(persona);
        if (imported?.id) setSelectedId(imported.id);
        let savedBook = null;
        if (worldBook && onImportWorldBook) savedBook = await onImportWorldBook(worldBook, '', imported?.id);
        const regexCount = onImportRegex?.(card, imported?.id) || 0;
        onToast?.(importToastMessage(persona, report, worldBook, savedBook) + (regexCount ? ` 同时导入 ${regexCount} 条角色卡正则规则。` : ''));
        return;
      }
      if (/\.charx$/i.test(file.name) || file.type === 'application/zip') {
        const card = await parseCharxCharacterCard(await file.arrayBuffer());
        const { persona, worldBook, report } = await prepareCardPersona(card, '');
        const imported = await onImport(persona);
        if (imported?.id) setSelectedId(imported.id);
        let savedBook = null;
        if (worldBook && onImportWorldBook) savedBook = await onImportWorldBook(worldBook, '', imported?.id);
        const regexCount = onImportRegex?.(card, imported?.id) || 0;
        onToast?.(importToastMessage(persona, report, worldBook, savedBook) + (regexCount ? ` 同时导入 ${regexCount} 条角色卡正则规则。` : ''));
        return;
      }
      const raw = JSON.parse(await file.text());
      const list = Array.isArray(raw) ? raw : [raw];
      if (!list.length || list.some((item) => !item || typeof item !== 'object' || Array.isArray(item))) throw new Error('角色卡格式不正确。');
      let lastImported = null;
      let lastToast = '';
      for (const entry of list) {
        // 兼容：Mingle 角色数据、SillyTavern V1/V2/V3 JSON、RisuAI/TavernAI 平铺字段、带 character_book 的角色卡
        if (isCharacterCardPayload(entry) || (entry.data && typeof entry.data === 'object' && typeof entry.data.name === 'string')) {
          const avatarRaw = entry.avatar ?? entry.data?.avatar;
          const avatar = typeof avatarRaw === 'string' && avatarRaw.startsWith('data:') ? avatarRaw : '';
          const { persona, worldBook, report } = await prepareCardPersona(entry, avatar);
          const imported = await onImport(persona);
          if (imported?.id) setSelectedId(imported.id);
          let savedBook = null;
          if (worldBook && onImportWorldBook) savedBook = await onImportWorldBook(worldBook, '', imported?.id);
          const regexCount = onImportRegex?.(entry, imported?.id) || 0;
          lastImported = imported;
          lastToast = importToastMessage(persona, report, worldBook, savedBook) + (regexCount ? ` 同时导入 ${regexCount} 条角色卡正则规则。` : '');
        } else if (entry.name) {
          const imported = await onImport(entry);
          if (imported?.id) setSelectedId(imported.id);
          lastImported = imported;
        } else {
          throw new Error('角色卡缺少 name 字段。');
        }
      }
      if (list.length === 1 && lastToast) onToast?.(lastToast);
      else if (lastImported) onToast?.(`已导入 ${list.length} 个角色。`, 'info');
    } catch (error) { onToast?.(`导入失败：${error.message}`, 'error'); }
  }

  async function deleteSelected() {
    if (!selected) return;
    if (await onDelete(selected.id) === false) return;
    setSelectedId('');
  }

  async function deletePersonaById(persona) {
    if (!persona || persona.builtin) return;
    if (await onDelete(persona.id) === false) return;
    if (selectedId === persona.id) setSelectedId('');
  }

  return <main
    className={`main-panel full-panel character-center ${dragOver ? 'dragging-card' : ''}`}
    onDragOver={(event) => { if (event.dataTransfer?.types?.includes('Files')) { event.preventDefault(); setDragOver(true); } }}
    onDragLeave={(event) => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragOver(false); }}
    onDrop={async (event) => {
      if (!event.dataTransfer?.files?.length) return;
      event.preventDefault();
      setDragOver(false);
      const file = [...event.dataTransfer.files].find((item) => /\.(png|json|charx)$/i.test(item.name) || item.type === 'image/png' || item.type === 'application/json' || item.type === 'application/zip');
      if (file) await importCardFile(file);
      else onToast?.('请拖入 PNG、JSON 或 CHARX 角色卡。', 'warning');
    }}
  >
    <div className="cc-toolbar">
      <label className="cc-search">
        <Search size={16} aria-hidden="true" />
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索角色" aria-label="搜索角色" autoComplete="off" />
        {query && <button type="button" className="cc-search-clear" title="清空搜索" aria-label="清空搜索" onClick={() => setQuery('')}><X size={14} /></button>}
      </label>
      <div className="cc-toolbar-actions">
        <button type="button" className="cc-btn primary" onClick={() => setEditor({ persona: null })}><Plus size={15} />新建</button>
        <button type="button" className="cc-btn" title="支持角色卡 JSON（Mingle / SillyTavern V1-V3 / RisuAI 等）、PNG 角色卡（chara/ccv3）与 Character Card V3 .charx（会自动导入自带的世界书）" onClick={() => fileRef.current?.click()}><Upload size={15} />导入角色卡</button>
      </div>
      <input ref={fileRef} type="file" accept=".json,.png,.charx,application/json,image/png,application/zip" hidden onChange={importFile} />
    </div>

    <div className="cc-filters">
      <div className="cc-categories" role="group" aria-label="角色分类">
        {categories.map((item) => <button type="button" key={item} className={item === category ? 'active' : ''} onClick={() => setCategory(item)}>{item}</button>)}
      </div>
      <span className="cc-count">{filtered.length} 个角色</span>
    </div>

    {!personas.length ? <div className="cc-empty">
      <span className="cc-empty-icon"><Bot size={24} /></span>
      <b>还没有角色</b>
      <span>新建一个角色，或导入 PNG / JSON 角色卡（支持 SillyTavern V2 / V3），然后开始对话。</span>
      <div className="cc-empty-actions">
        <button type="button" className="cc-btn primary" onClick={() => setEditor({ persona: null })}><Plus size={15} />新建角色</button>
        <button type="button" className="cc-btn" onClick={() => fileRef.current?.click()}><Upload size={15} />导入角色卡</button>
      </div>
    </div> : !filtered.length ? <div className="cc-empty cc-empty-nomatch">
      <span className="cc-empty-icon"><Search size={22} /></span>
      <b>没有匹配的角色</b>
      <span>试试更换关键词，或切换到其他分类。</span>
      <div className="cc-empty-actions">
        <button type="button" className="cc-btn" onClick={() => { setQuery(''); setCategory('全部'); }}><X size={14} />清除筛选</button>
      </div>
    </div> : <div className="cc-grid">
      {filtered.map((item) => <div className="cc-card-wrap" key={item.id}>
        <button type="button" className="cc-card" title={`查看「${item.name}」`} onClick={() => setSelectedId(item.id)}>
          <span className="cc-card-cover" style={{ background: coverGradient(item.color) }}>
            {item.avatar
              ? <img className="cc-card-img" src={item.avatar} alt={item.name} loading="lazy" />
              : <span className="cc-card-initial" aria-hidden="true">{initialOf(item.name)}</span>}
            {(item.id === currentPersonaId || item.builtin) && <span className="cc-card-marks">
              {item.id === currentPersonaId && <em className="cc-card-mark current">当前</em>}
              {item.builtin && <em className="cc-card-mark">内置</em>}
            </span>}
          </span>
          <span className="cc-card-body">
            <b className="cc-card-name">{item.name}</b>
            <small className="cc-card-desc">{item.description || item.category || '暂无简介'}</small>
          </span>
        </button>
        {!item.builtin && <button type="button" className="cc-card-delete" title={`删除角色「${item.name}」`} aria-label={`删除角色 ${item.name}`} onClick={(event) => { event.stopPropagation(); deletePersonaById(item); }}><Trash2 size={14} /></button>}
      </div>)}
    </div>}

    {dragOver && <div className="cc-drop-hint" aria-hidden="true">
      <Upload size={24} />
      <b>松开导入角色卡</b>
      <span>支持 PNG 角色卡与 JSON（含 SillyTavern V2 / V3）</span>
    </div>}

    {selected && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedId(''); }}>
      <section className="persona-dialog character-detail-dialog" role="dialog" aria-modal="true" aria-label={`${selected.name} 角色详情`}>
        <div className="cc-detail-scroll">
          <div className="cc-cover" style={{ background: coverGradient(selected.color) }}>
            <div className="cc-cover-inner">
              <Avatar persona={selected} size="lg" />
              <div className="cc-cover-copy">
                <span className="eyebrow">CHARACTER CARD</span>
                <h2>{selected.name}</h2>
                <p>{selected.description || '这个角色还没有简介'}</p>
              </div>
            </div>
            <button type="button" className="cc-detail-close" onClick={() => setSelectedId('')} title="关闭" aria-label="关闭"><X size={18} /></button>
          </div>
          <div className="cc-detail-body">
            <div className="cc-meta">
              <span className="cc-chip">{selected.category}</span>
              <span className="cc-chip ghost">{selected.builtin ? '内置角色' : '自定义角色'}</span>
              {(selected.emotions || []).length > 0 && <span className="cc-chip ghost">{(selected.emotions || []).length} 个表情</span>}
              {(selected.personality || []).map((tag) => <span className="cc-tag" key={tag}>{tag}</span>)}
            </div>
            <div className="cc-actions">
              <button type="button" className="save-button" onClick={() => onStartChat(selected)}><Bot size={15} />用这个角色聊天</button>
              <button type="button" className="test-button" onClick={() => setEditor({ persona: selected })}><Pencil size={14} />编辑</button>
              <ExportMenu className="test-button" onPick={(format) => onExport(selected, format)} />
              <button type="button" className="cc-danger" onClick={deleteSelected}><Trash2 size={14} />删除</button>
            </div>

            <section className="cc-section">
              <h3>角色设定</h3>
              <p className="cc-prompt">{selected.systemPrompt ? resolveMacros(selected.systemPrompt, selected.name, userName) : '还没有设置角色指令。'}</p>
            </section>

            <section className="cc-section">
              <h3>开场白 <span>{(selected.greetings || []).length}</span></h3>
              {selected.greetings?.length
                ? selected.greetings.map((greeting, index) => <div className="cc-bubble assistant" key={index}>{resolveMacros(greeting, selected.name, userName)}</div>)
                : <p className="cc-empty-text">还没有开场白。</p>}
            </section>

            <section className="cc-section">
              <h3>示例对话 <span>{(selected.exampleMessages || []).length}</span></h3>
              {selected.exampleMessages?.length
                ? selected.exampleMessages.map((item, index) => <div className={`cc-bubble ${item.role}`} key={index}><em>{item.role === 'user' ? '用户' : selected.name}</em>{resolveMacros(item.content, selected.name, userName)}</div>)
                : <p className="cc-empty-text">还没有示例对话。</p>}
            </section>

            {(selected.emotions || []).length > 0 && <section className="cc-section">
              <h3>表情差分 <span>{(selected.emotions || []).length}</span></h3>
              <div className="cc-emotion-preview-grid">
                {(selected.emotions || []).map((item) => {
                  const isDefault = Boolean(selected.defaultEmotion) && String(selected.defaultEmotion).toLowerCase() === String(item.label || '').toLowerCase();
                  return <figure className={`cc-emotion-preview${isDefault ? ' is-default' : ''}`} key={item.id || item.label}>
                    <img src={item.image} alt={item.label || '表情'} loading="lazy" />
                    <figcaption><span>{item.label}</span>{isDefault ? <em>默认</em> : null}</figcaption>
                  </figure>;
                })}
              </div>
            </section>}

            {selected.importReport && (((selected.importReport.unsupported || []).length > 0) || ((selected.importReport.warnings || []).length > 0)) && <section className="cc-section">
              <h3>导入报告 <span>{selected.importReport.spec || 'unknown'}</span></h3>
              <ul className="cc-import-report">
                {(selected.importReport.unsupported || []).map((item, index) => <li className="unsupported" key={`unsupported-${index}`}>{item}</li>)}
                {(selected.importReport.warnings || []).map((item, index) => <li className="warning" key={`warning-${index}`}>{item}</li>)}
              </ul>
            </section>}

            <section className="cc-section">
              <h3>扩展设置</h3>
              <div className="cc-ext-grid">
                <div><b>语音</b><span>{providerName(providers, selected.voice?.providerId) || '未设置'}{selected.voice?.voiceId ? ` · ${selected.voice.voiceId}` : ''}</span></div>
                <div><b>生图风格</b><span>{providerName(providers, selected.imageStyle?.providerId) || '未设置'}{selected.imageStyle?.preset ? ` · ${selected.imageStyle.preset}` : ''}</span></div>
              </div>
            </section>
          </div>
        </div>
      </section>
    </div>}

    {editor && <CharacterEditor persona={editor.persona} providers={providers} onExport={onExport} onClose={() => setEditor(null)} onSave={(saved) => { onSave(saved); setSelectedId(saved.id); setEditor(null); }} />}
  </main>;
}

function CharacterEditor({ persona, providers, onExport, onClose, onSave }) {
  const [draft, setDraft] = useState(() => (persona ? normalizePersona(persona) : { ...createPersona({}), name: '' }));
  const [tagsText, setTagsText] = useState(() => (persona?.personality || []).join('，'));
  // T37：新建角色默认只展开基础项（名称 / 简介 / 说话风格），高级项折叠；编辑已有角色时保持展开方便修改。
  const [advancedOpen, setAdvancedOpen] = useState(Boolean(persona));
  const [error, setError] = useState('');
  const [emotionBusy, setEmotionBusy] = useState(false);
  const fileRef = useRef(null);
  const emotionFileRef = useRef(null);
  // baseline 直接 JSON.stringify([draft, tagsText])，新字段 emotions/defaultEmotion/background 自动纳入脏检查
  const baselineRef = useRef(JSON.stringify([draft, tagsText]));
  const dirty = JSON.stringify([draft, tagsText]) !== baselineRef.current;
  const draftEmotions = Array.isArray(draft.emotions) ? draft.emotions : [];
  const effectiveDefaultEmotion = pickDefaultEmotion(draftEmotions, draft.defaultEmotion) || '';

  async function requestClose() {
    if (dirty) {
      const ok = await confirmDialog({
        title: '放弃角色修改',
        message: '角色编辑器还有未保存的修改，关闭后这些修改将丢失。',
        confirmLabel: '放弃修改',
        danger: true,
      });
      if (!ok) return;
    }
    onClose();
  }

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('.app-confirm-backdrop')) return;
      if (document.querySelector('.cc-export-menu')) return; // 先由导出菜单自己关闭
      event.preventDefault();
      event.stopPropagation();
      requestClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [dirty]);

  const set = (field, value) => { setDraft((current) => ({ ...current, [field]: value })); setError(''); };

  function pickAvatar(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) { setError('请选择图片文件。'); return; }
    if (file.size > 4 * 1024 * 1024) { setError('头像图片请控制在 4MB 以内。'); return; }
    const reader = new FileReader();
    reader.onload = () => { set('avatar', String(reader.result || '')); };
    reader.onerror = () => setError('读取图片失败，请换一张试试。');
    reader.readAsDataURL(file);
  }

  async function pickEmotions(event) {
    const files = [...(event.target.files || [])];
    event.target.value = '';
    if (!files.length) return;
    const remaining = MAX_EMOTIONS - (draft.emotions || []).length;
    if (remaining <= 0) { setError(`最多只能添加 ${MAX_EMOTIONS} 张表情立绘。`); return; }
    const picked = files.slice(0, remaining);
    const skippedByCount = files.length - picked.length;
    setEmotionBusy(true);
    setError('');
    const prepared = [];
    const failures = [];
    for (const file of picked) {
      if (!isImageFile(file)) { failures.push(`「${file.name}」不是图片`); continue; }
      try {
        const raw = await readAsDataUrl(file);
        const image = await shrinkEmotionImage(raw);
        if (!/^data:image\//i.test(image) || dataUrlBytes(image) > EMOTION_IMAGE_MAX_BYTES) {
          failures.push(`「${file.name}」压缩后仍超过 1.5MB 或格式不支持`);
          continue;
        }
        prepared.push({ image });
      } catch {
        failures.push(`「${file.name}」读取失败`);
      }
    }
    setEmotionBusy(false);
    if (prepared.length) {
      setDraft((current) => {
        const existing = Array.isArray(current.emotions) ? current.emotions : [];
        const next = [...existing];
        const used = new Set(next.map((item) => String(item.label || '').trim().toLowerCase()).filter(Boolean));
        for (const item of prepared) {
          if (next.length >= MAX_EMOTIONS) break;
          let serial = next.length + 1;
          let label = `emotion-${serial}`;
          while (used.has(label.toLowerCase())) { serial += 1; label = `emotion-${serial}`; }
          used.add(label.toLowerCase());
          next.push({ id: newEmotionId(), label, image: item.image });
        }
        return { ...current, emotions: next, defaultEmotion: pickDefaultEmotion(next, current.defaultEmotion) };
      });
    }
    const notes = [];
    if (skippedByCount > 0) notes.push(`最多 ${MAX_EMOTIONS} 张表情，已忽略多余的 ${skippedByCount} 张`);
    if (failures.length) notes.push(...failures);
    if (notes.length) setError(`部分图片未添加：${notes.join('；')}。`);
  }

  function setEmotionLabel(id, value) {
    setDraft((current) => {
      const prev = (current.emotions || []).find((item) => item.id === id);
      const next = (current.emotions || []).map((item) => (item.id === id ? { ...item, label: value } : item));
      let defaultEmotion = current.defaultEmotion || '';
      if (prev && defaultEmotion && defaultEmotion.toLowerCase() === String(prev.label || '').trim().toLowerCase()) defaultEmotion = value;
      return { ...current, emotions: next, defaultEmotion };
    });
    setError('');
  }

  function setDefaultEmotion(id) {
    setDraft((current) => {
      const item = (current.emotions || []).find((entry) => entry.id === id);
      if (!item || !String(item.label || '').trim()) return current;
      return { ...current, defaultEmotion: String(item.label).trim() };
    });
    setError('');
  }

  function removeEmotion(id) {
    setDraft((current) => {
      const prev = (current.emotions || []).find((item) => item.id === id);
      const next = (current.emotions || []).filter((item) => item.id !== id);
      let preferred = current.defaultEmotion || '';
      if (prev && preferred && preferred.toLowerCase() === String(prev.label || '').trim().toLowerCase()) preferred = '';
      return { ...current, emotions: next, defaultEmotion: pickDefaultEmotion(next, preferred) };
    });
    setError('');
  }

  const addGreeting = () => set('greetings', [...(draft.greetings || []), '']);
  const setGreeting = (index, value) => set('greetings', (draft.greetings || []).map((item, i) => (i === index ? value : item)));
  const removeGreeting = (index) => set('greetings', (draft.greetings || []).filter((_, i) => i !== index));

  const addExample = () => set('exampleMessages', [...(draft.exampleMessages || []), { role: 'user', content: '' }]);
  const setExample = (index, patch) => set('exampleMessages', (draft.exampleMessages || []).map((item, i) => (i === index ? { ...item, ...patch } : item)));
  const removeExample = (index) => set('exampleMessages', (draft.exampleMessages || []).filter((_, i) => i !== index));

  function collectDraftEmotions() {
    const list = (draft.emotions || [])
      .filter((item) => item && typeof item.image === 'string' && /^data:image\//i.test(item.image))
      .map((item) => ({ ...item, label: String(item.label || '').trim() }));
    if (list.length > MAX_EMOTIONS) {
      setError(`最多只能保存 ${MAX_EMOTIONS} 张表情立绘。`);
      return null;
    }
    const seen = new Set();
    for (const item of list) {
      const key = item.label.toLowerCase();
      if (!key) continue;
      if (seen.has(key)) {
        setError(`表情标签「${item.label}」重复了，请修改成不同的标签后再保存。`);
        return null;
      }
      seen.add(key);
    }
    return list;
  }

  function namedDraft(extra = {}) {
    const name = String(draft.name || '').trim();
    if (!name) { setError('请填写角色名称。'); return null; }
    const description = String(draft.description || '').trim();
    const personality = tagsText.split(/[,，、\n]/).map((item) => item.trim()).filter(Boolean);
    const greetings = (draft.greetings || []).map((item) => String(item || '').trim()).filter(Boolean);
    // 新建角色只填名称也能保存：没有角色指令 / 开场白时自动补一份可用的基础版本；编辑已有角色则尊重用户清空。
    const systemPrompt = String(draft.systemPrompt || '').trim()
      || (persona ? '' : buildDefaultPersonaPrompt({ name, description, speakingStyle: personality.join('、'), personality }));
    const finalGreetings = greetings.length ? greetings : (persona ? [] : [buildDefaultPersonaGreeting({ name, description })]);
    return normalizePersona({
      ...draft,
      name,
      description,
      personality,
      systemPrompt,
      greetings: finalGreetings,
      exampleMessages: (draft.exampleMessages || []).filter((item) => item.content && item.content.trim()).map((item) => ({ role: item.role, content: item.content.trim() })),
      ...extra,
    });
  }

  function save() {
    const emotions = collectDraftEmotions();
    if (!emotions) return;
    const saved = namedDraft({
      emotions,
      defaultEmotion: pickDefaultEmotion(emotions, draft.defaultEmotion),
      updatedAt: new Date().toISOString(),
    });
    if (!saved) return;
    onSave(saved);
  }

  function exportDraft(format) {
    const emotions = collectDraftEmotions();
    if (!emotions) return;
    const exportable = namedDraft({ emotions, defaultEmotion: pickDefaultEmotion(emotions, draft.defaultEmotion) });
    if (exportable) onExport?.(exportable, format);
  }

  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) requestClose(); }}>
    <section className="persona-dialog character-dialog" role="dialog" aria-modal="true" aria-label="编辑角色">
      <header className="dialog-head">
        <div className="dialog-icon"><Bot size={18} /></div>
        <div><h2>{persona ? '编辑角色' : '新建角色'}</h2><p>只填名称也能保存；角色指令、开场白、头像、表情与示例对话可在高级设置里补充。</p></div>
        <button type="button" className="icon-button" onClick={requestClose} title="关闭"><X size={18} /></button>
      </header>
      <div className="character-form">
        <div className="form-grid cc-basic-fields">
          <label>角色名称<input value={draft.name} onChange={(event) => set('name', event.target.value)} placeholder="例如：灵感搭档" /></label>
          <label>角色分类<input list="cc-category-options" value={draft.category} onChange={(event) => set('category', event.target.value)} placeholder="例如：创意" />
            <datalist id="cc-category-options">{CHARACTER_CATEGORIES.map((item) => <option key={item} value={item} />)}</datalist>
          </label>
          <label className="full-field">一句话简介<input value={draft.description} onChange={(event) => set('description', event.target.value)} placeholder="这个角色是谁、和你是什么关系" /></label>
          <label className="full-field">说话风格（性格标签）<input value={tagsText} onChange={(event) => { setTagsText(event.target.value); setError(''); }} placeholder="用逗号分隔，例如：温柔，理性，说话简短" /></label>
        </div>
        {!persona && <p className="cc-basic-hint">只填角色名称也可以保存：没有填写开场白或角色指令时，会自动生成基础开场白和角色指令，之后可以随时回来修改。</p>}
        <button type="button" className="advanced-toggle cc-advanced-toggle" aria-expanded={advancedOpen} onClick={() => setAdvancedOpen((open) => !open)}>
          <ChevronDown size={14} style={{ transform: advancedOpen ? 'none' : 'rotate(180deg)' }} />高级设置（角色指令 / 开场白 / 示例对话 / 头像与表情 / 标识颜色 / 生图风格）
        </button>

        {advancedOpen && <div className="form-grid cc-advanced-fields">
          <label className="full-field">角色指令（系统提示词；留空自动生成基础指令）<textarea rows={6} value={draft.systemPrompt} onChange={(event) => set('systemPrompt', event.target.value)} placeholder="描述角色身份、性格、知识范围和回复方式..." /></label>

          <div className="full-field cc-repeater">
            <div className="cc-repeater-head"><span className="cc-field-label">开场白</span><button type="button" className="text-action" onClick={addGreeting}><Plus size={13} />添加开场白</button></div>
            {(draft.greetings || []).map((item, index) => <div className="cc-repeater-row" key={index}>
              <textarea rows={2} value={item} onChange={(event) => setGreeting(index, event.target.value)} placeholder="新对话开始时角色说的第一句话" />
              <button type="button" className="icon-button small danger" title="删除这条开场白" onClick={() => removeGreeting(index)}><Trash2 size={14} /></button>
            </div>)}
            {!(draft.greetings || []).length && <p className="cc-empty-text">{persona ? '还没有开场白，新对话将直接从空白开始。' : '还没有开场白；保存时会自动生成一句基础开场白（只填名称也不会是空壳角色）。'}</p>}
          </div>

          <div className="full-field cc-repeater">
            <div className="cc-repeater-head"><span className="cc-field-label">示例对话</span><button type="button" className="text-action" onClick={addExample}><Plus size={13} />添加示例</button></div>
            {(draft.exampleMessages || []).map((item, index) => <div className="cc-repeater-row example" key={index}>
              <select value={item.role} onChange={(event) => setExample(index, { role: event.target.value })}>
                <option value="user">用户</option>
                <option value="assistant">角色</option>
              </select>
              <textarea rows={2} value={item.content} onChange={(event) => setExample(index, { content: event.target.value })} placeholder="这段示例对话的内容" />
              <button type="button" className="icon-button small danger" title="删除这条示例" onClick={() => removeExample(index)}><Trash2 size={14} /></button>
            </div>)}
            {!(draft.exampleMessages || []).length && <p className="cc-empty-text">示例对话会作为参考发给模型，帮助角色稳定语气。</p>}
          </div>

          <div className="full-field cc-avatar-field">
            <span className="cc-field-label">角色头像</span>
            <div className="cc-avatar-row">
              <Avatar persona={{ ...draft, name: draft.name || '?' }} size="md" />
              <input ref={fileRef} type="file" accept="image/*" hidden onChange={pickAvatar} />
              <button type="button" className="test-button" onClick={() => fileRef.current?.click()}><Upload size={14} />上传图片</button>
              {draft.avatar && <button type="button" className="test-button" onClick={() => set('avatar', '')}><X size={14} />移除头像</button>}
              <small>支持 PNG / JPG / WebP，建议使用正方形图片</small>
            </div>
          </div>

          <div className="full-field cc-repeater cc-emotion-section">
            <div className="cc-repeater-head">
              <span className="cc-field-label cc-emotion-heading"><Smile size={13} />表情差分（立绘）<em className="cc-emotion-count">{draftEmotions.length} / {MAX_EMOTIONS}</em></span>
              <div className="cc-emotion-head-actions">
                <input ref={emotionFileRef} type="file" accept="image/*" multiple hidden onChange={pickEmotions} />
                <button type="button" className="text-action" disabled={emotionBusy || draftEmotions.length >= MAX_EMOTIONS} onClick={() => emotionFileRef.current?.click()}>
                  <ImagePlus size={13} />{emotionBusy ? '处理图片中…' : '上传表情'}
                </button>
              </div>
            </div>
            <p className="cc-emotion-help">聊天内容里写 <code>{'{{emotion::happy}}'}</code>、<code>[emotion:happy]</code> 或 <code>@@emo happy</code> 即可切换到对应立绘；未写标签时使用默认情绪。上传的图片会自动压缩到最长边 768px。</p>
            {draftEmotions.length
              ? <div className="cc-emotion-grid">
                  {draftEmotions.map((item) => {
                    const isDefault = Boolean(effectiveDefaultEmotion) && effectiveDefaultEmotion.toLowerCase() === String(item.label || '').trim().toLowerCase();
                    return <div className={`cc-emotion-item${isDefault ? ' is-default' : ''}`} key={item.id}>
                      <span className="cc-emotion-thumb"><img src={item.image} alt={item.label || '表情立绘'} loading="lazy" /></span>
                      <div className="cc-emotion-main">
                        <input className="cc-emotion-label" value={item.label} onChange={(event) => setEmotionLabel(item.id, event.target.value)} placeholder="情绪标签，如 happy / 开心" aria-label="表情标签" maxLength={40} />
                        <div className="cc-emotion-actions">
                          <button type="button" className={`cc-emotion-default${isDefault ? ' active' : ''}`} disabled={!String(item.label || '').trim()} title={isDefault ? '当前默认情绪' : '设为默认情绪'} onClick={() => setDefaultEmotion(item.id)}>
                            {isDefault ? <Check size={12} /> : null}{isDefault ? '默认情绪' : '设为默认'}
                          </button>
                          <button type="button" className="icon-button small danger" title="删除这张表情" aria-label={`删除表情 ${item.label || ''}`} onClick={() => removeEmotion(item.id)}><Trash2 size={13} /></button>
                        </div>
                      </div>
                    </div>;
                  })}
                </div>
              : <p className="cc-empty-text">还没有表情差分。上传 PNG / JPG / WebP 图片，支持多选，最多 {MAX_EMOTIONS} 张；超过 1.5MB 的图片会被压缩。</p>}
          </div>

          <div className="full-field cc-color-field">
            <span className="cc-field-label">标识颜色</span>
            <div className="color-picker">
              {CHARACTER_COLORS.map((value) => <button type="button" key={value} style={{ '--swatch': value }} className={draft.color === value ? 'picked' : ''} onClick={() => set('color', value)} title={value} />)}
            </div>
          </div>

          <label>生图服务
            <select value={draft.imageStyle?.providerId || ''} onChange={(event) => set('imageStyle', { ...(draft.imageStyle || {}), providerId: event.target.value })}>
              <option value="">未设置</option>
              {providers.filter((item) => item.type === 'image').map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <label>生图风格预设<input value={draft.imageStyle?.preset || ''} onChange={(event) => set('imageStyle', { ...(draft.imageStyle || {}), preset: event.target.value })} placeholder="例如：写实人像 / 二次元" /></label>
        </div>}
        {error && <div className="form-error">{error}</div>}
      </div>
      <footer className="persona-actions">
        {onExport && persona ? <ExportMenu className="test-button" placement="up" label="导出" onPick={exportDraft} /> : null}
        <button type="button" className="cancel-button" onClick={requestClose}>取消</button>
        <button type="button" className="save-button" onClick={save}>保存角色</button>
      </footer>
    </section>
  </div>;
}
