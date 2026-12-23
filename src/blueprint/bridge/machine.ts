import { TRANSITIONS, type RunState } from './contracts';
export type Transition = 'advance' | 'lookup' | 'evidence' | 'resolve' | 'fence' | 'invalid';
/** Pure rules only. Matching operation replay is an owner lookup before this table. */
export function transition(command: string, state: RunState): Transition { return (TRANSITIONS[command]?.[state] as Exclude<Transition, 'invalid'> | undefined) ?? 'invalid'; }
