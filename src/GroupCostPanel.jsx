import React, { useEffect, useId, useMemo, useState } from 'react';
import { CircleAlert, Info, MessageCircle, Trash2 } from 'lucide-react';
import {
  USAGE_CHARS_PER_TOKEN,
  formatTokenCount,
  formatUsageCost,
  normalizeCostSettings,
  summarizeFailureStats,
  summarizeUsage,
  updateCostSettings,
} from './groupUsage.js';
import './groupCost.css';

/**
 * G08 独立面板：群聊用量、预计成本、每成员明细、预算提示、清空用量。
 *
 * 组件自引入 groupCost.css，不改 GroupChat/main；由主 Agent 挂到群设置或群页。
 * props：
 * - group：群对象（读取 group.usage / group.members / group.settings / group.failureStats）；
 * - usage：可选，覆盖 group.usage（例如本轮用量或测试数据）；
 * - settings：可选，群的完整设置；成本字段会与 group.settings 合并；
 * - costSettings：可选，只含成本字段的覆盖（优先于 settings）；
 * - failureStats：可选，覆盖 group.failureStats，显示备用/失败次数；
 * - charsPerToken：可选，字符估算 token 的比例，默认 4；
 * - onReset()：点击“清空用量”并二次确认后调用；不传时清空按钮禁用；
 * - onChange(nextSettings, patch)：传入后启用“成本估算设置”折叠区；
 *   nextSettings 是保留其它设置字段、成本字段已归一的完整对象，patch 是本次改动；
 * - onToast({ message, type, duration })：清空成功/失败时提示；不传则不提示；
 * - disabled：整体禁用（清空与设置编辑）；
 * - className / title：附加类名与标题。
 *
 * 约定：只显示用量和成本，不读取、不保存、不显示任何接口密钥；成本是占位估算。
 */
