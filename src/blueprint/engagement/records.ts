import type { z } from 'zod';
import { RecordSchemas, type EngagementDocument } from './document';

export type RecordType = keyof typeof RecordSchemas;
export const RECORD_TYPES = Object.keys(RecordSchemas) as RecordType[];
export interface RecordRef { type: RecordType; id: string }
type Section = keyof Pick<EngagementDocument, 'discovery' | 'scope' | 'delivery' | 'technical'>;
interface RegistryEntry { section: Section | 'root'; collection: string; prefix: string; schema: z.ZodTypeAny }
const entry = (section: Section | 'root', collection: string, prefix: string, type: RecordType): RegistryEntry => ({ section, collection, prefix, schema: RecordSchemas[type] });
export const RECORD_REGISTRY: Record<RecordType, RegistryEntry> = {
  question: entry('discovery', 'questions', 'q', 'question'), response: entry('discovery', 'responses', 'resp', 'response'),
  contradiction: entry('discovery', 'contradictions', 'contra', 'contradiction'), follow_up: entry('discovery', 'followUps', 'fu', 'follow_up'),
  requirement: entry('scope', 'requirements', 'req', 'requirement'), outcome: entry('scope', 'outcomes', 'out', 'outcome'),
  inclusion: entry('scope', 'inclusions', 'inc', 'inclusion'), exclusion: entry('scope', 'exclusions', 'exc', 'exclusion'),
  option: entry('scope', 'options', 'opt', 'option'), assumption: entry('scope', 'assumptions', 'asm', 'assumption'),
  constraint: entry('scope', 'constraints', 'con', 'constraint'), dependency: entry('scope', 'dependencies', 'dep', 'dependency'),
  risk: entry('scope', 'risks', 'risk', 'risk'), unknown: entry('scope', 'unknowns', 'unk', 'unknown'),
  deliverable: entry('delivery', 'deliverables', 'del', 'deliverable'), milestone: entry('delivery', 'milestones', 'ms', 'milestone'),
  acceptance_criterion: entry('delivery', 'acceptanceCriteria', 'ac', 'acceptance_criterion'), change_request: entry('delivery', 'changeRequests', 'cr', 'change_request'),
  system: entry('technical', 'systems', 'sys', 'system'), transport: entry('technical', 'transports', 'tr', 'transport'),
  object: entry('technical', 'objects', 'obj', 'object'), ownership: entry('technical', 'ownership', 'own', 'ownership'),
  mapping: entry('technical', 'mappings', 'map', 'mapping'), rule: entry('technical', 'rules', 'rule', 'rule'),
  security_requirement: entry('technical', 'securityRequirements', 'sec', 'security_requirement'),
  evidence: entry('root', 'evidence', 'ev', 'evidence'), decision: entry('root', 'decisions', 'dec', 'decision'), capability: entry('root', 'capabilities', 'cap', 'capability'),
};
export type AnyRecord = z.infer<typeof RecordSchemas[RecordType]>;
export function listRecords(doc: EngagementDocument, type: RecordType): AnyRecord[] {
  const { section, collection } = RECORD_REGISTRY[type];
  const holder = section === 'root' ? doc : doc[section];
  return (holder as unknown as Record<string, AnyRecord[]>)[collection];
}
export function findRecord(doc: EngagementDocument, ref: RecordRef): AnyRecord | undefined {
  return listRecords(doc, ref.type).find(record => record.id === ref.id);
}
export function isRecordType(value: string): value is RecordType { return Object.prototype.hasOwnProperty.call(RECORD_REGISTRY, value); }
export function countIdentified(doc: EngagementDocument): number {
  const conditions = doc.history.acceptances.reduce((n, acceptance) => n + acceptance.conditions.length, 0);
  const v1 = doc.technical.v1;
  const v1Rows = v1.goals.length + v1.exceptions.length + v1.backlog.length + v1.blockers.length + v1.outcomes.length;
  return RECORD_TYPES.reduce((n, type) => n + listRecords(doc, type).length, 0) + v1Rows + doc.links.length + doc.history.baselines.length + doc.history.acceptances.length + conditions + doc.attachments.length;
}
