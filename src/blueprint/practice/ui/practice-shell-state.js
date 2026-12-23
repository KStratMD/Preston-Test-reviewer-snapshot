/* global self */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PracticeShellState = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  function create(ports) {
    let consent = null; let opening = false; let closed = false;
    const valid = key => !closed && ports.fingerprint() === key && (!ports.needsConsent() || consent === key);
    return {
      consent() { consent = ports.fingerprint(); },
      invalidate() { consent = null; },
      hasConsent() { return consent !== null; },
      isOpening() { return opening; },
      async replace(request) {
        if (opening || closed) return false;
        opening = true; let candidate;
        try {
          const key = ports.fingerprint();
          if (!valid(key)) return false;
          candidate = await ports.open(request);
          if (!candidate || !valid(key)) return false;
          const mounted = ports.mount(candidate);
          if (!valid(key)) { mounted?.view?.unmount(); return false; }
          const previous = ports.current(); ports.adopt(mounted);
          candidate = null; consent = null;
          if (previous) ports.release(previous);
          return true;
        } catch { return false; }
        finally { consent = null; opening = false; if (candidate) ports.release(candidate); }
      },
      async save() {
        if (closed || ports.hasPending()) return false;
        if (!await ports.persistAnswers() || closed || ports.hasPending()) return false;
        return !!await ports.save();
      },
      pagehide(current) { if (closed) return; closed = true; consent = null; if (current) ports.release(current); },
      pageshow(persisted) { if (persisted) { ports.reload(); return true; } return false; },
    };
  }
  return { create };
}));
