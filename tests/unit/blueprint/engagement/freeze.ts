import { createBaseline } from '../../../../src/blueprint/engagement/baselines';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import type { AuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
export function freeze(doc: EngagementDocument, deps: AuthoringDeps) { const result = createBaseline(doc, deps); if (result.ok === false) throw new Error(result.message); return result; }
