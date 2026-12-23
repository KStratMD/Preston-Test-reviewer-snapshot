import { BlockList, isIP } from 'node:net';
import { z } from 'zod';
import data from './decision-contracts.json';
import type { DecisionContract } from './decisionDistribution';

export type DecisionKind = 'openai_decisions' | 'typesafe_jev' | 'openrouter_decisions' | 'local_decisions';
export type GeneratorKind = 'anthropic' | 'openai' | 'gemini' | 'openai_compatible';

export interface Destination {
  readonly kind: GeneratorKind | DecisionKind;
  readonly role: 'generator' | 'screener';
  readonly canonicalBaseUrl: string;
  readonly requestedModel: string;
  readonly versionLabel: string | null;
  readonly destinationClass: 'hosted' | 'custom_remote' | 'local';
}

export type RoleBinding = { role: Destination['role']; destination: Destination; generation: number };

const HOSTED_GENERATORS = {
  anthropic: 'https://api.anthropic.com',
  openai: 'https://api.openai.com',
  gemini: 'https://generativelanguage.googleapis.com',
} as const;
const contractSchema = z.strictObject({
  kind: z.enum(['openai_decisions', 'typesafe_jev', 'openrouter_decisions', 'local_decisions']),
  capability: z.literal('decision_choice'),
  operator: z.string().min(1),
  reference: z.url({ protocol: /^https$/ }),
  version: z.string().min(1),
  origin: z.url({ protocol: /^https$/ }).nullable(),
  path: z.string().regex(/^\/(?:[a-z0-9-]+\/)*[a-z0-9-]+$/),
  auth: z.enum(['bearer', 'optional_bearer']),
  billing: z.enum(['tokens', 'request_or_option', 'variable']),
  framing: z.enum(['openai_decisions', 'system_one', 'openrouter_decisions']),
  precision: z.number().int().min(0).max(64).nullable(),
  modelField: z.enum(['required', 'may_be_absent']),
  confidenceField: z.enum(['required', 'optional']),
  usage: z.strictObject({
    input: z.string().regex(/^[a-z_][a-z0-9_]*$/),
    output: z.string().regex(/^[a-z_][a-z0-9_]*$/).nullable(),
  }).nullable(),
});
type RegisteredDecisionContract = Readonly<z.infer<typeof contractSchema>> & DecisionContract;
const contradictionTaskContractSchema = z.strictObject({
  task: z.literal('contradiction_screening'),
  capability: z.literal('contradiction_screening'),
  rubricVersion: z.literal(1),
  labels: z.tuple([
    z.literal('consistent'),
    z.literal('conflicting'),
    z.literal('different_scope'),
    z.literal('insufficient'),
  ]),
  dateEnvironmentNote: z.string().min(1),
  maxProjectionBytes: z.number().int().positive().max(16384),
  supportedProviders: z.array(z.enum(['openai_decisions', 'typesafe_jev', 'openrouter_decisions', 'local_decisions'])).min(1).max(4),
});
export type RegisteredContradictionTaskContract = Readonly<{
  task: 'contradiction_screening';
  capability: 'contradiction_screening';
  rubricVersion: 1;
  labels: readonly ['consistent', 'conflicting', 'different_scope', 'insufficient'];
  dateEnvironmentNote: string;
  maxProjectionBytes: number;
  supportedProviders: readonly DecisionKind[];
}>;
const decisionContracts = new Map<Destination['kind'], RegisteredDecisionContract>();
let contradictionTaskContract: RegisteredContradictionTaskContract | null = null;
for (const [name, raw] of Object.entries(data)) {
  if (name === 'contradiction_screening') {
    const parsedTask = contradictionTaskContractSchema.parse(raw);
    if (new Set(parsedTask.supportedProviders).size !== parsedTask.supportedProviders.length) {
      throw new Error('invalid_decision_contract');
    }
    contradictionTaskContract = Object.freeze({
      task: parsedTask.task,
      capability: parsedTask.capability,
      rubricVersion: parsedTask.rubricVersion,
      labels: Object.freeze(['consistent', 'conflicting', 'different_scope', 'insufficient'] as const),
      dateEnvironmentNote: parsedTask.dateEnvironmentNote,
      maxProjectionBytes: parsedTask.maxProjectionBytes,
      supportedProviders: Object.freeze([...parsedTask.supportedProviders]),
    });
    continue;
  }
  const contract = contractSchema.parse(raw);
  const local = contract.kind === 'local_decisions';
  if (name !== contract.kind
    || (local !== (contract.origin === null) || local !== (contract.auth === 'optional_bearer'))
    || (contract.origin && new URL(contract.origin).origin !== contract.origin)) {
    throw new Error('invalid_decision_contract');
  }
  const usage = contract.usage && Object.freeze({ ...contract.usage, output: contract.usage.output ?? null });
  decisionContracts.set(contract.kind, Object.freeze({
    ...contract, usage: usage ?? null, precision: contract.precision ?? null, origin: contract.origin ?? null,
  }));
}

