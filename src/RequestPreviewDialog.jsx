import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Brain,
  Check,
  Copy,
  FileText,
  Image as ImageIcon,
  Info,
  Layers,
  ListChecks,
  MessageSquareText,
  Regex,
  WandSparkles,
  X,
} from 'lucide-react';
import { useModalA11y } from './modalA11y.js';

const PROVIDER_KIND_LABELS = {
  openai: 'OpenAI 兼容',
  anthropic: 'Anthropic',
  gemini: 'Google Gemini',
  ollama: 'Ollama 本地',
  'openai-image': 'OpenAI 兼容生图',
  'gemini-image': 'Gemini 生图',
  nai: 'NovelAI (NAI)',
  comfyui: 'ComfyUI',
  'sd-webui': 'SD WebUI',
  'custom-image': '自定义生图',
};

function toText(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

function padNumber(value) {
  return String(value).padStart(2, '0');
}

function formatTime(value) {
  if (value == null || value === '') return '';
  if (typeof value === 'string' && !value.trim()) return '';
  let dateValue = value;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 1e12) dateValue = value * 1000;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const numeric = Number(value.trim());
    dateValue = numeric > 0 && numeric < 1e12 ? numeric * 1000 : numeric;
  }
  const date = value instanceof Date ? value : new Date(dateValue);
  if (Number.isNaN(date.getTime())) return typeof value === 'string' ? value.trim() : '';
  return `${date.getFullYear()}-${padNumber(date.getMonth() + 1)}-${padNumber(date.getDate())} ${padNumber(date.getHours())}:${padNumber(date.getMinutes())}:${padNumber(date.getSeconds())}`;
}

function formatNumberSetting(value, suffix = '') {
  if (value == null || value === '') return '未设置';
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return `${numeric}${suffix}`;
  const text = toText(value).trim();
  return text || '未设置';
}

function formatCountValue(value) {
  if (value == null || value === '') return '—';
  const numeric = Number(value);
  return Number.isFinite(numeric) ? String(numeric) : (toText(value).trim() || '—');
}

function describeImageGen(imageGen) {
  if (!imageGen) return '关闭';
  const raw = typeof imageGen === 'object' ? imageGen.count : imageGen;
  if (raw === false || raw === 0 || raw === '0' || raw === 'off') return '关闭';
  if (raw === 'story') return '仅剧情（自动数量）';
  const soft = String(raw ?? '').match(/^soft:(\d+)$/i);
  if (soft) return `最多 ${Math.max(1, Math.round(Number(soft[1]) || 3))} 张（可减少）`;
  if (raw == null || raw === '' || raw === 'auto') return '自动';
  const count = Number(raw);
  if (Number.isFinite(count) && count >= 1) return `${Math.round(count)} 张（严格）`;
  return '自动';
}

function isEntryEnabled(entry) {
  return entry && typeof entry === 'object' ? entry.enabled !== false : true;
}

function entryName(entry, index, prefix) {
  if (typeof entry === 'string') return entry.trim() || `${prefix} ${index + 1}`;
  const name = entry && typeof entry === 'object' ? toText(entry.name).trim() : '';
  return name || `${prefix} ${index + 1}`;
}

function describeWorldBook(book, index) {
  const item = book && typeof book === 'object' ? book : {};
  const name = toText(item.name).trim() || `世界书 ${index + 1}`;
  const enabled = item.enabled !== false;
  const status = enabled ? '已启用' : '已停用';
  const entries = item.entries;
  let detail = status;
  if (Array.isArray(entries)) {
    const enabledEntries = entries.filter((entry) => (
      !entry || typeof entry !== 'object' ? Boolean(entry) : entry.enabled !== false
    )).length;
    detail = `${status} · ${enabledEntries}/${entries.length} 条启用`;
  } else if (entries != null && entries !== '') {
    const count = Number(entries);
    if (Number.isFinite(count)) detail = `${status} · ${count} 条启用`;
    else {
      const text = toText(entries).trim();
      if (text) detail = `${status} · ${text}`;
    }
  }
  return { name, enabled, detail };
}

function buildFullRequestText(messages) {
  return messages.map((message) => `[${message.role}]\n${message.content}`).join('\n\n');
}

