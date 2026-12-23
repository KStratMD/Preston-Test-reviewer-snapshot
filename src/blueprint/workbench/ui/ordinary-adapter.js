/* global self */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WorkbenchOrdinaryAdapter = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  function freeze(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.freeze(value);
      for (const child of Object.values(value)) freeze(child);
    }
    return value;
  }
  function create({ lifecycle }) {
    const listeners = new Set(); let disposed = false; let version = 0;
    function snapshot() {
      const state = lifecycle.state(); const design = lifecycle.designState?.() ?? null; const suggestions = lifecycle.suggestionState?.() ?? null;
      if (lifecycle.hasCredentialInRenderPayload([state.readiness, state.results, state.contractValidation, state.pending, design, suggestions])) return freeze({ document: null, readiness: null, technicalChecks: null, contractValidation: null, evidenceDigest: null, technicalEvidenceDigest: null, dryRunEpoch: state.dryRunEpoch ?? 0, sessionEpoch: null, snapshot: null, revision: null, dirty: false, pending: {}, pendingVersion: state.pendingVersion, busy: state.busy, blocked: 'uncertain', editUncertain: state.mutationUncertain, editConflict: state.conflict, message: 'This document contains a current session credential and cannot be displayed or repaired. Restart the workbench to end the session.' });
      const uncertain = state.releaseUncertain || state.mutationUncertain || state.saveUncertain || state.creationUncertain || state.unlocatedSessionPossible;
      const recovery = state.releaseReviewIsLarge && !state.releaseReviewAcknowledged;
      const blocked = uncertain ? 'uncertain' : state.conflict ? 'conflict' : recovery ? 'recovery_required' : null;
      const message = blocked === 'uncertain' ? 'The session state is uncertain. Return to the ordinary shell for recovery.' : blocked === 'conflict' ? 'The session has changed. Return to the ordinary shell for review.' : blocked === 'recovery_required' ? 'Review the complete session in the ordinary shell before continuing.' : '';
      return freeze(structuredClone({ design, suggestions, document: state.document, readiness: state.readiness ?? null, technicalChecks: state.results ?? null, contractValidation: state.contractValidation ?? null, evidenceDigest: state.evidenceDigest ?? null, technicalEvidenceDigest: state.technicalEvidenceDigest ?? null, dryRunEpoch: state.dryRunEpoch ?? 0, sessionEpoch: state.sessionEpoch ?? null, snapshot: state.snapshot ?? null, revision: state.session?.revision ?? null, dirty: state.session?.dirty ?? false, pending: state.pending, pendingVersion: state.pendingVersion, busy: state.busy, blocked, editUncertain: state.mutationUncertain, editConflict: state.conflict, message }));
    }
    function publish() { if (!disposed) for (const listener of [...listeners]) listener(snapshot()); }
    const unsubscribeLifecycle = lifecycle.onChange(() => { version++; publish(); });
    function sync(name, args) { const before = version; try { return lifecycle[name](...args); } finally { if (version === before) publish(); } }
    async function asyncCommand(name, args) {
      let before = version;
      try { const result = lifecycle[name](...args); if (version === before) publish(); before = version; return await result; }
      finally { if (version === before) publish(); }
    }
    return Object.freeze({
      snapshot,
      readExampleObject: raw => lifecycle.readExampleObject(raw),
      ...Object.fromEntries(['previewDesignSuggestions','requestDesignSuggestions','pollDesignSuggestions','cancelDesignSuggestions','previewDesignSuggestionSelection','acceptDesignSuggestions','discardDesignSuggestions','invalidateDesignSuggestionSelection','endDesignActivation','discardDesignDraft','importDesignCatalog','clearDesignCatalog','bindDesignCatalog','designDiagnostics','designDrafts','reviewDesignTests','addDesignDraft'].map(name => [name, (...args) => disposed ? Promise.resolve({ok:false,stale:true}) : asyncCommand(name,args)])),
      subscribe(listener) { if (disposed) return () => {}; listeners.add(listener); return () => listeners.delete(listener); },
      dispose() { if (!disposed) { disposed = true; lifecycle.endDesignActivation?.(); unsubscribeLifecycle(); listeners.clear(); } },
      setPending: (key, value) => sync('setPending', [key, value]),
      discardPending: () => sync('discardPending', []),
      editContext: () => asyncCommand('editContext', []),
      applySection: (section, sourcePending) => asyncCommand('applySection', sourcePending ? [section, sourcePending] : [section]),
      previewReadinessDryRun: (target, pendingOverrides) => disposed ? Promise.resolve({ ok: false, stale: true }) : lifecycle.previewReadinessDryRun(target, pendingOverrides),
      rankLinksLexical: (relation, sourceId) => disposed ? Promise.resolve({ ok: false, stale: true }) : lifecycle.rankLinksLexical(relation, sourceId),
      applyLinkSuggestion: selection => disposed ? Promise.resolve({ ok: false, stale: true }) : asyncCommand('applyLinkSuggestion', [selection]),
      commitAiLinkRank: (reviewId, handle, reviewedSnapshot, expectedSessionEpoch, expectedRevision) => disposed ? Promise.resolve({ ok: false, stale: true }) : asyncCommand('commitAiLinkRank', [reviewId, handle, reviewedSnapshot, expectedSessionEpoch, expectedRevision]),
      removeEvidence: id => asyncCommand('removeEvidence', [id]),
      removeIntention: id => asyncCommand('removeIntention', [id]),
      addBankQuestion: entry => asyncCommand('addBankQuestion', [entry]),
      recordAcceptance: (...args) => asyncCommand('recordAcceptance', args),
      createBaseline: () => asyncCommand('createBaseline', []),
    });
  }
  return { create };
}));
