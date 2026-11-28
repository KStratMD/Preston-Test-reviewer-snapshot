import { q7Cases, q7Fields, q7Setup } from './q7-support';

const submit = (adapter, section: string) => section === 'acceptance' ? adapter.recordAcceptance() : adapter.applySection(section);
const fill = (adapter, fields: Record<string, string>) => { for (const [key, value] of Object.entries(fields)) adapter.setPending(key, value); };

describe.each(q7Cases)('ordinary Q7 $section lifecycle guards', entry => {
  test.each(['conflict', 'uncertain'])('retains input and blocks further edits after %s', async kind => {
    const f = q7Setup(); const before = f.adapter.snapshot().document; const fields = q7Fields(before, entry);
    fill(f.adapter, fields);
    f.respond(async () => { if (kind === 'uncertain') throw new Error('lost response'); return { ok: false, status: 409, json: async () => ({ ok: false, error: 'session_changed' }) }; });
    expect((await submit(f.adapter, entry.section)).ok).toBe(false);
    expect(f.adapter.snapshot()).toMatchObject({ document: before, pending: fields, blocked: kind });
    expect((await submit(f.adapter, entry.section)).ok).toBe(false); expect(f.calls).toHaveLength(1);
  });
  test('refuses an invalid target or empty applicability reason without dropping inputs', async () => {
    const f = q7Setup(); const before = f.adapter.snapshot().document; const fields = q7Fields(before, entry);
    if (entry.section === 'technicalApplicability') fields['technicalApplicability.reason'] = '';
    else fields[entry.section === 'acceptance' ? 'acceptance.supersedes' : `${entry.section}.id`] = 'missing_ffffffff';
    fill(f.adapter, fields);
    expect((await submit(f.adapter, entry.section)).ok).toBe(false);
    expect(f.adapter.snapshot()).toMatchObject({ document: before, pending: fields });
  });
  if (entry.section !== 'acceptance') test('preserves evidence until the ordinary shell explicitly clears it', async () => {
    const f = q7Setup(); const before = f.adapter.snapshot().document; const fields = q7Fields(before, entry); fill(f.adapter, fields);
    f.respond(async () => ({ ok: false, status: 409, json: async () => ({ ok: false, error: 'evidence_present' }) }));
    expect(await submit(f.adapter, entry.section)).toMatchObject({ ok: false, evidencePresent: true });
    expect(f.adapter.snapshot()).toMatchObject({ document: before, pending: fields, blocked: null });
  });
});

test('technical applicability removes only the chosen marker and preserves the other section', async () => {
  const f = q7Setup();
  fill(f.adapter, q7Cases.find(entry => entry.section === 'technicalApplicability')!.fields); expect(await f.adapter.applySection('technicalApplicability')).toEqual({ ok: true });
  fill(f.adapter, { 'technicalApplicability.section': 'integration_design', 'technicalApplicability.value': 'applicable', 'technicalApplicability.reason': '' });
  expect(await f.adapter.applySection('technicalApplicability')).toEqual({ ok: true });
  expect(f.adapter.snapshot().document.technical.notApplicable).toEqual([{ section: 'mapping_tests', reason: 'Existing reason' }]);
});

test.each(q7Cases.filter(entry => entry.edit))('$section refuses text longer than the engagement schema permits', async entry => {
  const f = q7Setup(); const fields = q7Fields(f.document(), entry);
  const key = entry.section === 'technicalApplicability' ? 'technicalApplicability.reason' : Object.keys(entry.fields)[0];
  fields[key] = 'x'.repeat(20001); fill(f.adapter, fields);
  expect((await f.adapter.applySection(entry.section)).ok).toBe(false);
  expect(f.calls).toHaveLength(0); expect(f.adapter.snapshot().pending[key]).toHaveLength(20001);
});
