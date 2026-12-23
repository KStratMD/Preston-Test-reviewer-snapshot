import 'reflect-metadata';
import { Container } from 'inversify';
import type { DataRecord, FieldMapping } from '../../../../src/types';
import type { Logger } from '../../../../src/utils/Logger';
import { TYPES } from '../../../../src/inversify/types';
import { TransformationKernel, TransformationFailedError, UnsupportedTransformationError }
  from '../../../../src/domain/mapping/TransformationKernel';
import { silentTransformationLogger } from '../../../../src/domain/mapping/TransformationLogger';
import { TransformationEngine, TransformationFailedError as ServiceFailedError,
  UnsupportedTransformationError as ServiceUnsupportedError }
  from '../../../../src/services/TransformationEngine';

const record: DataRecord = { id: 'r1', fields: { first: 'Ada', last: 'Lovelace', code: 'A', qty: '3' } };
const mappings: FieldMapping[] = [
  { sourceField: 'first', targetField: 'FirstName', transformationType: 'direct', isRequired: true },
  { sourceField: 'code', targetField: 'CodeName', transformationType: 'lookup', isRequired: false,
    transformationConfig: { type: 'lookup', lookupTable: 'codes', mappings: { A: 'Alpha' } } },
  { sourceField: 'qty', targetField: 'Qty', transformationType: 'calculation', isRequired: true,
    transformationConfig: { type: 'calculation', expression: 'parseInt(qty)' } },
  { sourceField: 'first', targetField: 'Full', transformationType: 'concatenation', isRequired: false,
    transformationConfig: { type: 'concatenation', fields: ['first', 'last'], separator: ' ' } },
];
const expected = { FirstName: 'Ada', CodeName: 'Alpha', Qty: 3, Full: 'Ada Lovelace' };

it('binds VALUE and another synthetic source field in a calculation', async () => {
  const input: DataRecord = { id: 'calc', fields: { qty: 3, shipping: 4 } };
  const calculation: FieldMapping = { sourceField: 'qty', targetField: 'total', transformationType: 'calculation',
    isRequired: true, transformationConfig: { type: 'calculation', expression: 'VALUE + shipping' } };
  await expect(new TransformationKernel(silentTransformationLogger).transformRecord(input, [calculation], []))
    .resolves.toEqual({ total: 7 });
});

it('rejects parseInt within a larger synthetic calculation', async () => {
  const calculation: FieldMapping = { sourceField: 'qty', targetField: 'total', transformationType: 'calculation',
    isRequired: true, transformationConfig: { type: 'calculation', expression: 'parseInt(qty) * 2' } };
  const kernel = new TransformationKernel(silentTransformationLogger);
  await expect(kernel.transform({ sourceData: record, mappings: [calculation], rules: [] }))
    .resolves.toMatchObject({ success: false, errors: expect.arrayContaining([expect.objectContaining({
      field: 'total', message: expect.stringContaining("unsupported function 'parseInt'"), severity: 'error',
    })]) });
  await expect(kernel.transformRecord(record, [calculation], []))
    .rejects.toThrow(TransformationFailedError);
});

it('treats the numeric parseInt shortcut argument as a field name', async () => {
  const input: DataRecord = { id: 'calc', fields: { qty: '2', '123': '3' } };
  const calculation: FieldMapping = { sourceField: 'qty', targetField: 'total', transformationType: 'calculation',
    isRequired: true, transformationConfig: { type: 'calculation', expression: 'parseInt( 123 )' } };
  await expect(new TransformationKernel(silentTransformationLogger).transformRecord(input, [calculation], []))
    .resolves.toEqual({ total: 3 });
});

it('executes all four supported mapping types with known outputs in the kernel', async () => {
  await expect(new TransformationKernel(silentTransformationLogger).transformRecord(record, mappings, []))
    .resolves.toEqual(expected);
});

it('fails closed on optional declared-only transforms, with preserved error exports', async () => {
  expect(ServiceFailedError).toBe(TransformationFailedError);
  expect(ServiceUnsupportedError).toBe(UnsupportedTransformationError);
  const kernel = new TransformationKernel(silentTransformationLogger);
  const split: FieldMapping = { sourceField: 'first', targetField: 'parts', transformationType: 'split',
    isRequired: false, transformationConfig: { type: 'split', separator: ' ' } };
  await expect(kernel.transformRecord(record, [split], [])).rejects.toThrow(TransformationFailedError);
  await expect(kernel.transform({ sourceData: record, mappings: [split], rules: [] })).resolves.toMatchObject({
    success: false, errors: [expect.objectContaining({ field: 'parts', severity: 'error' })],
  });
});

it('fails closed on required missing fields and forbidden targets', async () => {
  const kernel = new TransformationKernel(silentTransformationLogger);
  for (const mapping of [
    { sourceField: 'absent', targetField: 'Required', transformationType: 'direct', isRequired: true },
    { sourceField: 'first', targetField: '__proto__', transformationType: 'direct', isRequired: true },
  ] satisfies FieldMapping[]) {
    await expect(kernel.transformRecord(record, [mapping], [])).rejects.toThrow(TransformationFailedError);
  }
});

it('resolves through the real DI container and retains the Logger type for subclasses', async () => {
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  const container = new Container();
  container.bind<Logger>(TYPES.Logger).toConstantValue(logger as unknown as Logger);
  container.bind<TransformationEngine>(TYPES.TransformationEngine).to(TransformationEngine).inSingletonScope();
  const service = container.get<TransformationEngine>(TYPES.TransformationEngine);
  expect(service).toBeInstanceOf(TransformationKernel);
  expect(container.get(TYPES.TransformationEngine)).toBe(service);
  await expect(service.transformRecord(record, mappings, [])).resolves.toEqual(expected);
  class LoggingSubclass extends TransformationEngine {
    announce(): void { this.logger.info('compatibility', { synthetic: true }); }
  }
  new LoggingSubclass(logger as unknown as Logger).announce();
  expect(logger.info).toHaveBeenCalledWith('compatibility', { synthetic: true });
});
