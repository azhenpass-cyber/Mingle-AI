import React, { useEffect, useId, useMemo, useState } from 'react';
import {
  DEFAULT_MODE_SETTINGS,
  MODE_LIMITS,
  MODE_SETTING_KEYS,
  REPLY_MODE_OPTIONS,
  effectiveBotTurnLimit,
  getBurstStatusText,
  getModeSummaryText,
  isDefaultModeSettings,
  normalizeModeSettings,
  updateModeSettings,
} from './groupModes.js';
import { describeGroupImageSettings, getImageAutoFrequencyProfile, normalizeImageAutoFrequency } from './groupMedia.js';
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
 * - part：'all' | 'interaction' | 'advanced'，默认 'all'；
 * - group / members：群与成员列表，用于「角色发图与私聊」设置和批量生成头像；
 * - onGenerateAvatars(groupId, memberIds)：点击“批量生成头像”时调用；
 * - onToast({ message, type, duration })：面板内提示（无生图回调/没有缺头像成员等）。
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
  group = null,
  members = [],
  onGenerateAvatars,
  onToast,
} = {}) {
  const uid = useId().replace(/[^0-9A-Za-z_-]/g, '');
  const normalized = normalizeModeSettings(settings);
  const editable = disabled !== true && typeof onChange === 'function';
  const sourceSettings = settings && typeof settings === 'object' ? settings : {};
  const mediaSettings = {
    memberImageMode: ['auto', 'asked', 'off'].includes(sourceSettings.memberImageMode) ? sourceSettings.memberImageMode : 'auto',
    memberImageMaxPerTurn: clampSettingInt(sourceSettings.memberImageMaxPerTurn, 1, 1, 4),
    memberImageCooldownTurns: clampSettingInt(sourceSettings.memberImageCooldownTurns, 3, 0, 20),
    memberImageAutoFrequency: normalizeImageAutoFrequency(sourceSettings.memberImageAutoFrequency),
    privateChatEnabled: sourceSettings.privateChatEnabled !== false,
    whisperEnabled: sourceSettings.whisperEnabled !== false,
    momentsEnabled: sourceSettings.momentsEnabled !== false,
    memberAvatarAuto: sourceSettings.memberAvatarAuto === true,
  };
  const imagePolicySummary = describeGroupImageSettings({
    ...sourceSettings,
    memberImageMode: mediaSettings.memberImageMode,
    memberImageMaxPerTurn: mediaSettings.memberImageMaxPerTurn,
    memberImageCooldownTurns: mediaSettings.memberImageCooldownTurns,
    memberImageAutoFrequency: mediaSettings.memberImageAutoFrequency,
  });
  const lowProfile = getImageAutoFrequencyProfile('low');
  const normalProfile = getImageAutoFrequencyProfile('normal');
  const highProfile = getImageAutoFrequencyProfile('high');
  const memberList = useMemo(() => {
    if (Array.isArray(members) && members.length) return members;
    return Array.isArray(group?.members) ? group.members : [];
  }, [members, group?.members]);
  const missingAvatarIds = useMemo(
    () => memberList
      .filter((member) => member && member.enabled !== false && !member.avatar)
      .map((member) => member.id)
      .filter(Boolean),
    [memberList],
  );
  const regeneratableAvatarIds = useMemo(
    () => memberList
      .filter((member) => member && member.enabled !== false && Boolean(member.avatar))
      .map((member) => member.id)
      .filter(Boolean),
    [memberList],
  );
  const anyAvatarGenerating = useMemo(
    () => memberList.some((member) => member && member.avatarStatus === 'generating'),
    [memberList],
  );
  const [avatarBatchBusy, setAvatarBatchBusy] = useState(false);
  const [batchNote, setBatchNote] = useState('');
  const avatarBatchDisabled = disabled === true || avatarBatchBusy || anyAvatarGenerating;

  const panelNotify = (message, type = 'info') => {
    setBatchNote(String(message || ''));
    if (typeof onToast === 'function') {
      try {
        onToast({ message: String(message || ''), type, duration: 3500 });
      } catch { /* 提示回调失败不影响设置面板 */ }
    }
  };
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
    const changes = patch && typeof patch === 'object' ? patch : {};
    const modePatch = {};
    const extraPatch = {};
    for (const [key, value] of Object.entries(changes)) {
      if (MODE_SETTING_KEYS.includes(key)) modePatch[key] = value;
      else extraPatch[key] = value;
    }
    let next = { ...sourceSettings };
    if (Object.keys(modePatch).length) {
      next = { ...next, ...updateModeSettings(next, modePatch) };
    }
    if (Object.keys(extraPatch).length) {
      next = { ...next, ...extraPatch };
    }
    onChange(next, changes);
  };

  async function handleBatchAvatars() {
    if (avatarBatchDisabled) return;
    if (!group?.id) {
      panelNotify('保存群聊后，才能为成员批量生成头像。', 'info');
      return;
    }
    if (typeof onGenerateAvatars !== 'function') {
      panelNotify('当前没有接入头像生成，请先确认已配置生图接口。', 'info');
      return;
    }
    if (!missingAvatarIds.length) {
      panelNotify(memberList.length ? '所有已启用的成员都已经有头像了。' : '群里还没有可生成头像的成员。', 'info');
      return;
    }
    await runAvatarBatch(missingAvatarIds, '生成');
  }

  async function handleRegenerateAllAvatars() {
    if (avatarBatchDisabled) return;
    if (!group?.id) {
      panelNotify('保存群聊后，才能重新生成头像。', 'info');
      return;
    }
    if (typeof onGenerateAvatars !== 'function') {
      panelNotify('当前没有接入头像生成，请先确认已配置生图接口。', 'info');
      return;
    }
    if (!regeneratableAvatarIds.length) {
      panelNotify(memberList.length ? '还没有已生成头像的成员，请先批量生成头像。' : '群里还没有可重新生成头像的成员。', 'info');
      return;
    }
    await runAvatarBatch(regeneratableAvatarIds, '重新生成');
  }

  async function runAvatarBatch(ids, actionLabel) {
    setAvatarBatchBusy(true);
    setBatchNote(`正在为 ${ids.length} 位成员${actionLabel}头像…`);
    try {
      await onGenerateAvatars(group.id, ids);
      setBatchNote(`已提交 ${ids.length} 位成员的${actionLabel}头像任务。`);
    } catch (error) {
      panelNotify(`批量${actionLabel}头像失败：${error?.message || '未知错误'}`, 'error');
    } finally {
      setAvatarBatchBusy(false);
    }
  }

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

          <fieldset className="gcm-fieldset gcm-media">
            <legend className="gcm-legend">角色发图与私聊</legend>
            <div className="gcm-grid">
              <div className="gcm-field">
                <label className="gcm-label" htmlFor={`gcm-image-mode-${uid}`}>角色发图模式</label>
                <select
                  id={`gcm-image-mode-${uid}`}
                  className="gcm-input gcm-select"
                  value={mediaSettings.memberImageMode}
                  disabled={!editable}
                  onChange={(event) => emit({ memberImageMode: event.target.value })}
                >
                  <option value="off">关闭</option>
                  <option value="asked">仅被要求</option>
                  <option value="auto">允许主动</option>
                </select>
                <span className="gcm-hint">默认“允许主动”；关闭后成员不会在聊天里发图。“让 TA 发张图”按钮按明确要图处理（不受冷却限制）。</span>
              </div>
              <div className="gcm-field">
                <label className="gcm-label" htmlFor={`gcm-image-frequency-${uid}`}>主动发图频率</label>
                <select
                  id={`gcm-image-frequency-${uid}`}
                  className={`gcm-input gcm-select${mediaSettings.memberImageMode === 'auto' ? '' : ' is-muted'}`}
                  value={mediaSettings.memberImageAutoFrequency}
                  disabled={!editable || mediaSettings.memberImageMode !== 'auto'}
                  onChange={(event) => emit({ memberImageAutoFrequency: event.target.value })}
                >
                  <option value="low">少（普通 {Math.round(lowProfile.baseProbability * 100)}% / 场景 {Math.round(lowProfile.sceneProbability * 100)}%）</option>
                  <option value="normal">正常（普通 {Math.round(normalProfile.baseProbability * 100)}% / 场景 {Math.round(normalProfile.sceneProbability * 100)}%）</option>
                  <option value="high">多（普通 {Math.round(highProfile.baseProbability * 100)}% / 场景 {Math.round(highProfile.sceneProbability * 100)}%）</option>
                </select>
                <span className="gcm-hint">仅在“允许主动”时生效：普通聊天用较小概率，说到拍照/吃饭/出门等场景词用较大概率；每群主轮次最多 1 位成员主动发图。</span>
              </div>
              <NumberField
                id={`gcm-image-max-${uid}`}
                label="每次最多张数"
                hint="默认 1，范围 1~4；用户明确要图时单次回图最多生成这么多张。"
                value={mediaSettings.memberImageMaxPerTurn}
                min={1}
                max={4}
                disabled={!editable}
                onCommit={(value) => emit({ memberImageMaxPerTurn: value })}
              />
              <NumberField
                id={`gcm-image-cooldown-${uid}`}
                label="主动发图冷却轮数（群主轮次）"
                hint="默认 3，范围 0~20；两次主动发图之间至少间隔的群主发言轮数（不是 AI 发言条数）；用户明确要图不受冷却限制。"
                value={mediaSettings.memberImageCooldownTurns}
                min={0}
                max={20}
                disabled={!editable}
                onCommit={(value) => emit({ memberImageCooldownTurns: value })}
              />
            </div>
            <p className="gcm-hint gcm-image-summary" role="status">
              当前生效：{imagePolicySummary.summary}
              {imagePolicySummary.mode === 'auto' ? ` · 每群主轮次最多 1 位成员主动发图 · 冷却 ${imagePolicySummary.cooldown} 个群主轮次` : (imagePolicySummary.mode === 'asked' ? ' · 用户明确要图时才会发图' : ' · 成员不会在聊天里发图')}
            </p>

            <div className="gcm-switch-list">
              <label className={`gcm-switch${mediaSettings.privateChatEnabled ? ' is-on' : ''}`}>
                <input
                  type="checkbox"
                  checked={mediaSettings.privateChatEnabled}
                  disabled={!editable}
                  onChange={(event) => emit({ privateChatEnabled: event.target.checked })}
                />
                <span className="gcm-switch-copy">
                  <span className="gcm-switch-title">
                    成员私聊（小手机）
                    <em className="gcm-badge" aria-hidden="true">{mediaSettings.privateChatEnabled ? '已开启' : '已关闭'}</em>
                  </span>
                  <span className="gcm-hint">开启后可在成员小手机里和 TA 单独聊天；仅你与 TA 可见，不会进入群聊上下文。</span>
                </span>
              </label>
              <label className={`gcm-switch${mediaSettings.whisperEnabled ? ' is-on' : ''}`}>
                <input
                  type="checkbox"
                  checked={mediaSettings.whisperEnabled}
                  disabled={!editable}
                  onChange={(event) => emit({ whisperEnabled: event.target.checked })}
                />
                <span className="gcm-switch-copy">
                  <span className="gcm-switch-title">
                    AI 成员悄悄话（密语）
                    <em className="gcm-badge" aria-hidden="true">{mediaSettings.whisperEnabled ? '已开启' : '已关闭'}</em>
                  </span>
                  <span className="gcm-hint">允许 AI 成员之间说悄悄话；群主可在成员小手机的密语页查看，并决定是否公开到群里。</span>
                </span>
              </label>
              <label className={`gcm-switch${mediaSettings.momentsEnabled ? ' is-on' : ''}`}>
                <input
                  type="checkbox"
                  checked={mediaSettings.momentsEnabled}
                  disabled={!editable}
                  onChange={(event) => emit({ momentsEnabled: event.target.checked })}
                />
                <span className="gcm-switch-copy">
                  <span className="gcm-switch-title">
                    成员动态 / 朋友圈
                    <em className="gcm-badge" aria-hidden="true">{mediaSettings.momentsEnabled ? '已开启' : '已关闭'}</em>
                  </span>
                  <span className="gcm-hint">把成员在群里发过的图文整理成动态时间线，显示在小手机「动态」页。</span>
                </span>
              </label>
              <label className={`gcm-switch${mediaSettings.memberAvatarAuto ? ' is-on' : ''}`}>
                <input
                  type="checkbox"
                  checked={mediaSettings.memberAvatarAuto}
                  disabled={!editable}
                  onChange={(event) => emit({ memberAvatarAuto: event.target.checked })}
                />
                <span className="gcm-switch-copy">
                  <span className="gcm-switch-title">
                    新成员自动生成头像
                    <em className="gcm-badge" aria-hidden="true">{mediaSettings.memberAvatarAuto ? '已开启' : '已关闭'}</em>
                  </span>
                  <span className="gcm-hint">仅记录偏好：开启后新成员加入时可自动生成头像，仍需要可用的生图接口。</span>
                </span>
              </label>
            </div>

            {group ? (
              <div className="gcm-batch">
                <button
                  type="button"
                  className="gcm-batch-btn"
                  disabled={avatarBatchDisabled || !missingAvatarIds.length}
                  title={typeof onGenerateAvatars !== 'function' ? '当前未接入头像生成' : '为缺少头像的已启用成员批量生成头像'}
                  onClick={handleBatchAvatars}
                >
                  {avatarBatchBusy || anyAvatarGenerating
                    ? <span className="gcm-spinner" aria-hidden="true" />
                    : <span className="gcm-batch-icon" aria-hidden="true">✦</span>}
                  <span>{avatarBatchBusy || anyAvatarGenerating ? '正在生成头像…' : '批量生成头像'}</span>
                </button>
                <button
                  type="button"
                  className="gcm-batch-btn gcm-batch-btn-secondary"
                  disabled={avatarBatchDisabled || !regeneratableAvatarIds.length}
                  title={typeof onGenerateAvatars !== 'function'
                    ? '当前未接入头像生成'
                    : '重新生成已有头像的成员头像（会覆盖当前头像）'}
                  onClick={handleRegenerateAllAvatars}
                >
                  {avatarBatchBusy || anyAvatarGenerating
                    ? <span className="gcm-spinner" aria-hidden="true" />
                    : <span className="gcm-batch-icon" aria-hidden="true">↻</span>}
                  <span>重新生成全部头像</span>
                </button>
                <span className="gcm-batch-hint">
                  {anyAvatarGenerating
                    ? '有成员的头像正在生成中，请稍候…'
                    : (!memberList.length
                      ? '群里还没有成员。'
                      : (missingAvatarIds.length
                        ? `将为缺少头像的 ${missingAvatarIds.length} 位已启用成员生成头像；已有头像的 ${regeneratableAvatarIds.length} 位可用右侧按钮重新生成。`
                        : (regeneratableAvatarIds.length
                          ? `所有已启用的成员都有头像了；如需换一张，可点「重新生成全部头像」。`
                          : '还没有可生成头像的成员。')))}
                </span>
                {batchNote ? <span className="gcm-batch-note" role="status">{batchNote}</span> : null}
              </div>
            ) : null}
          </fieldset>

          <p className="gcm-hint">聊天用量/成本与预算硬停在群设置「成本」页签查看；主动发图与头像生成按生图接口单独计费，不含在聊天 token 内。</p>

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

function clampSettingInt(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  const rounded = Math.round(parsed);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}
