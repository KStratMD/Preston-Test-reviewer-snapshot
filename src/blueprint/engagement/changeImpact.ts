import { RESERVED_SOURCE_REF_PREFIXES } from './authoring';
import { canonicalize } from './canonical';
import { labelled, toCsv } from './deliveryCsv';
import { itemKey } from './deliveryPack';
import type { BaselineRecord, EngagementDocument, LinkRecord } from './document';
import type { Block } from './packages/blocks';
import { printablePage } from './packages/printablePage';
import { projectBaseline, type CoveredContent, type ProjectedPackageModel } from './packages/projection';
import { collectReferences } from './references';
import { listRecords, RECORD_TYPES } from './records';
import { CATEGORY_LABELS, NEWER_BASELINE, deliveredMappings, readContent, workUnits, type WorkUnit } from './workUnits';

type ImpactErrorCode = 'baseline_invalid' | 'same_baseline' | 'other_engagement' | 'other_client';
/** The two snapshots cannot be compared here. A person has to review them by hand. */
export class ImpactError extends Error { constructor(readonly code: ImpactErrorCode) { super(code); this.name = 'ImpactError'; } }

export interface WorkChange { key: string; change: 'added' | 'review' | 'removed'; unit: WorkUnit }
export interface ChangeImpact {
  engagementId: string; beforeRef: string; afterRef: string;
  /** Records as `type:id`. A retired record counts as removed. */
  added: string[]; changed: string[]; removed: string[]; unchanged: string[]; metadataOnly: string[];
  changedLinks: { added: string[]; removed: string[] };
  /** Tests to run again, as `type:id:test`. */
  retest: string[];
  /** Tests of the earlier baseline that the later one no longer has, under the same names. */
  removedTests: string[];
  /** Estimate rows to confirm again, by their row key. */
  estimates: string[];
  work: WorkChange[];
  uncertain: { key: string; reason: string }[];
  externalScopeChanged: boolean;
  /** Always true for a new baseline. An unchanged page is not a continued acceptance. */
  newResponseNeeded: true;
  labels: Record<string, string>;
}

type Row = { id: string; status?: string } & Record<string, unknown>;
interface Snapshot { content: CoveredContent; doc: EngagementDocument; records: Map<string, Row> }

function open(baseline: BaselineRecord): Snapshot {
  const content = readContent(baseline);
  if (!content) throw new ImpactError('baseline_invalid');
  const doc = content as unknown as EngagementDocument; // record lists and links only
  const records = new Map<string, Row>();
  for (const type of RECORD_TYPES) for (const row of listRecords(doc, type)) records.set(`${type}:${row.id}`, row as unknown as Row);
  return { content, doc, records };
}
const isLive = (row: Row | undefined): row is Row => !!row && row.status !== 'retired';
/** The parts of a record that people agreed on. Its public reference and import bookkeeping are not among them. */
const businessFields = (row: Row): string => { const { externalAlias: _alias, legacy: _legacy, ...rest } = row; return canonicalize(rest); };
const linkName = (link: LinkRecord): string => `${link.from.type}:${link.from.id} ${link.kind} ${link.to.type}:${link.to.id}`;
/** For these links the work at the far end follows the record at the near end. For the others it is the reverse. */
const FOLLOWS_FROM: ReadonlySet<LinkRecord['kind']> = new Set(['satisfied_by', 'delivers', 'tested_by', 'blocks']);
const dependentEnd = (link: LinkRecord): string => { const end = FOLLOWS_FROM.has(link.kind) ? link.to : link.from; return `${end.type}:${end.id}`; };
const sourceEnd = (link: LinkRecord): string => { const end = FOLLOWS_FROM.has(link.kind) ? link.from : link.to; return `${end.type}:${end.id}`; };

/** Who has to look again when a record changes, from the links of one snapshot. */
function addDependents(snapshot: Snapshot, dependents: Map<string, Set<string>>, uncertain: ChangeImpact['uncertain']): void {
  const add = (source: string, dependent: string, via: string) => {
    for (const end of [source, dependent]) if (!snapshot.records.has(end)) uncertain.push({ key: end, reason: `A link (${via}) points to a record that does not exist.` });
    const found = dependents.get(source) ?? new Set<string>(); found.add(dependent); dependents.set(source, found);
  };
  for (const ref of collectReferences(snapshot.doc)) add(`${ref.to.type}:${ref.to.id}`, `${ref.from.type}:${ref.from.id}`, ref.via);
  for (const link of snapshot.doc.links) add(sourceEnd(link), dependentEnd(link), link.kind);
}
/** What a client can read, without the public references and without storage order. */
function externalScope(baseline: BaselineRecord, snapshot: Snapshot): string | undefined {
  try {
    const { baselineRef: _ref, ...model } = projectBaseline(baseline, 'external_review');
    const names = new Map<string, string>();
    for (const [key, row] of snapshot.records) if (typeof row.externalAlias === 'string') names.set(row.externalAlias, key);
    const settle = (value: unknown): unknown => {
      if (typeof value === 'string') return names.get(value) ?? value;
      if (Array.isArray(value)) return value.map(settle).map(item => canonicalize(item)).sort();
      return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([name, item]) => [name, settle(item)])) : value;
    };
    return canonicalize(settle(model));
  } catch { return undefined; }
}
const labelOf = (row: Row): string => { for (const name of ['statement', 'title', 'text', 'description', 'vendor', 'apiObject']) if (typeof row[name] === 'string' && (row[name] as string).trim()) return (row[name] as string).trim(); return ''; };

/** A recorded look at passed tests. It says something about the design and changes nothing in it. */
const isTestReview = (row: Row | undefined): boolean => typeof row?.sourceRef === 'string' && row.sourceRef.startsWith(RESERVED_SOURCE_REF_PREFIXES[0]);
/** Every recorded test of a snapshot, as `type:id:test`. */
const testNames = (c: CoveredContent): string[] => [
  ...c.delivery.acceptanceCriteria.filter(row => row.status === 'active').map(row => `acceptance_criterion:${row.id}:criterion`),
  ...deliveredMappings(c).flatMap(row => row.goldenCases.map(item => `mapping:${row.id}:golden:${item.name}`)),
];

