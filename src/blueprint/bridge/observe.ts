import { commandLifecycle, type BridgeCoordinator } from './coordinator';
export function observeRun(input: unknown, adapter: unknown, owner: BridgeCoordinator) { return commandLifecycle(owner, 'observe', input, adapter); }
