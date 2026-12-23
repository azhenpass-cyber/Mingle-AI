import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Image as ImageIcon,
  Link2,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Save,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { confirmDialog } from './confirm.js';
import {
  applyImagePreset,
  createImagePresetFromStudio,
  normalizeImagePreset,
  presetSummary,
  sortImagePresets,
} from './imagePresets.js';
import './imagePresetDialog.css';

const NEW_PRESET_NAME = '我的方案';
const MIN_DIMENSION = 64;
const MAX_DIMENSION = 8192;

const SIZE_OPTIONS = [
  { width: 1024, height: 1024, label: '正方形 · 1:1（1024×1024）' },
  { width: 1024, height: 1536, label: '竖幅 · 2:3（1024×1536）' },
  { width: 1536, height: 1024, label: '横幅 · 3:2（1536×1024）' },
  { width: 1024, height: 1792, label: '竖屏 · 9:16（1024×1792）' },
  { width: 1792, height: 1024, label: '宽屏 · 16:9（1792×1024）' },
];

const QUALITY_OPTIONS = [
  { value: 'fast', label: '快速' },
  { value: 'standard', label: '标准' },
  { value: 'high', label: '高质量' },
];

const SEED_MODE_OPTIONS = [
  { value: 'random', label: '随机种子' },
  { value: 'fixed', label: '固定种子' },
  { value: 'last', label: '沿用上次' },
];

function safeStudioValues(values) {
  return values && typeof values === 'object' && !Array.isArray(values) ? values : {};
}

/** 新方案草稿：只取工作室白名单字段，名称固定为“我的方案”。 */
function draftFromStudioValues(values) {
  const preset = createImagePresetFromStudio(NEW_PRESET_NAME, safeStudioValues(values));
  return { name: NEW_PRESET_NAME, ...applyImagePreset(preset) };
}

function draftFromPreset(preset) {
  const normalized = normalizeImagePreset(preset);
  return { name: normalized.name, ...applyImagePreset(normalized) };
}

