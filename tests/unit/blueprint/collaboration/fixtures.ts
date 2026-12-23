import type { CollaborationPolicy } from '../../../../src/blueprint/collaboration/policy';
import type { Publication, Result } from '../../../../src/blueprint/collaboration/contracts';
import type { InMemoryCollaborationStore, StoreDelta } from '../../../../src/blueprint/collaboration/store';

const day = 86_400_000;

export const SYNTHETIC_REHEARSAL_POLICY: CollaborationPolicy = {
  id: 'synthetic_rehearsal_unapproved',
  invitations: { defaultTtlMs: 3 * day, maxTtlMs: 7 * day, maxOutstanding: 50, purgeDays: 30 },
  retention: { contentDays: 90, evidenceYears: 6, deploymentDays: 2191, checkpointDays: 2191, markerDays: 2191 },
  audit: { maxEvents: 100_000, segmentMaxEvents: 500, segmentMaxDays: 30, maxMarkers: 100_000 },
  reserves: { global: 6, destination: 5, markers: 2 },
  registration: { maxActive: 3, servedResidencies: ['synthetic-region'] },
};

export function copyPolicy(): CollaborationPolicy {
  return structuredClone(SYNTHETIC_REHEARSAL_POLICY);
}

export const TEST_KEY = Buffer.from('test-only blueprint collaboration HMAC seed', 'utf8');

export function fixedClock(start: number) {
  let now = start;
  return {
    now: () => now,
    advance(ms: number) { now += ms; },
  };
}

export function counterRandom() {
  let counter = 1n;
  return {
    bytes(size: number): Buffer {
      const bytes = Buffer.alloc(size);
      const sequence = Buffer.alloc(8);
      sequence.writeBigUInt64BE(counter);
      counter += 1n;
      sequence.copy(bytes, Math.max(size - sequence.length, 0), Math.max(sequence.length - size, 0));
      return bytes;
    },
  };
}

export function retirementState(store: InMemoryCollaborationStore, knownSegments: readonly string[], principalIds: readonly string[]): string {
  const { audit, ...state } = store.readSnapshot();
  const segments = [...new Set([state.deploymentSegment, ...knownSegments, ...audit.deploymentSegments().map(segment => segment.id)])];
  const indexes = Object.entries(state).map(([key, value]) => [key,
    value instanceof Map ? [...value.entries()] : value instanceof Set ? [...value] : value]);
  const chains = segments.map(segment => ({ segment, events: audit.readSegment(segment), reserves: audit.reserveUse(segment),
    aliases: principalIds.map(principalId => audit.lookupAlias(segment, principalId) ?? null) }));
  return JSON.stringify({ indexes, chains, deploymentSegments: audit.deploymentSegments() });
}

export function readWithCorruptPublication<T>(
  store: InMemoryCollaborationStore, publicationId: string, corrupt: (row: Publication) => Publication, read: () => T,
): T {
  const transact = store.transact.bind(store);
  let injected = false;
  const transaction = jest.spyOn(store, 'transact').mockImplementationOnce(
    <V>(build: (draft: StoreDelta) => Result<V>, observedAt?: number): Result<V> => transact(draft => {
      const original = draft.publications.get(publicationId);
      if (!original) throw new Error('missing test publication');
      draft.publications.set(publicationId, corrupt(original));
      injected = true;
      try {
        return build(draft);
      } finally {
        draft.publications.set(publicationId, original);
      }
    }, observedAt),
  );
  try {
    const result = read();
    if (!injected) throw new Error('corrupt publication fixture was not exercised');
    return result;
  } finally {
    transaction.mockRestore();
  }
}
