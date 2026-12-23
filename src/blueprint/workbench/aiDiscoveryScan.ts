import { scanPatterns, type OriginField, type SecretRegistry } from '../ai/credentials';
import type { LiveScanSubject } from '../discovery/liveRun';
import type { ApprovedRun } from './aiManifest';

type Source = ApprovedRun['packet']['sources'][number];
type ObjectView = Readonly<Record<string, unknown>>;

function object(value: unknown): ObjectView | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as ObjectView : undefined;
}

function passagePath(source: Source, passageId: unknown): string | undefined {
  const index = source.extraction.passages.findIndex(row => row.passageId === passageId);
  return index < 0 ? undefined : 'extraction/passages/' + index + '/text';
}

function cellPath(source: Source, sheet: unknown, row: unknown, column: unknown, field: string): string | undefined {
  const index = source.extraction.cells.findIndex(cell => cell.sheet === sheet && cell.row === row && cell.column === column);
  return index < 0 ? undefined : 'extraction/cells/' + index + '/' + field;
}

type Projection = { sourceId: unknown; path: string | undefined };

function toolProjection(subject: Extract<LiveScanSubject, { kind: 'tool' }>, path: readonly string[],
  sources: ReadonlyMap<string, Source>): Projection | undefined {
  const [envelope, branch, index, property, nested] = path;
  if (envelope !== 'result' || branch !== 'items') return;
  const result = object(subject.value.result);
  const header = object(result?.header);
  const item = object(Array.isArray(result?.items) ? result.items[Number(index)] : undefined);
  if (!item) return;
  if (result?.tool === 'inventory') {
    let original: string | undefined;
    if (property === 'displayName') original = 'displayName';
    if (property === 'declared' && nested) original = 'declared/' + nested;
    if (property === 'sheets' && nested) original = 'extraction/inventory/sheets/' + nested;
    return { sourceId: item.sourceId, path: original };
  }
  const sourceId = header?.sourceId;
  const source = typeof sourceId === 'string' ? sources.get(sourceId) : undefined;
  if (!source) return;
  if (result?.tool === 'read_passage' && property === 'text') {
    return { sourceId, path: passagePath(source, item.passageId) };
  }
  if (result?.tool === 'profile_columns' && property === 'header') {
    return { sourceId, path: cellPath(source, header?.sheet, 1, item.column, 'text') };
  }
  if (result?.tool === 'read_cells') {
    const anchor = object(header?.anchor);
    const sheet = anchor?.kind === 'csv' ? 1 : anchor?.sheet;
    if (property === 'header') return { sourceId, path: cellPath(source, sheet, 1, item.column, 'text') };
    if (property === 'cell' && nested) return { sourceId, path: cellPath(source, sheet, item.row, item.column, nested) };
  }
}

export function createDiscoveryScan(run: ApprovedRun, registry: SecretRegistry) {
  const originalFields = new Map(run.scanFields.map(field => [field.origin, field]));
  const sources = new Map(run.packet.sources.map(source => [source.sourceId, source]));
  const occurrenceIds = new Map(run.occurrences.map(source => [source.id, source.occurrenceId]));

  function sourceOrigin(projection: Projection | undefined) {
    if (!projection || typeof projection.sourceId !== 'string' || !projection.path) return;
    const occurrenceId = occurrenceIds.get(projection.sourceId);
    return occurrenceId ? 'source/' + occurrenceId + '/' + projection.path : undefined;
  }

  function originalOrigin(field: OriginField, subject: LiveScanSubject): string | undefined {
    if (field.scope !== run.manifestDigest || !field.origin.startsWith(subject.origin + '/')) return;
    const relative = field.origin.slice(subject.origin.length + 1);
    if (subject.kind === 'template') {
      const block = /^messages\/0\/blocks\/(\d+)\/text$/.exec(relative);
      return block ? run.questionOrigins[Number(block[1])] ?? undefined : undefined;
    }
    if (subject.kind === 'tool') return sourceOrigin(toolProjection(subject, relative.split('/'), sources));
    if (subject.kind === 'screen') {
      const { excerpt, context } = subject.value;
      const source = sources.get(excerpt.sourceId);
      if (!source) return;
      const index = /^context\/(\d+)\/text$/.exec(relative);
      const passageId = relative === 'excerpt/text' ? excerpt.passageId : index ? context[Number(index[1])]?.passageId : undefined;
      return sourceOrigin({ sourceId: excerpt.sourceId, path: passagePath(source, passageId) });
    }
  }

  return (fields: readonly OriginField[], subject: LiveScanSubject) => {
    if (!run.exceptions.length || subject.kind === 'model') return scanPatterns(fields, [], registry);
    const remapped = fields.map(field => {
      const origin = originalOrigin(field, subject);
      const original = origin ? originalFields.get(origin) : undefined;
      return original?.text === field.text ? original : field;
    });
    return scanPatterns(remapped, run.exceptions, registry);
  };
}
