import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Copy, Download, Layers, LoaderCircle, Pencil, Pin, PinOff, Play, Plus, RotateCcw, Save, Search, Trash2, Upload, X } from 'lucide-react';
import { WORKFLOW_CATEGORIES, analyzeWorkflow, defaultsFromAnalysis, extractWorkflowName, inspectWorkflowFormat, normalizeWorkflow, promptMappingIssues, workflowSupportsReference } from './workflows.js';
import { IMAGE_SIZE_PRESETS, MAX_IMAGE_DIMENSION, MIN_IMAGE_DIMENSION, SIZE_SNAP_MULTIPLE, formatMegapixels, validateImageSize } from './imageOptions.js';
import { confirmDialog } from './confirm.js';
import { emitDirtyState } from './dirtyBus.js';
import './workflows.css';
import './workflow.css';

const SAMPLER_SUGGESTIONS = ['euler', 'euler_ancestral', 'dpmpp_2m', 'dpmpp_2m_sde', 'dpmpp_3m_sde', 'dpmpp_sde', 'ddim', 'lcm', 'uni_pc', 'res_multistep'];
const SCHEDULER_SUGGESTIONS = ['normal', 'karras', 'exponential', 'sgm_uniform', 'simple', 'ddim_uniform', 'beta', 'linear_quadratic'];
const SEED_MODE_OPTIONS = [
  { value: 'random', label: '随机（random）' },
  { value: 'fixed', label: '固定（fixed）' },
  { value: 'last', label: '沿用上次（last）' },
];
const DETECTED_FIELDS = [
  ['positive', '正向提示词'],
  ['negative', '负向提示词'],
  ['width', '宽度'],
  ['height', '高度'],
  ['steps', '步数'],
  ['cfg', 'CFG'],
  ['sampler', '采样器'],
  ['scheduler', '调度器'],
  ['seed', '种子'],
  ['denoise', '降噪'],
  ['image', '参考图'],
];
const SIZE_PRESET_GROUPS = IMAGE_SIZE_PRESETS.reduce((groups, preset) => {
  const existing = groups.find((entry) => entry.group === preset.group);
  if (existing) existing.items.push(preset);
  else groups.push({ group: preset.group, items: [preset] });
  return groups;
}, []);
const EMPTY_TEST_STATE = { status: 'idle', image: '', error: '' };

const showValue = (value) => (value === '' || value === undefined || value === null ? '—' : value);

/** 节点选择后自动判断常见提示词输入字段；同时存在 text_g/text_l 时留空交给主进程按旧规则双写。 */
function suggestPromptField(inputNames, kind) {
  const names = Array.isArray(inputNames) ? inputNames : Object.keys(inputNames || {});
  const has = (key) => names.includes(key);
  if (has('text')) return 'text';
  if (has('prompt')) return 'prompt';
  const sdxl = ['text_g', 'text_l'].filter(has);
  if (sdxl.length === 1) return sdxl[0];
  if (sdxl.length > 1) return '';
  if (kind === 'negative' && has('negative')) return 'negative';
  if (kind === 'positive' && has('positive')) return 'positive';
  return '';
}

function nodeLabel(node) {
  return `#${node.id} · ${node.classType}${node.title ? ` · ${node.title}` : ''}`;
}