export function registeredDecisionContract(kind: Destination['kind']): RegisteredDecisionContract | null {
  return decisionContracts.get(kind) ?? null;
}

export function registeredContradictionTaskContract(): RegisteredContradictionTaskContract | null {
  return contradictionTaskContract;
}

const canonicalDestinations = new WeakSet<Destination>();

// RIR allocations from https://www.iana.org/assignments/ipv6-unicast-address-assignments.
// The rest of 2000::/3 includes space reserved for future allocation.
const ipv6RirAllocations = new BlockList();
for (const [address, length] of [
  ['2001:200::', 23],
  ['2001:400::', 23],
  ['2001:600::', 23],
  ['2001:800::', 22],
  ['2001:c00::', 23],
  ['2001:e00::', 23],
  ['2001:1200::', 23],
  ['2001:1400::', 22],
  ['2001:1800::', 23],
  ['2001:1a00::', 23],
  ['2001:1c00::', 22],
  ['2001:2000::', 19],
  ['2001:4000::', 23],
  ['2001:4200::', 23],
  ['2001:4400::', 23],
  ['2001:4600::', 23],
  ['2001:4800::', 23],
  ['2001:4a00::', 23],
  ['2001:4c00::', 23],
  ['2001:5000::', 20],
  ['2001:8000::', 19],
  ['2001:a000::', 20],
  ['2001:b000::', 20],
  ['2003::', 18],
  ['2400::', 12],
  ['2410::', 12],
  ['2600::', 12],
  ['2610::', 23],
  ['2620::', 23],
  ['2630::', 12],
  ['2800::', 12],
  ['2a00::', 12],
  ['2a10::', 12],
  ['2c00::', 12],
] as const) {
  ipv6RirAllocations.addSubnet(address, length, 'ipv6');
}

function invalidDestination(): never {
  throw new Error('invalid_destination');
}

// Accommodates long compatible API paths while bounding raw normalization work.
const MAX_BASE_LENGTH = 4096;

/** Literal-only policy. Transport also checks every resolved DNS answer before opening a socket. */
export function isPublicAddress(address: string): boolean {
  switch (isIP(address)) {
    case 4: {
      const [a, b, c] = address.split('.').map(Number);
      const special192 = a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2))
        || (b === 31 && c === 196) || (b === 52 && c === 193) || (b === 88 && c === 99)
        || (b === 175 && c === 48));
      const special198 = a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100));
      return a !== 0 && a !== 10 && a !== 127 && a < 224
        && !(a === 100 && b >= 64 && b <= 127) && !(a === 169 && b === 254)
        && !(a === 172 && b >= 16 && b <= 31) && !special192 && !special198
        && !(a === 203 && b === 0 && c === 113);
    }
    case 6: {
      if (address.includes('%') || !ipv6RirAllocations.check(address, 'ipv6')) return false;
      const host = new URL(`https://[${address}]`).hostname.slice(1, -1);
      const [first, second, third] = host.split(':').map(group => group === '' ? 0 : Number.parseInt(group, 16));
      // These special-purpose assignments sit inside the RIR allocations.
      return !(first === 0x2001 && second === 0xdb8)
        && !(first === 0x2620 && second === 0x4f && third === 0x8000);
    }
    default: return false;
  }
}

