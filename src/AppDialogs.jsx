import React, { useRef } from 'react';
import { Bot, Check, CircleHelp, Download, LoaderCircle, Pencil, Sparkles, WandSparkles, X } from 'lucide-react';
import { useModalA11y } from './modalA11y.js';
import { CharacterStartScreen } from './CharacterStartScreen.jsx';
import { resolveMacros } from './characters.js';

/**
 * App.jsx 的内联弹窗/浮层（T8）：导出对话、选择角色卡、选择开场白、AI 局部改写、
 * 使用反馈/报错导出，以及划词工具栏。
 *
 * 组件只负责展示与交互；状态、打开/关闭与业务动作仍由 App.jsx 持有。
 * 所有弹窗都由 App.jsx 条件渲染（挂载即打开）。
 *
 * Esc 约定：这 5 个弹窗的 Esc 仍由 App.jsx 的全局 Esc 分支统一处理（含
 * rewriteDialog.busy / feedbackExporting 守卫），因此这里一律传
 * closeOnEscape: false，避免同一次 Esc 触发两次关闭；useModalA11y 只负责
 * 初始焦点、Tab 焦点循环与关闭后恢复焦点。
 */

/** 导出对话弹窗。 */
export function ExportDialog({ targetTitle = '', onClose, onExport }) {
  const dialogRef = useRef(null);
  const firstOptionRef = useRef(null);
  useModalA11y({ onClose, containerRef: dialogRef, initialFocusRef: firstOptionRef, closeOnEscape: false });

  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}>
    <section ref={dialogRef} tabIndex={-1} className="persona-dialog export-dialog" role="dialog" aria-modal="true" aria-label="导出对话">
      <header className="dialog-head">
        <div className="dialog-icon"><Download size={18} /></div>
        <div><h2>导出对话</h2><p>{targetTitle ? `「${targetTitle}」— ` : ''}选择导出格式，保存到本机任意位置，不会切换当前会话。</p></div>
        <button type="button" className="icon-button" aria-label="关闭" onClick={() => onClose?.()} title="关闭"><X size={18} /></button>
      </header>
      <div className="export-options">
        <button ref={firstOptionRef} onClick={() => onExport?.('md')}><b>Markdown (.md)</b><span>保留标题与段落，适合归档和再编辑</span></button>
        <button onClick={() => onExport?.('txt')}><b>纯文本 (.txt)</b><span>最简单的对话记录</span></button>
        <button onClick={() => onExport?.('json')}><b>JSON (.json)</b><span>包含全部版本与元数据，便于备份迁移</span></button>
      </div>
    </section>
  </div>;
}

/** 选择角色卡弹窗（内部复用 CharacterStartScreen）。 */
export function CharacterPickerDialog({
  personas = [],
  hasChatProvider = true,
  onClose,
  onPick,
  onCreate,
  onImport,
  onManage,
  onConfigureApi,
}) {
  const dialogRef = useRef(null);
  useModalA11y({ onClose, containerRef: dialogRef, closeOnEscape: false });

  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}>
    <section ref={dialogRef} tabIndex={-1} className="persona-dialog character-picker-dialog" role="dialog" aria-modal="true" aria-label="选择角色卡">
      <button type="button" className="icon-button character-picker-close" title="关闭" aria-label="关闭" onClick={() => onClose?.()}><X size={18} /></button>
      <CharacterStartScreen
        personas={personas}
        onPick={onPick}
        onCreate={onCreate}
        onImport={onImport}
        onManage={onManage}
        hasChatProvider={hasChatProvider}
        onConfigureApi={onConfigureApi}
      />
    </section>
  </div>;
}

