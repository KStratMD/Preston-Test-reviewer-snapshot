import { IntegrationService } from '../services/IntegrationService';
import { createMockOutboundGovernanceService, createMockOwnershipResolver, createMockAuditService, createMockApprovalQueueService, createStandardPathConnectorManager, createMockSerializedAssetSyncService } from '../../governanceTestUtils';
import type { DataRecord, IntegrationConfig } from '../types';
import type { IConnector } from '../interfaces/IConnector';
import type { Logger } from '../utils/Logger';
import type { TransformationEngine } from '../services/TransformationEngine';
import type { ConfigurationService } from '../services/ConfigurationService';
import type { AuthService } from '../services/AuthService';

describe('IntegrationService concurrency', () => {
  beforeEach(() => {
    jest.useRealTimers();
  });

  const createConfig = (): IntegrationConfig => ({
    id: 'test-config',
    name: 'Test Config',
    sourceSystem: 'salesforce',
    targetSystem: 'netsuite',
    syncDirection: 'source_to_target',
    syncMode: 'batch',
    isActive: true,
    sourceEntity: 'Record',
    targetEntity: 'Record',
    createdAt: new Date(),
    updatedAt: new Date(),
    sourceAuthentication: { type: 'api_key', credentials: {} },
    targetAuthentication: { type: 'api_key', credentials: {} },
    fieldMappings: [],
    transformationRules: [],
  });

  const createService = (sourceConnector: IConnector, targetConnector: IConnector) => {
    const logger = {
      info: jest.fn(),
      error: jest.fn(),
      warn: jest.fn(),
      debug: jest.fn(),
      child: jest.fn().mockReturnThis(),
      setCorrelationId: jest.fn().mockReturnThis(),
    } as unknown as Logger;

    const transformationEngine = {
      transform: jest.fn(async ({ sourceData }: { sourceData: DataRecord }) => ({
        success: true,
        transformedData: sourceData,
        errors: [],
        warnings: [],
      })),
    } as unknown as TransformationEngine;

    const configService = {} as ConfigurationService;
    const authService = {} as AuthService;

    // A2 routes the standard sync through ConnectorManager. These two doubles
    // are what this suite measures — the source paces record delivery and the
    // target records overlap — so they are handed to the REAL manager rather
    // than injected by overwriting the service's now-unused private
    // getConnector. Connector keys are the manager's own projection.
    const { manager } = createStandardPathConnectorManager({
      connectorFor: (connectorKey) =>
        connectorKey === 'salesforce' ? sourceConnector : targetConnector,
    });

    const service = new IntegrationService(
      logger,
      transformationEngine,
      configService,
      authService,
      undefined,
      createMockOutboundGovernanceService() as any,
      createMockOwnershipResolver() as any,
      createMockAuditService() as any,
      createMockApprovalQueueService() as any, // 9th: ApprovalQueueService (PR 13b A2.5)
      manager as any, // 10th: ConnectorManager (Task 8)
      createMockSerializedAssetSyncService() as any, // 11th: SerializedAssetSyncService (Task 8)
    );

    return service;
  };

  const createSourceConnector = (records: DataRecord[]): IConnector => ({
    systemType: 'salesforce',
    systemId: 'source',
    initialize: jest.fn().mockResolvedValue(undefined),
    testConnection: jest.fn(),
    getSystemInfo: jest.fn(),
    authenticate: jest.fn(),
    create: jest.fn(),
    read: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    list: jest.fn().mockResolvedValue(records),
    search: jest.fn(),
    bulkCreate: jest.fn(),
    bulkUpdate: jest.fn(),
    bulkDelete: jest.fn(),
  });

  const createTargetConnector = (
    waitForRelease: () => Promise<void> = () => Promise.resolve(),
    failIds: Set<string> = new Set(),
  ) => {
    let current = 0;
    const tracker = { maxConcurrent: 0 };
    const connector: IConnector = {
      systemType: 'netsuite',
      systemId: 'target',
      initialize: jest.fn().mockResolvedValue(undefined),
      testConnection: jest.fn(),
      getSystemInfo: jest.fn(),
      authenticate: jest.fn(),
      create: jest.fn(async (_entity, data: DataRecord) => {
        current++;
        tracker.maxConcurrent = Math.max(tracker.maxConcurrent, current);
        await waitForRelease();
        current--;
        if (failIds.has(data.id!)) {
          throw new Error('create failed');
        }
        return { ...data };
      }),
      read: jest.fn().mockResolvedValue(null),
      update: jest.fn(),
      delete: jest.fn(),
      list: jest.fn(),
      search: jest.fn(),
      bulkCreate: jest.fn(),
      bulkUpdate: jest.fn(),
      bulkDelete: jest.fn(),
    };
    return { connector, tracker };
  };

  it.each([1, 2])('starts exactly %i writes before a blocked connector is released', async concurrency => {
    const records = Array.from({ length: 10 }, (_, i) => ({ id: `${i}`, fields: {} }));
    const sourceConnector = createSourceConnector(records);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const { connector: targetConnector, tracker } = createTargetConnector(() => gate);
    const service = createService(sourceConnector, targetConnector);
    let settled = false;
    const run = service['executeSync'](createConfig(), { concurrency }).finally(() => { settled = true; });
    try {
      // Every upstream double resolves through promises. Drain a bounded number
      // of microtasks, giving all runnable writes a chance to reach the gate.
      // A serial implementation cannot pass the concurrency=2 case: its first
      // write is still blocked, so the second write can never reach create().
      for (let turn = 0; turn < 200; turn++) await Promise.resolve();
      expect(targetConnector.create).toHaveBeenCalledTimes(concurrency);
      expect(tracker.maxConcurrent).toBe(concurrency);
      expect(settled).toBe(false);
    } finally {
      release();
      await run;
    }
    const result = await run;
    expect(result.recordsProcessed).toBe(records.length);
    expect(result.recordsSuccessful).toBe(records.length);
    expect(targetConnector.create).toHaveBeenCalledTimes(records.length);
    expect(tracker.maxConcurrent).toBe(concurrency);
  });

  it('aggregates errors without exceeding concurrency limit', async () => {
    const records = [
      { id: '1', fields: {} },
      { id: 'fail', fields: {} },
      { id: '2', fields: {} },
    ];
    const sourceConnector = createSourceConnector(records);
    const { connector: targetConnector, tracker } = createTargetConnector(undefined, new Set(['fail']));

    const service = createService(sourceConnector, targetConnector);
    const config = createConfig();

    const result = await service['executeSync'](config, { concurrency: 2 });

    expect(result.recordsProcessed).toBe(3);
    expect(result.recordsSuccessful).toBe(2);
    expect(result.recordsFailed).toBe(1);
    expect(result.errors).toHaveLength(1);
    expect(tracker.maxConcurrent).toBeLessThanOrEqual(2);
  });
});
