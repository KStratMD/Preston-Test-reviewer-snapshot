import * as attestations from '../../../src/blueprint/attestations';
import * as githubReviews from '../../../src/blueprint/githubReviews';
import { deriveArgs } from './helpers';

it('uses one VERIFIED set across both import paths', async () => {
  const throughTransport = await githubReviews.deriveAttestations(deriveArgs());
  const throughPure = await attestations.deriveAttestations(deriveArgs());
  expect(attestations.isVerified(throughTransport.attestations)).toBe(true);
  expect(githubReviews.isVerified(throughPure.attestations)).toBe(true);
  expect(attestations.deriveAttestations).toBe(githubReviews.deriveAttestations);
  expect(attestations.isVerified).toBe(githubReviews.isVerified);
  expect(attestations.HeadMovedError).toBe(githubReviews.HeadMovedError);
});