/** 选择开场白弹窗。persona 即 App 中的 greetingPicker 对象。 */
export function GreetingDialog({ persona, userName = '你', onClose, onPick }) {
  const dialogRef = useRef(null);
  const firstGreetingRef = useRef(null);
  const greetings = Array.isArray(persona?.greetings) ? persona.greetings : [];
  useModalA11y({ onClose, containerRef: dialogRef, initialFocusRef: firstGreetingRef, closeOnEscape: false });

  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}>
    <section ref={dialogRef} tabIndex={-1} className="persona-dialog greeting-dialog" role="dialog" aria-modal="true" aria-label="选择开场白">
      <header className="dialog-head"><div className="dialog-icon"><Bot size={18} /></div><div><h2>选择开场白</h2><p>{persona?.name} 有 {greetings.length} 条开场白，选择这次对话从哪条开始。</p></div><button type="button" className="icon-button" aria-label="关闭" onClick={() => onClose?.()} title="关闭"><X size={18} /></button></header>
      <div className="greeting-list">
        {greetings.map((text, index) => <button key={index} ref={index === 0 ? firstGreetingRef : undefined} type="button" className="greeting-option" onClick={() => onPick?.(persona?.id, index)}>
          <b>开场白 {index + 1}</b>
          <span>{resolveMacros(text, persona?.name || '角色', userName)}</span>
        </button>)}
      </div>
      <footer className="persona-actions"><button type="button" className="cancel-button" onClick={() => onClose?.()}>取消</button></footer>
    </section>
  </div>;
}

/** AI 局部改写弹窗。dialog 即 App 中的 rewriteDialog 状态对象。 */
export function RewriteDialog({ dialog, onClose, onUpdate, onRun, onApply }) {
  const { original = '', action = 'expand', instruction = '', result = '', error = '', busy = false } = dialog || {};
  const dialogRef = useRef(null);
  const actionRef = useRef(null);
  // Esc 由 App.jsx 全局分支处理（busy 时不关闭）；这里关闭自身 Esc，避免重复触发。
  useModalA11y({ onClose, containerRef: dialogRef, initialFocusRef: actionRef, closeOnEscape: false, busy });

  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose?.(); }}>
    <section ref={dialogRef} tabIndex={-1} className="persona-dialog rewrite-dialog" role="dialog" aria-modal="true" aria-label="AI 局部改写">
      <header className="dialog-head">
        <div className="dialog-icon"><Pencil size={18} /></div>
        <div><h2>AI 局部改写</h2><p>只改写你选中的这一段文字，不会重新生成整轮回复。</p></div>
        <button type="button" className="icon-button" title="关闭" aria-label="关闭" disabled={busy} onClick={() => onClose?.()}><X size={18} /></button>
      </header>
      <div className="persona-form">
        <label>选中的原文
          <pre className="rewrite-original">{original}</pre>
        </label>
        <label>改写方式
          <select ref={actionRef} value={action} disabled={busy} onChange={(event) => {
            const nextAction = event.target.value;
            const labels = { expand: '扩写得更详细', shorten: '精简压缩', polish: '润色文笔', tone: '改得更口语自然', rewrite: '重新改写这一段' };
            onUpdate?.({ action: nextAction, instruction: labels[nextAction] || instruction });
          }}>
            <option value="expand">扩写得更详细</option>
            <option value="shorten">精简压缩</option>
            <option value="polish">润色文笔</option>
            <option value="tone">改得更口语自然</option>
            <option value="rewrite">重新改写这一段</option>
          </select>
        </label>
        <label>补充要求（可选）
          <input value={instruction} disabled={busy} onChange={(event) => onUpdate?.({ instruction: event.target.value })} placeholder="例如：更克制一点、少用形容词、保留对话……" />
        </label>
        {error && <div className="form-error">{error}</div>}
        {result && <label>改写结果（可以直接再修改）
          <textarea className="rewrite-result-text" rows={Math.min(10, Math.max(4, Math.ceil(result.length / 60)))} value={result} disabled={busy} onChange={(event) => onUpdate?.({ result: event.target.value })} />
        </label>}
      </div>
      <footer className="persona-actions">
        <button type="button" className="cancel-button" disabled={busy} onClick={() => onClose?.()}>取消</button>
        <button type="button" className="test-button" disabled={busy || !original.trim()} onClick={onRun}>
          {busy ? <LoaderCircle className="spin" size={14} /> : <WandSparkles size={14} />}{busy ? 'AI 改写中…' : result ? '再改写一次' : '让 AI 改写'}
        </button>
        <button type="button" className="save-button" disabled={busy || !result} onClick={onApply}><Check size={14} />替换原文</button>
      </footer>
    </section>
  </div>;
}