function validateBase(raw: unknown): { base: string; local: boolean } {
  if (typeof raw !== 'string' || raw.length > MAX_BASE_LENGTH || /[\s\p{Cc}\\@?#]/u.test(raw)) invalidDestination();
  // Inspect the authority and path before URL can remove or reinterpret their raw spelling.
  const parts = /^(https?):\/\/(\[[\da-f:.]+\]|[^/:%\[\]]+)(?::\d+)?(\/.*)?$/iu.exec(raw);
  if (!parts) invalidDestination();
  const rawHost = parts[2].toLowerCase();
  const path = parts[3] ?? '';
  if (path.split('/').some(segment => segment === '.' || segment === '..')
      || /%(?:[01][0-9a-f]|20|25|2e|2f|5c|7f)|%(?![\da-f]{2})/i.test(path)) invalidDestination();

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return invalidDestination();
  }
  const local = url.hostname === '127.0.0.1' || url.hostname === '[::1]' || url.hostname === 'localhost';
  const address = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
  const family = isIP(address);
  if (url.hostname.endsWith('.') || ((local || family === 4) && rawHost !== url.hostname)
      || (!local && family !== 0 && !isPublicAddress(address))) invalidDestination();
  if (url.protocol !== 'https:' && (!local || url.protocol !== 'http:')) invalidDestination();
  const base = url.origin + url.pathname.replace(/\/+$/, '');
  if (base.length > MAX_BASE_LENGTH) invalidDestination();
  return { base, local };
}

function validModel(value: unknown, allowSlash: boolean): value is string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 128) return false;
  const validCharacters = allowSlash ? /^[a-z0-9][a-z0-9._:/-]*$/i : /^[a-z0-9][a-z0-9._:-]*$/i;
  // JavaScript's end anchor can match before a final line terminator.
  if (!validCharacters.test(value) || /\s/u.test(value)) return false;
  return !value.split('/').some(segment => segment === '' || segment === '.' || segment === '..');
}

export function canonicalDestination(input: unknown): Destination {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) invalidDestination();
  const { kind, role, requestedModel, versionLabel, canonicalBaseUrl } = input as Record<string, unknown>;
  const hostedGenerator = kind === 'anthropic' || kind === 'openai' || kind === 'gemini';
  const generator = hostedGenerator || kind === 'openai_compatible';
  const hostedDecision = kind === 'openai_decisions' || kind === 'typesafe_jev' || kind === 'openrouter_decisions';
  const expectedRole = generator ? 'generator' : 'screener';
  if ((!generator && !hostedDecision && kind !== 'local_decisions')
      || role !== expectedRole) invalidDestination();

  const allowSlash = kind === 'openai_compatible' || kind === 'openrouter_decisions';
  if (!validModel(requestedModel, allowSlash)) invalidDestination();
  let label: string | null = null;
  if (versionLabel != null) {
    if (!validModel(versionLabel, allowSlash)) invalidDestination();
    label = versionLabel;
  }

  const contract = registeredDecisionContract(kind);
  const fixedBase = hostedGenerator ? HOSTED_GENERATORS[kind] : contract?.origin ?? undefined;
  const { base, local } = validateBase(canonicalBaseUrl === undefined ? fixedBase : canonicalBaseUrl);
  const origin = new URL(base).origin;
  if ((fixedBase !== undefined && base !== fixedBase) || (hostedDecision && local)
      || (kind === 'local_decisions' && (!local || (base !== origin && base !== origin + '/v1')))) invalidDestination();

  const destination: Destination = Object.freeze({
    kind, role: expectedRole, canonicalBaseUrl: kind === 'local_decisions' ? origin : base, requestedModel, versionLabel: label,
    destinationClass: local ? 'local' : hostedGenerator || hostedDecision ? 'hosted' : 'custom_remote',
  });
  canonicalDestinations.add(destination);
  return destination;
}

export function requestTarget(destination: Destination): URL {
  // Wire construction uses the immutable snapshot issued by canonicalDestination.
  if (!canonicalDestinations.has(destination)) invalidDestination();
  const { kind, canonicalBaseUrl, requestedModel } = destination;
  let suffix: string;
  switch (kind) {
    case 'anthropic': suffix = '/v1/messages'; break;
    case 'openai': suffix = '/v1/chat/completions'; break;
    case 'gemini': suffix = `/v1beta/models/${encodeURIComponent(requestedModel)}:generateContent`; break;
    case 'openai_compatible': suffix = '/chat/completions'; break;
    default: {
      const contract = registeredDecisionContract(kind);
      if (!contract) throw new Error('decision_contract_unavailable');
      suffix = contract.path;
    }
  }
  const base = new URL(canonicalBaseUrl);
  const target = new URL(canonicalBaseUrl + suffix);
  const expectedPath = (base.pathname === '/' ? '' : base.pathname) + suffix;
  if (target.origin !== base.origin || target.pathname !== expectedPath || target.search || target.hash) {
    invalidDestination();
  }
  return target;
}
