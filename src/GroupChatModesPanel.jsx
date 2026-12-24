import React, { useEffect, useId, useState } from 'react';
import {
  DEFAULT_MODE_SETTINGS,
  MODE_LIMITS,
  REPLY_MODE_OPTIONS,
  effectiveBotTurnLimit,
  getBurstStatusText,
  getModeSummaryText,
  isDefaultModeSettings,
  normalizeModeSettings,
  updateModeSettings,
} from './groupModes.js';
import './groupChatModes.css';

/**
 * G06 独立面板：回复模式、AI 互聊开关/上限、上下文/字数，以及“停止本轮”。
 *
 * 这是一个受控组件，可挂在 G05 的群设置面板或顶部模式区，不改任何共享文件。
 * 为了让群设置更简洁，支持 part 把内容拆到「互动 / 高级」两个页签：
 * - part="all"（默认）：全部内容，兼容旧调用；
 * - part="interaction"：只显示回复模式与 AI 互聊；
 * - part="advanced"：只显示连续上限、上下文条数、单条字数与恢复默认。
 *
 * props：
 * - settings：群的 settings（建议传整份，其他设置会被保留），缺省用默认值展示；
 * - onChange(nextSettings, patch)：修改时回调。nextSettings 是归一后的完整群设置，
 *   patch 是本次改动的字段（如 { replyMode: 'mention' }）；不传则只读；
 * - onStop()：点击“停止本轮”的回调；不传时按钮保持禁用；
 * - running：本轮 AI 讨论是否进行中（决定“停止本轮”是否出现与可用）；
 * - stopping：用户已点停止但执行器还在收尾；
 * - activeSpeakerName：当前正在输入的成员名（用于“X 正在输入…”）；
 * - remainingTurns：本轮剩余可发言数，可空；
 * - disabled：整体禁用；
 * - className：附加类名；
 * - title：标题；默认按 part 显示“回复模式与 AI 互聊”或“高级设置”；
 * - part：'all' | 'interaction' | 'advanced'，默认 'all'。
 */
