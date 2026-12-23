import React, { useRef, useState } from 'react';
import { Info, ListChecks, Save, X } from 'lucide-react';
import { useModalA11y } from './modalA11y.js';

const MAX_QUICK_PROMPTS = 20;

function normalizePromptLines(text) {
  const seen = new Set();
  const lines = [];
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || seen.has(line)) continue;
    seen.add(line);
    lines.push(line);
  }
  return lines;
}

export function QuickPromptEditor({ prompts = [], onClose, onSave }) {
  const [value, setValue] = useState(() => (Array.isArray(prompts) ? prompts.join('\n') : ''));
  const dialogRef = useRef(null);
  const textareaRef = useRef(null);
  useModalA11y({ onClose, containerRef: dialogRef, initialFocusRef: textareaRef });
  const parsedLines = normalizePromptLines(value);
  const finalLines = parsedLines.slice(0, MAX_QUICK_PROMPTS);
  const overLimit = parsedLines.length > MAX_QUICK_PROMPTS;
  const remainingCount = Math.max(0, MAX_QUICK_PROMPTS - finalLines.length);

  function handleSave() {
    onSave?.(finalLines);
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}>
      <section ref={dialogRef} tabIndex={-1} className="persona-dialog quick-prompt-dialog" role="dialog" aria-modal="true" aria-label="管理快捷指令">
        <header className="dialog-head">
          <div className="dialog-icon"><ListChecks size={18} /></div>
          <div>
            <h2>管理快捷指令</h2>
            <p>每行一条，显示在输入框上方；点击填入输入框，按住 Alt 点击直接发送。</p>
          </div>
          <button type="button" className="icon-button" onClick={() => onClose?.()} title="关闭" aria-label="关闭"><X size={18} /></button>
        </header>

        <div className="persona-form quick-prompt-form">
          <label className="quick-prompt-field">
            <span className="quick-prompt-field-head">
              <span>快捷指令（每行一条）</span>
              <span className={`quick-prompt-count${overLimit ? ' is-over' : ''}`} aria-live="polite">
                {overLimit ? `${parsedLines.length} 条，仅保留前 ${MAX_QUICK_PROMPTS} 条` : `将保存 ${finalLines.length} / ${MAX_QUICK_PROMPTS} 条`}
                {remainingCount === 0 && !overLimit ? '（已满）' : ''}
              </span>
            </span>
            <textarea
              ref={textareaRef}
              rows={8}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              placeholder={'例如：\n继续推进剧情\n回顾一下前情\n切换到一个新场景'}
              spellCheck={false}
              aria-describedby="quick-prompt-tip"
            />
          </label>

          {overLimit && (
            <p className="quick-prompt-warning" role="status">
              当前填写了 {parsedLines.length} 条，保存时只保留前 {MAX_QUICK_PROMPTS} 条。
            </p>
          )}

          <div className="quick-prompt-tip" id="quick-prompt-tip">
            <Info size={14} />
            <p>最多保存 {MAX_QUICK_PROMPTS} 条，自动忽略空行、去除首尾空格并合并重复项。保存后点击快捷指令填入输入框，按住 Alt 点击可直接发送。</p>
          </div>
        </div>

        <footer className="persona-actions quick-prompt-actions">
          <button type="button" className="cancel-button" onClick={() => onClose?.()}>取消</button>
          <button type="button" className="save-button" onClick={handleSave}>
            <Save size={13} />
            保存快捷指令
          </button>
        </footer>
      </section>
    </div>
  );
}