/** Compares two frozen baselines of one engagement. It reports what to look at again. It never decides that something still holds. */
export function compareDelivery(before: BaselineRecord, after: BaselineRecord): ChangeImpact {
  const old = open(before); const now = open(after);
  if (before.id === after.id) throw new ImpactError('same_baseline');
  if (old.content.engagementId !== now.content.engagementId) throw new ImpactError('other_engagement');
  if (old.content.context.customerRef.trim() !== now.content.context.customerRef.trim()) throw new ImpactError('other_client');
  const { engagementId } = now.content;

  const added: string[] = []; const changed: string[] = []; const removed: string[] = []; const unchanged: string[] = []; const metadataOnly: string[] = [];
  const labels: Record<string, string> = {}; const uncertain: ChangeImpact['uncertain'] = [];
  for (const key of [...new Set([...old.records.keys(), ...now.records.keys()])].sort()) {
    const a = old.records.get(key); const b = now.records.get(key);
    labels[key] = labelOf((b ?? a) as Row);
    if (!isLive(a) && !isLive(b)) continue;
    if (!isLive(a)) added.push(key);
    else if (!isLive(b)) removed.push(key);
    else if (businessFields(a) !== businessFields(b)) changed.push(key);
    else if (canonicalize(a) !== canonicalize(b)) metadataOnly.push(key);
    else unchanged.push(key);
  }
  const oldLinks = new Map(old.doc.links.map(link => [linkName(link), link])); const newLinks = new Map(now.doc.links.map(link => [linkName(link), link]));
  const addedLinks = [...newLinks.keys()].filter(name => !oldLinks.has(name)).sort(); const removedLinks = [...oldLinks.keys()].filter(name => !newLinks.has(name)).sort();

  // Walk the links of both snapshots, so a link that was removed still leads to the work that relied on it.
  const dependents = new Map<string, Set<string>>();
  addDependents(old, dependents, uncertain); addDependents(now, dependents, uncertain);
  const reach = (starts: string[]): Set<string> => {
    const seen = new Set(starts); const queue = [...starts];
    for (let key = queue.pop(); key !== undefined; key = queue.pop()) for (const next of dependents.get(key) ?? []) if (!seen.has(next)) { seen.add(next); queue.push(next); }
    return seen;
  };
  const review = (key: string) => isTestReview(now.records.get(key) ?? old.records.get(key));
  const movedLinks = [...addedLinks.map(name => newLinks.get(name)), ...removedLinks.map(name => oldLinks.get(name))].flatMap(link => link && !review(sourceEnd(link)) ? [link] : []);
  const movedEnds = movedLinks.map(dependentEnd);
  const direct = [...added, ...changed, ...removed].filter(key => !review(key));
  const affected = reach([...direct, ...movedEnds]);
  // A changed criterion can change what its deliverable has to do, but not the other criteria of that deliverable.
  for (const key of direct) { const parent = (now.records.get(key) ?? old.records.get(key))?.deliverableId; if (typeof parent === 'string') affected.add(`deliverable:${parent}`); }

  // A mapping that changed no longer proves what it was the test for. Only those records are added, so one mapping does not lead to every other.
  const unproven: string[] = [];
  for (const link of [...old.doc.links, ...now.doc.links]) {
    if (link.kind !== 'tested_by' || !affected.has(`mapping:${link.to.id}`)) continue;
    const key = `${link.from.type}:${link.from.id}`;
    if (link.from.type === 'acceptance_criterion') affected.add(key);
    else if (!affected.has(key) && isLive(now.records.get(key))) unproven.push(key);
  }

  // A mapping whose golden cases alone changed needs only those cases run again.
  const casesOnly = new Map<string, Set<string>>();
  const reachedByOthers = reach([...direct.filter(key => !key.startsWith('mapping:')), ...movedEnds]);
  for (const key of changed) {
    if (!key.startsWith('mapping:') || reachedByOthers.has(key)) continue;
    const [a, b] = [old, now].map(snapshot => snapshot.doc.technical.mappings.find(row => `mapping:${row.id}` === key));
    if (!a || !b || businessFields({ ...a, goldenCases: [] } as unknown as Row) !== businessFields({ ...b, goldenCases: [] } as unknown as Row)) continue;
    const earlier = new Map(a.goldenCases.map(item => [item.name, canonicalize(item)]));
    casesOnly.set(key, new Set(b.goldenCases.filter(item => earlier.get(item.name) !== canonicalize(item)).map(item => item.name)));
  }

  const retest: string[] = [];
  for (const row of now.content.delivery.acceptanceCriteria) if (row.status === 'active' && affected.has(`acceptance_criterion:${row.id}`)) retest.push(`acceptance_criterion:${row.id}:criterion`);
  for (const row of deliveredMappings(now.content)) {
    const key = `mapping:${row.id}`; if (!affected.has(key)) continue;
    for (const item of row.goldenCases) if (casesOnly.get(key)?.has(item.name) ?? true) retest.push(`${key}:golden:${item.name}`);
  }

  const testsNow = new Set(testNames(now.content)); const removedTests = testNames(old.content).filter(name => !testsNow.has(name));
  const contextChanges = changedContext(old.content, now.content);
  const oldUnits = new Map(workUnits(old.content).units.map(unit => [unit.key, unit])); const newUnits = workUnits(now.content).units;
  const work: WorkChange[] = [];
  for (const unit of newUnits) {
    const key = `${unit.ref.type}:${unit.ref.id}`;
    if (!oldUnits.has(unit.key)) work.push({ key: unit.key, change: 'added', unit });
    else if ((affected.has(key) && (!casesOnly.has(key) || unit.category === 'testing')) || (unit.ref.type === 'engagement' && oldUnits.get(unit.key)?.label !== unit.label)) work.push({ key: unit.key, change: 'review', unit });
  }
  const present = new Set(newUnits.map(unit => unit.key));
  for (const [key, unit] of oldUnits) if (!present.has(key)) work.push({ key, change: 'removed', unit });

  // A change that leads to no work and no test is not harmless. Nobody has linked it yet.
  const touched = new Set([...work.map(row => `${row.unit.ref.type}:${row.unit.ref.id}`), ...retest.map(name => name.split(':').slice(0, 2).join(':'))]);
  for (const key of direct) if (![...reach([key])].some(item => touched.has(item))) uncertain.push({ key, reason: 'No work or test is linked to this change. Decide what it affects.' });
  for (const link of movedLinks) if (![...reach([dependentEnd(link)])].some(item => touched.has(item))) uncertain.push({ key: dependentEnd(link), reason: `A link of this record changed (${words(link.kind)}), and no work or test follows from it. Decide what it affects.` });
  for (const key of unproven) uncertain.push({ key, reason: 'A mapping that tests this requirement changed. Decide whether the requirement is still covered.' });
  for (const name of contextChanges) uncertain.push({ key: `engagement:${name}`, reason: 'This applies to the whole engagement. Decide what it affects.' });

  const [oldScope, newScope] = [externalScope(before, old), externalScope(after, now)];
  if (oldScope === undefined || newScope === undefined) uncertain.push({ key: 'engagement:external_scope', reason: 'What the client can read could not be compared. Treat it as changed.' });
  return {
    engagementId, beforeRef: before.externalRef, afterRef: after.externalRef, added, changed, removed, unchanged, metadataOnly,
    changedLinks: { added: addedLinks, removed: removedLinks }, retest, removedTests, estimates: work.filter(row => row.change !== 'removed').map(row => row.key), work,
    uncertain: [...new Map(uncertain.map(item => [`${item.key} ${item.reason}`, item])).values()],
    externalScopeChanged: oldScope === undefined || oldScope !== newScope, newResponseNeeded: true, labels,
  };
}
function contextParts(c: CoveredContent): Record<string, unknown> {
  const { deliverables: _d, milestones: _m, acceptanceCriteria: _a, changeRequests: _c, ...delivery } = c.delivery;
  const { architecture, operatingNotes, implementationNotes, notApplicable, importDispositions, v1 } = c.technical;
  return { ...c.context, ...delivery, interviewNotes: c.discovery.interviewNotes, architecture, operatingNotes, implementationNotes, notApplicable, importDispositions, importedDetails: v1, importedOriginals: c.attachmentDigests };
}
/** Fields that belong to no record, by name. Their values stay out of the report. */
function changedContext(a: CoveredContent, b: CoveredContent): string[] {
  const [x, y] = [contextParts(a), contextParts(b)]; const text = (value: unknown) => value === undefined ? '' : canonicalize(value);
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].filter(name => text(x[name]) !== text(y[name])).sort();
}

