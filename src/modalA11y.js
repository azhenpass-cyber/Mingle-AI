import { useEffect, useRef } from 'react';

/**
 * 通用弹窗无障碍 hook：
 * - 打开时记住触发元素，聚焦弹窗内已有的 autoFocus 控件、指定元素、首个可交互元素或容器；
 * - Tab / Shift+Tab 焦点限制在弹窗内；
 * - Esc 关闭（closeOnEscape，可配合 busy 暂停；默认尊重已有 preventDefault / IME 组合输入）；
 * - 关闭时把焦点还给触发元素（若焦点已被其它新弹窗接管则不抢回）。
 *
 * 与 confirmDialog 的嵌套：confirm.js 在 document capture 阶段处理 Esc/Tab
 * （Esc 会 stopPropagation，Tab 会 preventDefault），本 hook 只监听 window 冒泡阶段，
 * 并额外跳过 confirm 打开时的按键，因此 Esc 只关闭 confirm，不会误关底层弹窗。
 *
 * 用法：
 *   const dialogRef = useRef(null);
 *   const firstFieldRef = useRef(null);
 *   useModalA11y({ onClose, containerRef: dialogRef, initialFocusRef: firstFieldRef });
 *   <section ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true">…
 *
 * 已由 App.jsx 全局 Esc 处理的弹窗请传 closeOnEscape: false，避免同一次 Esc 触发两次关闭。
 */

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  'iframe',
  'audio[controls]',
  'video[controls]',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex^="-"])',
].join(',');

const CONFIRM_DIALOG_SELECTOR = '.app-confirm-dialog';

// 当前打开的 hook 弹窗栈：只有最上层弹窗响应 Tab/Esc，避免叠层时一次按键关闭多个弹窗。
const modalStack = [];

// 记录最近一次落在弹窗之外的焦点，供带 autoFocus 的弹窗（挂载时焦点已在弹窗内）找回触发元素。
let lastExternalFocus = null;
if (typeof document !== 'undefined') {
  document.addEventListener('focusin', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest('[role="dialog"], [role="alertdialog"]')) return;
    lastExternalFocus = target;
  }, true);
}

function isFocusable(element) {
  if (!element || typeof element.focus !== 'function') return false;
  if (element.disabled) return false;
  if (element.closest('[inert]')) return false;
  if (element.closest('[aria-hidden="true"]')) return false;
  if (typeof element.getClientRects === 'function' && element.getClientRects().length === 0) return false;
  if (typeof window !== 'undefined') {
    const style = window.getComputedStyle(element);
    if (style.visibility === 'hidden' || style.display === 'none') return false;
  }
  return true;
}

function getFocusable(container) {
  if (!container) return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(isFocusable);
}

function ensureFocusableContainer(container) {
  if (!container.hasAttribute('tabindex')) container.setAttribute('tabindex', '-1');
}

function focusWithoutScroll(element) {
  if (!element || typeof element.focus !== 'function') return;
  try {
    element.focus({ preventScroll: true });
  } catch {
    element.focus();
  }
}

export function useModalA11y({
  open = true,
  onClose,
  containerRef,
  initialFocusRef,
  initialFocus = 'first', // 'first' | 'container'
  closeOnEscape = true,
  trapFocus = true,
  restoreFocus = true,
  busy = false,
} = {}) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useEffect(() => {
    if (!open) return undefined;
    const container = containerRef?.current;
    if (!container) return undefined;

    const activeOnMount = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let trigger = activeOnMount && activeOnMount !== document.body && !container.contains(activeOnMount)
      ? activeOnMount
      : null;
    if (!trigger && lastExternalFocus && lastExternalFocus.isConnected && !container.contains(lastExternalFocus)) {
      trigger = lastExternalFocus;
    }

    // 已有 autoFocus 控件时保留它；否则按指定元素 / 首个可交互元素 / 容器顺序聚焦。
    const current = document.activeElement;
    const alreadyInside = current instanceof HTMLElement && container.contains(current) && current !== container;
    if (!alreadyInside) {
      const explicit = initialFocusRef?.current;
      if (explicit && container.contains(explicit) && isFocusable(explicit)) {
        focusWithoutScroll(explicit);
      } else if (initialFocus !== 'container') {
        const focusables = getFocusable(container);
        if (focusables.length) {
          focusWithoutScroll(focusables[0]);
        } else {
          ensureFocusableContainer(container);
          focusWithoutScroll(container);
        }
      } else {
        ensureFocusableContainer(container);
        focusWithoutScroll(container);
      }
    }

    const entry = { container };
    modalStack.push(entry);

    const handleKeyDown = (event) => {
      if (event.defaultPrevented) return;
      if (modalStack[modalStack.length - 1] !== entry) return;
      // confirmDialog（或其它基于 alertdialog 的确认层）打开时，键盘交互交给它自己处理。
      if (document.querySelector(CONFIRM_DIALOG_SELECTOR)) return;

      if (event.key === 'Escape') {
        if (!closeOnEscape || busyRef.current) return;
        if (event.isComposing || event.keyCode === 229) return;
        if (typeof onCloseRef.current !== 'function') return;
        event.preventDefault();
        onCloseRef.current();
        return;
      }

      if (event.key !== 'Tab' || !trapFocus) return;
      if (event.altKey || event.ctrlKey || event.metaKey) return;

      const focusables = getFocusable(container);
      if (!focusables.length) {
        event.preventDefault();
        ensureFocusableContainer(container);
        focusWithoutScroll(container);
        return;
      }

      const active = document.activeElement;
      const index = focusables.indexOf(active);
      if (index === -1) {
        // 焦点在容器本身、弹窗内不可聚焦区域或已跑到弹窗外：拉回弹窗。
        event.preventDefault();
        focusWithoutScroll(event.shiftKey ? focusables[focusables.length - 1] : focusables[0]);
        return;
      }
      if (event.shiftKey && index === 0) {
        event.preventDefault();
        focusWithoutScroll(focusables[focusables.length - 1]);
      } else if (!event.shiftKey && index === focusables.length - 1) {
        event.preventDefault();
        focusWithoutScroll(focusables[0]);
      }
    };

    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      const stackIndex = modalStack.indexOf(entry);
      if (stackIndex !== -1) modalStack.splice(stackIndex, 1);
      if (!restoreFocus || !trigger || !trigger.isConnected) return;
      const currentFocus = document.activeElement;
      // 仅当焦点仍停留在弹窗内或已回到 body 时恢复；若已切到新弹窗/新页面则不抢焦点。
      const focusStillHere = !currentFocus || currentFocus === document.body || container.contains(currentFocus);
      if (focusStillHere) focusWithoutScroll(trigger);
    };
  }, [open, containerRef, initialFocusRef, initialFocus, closeOnEscape, trapFocus, restoreFocus]);
}

export default useModalA11y;