function extractTestImage(result) {
  if (!result) return '';
  if (typeof result === 'string') return /^data:image\//i.test(result) ? result : '';
  if (typeof result !== 'object') return '';
  const candidates = [
    result.dataUrl,
    result.imageUrl,
    result.url,
    result.image,
    result.result?.dataUrl,
    result.result?.imageUrl,
    result.result?.url,
    result.result?.image,
    result.result?.image?.dataUrl,
    result.image?.dataUrl,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && (candidate.startsWith('data:image/') || /^https?:\/\//i.test(candidate))) return candidate;
  }
  return '';
}

function NodeSelect({ value, onChange, nodes, label }) {
  return <label>{label}
    <select value={value || ''} onChange={(event) => onChange(event.target.value)}>
      <option value="">未指定</option>
      {nodes.map((node) => <option key={node.id} value={node.id}>#{node.id} · {node.classType}{node.title ? ` · ${node.title}` : ''}</option>)}
    </select>
  </label>;
}

/** 大工作流可搜索的节点选择器：按 ID / class_type / title 过滤，列出全部节点。 */
function NodePicker({ value, onChange, nodes = [], label, disabled = false }) {
  const [keyword, setKeyword] = useState('');
  const keywordText = keyword.trim().toLowerCase();
  const selected = nodes.find((node) => node.id === value) || null;
  const filtered = useMemo(() => {
    if (!keywordText) return nodes;
    return nodes.filter((node) => `${node.id} ${node.classType} ${node.title || ''}`.toLowerCase().includes(keywordText));
  }, [nodes, keywordText]);
  return <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
    <span className="cc-field-label">{label}</span>
    <div className="wf-search">
      <Search size={13} />
      <input value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="搜索节点 ID / class_type / title" aria-label={`搜索${label}`} disabled={disabled} />
      {keyword && <button type="button" className="wf-search-clear" title="清空搜索" aria-label="清空节点搜索" onClick={() => setKeyword('')}><X size={12} /></button>}
    </div>
    <span className="wf-hint">
      {selected ? `已选 ${nodeLabel(selected)}` : (value ? `映射的节点 #${value} 不在当前工作流中，请重新选择` : '尚未选择')}
    </span>
    <div role="listbox" aria-label={label} style={{ maxHeight: 176, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 2, padding: 3, border: '1px solid var(--t-line,#e1e7e4)', borderRadius: 8, background: 'var(--t-input,#fff)', opacity: disabled ? 0.55 : 1 }}>
      {filtered.map((node) => {
        const active = node.id === value;
        return <button
          key={node.id}
          type="button"
          role="option"
          aria-selected={active}
          disabled={disabled}
          title={nodeLabel(node)}
          onClick={() => onChange(node.id)}
          style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%', padding: '5px 7px', border: '0', borderRadius: 6, background: active ? 'var(--t-accent-soft,#ececeb)' : 'transparent', color: 'var(--t-ink-2,#4b4b4b)', fontSize: 12, lineHeight: 1.45, textAlign: 'left', cursor: disabled ? 'not-allowed' : 'pointer' }}
        >
          <b>#{node.id}</b>
          <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{node.classType}{node.title ? ` · ${node.title}` : ''}</span>
        </button>;
      })}
      {!filtered.length && <span className="wf-hint" style={{ padding: '6px 4px' }}>{nodes.length ? '没有匹配的节点' : '工作流中没有节点'}</span>}
    </div>
  </div>;
}

export function WorkflowCenter({
  workflows = [],
  activeWorkflowId = '',
  onSave,
  onDelete,
  onSetActive,
  onImport,
  onExport,
  onToast,
  imageProvider = null,
  onTestWorkflow = null,
}) {
  const list = Array.isArray(workflows) ? workflows : [];
  const [selectedId, setSelectedId] = useState(activeWorkflowId || list[0]?.id || '');
  const [draft, setDraft] = useState(null);
  const [query, setQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [testState, setTestState] = useState(EMPTY_TEST_STATE);
  const [promptEditorOpen, setPromptEditorOpen] = useState(false);
  const dirtyRef = useRef(false);
  const defaultsDirtyRef = useRef(false);
  const fileRef = useRef(null);
  const testTokenRef = useRef(0);
  const aliveRef = useRef(true);

  const selected = list.find((item) => item.id === selectedId) || list[0] || null;

  useEffect(() => {
    if (selected && selected.id !== selectedId) setSelectedId(selected.id);
  }, [selected, selectedId]);

  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  useEffect(() => {
    testTokenRef.current += 1;
    setTestState(EMPTY_TEST_STATE);
    setPromptEditorOpen(false);
  }, [selected?.id]);

  useEffect(() => {
    if (!selected) { dirtyRef.current = false; setDraft(null); return; }
    const normalized = normalizeWorkflow(selected);
    const analysis = analyzeWorkflow(normalized.json);
    const mapping = mergeMapping(normalized.mapping, analysis, true, Boolean(normalized.mappingManual));
    let restored = null;
    try {
      const raw = sessionStorage.getItem(`mingle:workflow-draft:${selected.id}`);
      if (raw) {
        const savedDraft = JSON.parse(raw);
        if (savedDraft && savedDraft.savedStamp === (selected.updatedAt || '') && typeof savedDraft.json === 'string') {
          const restoredAnalysis = analyzeWorkflow(savedDraft.json);
          const mergedMapping = mergeMapping(savedDraft.mapping || mapping, restoredAnalysis, true, Boolean(savedDraft.mappingManual));
          const restoredDraft = normalizeWorkflow({
            ...normalized,
            name: typeof savedDraft.name === 'string' ? savedDraft.name : normalized.name,
            category: typeof savedDraft.category === 'string' ? savedDraft.category : normalized.category,
            json: savedDraft.json,
            mappingManual: Boolean(savedDraft.mappingManual),
            mapping: mergedMapping,
            defaults: savedDraft.defaults && typeof savedDraft.defaults === 'object' ? savedDraft.defaults : normalized.defaults,
            pinned: savedDraft.pinned === undefined ? normalized.pinned : Boolean(savedDraft.pinned),
          });
          restored = { ...restoredDraft, analysis: restoredAnalysis };
        }
      }
    } catch { /* ignore */ }
    dirtyRef.current = Boolean(restored);
    defaultsDirtyRef.current = false;
    setDraft(restored || { ...normalized, mapping, analysis });
    if (restored) onToast?.('已恢复上次未保存的工作流草稿。');
  }, [selected?.id, selected?.updatedAt]);

  // 编辑中的工作流草稿保留在当前窗口会话中，切到其他设置页再回来不会丢失
  useEffect(() => {
    if (!selected || !draft?.id || draft.id !== selected.id || !dirtyRef.current) return;
    try {
      sessionStorage.setItem(`mingle:workflow-draft:${draft.id}`, JSON.stringify({
        savedStamp: selected.updatedAt || '',
        name: draft.name,
        category: draft.category,
        json: draft.json,
        mapping: draft.mapping,
        mappingManual: Boolean(draft.mappingManual),
        defaults: draft.defaults,
        pinned: Boolean(draft.pinned),
      }));
    } catch { /* ignore */ }
  }, [draft, selected?.updatedAt]);

  useEffect(() => {
    emitDirtyState('workflows', '工作流草稿', Boolean(draft && dirtyRef.current));
  }, [draft, selected?.updatedAt]);
  useEffect(() => () => emitDirtyState('workflows', '工作流草稿', false), []);

  /** 合并手动映射与自动识别：手动改过的字段（包括明确选“未指定”）优先，其余字段才自动识别。 */
  function mergeMapping(savedMapping, analysis, keepOnlyExisting = false, mappingManual = false) {
    const saved = savedMapping || {};
    const auto = analysis?.mapping || {};
    const nodeIds = new Set((analysis?.nodes || []).map((node) => node.id));
    const pick = (key) => {
      // 自动识别模式：始终采用最新分析结果，避免替换 JSON 后被旧节点 ID 粘住
      if (!mappingManual) return auto[key] ? String(auto[key]) : '';
      const manual = saved[key] ? String(saved[key]) : '';
      if (manual && (!keepOnlyExisting || nodeIds.size === 0 || nodeIds.has(manual))) return manual;
      if (keepOnlyExisting) return '';
      return auto[key] ? String(auto[key]) : '';
    };
    const autoLoras = Array.isArray(auto.loras) && auto.loras.length ? auto.loras : [];
    const savedLoras = Array.isArray(saved.loras) ? saved.loras : [];
    const lorasSource = autoLoras.length ? autoLoras : savedLoras;
    const loras = lorasSource.map((lora) => {
      const previous = savedLoras.find((item) => item.nodeId === lora.nodeId && (item.key || '') === (lora.key || ''));
      const rawWeight = previous && previous.weight !== undefined && previous.weight !== null && previous.weight !== '' ? previous.weight : lora.weight;
      const numericWeight = Number(rawWeight);
      const enabled = previous && previous.enabled !== undefined ? previous.enabled !== false : lora.enabled !== false;
      return {
        nodeId: String(lora.nodeId),
        ...(lora.key ? { key: String(lora.key) } : {}),
        ...(lora.name || previous?.name ? { name: String(lora.name || previous.name) } : {}),
        weight: Number.isFinite(numericWeight) ? numericWeight : 1,
        ...(lora.enabled !== undefined || previous?.enabled !== undefined ? { enabled } : {}),
      };
    });
    const pickPromptField = (key) => {
      if (!mappingManual) return auto[key] ? String(auto[key]) : '';
      return saved[key] !== undefined && saved[key] !== null ? String(saved[key]) : '';
    };
    const knownKeys = new Set(['positive', 'negative', 'promptInput', 'negativePromptInput', 'noNegative', 'width', 'height', 'steps', 'cfg', 'sampler', 'scheduler', 'seed', 'denoise', 'batchSize', 'image', 'loras']);
    const extras = {};
    for (const [key, value] of Object.entries(saved)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      if (!knownKeys.has(key)) extras[key] = value;
    }
    return {
      positive: pick('positive'),
      negative: pick('negative'),
      promptInput: pickPromptField('promptInput'),
      negativePromptInput: pickPromptField('negativePromptInput'),
      noNegative: saved.noNegative === true,
      width: pick('width'),
      height: pick('height'),
      steps: pick('steps'),
      cfg: pick('cfg'),
      sampler: pick('sampler'),
      scheduler: pick('scheduler'),
      seed: pick('seed'),
      denoise: pick('denoise'),
      batchSize: pick('batchSize'),
      image: pick('image'),
      loras,
      ...extras,
    };
  }

  const allNodes = useMemo(() => draft?.analysis?.nodes || [], [draft?.analysis]);
  const imageNodes = useMemo(() => allNodes.filter((node) => /loadimage|load image|vhs_loadimage|loadimagepath/i.test(node.classType)), [allNodes]);
  const mappedNodeIds = useMemo(() => {
    const ids = new Set();
    for (const key of ['positive', 'negative', 'width', 'height', 'steps', 'cfg', 'sampler', 'scheduler', 'seed', 'denoise', 'batchSize', 'image']) {
      const value = draft?.mapping?.[key];
      if (value !== undefined && value !== null && String(value).trim() !== '') ids.add(String(value));
    }
    for (const lora of draft?.mapping?.loras || []) {
      if (lora?.nodeId) ids.add(String(lora.nodeId));
    }
    return ids;
  }, [draft?.mapping]);
  const unmappedNodeCount = allNodes.filter((node) => !mappedNodeIds.has(node.id)).length;

  const categoryOptions = useMemo(() => {
    const extras = [];
    for (const item of list) {
      const category = String(item.category || '').trim();
      if (category && !WORKFLOW_CATEGORIES.includes(category) && !extras.includes(category)) extras.push(category);
    }
    return [...WORKFLOW_CATEGORIES, ...extras];
  }, [list]);

  const metaById = useMemo(() => {
    const map = new Map();
    for (const item of list) {
      const normalized = normalizeWorkflow(item);
      const defaults = normalized.defaults;
      map.set(item.id, {
        pinned: Boolean(normalized.pinned),
        width: defaults.width,
        height: defaults.height,
        steps: defaults.steps,
        cfg: defaults.cfg,
        loraCount: defaults.loras.filter((lora) => lora.enabled !== false).length,
        supportsReference: workflowSupportsReference(normalized),
      });
    }
    return map;
  }, [list]);

  const filteredWorkflows = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    const filtered = list.filter((item) => {
      if (categoryFilter && String(item.category || '') !== categoryFilter) return false;
      if (!keyword) return true;
      return `${item.name || ''} ${item.category || ''}`.toLowerCase().includes(keyword);
    });
    return filtered
      .map((item, index) => ({ item, index, pinned: Boolean(metaById.get(item.id)?.pinned) }))
      .sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || (a.index - b.index))
      .map((entry) => entry.item);
  }, [list, query, categoryFilter, metaById]);

  function patch(patchValue) { dirtyRef.current = true; setDraft((current) => (current ? { ...current, ...patchValue } : current)); }
  function patchMapping(field, value) { dirtyRef.current = true; setDraft((current) => (current ? { ...current, mappingManual: true, mapping: { ...current.mapping, [field]: value } } : current)); }
  function patchPromptNode(kind, nodeId) {
    dirtyRef.current = true;
    setDraft((current) => {
      if (!current) return current;
      const node = (current.analysis?.nodes || []).find((item) => item.id === nodeId);
      const suggestion = node ? suggestPromptField(node.inputs, kind) : '';
      const mapping = kind === 'positive'
        ? { ...current.mapping, positive: nodeId, promptInput: suggestion }
        : { ...current.mapping, negative: nodeId, negativePromptInput: suggestion, noNegative: false };
      return { ...current, mappingManual: true, mapping };
    });
  }
  function patchNoNegative(checked) {
    dirtyRef.current = true;
    setDraft((current) => {
      if (!current) return current;
      return {
        ...current,
        mappingManual: true,
        mapping: {
          ...current.mapping,
          noNegative: Boolean(checked),
          ...(checked ? { negative: '', negativePromptInput: '' } : {}),
        },
      };
    });
  }
  function patchLora(index, field, value) {
    dirtyRef.current = true;
    setDraft((current) => {
      if (!current) return current;
      const loras = Array.isArray(current.mapping?.loras) ? current.mapping.loras : [];
      return { ...current, mappingManual: true, mapping: { ...current.mapping, loras: loras.map((item, i) => (i === index ? { ...item, [field]: value } : item)) } };
    });
  }
  function patchDefaults(patchValue) {
    dirtyRef.current = true;
    defaultsDirtyRef.current = true;
    setDraft((current) => (current ? { ...current, defaults: { ...(current.defaults || {}), ...patchValue } } : current));
  }
  function patchDefaultNumber(field, raw) {
    if (raw === '') { patchDefaults({ [field]: null }); return; }
    const value = Number(raw);
    if (!Number.isFinite(value)) return;
    patchDefaults({ [field]: value });
  }
  function patchDefaultLora(index, field, value) {
    dirtyRef.current = true;
    defaultsDirtyRef.current = true;
    setDraft((current) => {
      if (!current) return current;
      const loras = Array.isArray(current.defaults?.loras) ? current.defaults.loras : [];
      return { ...current, defaults: { ...(current.defaults || {}), loras: loras.map((item, i) => (i === index ? { ...item, [field]: value } : item)) } };
    });
  }
  function applySizePreset(presetId) {
    const preset = IMAGE_SIZE_PRESETS.find((item) => item.id === presetId);
    if (!preset) return;
    patchDefaults({ width: preset.width, height: preset.height });
  }
  function applySnappedSize(check) {
    if (!check) return;
    patchDefaults({ width: check.width, height: check.height });
  }
  function restoreDefaultsFromWorkflow() {
    if (!draft?.analysis) { onToast?.('工作流 JSON 无法解析，无法读取默认参数。', 'warning'); return; }
    const auto = defaultsFromAnalysis(draft.analysis);
    dirtyRef.current = true;
    defaultsDirtyRef.current = false;
    setDraft((current) => (current ? {
      ...current,
      defaults: {
        ...auto,
        seedMode: current.defaults?.seedMode || 'random',
        seed: current.defaults?.seed ?? null,
      },
    } : current));
    onToast?.('已从工作流读取默认参数。');
  }
  function resetMappingFromAnalysis() {
    if (!draft?.analysis) return;
    dirtyRef.current = true;
    setDraft((current) => {
      if (!current?.analysis) return current;
      return { ...current, mappingManual: false, mapping: mergeMapping({}, current.analysis, true, false) };
    });
    onToast?.('已恢复自动识别映射。');
  }

  function changeJson(text) {
    dirtyRef.current = true;
    setDraft((current) => {
      if (!current) return current;
      const analysis = analyzeWorkflow(text);
      if (!analysis) return { ...current, json: text, analysis: null };
      const mapping = mergeMapping(current.mapping, analysis, true, Boolean(current.mappingManual));
      // 未手动改过默认参数时，替换 JSON 自动采用新工作流的默认参数，避免沿用旧工作流的值
      const defaults = defaultsDirtyRef.current
        ? current.defaults
        : { ...defaultsFromAnalysis(analysis), seedMode: current.defaults?.seedMode || 'random', seed: current.defaults?.seed ?? null };
      return { ...current, json: text, analysis, mapping, defaults };
    });
  }

  function save(extra = {}) {
    if (!draft) return null;
    if (!String(draft.name || '').trim()) { onToast?.('请填写工作流名称。', 'warning'); return null; }
    if (!draft.analysis) { onToast?.('工作流 JSON 无法解析，请检查格式。', 'error'); return null; }
    const mappingIssues = promptMappingIssues(draft.mapping);
    if (mappingIssues.length) { onToast?.(mappingIssues.join('；'), 'warning'); return null; }
    const saved = normalizeWorkflow({
      ...draft,
      defaults: draft.defaults,
      ...extra,
      mappingManual: extra.mappingManual !== undefined ? Boolean(extra.mappingManual) : Boolean(draft.mappingManual),
      updatedAt: new Date().toISOString(),
    });
    dirtyRef.current = false;
    try { sessionStorage.removeItem(`mingle:workflow-draft:${draft.id}`); } catch { /* ignore */ }
    onSave?.(saved);
    return saved;
  }

  function togglePin(item) {
    if (!item) return;
    const nextPinned = !Boolean(item.pinned);
    const saved = normalizeWorkflow({ ...item, pinned: nextPinned });
    onSave?.(saved);
    setDraft((current) => (current && current.id === item.id ? { ...current, pinned: nextPinned } : current));
    onToast?.(nextPinned ? `已置顶「${saved.name}」。` : `已取消置顶「${saved.name}」。`);
  }

  function duplicateWorkflow(source) {
    if (!source) return null;
    const normalized = normalizeWorkflow(source);
    const mappingIssues = promptMappingIssues(normalized.mapping);
    if (mappingIssues.length) { onToast?.(mappingIssues.join('；'), 'warning'); return null; }
    const copy = normalizeWorkflow({
      ...normalized,
      id: '',
      name: `${normalized.name} 副本`,
      pinned: false,
      createdAt: '',
      updatedAt: '',
    });
    onSave?.(copy);
    setSelectedId(copy.id);
    onToast?.(`已复制工作流「${copy.name}」。`);
    return copy;
  }

  function setWorkflowActive(item) {
    if (!item) return;
    onSetActive?.(item.id);
    onToast?.(`已设为当前工作流：${item.name}`);
  }

  async function deleteWorkflow(target) {
    if (!target) return;
    const ok = await confirmDialog({ title: '删除工作流', message: `删除工作流「${target.name}」？删除后无法恢复。`, confirmLabel: '删除', danger: true });
    if (!ok) return;
    if (draft?.id === target.id || selectedId === target.id) dirtyRef.current = false;
    try { sessionStorage.removeItem(`mingle:workflow-draft:${target.id}`); } catch { /* ignore */ }
    onDelete?.(target.id);
    if (selectedId === target.id) setSelectedId('');
  }

  async function importFile(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const inspection = inspectWorkflowFormat(text);
      if (inspection.format !== 'api') throw new Error(inspection.message);
      const analysis = analyzeWorkflow(text);
      if (!analysis) throw new Error('工作流 JSON 无法解析为 ComfyUI API 节点。');
      if (typeof onImport !== 'function') throw new Error('当前环境未接入导入接口。');
      const imported = await onImport(extractWorkflowName(file.name), text);
      if (imported?.id) setSelectedId(imported.id);
    } catch (error) { onToast?.(`导入失败：${error.message}`, 'error'); }
  }

  async function runTestGeneration() {
    if (!draft || testState.status === 'running' || !imageProvider) return;
    if (imageProvider.kind !== 'comfyui') { onToast?.('测试工作流需选择 ComfyUI 接口。', 'warning'); return; }
    if (!draft.analysis) { onToast?.('工作流 JSON 无法解析，无法测试生成。', 'error'); return; }
    const mappingIssues = promptMappingIssues(draft.mapping);
    if (mappingIssues.length) { onToast?.(mappingIssues.join('；'), 'warning'); return; }
    const workflow = normalizeWorkflow({ ...draft, defaults: draft.defaults, updatedAt: new Date().toISOString() });
    const token = testTokenRef.current + 1;
    testTokenRef.current = token;
    setTestState({ status: 'running', image: '', error: '' });
    try {
      if (typeof onTestWorkflow === 'function') {
        const outcome = await onTestWorkflow(workflow);
        if (!aliveRef.current || token !== testTokenRef.current) return;
        if (outcome && typeof outcome === 'object') {
          if (outcome.cancelled) throw new Error('测试生成已取消。');
          if (outcome.ok === false || outcome.error) throw new Error(outcome.error || '测试生成失败。');
        }
        const image = extractTestImage(outcome);
        if (!image) throw new Error('测试请求已返回，但没有收到可预览的图片；不能确认工作流可用。');
        setTestState({ status: 'done', image, error: '', verificationKey });
        onToast?.('测试生成完成，仅预览，未保存到图库。');
        return;
      }
      if (!window.mingle?.startImage) throw new Error('当前环境无法调用生图接口。');
      const requestId = `test-wf-${globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
      const defaults = workflow.defaults || {};
      const res = await window.mingle.startImage(requestId, imageProvider, {
        prompt: 'A simple red apple on a clean white table, photorealistic, soft daylight',
        negativePrompt: defaults.negativePrompt,
        width: defaults.width || 1024,
        height: defaults.height || 1024,
        steps: defaults.steps ?? undefined,
        cfg: defaults.cfg ?? undefined,
        sampler: defaults.sampler || undefined,
        scheduler: defaults.scheduler || undefined,
        seed: 123456,
        denoise: defaults.denoise ?? undefined,
        workflow: workflow.json,
        mapping: workflow.mapping,
        loras: defaults.loras || [],
      });
      if (!aliveRef.current || token !== testTokenRef.current) return;
      if (res?.cancelled) throw new Error('测试生成已取消。');
      if (!res?.ok) throw new Error(res?.error || '测试生成失败。');
      const image = res?.result?.dataUrl || extractTestImage(res);
      if (!image) throw new Error('生图接口没有返回图片。');
      setTestState({ status: 'done', image, error: '', verificationKey });
      onToast?.('测试生成完成，仅预览，未保存到图库。');
    } catch (error) {
      if (!aliveRef.current || token !== testTokenRef.current) return;
      const message = error?.message || String(error);
      setTestState({ status: 'error', image: '', error: message, verificationKey });
      onToast?.(`测试生成失败：${message}`, 'error');
    }
  }

  const defaults = draft?.defaults || null;
  const sizeCheck = defaults && defaults.width && defaults.height ? validateImageSize(defaults.width, defaults.height) : null;
  const sizeNeedsSnap = Boolean(sizeCheck && (Number(defaults.width) !== sizeCheck.width || Number(defaults.height) !== sizeCheck.height));
  const presetSelectValue = defaults ? (IMAGE_SIZE_PRESETS.find((preset) => preset.width === defaults.width && preset.height === defaults.height)?.id || '') : '';
  const report = draft?.analysis?.report || null;
  const detected = report?.detected || null;
  const missing = report?.missing || [];
  const warnings = report?.warnings || [];
  const detectedCount = detected ? DETECTED_FIELDS.filter(([key]) => detected[key]).length + (detected.loras > 0 ? 1 : 0) : 0;
  const detectedTotal = DETECTED_FIELDS.length + 1;
  const mappingIssues = draft ? promptMappingIssues(draft.mapping) : [];
  const promptEditorRequired = Boolean(draft?.analysis && (!detected?.positive || !detected?.negative || !draft.mapping?.positive || !draft.mapping?.negative));
  const showPromptEditor = Boolean(draft?.analysis && (promptEditorRequired || promptEditorOpen));
  const positiveNode = draft ? allNodes.find((node) => node.id === draft.mapping.positive) : null;
  const negativeNode = draft ? allNodes.find((node) => node.id === draft.mapping.negative) : null;
  const positiveSuggestedField = positiveNode ? suggestPromptField(positiveNode.inputs, 'positive') : '';
  const negativeSuggestedField = negativeNode ? suggestPromptField(negativeNode.inputs, 'negative') : '';
  const isComfyProvider = imageProvider?.kind === 'comfyui';
  const verificationKey = draft ? JSON.stringify([
    draft.json,
    draft.mapping,
    draft.defaults,
    imageProvider?.id,
    imageProvider?.baseUrl,
    imageProvider?.generatePath,
    imageProvider?.historyPath,
    imageProvider?.viewPath,
    imageProvider?.headers,
  ]) : '';
  const isVerified = testState.status === 'done' && testState.verificationKey === verificationKey;
  const testDisabled = !isComfyProvider || testState.status === 'running' || !draft?.analysis;
  const seedModeHint = defaults?.seedMode === 'fixed'
    ? '每次生成使用上面的固定种子。'
    : defaults?.seedMode === 'last'
      ? '沿用上一次成功生图使用的种子（由应用设置保存）。'
      : '每次生成随机种子。';

  return <main className="main-panel full-panel character-center workflow-center">
    <aside className="cc-sidebar">
      <div className="side-heading">
        <div><span className="eyebrow">COMFYUI</span><h1>工作流</h1></div>
        <button className="icon-button" title="导入工作流" onClick={() => fileRef.current?.click()}><Plus size={18} /></button>
      </div>
      <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={importFile} />
      <div className="wf-list-tools">
        <div className="wf-search">
          <Search size={13} />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索名称或分类" aria-label="搜索工作流" />
          {query && <button type="button" className="wf-search-clear" title="清空搜索" aria-label="清空搜索" onClick={() => setQuery('')}><X size={12} /></button>}
        </div>
        <select value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)} aria-label="按分类筛选">
          <option value="">全部分类</option>
          {categoryOptions.map((category) => <option key={category} value={category}>{category}</option>)}
        </select>
      </div>
      <div className="list-label">已保存 <span>{filteredWorkflows.length === list.length ? list.length : `${filteredWorkflows.length}/${list.length}`}</span></div>
      <div className="cc-list">
        {filteredWorkflows.map((item) => {
          const meta = metaById.get(item.id) || {};
          const isCurrent = item.id === activeWorkflowId;
          const canActivate = !isCurrent;
          const sizeLabel = meta.width && meta.height ? `${meta.width}×${meta.height}` : '';
          const params = [
            meta.steps ? `${meta.steps} 步` : '',
            meta.cfg !== null && meta.cfg !== undefined ? `CFG ${meta.cfg}` : '',
          ].filter(Boolean).join(' · ');
          return <div className={`cc-item-wrap wf-card ${selected?.id === item.id ? 'selected' : ''} ${meta.pinned ? 'pinned' : ''}`} key={item.id}>
            <button type="button" className={`cc-item ${selected?.id === item.id ? 'active' : ''}`} title={`编辑工作流「${item.name}」`} onClick={() => setSelectedId(item.id)}>
              <span className="cc-avatar sm wf-glyph"><Layers size={16} /></span>
              <span className="cc-item-copy">
                <b>{item.name}</b>
                <small>{item.category}{item.updatedAt ? ` · ${new Date(item.updatedAt).toLocaleDateString('zh-CN')}` : ''}</small>
                <span className="wf-item-meta">
                  {isCurrent && <em className="wf-chip current">当前</em>}
                  {meta.pinned && <em className="wf-chip pin">置顶</em>}
                  {sizeLabel && <em className="wf-chip">{sizeLabel}</em>}
                  {params && <em className="wf-chip">{params}</em>}
                  {meta.loraCount > 0 && <em className="wf-chip">LoRA {meta.loraCount}</em>}
                  {meta.supportsReference && <em className="wf-chip ref">参考图</em>}
                </span>
              </span>
            </button>
            <div className="wf-card-actions">
              <button type="button" title="编辑工作流" aria-label={`编辑工作流 ${item.name}`} onClick={() => setSelectedId(item.id)}><Pencil size={13} /></button>
              <button type="button" title={meta.pinned ? '取消置顶' : '置顶'} aria-label={meta.pinned ? `取消置顶 ${item.name}` : `置顶 ${item.name}`} onClick={() => togglePin(item)}>{meta.pinned ? <PinOff size={13} /> : <Pin size={13} />}</button>
              <button type="button" title={isCurrent ? '已是当前工作流' : '设为当前'} aria-label={`将 ${item.name} 设为当前工作流`} disabled={!canActivate} onClick={() => setWorkflowActive(item)}><CheckCircle2 size={13} /></button>
              <button type="button" title="复制工作流" aria-label={`复制工作流 ${item.name}`} onClick={() => duplicateWorkflow(item)}><Copy size={13} /></button>
              <button type="button" title="导出 JSON" aria-label={`导出工作流 ${item.name}`} onClick={() => onExport?.(item)}><Download size={13} /></button>
              <button type="button" className="danger" title="删除工作流" aria-label={`删除工作流 ${item.name}`} onClick={() => deleteWorkflow(item)}><Trash2 size={13} /></button>
            </div>
          </div>;
        })}
        {!list.length && <div className="cc-list-empty">还没有工作流，点击右上角导入 ComfyUI 的 API 格式 JSON。</div>}
        {list.length > 0 && !filteredWorkflows.length && <div className="cc-list-empty">没有匹配的工作流。试试清空搜索或切换分类。</div>}
      </div>
      <div className="cc-sidebar-foot">
        <button className="new-chat-button" onClick={() => fileRef.current?.click()}><Upload size={16} />导入工作流 JSON</button>
      </div>
    </aside>

    <section className="cc-detail">
      {draft ? <div className="cc-detail-scroll">
        <div className="cc-detail-body wf-body">
          <div className="wf-import-guide"><b>支持任意 ComfyUI API 格式 JSON</b><span>请在 ComfyUI 中选择 “Save (API Format)” 导出；普通画布 JSON、图片和分享链接不能直接执行。未知节点、自定义加载器/模型/LoRA 会原样保存并提交，不做预检或适配；只需指定 AI 提示词写入哪个节点的哪个输入字段。</span></div>
          <div className="wf-head">
            <div className="wf-head-fields">
              <label>工作流名称<input value={draft.name} onChange={(event) => patch({ name: event.target.value })} placeholder="例如：写实人像" /></label>
              <label>分类<input list="wf-category-options" value={draft.category} onChange={(event) => patch({ category: event.target.value })} placeholder="例如：写实人像" />
                <datalist id="wf-category-options">{WORKFLOW_CATEGORIES.map((item) => <option key={item} value={item} />)}</datalist>
              </label>
            </div>
            <div className="cc-actions">
              <button className="save-button" onClick={() => { const saved = save(); if (saved) onToast?.(`工作流「${saved.name}」已保存。`); }}><Save size={15} />保存</button>
              <button className="test-button" disabled={!draft?.analysis} title="设为当前工作流（测试生成仅作验证，不强制）" onClick={() => { const saved = save(); if (saved) { onSetActive?.(saved.id); onToast?.(`已设为当前工作流：${saved.name}`); } }}><CheckCircle2 size={14} />设为当前</button>
              <button className="test-button" onClick={() => { const saved = save({ pinned: !draft.pinned }); if (saved) onToast?.(saved.pinned ? `已置顶工作流「${saved.name}」。` : `已取消置顶「${saved.name}」。`); }}>{draft.pinned ? <PinOff size={14} /> : <Pin size={14} />}{draft.pinned ? '取消置顶' : '置顶'}</button>
              <button className="test-button" onClick={() => duplicateWorkflow(draft)}><Copy size={14} />复制</button>
              <button className="test-button" onClick={() => onExport?.(draft)}><Download size={14} />导出 JSON</button>
              <button className="cc-danger" onClick={() => deleteWorkflow(draft)}><Trash2 size={14} />删除</button>
            </div>
          </div>

          <section className="cc-section">
            <div className="wf-section-head">
              <h3>参数映射 {draft.analysis ? <span>{allNodes.length} 个节点{unmappedNodeCount ? ` · ${unmappedNodeCount} 个未映射` : ''}</span> : <span className="wf-bad">解析失败</span>}</h3>
              {draft.analysis && <div className="wf-section-tools">
                <span className={`wf-map-flag ${draft.mappingManual ? 'manual' : ''}`}>{draft.mappingManual ? '已手动调整映射' : '自动识别映射'}</span>
                {!promptEditorRequired && <button type="button" className="wf-mini-btn" onClick={() => setPromptEditorOpen((open) => !open)}>{promptEditorOpen ? '收起提示词映射' : '修改提示词映射'}</button>}
                {draft.mappingManual && <button type="button" className="wf-mini-btn" onClick={resetMappingFromAnalysis}><RotateCcw size={11} />恢复自动映射</button>}
              </div>}
            </div>
            {draft.analysis ? <>
              {showPromptEditor && <div className="wf-report" style={{ borderColor: mappingIssues.length ? 'var(--t-danger,#b5483f)' : undefined }}>
                <div className="wf-report-head">
                  <span>需要手动指定提示词节点</span>
                  <small>正向 {draft.mapping.positive ? '已选' : '未选'} · 负向 {draft.mapping.noNegative ? '已确认无负向' : draft.mapping.negative ? '已选' : '未选'}</small>
                </div>
                <p className="wf-hint">AI 只会写入这里指定的节点与输入字段；其他节点、模型、LoRA、自定义加载器和采样器都按工作流 JSON 原样提交，高级映射留空不会阻止导入或生成。</p>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 11 }}>
                  <NodePicker label="正向提示词节点（必选）" value={draft.mapping.positive} onChange={(value) => patchPromptNode('positive', value)} nodes={allNodes} />
                  <NodePicker label="负向提示词节点" value={draft.mapping.noNegative ? '' : draft.mapping.negative} onChange={(value) => patchPromptNode('negative', value)} nodes={allNodes} disabled={draft.mapping.noNegative === true} />
                </div>
                <div className="wf-defaults-grid" style={{ gridTemplateColumns: 'repeat(2,minmax(0,1fr))' }}>
                  <label>正向输入字段（选填）
                    <input
                      value={draft.mapping.promptInput || ''}
                      placeholder={positiveSuggestedField || (draft.mapping.positive ? '节点没有常见字段，请填写' : '自动判断')}
                      onChange={(event) => patchMapping('promptInput', event.target.value)}
                    />
                  </label>
                  <label>负向输入字段（选填）
                    <input
                      value={draft.mapping.negativePromptInput || ''}
                      placeholder={negativeSuggestedField || (draft.mapping.negative ? '节点没有常见字段，请填写' : '自动判断')}
                      disabled={draft.mapping.noNegative === true}
                      onChange={(event) => patchMapping('negativePromptInput', event.target.value)}
                    />
                  </label>
                </div>
                <span className="wf-hint">正向字段：{draft.mapping.promptInput ? `写入 ${draft.mapping.promptInput}` : positiveNode ? (positiveSuggestedField ? `自动写入 ${positiveSuggestedField}` : '未找到常见字段，请填写输入字段') : '选择节点后自动判断'}。可以填写节点 inputs 里的任意字段名（例如 prompt）。</span>
                <span className="wf-hint">负向字段：{draft.mapping.noNegative ? '已确认跳过负向提示词写入' : (draft.mapping.negativePromptInput ? `写入 ${draft.mapping.negativePromptInput}` : negativeNode ? (negativeSuggestedField ? `自动写入 ${negativeSuggestedField}` : '未找到常见字段，请填写输入字段') : '选择负向节点或勾选“此工作流没有负向节点”')}。</span>
                <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, fontWeight: 600, color: 'var(--t-ink-2,#4b4b4b)', cursor: 'pointer' }}>
                  <input type="checkbox" checked={draft.mapping.noNegative === true} onChange={(event) => patchNoNegative(event.target.checked)} />
                  此工作流没有负向节点（生成时跳过负向提示词写入）
                </label>
                {mappingIssues.length
                  ? <div className="wf-test-error">{mappingIssues.join('；')}</div>
                  : <span className="wf-hint">提示词映射已完整。不会因其他高级映射为空或存在未知节点而阻止生成。</span>}
              </div>}

              <details>
                <summary style={{ cursor: 'pointer', fontSize: 12, fontWeight: 600, color: 'var(--t-ink-2,#4b4b4b)' }}>高级参数映射（选填，只有提示词注入是必填）</summary>
                <div className="wf-map-grid" style={{ marginTop: 11 }}>
                  <NodeSelect label="宽度节点" value={draft.mapping.width} onChange={(value) => patchMapping('width', value)} nodes={allNodes} />
                  <NodeSelect label="高度节点" value={draft.mapping.height} onChange={(value) => patchMapping('height', value)} nodes={allNodes} />
                  <NodeSelect label="采样步数节点" value={draft.mapping.steps} onChange={(value) => patchMapping('steps', value)} nodes={allNodes} />
                  <NodeSelect label="CFG 节点" value={draft.mapping.cfg} onChange={(value) => patchMapping('cfg', value)} nodes={allNodes} />
                  <NodeSelect label="采样器节点" value={draft.mapping.sampler} onChange={(value) => patchMapping('sampler', value)} nodes={allNodes} />
                  <NodeSelect label="调度器节点" value={draft.mapping.scheduler} onChange={(value) => patchMapping('scheduler', value)} nodes={allNodes} />
                  <NodeSelect label="种子节点" value={draft.mapping.seed} onChange={(value) => patchMapping('seed', value)} nodes={allNodes} />
                  <NodeSelect label="降噪节点" value={draft.mapping.denoise} onChange={(value) => patchMapping('denoise', value)} nodes={allNodes} />
                  <NodeSelect label="批量大小节点" value={draft.mapping.batchSize} onChange={(value) => patchMapping('batchSize', value)} nodes={allNodes} />
                  <NodeSelect label="参考图节点（LoadImage）" value={draft.mapping.image} onChange={(value) => patchMapping('image', value)} nodes={imageNodes.length ? imageNodes : allNodes} />
                </div>
              </details>
              <div className="wf-detect-note">自动识别：步数 {showValue(draft.analysis.values.steps)} · CFG {showValue(draft.analysis.values.cfg)} · 采样器 {showValue(draft.analysis.values.sampler)} · 调度器 {showValue(draft.analysis.values.scheduler)} · 种子 {showValue(draft.analysis.values.seed)} · 降噪 {showValue(draft.analysis.values.denoise)} · 批量 {showValue(draft.analysis.values.batchSize)} · 尺寸 {showValue(draft.analysis.values.width)}×{showValue(draft.analysis.values.height)} · LoRA {draft.analysis.loras?.length || 0}</div>

              {report && <div className="wf-report">
                <div className="wf-report-head">
                  <span>识别报告</span>
                  <small>{detected?.positive && detected?.negative ? '自动识别到提示词节点' : '提示词节点需要手动指定'} · {detectedCount}/{detectedTotal} 项</small>
                </div>
                <div className="wf-report-chips">
                  {DETECTED_FIELDS.map(([key, label]) => <span key={key} className={`wf-report-chip ${detected?.[key] ? 'ok' : 'miss'}`}>{label}</span>)}
                  <span className={`wf-report-chip ${detected?.loras > 0 ? 'ok' : 'miss'}`}>LoRA {detected?.loras ?? 0}</span>
                </div>
                <div className="wf-report-block missing">
                  <b>缺失（{missing.length}）</b>
                  {missing.length ? <ul className="wf-report-list">{missing.map((text, index) => <li key={`${index}-${text}`}>{text}</li>)}</ul> : <span className="wf-report-empty">没有缺失项。</span>}
                </div>
                <div className="wf-report-block warnings">
                  <b>警告（{warnings.length}）</b>
                  {warnings.length ? <ul className="wf-report-list">{warnings.map((text, index) => <li key={`${index}-${text}`}>{text}</li>)}</ul> : <span className="wf-report-empty">没有警告。</span>}
                </div>
              </div>}

              {(draft.mapping.loras || []).length > 0 && <div className="wf-loras">
                <span className="cc-field-label">LoRA 节点（生图时可调权重）</span>
                {(draft.mapping.loras || []).map((lora, index) => {
                  const node = allNodes.find((item) => item.id === lora.nodeId);
                  const detectedLora = draft.analysis.loras?.find((item) => item.nodeId === lora.nodeId && (!lora.key || item.key === lora.key));
                  return <div className="wf-lora-row" key={`${lora.nodeId}:${lora.key || detectedLora?.name || node?.classType || index}`}>
                    <span>#{lora.nodeId} · {detectedLora?.name || lora.name || node?.classType || 'LoRA'}</span>
                    <input type="number" step="0.05" min="0" max="2" value={lora.weight} onChange={(event) => { const value = event.target.value === '' ? 0 : Number(event.target.value); if (Number.isFinite(value)) patchLora(index, 'weight', value); }} />
                  </div>;
                })}
              </div>}
            </> : <p className="cc-empty-text">JSON 解析失败，或不是 ComfyUI 的 API 格式工作流。请在下方修正 JSON。</p>}
          </section>

          <section className="cc-section">
            <div className="wf-section-head">
              <h3>默认参数 <span>随工作流保存</span></h3>
              <button type="button" className="wf-mini-btn" onClick={restoreDefaultsFromWorkflow} disabled={!draft.analysis} title="从当前工作流 JSON 重新读取宽高、步数、CFG、采样器、调度器、反向提示词、降噪与 LoRA"><RotateCcw size={11} />从工作流读取/恢复</button>
            </div>
            <div className="wf-defaults-grid">
              <label>尺寸预设
                <select value={presetSelectValue} onChange={(event) => applySizePreset(event.target.value)}>
                  <option value="">自定义 / 工作室默认</option>
                  {SIZE_PRESET_GROUPS.map((group) => <optgroup key={group.group} label={group.group}>
                    {group.items.map((preset) => <option key={preset.id} value={preset.id}>{preset.label}</option>)}
                  </optgroup>)}
                </select>
              </label>
              <label>默认宽度（px）
                <input type="number" min={MIN_IMAGE_DIMENSION} max={MAX_IMAGE_DIMENSION} step={SIZE_SNAP_MULTIPLE} value={defaults?.width ?? ''} placeholder="工作室默认" onChange={(event) => patchDefaultNumber('width', event.target.value)} />
              </label>
              <label>默认高度（px）
                <input type="number" min={MIN_IMAGE_DIMENSION} max={MAX_IMAGE_DIMENSION} step={SIZE_SNAP_MULTIPLE} value={defaults?.height ?? ''} placeholder="工作室默认" onChange={(event) => patchDefaultNumber('height', event.target.value)} />
              </label>
              <label>默认步数
                <input type="number" min="1" max="200" step="1" value={defaults?.steps ?? ''} placeholder="继承工作流" onChange={(event) => patchDefaultNumber('steps', event.target.value)} />
              </label>
              <label>CFG
                <input type="number" min="0" max="30" step="0.5" value={defaults?.cfg ?? ''} placeholder="继承工作流" onChange={(event) => patchDefaultNumber('cfg', event.target.value)} />
              </label>
              <label>默认采样器
                <input list="wf-sampler-options" value={defaults?.sampler || ''} placeholder="例如 euler" onChange={(event) => patchDefaults({ sampler: event.target.value })} />
              </label>
              <label>默认调度器
                <input list="wf-scheduler-options" value={defaults?.scheduler || ''} placeholder="例如 normal" onChange={(event) => patchDefaults({ scheduler: event.target.value })} />
              </label>
              <label>默认降噪（denoise）
                <input type="number" min="0" max="1" step="0.05" value={defaults?.denoise ?? ''} placeholder="例如 0.6" onChange={(event) => patchDefaultNumber('denoise', event.target.value)} />
              </label>
              <label>种子模式
                <select value={defaults?.seedMode || 'random'} onChange={(event) => patchDefaults({ seedMode: event.target.value })}>
                  {SEED_MODE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
              {defaults?.seedMode === 'fixed' && <label>固定种子
                <input type="number" min="0" max="4294967295" step="1" value={defaults?.seed ?? ''} placeholder="例如 123456" onChange={(event) => patchDefaultNumber('seed', event.target.value)} />
              </label>}
            </div>
            <datalist id="wf-sampler-options">{SAMPLER_SUGGESTIONS.map((item) => <option key={item} value={item} />)}</datalist>
            <datalist id="wf-scheduler-options">{SCHEDULER_SUGGESTIONS.map((item) => <option key={item} value={item} />)}</datalist>
            <p className="wf-hint">{seedModeHint} 默认参数会随工作流保存；未填写的数值会依次使用工作流默认值或工作室尺寸。</p>
            {defaults && (defaults.width || defaults.height) && !(defaults.width && defaults.height) && <p className="wf-hint">宽度和高度都填写后才会覆盖默认尺寸。</p>}
            {sizeCheck && <div className="wf-size-hint">
              <span>默认尺寸 {defaults.width}×{defaults.height}{formatMegapixels(sizeCheck.width, sizeCheck.height) ? ` · 约 ${formatMegapixels(sizeCheck.width, sizeCheck.height)}` : ''}</span>
              {sizeCheck.warnings.length > 0 && <div className="wf-size-warnings">
                {sizeCheck.warnings.map((text, index) => <span key={`${index}-${text}`}>{text}</span>)}
              </div>}
              {sizeNeedsSnap && <button type="button" className="wf-mini-btn" onClick={() => applySnappedSize(sizeCheck)}><RotateCcw size={11} />吸附为 {sizeCheck.width}×{sizeCheck.height}</button>}
            </div>}
            <label className="wf-field-block">默认反向提示词
              <textarea rows={2} value={defaults?.negativePrompt || ''} placeholder="留空时测试生成会清空工作流内的负向提示词" onChange={(event) => patchDefaults({ negativePrompt: event.target.value })} />
            </label>
            <div className="wf-loras">
              <span className="cc-field-label">默认 LoRA（可启用/禁用并调整权重）</span>
              {(defaults?.loras || []).length === 0 && <p className="wf-hint">当前默认参数中没有 LoRA。可从工作流读取/恢复，或在 JSON 中加入 LoRA 节点。</p>}
              {(defaults?.loras || []).map((lora, index) => {
                const node = allNodes.find((item) => item.id === lora.nodeId);
                const loraLabel = lora.name || node?.classType || 'LoRA';
                return <div className={`wf-lora-row wf-default-lora ${lora.enabled === false ? 'disabled' : ''}`} key={`${lora.nodeId}:${lora.key || loraLabel}:${index}`}>
                  <label className="wf-lora-check">
                    <input type="checkbox" checked={lora.enabled !== false} onChange={(event) => patchDefaultLora(index, 'enabled', event.target.checked)} />
                    <span><b>{loraLabel}</b><small>#{lora.nodeId}{lora.key ? ` · ${lora.key}` : ''}</small></span>
                  </label>
                  <input type="number" step="0.05" min="0" max="2" value={lora.weight} aria-label={`${loraLabel} 权重`} onChange={(event) => { const value = event.target.value === '' ? 0 : Number(event.target.value); if (Number.isFinite(value)) patchDefaultLora(index, 'weight', value); }} />
                </div>;
              })}
            </div>
          </section>

          {imageProvider && <section className="cc-section wf-test-section">
            <div className="wf-section-head">
              <h3>测试生成 <span>{isComfyProvider ? '当前工作流' : '需要 ComfyUI 接口'}</span></h3>
            </div>
            <p className="wf-hint">{isComfyProvider ? '使用当前工作流 JSON、参数映射与默认参数生成一张红苹果测试图，用来确认节点映射是否正确。' : '测试工作流需选择 ComfyUI 接口。'}</p>
            <div className="wf-test-bar">
              <button type="button" className="wf-test-run" disabled={testDisabled} onClick={runTestGeneration} title={!isComfyProvider ? '测试工作流需选择 ComfyUI 接口' : (!draft.analysis ? '工作流 JSON 无法解析' : '使用当前工作流测试生成')}>
                {testState.status === 'running' ? <LoaderCircle className="spin" size={14} /> : <Play size={14} />}
                {testState.status === 'running' ? '生成中…' : '测试生成'}
              </button>
              <span className="wf-hint">仅预览，不保存到图库，会消耗本地算力或接口额度。</span>
            </div>
            {testState.status === 'running' && <div className="wf-test-status"><LoaderCircle className="spin" size={13} />正在提交到 {imageProvider.name || '生图接口'}，首次加载模型可能较慢…</div>}
            {testState.status === 'error' && testState.verificationKey === verificationKey && <div className="wf-test-error">{testState.error}</div>}
            {testState.status === 'done' && isVerified && (testState.image
              ? <div className="wf-test-result">
                <img src={testState.image} alt="测试生成预览" />
                <span className="wf-hint">测试生成成功 · 仅预览，不保存到图库</span>
              </div>
              : <div className="wf-test-status">测试生成已触发。</div>)}
          </section>}

          <section className="cc-section">
            <h3>工作流 JSON <span>API 格式</span></h3>
            <textarea className="wf-json" rows={16} value={draft.json} onChange={(event) => changeJson(event.target.value)} spellCheck={false} />
          </section>
        </div>
      </div> : <div className="cc-empty"><Layers size={26} /><b>还没有工作流</b><span>在 ComfyUI 里用 “Save (API Format)” 导出工作流 JSON，再点左侧「导入工作流 JSON」。</span></div>}
    </section>
  </main>;
}