const WORK_WORDS: Record<WorkChange['change'], [string, string]> = {
  added: ['New', 'Estimate it and plan it.'], review: ['Check again', 'Confirm the work and the estimate again.'], removed: ['No longer in scope', 'Decide whether work that already started should stop.'],
};
const words = (name: string): string => name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();
/** The revised work list. Keys match the delivery pack, so an import updates the same items. */
export function revisedWorkCsv(impact: ChangeImpact): string {
  const work = impact.work.map(({ change, unit }) => [itemKey(impact.engagementId, unit.ref.type, unit.ref.id, unit.category), WORK_WORDS[change][0], CATEGORY_LABELS[unit.category], unit.ref.type, unit.ref.id, unit.label, WORK_WORDS[change][1]]);
  const test = (change: string, nextStep: string) => (name: string) => {
    const [type, id, ...rest] = name.split(':');
    return [itemKey(impact.engagementId, type, id, 'uat', rest.join(':')), change, 'User acceptance test', type, id, impact.labels[`${type}:${id}`] || rest.join(':'), nextStep];
  };
  const tests = [...impact.retest.map(test('Test again', 'Confirm the expected result, then run the test again.')), ...impact.removedTests.map(test('No longer in scope', 'Decide whether to close this test.'))];
  return toCsv('revised-work.csv', ['item_key', 'change', 'work', 'record_type', 'record_id', 'title', 'next_step'], [...work, ...tests].map(row => row.map(labelled)));
}
export function renderImpact(impact: ChangeImpact, newerBaseline = false): { html: string; text: string } {
  const heading = (text: string): Block => ({ kind: 'heading', level: 1, text });
  const list = (items: string[], empty: string): Block => items.length ? { kind: 'list', items } : { kind: 'paragraph', text: empty };
  const name = (key: string): string => { const [type, id, ...rest] = key.split(':'); if (type === 'engagement') return `engagement ${words(id)}`; const label = impact.labels[`${type}:${id}`]; return `${words(type)}${label ? `: ${label}` : ''} (${[id, ...rest].join(':')})`; };
  const blocks: Block[] = [
    heading('What changed'), list([...impact.added.map(key => `Added ${name(key)}`), ...impact.changed.map(key => `Changed ${name(key)}`), ...impact.removed.map(key => `Removed ${name(key)}`)], 'No record was added, changed or removed.'),
    ...(impact.metadataOnly.length ? [{ kind: 'paragraph', text: `${impact.metadataOnly.length} records have a new reference only. Their content is the same.` } as Block] : []),
    heading('Links that changed'), list([...impact.changedLinks.added.map(link => `Added: ${link}`), ...impact.changedLinks.removed.map(link => `Removed: ${link}`)], 'No link changed.'),
    heading('Needs a decision'), list(impact.uncertain.map(item => `${name(item.key)}. ${item.reason}`), 'Every change leads to work or a test below.'),
    heading('Work to look at'), { kind: 'paragraph', text: 'This list follows the recorded links. No task was created, changed or closed anywhere.' },
    list(impact.work.map(({ change, unit }) => `${WORK_WORDS[change][0]}: ${CATEGORY_LABELS[unit.category]}, ${unit.label} (${unit.ref.id}). ${WORK_WORDS[change][1]}`), 'No listed work follows from these changes.'),
    heading('Tests to run again'), list(impact.retest.map(name), 'No listed test follows from these changes.'),
    ...(impact.removedTests.length ? [heading('Tests no longer in scope'), list(impact.removedTests.map(name), '')] : []),
    heading('Confirm before work continues'),
    { kind: 'table', headers: ['Confirmation', 'Why', 'Name', 'Date'], rows: [
      ['New client response', impact.externalScopeChanged ? 'What the client can read changed. Send a new package.' : 'What the client can read looks the same, but the earlier response was to another package.', '', ''],
      ['New estimate', `${impact.estimates.length} rows to confirm.`, '', ''],
      ['Expected results', `${impact.retest.length} tests to confirm, by someone who did not build the change.`, '', ''],
    ] },
  ];
  return printablePage({ title: 'Change report', banner: 'Private · internal use only · do not send to a client', notice: `${newerBaseline ? `${NEWER_BASELINE} ` : ''}${impact.externalScopeChanged ? 'The scope that the client can read changed.' : 'No change was found in the scope that the client can read.'}`, reference: `From baseline ${impact.beforeRef} to baseline ${impact.afterRef}.`, blocks });
}