export default function GroupChatModesPanel({
  settings = {},
  onChange,
  onStop,
  running = false,
  stopping = false,
  activeSpeakerName = '',
  remainingTurns = null,
  disabled = false,
  className = '',
  title = '',
  part = 'all',
} = {}) {
  const uid = useId().replace(/[^0-9A-Za-z_-]/g, '');
  const normalized = normalizeModeSettings(settings);
  const editable = disabled !== true && typeof onChange === 'function';
  const summary = getModeSummaryText(normalized);
  const effectiveLimit = effectiveBotTurnLimit(normalized);
  const statusText = getBurstStatusText({ running, stopping, activeSpeakerName, remainingTurns });
  const defaultsActive = isDefaultModeSettings(normalized);
  const showInteraction = part !== 'advanced';
  const showAdvanced = part !== 'interaction';
  const heading = title || (part === 'advanced' ? '高级设置' : '回复模式与 AI 互聊');
  // 停止按钮只在真正生成/收尾时出现，平时不占位置。
  const showStop = showInteraction && (running === true || stopping === true);
  const canStop = typeof onStop === 'function' && running === true && stopping !== true && disabled !== true;

  const emit = (patch) => {
    if (!editable) return;
    const next = updateModeSettings(settings, patch);
    onChange(next, patch);
  };

  const handleReset = () => {
    if (!editable) return;
    const patch = { ...DEFAULT_MODE_SETTINGS };
    onChange(updateModeSettings(settings, patch), patch);
  };

  const handleStop = () => {
    if (canStop) onStop();
  };

  return (
    <section
      className={`gcm-panel${part === 'advanced' ? ' gcm-panel-advanced' : ''}${className ? ` ${className}` : ''}`}
      aria-label={heading}
    >
      <header className="gcm-head">
        <div className="gcm-head-copy">
          <h3 className="gcm-title">{heading}</h3>
          <p className="gcm-summary">
            {showInteraction ? summary : '调整发言上限、上下文条数和单条字数；不确定就用默认值。'}
          </p>
        </div>
        {showStop ? (
          <button
            type="button"
            className={`gcm-stop${canStop ? ' is-active' : ''}`}
            onClick={handleStop}
            disabled={!canStop}
            title={canStop ? '取消当前请求，停止后续 AI 发言' : '本轮未在进行中'}
          >
            {stopping ? '正在停止…' : '停止本轮'}
          </button>
        ) : null}
      </header>

      {showInteraction && statusText ? (
        <div className="gcm-status is-running" role="status" aria-live="polite">
          <span className="gcm-dot" aria-hidden="true" />
          <span>{statusText}</span>
        </div>
      ) : null}

      {showInteraction ? (
        <>
          <fieldset className="gcm-fieldset" disabled={!editable}>
            <legend className="gcm-legend">回复模式</legend>
            <div className="gcm-modes">
              {REPLY_MODE_OPTIONS.map((option) => {
                const checked = normalized.replyMode === option.id;
                return (
                  <label key={option.id} className={`gcm-mode${checked ? ' is-active' : ''}`}>
                    <input
                      type="radio"
                      name={`gcm-reply-mode-${uid}`}
                      value={option.id}
                      checked={checked}
                      onChange={() => emit({ replyMode: option.id })}
                    />
                    <span className="gcm-mode-copy">
                      <span className="gcm-mode-name">{option.label}</span>
                      <span className="gcm-mode-desc">{option.description}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          <label className={`gcm-switch${normalized.allowBotToBot ? ' is-on' : ''}`}>
            <input
              type="checkbox"
              checked={normalized.allowBotToBot}
              disabled={!editable}
              onChange={(event) => emit({ allowBotToBot: event.target.checked })}
            />
            <span className="gcm-switch-copy">
              <span className="gcm-switch-title">
                允许 AI 互相接话
                <em className="gcm-badge" aria-hidden="true">{normalized.allowBotToBot ? '已开启' : '已关闭'}</em>
              </span>
              <span className="gcm-hint">
                关闭后，AI 只回复群主触发的这一轮，不会继续互相接话；打开后仍受高级设置里的上限约束。
              </span>
            </span>
          </label>
        </>
      ) : null}

      {showAdvanced ? (
        <>
          <div className="gcm-grid">
            <NumberField
              id={`gcm-max-consecutive-${uid}`}
              label="最大连续 AI 发言"
              hint={`默认 ${MODE_LIMITS.maxConsecutiveBotTurns.defaultValue}，范围 ${MODE_LIMITS.maxConsecutiveBotTurns.min}~${MODE_LIMITS.maxConsecutiveBotTurns.max}；达到后本轮自动结束。`}
              value={normalized.maxConsecutiveBotTurns}
              min={MODE_LIMITS.maxConsecutiveBotTurns.min}
              max={MODE_LIMITS.maxConsecutiveBotTurns.max}
              disabled={!editable}
              onCommit={(value) => emit({ maxConsecutiveBotTurns: value })}
            />
            <NumberField
              id={`gcm-max-burst-${uid}`}
              label="单轮发言总上限"
              hint={`默认 ${MODE_LIMITS.maxTurnsPerBurst.defaultValue}，范围 ${MODE_LIMITS.maxTurnsPerBurst.min}~${MODE_LIMITS.maxTurnsPerBurst.max}；与上一项取较小值为实际上限。`}
              value={normalized.maxTurnsPerBurst}
              min={MODE_LIMITS.maxTurnsPerBurst.min}
              max={MODE_LIMITS.maxTurnsPerBurst.max}
              disabled={!editable}
              onCommit={(value) => emit({ maxTurnsPerBurst: value })}
            />
            <NumberField
              id={`gcm-context-${uid}`}
              label="成员可见最近消息数"
              hint={`默认 ${MODE_LIMITS.contextMessages.defaultValue}，范围 ${MODE_LIMITS.contextMessages.min}~${MODE_LIMITS.contextMessages.max}；每位成员只看最近这么多条群消息。`}
              value={normalized.contextMessages}
              min={MODE_LIMITS.contextMessages.min}
              max={MODE_LIMITS.contextMessages.max}
              disabled={!editable}
              onCommit={(value) => emit({ contextMessages: value })}
            />
            <NumberField
              id={`gcm-max-chars-${uid}`}
              label="单条回复字数上限"
              hint={`默认 ${MODE_LIMITS.maxMessageChars.defaultValue}，范围 ${MODE_LIMITS.maxMessageChars.min}~${MODE_LIMITS.maxMessageChars.max}；超出的 AI 回复会被截断。`}
              value={normalized.maxMessageChars}
              min={MODE_LIMITS.maxMessageChars.min}
              max={MODE_LIMITS.maxMessageChars.max}
              disabled={!editable}
              onCommit={(value) => emit({ maxMessageChars: value })}
            />
          </div>

          <p className="gcm-footnote">
            实际每轮最多 <b>{effectiveLimit}</b> 条 AI 发言（取“最大连续 AI 发言”和“单轮发言总上限”的较小值）。
          </p>

          <footer className="gcm-footer">
            <button
              type="button"
              className="gcm-reset"
              onClick={handleReset}
              disabled={!editable || defaultsActive}
            >
              恢复默认
            </button>
            {!editable && <span className="gcm-readonly">当前为只读展示</span>}
          </footer>
        </>
      ) : null}
    </section>
  );
}

function NumberField({ id, label, hint, value, min, max, disabled, onCommit }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const commit = (raw, clampOnBlur) => {
    if (typeof raw !== 'string' || !raw.trim()) {
      if (clampOnBlur) setDraft(String(value));
      return;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      if (clampOnBlur) setDraft(String(value));
      return;
    }
    let next = Math.round(parsed);
    if (clampOnBlur) next = Math.min(max, Math.max(min, next));
    // 输入过程中超出范围先不提交；失焦/回车时再夹紧到边界。
    if (!clampOnBlur && (next < min || next > max)) return;
    if (next !== value) onCommit(next);
    if (clampOnBlur) setDraft(String(next));
  };

  const hintId = `${id}-hint`;
  return (
    <div className="gcm-field">
      <label className="gcm-label" htmlFor={id}>{label}</label>
      <input
        id={id}
        className="gcm-input"
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={1}
        value={draft}
        disabled={disabled}
        aria-describedby={hintId}
        onChange={(event) => {
          const raw = event.target.value;
          setDraft(raw);
          commit(raw, false);
        }}
        onBlur={() => commit(draft, true)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit(draft, true);
          }
        }}
        onWheel={(event) => event.currentTarget.blur()}
      />
      <span className="gcm-hint" id={hintId}>{hint}</span>
    </div>
  );
}
