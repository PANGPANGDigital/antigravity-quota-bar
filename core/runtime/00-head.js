/**
 * antigravity-quota-bar · Browser Runtime Bundle
 * Part 00: Bootstrap, Lifecycle Cleanup & Stylesheet Injection
 */
((boot) => {
  if (window.top !== window) return;
  if (!boot || typeof boot !== 'object') return;

  const PATCH_VERSION = boot.version || '0.0.2';
  const DISPLAY_VERSION = boot.displayVersion || String(PATCH_VERSION).split('-')[0] || '0.0.2';
  const ENABLED = boot.enabled !== false;
  const CSS_TEXT = boot.cssText || '';

  if (Array.isArray(window.__agq_cleanup_fns) && window.__agq_cleanup_fns.length > 0) {
    const prev = window.__agq_cleanup_fns.splice(0, window.__agq_cleanup_fns.length);
    for (let i = 0; i < prev.length; i++) {
      try { if (typeof prev[i] === 'function') prev[i](); } catch {}
    }
  }
  window.__agq_cleanup_fns = [];
  if (window.__agq_dcl_handler) {
    try { window.removeEventListener('DOMContentLoaded', window.__agq_dcl_handler); } catch {}
    window.__agq_dcl_handler = null;
  }

  if (!ENABLED) {
    for (const id of ['agq-quota-style', 'agq-quota', 'agq-quota-popover']) {
      const el = document.getElementById(id);
      if (el) el.remove();
    }
    window.__agq_body_ready = false;
    window.__agq_patch_version = PATCH_VERSION;
    return;
  }

  const head = document.head || document.getElementsByTagName('head')[0] || document.documentElement;
  let style = document.getElementById('agq-quota-style');
  if (!style) {
    style = document.createElement('style');
    style.id = 'agq-quota-style';
    if (head) head.appendChild(style);
  }
  if (style && style.textContent !== CSS_TEXT) {
    style.textContent = CSS_TEXT;
  }
