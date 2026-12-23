const resume = require('../../../../src/blueprint/workbench/ui/resume.js') as {
  describeImport(result: unknown, openRevision: number): string;
  savePrompt(before: Counts | null, after: Counts): string | null;
  compareText(result: unknown, state: { session?: { revision: number }; snapshot?: { digest: string } }): string;
  planNextStep(ctx: Record<string, unknown>): {
    action: string;
    reason: string;
    target: string;
    finding?: unknown;
    stepIndex: number;
    stepTotal: number;
    phase: string;
  };
  compareSavedCopy(
    expected: { sessionId: string; revision: number; saveId: string; sha256Hex: string; byteLength: number; hasDates?: boolean } | null,
    current: { sessionId: string; revision: number },
    candidate: { bytes: Uint8Array; sha256Hex: string; maxBytes?: number }
  ): { verdict: 'match' | 'different' | 'unreadable'; message: string };
};
interface Counts { baselines: number; acceptances: number; responses: number; records?: number; generation?: number }

const file = (verdict: string | null, differences: string[] = []) => ({ comparison: verdict && { verdict, differences }, summary: { revision: 9 } });

describe('what a compared file is', () => {
  it.each([
    [file('identical'), /same as the open draft/],
    [file('newer', ['scope']), /revision 9.*revision 7.*later revision number/],
    [file('older', ['scope']), /revision 9.*revision 7.*earlier revision number/],
    [file('conflict', ['scope', 'context']), /same revision number.*different content/],
    [file('different_engagement'), /different engagement/],
    [file(null), /could not be compared/],
  ])('says it in words and leaves the choice to a person %#', (result, text) => {
    const line = resume.describeImport(result, 7);
    expect(line).toMatch(text);
    expect(line).not.toMatch(/_/);
  });

  it('names the parts that differ and never recommends one copy', () => {
    const line = resume.describeImport(file('conflict', ['context', 'history.baselines', 'scope']), 7);
    expect(line).toContain('engagement details, baselines and scope');
    expect(line).toContain('Nothing was changed');
    expect(line).not.toMatch(/should|recommend/i);
  });
});

it('withdraws a comparison once the draft has changed', () => {
  const result = { ...file('identical'), snapshot: { digest: 'a' } };
  expect(resume.compareText(result, { session: { revision: 7 }, snapshot: { digest: 'a' } })).toMatch(/same as the open draft/);
  expect(resume.compareText(result, { session: { revision: 8 }, snapshot: { digest: 'b' } })).toBe('The draft changed after this file was compared, so the comparison no longer holds. Cancel it and analyze the file again before you choose.');
});

