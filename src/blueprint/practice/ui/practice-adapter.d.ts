import type { SharedAdapter } from '../../workbench/ui/adapter';
import type { PracticeSessionDTO, PracticeEnvelope } from '../contracts';

/** The transport returns parsed JSON and never uses ambient fetch inside the adapter. */
export type PracticeTransport = (path: string, init: {
  method: 'POST';
  headers: Record<string, string>;
  body: string;
}) => Promise<{ ok: boolean; status: number; body: unknown }>;

export interface PracticeAdapterOptions {
  token: string;
  sessionId: string;
  initial: PracticeSessionDTO;
  transport: PracticeTransport;
}

/** Owns its credentials privately. An uncertain or conflicting session requires a new adapter. */
export interface PracticeAdapter extends SharedAdapter {
  adoptLessonEnvelope(envelope: PracticeEnvelope): boolean;
}
export function create(options: PracticeAdapterOptions): PracticeAdapter;