function PreviewText({ text, emptyText, threshold = 420 }) {
  const value = toText(text);
  if (!value.trim()) return <p className="request-preview-empty-inline">{emptyText}</p>;
  const body = <pre className="request-preview-pre">{value}</pre>;
  if (value.length <= threshold) return body;
  return (
    <details className="request-preview-fold">
      <summary>展开查看全文（{value.length.toLocaleString('zh-CN')} 字）</summary>
      {body}
    </details>
  );
}

export function RequestPreviewDialog({ preview, onClose }) {
  const [tab, setTab] = useState('messages');
  const [copyState, setCopyState] = useState('idle');
  const copyTimerRef = useRef(null);
  const dialogRef = useRef(null);

  // Esc 关闭、焦点陷阱与关闭后恢复焦点统一由 useModalA11y 处理（此弹窗不在 App 的全局 Esc 列表中）。
  useModalA11y({ onClose, containerRef: dialogRef, initialFocus: 'container' });

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
  }, []);

  const data = preview && typeof preview === 'object' ? preview : {};

  const messages = (Array.isArray(data.messages) ? data.messages : []).map((raw, index) => {
    const message = raw && typeof raw === 'object' ? raw : {};
    const role = String(message.role || 'unknown').trim().toLowerCase() || 'unknown';
    const roleClassName = role === 'system' || role === 'user' || role === 'assistant' ? role : 'other';
    const content = toText(raw && typeof raw === 'object' ? message.content : raw);
    return { index, role, roleClassName, content, chars: content.length };
  });
  const totalChars = messages.reduce((sum, message) => sum + message.chars, 0);
  const estimatedTokens = Math.ceil(totalChars / 1.6);
  const fullRequestText = buildFullRequestText(messages);

  const atText = formatTime(data.at);
  const sourceText = toText(data.source).trim();
  const providerName = toText(data.providerName).trim();
  const providerKind = toText(data.providerKind).trim();
  const providerKindLabel = PROVIDER_KIND_LABELS[providerKind] || providerKind;
  const providerBaseUrl = toText(data.providerBaseUrl).trim();
  const model = toText(data.model).trim();
  const providerLabel = providerName || providerKindLabel;
  const providerSummary = [providerLabel, model].filter(Boolean).join(' · ') || '未指定';
  const headerInterface = [providerLabel, model].filter(Boolean).join(' · ');
  const headerSubtitle = [atText, headerInterface].filter(Boolean).join(' · ') || '暂无时间与接口信息';

  const personaName = toText(data.personaName).trim();
  const presetName = toText(data.presetName).trim();
  const presetEntriesProvided = Array.isArray(data.presetEntries);
  const presetEntries = (presetEntriesProvided ? data.presetEntries : [])
    .filter((entry) => entry != null)
    .map((entry, index) => ({ name: entryName(entry, index, '预设条目'), enabled: isEntryEnabled(entry) }));
  const enabledPresetEntries = presetEntries.filter((entry) => entry.enabled);
  const presetEnabledCount = enabledPresetEntries.length;
  const disabledPresetCount = presetEntries.length - presetEnabledCount;
  const presetCharsText = data.presetChars != null && data.presetChars !== '' && Number.isFinite(Number(data.presetChars))
    ? `${Number(data.presetChars)} 字`
    : '';

  const worldInfoText = toText(data.worldInfo);
  const worldInfoChars = worldInfoText.length;
  const worldInfoStats = data.worldInfoStats && typeof data.worldInfoStats === 'object' ? data.worldInfoStats : null;
  const worldInfoMatchesProvided = Array.isArray(data.worldInfoMatches);
  const worldInfoMatches = (worldInfoMatchesProvided ? data.worldInfoMatches : []).filter((item) => item && typeof item === 'object');
  const worldInfoSkipped = (Array.isArray(data.worldInfoSkipped) ? data.worldInfoSkipped : []).filter((item) => item && typeof item === 'object');
  const skippedBudget = worldInfoSkipped.filter((item) => item.reason === 'budget');
  const skippedSecondary = worldInfoSkipped.filter((item) => item.reason === 'secondary-missing');
  const previewNote = toText(data.note).trim();
  const matchModeLabel = (mode) => (mode === 'constant' ? '常驻' : mode === 'recursive' ? '递归触发' : '关键词');
  const skipReasonLabel = (reason) => (reason === 'budget' ? '超出预算被裁剪' : reason === 'secondary-missing' ? '次关键词未命中' : reason);
  const worldBooksProvided = Array.isArray(data.worldBooks);
  const worldBooks = (worldBooksProvided ? data.worldBooks : [])
    .filter((book) => book != null)
    .map(describeWorldBook);
  const enabledWorldBooks = worldBooks.filter((book) => book.enabled).length;

  const memoriesText = toText(data.memories);
  const longMemoryText = toText(data.longMemory);
  const memoriesChars = memoriesText.length;
  const longMemoryChars = longMemoryText.length;
  const memoryTotalChars = memoriesChars + longMemoryChars;

  const regexRulesProvided = Array.isArray(data.regexRules);
  const regexRules = (regexRulesProvided ? data.regexRules : [])
    .filter((rule) => rule != null)
    .map((rule, index) => ({ name: entryName(rule, index, '正则规则'), enabled: isEntryEnabled(rule) }));
  const enabledRegexRules = regexRules.filter((rule) => rule.enabled);

  const imageMode = describeImageGen(data.imageGen);
  const imageProviderName = toText(data.imageProviderName).trim();
  const imageProviderModel = toText(data.imageProviderModel).trim();
  const imageProviderSummary = [imageProviderName, imageProviderModel].filter(Boolean).join(' · ') || '未指定';
  const imageWorkflowName = toText(data.imageWorkflowName).trim();

  const historyCountText = formatCountValue(data.historyCount);
  const recentCountText = formatCountValue(data.recentCount);
  const historySummary = historyCountText === '—' && recentCountText === '—'
    ? '未记录'
    : `${historyCountText} / ${recentCountText}`;

  const pluginPreparedText = toText(data.pluginPreparedText);
  const hasPluginPreparedText = Boolean(pluginPreparedText.trim());
  const hasRequestInfo = Boolean(sourceText || providerKindLabel || providerBaseUrl);

  const overviewStats = [
    {
      label: '接口',
      value: providerSummary,
      title: [providerKindLabel, providerBaseUrl].filter(Boolean).join(' · ') || undefined,
    },
    { label: '角色', value: personaName || '未指定' },
    {
      label: '预设',
      value: `${presetName || '未指定'}${presetEntriesProvided ? ` · ${presetEnabledCount}/${presetEntries.length} 条启用` : ''}`,
    },
    { label: '温度', value: formatNumberSetting(data.temperature) },
    { label: '最大输出', value: formatNumberSetting(data.maxTokens, ' tokens') },
    { label: '发送消息', value: `${messages.length} 条` },
    { label: '历史 / 截取', value: historySummary, title: '历史消息总数 / 实际截取发送的历史条数' },
    ...(data.promptBudget && data.promptBudget.budgetTokens > 0 ? [{
      label: '上下文预算',
      value: `${data.promptBudget.estimatedInputTokens.toLocaleString('zh-CN')}/${data.promptBudget.inputBudgetTokens.toLocaleString('zh-CN')} tokens（估算）${data.promptBudget.overBudget ? ' · 超出预算' : ''}`,
      title: `总预算 ${data.promptBudget.budgetTokens} tokens，已预留输出 ${data.promptBudget.outputReserveTokens} tokens；裁剪历史 ${data.promptBudget.droppedHistoryCount} 条${data.promptBudget.overBudget ? '；当前仍超出预算' : ''}`,
    }] : []),
    { label: '图片指令', value: imageMode },
    { label: '世界书命中', value: `${worldInfoChars} 字` },
    {
      label: '记忆',
      value: `${memoryTotalChars} 字`,
      title: `全局记忆 ${memoriesChars} 字 · 长期记忆 ${longMemoryChars} 字`,
    },
    {
      label: '正则规则',
      value: regexRules.length ? `${enabledRegexRules.length} / ${regexRules.length} 条启用` : '未启用',
    },
  ];

  const presetSectionMeta = [
    presetName || '未指定预设',
    presetEntriesProvided ? `已启用 ${presetEnabledCount} / ${presetEntries.length}` : '',
    presetCharsText ? `共 ${presetCharsText}` : '',
  ].filter(Boolean).join(' · ');

  async function handleCopy() {
    if (!messages.length) return;
    let copied = false;
    try {
      if (typeof window !== 'undefined' && window.mingle && typeof window.mingle.copyText === 'function') {
        await window.mingle.copyText(fullRequestText);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(fullRequestText);
          copied = true;
        }
      } catch {
        copied = false;
      }
    }
    setCopyState(copied ? 'copied' : 'failed');
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      copyTimerRef.current = null;
      setCopyState('idle');
    }, 1800);
  }

  const copyLabel = copyState === 'copied' ? '已复制' : copyState === 'failed' ? '复制失败' : '复制完整请求';

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}>
      <section ref={dialogRef} tabIndex={-1} className="persona-dialog request-preview-dialog" role="dialog" aria-modal="true" aria-label="本轮发送给模型的内容">
        <header className="dialog-head">
          <div className="dialog-icon"><FileText size={18} /></div>
          <div>
            <h2>本轮发送给模型的内容</h2>
            <p title={providerBaseUrl || undefined}>{headerSubtitle}</p>
          </div>
          <button type="button" className="icon-button" onClick={() => onClose?.()} title="关闭" aria-label="关闭"><X size={18} /></button>
        </header>

        <div className="request-preview-scroll">
          {previewNote && <p className="request-preview-note request-preview-persist-note">{previewNote}</p>}
          <div className="request-preview-overview" aria-label="请求概览">
            {overviewStats.map((stat) => (
              <div className="request-preview-stat" key={stat.label} title={stat.title || undefined}>
                <span className="request-preview-stat-label">{stat.label}</span>
                <strong className="request-preview-stat-value">{stat.value}</strong>
              </div>
            ))}
          </div>

          <div className="request-preview-tabs" role="tablist" aria-label="预览内容">
            <button
              type="button"
              role="tab"
              id="request-preview-tab-messages"
              aria-selected={tab === 'messages'}
              aria-controls="request-preview-panel-messages"
              className={tab === 'messages' ? 'active' : ''}
              onClick={() => setTab('messages')}
            >
              <MessageSquareText size={14} />
              发送给模型的消息
              <span className="request-preview-tab-count">{messages.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              id="request-preview-tab-details"
              aria-selected={tab === 'details'}
              aria-controls="request-preview-panel-details"
              className={tab === 'details' ? 'active' : ''}
              onClick={() => setTab('details')}
            >
              <Layers size={14} />
              组成明细
            </button>
          </div>

          {tab === 'messages' ? (
            <div
              className="request-preview-panel"
              id="request-preview-panel-messages"
              role="tabpanel"
              aria-labelledby="request-preview-tab-messages"
            >
              <div className="request-preview-toolbar">
                <p className="request-preview-summary">
                  共 <strong>{totalChars.toLocaleString('zh-CN')}</strong> 字符
                  <span className="request-preview-estimate" title="按约 1.6 字符 / token 粗略估算">
                    约 <strong>{estimatedTokens.toLocaleString('zh-CN')}</strong> tokens（估算）
                  </span>
                </p>
                <button
                  type="button"
                  className={`test-button request-preview-copy${copyState === 'copied' ? ' on' : ''}`}
                  onClick={handleCopy}
                  disabled={!messages.length}
                  title={messages.length ? '复制全部消息文本' : '没有可复制的消息'}
                >
                  {copyState === 'copied' ? <Check size={13} /> : <Copy size={13} />}
                  {copyLabel}
                </button>
              </div>

              {messages.length ? (
                <div className="request-preview-messages">
                  {messages.map((message) => (
                    <article className="request-preview-message" key={message.index}>
                      <div className="request-preview-message-head">
                        <span className={`request-preview-role role-${message.roleClassName}`}>{message.role}</span>
                        <span className="request-preview-order">#{message.index + 1}</span>
                        <span className="request-preview-meta">{message.chars.toLocaleString('zh-CN')} 字</span>
                      </div>
                      <pre className="request-preview-pre">{message.content}</pre>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="request-preview-empty">
                  <MessageSquareText size={22} />
                  <b>本轮没有发送给模型的消息</b>
                  <span>没有可展示的消息内容，请稍后重试或查看请求状态。</span>
                </div>
              )}
            </div>
          ) : (
            <div
              className="request-preview-panel"
              id="request-preview-panel-details"
              role="tabpanel"
              aria-labelledby="request-preview-tab-details"
            >
              <div className="request-preview-details">
                <section className="request-preview-section">
                  <div className="request-preview-section-head">
                    <h3><ListChecks size={14} />预设条目</h3>
                    <span className="request-preview-section-meta">{presetSectionMeta}</span>
                  </div>
                  {enabledPresetEntries.length ? (
                    <ul className="request-preview-chips">
                      {enabledPresetEntries.map((entry, index) => (
                        <li className="request-preview-chip" key={`${entry.name}-${index}`}>
                          <Check size={11} />
                          <span>{entry.name}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="request-preview-empty-inline">
                      {presetEntries.length ? '没有已启用的预设条目。' : '本轮未记录预设条目。'}
                    </p>
                  )}
                  {disabledPresetCount > 0 && <p className="request-preview-note">另有 {disabledPresetCount} 条未启用。</p>}
                </section>

                <section className="request-preview-section">
                  <div className="request-preview-section-head">
                    <h3><BookOpen size={14} />世界书</h3>
                    <span className="request-preview-section-meta">
                      命中 {worldInfoChars} 字{worldBooks.length ? ` · ${enabledWorldBooks}/${worldBooks.length} 本启用` : ''}
                    </span>
                  </div>
                  {worldInfoStats && (() => {
                    const statsBooks = Array.isArray(worldInfoStats.bookStats) ? worldInfoStats.bookStats : [];
                    const depthText = worldInfoStats.scanDepthMixed && statsBooks.length
                      ? `扫描深度：${statsBooks.map((book) => `${book.bookName || '世界书'} ${book.scanDepth} 条`).join('、')}`
                      : `扫描最近 ${worldInfoStats.scannedDepth ?? '—'} 条消息`;
                    let budgetText = '';
                    if (worldInfoStats.budgetMixed && statsBooks.length) {
                      budgetText = ` · 各书预算：${statsBooks.map((book) => `${book.bookName || '世界书'} ${book.budgetTokens ? `${book.budgetTokens} tokens` : '不限'}`).join('、')}`;
                    } else if (Number(worldInfoStats.usedTokens) > 0 || Number(worldInfoStats.budgetTokens) > 0) {
                      budgetText = ` · 估算 ${worldInfoStats.usedTokens ?? 0}/${worldInfoStats.budgetTokens ? `${worldInfoStats.budgetTokens} ` : '不限 '}tokens`;
                    }
                    return <p className="request-preview-note">
                      {depthText} · 递归{worldInfoStats.recursiveScanning ? '已开启' : '未开启'} · 命中 {worldInfoStats.matches ?? worldInfoMatches.length} 条{budgetText}
                      {worldInfoStats.skippedBudget > 0 ? ` · 预算裁剪 ${worldInfoStats.skippedBudget} 条` : ''}
                    </p>;
                  })()}
                  {worldInfoMatchesProvided && <div className="request-preview-subblock">
                    <p className="request-preview-subhead">命中与裁剪明细<em>命中 {worldInfoMatches.length} 条{skippedBudget.length ? ` · 裁剪 ${skippedBudget.length} 条` : ''}</em></p>
                    {worldInfoMatches.length ? (
                      <ul className="request-preview-list">
                        {worldInfoMatches.slice(0, 80).map((item, index) => (
                          <li className="request-preview-list-item" key={`${item.bookName || ''}-${item.entryName || ''}-${index}`}>
                            <span className="request-preview-dot is-on" aria-hidden="true" />
                            <span>
                              <b>{item.entryName || '未命名条目'}</b>
                              <em> · {item.bookName || '世界书'} · {matchModeLabel(item.mode)}</em>
                              {Array.isArray(item.keywords) && item.keywords.length > 0 && <em> · 关键词：{item.keywords.join('、')}</em>}
                              {Array.isArray(item.secondaryKeys) && item.secondaryKeys.length > 0 && <em> · 次关键词：{item.secondaryKeys.join('、')}</em>}
                              {item.via && <em> · 由「{item.via}」递归触发</em>}
                              {item.tokens ? <em> · ≈{item.tokens} tokens</em> : null}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : <p className="request-preview-empty-inline">本轮没有命中的世界书条目。</p>}
                    {skippedBudget.length > 0 && <p className="request-preview-note">
                      被预算裁剪：{skippedBudget.slice(0, 20).map((item) => `${item.entryName || '未命名条目'}${item.tokens ? `（≈${item.tokens}）` : ''}`).join('、')}{skippedBudget.length > 20 ? ` 等 ${skippedBudget.length} 条` : ''}
                    </p>}
                    {skippedSecondary.length > 0 && <p className="request-preview-note">
                      主关键词命中但次关键词未命中：{skippedSecondary.slice(0, 20).map((item) => item.entryName || '未命名条目').join('、')}{skippedSecondary.length > 20 ? ` 等 ${skippedSecondary.length} 条` : ''}
                    </p>}
                  </div>}
                  <div className="request-preview-subblock">
                    <p className="request-preview-subhead">命中的世界书文本<em>{worldInfoChars} 字</em></p>
                    <PreviewText text={worldInfoText} emptyText="本轮未命中世界书文本。" threshold={480} />
                  </div>
                  <div className="request-preview-subblock">
                    <p className="request-preview-subhead">世界书启用情况<em>{worldBooks.length ? `共 ${worldBooks.length} 本` : ''}</em></p>
                    {worldBooks.length ? (
                      <ul className="request-preview-list">
                        {worldBooks.map((book, index) => (
                          <li className={`request-preview-list-item${book.enabled ? '' : ' is-off'}`} key={`${book.name}-${index}`}>
                            <span className={`request-preview-dot${book.enabled ? ' is-on' : ''}`} aria-hidden="true" />
                            <span><b>{book.name}</b><em> · {book.detail}</em></span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="request-preview-empty-inline">
                        {worldInfoText.trim() ? '未提供世界书启用列表。' : '本轮没有命中的世界书。'}
                      </p>
                    )}
                  </div>
                </section>

                <section className="request-preview-section">
                  <div className="request-preview-section-head">
                    <h3><Brain size={14} />记忆</h3>
                    <span className="request-preview-section-meta">全局 {memoriesChars} 字 · 长期 {longMemoryChars} 字</span>
                  </div>
                  <div className="request-preview-subblock">
                    <p className="request-preview-subhead">全局记忆<em>{memoriesChars} 字</em></p>
                    <PreviewText text={memoriesText} emptyText="本轮未附带全局记忆。" threshold={420} />
                  </div>
                  <div className="request-preview-subblock">
                    <p className="request-preview-subhead">会话长期记忆摘要<em>{longMemoryChars} 字</em></p>
                    <PreviewText text={longMemoryText} emptyText="本轮未附带会话长期记忆摘要。" threshold={420} />
                  </div>
                </section>

                <section className="request-preview-section">
                  <div className="request-preview-section-head">
                    <h3><Regex size={14} />正则规则</h3>
                    <span className="request-preview-section-meta">
                      {regexRules.length ? `已启用 ${enabledRegexRules.length} / ${regexRules.length}` : '未配置'}
                    </span>
                  </div>
                  {enabledRegexRules.length ? (
                    <ul className="request-preview-chips">
                      {enabledRegexRules.map((rule, index) => (
                        <li className="request-preview-chip" key={`${rule.name}-${index}`}>
                          <Check size={11} />
                          <span>{rule.name}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="request-preview-empty-inline">
                      {regexRules.length ? `未启用任何正则规则（共 ${regexRules.length} 条）。` : '本轮未记录正则规则。'}
                    </p>
                  )}
                </section>

                <section className="request-preview-section">
                  <div className="request-preview-section-head">
                    <h3><ImageIcon size={14} />图片指令</h3>
                    <span className="request-preview-section-meta">当前：{imageMode}</span>
                  </div>
                  <dl className="request-preview-kv">
                    <div><dt>图片指令</dt><dd>{imageMode}</dd></div>
                    <div><dt>当前生图接口</dt><dd>{imageProviderSummary}</dd></div>
                    <div><dt>当前工作流</dt><dd>{imageWorkflowName || '未指定'}</dd></div>
                  </dl>
                </section>

                {hasPluginPreparedText && (
                  <section className="request-preview-section">
                    <div className="request-preview-section-head">
                      <h3><WandSparkles size={14} />插件改写后的最后用户消息</h3>
                      <span className="request-preview-section-meta">{pluginPreparedText.length.toLocaleString('zh-CN')} 字</span>
                    </div>
                    <PreviewText text={pluginPreparedText} emptyText="" threshold={420} />
                  </section>
                )}

                {hasRequestInfo && (
                  <section className="request-preview-section">
                    <div className="request-preview-section-head">
                      <h3><Info size={14} />请求信息</h3>
                    </div>
                    <dl className="request-preview-kv">
                      {sourceText && <div><dt>来源</dt><dd>{sourceText}</dd></div>}
                      {providerKindLabel && <div><dt>接口类型</dt><dd>{providerKindLabel}</dd></div>}
                      {providerBaseUrl && <div><dt>接口地址</dt><dd>{providerBaseUrl}</dd></div>}
                    </dl>
                  </section>
                )}
              </div>
            </div>
          )}
        </div>

        <footer className="persona-actions request-preview-actions">
          <button type="button" className="cancel-button" onClick={() => onClose?.()}>关闭</button>
        </footer>
      </section>
    </div>
  );
}
