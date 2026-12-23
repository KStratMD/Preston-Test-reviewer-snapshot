import { deepFreeze, type DeepReadonly } from '../../../../../src/blueprint/discovery/limits';
import { canonicalize, digestCanonical } from '../../../../../src/blueprint/engagement/canonical';
import { EngagementDocumentSchema, type EngagementDocument } from '../../../../../src/blueprint/engagement/document';
import { checkDocumentBounds } from '../../../../../src/blueprint/engagement/documentBounds';
import { validateReferences } from '../../../../../src/blueprint/engagement/references';
import { createCatalogView } from '../../../../../src/blueprint/design/binding';
import { parseCatalog, type CatalogField } from '../../../../../src/blueprint/design/catalog';
import type { DesignClock } from '../../../../../src/blueprint/design/limits';
import { createDesignSuggestionAdapter, type DesignSuggestionAdapter } from '../../../../../src/blueprint/design/suggestions/adapter';
import { createSuggestionSession, createSuggestionState } from '../../../../../src/blueprint/design/suggestions/pending';
import { buildSuggestionRequest, previewSuggestionRequest } from '../../../../../src/blueprint/design/suggestions/request';
import { SuggestionHostError, SuggestionCommitDeadlineError, type SuggestionTransition, type SuggestionHostState, type SuggestionSessionHost, type HostFence, type Suggestion, type SuggestionResult } from '../../../../../src/blueprint/design/suggestions/types';
import { emptyEngagement, syntheticEngagement, hex, T0 } from '../../engagement/fixtures';

export { T0, hex, syntheticEngagement };
export const mappingId = `map_${hex(1)}`;
export const presentation: { before: never[]; beforeOmitted: number; after: never[]; afterOmitted: number } = { before: [], beforeOmitted: 0, after: [], afterOmitted: 0 };
export function success<T extends { ok: true }>(result: SuggestionResult<T>): T {
  if (result.ok === false) throw Error(JSON.stringify(result));
  return result;
}
export class Clock implements DesignClock {
  time = 1000;
  private jobs: { at: number; run: () => void; live: boolean }[] = [];
  now = () => this.time;
  schedule = (ms: number, run: () => void) => {
    const job = { at: this.time + ms, run, live: true }; this.jobs.push(job);
    return () => { job.live = false; };
  };
  advance(ms: number, deliver = true) { this.time += ms; if (deliver) this.flush(); }
  flush() {
    for (;;) {
      const job = this.jobs.filter(j => j.live && j.at <= this.time).sort((a, b) => a.at - b.at)[0];
      if (!job) return;
      job.live = false; job.run();
    }
  }
  fireEvenCancelled() { for (const job of [...this.jobs]) job.run(); }
}
export const drain = async () => { for (let i = 0; i < 24; i++) await Promise.resolve(); };
let sequence = 0;
export function field(path: string, enumValues: string[] | null = null): CatalogField {
  return { path, type: enumValues ? 'enum' : 'string', required: false, key: false, readOnly: null, maxLength: null, enumValues, description: 'CATALOG-DESCRIPTION-SENTINEL', referenceObject: null };
}
export function setupDocument(targetPath = 'state', doc = syntheticEngagement()) {
  const source = [field('name'), field('state', ['open', 'closed']), field('extra')];
  const target = [field('externalId'), field(targetPath, ['OPEN', 'CLOSED']), field('extra')];
  const parsed = parseCatalog({ format: 'squire-schema-catalog', catalogSchemaVersion: 1, catalogId: 'catalog-SENTINEL', label: 'CATALOG-LABEL-SENTINEL', origin: 'synthetic', systems: [{ systemKey: 'synthetic', label: 'Synthetic', objects: [
    { objectKey: 'source-OBJECT-ID-SENTINEL', apiObject: 'Order', fields: source },
    { objectKey: 'target-OBJECT-ID-SENTINEL', apiObject: 'salesorder', fields: target },
  ] }] });
  if (parsed.ok === false) throw Error('catalog fixture');
  const bindings = { [doc.technical.objects[0].id]: { systemKey: 'synthetic', objectKey: 'source-OBJECT-ID-SENTINEL' }, [doc.technical.objects[1].id]: { systemKey: 'synthetic', objectKey: 'target-OBJECT-ID-SENTINEL' } };
  const view = createCatalogView(doc, parsed.catalog, parsed.digest, bindings);
  return { doc, view, catalog: parsed.catalog, source, target };
}

