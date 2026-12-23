import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DeliveryReason, DeliveryState } from '../../../../src/blueprint/engagement/deliveryAssessment';

const delivery = require('../../../../src/blueprint/workbench/ui/delivery.js') as {
  describeState(result: { state: string; reasons: string[] }): string; explain(code: string | undefined): string;
};
const source = ['workbench/deliveryReceipt.ts', 'engagement/deliveryAssessment.ts'].map(name => readFileSync(join(__dirname, '../../../../src/blueprint', name), 'utf8')).join('\n');
/** Every code the receipt module can return, read from its own type declarations. */
const codes = [...new Set([...source.matchAll(/'([a-z]+(?:_[a-z]+)+)'/g)].map(match => match[1]))]
  .filter(code => !['external_review', 'internal_full', 'accepted_with_conditions', 'business_review_ready'].includes(code));
const states: DeliveryState[] = ['unverified', 'manifest_only', 'zip_checked', 'response_recorded', 'current_external', 'stale'];

it('explains every reason and refusal in plain words', () => {
  expect(codes).toEqual(expect.arrayContaining(['response_predates_package', 'newer_baseline', 'receipt_too_large'] satisfies (DeliveryReason | string)[]));
  for (const code of codes.filter(value => !states.includes(value as DeliveryState))) {
    expect(delivery.explain(code)).toMatch(/^[A-Z].{20,}[.]$/);
    expect(delivery.explain(code)).not.toContain('_');
    expect(delivery.explain(code)).not.toBe(delivery.explain('something_unknown'));
  }
});

it('claims a current External response for one state only', () => {
  for (const state of states) {
    const text = delivery.describeState({ state, reasons: [] });
    expect(text).not.toContain('_');
    expect(/current External response/.test(text)).toBe(state === 'current_external');
  }
  expect(delivery.describeState({ state: 'stale', reasons: ['newer_baseline'] })).toContain(delivery.explain('newer_baseline'));
  expect(delivery.describeState({ state: 'approved', reasons: [] })).toBe(delivery.describeState({ state: 'unverified', reasons: [] }));
});

it('does not say the engagement changed when the ZIP or the response is what is out of date', () => {
  for (const reason of ['zip_differs_from_issue', 'response_revoked', 'response_superseded']) {
    const text = delivery.describeState({ state: 'stale', reasons: [reason] });
    expect(text).toMatch(/^Out of date\. /);
    expect(text).not.toContain('current engagement');
  }
});

it('never calls a response a signature or an approval', () => {
  const all = [...codes.map(code => delivery.explain(code)), ...states.map(state => delivery.describeState({ state, reasons: [] }))].join(' ');
  expect(all).not.toMatch(/\bsigned?\b|signature|sign-off|approved|tamper/i);
});