describe('when to ask for a private save', () => {
  const none = { baselines: 0, acceptances: 0, responses: 0 };
  it.each([
    [{ ...none, baselines: 1 }, /baseline/],
    [{ ...none, acceptances: 1 }, /client's response/],
    [{ ...none, responses: 2 }, /answers/],
  ])('asks after a freeze, a recorded response and new answers %#', (after, text) => {
    expect(resume.savePrompt(none, after)).toMatch(text);
  });
  it('asks after new questions or unknowns, and says when a file replaced the draft', () => {
    expect(resume.savePrompt({ ...none, records: 1 }, { ...none, records: 3 })).toMatch(/discovery records/);
    expect(resume.savePrompt({ ...none, generation: 0 }, { ...none, acceptances: 1, baselines: 1, generation: 1 })).toMatch(/^You replaced the draft from a file\./);
  });
  it('says nothing when a session has just opened or nothing was added', () => {
    expect(resume.savePrompt(null, { ...none, baselines: 1 })).toBeNull();
    expect(resume.savePrompt({ ...none, responses: 2 }, { ...none, responses: 1 })).toBeNull();
  });
});

describe('Bet 4: planNextStep guided engagement progression', () => {
  const base = {
    goal: 'first_review',
    uncertain: false,
    pendingFieldCount: 0,
    pendingSave: false,
    firstBusinessFinding: null,
    resumeReviewed: true,
    dirty: false,
    baselineCount: 0,
    latestBaselineChanged: false,
    selectedAudience: '',
    packageGenerated: false,
    packageDownloaded: false,
    hasAcceptance: false,
  };

  it('surfaces uncertainty, pending typed edits, and pending download confirmation first', () => {
    expect(resume.planNextStep({ ...base, uncertain: true, pendingFieldCount: 2, pendingSave: true }).target).toBe('inspect-session');
    expect(resume.planNextStep({ ...base, pendingFieldCount: 2, pendingSave: true }).target).toBe('pending-fields');
    expect(resume.planNextStep({ ...base, pendingSave: true, dirty: true }).target).toBe('save-private-heading');
  });

  it('guides a complete first review from Purpose through save, freeze, audience, generate, review and handoff', () => {
    const s1 = resume.planNextStep({ ...base, firstBusinessFinding: { code: 'purpose_missing', message: 'Purpose is empty' } });
    expect(s1.action).toBe('Fill in Purpose');
    expect(s1.target).toBe('context-form');

    const s2 = resume.planNextStep({ ...base, dirty: true });
    expect(s2.action).toBe('Save private work');
    expect(s2.target).toBe('save-private-heading');

    const s3 = resume.planNextStep({ ...base, baselineCount: 0 });
    expect(s3.action).toBe('Freeze a baseline');
    expect(s3.target).toBe('freeze-heading');

    const s4 = resume.planNextStep({ ...base, baselineCount: 1, selectedAudience: '' });
    expect(s4.action).toBe('Choose who will read the package');
    expect(s4.target).toBe('package-audience');
    expect(s4.reason).toMatch(/never sets the audience/i);

    const s5 = resume.planNextStep({ ...base, baselineCount: 1, selectedAudience: 'external_review', packageGenerated: false });
    expect(s5.action).toBe('Generate and review the package');
    expect(s5.target).toBe('generate-package');

    const s6 = resume.planNextStep({ ...base, baselineCount: 1, selectedAudience: 'external_review', packageGenerated: true, packageDownloaded: false });
    expect(s6.action).toBe('Review files and download package');
    expect(s6.target).toBe('package-reader');

    const s7 = resume.planNextStep({ ...base, baselineCount: 1, selectedAudience: 'external_review', packageGenerated: true, packageDownloaded: true, acceptanceStatus: 'none_recorded' });
    expect(s7.action).toBe('Prepare handoff or formal issue');
    expect(s7.target).toBe('delivery-panel');
  });

  it('prompts to freeze an updated baseline when the draft changed after the latest baseline', () => {
    const step = resume.planNextStep({ ...base, baselineCount: 1, latestBaselineChanged: true, selectedAudience: 'external_review' });
    expect(step.action).toBe('Freeze an updated baseline');
    expect(step.target).toBe('freeze-heading');
  });

  it('prompts to review where a colleague file stands when pickup_colleague goal is chosen', () => {
    const step = resume.planNextStep({ ...base, goal: 'pickup_colleague', resumeReviewed: false, dirty: false });
    expect(step.action).toBe('Check where this file stands');
    expect(step.target).toBe('resume-panel');
  });
});

describe('Bet 5: compareSavedCopy exact-byte verification', () => {
  const { createHash } = require('node:crypto');
  const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  const wrapped = Buffer.from(JSON.stringify({ format: 'squire-blueprint-private-working-file', document: { rev: 2 }, privateDates: [{ key: 'k1', dueDate: '2030-01-15' }] }), 'utf8');
  const wrappedEditedDate = Buffer.from(JSON.stringify({ format: 'squire-blueprint-private-working-file', document: { rev: 2 }, privateDates: [{ key: 'k1', dueDate: '2030-02-20' }] }), 'utf8');
  const expected = { sessionId: 'sess_1', revision: 2, saveId: 'a'.repeat(64), sha256Hex: hash(wrapped), byteLength: wrapped.length, hasDates: true };

  it('returns match only when exact bytes, session, and revision all match', () => {
    const res = resume.compareSavedCopy(expected, { sessionId: 'sess_1', revision: 2 }, { bytes: wrapped, sha256Hex: hash(wrapped) });
    expect(res.verdict).toBe('match');
    expect(res.message).toMatch(/match/i);
    expect(res.message).toMatch(/not changed/i);
  });

  it('returns different when the dates wrapper changes even if inner document is identical', () => {
    const res = resume.compareSavedCopy(expected, { sessionId: 'sess_1', revision: 2 }, { bytes: wrappedEditedDate, sha256Hex: hash(wrappedEditedDate) });
    expect(res.verdict).toBe('different');
    expect(res.message).toMatch(/older or different/i);
  });

  it('returns different when the open draft advanced to a newer revision', () => {
    const res = resume.compareSavedCopy(expected, { sessionId: 'sess_1', revision: 3 }, { bytes: wrapped, sha256Hex: hash(wrapped) });
    expect(res.verdict).toBe('different');
    expect(res.message).toMatch(/older or different/i);
  });

  it('returns unreadable for malformed JSON or empty bytes', () => {
    const bad = Buffer.from('{not json', 'utf8');
    const res = resume.compareSavedCopy(expected, { sessionId: 'sess_1', revision: 2 }, { bytes: bad, sha256Hex: hash(bad) });
    expect(res.verdict).toBe('unreadable');
    expect(res.message).toMatch(/unreadable/i);

    const empty = Buffer.alloc(0);
    expect(resume.compareSavedCopy(expected, { sessionId: 'sess_1', revision: 2 }, { bytes: empty, sha256Hex: hash(empty) }).verdict).toBe('unreadable');
  });
});

describe('R3 Defect 2: authoritative handoff guidance and download-request wording', () => {
  const baseDoc = {
    history: {
      baselines: [{ id: 'bl_1' }, { id: 'bl_2' }],
      acceptances: [{ id: 'acc_2', baselineId: 'bl_2', audience: 'external_review', disposition: 'accepted' }],
    },
  };

  it('never reports approval for any blocked acceptance status or bare hasAcceptance boolean without authoritative readiness', () => {
    const expectedByStatus: Array<[string, RegExp, string]> = [
      ['rejected', /Review rejected response/i, 'acceptance-baseline'],
      ['conditional', /Address open acceptance conditions/i, 'condition-select'],
      ['awaiting_reconfirmation', /Record unconditional reconfirmation/i, 'acceptance-baseline'],
      ['revoked_or_superseded', /Record current client response/i, 'acceptance-baseline'],
      ['audience_digest_mismatch', /Review package and acceptance/i, 'readiness-heading'],
      ['audience_digest_unavailable', /Review package and acceptance/i, 'readiness-heading'],
      ['draft_changed_since_baseline', /Freeze an updated baseline/i, 'freeze-heading'],
    ];
    for (const [code, actionPattern, expectedTarget] of expectedByStatus) {
      const status = resume.resolveSelectedAcceptanceStatus({
        readiness: { stages: { scope_acceptance_recorded: { status: 'blocked', findings: [{ code }] } } },
        document: baseDoc,
        selectedBaselineId: 'bl_2',
        selectedAudience: 'external_review',
      });
      expect(status).toBe(code);
      const step = resume.planNextStep({
        baselineCount: 2,
        selectedAudience: 'external_review',
        packageGenerated: true,
        packageDownloadRequested: true,
        acceptanceStatus: status,
      });
      expect(step.action).toMatch(actionPattern);
      expect(step.target).toBe(expectedTarget);
      expect(step.reason).not.toMatch(/Unconditional external acceptance is current/i);
      expect(step.reason).not.toMatch(/All core steps are complete/i);
    }

    // Bare hasAcceptance: true WITHOUT authoritative acceptanceStatus must default to neutral unavailable guidance
    const bareBoolStep = resume.planNextStep({
      baselineCount: 2,
      selectedAudience: 'external_review',
      packageGenerated: true,
      packageDownloadRequested: true,
      hasAcceptance: true,
    });
    expect(bareBoolStep.action).toMatch(/Review milestones and version status/i);
    expect(bareBoolStep.target).toBe('readiness-heading');
    expect(bareBoolStep.reason).toMatch(/unavailable/i);
    expect(bareBoolStep.reason).not.toMatch(/Unconditional external acceptance is current/i);
  });

  it('returns neutral review guidance when readiness is unavailable or an older baseline is selected despite a newer accepted baseline', () => {
    const olderStatus = resume.resolveSelectedAcceptanceStatus({
      readiness: { stages: { scope_acceptance_recorded: { status: 'met', findings: [] } } },
      document: baseDoc,
      selectedBaselineId: 'bl_1',
      selectedAudience: 'external_review',
    });
    expect(olderStatus).toBe('older_baseline_selected');
    const olderStep = resume.planNextStep({
      baselineCount: 2,
      selectedAudience: 'external_review',
      packageGenerated: true,
      packageDownloadRequested: true,
      acceptanceStatus: olderStatus,
    });
    expect(olderStep.reason).not.toMatch(/All core steps are complete/i);
    expect(olderStep.reason).toMatch(/earlier baseline|selected version/i);

    const unavailableStatus = resume.resolveSelectedAcceptanceStatus({
      readiness: null,
      document: baseDoc,
      selectedBaselineId: 'bl_2',
      selectedAudience: 'external_review',
    });
    expect(unavailableStatus).toBe('unavailable');
    const unavailableStep = resume.planNextStep({
      baselineCount: 2,
      selectedAudience: 'external_review',
      packageGenerated: true,
      packageDownloadRequested: true,
      acceptanceStatus: unavailableStatus,
    });
    expect(unavailableStep.reason).not.toMatch(/All core steps are complete/i);
    expect(unavailableStep.reason).toMatch(/unavailable|review/i);
  });

  it('distinguishes download request from proof of storage and keeps Internal wording explicit', () => {
    const extPending = resume.planNextStep({
      baselineCount: 1,
      selectedAudience: 'external_review',
      packageGenerated: true,
      packageDownloadRequested: true,
      acceptanceStatus: 'none_recorded',
    });
    expect(extPending.reason).toMatch(/download was requested/i);
    expect(extPending.reason).toMatch(/confirm you stored/i);
    expect(extPending.reason).not.toMatch(/All core steps are complete/i);

    const internalStep = resume.planNextStep({
      baselineCount: 1,
      selectedAudience: 'internal_full',
      packageGenerated: true,
      packageDownloadRequested: true,
      acceptanceStatus: 'none_recorded',
    });
    expect(internalStep.reason).toMatch(/Squire only/i);
    expect(internalStep.reason).toMatch(/do not send to a client/i);
    expect(internalStep.reason).toMatch(/download was requested/i);
    expect(internalStep.reason).not.toMatch(/All core steps are complete/i);

    const acceptedStatus = resume.resolveSelectedAcceptanceStatus({
      readiness: { stages: { scope_acceptance_recorded: { status: 'met', findings: [] } } },
      document: baseDoc,
      selectedBaselineId: 'bl_2',
      selectedAudience: 'external_review',
    });
    expect(acceptedStatus).toBe('accepted');
    const acceptedStep = resume.planNextStep({
      baselineCount: 2,
      selectedAudience: 'external_review',
      packageGenerated: true,
      packageDownloadRequested: true,
      acceptanceStatus: acceptedStatus,
    });
    expect(acceptedStep.reason).toMatch(/Unconditional external acceptance is current/i);
    expect(acceptedStep.reason).toMatch(/confirm you stored|verify you stored/i);
  });
});

describe('R3 Defect 3: compareSavedCopy binds verdict to checked file name and revision', () => {
  const { createHash } = require('node:crypto');
  const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  const good = Buffer.from(JSON.stringify({ document: { rev: 2 } }), 'utf8');
  const expected = { sessionId: 'sess_1', revision: 2, saveId: 'b'.repeat(64), sha256Hex: hash(good), byteLength: good.length, hasDates: false };

  it('includes fileName, checkedRevision and expectedRevision on match, different, and unreadable verdicts', () => {
    const m = resume.compareSavedCopy(expected, { sessionId: 'sess_1', revision: 2 }, { bytes: good, sha256Hex: hash(good), fileName: 'northwind-r2.json' });
    expect(m.verdict).toBe('match');
    expect(m.fileName).toBe('northwind-r2.json');
    expect(m.checkedRevision).toBe(2);
    expect(m.expectedRevision).toBe(2);
    expect(m.message).toContain('northwind-r2.json');

    const bad = Buffer.from('{broken', 'utf8');
    const u = resume.compareSavedCopy(expected, { sessionId: 'sess_1', revision: 2 }, { bytes: bad, sha256Hex: hash(bad), fileName: 'broken.json' });
    expect(u.verdict).toBe('unreadable');
    expect(u.fileName).toBe('broken.json');
    expect(u.checkedRevision).toBe(2);
    expect(u.message).toContain('broken.json');

    // Valid unequal JSON -> different with filename + revisions
    const other = Buffer.from(JSON.stringify({ document: { rev: 1 } }), 'utf8');
    const diff = resume.compareSavedCopy(expected, { sessionId: 'sess_1', revision: 2 }, { bytes: other, sha256Hex: hash(other), fileName: 'older-copy.json' });
    expect(diff.verdict).toBe('different');
    expect(diff.fileName).toBe('older-copy.json');
    expect(diff.checkedRevision).toBe(2);
    expect(diff.expectedRevision).toBe(2);

    // Open draft advanced to a newer revision -> different
    const staleRev = resume.compareSavedCopy(expected, { sessionId: 'sess_1', revision: 3 }, { bytes: good, sha256Hex: hash(good), fileName: 'northwind-r2.json' });
    expect(staleRev.verdict).toBe('different');
    expect(staleRev.checkedRevision).toBe(3);
    expect(staleRev.expectedRevision).toBe(2);
  });

  it('R3 B2-3: rejects a same-revision replacement draft when snapshotGeneration or snapshotDigest changed', () => {
    const bound = { ...expected, snapshotGeneration: 1, snapshotDigest: 'd'.repeat(64) };
    const replacedGen = resume.compareSavedCopy(bound, { sessionId: 'sess_1', revision: 2, snapshotGeneration: 2, snapshotDigest: 'e'.repeat(64) }, { bytes: good, sha256Hex: hash(good), fileName: 'northwind-r2.json' });
    expect(replacedGen.verdict).toBe('different');
    expect(replacedGen.fileName).toBe('northwind-r2.json');
    expect(replacedGen.message).toMatch(/replaced|different draft/i);
  });
});
