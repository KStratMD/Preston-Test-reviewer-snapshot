/* global self */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WorkbenchTestAdapter = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  function freeze(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.freeze(value);
      for (const child of Object.values(value)) freeze(child);
    }
    return value;
  }
  function createTestAdapter({ document = { context: { title: '' }, discovery: { questions: [], interviewNotes: '' }, evidence: [], capabilities: [], links: [], history: { acceptances: [] } } } = {}) {
    let state = { document: structuredClone(document), readiness: null, technicalChecks: null, contractValidation: null, revision: 0, dirty: false, pending: {}, pendingVersion: 0, busy: false, blocked: null, editUncertain: false, editConflict: false, message: '' };
    let disposed = false; const listeners = new Set();
    const snapshot = () => freeze(structuredClone(state));
    const publish = () => { if (!disposed) for (const listener of [...listeners]) listener(snapshot()); };
    function change(edit, consumed = []) {
      const next = structuredClone(state.document);
      edit(next);
      const pending = { ...state.pending };
      for (const key of consumed) delete pending[key];
      state = { ...state, document: next, pending, dirty: true, revision: state.revision + 1 };
      publish(); return { ok: true };
    }
    const contextKeys = ['title','customerRef','purpose','responsibleStaffRole','deliveryProcess','currentProcess'];
    return Object.freeze({
      snapshot,
      subscribe(listener) { if (disposed) return () => {}; listeners.add(listener); return () => listeners.delete(listener); },
      dispose() { if (!disposed) { disposed = true; listeners.clear(); } },
      setPending(key, value) { state.pending[key] = value; state.pendingVersion++; publish(); return true; },
      discardPending() { state = { ...state, pending: {}, pendingVersion: state.pendingVersion + 1 }; publish(); return true; },
      async editContext() {
        const keys = contextKeys.filter(key => Object.hasOwn(state.pending, key));
        if (!state.document || !keys.length) return { ok: false };
        return change(doc => { doc.context ??= {}; for (const key of keys) doc.context[key] = state.pending[key]; }, keys);
      },
      async applySection(section) {
        if (!state.document) return { ok: false };
        const pending = state.pending;
        if (section === 'fieldEdit' && (state.document.technical?.mappings ?? []).some(item => item.id === pending['fieldEdit.mapping'] && item.fieldMappings[Number(pending['fieldEdit.index'])]) && pending['fieldEdit.source'] && pending['fieldEdit.target']) return change(doc => { const row=doc.technical.mappings.find(item => item.id === pending['fieldEdit.mapping']).fieldMappings[Number(pending['fieldEdit.index'])]; row.sourceField=pending['fieldEdit.source']; row.targetField=pending['fieldEdit.target']; }, ['fieldEdit.mapping','fieldEdit.index','fieldEdit.source','fieldEdit.target']);
        if (section === 'outcome' && pending['outcome.statement']?.trim()) return change(doc => { doc.scope ??= {}; doc.scope.outcomes ??= []; doc.scope.outcomes.push({ id: `outcome-${doc.scope.outcomes.length + 1}`, statement: pending['outcome.statement'], shareable: false, status: 'active' }); }, ['outcome.statement']);
        if (section === 'intention' && ['customer_collaboration','ai_design_assistance','suitecentral_connected_pilot','schema_tools'].includes(pending['intention.capability']) && pending['intention.rationale']?.trim()) return change(doc => { doc.capabilities ??= []; const existing = doc.capabilities.find(item => item.capability === pending['intention.capability']); if (existing) existing.rationale = pending['intention.rationale']; else doc.capabilities.push({ id: `capability-${doc.capabilities.length + 1}`, capability: pending['intention.capability'], rationale: pending['intention.rationale'], status: 'active' }); }, ['intention.capability','intention.rationale']);
        if (section === 'decision' && ['decision.statement','decision.rationale','decision.role','decision.at'].every(key => pending[key]?.trim())) return change(doc => { doc.decisions ??= []; doc.decisions.push({ id: `decision-${doc.decisions.length + 1}`, statement: pending['decision.statement'], rationale: pending['decision.rationale'], responsibleRole: pending['decision.role'], decidedAt: pending['decision.at'], ...(pending['decision.value'] ? { selectedValue: pending['decision.value'] } : {}), shareable: false, status: 'active' }); }, ['decision.statement','decision.rationale','decision.role','decision.at','decision.value']);
        if (section === 'importDisposition' && pending['importDisposition.id'] && pending['importDisposition.statement']?.trim()) return change(doc => { doc.technical ??= {}; doc.technical.importDispositions ??= []; doc.technical.importDispositions.push({ attachmentId: pending['importDisposition.id'], statement: pending['importDisposition.statement'] }); }, ['importDisposition.id','importDisposition.statement']);
        if (section === 'revoke' && pending['revoke.reason']?.trim() && (state.document.history?.acceptances ?? []).some(item => item.id === pending['revoke.acceptance'] && !item.revokedAt)) return change(doc => { const record = doc.history.acceptances.find(item => item.id === pending['revoke.acceptance']); record.revokedAt = '2026-01-01T00:00:00Z'; record.revokedReason = pending['revoke.reason']; }, ['revoke.acceptance','revoke.reason']);
        const key = section === 'discovery' ? 'discovery.notes' : section === 'technical' ? 'technical.operatingNotes' : section === 'delivery' ? 'delivery.supportRole' : null;
        if (!key || !Object.hasOwn(state.pending, key)) return { ok: false };
        return change(doc => {
          if (section === 'discovery') { doc.discovery ??= { questions: [] }; doc.discovery.interviewNotes = state.pending[key]; }
          else if (section === 'technical') { doc.technical ??= {}; doc.technical.operatingNotes = state.pending[key]; }
          else { doc.delivery ??= {}; if (state.pending[key] === '') delete doc.delivery.supportRole; else doc.delivery.supportRole = state.pending[key]; }
        }, [key]);
      },
      async removeEvidence(id) {
        const doc = state.document;
        if (!(doc?.evidence ?? []).some(item => item.id === id)) return { ok: false };
        if ((doc.links ?? []).some(link => (link.from?.type === 'evidence' && link.from.id === id) || (link.to?.type === 'evidence' && link.to.id === id))) return { ok: false, status: 422, error: 'evidence_referenced' };
        return change(next => { next.evidence = next.evidence.filter(item => item.id !== id); });
      },
      async removeIntention(id) {
        if (!(state.document?.capabilities ?? []).some(item => item.id === id)) return { ok: false };
        return change(doc => { doc.capabilities = doc.capabilities.filter(item => item.id !== id); });
      },
      async addBankQuestion(entry) {
        if (!state.document || typeof entry?.path !== 'string' || !entry.path.trim() || typeof entry.question !== 'string' || !entry.question.trim()) return { ok: false };
        if ((state.document.discovery?.questions ?? []).some(item => item.questionId === entry.path)) return { ok: false, duplicate: true };
        return change(doc => { doc.discovery ??= {}; doc.discovery.questions ??= []; doc.discovery.questions.push({ questionId: entry.path, text: entry.question, applicability: 'undecided' }); });
      },
      async recordAcceptance(verification) {
        const keys = ['acceptance.baselineId','acceptance.audience','acceptance.actorRole','acceptance.actorRef','acceptance.sourceRef','acceptance.disposition','acceptance.conditions'];
        const pending = state.pending;
        const conditions = (pending['acceptance.conditions'] ?? '').split(/\r?\n/).filter(value => value.trim()).map(statement => ({ statement }));
        const record = { baselineId: pending['acceptance.baselineId'], audience: pending['acceptance.audience'], actorRole: pending['acceptance.actorRole'], actorRef: pending['acceptance.actorRef'], sourceRef: pending['acceptance.sourceRef'], disposition: pending['acceptance.disposition'], conditions };
        if (!state.document || Object.keys(pending).some(key => !keys.includes(key)) || ![record.baselineId,record.actorRole,record.actorRef,record.sourceRef].every(value => typeof value === 'string' && value.trim()) || !['internal_full','external_review'].includes(record.audience) || !['accepted','accepted_with_conditions','rejected'].includes(record.disposition) || (record.disposition === 'accepted_with_conditions' ? !conditions.length : conditions.length > 0)) return { ok: false };
        if (verification) record.verified = true;
        return change(doc => { doc.history ??= {}; doc.history.acceptances ??= []; doc.history.acceptances.push(record); }, keys);
      },
      async createBaseline() {
        if (!state.document || Object.keys(state.pending).length) return { ok: false };
        return change(doc => { doc.history ??= {}; doc.history.baselines ??= []; doc.history.baselines.push({ id: `baseline-${doc.history.baselines.length + 1}` }); });
      },
    });
  }
  return { createTestAdapter };
}));
