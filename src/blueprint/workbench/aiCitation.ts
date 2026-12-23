import { digestCanonical } from '../engagement/canonical';
import type { EngagementDocument } from '../engagement/document';
import { findRecord, type RecordRef } from '../engagement/records';
import { classifyRecords, type ClassificationIndex } from './aiClassification';
import { substantiveDigest } from './aiEvidence';
import { recordContent, savedQuotes, type ProjectedQuote, type ProjectionFeature, type QuoteLocation,
  type RecordProjection } from './aiProjection';

export type CitationRole = 'subject' | 'evidence';
export type CitationState = 'unchanged' | 'changed' | 'missing';
export type CitationSelection = Readonly<{ fields: readonly string[] } | { quoteIndex: number }>;
export type CitationRecipe = Readonly<{
  version: 1;
  feature: ProjectionFeature;
  role: CitationRole;
  ref: RecordRef;
  visibility: 'visible' | 'withheld';
  fields: readonly string[];
  d3Fields?: readonly string[];
  projectedDigest: string | null;
  quote?: QuoteLocation;
}>;

function invalidCitation(): never {
  throw new Error('invalid_citation');
}

const quoteDigest = ({ text, sourceDigest }: ProjectedQuote): string => digestCanonical({ text, sourceDigest });

export function makeCitation(projection: RecordProjection, handle: string, role: CitationRole,
  selection?: CitationSelection): CitationRecipe {
  const entry = projection.entries.find(({ record }) => record.handle === handle);
  if (!entry || (role !== 'subject' && role !== 'evidence')) return invalidCitation();
  const { ref, record } = entry;
  const recipe = { version: 1 as const, feature: projection.feature, role, ref, visibility: record.visibility };

  if (record.visibility === 'withheld') {
    if (role !== 'subject' || selection !== undefined) return invalidCitation();
    return { ...recipe, fields: [], projectedDigest: null };
  }
  if (selection && 'quoteIndex' in selection) {
    if (!Number.isSafeInteger(selection.quoteIndex) || selection.quoteIndex < 0) return invalidCitation();
    const quote = entry.quotes[selection.quoteIndex];
    if (!quote) return invalidCitation();
    return { ...recipe, fields: [], quote: quote.location, projectedDigest: quoteDigest(quote) };
  }

  const fields = [...(selection && 'fields' in selection ? selection.fields : Object.keys(record.fields))].sort();
  if (!fields.length || new Set(fields).size !== fields.length
    || !fields.every(field => Object.hasOwn(record.fields, field) && record.fields[field].trim())) return invalidCitation();
  const projected = Object.fromEntries(fields.map(field => [field, record.fields[field]]));
  const d3Fields = fields.filter(field => entry.d3Fields.includes(field));
  return { ...recipe, fields, ...(d3Fields.length ? { d3Fields } : {}), projectedDigest: digestCanonical(projected) };
}

export function compareCitation(doc: EngagementDocument, recipe: CitationRecipe,
  classify: () => ClassificationIndex = () => classifyRecords(doc)): CitationState {
  const record = findRecord(doc, recipe.ref);
  if (!record) return 'missing';
  // Retirement retains the identity of a historical subject.
  if (recipe.visibility === 'withheld') return 'unchanged';
  if (record.status !== 'active') return 'missing';
  if (recipe.quote) {
    const { attributionId, quoteIndex } = recipe.quote;
    const row = doc.evidence.find(item => item.id === attributionId);
    const saved = row ? savedQuotes(row, recipe.ref) : null;
    const quote = saved?.quotes[quoteIndex];
    if (!saved || !quote) return 'missing';
    return saved.acceptedDigest === substantiveDigest(doc, recipe.ref) && quoteDigest(quote) === recipe.projectedDigest
      ? 'unchanged' : 'changed';
  }
  const content = Object.fromEntries(recordContent(recipe.feature, recipe.ref.type, record));
  if (!recipe.fields.length) return 'changed';
  const current = classify();
  const privateFields = new Set(recipe.d3Fields);
  for (const field of recipe.fields) {
    const { tier } = current.lookup(recipe.ref, field);
    if (!Object.hasOwn(content, field) || tier === 'unclassified' || tier === 'D4'
      || (tier === 'D3' && !privateFields.has(field))) return 'changed';
  }
  const projected = Object.fromEntries(recipe.fields.map(field => [field, content[field]]));
  return digestCanonical(projected) === recipe.projectedDigest ? 'unchanged' : 'changed';
}
