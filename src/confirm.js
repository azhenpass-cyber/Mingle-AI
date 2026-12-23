/** 应用内确认弹窗：替代原生 window.confirm，统一风格并兼容 Tavo 主题。 */
let activeDialog = null;

export function confirmDialog(options = {}) {
  const opts = typeof options === 'string' ? { message: options } : (options || {});
  return new Promise((resolve) => {
    if (activeDialog) {
      activeDialog.finish(false);
    }

    const title = opts.title || '请确认';
    const message = opts.message || '';
    const confirmLabel = opts.confirmLabel || '确定';
    const cancelLabel = opts.cancelLabel || '取消';
    const danger = Boolean(opts.danger);

    const backdrop = document.createElement('div');
    backdrop.className = 'app-confirm-backdrop';
    backdrop.setAttribute('role', 'presentation');

    const dialog = document.createElement('section');
    dialog.className = `app-confirm-dialog ${danger ? 'is-danger' : ''}`;
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', title);

    const head = document.createElement('div');
    head.className = 'app-confirm-head';
    const icon = document.createElement('span');
    icon.className = 'app-confirm-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = danger
      ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.9 2.5 17.4A2 2 0 0 0 4.2 20.4h15.6a2 2 0 0 0 1.7-3l-7.8-13.5a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4.5M12 17h.01"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v4.5M12 16h.01"/></svg>';
    const titleEl = document.createElement('h2');
    titleEl.textContent = title;
    head.append(icon, titleEl);

    const body = document.createElement('p');
    body.className = 'app-confirm-message';
    body.textContent = message;

    const actions = document.createElement('footer');
    actions.className = 'app-confirm-actions';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'app-confirm-cancel';
    cancelBtn.textContent = cancelLabel;
    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = `app-confirm-ok ${danger ? 'danger' : 'primary'}`;
    confirmBtn.textContent = confirmLabel;
    actions.append(cancelBtn, confirmBtn);

    dialog.append(head, body, actions);
    backdrop.appendChild(dialog);

    let finished = false;
    function finish(value) {
      if (finished) return;
      finished = true;
      document.removeEventListener('keydown', onKeyDown, true);
      backdrop.remove();
      if (activeDialog && activeDialog.backdrop === backdrop) activeDialog = null;
      resolve(Boolean(value));
    }
    function onKeyDown(event) {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false); return; }
      if (event.key === 'Tab') {
        event.preventDefault();
        (document.activeElement === cancelBtn ? confirmBtn : cancelBtn).focus();
      }
    }

    cancelBtn.addEventListener('click', () => finish(false));
    confirmBtn.addEventListener('click', () => finish(true));
    backdrop.addEventListener('mousedown', (event) => { if (event.target === backdrop) finish(false); });
    document.addEventListener('keydown', onKeyDown, true);
    document.body.appendChild(backdrop);
    activeDialog = { finish, backdrop };
    requestAnimationFrame(() => {
      (danger ? cancelBtn : confirmBtn).focus({ preventScroll: true });
    });
  });
}

export default confirmDialog;