/** 使用反馈 / 报错导出弹窗。 */
export function FeedbackDialog({
  category,
  text,
  includeSession = false,
  includeScreenshot = false,
  exporting = false,
  onCategoryChange,
  onTextChange,
  onIncludeSessionChange,
  onIncludeScreenshotChange,
  onClose,
  onExport,
}) {
  const dialogRef = useRef(null);
  const textRef = useRef(null);
  // Esc 由 App.jsx 全局分支处理（exporting 时不关闭）；这里关闭自身 Esc，避免重复触发。
  useModalA11y({ onClose, containerRef: dialogRef, initialFocusRef: textRef, closeOnEscape: false, busy: exporting });

  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !exporting) onClose?.(); }}>
    <section ref={dialogRef} tabIndex={-1} className="persona-dialog feedback-dialog" role="dialog" aria-modal="true" aria-label="使用反馈与报错导出">
      <header className="dialog-head">
        <div className="dialog-icon"><CircleHelp size={18} /></div>
        <div><h2>使用反馈 / 报错导出</h2><p>遇到报错、显示异常或操作不顺手，填写后一键导出 ZIP 发给开发者分析。默认不包含当前对话文本与界面截图，可在下方按需勾选。</p></div>
        <button type="button" className="icon-button" aria-label="关闭" onClick={() => { if (!exporting) onClose?.(); }} title="关闭"><X size={18} /></button>
      </header>
      <div className="persona-form">
        <label>问题类型
          <select value={category} onChange={(event) => onCategoryChange?.(event.target.value)}>
            <option value="报错/崩溃">报错 / 崩溃</option>
            <option value="功能异常">功能异常</option>
            <option value="显示问题">显示问题</option>
            <option value="使用不方便">使用不方便</option>
            <option value="功能建议">功能建议</option>
            <option value="其他">其他</option>
          </select>
        </label>
        <label>发生了什么 / 哪里不方便
          <textarea ref={textRef} rows={6} value={text} onChange={(event) => onTextChange?.(event.target.value)} placeholder="例如：点了“编辑并重发”后看不到按钮；或者：希望某个操作更顺手。尽量写清你当时在做什么、期望是什么、实际发生了什么。" />
        </label>
        <div className="feedback-options">
          <label className="st-check"><input type="checkbox" checked={includeSession} onChange={(event) => onIncludeSessionChange?.(event.target.checked)} />包含当前对话文本与报错信息（默认不包含；不含图片文件内容）</label>
          <label className="st-check"><input type="checkbox" checked={includeScreenshot} onChange={(event) => onIncludeScreenshotChange?.(event.target.checked)} />包含当前界面截图（screenshot.png，默认不包含）</label>
        </div>
        <div className="feedback-note">
          默认只附带：版本/系统信息、客户端报错日志、插件错误、接口配置（仅名称/地址/模型/路径，<b>不含 API 密钥、请求头值</b>）、会话统计和最近报错消息。只有勾选后才会附带当前对话文本与界面截图。导出后可把 ZIP 文件直接发给开发者分析。
        </div>
      </div>
      <footer className="persona-actions">
        <button type="button" className="cancel-button" disabled={exporting} onClick={() => onClose?.()}>取消</button>
        <button type="button" className="save-button" disabled={exporting} onClick={onExport}><Download size={15} />{exporting ? '正在导出…' : '导出反馈 ZIP'}</button>
      </footer>
    </section>
  </div>;
}

/** 消息划词后的 AI 局部改写工具栏（非模态，不接管 Esc/焦点）。 */
export function SelectionToolbar({ x, y, onAction }) {
  return <div className="selection-toolbar" style={{ left: x, top: y }} onMouseDown={(event) => event.preventDefault()}>
    <span className="selection-toolbar-title"><Sparkles size={12} />AI 局部改写</span>
    <button type="button" onMouseDown={(event) => { event.preventDefault(); onAction?.('expand'); }}>扩写</button>
    <button type="button" onMouseDown={(event) => { event.preventDefault(); onAction?.('shorten'); }}>缩写</button>
    <button type="button" onMouseDown={(event) => { event.preventDefault(); onAction?.('polish'); }}>润色</button>
    <button type="button" onMouseDown={(event) => { event.preventDefault(); onAction?.('tone'); }}>更口语</button>
    <button type="button" onMouseDown={(event) => { event.preventDefault(); onAction?.('rewrite'); }}>重写</button>
  </div>;
}