function ratioOf(width, height) {
  const w = Number(width);
  const h = Number(height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return 1;
  return w / h;
}

function clampDimension(value) {
  const numeric = Math.round(Number(value));
  if (!Number.isFinite(numeric)) return 1024;
  return Math.min(MAX_DIMENSION, Math.max(MIN_DIMENSION, numeric));
}

/** 把 providerOptions / workflowOptions 统一成 [{ id, label }]；未传入（非数组）时返回 null。 */
function normalizeBindingOptions(rawOptions) {
  if (!Array.isArray(rawOptions)) return null;
  const seen = new Set();
  const options = [];
  for (const item of rawOptions) {
    if (item === null || item === undefined) continue;
    let id = '';
    let label = '';
    if (typeof item === 'string' || typeof item === 'number') {
      id = String(item);
      label = id;
    } else if (typeof item === 'object' && !Array.isArray(item)) {
      const rawId = item.id ?? item.value ?? item.key;
      if (rawId === null || rawId === undefined || rawId === '') continue;
      id = String(rawId);
      label = String(item.name ?? item.label ?? item.title ?? id);
    } else {
      continue;
    }
    const trimmedId = id.trim();
    if (!trimmedId || seen.has(trimmedId)) continue;
    seen.add(trimmedId);
    options.push({ id: trimmedId, label: label.trim() || trimmedId });
  }
  return options;
}

function loraLabel(lora) {
  return String(lora?.name || lora?.key || lora?.nodeId || 'LoRA');
}

function loraMeta(lora) {
  const parts = [];
  if (lora?.nodeId) parts.push(`#${lora.nodeId}`);
  if (lora?.key && String(lora.key) !== loraLabel(lora)) parts.push(String(lora.key));
  return parts.join(' · ');
}

export function ImagePresetDialog({ open, ...props }) {
  if (!open) return null;
  return <ImagePresetDialogContent {...props} />;
}

function ImagePresetDialogContent({
  presets = [],
  currentValues = {},
  editingId = '',
  recentIds = [],
  onClose,
  onApply,
  onSave,
  onDelete,
  onTogglePin,
}) {
  const studioValues = useMemo(() => safeStudioValues(currentValues), [currentValues]);
  const sortedPresets = useMemo(() => sortImagePresets(presets, recentIds), [presets, recentIds]);
  const propEditingId = String(editingId ?? '').trim();

  const [draft, setDraft] = useState(() => {
    const target = propEditingId ? sortedPresets.find((item) => item.id === propEditingId) : null;
    return target ? draftFromPreset(target) : draftFromStudioValues(currentValues);
  });
  const [editId, setEditId] = useState(() => (
    propEditingId && sortedPresets.some((item) => item.id === propEditingId) ? propEditingId : ''
  ));
  const [nameError, setNameError] = useState('');
  const [pendingDeleteId, setPendingDeleteId] = useState('');
  const [lockedRatio, setLockedRatio] = useState(false);

  const nameInputRef = useRef(null);
  const ratioRef = useRef(ratioOf(draft.width, draft.height));
  const mountedRef = useRef(true);
  const lastEditingPropRef = useRef(propEditingId);
  const pendingPropEditRef = useRef(
    propEditingId && !sortedPresets.some((item) => item.id === propEditingId) ? propEditingId : '',
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Esc 关闭：挂在 window 冒泡阶段，confirmDialog 打开时其 capture 处理器会拦截事件，不会误关本弹窗。
  useEffect(() => {
    function handleKeyDown(event) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      onClose?.();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  // 父组件切换 editingId 时同步表单；若目标方案稍后才出现在 presets 里，会在到齐后自动进入编辑。
  useEffect(() => {
    const next = String(editingId ?? '').trim();
    if (next !== lastEditingPropRef.current) {
      lastEditingPropRef.current = next;
      const target = next ? sortedPresets.find((item) => item.id === next) : null;
      const fresh = target ? draftFromPreset(target) : draftFromStudioValues(studioValues);
      ratioRef.current = ratioOf(fresh.width, fresh.height);
      setEditId(target ? target.id : '');
      setDraft(fresh);
      setNameError('');
      pendingPropEditRef.current = next && !target ? next : '';
      return;
    }
    const pending = pendingPropEditRef.current;
    if (!pending || pending !== next || editId === next) return;
    const target = next ? sortedPresets.find((item) => item.id === next) : null;
    if (!target) return;
    pendingPropEditRef.current = '';
    const fresh = draftFromPreset(target);
    ratioRef.current = ratioOf(fresh.width, fresh.height);
    setEditId(target.id);
    setDraft(fresh);
    setNameError('');
  }, [editingId, sortedPresets, studioValues, editId]);

  // 正在编辑的方案被父组件删除 / 移除后，退回“从当前工作室值新建”的草稿。
  useEffect(() => {
    if (!editId) return;
    if (sortedPresets.some((item) => item.id === editId)) return;
    const fresh = draftFromStudioValues(studioValues);
    ratioRef.current = ratioOf(fresh.width, fresh.height);
    setEditId('');
    setDraft(fresh);
    setNameError('');
  }, [sortedPresets, editId, studioValues]);

  function patchDraft(patch) {
    setDraft((previous) => ({ ...previous, ...patch }));
  }

  function handleNameChange(event) {
    const value = event.target.value;
    setDraft((previous) => ({ ...previous, name: value }));
    if (nameError && value.trim()) setNameError('');
  }

  function handleNameBlur() {
    if (!String(draft.name ?? '').trim()) setNameError('请填写方案名称。');
  }

  function handleSizePresetChange(event) {
    const value = event.target.value;
    if (value === 'custom') return;
    const option = SIZE_OPTIONS.find((item) => `${item.width}x${item.height}` === value);
    if (!option) return;
    ratioRef.current = option.width / option.height;
    patchDraft({ width: option.width, height: option.height });
  }

  function handleDimensionChange(field, rawValue) {
    setDraft((previous) => {
      const next = { ...previous, [field]: rawValue };
      if (!lockedRatio) return next;
      const numeric = Number(rawValue);
      if (String(rawValue ?? '').trim() === '' || !Number.isFinite(numeric) || numeric < MIN_DIMENSION || numeric > MAX_DIMENSION) {
        return next;
      }
      const ratio = ratioRef.current > 0 ? ratioRef.current : 1;
      if (field === 'width') next.height = clampDimension(numeric / ratio);
      else next.width = clampDimension(numeric * ratio);
      return next;
    });
  }

  function handleDimensionBlur(field) {
    setDraft((previous) => {
      const rawValue = previous[field];
      const numeric = Number(rawValue);
      const nextValue = String(rawValue ?? '').trim() === '' || !Number.isFinite(numeric)
        ? 1024
        : clampDimension(numeric);
      if (String(rawValue) === String(nextValue)) return previous;
      return { ...previous, [field]: nextValue };
    });
  }

  function handleToggleLock(event) {
    const next = event.target.checked;
    setLockedRatio(next);
    if (next) ratioRef.current = ratioOf(draft.width, draft.height);
  }

  function updateLora(index, patch) {
    setDraft((previous) => ({
      ...previous,
      loras: (previous.loras || []).map((lora, loraIndex) => (loraIndex === index ? { ...lora, ...patch } : lora)),
    }));
  }

  function removeLora(index) {
    setDraft((previous) => ({
      ...previous,
      loras: (previous.loras || []).filter((_, loraIndex) => loraIndex !== index),
    }));
  }

  function handleApply(preset) {
    onApply?.(preset);
  }

  function handleStartNew() {
    pendingPropEditRef.current = '';
    const fresh = draftFromStudioValues(studioValues);
    ratioRef.current = ratioOf(fresh.width, fresh.height);
    setEditId('');
    setDraft(fresh);
    setNameError('');
  }

  function handleEdit(preset) {
    pendingPropEditRef.current = '';
    const fresh = draftFromPreset(preset);
    ratioRef.current = ratioOf(fresh.width, fresh.height);
    setEditId(preset.id);
    setDraft(fresh);
    setNameError('');
  }

  function handleFillFromStudio() {
    pendingPropEditRef.current = '';
    const fresh = draftFromStudioValues(studioValues);
    ratioRef.current = ratioOf(fresh.width, fresh.height);
    setDraft((previous) => ({
      ...fresh,
      name: String(previous.name ?? '').trim() ? previous.name : fresh.name,
    }));
    setNameError('');
  }

  async function handleDelete(preset) {
    if (pendingDeleteId) return;
    setPendingDeleteId(preset.id);
    let confirmed = false;
    try {
      confirmed = await confirmDialog({
        title: '删除生图方案',
        message: `确定删除「${preset.name}」吗？删除后无法恢复。`,
        confirmLabel: '删除',
        cancelLabel: '取消',
        danger: true,
      });
    } finally {
      if (mountedRef.current) setPendingDeleteId('');
    }
    if (!confirmed) return;
    if (!mountedRef.current) {
      onDelete?.(preset.id);
      return;
    }
    if (editId === preset.id) {
      pendingPropEditRef.current = '';
      const fresh = draftFromStudioValues(studioValues);
      ratioRef.current = ratioOf(fresh.width, fresh.height);
      setEditId('');
      setDraft(fresh);
      setNameError('');
    }
    onDelete?.(preset.id);
  }

  function handleSubmit(event) {
    event.preventDefault();
    const trimmedName = String(draft.name ?? '').trim();
    if (!trimmedName) {
      setNameError('请填写方案名称。');
      nameInputRef.current?.focus();
      return;
    }
    const base = editId ? sortedPresets.find((item) => item.id === editId) || null : null;
    const now = new Date().toISOString();
    const payload = {
      ...draft,
      name: trimmedName,
      pinned: base ? base.pinned : false,
      createdAt: base ? base.createdAt : now,
      updatedAt: now,
    };
    if (base) payload.id = base.id;
    const saved = normalizeImagePreset(payload);
    setDraft((previous) => ({ ...previous, name: trimmedName }));
    setNameError('');
    onSave?.(saved);
  }

  function renderBindingField(label, field, rawOptions, emptyHint) {
    const options = normalizeBindingOptions(rawOptions);
    const value = String(draft[field] ?? '');
    if (!options) {
      return (
        <div className="image-preset-field">
          <span>{label} <em>可选</em></span>
          <div className={`image-preset-readonly${value ? '' : ' is-empty'}`} title={value || undefined}>
            {value || emptyHint}
          </div>
        </div>
      );
    }
    const known = options.some((item) => item.id === value);
    return (
      <label className="image-preset-field">
        <span>{label} <em>可选</em></span>
        <select value={value} onChange={(event) => patchDraft({ [field]: event.target.value })}>
          <option value="">跟随当前工作室</option>
          {value && !known && <option value={value}>{value}（当前）</option>}
          {options.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>
    );
  }

  const widthText = draft.width ?? '';
  const heightText = draft.height ?? '';
  const matchedSize = SIZE_OPTIONS.find((option) => Number(widthText) === option.width && Number(heightText) === option.height);
  const sizeSelectValue = matchedSize ? `${matchedSize.width}x${matchedSize.height}` : 'custom';
  const customSizeLabel = String(widthText).trim() && String(heightText).trim() ? `（${widthText}×${heightText}）` : '';
  const seedMode = draft.seedMode || 'random';
  const loras = Array.isArray(draft.loras) ? draft.loras : [];
  const canSave = Boolean(String(draft.name ?? '').trim());

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}
    >
      <section className="persona-dialog image-preset-dialog" role="dialog" aria-modal="true" aria-label="我的生图方案">
        <header className="dialog-head">
          <div className="dialog-icon"><ImageIcon size={18} /></div>
          <div>
            <h2>我的生图方案</h2>
            <p>保存常用的接口、工作流、画布与采样参数，下次一键应用到图片工作室。</p>
          </div>
          <button type="button" className="icon-button" onClick={() => onClose?.()} title="关闭" aria-label="关闭"><X size={18} /></button>
        </header>

        <form className="image-preset-body" onSubmit={handleSubmit} noValidate>
          <aside className="image-preset-list-pane" aria-label="已保存的生图方案">
            <div className="image-preset-pane-head">
              <span>已保存方案 <em>{sortedPresets.length}</em></span>
              <button type="button" className="image-preset-mini-button" onClick={handleStartNew} title="新建一个生图方案">
                <Plus size={12} />新建方案
              </button>
            </div>

            {sortedPresets.length === 0 ? (
              <div className="image-preset-empty">
                <Star size={18} />
                <span>还没有保存的生图方案，先在右侧填写名称保存当前设置</span>
              </div>
            ) : (
              <div className="image-preset-list">
                {sortedPresets.map((preset) => {
                  const editing = preset.id === editId;
                  const deleting = pendingDeleteId === preset.id;
                  return (
                    <article
                      key={preset.id}
                      className={`image-preset-card${editing ? ' is-editing' : ''}${preset.pinned ? ' is-pinned' : ''}`}
                    >
                      <div className="image-preset-card-head">
                        <b title={preset.name}>
                          {preset.pinned && <Star size={12} fill="currentColor" aria-hidden="true" />}
                          {preset.name}
                        </b>
                        {preset.pinned && <span className="image-preset-pin-badge">置顶</span>}
                      </div>
                      <p className="image-preset-summary">{presetSummary(preset)}</p>
                      <div className="image-preset-card-actions">
                        <button
                          type="button"
                          className="image-preset-action primary"
                          onClick={() => handleApply(preset)}
                          title={`应用「${preset.name}」到当前工作室`}
                        >
                          <Play size={11} />应用
                        </button>
                        <button
                          type="button"
                          className={`image-preset-action${editing ? ' active' : ''}`}
                          onClick={() => handleEdit(preset)}
                          title={`编辑「${preset.name}」`}
                        >
                          <Pencil size={11} />编辑
                        </button>
                        <button
                          type="button"
                          className="image-preset-action"
                          onClick={() => onTogglePin?.(preset.id)}
                          title={preset.pinned ? '取消置顶' : '置顶该方案'}
                          aria-pressed={preset.pinned}
                        >
                          <Star size={11} fill={preset.pinned ? 'currentColor' : 'none'} />{preset.pinned ? '取消置顶' : '置顶'}
                        </button>
                        <button
                          type="button"
                          className="image-preset-action danger"
                          onClick={() => handleDelete(preset)}
                          disabled={deleting}
                          title={`删除「${preset.name}」`}
                        >
                          <Trash2 size={11} />删除
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </aside>

          <div className="image-preset-editor-pane" aria-label="生图方案表单">
            <div className="image-preset-editor-head">
              <div>
                <h3>{editId ? '编辑方案' : '新建方案'}</h3>
                <span>{editId ? '保存后会覆盖原方案，保留创建时间和置顶状态。' : '当前未保存草稿来自工作室当前设置。'}</span>
              </div>
              <button
                type="button"
                className="image-preset-fill-button"
                onClick={handleFillFromStudio}
                title="用当前工作室的接口、工作流、尺寸与参数覆盖表单值（保留方案名称）"
              >
                <RotateCcw size={12} />从当前工作室设置重新填充
              </button>
            </div>

            <div className="image-preset-fields">
              <label className="image-preset-field">
                <span>方案名称 <em>必填</em></span>
                <input
                  ref={nameInputRef}
                  type="text"
                  value={draft.name ?? ''}
                  onChange={handleNameChange}
                  onBlur={handleNameBlur}
                  placeholder="例如：Moss 写实"
                  maxLength={80}
                  autoComplete="off"
                  aria-invalid={nameError ? true : undefined}
                />
                {nameError && <small className="image-preset-field-error" role="alert">{nameError}</small>}
              </label>

              <div className="image-preset-binding-grid">
                {renderBindingField('绑定接口', 'providerId', studioValues.providerOptions, '跟随当前工作室接口')}
                {renderBindingField('绑定工作流', 'workflowId', studioValues.workflowOptions, '跟随当前工作流')}
              </div>

              <div className="image-preset-group-title">画布与质量</div>
              <div className="image-preset-size-grid">
                <label className="image-preset-field">
                  <span>尺寸预设</span>
                  <select value={sizeSelectValue} onChange={handleSizePresetChange}>
                    {SIZE_OPTIONS.map((option) => (
                      <option key={`${option.width}x${option.height}`} value={`${option.width}x${option.height}`}>
                        {option.label}
                      </option>
                    ))}
                    <option value="custom">自定义{customSizeLabel}</option>
                  </select>
                </label>
                <label className="image-preset-field">
                  <span>宽</span>
                  <input
                    type="number"
                    min={MIN_DIMENSION}
                    max={MAX_DIMENSION}
                    step="1"
                    value={widthText}
                    onChange={(event) => handleDimensionChange('width', event.target.value)}
                    onBlur={() => handleDimensionBlur('width')}
                  />
                </label>
                <label className="image-preset-field">
                  <span>高</span>
                  <input
                    type="number"
                    min={MIN_DIMENSION}
                    max={MAX_DIMENSION}
                    step="1"
                    value={heightText}
                    onChange={(event) => handleDimensionChange('height', event.target.value)}
                    onBlur={() => handleDimensionBlur('height')}
                  />
                </label>
                <label className="image-preset-lock" title="开启后修改宽或高会按当前比例联动另一项">
                  <input type="checkbox" checked={lockedRatio} onChange={handleToggleLock} />
                  <span><Link2 size={12} />锁定比例</span>
                </label>
              </div>

              <div className="image-preset-grid-2">
                <label className="image-preset-field">
                  <span>质量档位</span>
                  <select value={draft.qualityMode || 'standard'} onChange={(event) => patchDraft({ qualityMode: event.target.value })}>
                    {QUALITY_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                </label>
                <span className="image-preset-field-note">质量档位用于快速区分方案用途；实际参数以下方步数、CFG 等为准。</span>
              </div>

              <div className="image-preset-group-title">采样参数</div>
              <div className="image-preset-grid-3">
                <label className="image-preset-field">
                  <span>步数</span>
                  <input
                    type="number"
                    min="1"
                    max="500"
                    step="1"
                    value={draft.steps ?? ''}
                    onChange={(event) => patchDraft({ steps: event.target.value })}
                    placeholder="默认"
                  />
                </label>
                <label className="image-preset-field">
                  <span>CFG</span>
                  <input
                    type="number"
                    min="0"
                    max="30"
                    step="0.1"
                    value={draft.cfg ?? ''}
                    onChange={(event) => patchDraft({ cfg: event.target.value })}
                    placeholder="默认"
                  />
                </label>
                <label className="image-preset-field">
                  <span>降噪 denoise</span>
                  <input
                    type="number"
                    min="0"
                    max="1"
                    step="0.01"
                    value={draft.denoise ?? ''}
                    onChange={(event) => patchDraft({ denoise: event.target.value })}
                    placeholder="默认（1）"
                  />
                </label>
                <label className="image-preset-field">
                  <span>采样器</span>
                  <input
                    type="text"
                    value={draft.sampler ?? ''}
                    onChange={(event) => patchDraft({ sampler: event.target.value })}
                    placeholder="例如 euler"
                    autoComplete="off"
                  />
                </label>
                <label className="image-preset-field">
                  <span>调度器</span>
                  <input
                    type="text"
                    value={draft.scheduler ?? ''}
                    onChange={(event) => patchDraft({ scheduler: event.target.value })}
                    placeholder="例如 karras"
                    autoComplete="off"
                  />
                </label>
                <label className="image-preset-field">
                  <span>种子模式</span>
                  <select value={seedMode} onChange={(event) => patchDraft({ seedMode: event.target.value })}>
                    {SEED_MODE_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                </label>
                <label className="image-preset-field">
                  <span>固定种子</span>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={draft.seed ?? ''}
                    onChange={(event) => patchDraft({ seed: event.target.value })}
                    placeholder={seedMode === 'fixed' ? '填写种子' : '仅固定种子时生效'}
                    disabled={seedMode !== 'fixed'}
                  />
                </label>
              </div>

              <div className="image-preset-group-title">提示词补充</div>
              <label className="image-preset-field">
                <span>反向提示词</span>
                <textarea
                  rows={2}
                  value={draft.negativePrompt ?? ''}
                  onChange={(event) => patchDraft({ negativePrompt: event.target.value })}
                  placeholder="不希望出现在画面中的元素"
                />
              </label>
              <label className="image-preset-field">
                <span>提示词后缀</span>
                <textarea
                  rows={2}
                  value={draft.promptSuffix ?? ''}
                  onChange={(event) => patchDraft({ promptSuffix: event.target.value })}
                  placeholder="自动追加到提示词末尾，例如风格、画质与镜头词"
                />
              </label>

              <div className="image-preset-group-title"><span>LoRA（{loras.length}）</span></div>
              {loras.length === 0 ? (
                <div className="image-preset-lora-empty">当前方案没有 LoRA；LoRA 通常来自所绑定工作流的节点映射。</div>
              ) : (
                <div className="image-preset-lora-list">
                  {loras.map((lora, index) => {
                    const meta = loraMeta(lora);
                    return (
                      <div
                        key={`${lora.nodeId || 'lora'}:${lora.key || ''}:${index}`}
                        className={`image-preset-lora-row${lora.enabled === false ? ' is-disabled' : ''}`}
                      >
                        <label className="image-preset-lora-enable" title={lora.enabled === false ? '启用该 LoRA' : '停用该 LoRA'}>
                          <input
                            type="checkbox"
                            checked={lora.enabled !== false}
                            onChange={(event) => updateLora(index, { enabled: event.target.checked })}
                            aria-label={`${lora.enabled === false ? '启用' : '停用'} LoRA ${loraLabel(lora)}`}
                          />
                        </label>
                        <div className="image-preset-lora-main">
                          <b title={loraLabel(lora)}>{loraLabel(lora)}</b>
                          {meta && <small>{meta}</small>}
                        </div>
                        <label className="image-preset-lora-weight">
                          <span>权重</span>
                          <input
                            type="number"
                            step="0.05"
                            value={lora.weight ?? ''}
                            onChange={(event) => updateLora(index, { weight: event.target.value })}
                            aria-label={`LoRA ${loraLabel(lora)} 权重`}
                          />
                        </label>
                        <button
                          type="button"
                          className="image-preset-lora-remove"
                          onClick={() => removeLora(index)}
                          title={`移除 LoRA ${loraLabel(lora)}`}
                          aria-label={`移除 LoRA ${loraLabel(lora)}`}
                        >
                          <X size={13} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
              <p className="image-preset-lora-hint">LoRA 来自工作室绑定工作流的节点映射；这里可以临时调整权重、启用状态或移除本方案中的条目。</p>
            </div>
          </div>

          <footer className="persona-actions image-preset-actions">
            <span className="image-preset-foot-note">{editId ? '正在编辑已保存方案' : '保存后可在左侧列表随时应用'}</span>
            <div className="image-preset-actions-buttons">
              <button type="button" className="cancel-button" onClick={() => onClose?.()}>取消</button>
              <button type="submit" className="save-button" disabled={!canSave}>
                <Save size={13} />{editId ? '保存修改' : '保存方案'}
              </button>
            </div>
          </footer>
        </form>
      </section>
    </div>
  );
}
