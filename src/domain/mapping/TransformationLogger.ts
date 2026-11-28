export interface TransformationLogger {
  error(message: string, error?: unknown): void;
  debug(message: string): void;
}

export const silentTransformationLogger: TransformationLogger = Object.freeze({
  error() {},
  debug() {},
});