/**
 * Part 90: DOMContentLoaded Finalizer & IIFE Closure
 */
  window.__AGQ_QUOTA_CTX__ = {
    version: PATCH_VERSION,
    onCleanup(fn) {
      if (typeof fn === 'function' && Array.isArray(window.__agq_cleanup_fns)) {
        window.__agq_cleanup_fns.push(fn);
      }
    }
  };

  function finishDomMount() {
    if (typeof mountQuotaUi === 'function') {
      mountQuotaUi();
    }
  }

  if (!document.body) {
    window.__agq_dcl_handler = () => {
      window.__agq_body_ready = true;
      finishDomMount();
    };
    window.addEventListener('DOMContentLoaded', window.__agq_dcl_handler, { once: true });
  } else {
    window.__agq_body_ready = true;
    finishDomMount();
  }

  window.__agq_patch_version = PATCH_VERSION;
})(__AGQ_BOOT_PAYLOAD__);
