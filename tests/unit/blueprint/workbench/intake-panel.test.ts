import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { previewIntake, type IntakePreview } from '../../../../src/blueprint/workbench/intakeGuide';
import { createEngagement } from '../../../../src/blueprint/engagement/authoring';

const panel = require('../../../../src/blueprint/workbench/ui/intake.js') as {
  explain(code?: string): string; blankIntake(customerRef: string): string;
  preparationList(input: { title: string; customerRef: string; revision: number; preview: IntakePreview; limits: { files: number; bytesPerFile: number; bytesPerRun: number } }): string;
};
const limits = { files: 12, bytesPerFile: 8 * 1024 * 1024, bytesPerRun: 24 * 1024 * 1024 };
const deps = { newId: (prefix: string) => `${prefix}_00000001`, now: () => '2026-12-12T00:00:00.000Z' };
const doc = createEngagement(deps, { title: 'Orders', customerRef: 'NORTHWIND', profile: 'business_only', responsibleStaffRole: 'engagement_lead' });

it('explains every intake refusal in plain words', () => {
  for (const code of ['intake_too_large', 'invalid_intake', 'customer_mismatch', 'session_changed', 'secret_detected']) {
    expect(panel.explain(code)).toMatch(/^[A-Z].{20,}[.]$/);
    expect(panel.explain(code)).not.toBe(panel.explain('something_else'));
  }
});

it('offers a blank form that the host can read', () => {
  const preview = previewIntake(JSON.parse(panel.blankIntake('NORTHWIND')), doc);
  expect(preview.unresolved).toHaveLength(9);
  expect(preview.uncaptured).toEqual([]);
});

it('lists approved questions only, names no owner and stays internal', () => {
  const intake = JSON.parse(readFileSync(join(__dirname, '../../../fixtures/blueprint-squire/intake.json'), 'utf8'));
  const preview = previewIntake({ ...intake, cutoff: null }, doc);
  const approved = preview.newQuestions.slice(0, 2).map(row => ({ ...row, status: 'active' as const }));
  const left = preview.newQuestions[5];
  const text = panel.preparationList({ title: 'Orders', customerRef: 'NORTHWIND', revision: 4, limits, preview: { ...preview, existingMatches: [...approved, { path: 'risks', question: 'Retired question?', status: 'retired' }] } });
  expect(text).toMatch(/^INTERNAL/);
  for (const row of approved) expect(text).toContain(row.question);
  expect(text).not.toContain(left.question);
  expect(text).not.toContain('Retired question?');
  expect(text.match(/Who can answer: not assigned/g)).toHaveLength(2);
  for (const part of ['Signed warehouse EDI sample', 'Daily close cutoff', '12 files', '8 MiB', '24 MiB', 'Revision 4']) expect(text).toContain(part);
});

const guided = require('../../../../src/blueprint/workbench/ui/intake.js') as {
  readGuided(fields: Record<string,string>, customerRef: string): Record<string,unknown>;
  readCsv(content: string): Record<string,unknown>;
};
it('uses the existing intake schema and preserves zero and meaningful punctuation', () => {
  const intake = guided.readGuided({ source: 'From', target: 'To', monthlyVolume: '0', currencies: 'usd, CAD', outcomes: 'Orders, once\nDaily close', time: '00:00', timeZone: 'America/Denver' }, 'NORTHWIND');
  expect(intake).toMatchObject({ monthlyVolume: 0, entityCount: null, currencies: ['USD','CAD'], outcomes: ['Orders, once','Daily close'], cutoff: { time: '00:00', timeZone: 'America/Denver' } });
  expect(previewIntake(intake,doc).uncaptured.some(f => f.value === '0')).toBe(true);
  expect(() => guided.readGuided({},'NORTHWIND')).toThrow(/at least one/);
  expect(() => guided.readGuided({ time:'00:00' },'NORTHWIND')).toThrow(/time zone/);
  expect(() => guided.readGuided({ time:'09:00', timeZone:'Mars/Olympus' },'NORTHWIND')).toThrow(/time zone/);
  expect(() => guided.readGuided({ time:'25:00', timeZone:'UTC' },'NORTHWIND')).toThrow(/time/);
  expect(() => guided.readGuided({ currencies:'usd, USD' },'NORTHWIND')).toThrow(/once/);
  expect(() => guided.readGuided({ exclusions:'Same thing\nsame  thing' },'NORTHWIND')).toThrow(/once/);
  for (const item of ['-1', '0.5', '2e3', '1000000001']) expect(() => guided.readGuided({ monthlyVolume: item },'NORTHWIND')).toThrow(/whole number/);
});
it('reads the two-column CSV template, keeps commas and quote marks, and fails closed on ambiguous rows', () => {
  const header = '\uFEFFfield,value\r\ncustomerRef,NORTHWIND\r\n';
  const parsed = guided.readCsv(header + 'source,"A, B"\r\nmissingSamples,"Export ""one"""\r\nmissingSamples,Export two\r\ncurrencies,usd\r\ncurrencies,GBP\r\n');
  expect(parsed).toMatchObject({ source:'A, B', missingSamples:['Export "one"','Export two'], currencies:['USD','GBP'] });
  expect(previewIntake(parsed,doc).missingSamples).toHaveLength(2);
  for (const row of ['__proto__,deny', 'constructor,deny', 'source,one,extra', 'source,"open', 'source,"bad"tail', 'source,bad"quote', 'source,a\nsource,b', 'erp,wrong', 'customerRef,DIFFERENT', 'time,06:30', 'source,"text\nmultiline"']) {
    expect(() => guided.readCsv(header + row)).toThrow();
  }
  expect(() => guided.readCsv('field,value\nsource,One')).toThrow(/customerRef/);
  expect(() => guided.readCsv('source,One')).toThrow(/field,value/);
  expect(() => guided.readCsv(header + 'outcomes,' + 'å'.repeat(33000))).toThrow(/64/);
});

it('R3 Bet 10: reads versioned purchase_to_pay CSV and form inputs while preserving v1 order_to_cash CSVs and rejecting unsupported processes', () => {
  const p2p = guided.readGuided({ process: 'purchase_to_pay', source: 'Alder Procurement', target: 'Alder ERP', monthlyVolume: '850' }, 'ALDER');
  expect(p2p).toMatchObject({ intakeVersion: 2, process: 'purchase_to_pay', source: 'Alder Procurement', target: 'Alder ERP', monthlyVolume: 850 });
  const o2c = guided.readGuided({ source: 'Storefront', target: 'ERP' }, 'NORTHWIND');
  expect(o2c).toMatchObject({ intakeVersion: 1, process: 'order_to_cash' });
  expect(() => guided.readGuided({ process: 'procure_to_pay', source: 'A' }, 'ALDER')).toThrow(/pattern|process/i);

  const p2pCsv = 'field,value\r\ncustomerRef,ALDER\r\nprocess,purchase_to_pay\r\nsource,Alder Procurement\r\n';
  expect(guided.readCsv(p2pCsv)).toMatchObject({ intakeVersion: 2, process: 'purchase_to_pay', customerRef: 'ALDER', source: 'Alder Procurement' });
  const badCsv = 'field,value\r\ncustomerRef,ALDER\r\nprocess,inventory_sync\r\nsource,WMS\r\n';
  expect(() => guided.readCsv(badCsv)).toThrow(/pattern|process/i);
});
