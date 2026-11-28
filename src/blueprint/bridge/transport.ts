/** Read transport accepts a bound read, never an owner, capsule or write capability. */
export async function resolveBinding(read: () => unknown): Promise<unknown> { return read(); }
/** The seam receives only a thunk bound to one opaque token, outside the private gate. */
export async function stageInactive(effect: () => unknown): Promise<unknown> { return effect(); }
export async function inspect(read: () => unknown): Promise<unknown> { return read(); }
export async function activate(effect: () => unknown): Promise<unknown> { return effect(); }
export async function deactivate(effect: () => unknown): Promise<unknown> { return effect(); }
export async function collectObservations(read: () => unknown): Promise<unknown> { return read(); }
