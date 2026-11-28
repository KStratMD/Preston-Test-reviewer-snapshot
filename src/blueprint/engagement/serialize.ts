import type { EngagementDocument } from './document';
export const SAVE_SUFFIX = '.squire-engagement.private.json';
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const sortKeys = (v: unknown): unknown => Array.isArray(v) ? v.map(sortKeys) : isRecord(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])])) : v;
/** Opaque generated file name: never the customer reference or title. */
export function saveFileName(doc: EngagementDocument): string { return `engagement-${doc.engagementId.replace(/^eng_/, '')}${SAVE_SUFFIX}`; }
/** Canonical, human-readable JSON with a trailing newline; only `revision.savedAt` is stamped. */
export function serializeEngagement(doc: EngagementDocument, savedAt: string): string { return JSON.stringify(sortKeys({ ...doc, revision: { ...doc.revision, savedAt } }), null, 2) + '\n'; }
