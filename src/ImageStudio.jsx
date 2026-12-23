import React, { lazy, Suspense, useState } from 'react';
import {
  Archive, Check, ChevronDown, Copy, Download, Image as ImageIcon, Layers, Pencil, RefreshCw, Save,
  SlidersHorizontal, Sparkles, Trash2, Upload, WandSparkles, X,
} from 'lucide-react';
import { SmoothImage } from './SmoothImage.jsx';
import { CLOUD_IMAGE_SIZE_KEYS, IMAGE_SIZE_LABELS, imageSrc } from './imageModel.js';
import {
  IMAGE_SIZE_PRESETS, QUALITY_PRESETS, formatMegapixels, seedForMode, snapImageDimension, validateImageSize,
} from './imageOptions.js';
import { sortImagePresets } from './imagePresets.js';
import { workflowSupportsReference } from './workflows.js';
import { kindLabels, timeLabel } from './appCore.js';
import { confirmDialog } from './confirm.js';
import './imageStudio.css';

// 与 App.jsx 相同的懒加载方式；提示词工具只在图片工作室渲染到时才加载。
const ImagePromptTools = lazy(() => import('./ImagePromptTools.jsx').then((module) => ({ default: module.ImagePromptTools })));

/**
 * ImageStudio —— 图片工作室（从 App.jsx 的 renderImageStudio 原样提取）
 *
 * 纯受控视图：不读写 window.mingle、不持有业务状态、不调用任何 App 内部函数。
 * 状态、派生值和全部回调都由 App 通过 props 传入；组件内只保留原 renderImageStudio
 * 的局部计算（activeTaskCount / studioWorkflow / sizeValidation / sortedPresets 等）。
 * class、文案、事件绑定与可访问性属性与原实现保持一致。
 *
 * ── Props 清单（全部必填；按用途分组）──────────────────────────────
 * 【数据与派生】
 *   state                    App 全局 state；读取 imageTasks / images / workflows / imagePresets，
 *                            以及 settings 下的 userName、recentPrompts、promptSnippets、
 *                            defaultImageSize、imageStudioKeepSize、lastImageSeed、recentImagePresets。
 *   setState                 App 的 setState（函数式更新）；仅用于更新 settings.recentPrompts、
 *                            settings.promptSnippets、settings.imageStudioKeepSize。
 *   activeImageProvider      当前生图接口（App: resolveImageProvider(state)）。
 *   activeWorkflow           当前 ComfyUI 工作流（App: state.workflows.find(...)），非 ComfyUI 为 null。
 *   persona                  当前角色；仅读取 persona.name。
 *
 * 【画面描述 / 负面提示词】
 *   prompt, setPrompt        画面描述输入值与其 setter。
 *   negative, setNegative    排除内容输入值与其 setter。
 *
 * 【尺寸】
 *   studioWidth, studioHeight              已吸附的宽高数值。
 *   studioWidthInput, studioHeightInput    宽高输入框文本值。
 *   sizeLock                               是否锁定宽高比。
 *   selectStudioSizePreset(value)          尺寸下拉切换（含 workflow-default / 标准尺寸 / custom）。
 *   changeStudioWidth(value)               宽度输入 onChange。
 *   changeStudioHeight(value)              高度输入 onChange。
 *   syncStudioSizeInputs()                 宽高输入 onBlur 同步。
 *   toggleSizeLock()                       锁定/解锁比例。
 *
 * 【画质与生图参数】
 *   studioQuality, selectStudioQuality(qualityId)
 *   studioSteps, setStudioSteps
 *   studioCfg, setStudioCfg
 *   studioSampler, setStudioSampler
 *   studioScheduler, setStudioScheduler
 *   studioSeedMode, setStudioSeedMode
 *   studioSeed, setStudioSeed
 *   studioDenoise, setStudioDenoise
 *   studioLoras, updateStudioLora(index, patch)
 *
 * 【数量、生图方案与高级参数区】
 *   studioCount, setStudioCount
 *   studioPresetId, setStudioPresetId
 *   applyImagePresetToStudio(preset)       方案下拉选中后应用方案。
 *   setPresetDialogOpen, setPresetDialogEditingId   打开/编辑生图方案弹窗（弹窗本体仍由 App 渲染）。
 *   studioAdvancedOpen, handleStudioAdvancedToggle(open)   <details> 展开状态与持久化。
 *
 * 【参考图】
 *   studioReferenceImage, studioReferenceName
 *   readStudioReferenceFile(event)          参考图 <input type="file"> onChange。
 *   clearStudioReference()                  移除参考图。
 *
 * 【提示词工具】
 *   studioPromptRewriting                    AI 改写是否进行中（传给 ImagePromptTools.aiBusy）。
 *   transformStudioPrompt(actionId)          传给 ImagePromptTools.onAiTransform。
 *
 * 【生成、导航与方案动作】
 *   enqueueImage(force)                     加入生成队列；force=true 为重画。
 *   openSettings(section)                   打开设置/嵌入页（顶栏接口按钮、载入任务等）。
 *   goView(next)                            跳转视图（如工作流中心）。
 *   selectStudioWorkflow(nextId)            工作流下拉切换。
 *   resetStudioToWorkflowDefaults()         恢复工作流默认。
 *   setChatDefaultFromStudio()              设为聊天配图默认。
 *
 * 【任务队列】
 *   taskEditId, taskEditPrompt, setTaskEditPrompt
 *   cancelAllImageTasks(), retryFailedImageTasks(), clearFinishedTasks()
 *   retryTask(task), cancelTask(task)
 *   beginTaskEdit(task), saveTaskEdit(task), cancelTaskEdit()
 *   duplicateTask(task), loadTaskIntoStudio(task)
 *
 * 【最近创作】
 *   clearImageHistory()
 *   setImageDetail(image)                   点击图片卡片打开大图（弹窗本体仍由 App 渲染）。
 *   saveImageFile(image), deleteImage(image)
 *
 * ── 不在 props 中、由本文件自行处理的依赖 ─────────────────────────
 *   - 图标：lucide-react（Archive / Check / ChevronDown / Copy / Download / ImageIcon / Layers /
 *     Pencil / RefreshCw / Save / SlidersHorizontal / Sparkles / Trash2 / Upload / WandSparkles / X）。
 *   - 组件：SmoothImage（./SmoothImage.jsx）、lazy 的 ImagePromptTools（./ImagePromptTools.jsx）。
 *   - 纯模块：IMAGE_SIZE_PRESETS / QUALITY_PRESETS / formatMegapixels / seedForMode /
 *     snapImageDimension / validateImageSize（./imageOptions.js）；CLOUD_IMAGE_SIZE_KEYS /
 *     IMAGE_SIZE_LABELS / imageSrc（./imageModel.js）；sortImagePresets（./imagePresets.js）；
 *     workflowSupportsReference（./workflows.js）；kindLabels / timeLabel（./appCore.js，
 *     原为 App.jsx 内常量/纯函数，已由 appCore 拆分导出）。
 *   - 样式：./imageStudio.css；ImagePromptTools 自行引入 imagePromptTools.css；
 *     其余主题/布局样式仍由 main.jsx 全局引入。
 *
 * 注意：ImagePresetDialog、ImageDetailModal 等弹窗不在本组件内渲染，仍由 App 负责；
 * 本组件只通过 setPresetDialogOpen / setPresetDialogEditingId / setImageDetail 触发打开。
 */
