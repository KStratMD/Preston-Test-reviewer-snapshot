import { commandLifecycle, type BridgeCoordinator } from './coordinator';
export function activateRun(input: unknown, adapter: unknown, owner: BridgeCoordinator) { return commandLifecycle(owner, 'activate', input, adapter); }
