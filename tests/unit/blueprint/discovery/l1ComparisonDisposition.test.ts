import {
  ComparisonRefusal, parseScope, presentationMapSha256For, SCREENING_ARMS,
} from '../../../../src/blueprint/discovery/l1ComparisonProtocol';
import { scoreScreening } from '../../../../src/blueprint/discovery/l1ComparisonScore';
import {
  CONTRACT_RULE_DOCUMENTATION, DISPOSITION_VALUES, dispositionForArm, familyDifferences, type DispositionValue,
} from '../../../../src/blueprint/discovery/l1ComparisonDisposition';

const SHA = (char: string): string => char.repeat(64);
const MAX_INT = 2 ** 31 - 1;

function refusal(fn: () => unknown): ComparisonRefusal {
  try {
    fn();
  } catch (error) {
    if (error instanceof ComparisonRefusal) return error;
    throw error;
  }
  throw new Error('expected a ComparisonRefusal, but the call returned');
}

/** One packet per `packets`, each with `families` families of one pair. Family ids are p01-f01, p01-f02, ... */
function scopeWith(packets: number, families: number): Record<string, unknown> {
  const two = (n: number) => String(n).padStart(2, '0');
  const base = {
    format: 'blueprint-l1-comparison-fixture-scope',
    schemaVersion: 1,
    corpus: {
      packets: Array.from({ length: packets }, (_, p) => ({
        packetId: `p${two(p + 1)}`,
        families: Array.from({ length: families }, (__, f) => ({
          familyId: `p${two(p + 1)}-f${two(f + 1)}`,
          pairIds: [`p${two(p + 1)}-f${two(f + 1)}-q1`],
        })),
      })),
    },
    arms: [...SCREENING_ARMS],
    presentationArms: ['llm_screen'],
    orderSeedSha256: SHA('a'),
    roles: { operator: 'M1', reviewers: ['R1', 'R2'] },
    rubricSha256: SHA('b'),
    presentationMapSha256: SHA('0'),
    timingSchemaVersion: 1,
    preregistrationSha256: null as string | null,
  };
  return { ...base, presentationMapSha256: presentationMapSha256For(base) };
}

const familyIds = (count: number): string[] => Array.from({ length: count }, (_, f) => `p01-f${String(f + 1).padStart(2, '0')}`);
const rowsOf = (pairs: [number, number][]) => pairs.map(([a, b], at) => ({ familyId: familyIds(pairs.length)[at], a, b }));