export interface ChangeReviewRow {
  id: string;
  name: string;
  recordType: string;
  recordId: string;
  change: 'added' | 'changed' | 'removed' | 'retest' | 'revisit' | 'uncertain';
  beforeSummary: string;
  afterSummary: string;
  clientVisible: boolean;
  detail: string;
}

export interface StructuredChangeReview {
  beforeRef: string;
  afterRef: string;
  externalScopeChanged: boolean;
  externalScopeStatus: 'unchanged' | 'changed' | 'unknown';
  newResponseNeeded: true;
  truncated: boolean;
  recordChanges: ChangeReviewRow[];
  clientVisibleChanges: ChangeReviewRow[];
  testsToRepeat: ChangeReviewRow[];
  removedTests: ChangeReviewRow[];
  estimatesToRevisit: ChangeReviewRow[];
  unresolvedUncertainty: ChangeReviewRow[];
}

const MAX_REVIEW_ROWS = 100;
const clipText = (text: string, max = 280): string => text.length > max ? `${text.slice(0, max - 1)}…` : text;

function formatLeafValue(value: unknown): string {
  if (value === undefined) return '(absent)';
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(clipText(value, 80));
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try { return clipText(JSON.stringify(value), 80); } catch { return '(value)'; }
}

function flattenPaths(value: unknown, prefix: string, out: Map<string, string>, maxEntries = 32): void {
  if (out.size >= maxEntries) return;
  if (value === null || value === undefined || typeof value !== 'object') {
    if (prefix) out.set(prefix, formatLeafValue(value));
    return;
  }
  if (Array.isArray(value)) {
    if (!value.length) {
      if (prefix) out.set(prefix, '[]');
      return;
    }
    for (let i = 0; i < value.length && out.size < maxEntries; i++) {
      flattenPaths(value[i], `${prefix}[${i}]`, out, maxEntries);
    }
    return;
  }
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b));
  if (!entries.length) {
    if (prefix) out.set(prefix, '{}');
    return;
  }
  for (const [k, v] of entries) {
    if (out.size >= maxEntries) break;
    flattenPaths(v, prefix ? `${prefix}.${k}` : k, out, maxEntries);
  }
}

function summarizeGoldenCase(gc: { input?: unknown; expected?: unknown } | undefined): string {
  if (!gc) return 'Not present in this baseline';
  const paths = new Map<string, string>();
  flattenPaths(gc.input, 'input', paths, 12);
  flattenPaths(gc.expected, 'expected', paths, 24);
  if (!paths.size) return 'No input or expected values recorded';
  const entries = [...paths.entries()];
  const shown = entries.slice(0, 6).map(([p, v]) => `${p}: ${v}`);
  const extra = entries.length > 6 ? ` (+${entries.length - 6} more)` : '';
  return clipText(`${shown.join('; ')}${extra}`);
}

function diffGoldenCases(
  beforeCase: { input?: unknown; expected?: unknown } | undefined,
  afterCase: { input?: unknown; expected?: unknown } | undefined,
): { beforeSummary: string; afterSummary: string } {
  const beforePaths = new Map<string, string>();
  const afterPaths = new Map<string, string>();
  flattenPaths(beforeCase?.input, 'input', beforePaths, 24);
  flattenPaths(beforeCase?.expected, 'expected', beforePaths, 48);
  flattenPaths(afterCase?.input, 'input', afterPaths, 24);
  flattenPaths(afterCase?.expected, 'expected', afterPaths, 48);
  const allPaths = [...new Set([...beforePaths.keys(), ...afterPaths.keys()])].sort();
  const changed = allPaths.filter(p => beforePaths.get(p) !== afterPaths.get(p));
  if (!changed.length) {
    return {
      beforeSummary: summarizeGoldenCase(beforeCase),
      afterSummary: `${summarizeGoldenCase(afterCase)} (rerun needed after mapping or upstream change)`,
    };
  }
  const slice = changed.slice(0, 5);
  const extra = changed.length > 5 ? ` (+${changed.length - 5} more)` : '';
  return {
    beforeSummary: clipText(`${slice.map(p => `${p}: ${beforePaths.get(p) ?? '(absent)'}`).join('; ')}${extra}`),
    afterSummary: clipText(`${slice.map(p => `${p}: ${afterPaths.get(p) ?? '(absent)'}`).join('; ')}${extra}`),
  };
}

function summarizeContextFieldValue(value: unknown): string {
  if (value === undefined || value === null) return '(not set)';
  if (typeof value === 'string') return clipText(value.trim() || '(empty)');
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  const paths = new Map<string, string>();
  flattenPaths(value, '', paths, 12);
  if (!paths.size) return '(empty)';
  const entries = [...paths.entries()].slice(0, 5).map(([p, v]) => `${p}: ${v}`);
  return clipText(entries.join('; '));
}

function diffContextField(fieldName: string, beforeVal: unknown, afterVal: unknown): { beforeSummary: string; afterSummary: string } {
  if (typeof beforeVal === 'object' && beforeVal !== null && typeof afterVal === 'object' && afterVal !== null) {
    const bp = new Map<string, string>();
    const ap = new Map<string, string>();
    flattenPaths(beforeVal, fieldName, bp, 24);
    flattenPaths(afterVal, fieldName, ap, 24);
    const changed = [...new Set([...bp.keys(), ...ap.keys()])].sort().filter(p => bp.get(p) !== ap.get(p));
    if (changed.length) {
      const slice = changed.slice(0, 4);
      const extra = changed.length > 4 ? ` (+${changed.length - 4} more)` : '';
      return {
        beforeSummary: clipText(`${slice.map(p => `${p}: ${bp.get(p) ?? '(absent)'}`).join('; ')}${extra}`),
        afterSummary: clipText(`${slice.map(p => `${p}: ${ap.get(p) ?? '(absent)'}`).join('; ')}${extra}`),
      };
    }
  }
  return {
    beforeSummary: `${words(fieldName)}: ${summarizeContextFieldValue(beforeVal)}`,
    afterSummary: `${words(fieldName)}: ${summarizeContextFieldValue(afterVal)}`,
  };
}

const formatObjectLabel = (name: string): string => name === 'salesorder' ? 'sales order' : name;

