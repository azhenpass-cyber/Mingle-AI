import React, { useEffect, useRef, useState } from 'react';
import { CircleAlert, Image as ImageIcon, LoaderCircle, WandSparkles, X } from 'lucide-react';
import { useModalA11y } from './modalA11y.js';

const IMAGE_SIZE_OPTIONS = [
  { value: '1024x1024', width: 1024, height: 1024, label: '1024x1024 正方形 · 1:1' },
  { value: '1024x1536', width: 1024, height: 1536, label: '1024x1536 竖幅 · 2:3' },
  { value: '1536x1024', width: 1536, height: 1024, label: '1536x1024 横幅 · 3:2' },
  { value: '1024x1792', width: 1024, height: 1792, label: '1024x1792 竖屏 · 9:16' },
  { value: '1792x1024', width: 1792, height: 1024, label: '1792x1024 宽屏 · 16:9' },
];
const DEFAULT_WIDTH = 1024;
const DEFAULT_HEIGHT = 1024;

function normalizeDimension(value, fallback) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? Math.round(numeric) : fallback;
}

function normalizeDrafts(items) {
  const list = Array.isArray(items) ? items : [];
  return list.map((raw) => {
    const item = raw && typeof raw === 'object' ? raw : {};
    return {
      ...item,
      title: item.title == null ? '' : String(item.title),
      prompt: item.prompt == null ? '' : String(item.prompt),
      width: normalizeDimension(item.width, DEFAULT_WIDTH),
      height: normalizeDimension(item.height, DEFAULT_HEIGHT),
    };
  });
}

function rewriteErrorMessage(error) {
  if (error && typeof error === 'object' && error.message) return String(error.message);
  if (typeof error === 'string' && error.trim()) return error.trim();
  return '重写失败，请稍后重试。';
}