describe('l1ComparisonDisposition: family differences', () => {
  it('D1: matches hand computation for an odd family count', () => {
    // d = [3, -3, 0, 7, -1]; S = 6; sorted [-3, -1, 0, 3, 7]
    const result = familyDifferences(scopeWith(1, 5), rowsOf([[5, 2], [1, 4], [2, 2], [10, 3], [0, 1]]));
    expect(result).toMatchObject({
      n: 5, positive: 2, negative: 2, zero: 1, sum: 6, mean: { num: 6, den: 5 }, min: -3, max: 7,
      median: { num: 0, den: 1 },
      lofo: { status: 'defined', min: { num: -1, den: 4 }, max: { num: 9, den: 4 } },
      qualityEvidence: 'contract_only', authenticity: 'mechanical_fixture_only',
    });
  });

  it('D1: matches hand computation for an even family count', () => {
    // d = [1, 2, 4, 8]; S = 15; median (2 + 4) / 2
    const result = familyDifferences(scopeWith(1, 4), rowsOf([[1, 0], [2, 0], [4, 0], [8, 0]]));
    expect(result).toMatchObject({
      n: 4, positive: 4, negative: 0, zero: 0, sum: 15, mean: { num: 15, den: 4 }, min: 1, max: 8,
      median: { num: 6, den: 2 },
      lofo: { status: 'defined', min: { num: 7, den: 3 }, max: { num: 14, den: 3 } },
    });
  });

  it('is invariant to the order of the input rows', () => {
    const rows = rowsOf([[5, 2], [1, 4], [2, 2], [10, 3], [0, 1]]);
    const scope = scopeWith(1, 5);
    expect(familyDifferences(scope, [...rows].reverse())).toEqual(familyDifferences(scope, rows));
  });

  it('reports lofo as not measured for one family, with no interval fields anywhere', () => {
    const result = familyDifferences(scopeWith(1, 1), rowsOf([[4, 1]]));
    expect(result.lofo).toEqual({ status: 'not_measured', reason: 'insufficient_families' });
    expect(Object.keys(result).sort()).toEqual([
      'authenticity', 'format', 'lofo', 'max', 'mean', 'median', 'min', 'n', 'negative', 'positive',
      'qualityEvidence', 'schemaVersion', 'scopeSha256', 'sum', 'zero',
    ]);
    const text = JSON.stringify(result);
    for (const word of ['interval', 'confidence', 'pValue', 'threshold', 'significant']) expect(text).not.toContain(word);
  });

  it('enforces integer bounds of 2^31 - 1 and finite values', () => {
    const scope = scopeWith(1, 2);
    const at = (a: number, b: number) => rowsOf([[a, b], [0, 0]]);
    expect(familyDifferences(scope, at(MAX_INT, -MAX_INT)).sum).toBe(2 * MAX_INT);
    for (const bad of [MAX_INT + 1, -MAX_INT - 1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(refusal(() => familyDifferences(scope, at(bad, 0))).code).toBe('input_out_of_bounds');
      expect(refusal(() => familyDifferences(scope, at(0, bad))).code).toBe('input_out_of_bounds');
    }
    expect(refusal(() => familyDifferences(scope, [{ familyId: 'p01-f01', a: '1', b: 0 }, { familyId: 'p01-f02', a: 0, b: 0 }])).code).toBe('invalid_input');
  });

  it('checks the row count bound before it parses any row', () => {
    const oversize = Array.from({ length: 3_841 }, () => 0);
    expect(refusal(() => familyDifferences(scopeWith(1, 2), oversize)).code).toBe('input_out_of_bounds');
  });

  it('refuses hostile row collections and nested fields without reading them', () => {
    const scope = scopeWith(1, 1);
    const read = jest.fn(() => { throw new Error('family statistic read'); });
    const rows = rowsOf([[3, 1]]);
    const accessor = Object.defineProperty({ ...rows[0] }, 'a', { enumerable: true, get: read });
    expect(refusal(() => familyDifferences(scope, new Proxy(rows, { get: read }))).code).toBe('invalid_input');
    expect(refusal(() => familyDifferences(scope, [accessor])).code).toBe('invalid_input');
    expect(read).not.toHaveBeenCalled();
  });

  it('validates the rows against the scope families', () => {
    const scope = scopeWith(1, 3);
    const rows = rowsOf([[1, 0], [2, 0], [3, 0]]);
    expect(refusal(() => familyDifferences(scope, rows.slice(1))).code).toBe('family_set_mismatch');
    expect(refusal(() => familyDifferences(scope, [...rows.slice(1), { familyId: 'p01-f99', a: 1, b: 0 }])).code).toBe('family_mismatch');
    expect(refusal(() => familyDifferences(scope, [...rows, rows[0]])).code).toBe('duplicate_record');
    expect(refusal(() => familyDifferences(scope, [{ ...rows[0], extra: 1 }, ...rows.slice(1)])).code).toBe('invalid_input');
    expect(refusal(() => familyDifferences({ format: 'blueprint-l1-comparison-minimum-descriptor' }, rows)).code).toBe('not_fixture_scope');
  });

  it('D1: handles the maximum valid fixture of 3,840 families exactly, without a corpus limit of 100,000', () => {
    // Elapsed time is not asserted: Jest fake timers freeze Date. Completion inside the 30 s test timeout is the bound.
    const scope = scopeWith(32, 120);
    const ids = [...parseScope(scope).index.families.keys()];
    expect(ids).toHaveLength(3_840);
    const rows = ids.map(familyId => ({ familyId, a: MAX_INT, b: -MAX_INT }));
    const d = 2 * MAX_INT;
    const result = familyDifferences(scope, rows);
    expect(result).toMatchObject({
      n: 3_840, positive: 3_840, sum: 3_840 * d, min: d, max: d,
      median: { num: 2 * d, den: 2 },
      lofo: { status: 'defined', min: { num: 3_840 * d - d, den: 3_839 }, max: { num: 3_840 * d - d, den: 3_839 } },
    });
    expect(Number.isSafeInteger(result.sum)).toBe(true);
  }, 30_000);
});

describe('l1ComparisonDisposition: dispositions', () => {
  const scope = scopeWith(1, 1);
  const key = {
    format: 'blueprint-l1-comparison-fixture-key', schemaVersion: 1, qualityEvidence: 'contract_only',
    scopeSha256: parseScope(scope).scopeSha256, labels: [{ pairId: 'p01-f01-q1', label: 'supports_text' }],
  };
  const records = {
    format: 'blueprint-l1-comparison-screening-records', schemaVersion: 1, component: 'fixed_pair_screening',
    scopeSha256: parseScope(scope).scopeSha256,
    records: SCREENING_ARMS.map(arm => ({
      arm, pairId: 'p01-f01-q1', familyId: 'p01-f01', packetId: 'p01', outcome: { availability: 'available', label: 'supports_text' },
    })),
  };
  const report = () => scoreScreening(scope, key, records);

  it('binds both dispositions to the requested scope and refuses a score from another scope', () => {
    const result = report();
    expect(dispositionForArm(scope, 'llm_screen', result).scopeSha256).toBe(result.scopeSha256);
    expect(dispositionForArm(scope, 'llm_screen', null).scopeSha256).toBe(result.scopeSha256);
    const otherScope = scopeWith(1, 2);
    expect(refusal(() => dispositionForArm(otherScope, 'llm_screen', result)).code).toBe('scope_mismatch');
  });

  it('D2: every call returns inconclusive or not_measured, never pass', () => {
    const seen = new Set<string>();
    for (const arm of SCREENING_ARMS) {
      for (const input of [report(), null]) {
        const result = dispositionForArm(scope, arm, input);
        seen.add(result.disposition);
        expect(DISPOSITION_VALUES).toContain(result.disposition);
        expect(JSON.stringify(result)).not.toMatch(/"pass"|"fail"|"measured"/);
        expect(result).toMatchObject({ qualityEvidence: 'contract_only', authenticity: 'mechanical_fixture_only', arm });
      }
    }
    expect([...seen].sort()).toEqual(['inconclusive', 'not_measured']);
    expect([...DISPOSITION_VALUES]).toEqual(['inconclusive', 'not_measured']);
  });

  it('D2: carries the fixed reasons, and Kev additionally needs an independently passing LLM-only arm', () => {
    const base = ['contract_only_fixture', 'no_reviewed_preregistration', 'material_metric_not_measured'];
    expect(dispositionForArm(scope, 'manual_screen', report()).reasons).toEqual(base);
    expect(dispositionForArm(scope, 'llm_screen', report()).reasons).toEqual(base);
    expect(dispositionForArm(scope, 'kev_screen', report()).reasons).toEqual([...base, 'requires_independently_passing_llm_only']);
    expect(dispositionForArm(scope, 'llm_screen', null)).toMatchObject({ disposition: 'not_measured', reasons: [...base, 'no_report'] });
    expect(dispositionForArm(scope, 'kev_screen', null).reasons).toEqual([...base, 'no_report', 'requires_independently_passing_llm_only']);
  });

  it('D2: the pass literal is absent from the disposition type', () => {
    expect(DISPOSITION_VALUES).not.toContain('pass');
    const allowed: DispositionValue[] = ['inconclusive', 'not_measured'];
    expect(allowed).toHaveLength(2);
  });

  it('refuses an unlisted arm, a free-discovery arm and a restamped or extended report', () => {
    expect(refusal(() => dispositionForArm(scope, 'free_manual_discovery', report())).code).toBe('wrong_component');
    expect(refusal(() => dispositionForArm(scope, 'manual', report())).code).toBe('wrong_component');
    expect(refusal(() => dispositionForArm(scope, 'other_arm', report())).code).toBe('invalid_input');
    const twoArmScope = { ...scope, arms: ['manual_screen', 'llm_screen'] };
    const scopeSha256 = parseScope(twoArmScope).scopeSha256;
    const twoArmReport = scoreScreening(twoArmScope, { ...key, scopeSha256 }, {
      ...records, scopeSha256, records: records.records.filter(row => row.arm !== 'kev_screen'),
    });
    expect(refusal(() => dispositionForArm(twoArmScope, 'kev_screen', twoArmReport)).code).toBe('unknown_arm');
    expect(refusal(() => dispositionForArm(twoArmScope, 'kev_screen', null)).code).toBe('unknown_arm');

    const restamped = JSON.parse(JSON.stringify(report())) as { materialMetrics: { omissions: { status: string } } };
    restamped.materialMetrics.omissions.status = 'measured';
    expect(refusal(() => dispositionForArm(scope, 'llm_screen', restamped)).code).toBe('invalid_input');
    expect(refusal(() => dispositionForArm(scope, 'llm_screen', { ...JSON.parse(JSON.stringify(report())), verdict: 'pass' })).code).toBe('invalid_input');
  });

  it('keeps the contract rule text as documentation, not as an evaluated rule', () => {
    expect(typeof CONTRACT_RULE_DOCUMENTATION).toBe('string');
    expect(CONTRACT_RULE_DOCUMENTATION.length).toBeGreaterThan(0);
  });
});

describe('D5 disposition report provenance', () => {
  it('refuses structurally plausible caller reports and clones before reading any field', () => {
    const scope = scopeWith(1, 1);
    const scopeSha256 = parseScope(scope).scopeSha256;
    const report = scoreScreening(scope, {
      format: 'blueprint-l1-comparison-fixture-key', schemaVersion: 1, qualityEvidence: 'contract_only',
      scopeSha256, labels: [{ pairId: 'p01-f01-q1', label: 'supports_text' }],
    }, {
      format: 'blueprint-l1-comparison-screening-records', schemaVersion: 1, component: 'fixed_pair_screening',
      scopeSha256, records: SCREENING_ARMS.map(arm => ({
        arm, pairId: 'p01-f01-q1', familyId: 'p01-f01', packetId: 'p01',
        outcome: { availability: 'available', label: 'supports_text' },
      })),
    });
    expect(dispositionForArm(scope, 'llm_screen', report).disposition).toBe('inconclusive');
    expect(refusal(() => dispositionForArm(scope, 'llm_screen', { ...report })).code).toBe('invalid_input');
    const read = jest.fn(() => { throw new Error('report field read'); });
    expect(refusal(() => dispositionForArm(scope, 'llm_screen', new Proxy(report, { get: read }))).code).toBe('invalid_input');
    expect(read).not.toHaveBeenCalled();
  });
});