function buildObjectLabelMap(objects: Snapshot['doc']['technical']['objects']): Map<string, string> {
  const map = new Map<string, string>();
  for (const o of objects) {
    if (typeof o.apiObject === 'string') {
      map.set(o.id, formatObjectLabel(o.apiObject));
    }
  }
  return map;
}

function summarizeSnapshotRecord(type: string, row: Row | undefined, snapshot: Snapshot): string {
  if (!row || row.status === 'retired') return row?.status === 'retired' ? `Retired${typeof row.retiredReason === 'string' && row.retiredReason.trim() ? `: ${clipText(row.retiredReason.trim(), 120)}` : ''}` : 'Not present in this baseline';
  const base = labelOf(row);
  if (type === 'decision') {
    const val = typeof row.selectedValue === 'string' && row.selectedValue.trim() ? ` · Selected value: ${row.selectedValue.trim()}` : '';
    const rev = typeof row.revokedReason === 'string' && row.revokedReason.trim() ? ` · Revoked: ${row.revokedReason.trim()}` : '';
    return clipText(`${base}${val}${rev}`);
  }
  if (type === 'risk') {
    const sev = typeof row.severity === 'string' ? `severity: ${row.severity}` : '';
    const disp = typeof row.disposition === 'string' && row.disposition.trim() ? `handling: ${row.disposition.trim()}` : 'handling: none recorded';
    return clipText(`${base} (${[sev, disp].filter(Boolean).join(', ')})`);
  }
  if (type === 'deliverable') {
    const role = typeof row.responsibleRole === 'string' && row.responsibleRole.trim() ? ` · Responsible: ${words(row.responsibleRole)}` : '';
    return clipText(`${base}${role}`);
  }
  if (type === 'acceptance_criterion') {
    const tol = row.tolerance as { required?: boolean; value?: string } | undefined;
    const tolText = tol?.value ? `tolerance: ${tol.value}` : tol?.required ? 'tolerance required (not stated)' : 'tolerance optional';
    return clipText(`${base} (${tolText})`);
  }
  if (type === 'mapping') {
    const objs = buildObjectLabelMap(snapshot.doc.technical.objects);
    const src = typeof row.sourceObjectId === 'string' ? objs.get(row.sourceObjectId) ?? 'source' : 'source';
    const dst = typeof row.targetObjectId === 'string' ? objs.get(row.targetObjectId) ?? 'target' : 'target';
    const fields = Array.isArray(row.fieldMappings) ? row.fieldMappings.length : 0;
    const cases = Array.isArray(row.goldenCases) ? row.goldenCases.length : 0;
    return clipText(`${src} → ${dst} (${fields} field${fields === 1 ? '' : 's'}, ${cases} example${cases === 1 ? '' : 's'})`);
  }
  if (type === 'requirement') {
    const kind = typeof row.kind === 'string' ? row.kind : '';
    const share = row.shareable === true ? 'shared' : 'private';
    return clipText(`${base} (${[kind, share].filter(Boolean).join(', ')})`);
  }
  return clipText(base || `${words(type)} (${row.id})`);
}

function displayRecordName(type: string, id: string, snapshot: Snapshot, fallbackLabel: string): string {
  if (type === 'engagement') return `Engagement ${words(id)}`;
  if (type === 'mapping') {
    const m = snapshot.doc.technical.mappings.find(row => row.id === id);
    if (m) {
      const objs = buildObjectLabelMap(snapshot.doc.technical.objects);
      const src = m.sourceObjectId ? objs.get(m.sourceObjectId) : undefined;
      const dst = m.targetObjectId ? objs.get(m.targetObjectId) : undefined;
      if (src && dst) return `Mapping: ${src} → ${dst}`;
    }
  }
  const typeLabel = words(type);
  const niceType = typeLabel.charAt(0).toUpperCase() + typeLabel.slice(1);
  return fallbackLabel ? `${niceType}: ${clipText(fallbackLabel, 140)}` : `${niceType} (${id})`;
}

interface ExternalProjectionDiff {
  status: 'unchanged' | 'changed' | 'unknown';
  externalScopeChanged: boolean;
  rows: ChangeReviewRow[];
  changedRecordKeys: Set<string>;
}

function aliasToKeyMap(snapshot: Snapshot): Map<string, string> {
  const map = new Map<string, string>();
  for (const [key, row] of snapshot.records) {
    if (typeof row.externalAlias === 'string') map.set(row.externalAlias, key);
  }
  return map;
}

