import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, History, LoaderCircle, Plus, Sparkles, Trash2, WandSparkles } from 'lucide-react';
import {
  AI_PROMPT_ACTIONS,
  CUSTOM_SNIPPET_LIMIT,
  PROMPT_SNIPPET_GROUPS,
  builtInPromptSnippets,
  insertPromptFragment,
  normalizePromptSnippets,
} from './imagePromptTools.js';
import './imagePromptTools.css';

const EMPTY_LIST = [];
const MAX_RECENT_PROMPTS = 10;
const DEFAULT_CATEGORY = 'style';

const BUILTIN_BY_GROUP = PROMPT_SNIPPET_GROUPS.reduce((map, group) => {
  map[group.id] = builtInPromptSnippets.filter((snippet) => snippet.group === group.label);
  return map;
}, {});

function recentDisplayText(item) {
  if (typeof item === 'string') return item.trim();
  if (item && typeof item === 'object') return String(item.prompt || item.text || '').trim();
  return '';
}

function snippetTitle(snippet) {
  return `${snippet.label} · ${snippet.text}${snippet.target === 'negative' ? '（加入负面提示词）' : ''}`;
}

/**
 * 生图提示词辅助工具：模板片段、变量、最近提示词、AI 改写与自定义片段。
 * 纯受控组件：不直接访问 window.mingle，所有写入都通过 props 回调交给 App。
 */
