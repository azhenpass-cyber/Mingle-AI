/**
 * 全局按钮交互（方案 C：磁吸光晕）
 * - 指针悬停：按钮轻微向光标方向吸附，柔光跟随光标
 * - 按下：轻微收缩；点击：柔光圈扩散
 * - 使用 CSS 独立属性 translate / scale，避免覆盖按钮自身 transform
 */
const EXCLUDE_SELECTOR = [
  '.toggle-switch',
  '.theme-card',
  '.cc-card',
  '.character-start-card',
  '.session-select',
  '.tavo-right-row',
  '.tavo-right-user',
  '.lib-row-main',
  '.cc-item',
  '.model-picker-item',
  '.chat-image-frame',
  '.quick-prompts button',
  '.image-card',
  '.tavo-plugin-row',
  '.theme-switch button',
].join(',');

const pressedButtons = new Set();
let installed = false;

function eligible(button) {
  if (!button || button.tagName !== 'BUTTON' || button.disabled) return false;
  if (button.matches(EXCLUDE_SELECTOR)) return false;
  if (button.closest('[data-no-button-feedback]')) return false;
  return true;
}

function enhance(button) {
  if (!button || button.dataset.mgFx === '1') return;
  button.dataset.mgFx = '1';
  button.classList.add('mg-fx');
  try {
    if (getComputedStyle(button).position === 'static') button.classList.add('mg-pos');
  } catch { /* ignore */ }
}

function resetMagnet(button) {
  if (!button) return;
  button.style.setProperty('--mg-tx', '0px');
  button.style.setProperty('--mg-ty', '0px');
  button.classList.remove('mg-pressing');
  pressedButtons.delete(button);
}

function nearestButton(target) {
  if (!target || typeof target.closest !== 'function') return null;
  const button = target.closest('button');
  return eligible(button) ? button : null;
}

export function installButtonFeedback() {
  if (installed || typeof document === 'undefined') return;
  installed = true;

  document.addEventListener('pointerover', (event) => {
    const button = nearestButton(event.target);
    if (button) enhance(button);
  }, { passive: true });

  document.addEventListener('pointermove', (event) => {
    const button = nearestButton(event.target);
    if (!button) return;
    enhance(button);
    if (event.pointerType === 'touch') return;
    const rect = button.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const nx = x / rect.width - 0.5;
    const ny = y / rect.height - 0.5;
    button.style.setProperty('--mg-tx', `${(nx * 3.8).toFixed(2)}px`);
    button.style.setProperty('--mg-ty', `${(ny * 2.8).toFixed(2)}px`);
    button.style.setProperty('--mg-gx', `${((x / rect.width) * 100).toFixed(1)}%`);
    button.style.setProperty('--mg-gy', `${((y / rect.height) * 100).toFixed(1)}%`);
  }, { passive: true });

  document.addEventListener('pointerdown', (event) => {
    const button = nearestButton(event.target);
    if (!button) return;
    enhance(button);
    button.classList.add('mg-pressing');
    pressedButtons.add(button);
  }, true);

  const release = (event) => {
    const button = event.target && typeof event.target.closest === 'function' ? event.target.closest('button') : null;
    if (button) resetMagnet(button);
    if (event.pointerType === 'touch') {
      for (const pressed of pressedButtons) pressed.classList.remove('mg-pressing');
    }
  };
  document.addEventListener('pointerup', release, true);
  document.addEventListener('pointercancel', release, true);

  document.addEventListener('pointerout', (event) => {
    const button = event.target && typeof event.target.closest === 'function' ? event.target.closest('button') : null;
    if (!button) return;
    if (event.relatedTarget && button.contains(event.relatedTarget)) return;
    resetMagnet(button);
  }, { passive: true });

  document.addEventListener('click', (event) => {
    const button = nearestButton(event.target);
    if (!button) return;
    enhance(button);
    button.classList.remove('mg-flash');
    // 强制重启动画
    void button.offsetWidth;
    button.classList.add('mg-flash');
    setTimeout(() => button.classList.remove('mg-flash'), 540);
  }, true);

  window.addEventListener('blur', () => {
    for (const button of pressedButtons) button.classList.remove('mg-pressing');
    pressedButtons.clear();
  });
}
