import { deriveReadiness } from '../../../../src/blueprint/engagement/readiness';
import * as fixtures from '../engagement/fixtures';
import snapshot from './readiness.snapshot.json';
it.each(snapshot.entries)('preserves base P2 readiness for $fixture with explicit inputs', entry => {
  const fixture = entry.fixture === 'emptyEngagement' ? fixtures.emptyEngagement : fixtures.syntheticEngagement;
  expect(deriveReadiness(fixture(), entry.inputs)).toEqual(entry.readiness);
});
