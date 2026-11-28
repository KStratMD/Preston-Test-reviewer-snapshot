import { inject, injectable } from 'inversify';
import { TYPES } from '../inversify/types';
import type { Logger } from '../utils/Logger';
import { TransformationKernel } from '../domain/mapping/TransformationKernel';

export { TransformationFailedError, UnsupportedTransformationError }
  from '../domain/mapping/TransformationKernel';
export type { TransformationContext, TransformationResult, TransformationError }
  from '../domain/mapping/TransformationKernel';

/** Platform DI compatibility; all transformation behavior lives in the kernel. */
@injectable()
export class TransformationEngine extends TransformationKernel {
  declare protected readonly logger: Logger;

  constructor(@inject(TYPES.Logger) logger: Logger) {
    super(logger);
  }
}