import { commandLifecycle, type BridgeCoordinator } from './coordinator';
export function deactivateRun(input: unknown, adapter: unknown, owner: BridgeCoordinator) { return commandLifecycle(owner, 'deactivate', input, adapter); }
