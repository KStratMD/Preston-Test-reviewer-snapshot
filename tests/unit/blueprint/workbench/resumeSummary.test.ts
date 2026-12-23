import { buildDecisionQueue } from '../../../../src/blueprint/engagement/decisionQueue';
import { createBaseline } from '../../../../src/blueprint/engagement/baselines';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { projectTechnicalContract } from '../../../../src/blueprint/engagement/contract';
import { deriveReadiness, mappingDesignDigest, type ReadinessInputs } from '../../../../src/blueprint/engagement/readiness';
import { resumeSummary } from '../../../../src/blueprint/workbench/resumeSummary';
import { emptyEngagement, syntheticEngagement, T0 } from '../engagement/fixtures';

const summarize = (doc: EngagementDocument, inputs: ReadinessInputs = {}) => {
  const readiness = deriveReadiness(doc, inputs);
  return resumeSummary(doc, readiness, buildDecisionQueue(doc, readiness));
};
const freeze = (doc: EngagementDocument): EngagementDocument => {
  const made = createBaseline(doc, { now: () => T0, newId: prefix => `${prefix}_feedbeef` });
  if (made.ok === false) throw new Error(made.message);
  return made.document;
};
const kinds = (doc: EngagementDocument, inputs?: ReadinessInputs) => summarize(doc, inputs).recheck.map(row => row.kind);
/** Synthetic content with nothing left to settle, so only the session's own checks decide the result. */
function handoffReady(): EngagementDocument {
  const doc = syntheticEngagement();
  doc.discovery.contradictions[0].state = 'resolved'; doc.scope.unknowns = []; doc.scope.risks[0].disposition = 'accepted';
  doc.delivery.acceptanceCriteria[0].tolerance = { required: true, value: '0' }; doc.technical.objects[1].keyFields = ['externalId'];
  return doc;
}
/** What a session holds after its checks passed. None of it is saved in the engagement file. */
function passed(doc: EngagementDocument): ReadinessInputs {
  const contract = projectTechnicalContract(doc);
  if (contract.ok === false) throw new Error(JSON.stringify(contract.unsupported));
  return {
    technicalChecks: Object.fromEntries(doc.technical.mappings.map(m => [m.id, { mappingId: m.id, coveredDesignDigest: mappingDesignDigest(m), ok: true, goldenPassed: m.goldenCases.length, goldenTotal: m.goldenCases.length, issues: [] }])),
    contractValidation: { coveredContractDigest: contract.digest, ok: true, issues: [] },
  } as unknown as ReadinessInputs;
}

describe('resume summary', () => {
  it('never carries a technical check into a reopened session', () => {
    const doc = handoffReady();
    const before = summarize(doc, passed(doc));
    const reopened = summarize(structuredClone(doc));
    expect(before.currentTechnicalProof).toBe(true);
    expect(before.recheck.some(row => row.kind === 'technical_checks')).toBe(false);
    expect(reopened.currentTechnicalProof).toBe(false);
    expect(reopened.recheck).toContainEqual(expect.objectContaining({ kind: 'technical_checks', refs: expect.arrayContaining([{ type: 'mapping', id: doc.technical.mappings[0].id }]) }));
  });

  it('asks for no technical check when no mapping is selected', () => {
    expect(summarize(emptyEngagement())).toMatchObject({ currentTechnicalProof: false, recheck: [], latestBaseline: null });
  });

  it('names the engagement, the revision and the latest baseline', () => {
    const doc = freeze(syntheticEngagement());
    expect(summarize(doc)).toMatchObject({
      engagementId: doc.engagementId, title: doc.context.title, customerRef: doc.context.customerRef, revision: doc.revision.number, savedAt: doc.revision.savedAt,
      latestBaseline: { id: doc.history.baselines[0].id, createdAt: T0, draftChanged: false },
    });
  });

  it('lists the private companion files to check, and says when the baseline no longer matches', () => {
    const doc = freeze(syntheticEngagement());
    expect(kinds(doc)).toEqual(['technical_checks', 'receipts', 'agenda_dates']);
    doc.context.purpose = 'Changed after the freeze';
    expect(summarize(doc).latestBaseline).toMatchObject({ draftChanged: true });
    expect(kinds(doc)).toEqual(['technical_checks', 'baseline', 'receipts', 'agenda_dates']);
  });

  it('lists every open decision in order, with a link to its record', () => {
    const doc = syntheticEngagement();
    const all = buildDecisionQueue(doc, deriveReadiness(doc, {}));
    const { pending } = summarize(doc);
    expect(pending.map(row => row.key)).toEqual(all.map(row => row.key));
    expect(pending[0]).toEqual({ key: all[0].key, code: all[0].code, subject: all[0].subject, stage: all[0].stage, nextAction: all[0].nextAction, refs: all[0].refs });
  });
});
