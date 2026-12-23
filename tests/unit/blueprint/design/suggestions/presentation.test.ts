import { createCatalogView } from '../../../../../src/blueprint/design/binding';
import { createDesignSuggestionAdapter, type DesignSuggestionAdapter } from '../../../../../src/blueprint/design/suggestions/adapter';
import { installNetworkGuard } from '../networkGuard';
import { fixture, setupDocument, body, direct, drain, success, hex, presentation } from './fixtures';

it('gives the trusted presenter the bound mapping identity without adding wire authority', async () => {
  const restore = installNetworkGuard();
  try {
    const base = setupDocument(), document = structuredClone(base.doc), secondId = `map_${hex(2)}`;
    document.technical.mappings.push({ ...structuredClone(document.technical.mappings[0]), id: secondId });
    expect(document.technical.mappings[0].fieldMappings).toEqual(document.technical.mappings[1].fieldMappings);
    const descriptor = createDesignSuggestionAdapter({ mode: 'replay', clock: { now: () => 0, schedule: () => () => undefined }, script: { format: 'blueprint-design-replay', schemaVersion: 1, scriptId: 'presentation', provenance: 'scripted_mock', entries: [] } }).descriptor;
    const adapter: DesignSuggestionAdapter = { descriptor, suggest: async () => ({ kind: 'ok', body: body([direct()]) }) };
    const seen: unknown[] = [];
    const f = fixture({ doc: document, adapter, presenter: (_current, _projection, mappingId) => { seen.push(mappingId); return presentation; } });
    const bindings = { [document.technical.objects[0].id]: { systemKey: 'synthetic', objectKey: 'source-OBJECT-ID-SENTINEL' }, [document.technical.objects[1].id]: { systemKey: 'synthetic', objectKey: 'target-OBJECT-ID-SENTINEL' } };
    f.host.change({ view: createCatalogView(document, base.catalog, base.view.catalogDigest, bindings) });
    const p = success(await f.session.previewRequest({ kind: 'request', mappingId: secondId, optInKeys: ['s002', 't002'], ...f.expected() }, f.fence));
    const started = success(await f.session.request({ requestPreviewId: p.requestPreviewId, requestDigest: p.requestDigest, ...f.expected() }, f.fence));
    await drain();
    const selected = success(await f.session.previewSelection({ kind: 'selection', attemptId: started.attemptId, suggestionIds: ['g01'], ...f.expected() }, f.fence));
    expect(seen).toEqual([secondId]);
    expect(Object.keys(selected).sort()).toEqual(['ok', 'context', 'kind', 'attemptId', 'selectionPreviewId', 'selectionDigest', 'suggestionIds', 'fieldMappings', 'diagnostics'].sort());
    expect(selected).not.toHaveProperty('mappingId');
  } finally { restore(); }
});