function diffExternalProjection(before: BaselineRecord, old: Snapshot, after: BaselineRecord, now: Snapshot): ExternalProjectionDiff {
  let beforeModel: ProjectedPackageModel;
  let afterModel: ProjectedPackageModel;
  try {
    beforeModel = projectBaseline(before, 'external_review');
    afterModel = projectBaseline(after, 'external_review');
  } catch {
    return {
      status: 'unknown',
      externalScopeChanged: true,
      rows: [],
      changedRecordKeys: new Set<string>(),
    };
  }

  const oldAlias = aliasToKeyMap(old);
  const newAlias = aliasToKeyMap(now);
  const rows: ChangeReviewRow[] = [];
  const changedRecordKeys = new Set<string>();

  const parseKey = (key: string, fallbackType: string): [string, string] => {
    const idx = key.indexOf(':');
    return idx === -1 ? [fallbackType, key] : [key.slice(0, idx), key.slice(idx + 1)];
  };

  if (beforeModel.profile !== afterModel.profile) {
    rows.push({
      id: 'ext:changed:engagement:profile',
      name: 'Engagement profile',
      recordType: 'engagement',
      recordId: 'profile',
      change: 'changed',
      beforeSummary: clipText(words(beforeModel.profile)),
      afterSummary: clipText(words(afterModel.profile)),
      clientVisible: true,
      detail: 'External review profile changed between baselines.',
    });
  }
  for (const field of ['title', 'purpose'] as const) {
    if (beforeModel[field] !== afterModel[field]) {
      rows.push({
        id: `ext:changed:engagement:${field}`,
        name: `External ${field}`,
        recordType: 'engagement',
        recordId: field,
        change: 'changed',
        beforeSummary: clipText(beforeModel[field]),
        afterSummary: clipText(afterModel[field]),
        clientVisible: true,
        detail: `External ${field} changed between baselines.`,
      });
    }
  }

  const deliverableTitleOf = (model: ProjectedPackageModel) => new Map(model.deliverables.map(d => [d.ref, d.title.trim() || d.ref]));
  const oldDelTitles = deliverableTitleOf(beforeModel);
  const newDelTitles = deliverableTitleOf(afterModel);

  const compareProjectedList = <T extends { ref: string }>(
    recordType: string,
    typeTitle: string,
    oldItems: T[],
    newItems: T[],
    normalize: (item: T, aliases: Map<string, string>) => unknown,
    labelOfItem: (item: T) => string,
    summaryOfItem: (item: T, delTitles: Map<string, string>) => string,
  ) => {
    const oldByKey = new Map<string, { item: T; norm: string }>();
    for (const item of oldItems) {
      const key = oldAlias.get(item.ref) ?? `${recordType}:${item.ref}`;
      oldByKey.set(key, { item, norm: canonicalize(normalize(item, oldAlias)) });
    }
    const newByKey = new Map<string, { item: T; norm: string }>();
    for (const item of newItems) {
      const key = newAlias.get(item.ref) ?? `${recordType}:${item.ref}`;
      newByKey.set(key, { item, norm: canonicalize(normalize(item, newAlias)) });
    }
    for (const key of [...new Set([...oldByKey.keys(), ...newByKey.keys()])].sort()) {
      const a = oldByKey.get(key);
      const b = newByKey.get(key);
      const [parsedType, parsedId] = parseKey(key, recordType);
      if (!a && b) {
        changedRecordKeys.add(key);
        const visibleName = labelOfItem(b.item);
        rows.push({
          id: `ext:added:${key}`,
          name: visibleName ? `${typeTitle}: ${clipText(visibleName, 140)}` : `${typeTitle} (${b.item.ref})`,
          recordType: parsedType,
          recordId: parsedId,
          change: 'added',
          beforeSummary: 'Not shown in earlier External review',
          afterSummary: summaryOfItem(b.item, newDelTitles),
          clientVisible: true,
          detail: 'Added to the External review package.',
        });
      } else if (a && !b) {
        changedRecordKeys.add(key);
        const visibleName = labelOfItem(a.item);
        rows.push({
          id: `ext:removed:${key}`,
          name: visibleName ? `${typeTitle}: ${clipText(visibleName, 140)}` : `${typeTitle} (${a.item.ref})`,
          recordType: parsedType,
          recordId: parsedId,
          change: 'removed',
          beforeSummary: summaryOfItem(a.item, oldDelTitles),
          afterSummary: 'Omitted from later External review',
          clientVisible: true,
          detail: 'Removed or no longer shared in the External review package.',
        });
      } else if (a && b && a.norm !== b.norm) {
        changedRecordKeys.add(key);
        const visibleName = labelOfItem(b.item) || labelOfItem(a.item);
        rows.push({
          id: `ext:changed:${key}`,
          name: visibleName ? `${typeTitle}: ${clipText(visibleName, 140)}` : `${typeTitle} (${b.item.ref})`,
          recordType: parsedType,
          recordId: parsedId,
          change: 'changed',
          beforeSummary: summaryOfItem(a.item, oldDelTitles),
          afterSummary: summaryOfItem(b.item, newDelTitles),
          clientVisible: true,
          detail: 'Updated in the External review package.',
        });
      }
    }
  };

  compareProjectedList(
    'requirement', 'Requirement', beforeModel.requirements, afterModel.requirements,
    r => ({ statement: r.statement, kind: r.kind }),
    r => r.statement.trim(),
    r => clipText(`${r.statement.trim() || '(blank statement)'} (${r.kind})`),
  );
  compareProjectedList(
    'outcome', 'Outcome', beforeModel.outcomes, afterModel.outcomes,
    o => ({ statement: o.statement }),
    o => o.statement.trim(),
    o => clipText(o.statement.trim() || '(blank statement)'),
  );
  compareProjectedList(
    'inclusion', 'Inclusion', beforeModel.inclusions, afterModel.inclusions,
    i => ({ statement: i.statement }),
    i => i.statement.trim(),
    i => clipText(i.statement.trim() || '(blank statement)'),
  );
  compareProjectedList(
    'exclusion', 'Exclusion', beforeModel.exclusions, afterModel.exclusions,
    e => ({ statement: e.statement }),
    e => e.statement.trim(),
    e => clipText(e.statement.trim() || '(blank statement)'),
  );
  compareProjectedList(
    'deliverable', 'Deliverable', beforeModel.deliverables, afterModel.deliverables,
    d => ({ title: d.title, responsibleRole: d.responsibleRole }),
    d => d.title.trim(),
    d => clipText(`${d.title.trim() || '(blank title)'}${d.responsibleRole.trim() ? ` · Responsible: ${words(d.responsibleRole)}` : ''}`),
  );
  compareProjectedList(
    'milestone', 'Milestone', beforeModel.milestones, afterModel.milestones,
    m => ({ title: m.title }),
    m => m.title.trim(),
    m => clipText(m.title.trim() || '(blank title)'),
  );
  compareProjectedList(
    'acceptance_criterion', 'Acceptance criterion', beforeModel.acceptanceCriteria, afterModel.acceptanceCriteria,
    (a, aliases) => ({
      statement: a.statement,
      tolerance: a.tolerance,
      deliverables: (a.deliverableRefs ?? []).map(ref => aliases.get(ref) ?? ref).sort(),
    }),
    a => a.statement.trim(),
    (a, delTitles) => {
      const tolText = a.tolerance.value ? `tolerance: ${a.tolerance.value}` : a.tolerance.required ? 'tolerance required (not stated)' : 'tolerance optional';
      const targets = (a.deliverableRefs ?? []).map(ref => delTitles.get(ref) ?? ref);
      const targetText = targets.length ? ` · Targets: ${targets.join(', ')}` : '';
      return clipText(`${a.statement.trim() || '(blank statement)'} (${tolText})${targetText}`);
    },
  );
  compareProjectedList(
    'decision', 'Decision', beforeModel.decisions, afterModel.decisions,
    d => ({ statement: d.statement, selectedValue: d.selectedValue ?? null, decidedAt: d.decidedAt }),
    d => d.statement.trim() || (d.selectedValue ?? '').trim(),
    d => clipText(`${d.statement.trim() || '(blank statement)'}${d.selectedValue?.trim() ? ` · Selected value: ${d.selectedValue.trim()}` : ''}`),
  );

  // Projected traceability links (satisfied_by, delivers)
  const visibleRefLabel = (model: ProjectedPackageModel): Map<string, string> => {
    const map = new Map<string, string>();
    for (const r of model.requirements) map.set(r.ref, r.statement.trim() || r.ref);
    for (const i of model.inclusions) map.set(i.ref, i.statement.trim() || i.ref);
    for (const d of model.deliverables) map.set(d.ref, d.title.trim() || d.ref);
    return map;
  };
  const oldRefLabels = visibleRefLabel(beforeModel);
  const newRefLabels = visibleRefLabel(afterModel);
  const indexLinks = (model: ProjectedPackageModel, aliases: Map<string, string>, refLabels: Map<string, string>) => {
    const map = new Map<string, { kind: string; fromKey: string; toKey: string; fromLabel: string; toLabel: string }>();
    for (const l of model.links) {
      const fromKey = aliases.get(l.from) ?? l.from;
      const toKey = aliases.get(l.to) ?? l.to;
      const key = `${l.kind}:${fromKey}->${toKey}`;
      map.set(key, {
        kind: l.kind,
        fromKey,
        toKey,
        fromLabel: refLabels.get(l.from) ?? l.from,
        toLabel: refLabels.get(l.to) ?? l.to,
      });
    }
    return map;
  };
  const oldLinksMap = indexLinks(beforeModel, oldAlias, oldRefLabels);
  const newLinksMap = indexLinks(afterModel, newAlias, newRefLabels);
  for (const key of [...new Set([...oldLinksMap.keys(), ...newLinksMap.keys()])].sort()) {
    const a = oldLinksMap.get(key);
    const b = newLinksMap.get(key);
    if (!a && b) {
      const [fromType, fromId] = parseKey(b.fromKey, 'requirement');
      rows.push({
        id: `ext:added:link:${key}`,
        name: `Traceability link (${words(b.kind)}): ${clipText(b.fromLabel, 70)} → ${clipText(b.toLabel, 70)}`,
        recordType: fromType,
        recordId: fromId,
        change: 'added',
        beforeSummary: 'Link not present in earlier External traceability table',
        afterSummary: clipText(`${b.fromLabel} ${words(b.kind)} ${b.toLabel}`),
        clientVisible: true,
        detail: 'Added to the External Traceability table.',
      });
    } else if (a && !b) {
      const [fromType, fromId] = parseKey(a.fromKey, 'requirement');
      rows.push({
        id: `ext:removed:link:${key}`,
        name: `Traceability link (${words(a.kind)}): ${clipText(a.fromLabel, 70)} → ${clipText(a.toLabel, 70)}`,
        recordType: fromType,
        recordId: fromId,
        change: 'removed',
        beforeSummary: clipText(`${a.fromLabel} ${words(a.kind)} ${a.toLabel}`),
        afterSummary: 'Link removed from later External traceability table',
        clientVisible: true,
        detail: 'Removed from the External Traceability table.',
      });
    }
  }

  // Projected External gap summary lines
  const countStrings = (list: string[]) => {
    const counts = new Map<string, number>();
    for (const s of list) counts.set(s, (counts.get(s) ?? 0) + 1);
    return counts;
  };
  const oldGaps = countStrings(beforeModel.gaps);
  const newGaps = countStrings(afterModel.gaps);
  for (const gap of [...new Set([...oldGaps.keys(), ...newGaps.keys()])].sort()) {
    const oc = oldGaps.get(gap) ?? 0;
    const nc = newGaps.get(gap) ?? 0;
    if (nc > oc) {
      rows.push({
        id: `ext:added:gap:${gap}`,
        name: `External open item: ${clipText(gap, 140)}`,
        recordType: 'engagement',
        recordId: 'external_gaps',
        change: 'added',
        beforeSummary: 'Not listed in earlier External open items',
        afterSummary: clipText(gap),
        clientVisible: true,
        detail: 'Appears in the External review open-items summary.',
      });
    } else if (oc > nc) {
      rows.push({
        id: `ext:removed:gap:${gap}`,
        name: `External open item resolved: ${clipText(gap, 140)}`,
        recordType: 'engagement',
        recordId: 'external_gaps',
        change: 'removed',
        beforeSummary: clipText(gap),
        afterSummary: 'No longer listed in later External open items',
        clientVisible: true,
        detail: 'Cleared from the External review open-items summary.',
      });
    }
  }

  const changed = rows.length > 0;
  return {
    status: changed ? 'changed' : 'unchanged',
    externalScopeChanged: changed,
    rows,
    changedRecordKeys,
  };
}