/** Use host-generated ID formats for the Workbench's live AI consent guard. */
export function setupLiveMappingDocument() {
  const fixture = syntheticEngagement();
  const hostId = (id: string) => id.replace(/_([a-f0-9]{8})$/, '_00000000$1');
  const doc = emptyEngagement(hostId(fixture.engagementId));
  doc.context = { ...fixture.context, purpose: 'SYNTHETIC-PRIVATE-ENGAGEMENT-PURPOSE' };
  doc.technical.systems = fixture.technical.systems.map(system => ({ ...system, id: hostId(system.id) }));
  doc.technical.objects = fixture.technical.objects.map(object => ({
    ...object, id: hostId(object.id), systemId: hostId(object.systemId),
  }));
  const [source, target] = doc.technical.objects;
  doc.technical.mappings = fixture.technical.mappings.map(mapping => ({
    ...mapping, id: hostId(mapping.id), sourceObjectId: source.id, targetObjectId: target.id,
  }));
  return setupDocument('state', doc);
}
export const direct = (suggestionId = 'g01', targetFieldKey = 't002', sourceFieldKey = 's002'): Suggestion => ({ suggestionId, kind: 'field_mapping', sourceFieldKey, targetFieldKey, transformationType: 'direct', rationale: 'RATIONALE-SENTINEL <img src=x>' });
export const lookup = (): Suggestion => ({ ...direct(), transformationType: 'lookup', lookup: { entries: [{ from: 'open', to: 'OPEN' }], defaultValue: 'CLOSED' } });
export const body = (suggestions: Suggestion[] = [direct()]) => ({ responseVersion: 1, suggestions });
export function requestFixture(optInKeys: string[] = []) {
  const f = setupDocument(); const preview = previewSuggestionRequest(f.doc, mappingId, f.view);
  if (preview.ok === false) throw Error('request preview fixture');
  const built = buildSuggestionRequest(preview.preview, optInKeys);
  if (built.ok === false) throw Error('request fixture');
  return { ...f, ...built, preview: preview.preview };
}

