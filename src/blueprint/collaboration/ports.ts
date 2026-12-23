import { createHmac } from 'node:crypto';
import type { IdentityIndexEntry, IdentityVerification, Result, ScanResult, VerifiedPrincipal } from './contracts';

export interface Clock { now(): number }
export interface RandomSource { bytes(n: number): Buffer }
export interface SecretHasher { digest(value: string): string }
export interface IdentityPort { verify(assertion: unknown): Result<IdentityVerification> }
export interface ContentScanner { scan(text: string): ScanResult }

export function hmacHasher(key: Buffer): SecretHasher {
  const capturedKey = Buffer.from(key);
  return { digest: value => createHmac('sha256', capturedKey).update(value).digest('hex') };
}

export function normaliseIdentifier(raw: string): string | undefined {
  const value = raw.trim().toLowerCase();
  if (value.length > 254 || /[\s\p{Cc}]/u.test(value)) return undefined;
  const separator = value.lastIndexOf('@');
  if (separator < 1 || value.indexOf('@') !== separator) return undefined;
  const domain = value.slice(separator + 1);
  return domain === 'example.test' || domain === 'example.invalid' ? value : undefined;
}

export const nullScanner: ContentScanner = {
  scan(): ScanResult {
    return { status: 'not_scanned', codes: [] };
  },
};

type SyntheticAssertion = { kind: VerifiedPrincipal['kind']; identifier: string };

function decodeAssertion(input: unknown): SyntheticAssertion | undefined {
  if (input === null || typeof input !== 'object') return undefined;
  try {
    const prototype: unknown = Object.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) return undefined;
    const fields = Object.getOwnPropertyDescriptors(input);
    if (Reflect.ownKeys(fields).length !== 3) return undefined;
    const synthetic: unknown = fields.synthetic?.value;
    const kind: unknown = fields.kind?.value;
    const identifier: unknown = fields.identifier?.value;
    if (synthetic !== true || (kind !== 'internal' && kind !== 'customer') || typeof identifier !== 'string') return undefined;
    return { kind, identifier };
  } catch {
    return undefined;
  }
}

const denied = Object.freeze({ ok: false, code: 'synthetic_identity_required' } as const);

export class SyntheticIdentityProvider implements IdentityPort {
  constructor(
    private readonly hasher: SecretHasher,
    private readonly random: RandomSource,
    private readonly readIdentitySnapshot: () => ReadonlyMap<string, IdentityIndexEntry>,
  ) {}

  verify(input: unknown): Result<IdentityVerification> {
    const assertion = decodeAssertion(input);
    if (!assertion) return denied;
    const normalized = normaliseIdentifier(assertion.identifier);
    if (!normalized) return denied;

    const identifierDigest = this.hasher.digest(normalized);
    if (!/^[a-f0-9]{64}$/.test(identifierDigest)) return denied;
    const existing = this.readIdentitySnapshot().get(identifierDigest);
    if (existing && (existing.kind !== assertion.kind || existing.identifierDigest !== identifierDigest)) return denied;

    const principalId = existing?.principalId ?? `prn_${this.random.bytes(8).toString('hex')}`;
    if (!/^prn_[a-f0-9]{16}$/.test(principalId)) return denied;
    const entry = { principalId, identifierDigest, kind: assertion.kind };
    return { ok: true, value: {
      principal: Object.freeze({ ...entry, assurance: 'synthetic' }),
      proposedIndex: existing ? null : Object.freeze(entry),
    } };
  }
}