export function ImagePromptDialog({
  items = [],
  onClose,
  onConfirm,
  onRewrite,
  includeOption = true,
  defaultSkipNext = false,
  skipNextLabel = '以后直接发送，不再确认提示词',
}) {
  const [drafts, setDrafts] = useState(() => normalizeDrafts(items));
  const [skipNext, setSkipNext] = useState(() => Boolean(defaultSkipNext));
  const [rewriting, setRewriting] = useState({});
  const [rewriteErrors, setRewriteErrors] = useState({});
  const rewriteTokensRef = useRef(new Map());
  const mountedRef = useRef(true);
  const dialogRef = useRef(null);
  const firstFieldRef = useRef(null);

  // 取消/关闭按钮与背景点击在重写进行中同样可用，所以 Esc 也不因 busy 被禁用；关闭后请求结果会被 mountedRef 丢弃。
  useModalA11y({ onClose, containerRef: dialogRef, initialFocusRef: firstFieldRef });

  const itemsSignature = JSON.stringify((Array.isArray(items) ? items : []).map((item) => [item?.blockId, item?.prompt]));

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      rewriteTokensRef.current.clear();
    };
  }, []);

  useEffect(() => {
    rewriteTokensRef.current.clear();
    setDrafts(normalizeDrafts(items));
    setSkipNext(Boolean(defaultSkipNext));
    setRewriting({});
    setRewriteErrors({});
  }, [itemsSignature]);

  const canRewrite = typeof onRewrite === 'function';
  const anyRewriting = Object.values(rewriting).some(Boolean);
  const hasBlankField = drafts.some((draft) => !draft.title.trim() || !draft.prompt.trim());
  const canConfirm = drafts.length > 0 && !hasBlankField && !anyRewriting;

  function updateDraft(index, patch) {
    setDrafts((previous) => previous.map((draft, draftIndex) => (draftIndex === index ? { ...draft, ...patch } : draft)));
  }

  function updatePrompt(index, prompt) {
    updateDraft(index, { prompt });
    setRewriteErrors((previous) => {
      if (previous[index] == null) return previous;
      const next = { ...previous };
      delete next[index];
      return next;
    });
  }

  function handleSizeChange(index, value) {
    const option = IMAGE_SIZE_OPTIONS.find((candidate) => candidate.value === value);
    if (!option) return;
    updateDraft(index, { width: option.width, height: option.height });
  }

  async function handleRewrite(index) {
    if (!canRewrite) return;
    const current = drafts[index];
    if (!current) return;

    const token = Symbol('image-prompt-rewrite');
    rewriteTokensRef.current.set(index, token);
    setRewriting((previous) => ({ ...previous, [index]: true }));
    setRewriteErrors((previous) => {
      if (previous[index] == null) return previous;
      const next = { ...previous };
      delete next[index];
      return next;
    });

    try {
      const result = await onRewrite({ ...current });
      if (!mountedRef.current || rewriteTokensRef.current.get(index) !== token) return;
      const nextPrompt = typeof result === 'string'
        ? result
        : (result && typeof result === 'object' && typeof result.prompt === 'string' ? result.prompt : null);
      if (nextPrompt == null) throw new Error('AI 重写没有返回有效的提示词。');
      const trimmedPrompt = nextPrompt.trim();
      if (!trimmedPrompt) throw new Error('AI 重写返回了空提示词。');
      setDrafts((previous) => previous.map((draft, draftIndex) => (
        draftIndex === index ? { ...draft, prompt: trimmedPrompt } : draft
      )));
    } catch (error) {
      if (!mountedRef.current || rewriteTokensRef.current.get(index) !== token) return;
      setRewriteErrors((previous) => ({ ...previous, [index]: rewriteErrorMessage(error) }));
    } finally {
      if (mountedRef.current && rewriteTokensRef.current.get(index) === token) {
        rewriteTokensRef.current.delete(index);
        setRewriting((previous) => {
          if (!previous[index]) return previous;
          const next = { ...previous };
          delete next[index];
          return next;
        });
      }
    }
  }

  function handleConfirm() {
    if (!canConfirm) return;
    onConfirm?.(drafts.map((draft) => ({ ...draft })), { skipNext });
  }

  let confirmHint = '';
  if (!drafts.length) confirmHint = '没有可生成的配图';
  else if (anyRewriting) confirmHint = '请等待提示词重写完成';
  else if (hasBlankField) confirmHint = '请先填写每张图的标题和提示词';

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}>
      <section ref={dialogRef} tabIndex={-1} className="persona-dialog image-prompt-dialog" role="dialog" aria-modal="true" aria-label="确认本轮配图提示词">
        <header className="dialog-head">
          <div className="dialog-icon"><ImageIcon size={18} /></div>
          <div>
            <h2>确认本轮配图提示词</h2>
            <p>可以直接修改标题、提示词和尺寸，或让 AI 重写提示词后再生成；每张图都会实际调用生图接口。</p>
          </div>
          <button type="button" className="icon-button" onClick={() => onClose?.()} title="关闭" aria-label="关闭"><X size={18} /></button>
        </header>

        <div className="persona-form image-prompt-form">
          <div className="image-prompt-list">
            {!drafts.length && (
              <div className="image-prompt-empty">
                <ImageIcon size={20} />
                <span>本轮没有需要确认的配图提示词。</span>
              </div>
            )}
            {drafts.map((draft, index) => {
              const titleMissing = !draft.title.trim();
              const promptMissing = !draft.prompt.trim();
              const customSize = !IMAGE_SIZE_OPTIONS.some((option) => option.width === draft.width && option.height === draft.height);
              const sizeValue = customSize ? 'custom' : `${draft.width}x${draft.height}`;
              const isRewriting = Boolean(rewriting[index]);
              const rewriteError = rewriteErrors[index];
              const hasIssue = titleMissing || promptMissing || Boolean(rewriteError);

              return (
                <article
                  key={`${draft.blockId ?? 'image'}-${index}`}
                  className={`image-prompt-card${hasIssue ? ' has-issue' : ''}`}
                  aria-label={`配图 ${index + 1}`}
                >
                  <div className="image-prompt-card-head">
                    <span className="image-prompt-badge"><ImageIcon size={13} />配图 {index + 1}</span>
                    <span className="image-prompt-card-meta">{draft.width} × {draft.height}</span>
                  </div>

                  <div className="image-prompt-fields-row">
                    <label className="image-prompt-field">
                      <span>标题</span>
                      <input
                        ref={index === 0 ? firstFieldRef : undefined}
                        type="text"
                        value={draft.title}
                        onChange={(event) => updateDraft(index, { title: event.target.value })}
                        placeholder="给这张配图起个标题"
                        aria-invalid={titleMissing || undefined}
                      />
                    </label>
                    <label className="image-prompt-field">
                      <span>尺寸</span>
                      <select value={sizeValue} onChange={(event) => handleSizeChange(index, event.target.value)}>
                        {IMAGE_SIZE_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>{option.label}</option>
                        ))}
                        {customSize && <option value="custom">{draft.width}×{draft.height}（当前）</option>}
                      </select>
                    </label>
                  </div>

                  <label className="image-prompt-field">
                    <span>提示词</span>
                    <textarea
                      rows={4}
                      value={draft.prompt}
                      onChange={(event) => updatePrompt(index, event.target.value)}
                      placeholder="描述画面主体、构图、光线、色彩与风格…"
                      aria-invalid={promptMissing || undefined}
                    />
                  </label>

                  <div className="image-prompt-card-foot">
                    <span className="image-prompt-count">{draft.prompt.length} 字</span>
                    {canRewrite && (
                      <button
                        type="button"
                        className="test-button image-prompt-rewrite"
                        onClick={() => handleRewrite(index)}
                        disabled={isRewriting}
                        title={isRewriting ? '正在让 AI 重写提示词' : '让 AI 重写这条提示词'}
                      >
                        {isRewriting ? <LoaderCircle className="spin" size={13} /> : <WandSparkles size={13} />}
                        {isRewriting ? '重写中…' : 'AI 重写提示词'}
                      </button>
                    )}
                  </div>

                  {(titleMissing || promptMissing) && (
                    <div className="image-prompt-validation" role="status">
                      {titleMissing && <span><CircleAlert size={12} />标题不能为空。</span>}
                      {promptMissing && <span><CircleAlert size={12} />提示词不能为空。</span>}
                    </div>
                  )}
                  {rewriteError && (
                    <div className="image-prompt-error" role="alert">
                      <CircleAlert size={12} />
                      <span>{rewriteError}</span>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </div>

        <footer className="persona-actions image-prompt-actions">
          {includeOption && (
            <label className="image-prompt-skip">
              <input type="checkbox" checked={skipNext} onChange={(event) => setSkipNext(event.target.checked)} />
              <span>{skipNextLabel}</span>
            </label>
          )}
          <div className="image-prompt-actions-buttons">
            <button type="button" className="cancel-button" onClick={() => onClose?.()}>取消</button>
            <button type="button" className="save-button" onClick={handleConfirm} disabled={!canConfirm} title={confirmHint || undefined}>
              确认并生成 {drafts.length} 张图
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
