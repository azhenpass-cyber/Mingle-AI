/** 嵌入式设置页（预设/世界书、工作流等）向 SettingsPage 汇报未保存状态的小总线。 */
const states = new Map();

export function emitDirtyState(key, label, dirty) {
  try {
    if (dirty) states.set(key, { label: label || '设置', dirty: true });
    else states.delete(key);
    window.dispatchEvent(new CustomEvent('mingle:dirty-state', { detail: { key, label: label || '设置', dirty: Boolean(dirty) } }));
  } catch { /* ignore */ }
}

export function getDirtyStates() {
  return Array.from(states.entries()).map(([key, value]) => ({ key, ...value }));
}