export function ImagePromptTools({
  prompt = '',
  onPromptChange,
  negative = '',
  onNegativeChange,
  personaName = '',
  userName = '',
  recentPrompts = EMPTY_LIST,
  onUseRecent,
  onClearRecent,
  aiBusy = false,
  onAiTransform,
  customSnippets = EMPTY_LIST,
  onSaveCustomSnippets,
  disabled = false,
}) {
  const [activeCategory, setActiveCategory] = useState(DEFAULT_CATEGORY);
  const [openPanel, setOpenPanel] = useState(null);
  const [customLabel, setCustomLabel] = useState('');
  const [customText, setCustomText] = useState('');
  const [customTarget, setCustomTarget] = useState('positive');
  const [customNotice, setCustomNotice] = useState('');

  const toolbarRef = useRef(null);
  const recentBtnRef = useRef(null);
  const aiBtnRef = useRef(null);

  const isDisabled = Boolean(disabled);
  const hasPromptChange = typeof onPromptChange === 'function';
  const hasNegativeChange = typeof onNegativeChange === 'function';
  const hasUseRecent = typeof onUseRecent === 'function';
  const hasClearRecent = typeof onClearRecent === 'function';
  const hasAiTransform = typeof onAiTransform === 'function';
  const hasSaveCustom = typeof onSaveCustomSnippets === 'function';

  const canInsertPositive = !isDisabled && hasPromptChange;
  const canInsertNegative = !isDisabled && hasNegativeChange;

  const customList = useMemo(() => normalizePromptSnippets(customSnippets), [customSnippets]);
  const isCustomFull = customList.length >= CUSTOM_SNIPPET_LIMIT;
  const canSaveCustom = !isDisabled && hasSaveCustom && !isCustomFull;

  const activeGroup = PROMPT_SNIPPET_GROUPS.find((group) => group.id === activeCategory) || PROMPT_SNIPPET_GROUPS[0];
  const isCustomCategory = activeGroup.id === 'custom';
  const groupSnippets = isCustomCategory ? EMPTY_LIST : (BUILTIN_BY_GROUP[activeGroup.id] || EMPTY_LIST);

  const recentItems = useMemo(() => {
    const source = Array.isArray(recentPrompts) ? recentPrompts : EMPTY_LIST;
    const items = [];
    for (const item of source) {
      if (items.length >= MAX_RECENT_PROMPTS) break;
      const text = recentDisplayText(item);
      if (text) items.push({ item, text, key: `${items.length}-${text}` });
    }
    return items;
  }, [recentPrompts]);

  const personaDisplayName = String(personaName ?? '').trim();
  const userDisplayName = String(userName ?? '').trim();
  const charTitle = personaDisplayName
    ? `插入 {{char}}（发送时替换为：${personaDisplayName}）`
    : '插入 {{char}} 变量（发送时替换为角色名）';
  const userTitle = userDisplayName
    ? `插入 {{user}}（发送时替换为：${userDisplayName}）`
    : '插入 {{user}} 变量（发送时替换为你的名字）';

  const aiTriggerDisabled = isDisabled || aiBusy || !hasAiTransform;
  const canOpenAi = !aiTriggerDisabled;
  let aiTriggerTitle = '用 AI 润色、缩短、扩写或重写提示词';
  if (aiBusy) aiTriggerTitle = 'AI 正在改写提示词';
  else if (!hasAiTransform) aiTriggerTitle = '当前未接入 AI 改写';
  else if (isDisabled) aiTriggerTitle = '当前不可用';

  useEffect(() => {
    if (!openPanel) return undefined;
    function handleMouseDown(event) {
      if (toolbarRef.current && !toolbarRef.current.contains(event.target)) setOpenPanel(null);
    }
    function handleKeyDown(event) {
      if (event.key !== 'Escape') return;
      const trigger = openPanel === 'recent' ? recentBtnRef.current : aiBtnRef.current;
      setOpenPanel(null);
      trigger?.focus?.();
    }
    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openPanel]);

  useEffect(() => {
    if (isDisabled) {
      setOpenPanel(null);
      return;
    }
    if (aiBusy) setOpenPanel((current) => (current === 'ai' ? null : current));
  }, [isDisabled, aiBusy]);

  function togglePanel(panel) {
    if (isDisabled) return;
    if (panel === 'ai' && !canOpenAi) return;
    setOpenPanel((current) => (current === panel ? null : panel));
  }

  function handleInsertPrompt(fragment) {
    if (!canInsertPositive) return;
    setOpenPanel(null);
    onPromptChange(insertPromptFragment(prompt, fragment));
  }

  function handleInsertNegative(fragment) {
    if (!canInsertNegative) return;
    setOpenPanel(null);
    onNegativeChange(insertPromptFragment(negative, fragment));
  }

  function handleSnippetClick(snippet) {
    if (!snippet) return;
    if (snippet.target === 'negative') handleInsertNegative(snippet.text);
    else handleInsertPrompt(snippet.text);
  }

  function handleCategoryChange(event) {
    setActiveCategory(event.target.value);
    setOpenPanel(null);
    setCustomNotice('');
  }

  function handleRecentPick(item) {
    if (isDisabled || !hasUseRecent) return;
    setOpenPanel(null);
    onUseRecent(item);
  }

  function handleClearRecent() {
    if (isDisabled || !hasClearRecent) return;
    onClearRecent();
  }

  function handleAiAction(actionId) {
    setOpenPanel(null);
    if (isDisabled || aiBusy || !hasAiTransform) return;
    onAiTransform(actionId);
  }

  function handleCustomLabelChange(event) {
    setCustomLabel(event.target.value);
    if (customNotice) setCustomNotice('');
  }

  function handleCustomTextChange(event) {
    setCustomText(event.target.value);
    if (customNotice) setCustomNotice('');
  }

  function handleCustomTargetChange(event) {
    setCustomTarget(event.target.value === 'negative' ? 'negative' : 'positive');
    if (customNotice) setCustomNotice('');
  }

  function handleAddCustomSnippet(event) {
    event.preventDefault();
    if (!canSaveCustom) return;
    const text = customText.trim();
    if (!text) return;
    const label = customLabel.trim() || text;
    const next = normalizePromptSnippets([...customList, { label, text, target: customTarget }]);
    if (next.length <= customList.length) {
      setCustomNotice('该片段已存在。');
      return;
    }
    try {
      onSaveCustomSnippets(next);
    } catch {
      setCustomNotice('保存失败，请重试。');
      return;
    }
    setCustomLabel('');
    setCustomText('');
    setCustomNotice('');
  }

  function handleRemoveCustomSnippet(id) {
    if (isDisabled || !hasSaveCustom) return;
    const next = normalizePromptSnippets(customList.filter((snippet) => snippet.id !== id));
    try {
      onSaveCustomSnippets(next);
    } catch {
      setCustomNotice('保存失败，请重试。');
      return;
    }
    setCustomNotice('');
  }

  return (
    <section className="ipt-root" aria-label="提示词辅助工具">
      <div className="ipt-toolbar" ref={toolbarRef}>
        <div className="ipt-category-wrap">
          <select
            className="ipt-category"
            value={activeGroup.id}
            onChange={handleCategoryChange}
            disabled={isDisabled}
            aria-label="片段分类"
          >
            {PROMPT_SNIPPET_GROUPS.map((group) => (
              <option key={group.id} value={group.id}>{group.label}</option>
            ))}
          </select>
          <ChevronDown className="ipt-category-chevron" size={12} aria-hidden="true" />
        </div>

        <button
          type="button"
          className="ipt-btn ipt-var-btn"
          onClick={() => handleInsertPrompt('{{char}}')}
          disabled={!canInsertPositive}
          title={charTitle}
          aria-label="插入角色变量 {{char}}"
        >
          {'{{char}}'}
        </button>
        <button
          type="button"
          className="ipt-btn ipt-var-btn"
          onClick={() => handleInsertPrompt('{{user}}')}
          disabled={!canInsertPositive}
          title={userTitle}
          aria-label="插入用户变量 {{user}}"
        >
          {'{{user}}'}
        </button>

        <button
          ref={recentBtnRef}
          type="button"
          className="ipt-btn ipt-recent-btn"
          onClick={() => togglePanel('recent')}
          disabled={isDisabled}
          aria-haspopup="dialog"
          aria-expanded={openPanel === 'recent'}
          title="最近使用过的提示词"
        >
          <History size={12} aria-hidden="true" />
          <span>最近</span>
          {recentItems.length > 0 && <span className="ipt-count">{recentItems.length}</span>}
        </button>

        {openPanel === 'recent' && (
          <div className="ipt-popover" role="dialog" aria-label="最近提示词">
            <div className="ipt-popover-head">
              <span className="ipt-popover-title">
                <History size={12} aria-hidden="true" />
                最近提示词
              </span>
              <button
                type="button"
                className="ipt-link-btn"
                onClick={handleClearRecent}
                disabled={isDisabled || !hasClearRecent || !recentItems.length}
                title="清空最近提示词"
              >
                清空最近
              </button>
            </div>
            {recentItems.length > 0 ? (
              <ul className="ipt-recent-list">
                {recentItems.map((entry) => (
                  <li key={entry.key}>
                    <button
                      type="button"
                      className="ipt-recent-item"
                      onClick={() => handleRecentPick(entry.item)}
                      disabled={isDisabled || !hasUseRecent}
                      title={entry.text}
                    >
                      <span className="ipt-recent-text">{entry.text}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="ipt-empty">暂无最近提示词</p>
            )}
          </div>
        )}

        <button
          ref={aiBtnRef}
          type="button"
          className="ipt-btn ipt-ai-btn"
          onClick={() => togglePanel('ai')}
          disabled={aiTriggerDisabled}
          aria-haspopup="menu"
          aria-expanded={openPanel === 'ai'}
          aria-busy={aiBusy || undefined}
          title={aiTriggerTitle}
        >
          {aiBusy ? (
            <>
              <LoaderCircle className="ipt-spin" size={12} aria-hidden="true" />
              <span>改写中…</span>
            </>
          ) : (
            <>
              <WandSparkles size={12} aria-hidden="true" />
              <span>AI 改写</span>
              <ChevronDown className={`ipt-chevron${openPanel === 'ai' ? ' is-open' : ''}`} size={11} aria-hidden="true" />
            </>
          )}
        </button>

        {openPanel === 'ai' && (
          <div className="ipt-popover ipt-menu" role="menu" aria-label="AI 改写方式">
            {AI_PROMPT_ACTIONS.map((action) => (
              <button
                key={action.id}
                type="button"
                role="menuitem"
                className="ipt-menu-item"
                onClick={() => handleAiAction(action.id)}
                disabled={isDisabled || aiBusy || !hasAiTransform}
              >
                <Sparkles size={12} aria-hidden="true" />
                <span>{action.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {isCustomCategory ? (
        <div className="ipt-custom">
          <div className="ipt-custom-head">
            <span className="ipt-custom-title">自定义片段</span>
            <span className="ipt-custom-count">{customList.length}/{CUSTOM_SNIPPET_LIMIT}</span>
          </div>

          {customList.length > 0 ? (
            <div className="ipt-custom-list">
              {customList.map((snippet) => (
                <span
                  key={snippet.id}
                  className={`ipt-custom-chip${snippet.target === 'negative' ? ' is-negative' : ''}`}
                >
                  <button
                    type="button"
                    className="ipt-snippet"
                    onClick={() => handleSnippetClick(snippet)}
                    disabled={snippet.target === 'negative' ? !canInsertNegative : !canInsertPositive}
                    title={snippetTitle(snippet)}
                  >
                    <span className="ipt-snippet-label">{snippet.label}</span>
                  </button>
                  <button
                    type="button"
                    className="ipt-snippet-remove"
                    onClick={() => handleRemoveCustomSnippet(snippet.id)}
                    disabled={isDisabled || !hasSaveCustom}
                    title={`删除 ${snippet.label}`}
                    aria-label={`删除自定义片段 ${snippet.label}`}
                  >
                    <Trash2 size={11} aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
          ) : (
            <p className="ipt-empty ipt-custom-empty">还没有自定义片段，可在下方添加。</p>
          )}

          <form className="ipt-custom-form" onSubmit={handleAddCustomSnippet}>
            <input
              className="ipt-input ipt-custom-text"
              type="text"
              value={customText}
              onChange={handleCustomTextChange}
              placeholder="添加片段"
              aria-label="添加片段"
              disabled={!canSaveCustom}
              autoComplete="off"
              spellCheck={false}
            />
            <input
              className="ipt-input ipt-custom-label"
              type="text"
              value={customLabel}
              onChange={handleCustomLabelChange}
              placeholder="标签（可选）"
              aria-label="自定义片段标签（可选）"
              disabled={!canSaveCustom}
              autoComplete="off"
              spellCheck={false}
            />
            <select
              className="ipt-select ipt-custom-target"
              value={customTarget}
              onChange={handleCustomTargetChange}
              aria-label="片段目标"
              disabled={!canSaveCustom}
            >
              <option value="positive">正面</option>
              <option value="negative">负面</option>
            </select>
            <button
              type="submit"
              className="ipt-btn ipt-custom-add"
              disabled={!canSaveCustom || !customText.trim()}
              title="保存自定义片段"
            >
              <Plus size={12} aria-hidden="true" />
              <span>添加</span>
            </button>
          </form>

          {isCustomFull ? (
            <p className="ipt-note ipt-note-muted" role="status">已达 {CUSTOM_SNIPPET_LIMIT} 条上限，可删除后再添加。</p>
          ) : customNotice ? (
            <p className="ipt-note" role="status">{customNotice}</p>
          ) : null}
        </div>
      ) : (
        <div className="ipt-snippets" role="group" aria-label={`${activeGroup.label}片段`}>
          {groupSnippets.length > 0 ? groupSnippets.map((snippet) => (
            <button
              key={snippet.id}
              type="button"
              className={`ipt-snippet${snippet.target === 'negative' ? ' is-negative' : ''}`}
              onClick={() => handleSnippetClick(snippet)}
              disabled={snippet.target === 'negative' ? !canInsertNegative : !canInsertPositive}
              title={snippetTitle(snippet)}
            >
              <span className="ipt-snippet-label">{snippet.label}</span>
            </button>
          )) : (
            <p className="ipt-empty">暂无片段</p>
          )}
        </div>
      )}
    </section>
  );
}
