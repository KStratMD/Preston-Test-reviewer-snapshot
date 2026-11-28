import { commandLifecycle, type BridgeCoordinator } from './coordinator';
export const bindRun = (input: unknown, adapter: unknown, owner: BridgeCoordinator) => commandLifecycle(owner, 'bind', input, adapter);
export const reviewRun = (input: unknown, adapter: unknown, owner: BridgeCoordinator) => commandLifecycle(owner, 'review', input, adapter);
export const stageRun = (input: unknown, adapter: unknown, owner: BridgeCoordinator) => commandLifecycle(owner, 'stage', input, adapter);
export const reconcileRun = (input: unknown, adapter: unknown, owner: BridgeCoordinator) => commandLifecycle(owner, 'reconcile', input, adapter);
export const withdrawRun = (input: unknown, adapter: unknown, owner: BridgeCoordinator) => commandLifecycle(owner, 'withdraw', input, adapter);