/** The test host models the privileged synchronous install boundary, not an HTTP route. */
export class Host implements SuggestionSessionHost {
  state: SuggestionHostState;
  private queue = Promise.resolve();
  private readonly instance: string;
  private readonly sessionId: string;
  failInstall = false;
  validationAdvanceMs = 0;
  afterTransition?: () => void;
  calls = 0;
  constructor(readonly clock: Clock, doc: DeepReadonly<EngagementDocument> = setupDocument().doc, view = setupDocument().view, private readonly derive?: (document: DeepReadonly<EngagementDocument>, sessionId: string, generation: number) => { documentDigest: string; snapshot: { digest: string; generation: number } }) {
    const id = ++sequence;
    this.sessionId = `session-${id}`;
    this.state = { sessionId: this.sessionId, sessionInstanceId: `instance-${id}`, mutationEpoch: 1, documentGeneration: 0, document: doc, ...this.identity(doc, 0), view, catalogDigest: view.catalogDigest, catalogGeneration: 1, bindingsDigest: view.bindingsDigest, bindingsGeneration: 1, lifecycle: 'live', expiresAt: 10000000, technicalChecks: {}, contractValidation: undefined, suggestionState: createSuggestionState() };
    this.instance = this.state.sessionInstanceId;
  }
  private identity(document: DeepReadonly<EngagementDocument>, generation: number) {
    return this.derive ? this.derive(document, this.sessionId, generation) : { documentDigest: digestCanonical(document), snapshot: { digest: digestCanonical({ sessionId: this.sessionId, document }), generation } };
  }
  committedIdentity(document: DeepReadonly<EngagementDocument>) { return this.identity(document, this.state.documentGeneration); }
  change(patch: Partial<SuggestionHostState>) { this.state = { ...this.state, ...patch }; }
  replaceDocument(document: DeepReadonly<EngagementDocument>, generation = this.state.documentGeneration + 1) {
    this.change({ document, documentGeneration: generation, ...this.identity(document, generation) });
  }
  transact<T>(fence: HostFence, transition: (current: DeepReadonly<SuggestionHostState>) => SuggestionTransition<T>): Promise<T> {
    const work = this.queue.then(() => {
      const current = this.state;
      const live = () => {
        if (this.state !== current || current.sessionInstanceId !== this.instance || current.lifecycle !== 'live' || this.clock.now() >= current.expiresAt || fence.signal?.aborted) throw new SuggestionHostError('stale_binding');
        if (fence.epoch !== current.mutationEpoch) throw new SuggestionHostError('mutation_epoch_changed');
      };
      live(); this.calls++;
      deepFreeze(current.document); deepFreeze(current.snapshot); deepFreeze(current.technicalChecks); if (current.contractValidation) deepFreeze(current.contractValidation);
      const proposal = transition(Object.freeze(current));
      if (!proposal || typeof (proposal as unknown as { then?: unknown }).then === 'function') throw Error('thenable transition');
      const deadline = proposal.commitDeadlineAt;
      if (deadline !== undefined && (typeof deadline !== 'number' || !Number.isFinite(deadline))) throw Error('invalid commit deadline');
      this.afterTransition?.();
      live();
      if (proposal.next.technicalChecks !== current.technicalChecks || proposal.next.contractValidation !== current.contractValidation) throw Error('host evidence override');
      for (const key of ['sessionId', 'sessionInstanceId', 'mutationEpoch', 'documentGeneration', 'catalogDigest', 'catalogGeneration', 'bindingsDigest', 'bindingsGeneration', 'view', 'expiresAt', 'lifecycle'] as const) if (proposal.next[key] !== current[key]) throw Error('host identity override');
      let next = proposal.next;
      if (proposal.next.document !== current.document) {
        if (Object.keys(current.technicalChecks).length || current.contractValidation !== undefined) throw Error('evidence_present');
        const parsed = EngagementDocumentSchema.safeParse(proposal.next.document);
        if (!parsed.success || checkDocumentBounds(parsed.data).length || validateReferences(parsed.data).length) throw Error('host validation');
        if (proposal.next.document.revision.number !== current.document.revision.number + 1) throw Error('revision');
        if (canonicalize(proposal.next.document.history) !== canonicalize(current.document.history)) throw Error('history changed');
        const identity = this.committedIdentity(proposal.next.document);
        if (proposal.next.documentDigest !== identity.documentDigest || proposal.next.snapshot.digest !== identity.snapshot.digest || proposal.next.snapshot.generation !== identity.snapshot.generation) throw Error('document snapshot mismatch');
        next = { ...proposal.next, ...identity };
      }
      // Simulates time spent by trusted admission/size validation without a callback.
      this.clock.advance(this.validationAdvanceMs, false);
      if (this.failInstall) throw Error('synthetic install failure');
      if (deadline !== undefined && this.clock.now() >= deadline) throw new SuggestionCommitDeadlineError();
      live();
      // No callbacks, await or queue release after these final checks.
      this.state = next;
      return proposal.value;
    });
    this.queue = work.then((): void => undefined, (): void => undefined);
    return work;
  }
}
export function fixture(options: { adapter?: DesignSuggestionAdapter; presenter?: (...args: unknown[]) => unknown; doc?: DeepReadonly<EngagementDocument>; targetPath?: string; derive?: (document: DeepReadonly<EngagementDocument>, sessionId: string, generation: number) => { documentDigest: string; snapshot: { digest: string; generation: number } } } = {}) {
  const clock = new Clock(); const f = setupDocument(options.targetPath); const host = new Host(clock, options.doc ?? f.doc, f.view, options.derive);
  const projected = previewSuggestionRequest(host.state.document, mappingId, f.view);
  if (projected.ok === false) throw Error('host projection fixture');
  const r = buildSuggestionRequest(projected.preview, ['s002', 't002']);
  if (r.ok === false) throw Error('host request fixture');
  const adapter = options.adapter ?? createDesignSuggestionAdapter({ mode: 'replay', clock, script: { format: 'blueprint-design-replay', schemaVersion: 1, scriptId: 'synthetic-task10', provenance: 'scripted_mock', entries: Array.from({ length: 10 }, (_, n) => ({ requestDigest: r.requestDigest, attempt: n + 1, delayMs: 0, ignoreAbort: false, outcome: { kind: 'response', body: body([lookup(), direct('g02', 't003', 's003')]) } })) } });
  let ids = (++sequence) * 1000; let evidence = 5000;
  const authoring = { now: () => T0, newId: (prefix: string) => `${prefix}_${hex(evidence++)}` };
  const session = createSuggestionSession(host, { adapter, clock, newId: () => (++ids).toString(16).padStart(64, '0'), presentSelection: options.presenter ?? (() => presentation), authoring });
  const fence = { epoch: 1 };
  const expected = () => ({ expectedRevision: host.state.document.revision.number, expectedSnapshot: host.state.snapshot });
  const preview = () => session.previewRequest({ kind: 'request', mappingId, optInKeys: ['s002', 't002'], ...expected() }, fence);
  const start = async () => {
    const p = success(await preview());
    const dispatched = success(await session.request({ requestPreviewId: p.requestPreviewId, requestDigest: p.requestDigest, ...expected() }, fence));
    await drain(); return dispatched;
  };
  const selection = async (suggestionIds = ['g01']) => {
    const { attemptId } = await start();
    return success(await session.previewSelection({ kind: 'selection', attemptId, suggestionIds, ...expected() }, fence));
  };
  return { clock, host, session, adapter, fence, expected, preview, start, selection, authoring };
}
