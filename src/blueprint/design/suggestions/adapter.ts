import type { DeepReadonly } from '../../discovery/limits';
import type { DesignClock } from '../limits';
import type { SuggestionRequest, SuggestionAttempt, SuggestionAdapterDescriptor } from './types';
import { createReplayAdapter } from './replay';

export interface DesignSuggestionAdapter {
  readonly descriptor: SuggestionAdapterDescriptor;
  suggest(request: DeepReadonly<SuggestionRequest>, requestDigest: string, attempt: number, signal: AbortSignal): Promise<SuggestionAttempt>;
}

const unavailable: Promise<SuggestionAttempt> = Promise.resolve(Object.freeze({ kind: 'unavailable', reason: 'not_configured' }));
const inert: DesignSuggestionAdapter = Object.freeze({
  descriptor: Object.freeze({ adapterId: 'design-inert-v1', mode: 'inert', egress: 'none', dataUseRow: 'A4', provenance: 'none', scriptId: null, scriptSha256: null }),
  // No argument bindings, inspection, async continuation or scheduling.
  suggest: () => unavailable,
});

export function createDesignSuggestionAdapter(config?: { mode: 'inert' } | { mode: 'replay'; script: unknown; clock: DesignClock }): DesignSuggestionAdapter {
  if (config === undefined) return inert;
  if (!config || typeof config !== 'object') throw new TypeError('Invalid design adapter configuration');
  const keys = Object.keys(config);
  if (config.mode === 'inert' && keys.length === 1 && keys[0] === 'mode') return inert;
  if (config.mode === 'replay' && keys.length === 3 && keys.every(key => ['mode', 'script', 'clock'].includes(key))) {
    if (!config.clock || typeof config.clock.now !== 'function' || typeof config.clock.schedule !== 'function') throw new TypeError('Invalid design adapter clock');
    return createReplayAdapter(config.script, config.clock);
  }
  throw new TypeError('Invalid design adapter configuration');
}
