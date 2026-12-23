import React from 'react';
import { Check } from 'lucide-react';

/** 打勾才生效的复选框（用于预设条目、世界书、正则规则等） */
export function TickCheck({ checked, onChange, label = '', title = '', disabled = false, className = '' }) {
  return <label className={`tick-check ${checked ? 'on' : ''} ${disabled ? 'disabled' : ''} ${className}`.trim()} title={title || (checked ? '已打勾：生效中（点击取消）' : '打勾后才会生效')}>
    <input
      type="checkbox"
      checked={Boolean(checked)}
      disabled={disabled}
      onChange={(event) => onChange?.(event.target.checked)}
      aria-label={label || title || '启用'}
    />
    <span className="tick-box" aria-hidden="true"><Check size={12} strokeWidth={3.2} /></span>
    {label ? <span className="tick-text">{label}</span> : null}
  </label>;
}

export default TickCheck;