export default function GroupCostPanel({
  group = null,
  usage,
  settings,
  costSettings,
  failureStats,
  charsPerToken,
  onReset,
  onChange,
  onToast,
  disabled = false,
  className = '',
  title = '成本与用量',
} = {}) {
  const uid = useId().replace(/[^0-9A-Za-z_-]/g, '');
  const [confirming, setConfirming] = useState(false);

  const groupSettings = isPlainObject(group?.settings) ? group.settings : {};
  const groupCostSettings = isPlainObject(group?.costSettings) ? group.costSettings : {};
  const propSettings = isPlainObject(settings) ? settings : {};
  const propCostSettings = isPlainObject(costSettings) ? costSettings : {};

  const mergedSettings = useMemo(() => ({
    ...groupSettings,
    ...groupCostSettings,
    ...propSettings,
    ...propCostSettings,
  }), [groupSettings, groupCostSettings, propSettings, propCostSettings]);

  const normalizedCost = useMemo(() => normalizeCostSettings(mergedSettings), [mergedSettings]);
  const summary = useMemo(
    () => summarizeUsage(group || {}, { usage, costSettings: normalizedCost, charsPerToken }),
    [group, usage, normalizedCost, charsPerToken],
  );
  const privateUsage = useMemo(() => {
    const rawSource = usage && typeof usage === 'object' ? usage : (group?.usage && typeof group.usage === 'object' ? group.usage : {});
    const readInt = (key) => Math.max(0, Math.floor(Number(summary[key] ?? rawSource[key]) || 0));
    const readCost = () => Math.max(0, Number(summary.privateEstimatedCost ?? rawSource.privateEstimatedCost ?? rawSource.privateCost) || 0);
    const turns = readInt('privateTurns');
    const promptTokens = readInt('privatePromptTokens');
    const completionTokens = readInt('privateCompletionTokens');
    const estimatedCost = readCost();
    return {
      turns,
      promptTokens,
      completionTokens,
      estimatedCost,
      hasData: turns > 0 || promptTokens > 0 || completionTokens > 0 || estimatedCost > 0,
    };
  }, [summary, usage, group?.usage]);
  const failureSource = failureStats !== undefined ? failureStats : group?.failureStats;
  const failureSummary = useMemo(
    () => summarizeFailureStats(failureSource || {}, { members: group?.members || [] }),
    [failureSource, group?.members],
  );

  const canReset = typeof onReset === 'function' && disabled !== true && summary.hasUsage;
  const editable = typeof onChange === 'function' && disabled !== true;
  const usedRows = summary.members.filter((row) => row.hasUsage);
  const budget = summary.budget;
  const budgetPercent = Math.max(0, Math.min(100, Number(budget.percent) || 0));
  const budgetLabel = budget.status === 'exceeded'
    ? '已超预算'
    : budget.status === 'warning'
      ? '接近预算'
      : budget.status === 'ok'
        ? '预算内'
        : '未启用';
  const clearTitle = typeof onReset !== 'function'
    ? '当前面板未提供清空回调'
    : (!summary.hasUsage ? '暂无可清空的用量' : '清空已累计的用量（不会删除聊天记录）');

  useEffect(() => {
    setConfirming(false);
  }, [group?.id]);

  useEffect(() => {
    if (!canReset) setConfirming(false);
  }, [canReset]);

  const notify = (message, type = 'info', duration = 3500) => {
    if (typeof onToast === 'function') onToast({ message: String(message || ''), type, duration });
  };

  const emit = (patch) => {
    if (!editable) return;
    const next = updateCostSettings(mergedSettings, patch);
    onChange(next, patch);
  };

  const handleConfirmReset = () => {
    if (!canReset) {
      setConfirming(false);
      return;
    }
    setConfirming(false);
    try {
      const maybePromise = onReset();
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(
          () => notify('已清空群聊用量', 'success', 3000),
          (error) => notify(`清空用量失败：${error?.message || '未知错误'}`, 'error', 5000),
        );
      } else {
        notify('已清空群聊用量', 'success', 3000);
      }
    } catch (error) {
      notify(`清空用量失败：${error?.message || '未知错误'}`, 'error', 5000);
    }
  };

  return (
    <section className={`gcp-panel${className ? ` ${className}` : ''}`} aria-label={title}>
      <header className="gcp-head">
        <div className="gcp-head-copy">
          <h3 className="gcp-title">{title}</h3>
          <p className="gcp-sub">
            {summary.groupName ? `${summary.groupName} · ` : ''}
            按已记录的 token / 字符估算 · 估算，不是账单
          </p>
        </div>
        <div className="gcp-head-actions">
          <button
            type="button"
            className="gcp-clear"
            onClick={() => setConfirming(true)}
            disabled={!canReset || confirming}
            title={clearTitle}
          >
            <Trash2 size={13} aria-hidden="true" />
            <span>清空用量</span>
          </button>
        </div>
      </header>

      {confirming && canReset ? (
        <div className="gcp-confirm" role="alertdialog" aria-label="确认清空群聊用量">
          <span>确认清空全部用量？只清空统计，不删除聊天记录。</span>
          <div className="gcp-confirm-actions">
            <button type="button" className="gcp-danger" onClick={handleConfirmReset}>确认清空</button>
            <button type="button" className="gcp-plain" onClick={() => setConfirming(false)}>取消</button>
          </div>
        </div>
      ) : null}

      {!normalizedCost.costTracking ? (
        <div className="gcp-notice" role="status">
          <CircleAlert size={14} aria-hidden="true" />
          <span>用量统计当前已关闭（costTracking=false）；下面展示的是此前累计的记录。</span>
        </div>
      ) : null}

      {summary.hasUsage ? (
        <>
          <p className="gcp-muted" title="群聊公开消息用量与私聊/密语用量合并展示；私聊明细见下方「其中：私聊」">总计含私聊（群聊 + 私聊 / 密语用量合计 · 估算，不是账单）</p>
          <div className="gcp-metrics">
            <Metric label="总轮次" value={formatTokenCount(summary.turns)} hint="AI 发言调用（含私聊）" />
            <Metric label="预计成本" value={formatUsageCost(summary.estimatedCost)} hint={costSourceLabel(summary.costSource)} />
            <Metric
              label="输入 token"
              value={formatTokenCount(summary.promptTokens)}
              hint={!summary.promptTokens ? '暂无 token 记录' : (summary.promptTokensEstimated ? '按字符估算（非账单）' : '接口返回真实 usage')}
            />
            <Metric
              label="输出 token"
              value={formatTokenCount(summary.completionTokens)}
              hint={!summary.completionTokens ? '暂无 token 记录' : (summary.completionTokensEstimated ? '按字符估算（非账单）' : '接口返回真实 usage')}
            />
          </div>

          {usedRows.length > 0 ? (
            <div className="gcp-table-wrap">
              <table className="gcp-table">
                <caption className="gcp-sr-only">各成员用量明细</caption>
                <thead>
                  <tr>
                    <th scope="col">成员</th>
                    <th scope="col" className="gcp-num">轮次</th>
                    <th scope="col" className="gcp-num">输入 / 输出 token</th>
                    <th scope="col" className="gcp-num">预计成本</th>
                  </tr>
                </thead>
                <tbody>
                  {usedRows.map((row) => (
                    <tr key={row.memberId || 'unassigned'}>
                      <td>
                        <span className="gcp-member">
                          <span
                            className="gcp-member-dot"
                            style={{ background: row.color || 'var(--t-accent, #337f74)' }}
                            aria-hidden="true"
                          >
                            {String(row.name || '未').trim().slice(0, 1) || '未'}
                          </span>
                          <span className="gcp-member-copy">
                            <b>{row.name || '未命名成员'}</b>
                            {!row.enabled || row.muted ? (
                              <em>{!row.enabled ? '已停用' : '已静音'}</em>
                            ) : null}
                          </span>
                        </span>
                      </td>
                      <td className="gcp-num">{formatTokenCount(row.turns)}</td>
                      <td className="gcp-num">
                        {formatTokenCount(row.promptTokens)} / {formatTokenCount(row.completionTokens)}
                      </td>
                      <td className="gcp-num">
                        <span className="gcp-cost">{formatUsageCost(row.cost)}</span>
                        <em className="gcp-cost-src">{rowCostSourceLabel(row.costSource)}</em>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="gcp-muted">没有成员明细（旧数据只记录了合计）。</p>
          )}
        </>
      ) : (
        <div className="gcp-empty">
          <b>暂无用量记录</b>
          <span>群成员每次回复后，执行器会把轮次和 token 记到群用量里；这里会按成员汇总显示。</span>
        </div>
      )}

      <div className={`gcp-budget is-${budget.status}`}>
        <div className="gcp-budget-head">
          <span className="gcp-budget-title">
            预算上限
            <em className={`gcp-badge is-${budget.status}`}>{budgetLabel}</em>
          </span>
          {budget.enabled ? (
            <span className="gcp-budget-numbers">
              {formatUsageCost(budget.spent)} / {formatUsageCost(budget.limit)}
            </span>
          ) : null}
        </div>
        {budget.enabled ? (
          <>
            <div
              className="gcp-bar"
              role="progressbar"
              aria-label="预算已用比例"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(budgetPercent)}
            >
              <span style={{ width: `${budgetPercent}%` }} />
            </div>
            <p className="gcp-budget-msg">{budget.message}</p>
            <p className="gcp-budget-hint">
              {budget.hardStop
                ? (budget.shouldBlock
                  ? '已达到硬停条件；本轮后续群聊/私聊调用会停止。'
                  : '已开启硬停：达到上限后会停止本轮后续群聊/私聊调用（需填写单价且预算上限 > 0）。')
                : '当前为软限制提醒，不会自动中断调用。'}
            </p>
          </>
        ) : (
          <p className="gcp-budget-msg">{budget.message}</p>
        )}
      </div>

      {failureSummary.hasFailures ? (
        <div className="gcp-failures" role="status">
          <span className="gcp-failures-title">备用 / 失败</span>
          <span>备用接口 {formatTokenCount(failureSummary.fallbacks)} 次</span>
          <span>失败 {formatTokenCount(failureSummary.errors)} 次</span>
          <span>重试 {formatTokenCount(failureSummary.retries)} 次</span>
        </div>
      ) : null}

      {privateUsage.hasData ? (
        <div className="gcp-private" role="group" aria-label="私聊用量">
          <span className="gcp-private-title">
            <MessageCircle size={12} aria-hidden="true" />
            其中：私聊用量（已计入上方总计）
          </span>
          <span>轮次 {formatTokenCount(privateUsage.turns)}</span>
          <span>输入 {formatTokenCount(privateUsage.promptTokens)} / 输出 {formatTokenCount(privateUsage.completionTokens)} token（按完整私聊提示词估算，非账单）</span>
          <span>预计成本 <b>{formatUsageCost(privateUsage.estimatedCost)}</b></span>
        </div>
      ) : null}

      {editable ? (
        <details className="gcp-settings">
          <summary className="gcp-settings-summary">成本估算设置（占位单价，默认 0）</summary>
          <div className="gcp-settings-body">
            <div className="gcp-settings-grid">
              <CostNumberField
                id={`gcp-prompt-price-${uid}`}
                label="输入单价（每百万 token）"
                hint="默认 0，只影响估算结果。"
                value={normalizedCost.promptPricePerMillion}
                min={0}
                max={1000000}
                step={0.01}
                decimals={6}
                disabled={!editable}
                onCommit={(value) => emit({ promptPricePerMillion: value })}
              />
              <CostNumberField
                id={`gcp-completion-price-${uid}`}
                label="输出单价（每百万 token）"
                hint="默认 0，只影响估算结果。"
                value={normalizedCost.completionPricePerMillion}
                min={0}
                max={1000000}
                step={0.01}
                decimals={6}
                disabled={!editable}
                onCommit={(value) => emit({ completionPricePerMillion: value })}
              />
              <CostNumberField
                id={`gcp-budget-limit-${uid}`}
                label="预算上限"
                hint="与单价使用同一货币单位；0 表示暂不生效。"
                value={normalizedCost.budgetLimit}
                min={0}
                max={1000000000}
                step={0.01}
                decimals={6}
                disabled={!editable}
                onCommit={(value) => emit({ budgetLimit: value })}
              />
              <CostNumberField
                id={`gcp-warn-ratio-${uid}`}
                label="提醒比例（%）"
                hint="达到预算上限的该比例时提醒，默认 80%。"
                value={Math.round(normalizedCost.budgetWarnRatio * 100)}
                min={1}
                max={100}
                step={5}
                decimals={0}
                disabled={!editable}
                onCommit={(value) => emit({ budgetWarnRatio: value / 100 })}
              />
            </div>
            <div className="gcp-checks">
              <label className="gcp-check">
                <input
                  type="checkbox"
                  checked={normalizedCost.costTracking}
                  disabled={!editable}
                  onChange={(event) => emit({ costTracking: event.target.checked })}
                />
                <span>记录群聊用量（关闭后不再累计新的轮次/成本，已有记录仍显示）</span>
              </label>
              <label className="gcp-check">
                <input
                  type="checkbox"
                  checked={normalizedCost.budgetEnabled}
                  disabled={!editable}
                  onChange={(event) => emit({ budgetEnabled: event.target.checked })}
                />
                <span>启用预算提醒（软限制，按上面的上限和比例判断）</span>
              </label>
              <label className="gcp-check">
                <input
                  type="checkbox"
                  checked={normalizedCost.budgetHardStop}
                  disabled={!editable}
                  onChange={(event) => emit({ budgetHardStop: event.target.checked })}
                />
                <span>达到预算上限时硬停（会停止本轮后续群聊成员调用与私聊调用）</span>
              </label>
            </div>
            <p className="gcp-settings-hint">
              硬停已接入群聊执行器：达到预算上限后会停止本轮后续成员调用与私聊调用；软限制只提醒，不中断调用。
              预算按预计成本判断，请先填写单价并设置大于 0 的预算上限；单价默认 0 时预计成本为 0，不会触发硬停。
              这里填写的单价和预算只用于估算，不会改变接口计费。
            </p>
          </div>
        </details>
      ) : null}

      <p className="gcp-footnote">
        <Info size={13} aria-hidden="true" />
        <span>
          成本为估算占位（估算，不是账单）：默认单价为 0；填写单价后按每百万 token 估算，货币单位取决于你填写的单价。
          接口返回了真实 usage/成本记录时优先使用；拿不到时按统一 token 估算（中文约 {USAGE_CHARS_PER_TOKEN} 字符 1 token、英文约 4 字符 1 token，逐条消息估算）。
          主动发图与头像生成不计入上方聊天 token，另按生图接口计费。
          本面板不读取、不保存任何接口密钥；清空用量不会删除聊天记录或成员配置。
        </span>
      </p>
    </section>
  );
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function costSourceLabel(source) {
  if (source === 'recorded') return '按接口记录';
  if (source === 'configured') return '按单价估算';
  return '未配置单价（默认 0）';
}

function rowCostSourceLabel(source) {
  if (source === 'recorded') return '接口记录';
  if (source === 'configured') return '单价估算';
  return '—';
}

function formatDraft(value, decimals) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  if (!decimals) return String(Math.round(num));
  const factor = 10 ** decimals;
  return String(Math.round(num * factor) / factor);
}

function Metric({ label, value, hint }) {
  return (
    <div className="gcp-metric">
      <span className="gcp-metric-label">{label}</span>
      <b className="gcp-metric-value">{value}</b>
      {hint ? <em className="gcp-metric-hint">{hint}</em> : null}
    </div>
  );
}

function CostNumberField({ id, label, hint, value, min, max, step, decimals, disabled, onCommit }) {
  const [draft, setDraft] = useState(() => formatDraft(value, decimals));

  useEffect(() => {
    setDraft(formatDraft(value, decimals));
  }, [value, decimals]);

  const commit = (raw, clampOnBlur) => {
    if (typeof raw !== 'string' || !raw.trim()) {
      if (clampOnBlur) setDraft(formatDraft(value, decimals));
      return;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      if (clampOnBlur) setDraft(formatDraft(value, decimals));
      return;
    }
    const factor = decimals > 0 ? 10 ** decimals : 1;
    let next = decimals > 0 ? Math.round(parsed * factor) / factor : Math.round(parsed);
    if (clampOnBlur) next = Math.min(max, Math.max(min, next));
    else if (next < min || next > max) return;
    if (next !== value && typeof onCommit === 'function') onCommit(next);
    if (clampOnBlur) setDraft(formatDraft(next, decimals));
  };

  const hintId = `${id}-hint`;
  return (
    <div className="gcp-field">
      <label className="gcp-label" htmlFor={id}>{label}</label>
      <input
        id={id}
        className="gcp-input"
        type="number"
        inputMode={decimals > 0 ? 'decimal' : 'numeric'}
        min={min}
        max={max}
        step={step}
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
      <span className="gcp-hint" id={hintId}>{hint}</span>
    </div>
  );
}
