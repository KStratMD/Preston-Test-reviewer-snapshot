import type { AuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { T0, hex } from '../engagement/fixtures';
export const deps = (start = 800): AuthoringDeps => { let n = start; return { newId: prefix => `${prefix}_${hex(n++)}`, now: () => T0 }; };