/** Returns bounded, structured before/after rows for the private manager change review UI without prose parsing. */
export function buildStructuredChangeReview(before: BaselineRecord, after: BaselineRecord, impact: ChangeImpact): StructuredChangeReview {
  const old = open(before);
  const now = open(after);
  let truncated = false;
  const bound = <T>(list: T[]): T[] => {
    if (list.length > MAX_REVIEW_ROWS) { truncated = true; return list.slice(0, MAX_REVIEW_ROWS); }
    return list;
  };

  const externalDiff = diffExternalProjection(before, old, after, now);

  const makeRecordRow = (key: string, change: 'added' | 'changed' | 'removed'): ChangeReviewRow => {
    const [type, id] = key.split(':');
    const a = old.records.get(key);
    const b = now.records.get(key);
    const clientVisible = externalDiff.changedRecordKeys.has(key);
    const name = displayRecordName(type, id, isLive(b) ? now : old, impact.labels[key] ?? '');
    const detail = change === 'added'
      ? `Added in the later baseline${clientVisible ? ' (visible in External review)' : ' (private only)'}.`
      : change === 'removed'
        ? `Removed or retired since the earlier baseline${clientVisible ? ' (visible in External review)' : ' (private only)'}.`
        : `Updated between baselines${clientVisible ? ' (visible in External review)' : ' (private only)'}.`;
    return {
      id: `${change}:${key}`,
      name,
      recordType: type,
      recordId: id,
      change,
      beforeSummary: summarizeSnapshotRecord(type, a, old),
      afterSummary: summarizeSnapshotRecord(type, b, now),
      clientVisible,
      detail,
    };
  };

  const allRecordChanges: ChangeReviewRow[] = [
    ...impact.added.map(k => makeRecordRow(k, 'added')),
    ...impact.changed.map(k => makeRecordRow(k, 'changed')),
    ...impact.removed.map(k => makeRecordRow(k, 'removed')),
  ];

  const clientVisibleChanges = externalDiff.rows;

  const describeTestRow = (testKey: string, mode: 'retest' | 'removed'): ChangeReviewRow => {
    const [type, id, ...rest] = testKey.split(':');
    const key = `${type}:${id}`;
    const a = old.records.get(key);
    const b = now.records.get(key);
    const isGolden = rest[0] === 'golden';
    const caseName = isGolden ? rest.slice(1).join(':') : '';
    const baseName = displayRecordName(type, id, mode === 'removed' ? old : now, impact.labels[key] ?? '');
    const name = isGolden ? `${baseName} · example "${clipText(caseName, 100)}"` : `${baseName} · acceptance check`;
    const beforeCase = isGolden
      ? old.doc.technical.mappings.find(m => m.id === id)?.goldenCases.find(g => g.name === caseName)
      : undefined;
    const afterCase = isGolden
      ? now.doc.technical.mappings.find(m => m.id === id)?.goldenCases.find(g => g.name === caseName)
      : undefined;
    let beforeSummary: string;
    let afterSummary: string;
    if (isGolden) {
      if (mode === 'removed') {
        beforeSummary = summarizeGoldenCase(beforeCase);
        afterSummary = 'No longer present in later baseline';
      } else if (beforeCase && afterCase) {
        const diffed = diffGoldenCases(beforeCase, afterCase);
        beforeSummary = diffed.beforeSummary;
        afterSummary = diffed.afterSummary;
      } else if (!beforeCase && afterCase) {
        beforeSummary = 'Not present in earlier baseline';
        afterSummary = summarizeGoldenCase(afterCase);
      } else {
        beforeSummary = summarizeGoldenCase(beforeCase);
        afterSummary = 'Updated in later baseline';
      }
    } else {
      beforeSummary = summarizeSnapshotRecord(type, a, old);
      afterSummary = mode === 'removed' ? 'No longer present in later baseline' : summarizeSnapshotRecord(type, b, now);
    }
    return {
      id: `${mode}:${testKey}`,
      name,
      recordType: type,
      recordId: id,
      change: mode === 'removed' ? 'removed' : 'retest',
      beforeSummary,
      afterSummary,
      clientVisible: type === 'acceptance_criterion' && externalDiff.changedRecordKeys.has(key),
      detail: mode === 'removed'
        ? 'This test was in the earlier baseline and is absent from the later baseline. Decide whether to retire or replace it.'
        : 'Confirm the expected result and run this test again against the later baseline.',
    };
  };

  const testsToRepeat = impact.retest.map(t => describeTestRow(t, 'retest'));
  const removedTests = impact.removedTests.map(t => describeTestRow(t, 'removed'));

  const oldWorkUnits = new Map(workUnits(old.content).units.map(u => [u.key, u]));
  const estimatesToRevisit: ChangeReviewRow[] = impact.work
    .filter(row => row.change !== 'removed')
    .map(({ key, change, unit }) => {
      const recKey = `${unit.ref.type}:${unit.ref.id}`;
      const a = old.records.get(recKey);
      const b = now.records.get(recKey);
      const [statusLabel, nextAction] = WORK_WORDS[change];
      return {
        id: `estimate:${key}`,
        name: `${CATEGORY_LABELS[unit.category]} · ${clipText(unit.label, 140)}`,
        recordType: unit.ref.type,
        recordId: unit.ref.id,
        change: 'revisit',
        beforeSummary: unit.ref.type === 'engagement' ? (oldWorkUnits.get(key)?.label ?? 'Not present in earlier baseline') : summarizeSnapshotRecord(unit.ref.type, a, old),
        afterSummary: unit.ref.type === 'engagement' ? `${unit.label} (${statusLabel})` : summarizeSnapshotRecord(unit.ref.type, b, now),
        clientVisible: false,
        detail: `${statusLabel}: ${nextAction}`,
      };
    });

  const oldContextParts = contextParts(old.content);
  const newContextParts = contextParts(now.content);
  const unresolvedUncertainty: ChangeReviewRow[] = impact.uncertain.map((item, idx) => {
    const [type, id = ''] = item.key.split(':');
    const a = old.records.get(item.key);
    const b = now.records.get(item.key);
    const name = displayRecordName(type, id, isLive(b) ? now : old, impact.labels[item.key] ?? '');
    let beforeSummary: string;
    let afterSummary: string;
    if (type === 'engagement' && id === 'external_scope') {
      beforeSummary = 'External projection unavailable for automated diff';
      afterSummary = 'Inspect both External packages manually';
    } else if (type === 'engagement' && (Object.hasOwn(oldContextParts, id) || Object.hasOwn(newContextParts, id))) {
      const ctxDiff = diffContextField(id, oldContextParts[id], newContextParts[id]);
      beforeSummary = ctxDiff.beforeSummary;
      afterSummary = ctxDiff.afterSummary;
    } else {
      beforeSummary = summarizeSnapshotRecord(type, a, old);
      afterSummary = summarizeSnapshotRecord(type, b, now);
    }
    return {
      id: `uncertain:${idx}:${item.key}`,
      name,
      recordType: type,
      recordId: id,
      change: 'uncertain',
      beforeSummary,
      afterSummary,
      clientVisible: false,
      detail: item.reason,
    };
  });

  const recordChanges = bound(allRecordChanges);
  const boundedClientVisible = bound(clientVisibleChanges);
  const boundedTestsToRepeat = bound(testsToRepeat);
  const boundedRemovedTests = bound(removedTests);
  const boundedEstimatesToRevisit = bound(estimatesToRevisit);
  const boundedUnresolvedUncertainty = bound(unresolvedUncertainty);

  return {
    beforeRef: impact.beforeRef,
    afterRef: impact.afterRef,
    externalScopeChanged: externalDiff.externalScopeChanged,
    externalScopeStatus: externalDiff.status,
    newResponseNeeded: true,
    truncated,
    recordChanges,
    clientVisibleChanges: boundedClientVisible,
    testsToRepeat: boundedTestsToRepeat,
    removedTests: boundedRemovedTests,
    estimatesToRevisit: boundedEstimatesToRevisit,
    unresolvedUncertainty: boundedUnresolvedUncertainty,
  };
}