export function ImageStudio({
  // 数据与派生
  state,
  setState,
  activeImageProvider,
  activeWorkflow,
  persona,

  // 画面描述 / 负面提示词
  prompt,
  setPrompt,
  negative,
  setNegative,

  // 尺寸
  studioWidth,
  studioHeight,
  studioWidthInput,
  studioHeightInput,
  sizeLock,
  selectStudioSizePreset,
  changeStudioWidth,
  changeStudioHeight,
  syncStudioSizeInputs,
  toggleSizeLock,

  // 画质与生图参数
  studioQuality,
  selectStudioQuality,
  studioSteps,
  setStudioSteps,
  studioCfg,
  setStudioCfg,
  studioSampler,
  setStudioSampler,
  studioScheduler,
  setStudioScheduler,
  studioSeedMode,
  setStudioSeedMode,
  studioSeed,
  setStudioSeed,
  studioDenoise,
  setStudioDenoise,
  studioLoras,
  updateStudioLora,

  // 数量、生图方案与高级参数区
  studioCount,
  setStudioCount,
  studioPresetId,
  setStudioPresetId,
  applyImagePresetToStudio,
  setPresetDialogOpen,
  setPresetDialogEditingId,
  studioAdvancedOpen,
  handleStudioAdvancedToggle,

  // 参考图
  studioReferenceImage,
  studioReferenceName,
  readStudioReferenceFile,
  clearStudioReference,

  // 提示词工具
  studioPromptRewriting,
  transformStudioPrompt,

  // 生成、导航与方案动作
  enqueueImage,
  openSettings,
  goView,
  selectStudioWorkflow,
  resetStudioToWorkflowDefaults,
  setChatDefaultFromStudio,

  // 任务队列
  taskEditId,
  taskEditPrompt,
  setTaskEditPrompt,
  cancelAllImageTasks,
  retryFailedImageTasks,
  clearFinishedTasks,
  retryTask,
  cancelTask,
  beginTaskEdit,
  saveTaskEdit,
  cancelTaskEdit,
  duplicateTask,
  loadTaskIntoStudio,

  // 最近创作
  clearImageHistory,
  setImageDetail,
  saveImageFile,
  deleteImage,
}) {
  const [finishedExpanded, setFinishedExpanded] = useState(false);
  const activeTaskCount = state.imageTasks.filter((task) => task.status === 'queued' || task.status === 'running').length;
  const failedTaskCount = state.imageTasks.filter((task) => task.status === 'error').length;
  const doneTaskCount = state.imageTasks.filter((task) => task.status === 'done').length;
  const cancelledTaskCount = state.imageTasks.filter((task) => task.status === 'cancelled').length;
  const finishedSummary = [doneTaskCount ? `已完成 ${doneTaskCount}` : '', cancelledTaskCount ? `已取消 ${cancelledTaskCount}` : ''].filter(Boolean).join(' · ');
  // 队列默认只显示排队/生成中/失败；已完成与已取消折叠为摘要行。编辑已完成任务时保持展开，避免编辑器被隐藏。
  const activeTasks = state.imageTasks.filter((task) => task.status === 'queued' || task.status === 'running' || task.status === 'error').slice().reverse();
  const finishedTasks = state.imageTasks.filter((task) => task.status === 'done' || task.status === 'cancelled').slice().reverse();
  const editingFinishedTask = Boolean(taskEditId) && finishedTasks.some((task) => task.id === taskEditId);
  const showFinishedTasks = finishedExpanded || editingFinishedTask;
  const isComfy = activeImageProvider?.kind === 'comfyui';
  const studioWorkflow = isComfy ? activeWorkflow : null;
  const customSizeAllowed = ['comfyui', 'sd-webui', 'custom-image'].includes(activeImageProvider?.kind || '');
  const sizeValidation = validateImageSize(studioWidth, studioHeight);
  const sizeText = `${studioWidth}x${studioHeight}`;
  const workflowDefaultW = Number(studioWorkflow?.defaults?.width) || 0;
  const workflowDefaultH = Number(studioWorkflow?.defaults?.height) || 0;
  const workflowDefaultSizeText = workflowDefaultW > 0 && workflowDefaultH > 0
    ? `${snapImageDimension(workflowDefaultW)}×${snapImageDimension(workflowDefaultH)}` : '';
  const defaultMatches = workflowDefaultW > 0 && workflowDefaultH > 0
    && snapImageDimension(workflowDefaultW) === studioWidth && snapImageDimension(workflowDefaultH) === studioHeight;
  const matchingSizePreset = IMAGE_SIZE_PRESETS.find((item) => item.width === studioWidth && item.height === studioHeight) || null;
  const sizeSelectValue = customSizeAllowed
    ? (defaultMatches ? 'workflow-default' : (matchingSizePreset ? matchingSizePreset.id : 'custom'))
    : sizeText;
  const sizeGroups = [...new Set(IMAGE_SIZE_PRESETS.map((item) => item.group))];
  const standardSizeOptions = CLOUD_IMAGE_SIZE_KEYS.map((key) => ({ key, label: IMAGE_SIZE_LABELS[key] || key }));
  const sortedPresets = sortImagePresets(state.imagePresets || [], state.settings.recentImagePresets || []);
  const currentPreset = sortedPresets.find((item) => item.id === studioPresetId) || null;
  const activePresetLabel = currentPreset ? currentPreset.name : '当前工作室设置';
  const refSupportedByProvider = ['comfyui', 'sd-webui'].includes(activeImageProvider?.kind || '');
  const refNeedsMapping = activeImageProvider?.kind === 'comfyui' && activeWorkflow && !workflowSupportsReference(activeWorkflow);
  const sizeSelect = (
    <select value={sizeSelectValue} onChange={(event) => selectStudioSizePreset(event.target.value)} aria-label="输出尺寸">
      {studioWorkflow && workflowDefaultSizeText && <option value="workflow-default">工作流默认（{workflowDefaultSizeText}）</option>}
      {customSizeAllowed
        ? sizeGroups.map((group) => (
          <optgroup key={group} label={group}>
            {IMAGE_SIZE_PRESETS.filter((item) => item.group === group).map((item) => (
              <option key={item.id} value={item.id}>{item.label}</option>
            ))}
          </optgroup>
        ))
        : standardSizeOptions.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
      {customSizeAllowed && <option value="custom">自定义（{studioWidth}×{studioHeight}）</option>}
      {!customSizeAllowed && !standardSizeOptions.some((item) => item.key === sizeText) && <option value={sizeText}>自定义（{studioWidth}×{studioHeight}）</option>}
    </select>
  );
  const advancedSummary = [
    `${studioSteps || studioWorkflow?.defaults?.steps || '默认'} 步`,
    `CFG ${studioCfg || studioWorkflow?.defaults?.cfg || '默认'}`,
    studioSampler || studioWorkflow?.defaults?.sampler || '采样器默认',
    studioSeedMode === 'fixed' ? `固定 seed ${studioSeed || '—'}` : (studioSeedMode === 'last' ? '沿用上次 seed' : '随机 seed'),
  ].join(' · ');
  const referenceBlock = (
    <div className="studio-reference-box">
      <div className="field-label-row">
        <label className="field-label">参考图（图生图）<span>可选</span></label>
        {studioReferenceImage && <button type="button" className="text-action" onClick={clearStudioReference}>移除参考图</button>}
      </div>
      {refSupportedByProvider ? (
        <>
          <label className="studio-reference-upload">
            <input type="file" accept="image/png,image/jpeg,image/webp" onChange={readStudioReferenceFile} />
            <Upload size={14} />{studioReferenceImage ? '更换参考图' : '上传参考图'}
          </label>
          {studioReferenceImage && (
            <div className="studio-reference-preview">
              <img src={studioReferenceImage} alt="参考图预览" />
              <div><b>{studioReferenceName || '参考图'}</b><span>降噪强度 {studioDenoise || '0.65'}（越低越贴近原图）</span></div>
            </div>
          )}
          {refNeedsMapping && <p className="studio-warning">当前工作流未识别到参考图节点（LoadImage），请先到工作流中心把“参考图节点”映射到 LoadImage 节点。</p>}
          <p className="studio-hint">仅 ComfyUI / SD WebUI 支持参考图；上传后会以图生图方式生成，需工作流包含 LoadImage 节点。</p>
        </>
      ) : <p className="studio-hint">当前生图接口暂不支持参考图；切换到 ComfyUI 或 SD WebUI 后可使用图生图。</p>}
    </div>
  );
  const renderTaskRow = (task) => {
    const taskMeta = [
      task.chat ? '聊天配图' : '',
      task.workflowName || task.providerName,
      task.width && task.height ? `${task.width}×${task.height}` : '',
      task.steps !== null && task.steps !== undefined && task.steps !== '' ? `${task.steps}步` : '',
      task.cfg !== null && task.cfg !== undefined && task.cfg !== '' ? `CFG ${task.cfg}` : '',
      task.seed !== null && task.seed !== undefined && task.seed !== '' ? `seed ${task.seed}` : '',
      task.durationMs ? `${(task.durationMs / 1000).toFixed(1)}s` : '',
    ].filter(Boolean).join(' · ');
    const taskDetail = task.status === 'error' ? task.error
      : task.status === 'running' ? (task.progress || '生成中…')
        : (task.status === 'queued' ? (task.progress || '排队中') : taskMeta);
    return <div className={`task-row ${task.status}`} key={task.id}>
      <span className="task-status">{task.status === 'queued' ? '排队' : task.status === 'running' ? '生成中' : task.status === 'done' ? '完成' : task.status === 'cancelled' ? '已取消' : '失败'}</span>
      {taskEditId === task.id ? (
        <div className="task-edit">
          <textarea value={taskEditPrompt} onChange={(event) => setTaskEditPrompt(event.target.value)} rows={2} placeholder="修改提示词后保存并重跑" />
          <div className="task-edit-actions">
            <button type="button" className="save-button" onClick={() => saveTaskEdit(task)}><Check size={13} />保存并重跑</button>
            <button type="button" className="test-button" onClick={cancelTaskEdit}>取消</button>
          </div>
        </div>
      ) : <>
        <div className="task-main">
          <b>{task.chat ? '［聊天配图］' : ''}{task.prompt}</b>
          <small>{taskDetail}</small>
        </div>
        <div className="task-actions">
          {(task.status === 'queued' || task.status === 'running') && <button type="button" title="取消任务" onClick={() => cancelTask(task)}><X size={14} /></button>}
          {(task.status === 'error' || task.status === 'cancelled') && <button type="button" className="task-retry-button" title="重试" onClick={() => retryTask(task)}><WandSparkles size={14} /><span>重试</span></button>}
          {task.status !== 'running' && <button type="button" title="修改提示词重跑" onClick={() => beginTaskEdit(task)}><Pencil size={14} /></button>}
          {task.status !== 'running' && <button type="button" title="复制为新任务" onClick={() => duplicateTask(task)}><Copy size={14} /></button>}
          {task.status !== 'running' && <button type="button" title="载入参数到工作室" onClick={() => loadTaskIntoStudio(task)}><SlidersHorizontal size={14} /></button>}
        </div>
      </>}
    </div>;
  };
  // 「全部取消」：活动任务 >1 时先确认；单任务直接取消，避免重复确认。
  const handleCancelAll = async () => {
    if (activeTaskCount > 1) {
      const ok = await confirmDialog({
        title: '取消全部任务',
        message: `当前有 ${activeTaskCount} 个进行中的生图任务（排队或生成中）。\n\n确定全部取消吗？正在生成的任务会被停止，已完成和已取消的任务不受影响。`,
        confirmLabel: '全部取消',
        cancelLabel: '保留任务',
        danger: true,
      });
      if (!ok) return;
    }
    cancelAllImageTasks();
  };
  const handleClearFinished = () => {
    setFinishedExpanded(false);
    clearFinishedTasks();
  };
  const toggleFinishedTasks = () => {
    if (editingFinishedTask) return;
    setFinishedExpanded((open) => !open);
  };
  return (<main className="main-panel full-panel">
    <header className="topbar">
      <div className="crumb"><span>创作</span><span className="crumb-slash">/</span><strong>图片工作室</strong></div>
      <div className="top-actions">
        <button className="provider-select" onClick={() => openSettings('image')}><span className={`provider-dot ${activeImageProvider ? 'online' : ''}`} /><span>{activeImageProvider?.name || '选择生图接口'}</span><ChevronDown size={14} /></button>
      </div>
    </header>
    <div className="image-workspace">
      <section className="image-controls studio-image-controls">
        <div className="section-title"><div><span className="eyebrow">IMAGE STUDIO</span><h2>把想象变成画面</h2></div><span className="workspace-chip"><span className={`provider-dot ${activeImageProvider ? 'online' : ''}`} />{activeImageProvider ? kindLabels[activeImageProvider.kind] || '已连接' : '尚未连接'}</span></div>
        <div className="studio-quickbar">
          <div className="sq-item sq-workflow">
            <span>工作流</span>
            {isComfy ? <>
              <select value={activeWorkflow?.id || ''} onChange={(event) => selectStudioWorkflow(event.target.value)} aria-label="切换工作流">
                <option value="">未选择</option>
                {state.workflows.slice().sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))).map((item) => <option key={item.id} value={item.id}>{item.pinned ? '★ ' : ''}{item.name} · {item.category}</option>)}
              </select>
              <button type="button" className="icon-button" title="工作流中心" onClick={() => goView('workflows')}><Layers size={15} /></button>
            </> : <em>{activeImageProvider ? (kindLabels[activeImageProvider.kind] || activeImageProvider.name) : '未连接接口'}</em>}
          </div>
          <div className="sq-item sq-preset">
            <span>方案</span>
            <select value={currentPreset ? studioPresetId : ''} onChange={(event) => {
              const preset = sortedPresets.find((item) => item.id === event.target.value);
              if (preset) applyImagePresetToStudio(preset);
              else setStudioPresetId('');
            }} title={activePresetLabel} aria-label="生图方案">
              <option value="">当前工作室设置</option>
              {sortedPresets.map((preset) => <option key={preset.id} value={preset.id}>{preset.pinned ? '★ ' : ''}{preset.name}</option>)}
            </select>
            <button type="button" className="icon-button" title="保存 / 管理生图方案" onClick={() => { setPresetDialogEditingId(studioPresetId || ''); setPresetDialogOpen(true); }}><Save size={15} /></button>
          </div>
          <div className="sq-item sq-size"><span>尺寸</span>{sizeSelect}</div>
          <div className="sq-item sq-count"><span>数量</span><input type="number" min="1" max="50" value={studioCount} onChange={(event) => setStudioCount(Math.max(1, Math.min(50, Math.round(Number(event.target.value) || 1))))} aria-label="生成数量" title="一次加入队列的图片数量（>8 张会先确认）" /></div>
          <button type="button" className="generate-button sq-generate" disabled={!prompt.trim()} title={prompt.trim() ? '加入生成队列' : '请先填写画面描述'} onClick={() => enqueueImage(false)}><WandSparkles size={16} />生成{studioCount > 1 ? ` ×${studioCount}` : ''}</button>
        </div>
        <div className="field-label-row">
          <label className="field-label">画面描述</label>
          <span className="studio-label-hint">{prompt.trim().length} 字 · 支持 {'{{char}}'} / {'{{user}}'} 变量</span>
        </div>
        <textarea className="prompt-input" value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="描述主体、环境、光线、镜头与整体氛围..." rows={5} />
        <Suspense fallback={<div className="studio-tools-loading">提示词工具加载中…</div>}>
        <ImagePromptTools
          prompt={prompt}
          onPromptChange={setPrompt}
          negative={negative}
          onNegativeChange={setNegative}
          personaName={persona?.name || ''}
          userName={state.settings.userName || ''}
          recentPrompts={state.settings.recentPrompts || []}
          onUseRecent={(item) => setPrompt(typeof item === 'string' ? item : String(item?.prompt || item?.text || ''))}
          onClearRecent={() => setState((old) => ({ ...old, settings: { ...old.settings, recentPrompts: [] } }))}
          aiBusy={studioPromptRewriting}
          onAiTransform={(actionId) => transformStudioPrompt(actionId)}
          customSnippets={state.settings.promptSnippets || []}
          onSaveCustomSnippets={(next) => setState((old) => ({ ...old, settings: { ...old.settings, promptSnippets: next } }))}
        />
        </Suspense>
        {referenceBlock}
        <details className="studio-advanced" open={studioAdvancedOpen} onToggle={(event) => handleStudioAdvancedToggle(event.currentTarget.open)}>
          <summary>
            <span><SlidersHorizontal size={14} />高级参数与工作流设置</span>
            <em>{advancedSummary}</em>
          </summary>
          <div className="studio-advanced-body">
        <label className="field-label negative-label">排除内容 <span>可选</span></label>
        <textarea className="negative-input" value={negative} onChange={(event) => setNegative(event.target.value)} placeholder="不希望出现在画面中的元素" rows={2} />
        <div className="studio-size-box">
          <div className="studio-size-head">
            <label className="field-label">尺寸与画质</label>
            <span className="studio-size-meta">{studioWidth}×{studioHeight} · {formatMegapixels(studioWidth, studioHeight)}</span>
          </div>
          {customSizeAllowed ? (
            <>
              <div className="studio-size-inputs">
                <label><span>宽</span><input type="number" min="64" max="8192" step="8" value={studioWidthInput} onChange={(event) => changeStudioWidth(event.target.value)} onBlur={syncStudioSizeInputs} /></label>
                <button type="button" className={`size-lock-button ${sizeLock ? 'is-on' : ''}`} onClick={toggleSizeLock} title={sizeLock ? '已锁定宽高比例，点击解锁' : '点击锁定当前宽高比例'}>{sizeLock ? '锁定比例' : '自由比例'}</button>
                <label><span>高</span><input type="number" min="64" max="8192" step="8" value={studioHeightInput} onChange={(event) => changeStudioHeight(event.target.value)} onBlur={syncStudioSizeInputs} /></label>
                {studioWorkflow && workflowDefaultSizeText && <button type="button" className="text-action" onClick={() => selectStudioSizePreset('workflow-default')} title="恢复当前工作流的默认尺寸">工作流默认</button>}
              </div>
              {!sizeValidation.ok && <p className="studio-size-warning">{sizeValidation.warnings.join('；')}</p>}
              <p className="studio-hint">宽高自动吸附到 8 的倍数；当前为 {formatMegapixels(studioWidth, studioHeight)}。</p>
            </>
          ) : <p className="studio-hint">云端接口按画布比例生成；切换到 ComfyUI / SD WebUI 可使用自定义宽高与工作流默认尺寸。</p>}
          <div className="image-default-row">
            <span>聊天配图默认：{isComfy && activeWorkflow ? `「${activeWorkflow.name}」· ` : ''}{IMAGE_SIZE_LABELS[state.settings.defaultImageSize] || state.settings.defaultImageSize || '1024x1024'}</span>
            <button type="button" className="text-action" onClick={setChatDefaultFromStudio}>设为聊天配图默认</button>
          </div>
          <label className="studio-check-row">
            <input type="checkbox" checked={state.settings.imageStudioKeepSize === true} onChange={(event) => setState((old) => ({ ...old, settings: { ...old.settings, imageStudioKeepSize: event.target.checked } }))} />
            切换工作流时保留当前尺寸
          </label>
        </div>
        <div className="image-options">
          <label><span>质量档位</span><select value={studioQuality} onChange={(event) => selectStudioQuality(event.target.value)}>
            {QUALITY_PRESETS.map((item) => <option key={item.id} value={item.id}>{item.label}（{item.description}）</option>)}
          </select></label>
          <label><span>绘图模型</span><input value={activeImageProvider?.model || '由服务商决定'} readOnly /></label>
        </div>
            <div className="studio-param-grid">
              <label>步数<input type="number" min="1" max="200" value={studioSteps} placeholder={studioWorkflow?.defaults?.steps ? String(studioWorkflow.defaults.steps) : '默认'} onChange={(event) => setStudioSteps(event.target.value)} /></label>
              <label>CFG<input type="number" min="0" max="30" step="0.1" value={studioCfg} placeholder={studioWorkflow?.defaults?.cfg ? String(studioWorkflow.defaults.cfg) : '默认'} onChange={(event) => setStudioCfg(event.target.value)} /></label>
              <label>采样器<input list="studio-sampler-list" value={studioSampler} placeholder={studioWorkflow?.defaults?.sampler || 'euler / dpmpp_2m'} onChange={(event) => setStudioSampler(event.target.value)} /></label>
              <datalist id="studio-sampler-list"><option value="euler" /><option value="euler_ancestral" /><option value="dpmpp_2m" /><option value="dpmpp_2m_sde" /><option value="dpmpp_sde" /><option value="ddim" /><option value="heun" /><option value="lms" /></datalist>
              <label>调度器<input list="studio-scheduler-list" value={studioScheduler} placeholder={studioWorkflow?.defaults?.scheduler || 'normal / karras'} onChange={(event) => setStudioScheduler(event.target.value)} /></label>
              <datalist id="studio-scheduler-list"><option value="normal" /><option value="karras" /><option value="exponential" /><option value="sgm_uniform" /><option value="simple" /><option value="ddim_uniform" /></datalist>
              <label>种子模式<select value={studioSeedMode} onChange={(event) => setStudioSeedMode(event.target.value)}>
                <option value="random">每次随机</option>
                <option value="fixed">固定种子</option>
                <option value="last">沿用上次</option>
              </select></label>
              <label>种子<input type="number" min="0" max="4294967295" value={studioSeed} disabled={studioSeedMode !== 'fixed'} placeholder={studioSeedMode === 'last' ? (state.settings.lastImageSeed ? String(state.settings.lastImageSeed) : '暂无上次种子') : '随机'} onChange={(event) => setStudioSeed(event.target.value)} /></label>
              <label>降噪 denoise<input type="number" min="0" max="1" step="0.05" value={studioDenoise} placeholder="工作流默认（图生图常用 0.65）" onChange={(event) => setStudioDenoise(event.target.value)} /></label>
            </div>
            {studioSeedMode === 'fixed' && <div className="studio-seed-tools"><button type="button" className="text-action" onClick={() => setStudioSeed(String(seedForMode('random')))}>随机一个种子</button><span>固定种子可复现同一张图；留空时按随机处理；批量生成时后续图片会自动递增 seed。</span></div>}
            <div className="studio-loras-head"><b>LoRA</b><span>{studioLoras.length ? `${studioLoras.filter((item) => item.enabled !== false).length}/${studioLoras.length} 启用` : '无'}</span></div>
            {studioLoras.length ? (
              <div className="studio-loras">
                {studioLoras.map((lora, index) => (
                  <div className="studio-lora-row" key={`${lora.nodeId || 'lora'}-${lora.key || ''}-${index}`}>
                    <label><input type="checkbox" checked={lora.enabled !== false} onChange={(event) => updateStudioLora(index, { enabled: event.target.checked })} /><span>{lora.name || `LoRA ${index + 1}`}</span></label>
                    <input type="number" min="0" max="2" step="0.05" value={lora.weight ?? 1} onChange={(event) => updateStudioLora(index, { weight: Number(event.target.value) || 0 })} title="LoRA 权重" />
                  </div>
                ))}
              </div>
            ) : <p className="studio-hint">当前工作流未识别到 LoRA 节点，或没有默认 LoRA；可在工作流中心手动映射。</p>}
            <div className="studio-advanced-actions">
              <button type="button" className="test-button" onClick={resetStudioToWorkflowDefaults}><RefreshCw size={14} />恢复工作流默认</button>
              <button type="button" className="test-button" onClick={() => { setPresetDialogEditingId(''); setPresetDialogOpen(true); }}><Save size={14} />另存为生图方案</button>
              <button type="button" className="test-button" onClick={() => { setPresetDialogEditingId(studioPresetId || ''); setPresetDialogOpen(true); }}><SlidersHorizontal size={14} />管理方案</button>
            </div>
          </div>
        </details>
        <button className="test-button studio-redraw-button" type="button" disabled={!prompt.trim()} onClick={() => enqueueImage(true)}><RefreshCw size={14} />重画（忽略缓存，重新生成）</button>
        <div className="privacy-note"><span className="status-dot" />提示词仅发送至当前选择的生图服务商。</div>
      </section>
      <section className="gallery-area">
        {state.imageTasks.length > 0 && <div className="task-panel">
          <div className="task-head">
            <h3>任务队列 <span>{state.imageTasks.length}</span></h3>
            <div className="task-head-actions">
              {activeTaskCount > 0 && <button type="button" className="text-action danger" onClick={handleCancelAll}>全部取消</button>}
              {failedTaskCount > 0 && <button type="button" className="text-action" onClick={retryFailedImageTasks}>重试失败</button>}
              <button type="button" className="text-action" title="清理已完成、已取消与失败任务" onClick={handleClearFinished}>清理已完成</button>
            </div>
          </div>
          <div className="task-list">
            {activeTasks.map(renderTaskRow)}
            {finishedTasks.length > 0 && <>
              <button
                type="button"
                className="task-finished-toggle"
                aria-expanded={showFinishedTasks}
                aria-controls="studio-finished-tasks"
                aria-label={editingFinishedTask ? '正在编辑已完成任务，保存或取消后可收起' : `${showFinishedTasks ? '收起' : '展开'}已完成和已取消的任务（${finishedSummary}）`}
                title={editingFinishedTask ? '正在编辑已完成任务，保存或取消后可收起' : (showFinishedTasks ? '收起已完成 / 已取消任务' : '展开已完成 / 已取消任务')}
                disabled={editingFinishedTask}
                onClick={toggleFinishedTasks}
              >
                <ChevronDown size={14} aria-hidden="true" />
                <span>{finishedSummary}</span>
                <em>{showFinishedTasks ? '收起' : '展开'}</em>
              </button>
              <div className="task-finished-list" id="studio-finished-tasks" hidden={!showFinishedTasks}>
                {showFinishedTasks && finishedTasks.map(renderTaskRow)}
              </div>
            </>}
          </div>
        </div>}
        <div className="gallery-heading"><div><h3>最近创作</h3><span>{state.images.length} 张图片</span></div><button className="icon-button" title="清空历史" onClick={clearImageHistory}><Archive size={16} /></button></div>
        {state.images.length ? <div className="image-grid">{state.images.map((image) => <article key={image.id} className="image-card" onClick={() => setImageDetail(image)}>
          <SmoothImage src={imageSrc(image)} alt={image.prompt} loading="lazy" decoding="async" />
          <div className="image-card-info"><p>{image.prompt}</p><div><time>{timeLabel(image.createdAt)}{image.width && image.height ? ` · ${image.width}×${image.height}` : ''}</time><span className="image-card-actions"><button title="保存图片" onClick={(event) => { event.stopPropagation(); saveImageFile(image); }}><Download size={15} /></button><button className="danger" title="删除图片" onClick={(event) => { event.stopPropagation(); deleteImage(image); }}><Trash2 size={15} /></button></span></div></div>
        </article>)}</div> : <div className="gallery-empty"><div className="empty-art"><ImageIcon size={25} /><Sparkles size={16} /></div><b>还没有创作记录</b><span>生成的图片会保存在这个工作区。</span></div>}
      </section>
    </div>
  </main>);
}
