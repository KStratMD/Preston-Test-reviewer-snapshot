import { BC_METADATA_MAX_BYTES, MetadataClient } from '../../../../src/connectors/businessCentral/MetadataClient';
import type { MetadataClientConfig } from '../../../../src/connectors/businessCentral/types';
import type { Logger } from '../../../../src/utils/Logger';

const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } as unknown as Logger;
const root = 'https://api.businesscentral.dynamics.com/v2.0/tenant/sandbox/api/v2.0';

function client(fetchMetadataXml?: () => Promise<string>): MetadataClient {
  const config: MetadataClientConfig & { fetchMetadataXml?: () => Promise<string> } = {
    demoMode: false, baseURL: root, cacheEnabled: true, fetchMetadataXml,
  };
  return new MetadataClient(config, logger);
}

const schema = (entitySets: string, companyNavigation = '') => `<?xml version="1.0"?>
<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" Version="4.0">
 <edmx:DataServices>
  <Schema xmlns="http://docs.oasis-open.org/odata/ns/edm" Namespace="Microsoft.NAV" Alias="NAV">
   <EntityType Name="company"><Key><PropertyRef Name="id"/></Key><Property Name="id" Type="Edm.Guid" Nullable="false"/>${companyNavigation}</EntityType>
   <EntityType Name="customer"><Key><PropertyRef Name="id"/></Key><Property Name="id" Type="Edm.Guid" Nullable="false"/><Property Name="displayName" Type="Edm.String" MaxLength="100"/><Property Name="kind" Type="NAV.customerKind"/></EntityType>
   <EntityType Name="vendor"><Key><PropertyRef Name="id"/></Key><Property Name="id" Type="Edm.Guid"/></EntityType>
  </Schema>
  <Schema xmlns="http://docs.oasis-open.org/odata/ns/edm" Namespace="Other.API"><EntityContainer Name="Default">${entitySets}</EntityContainer></Schema>
 </edmx:DataServices>
</edmx:Edmx>`;

const topLevel = schema('<EntitySet Name="customers" EntityType="NAV.customer"/><EntitySet Name="vendors" EntityType="NAV.vendor"/>');
const containment = schema('', '<NavigationProperty Name="customers" Type="Collection(NAV.customer)" ContainsTarget="true"/>');

describe('Business Central live metadata', () => {
  beforeEach(() => jest.clearAllMocks());

  it('retrieves a public entity set across schemas and aliases', async () => {
    const fetchMetadataXml = jest.fn().mockResolvedValue(topLevel);
    const metadata = client(fetchMetadataXml);
    const result = await metadata.fetchMetadata('customers');
    expect(result.entityType).toBe('customers');
    expect(result.namespace).toBe('Microsoft.NAV');
    expect(result.key).toEqual(['id']);
    expect(result.properties.find(field => field.name === 'displayName')?.maxLength).toBe(100);
    expect(result.properties.find(field => field.name === 'kind')?.type).toBe('NAV.customerKind');
    expect(fetchMetadataXml).toHaveBeenCalledTimes(1);
  });

  it('resolves a contained company navigation entity set', async () => {
    const result = await client(jest.fn().mockResolvedValue(containment)).fetchMetadata('customers');
    expect(result.properties.map(field => field.name)).toContain('displayName');
  });

  it('inherits base fields but prefers the derived key when present', async () => {
    const xml = `<?xml version="1.0"?><edmx:Edmx><edmx:DataServices><Schema Namespace="Microsoft.NAV" Alias="NAV">
      <EntityType Name="baseCustomer"><Key><PropertyRef Name="id"/></Key><Property Name="id" Type="Edm.Guid"/></EntityType>
      <EntityType Name="customer" BaseType="NAV.baseCustomer"><Key><PropertyRef Name="number"/></Key><Property Name="number" Type="Edm.String"/></EntityType>
      <EntityContainer Name="Default"><EntitySet Name="customers" EntityType="NAV.customer"/></EntityContainer>
    </Schema></edmx:DataServices></edmx:Edmx>`;
    const result = await client(jest.fn().mockResolvedValue(xml)).fetchMetadata('customers');
    expect(result.properties.map(field => field.name)).toEqual(['id', 'number']);
    expect(result.key).toEqual(['number']);
  });

  it('shares one document fetch across concurrent sets and clears both caches', async () => {
    const fetchMetadataXml = jest.fn().mockResolvedValue(topLevel);
    const metadata = client(fetchMetadataXml);
    await Promise.all([metadata.fetchMetadata('customers'), metadata.fetchMetadata('vendors')]);
    expect(fetchMetadataXml).toHaveBeenCalledTimes(1);
    await metadata.fetchMetadata('customers');
    expect(fetchMetadataXml).toHaveBeenCalledTimes(1);
    metadata.clearCache();
    await metadata.fetchMetadata('customers');
    expect(fetchMetadataXml).toHaveBeenCalledTimes(2);
  });

  it('honors cacheEnabled false for the downloaded document', async () => {
    const fetchMetadataXml = jest.fn().mockResolvedValue(topLevel);
    const metadata = new MetadataClient({
      demoMode: false, baseURL: root, cacheEnabled: false, fetchMetadataXml,
    }, logger);
    await metadata.fetchMetadata('customers');
    await metadata.fetchMetadata('customers');
    expect(fetchMetadataXml).toHaveBeenCalledTimes(2);
  });

  it('does not cache a rejected shared fetch', async () => {
    const fetchMetadataXml = jest.fn().mockRejectedValueOnce(new Error('transport failed')).mockResolvedValue(topLevel);
    const metadata = client(fetchMetadataXml);
    await expect(metadata.fetchMetadata('customers')).rejects.toThrow();
    expect((await metadata.fetchMetadata('customers')).entityType).toBe('customers');
    expect(fetchMetadataXml).toHaveBeenCalledTimes(2);
  });

  it('does not repopulate caches from a fetch cleared while in flight', async () => {
    let release: (xml: string) => void = () => {};
    let started: () => void = () => {};
    const entered = new Promise<void>(resolve => { started = resolve; });
    const held = new Promise<string>(resolve => { release = resolve; });
    const fetchMetadataXml = jest.fn().mockImplementationOnce(() => { started(); return held; }).mockResolvedValue(topLevel);
    const metadata = client(fetchMetadataXml);
    const first = metadata.fetchMetadata('customers');
    await entered;
    metadata.clearCache();
    release(topLevel);
    await first;
    await metadata.fetchMetadata('customers');
    expect(fetchMetadataXml).toHaveBeenCalledTimes(2);
  });

  it('invalidates all parsed entities when the shared document refreshes', async () => {
    const oldXml = topLevel.replace('<EntityType Name="vendor">', '<EntityType Name="vendor"><Property Name="oldVendorField" Type="Edm.String"/>');
    const newXml = topLevel.replace('<EntityType Name="vendor">', '<EntityType Name="vendor"><Property Name="newVendorField" Type="Edm.String"/>');
    const fetchMetadataXml = jest.fn().mockResolvedValueOnce(oldXml).mockResolvedValue(newXml);
    const metadata = new MetadataClient({ demoMode: false, baseURL: root, cacheTTLMs: 100, fetchMetadataXml }, logger);
    let now = 0;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      await metadata.fetchMetadata('customers');
      now = 90;
      expect((await metadata.fetchMetadata('vendors')).properties.map(field => field.name)).toContain('oldVendorField');
      now = 110;
      await metadata.fetchMetadata('customers');
      const vendors = await metadata.fetchMetadata('vendors');
      expect(vendors.properties.map(field => field.name)).toContain('newVendorField');
      expect(fetchMetadataXml).toHaveBeenCalledTimes(2);
    } finally {
      clock.mockRestore();
    }
  });

  it('expires parsed entities with their source document even without another refresh', async () => {
    const oldXml = topLevel.replace('<EntityType Name="vendor">', '<EntityType Name="vendor"><Property Name="oldVendorField" Type="Edm.String"/>');
    const newXml = topLevel.replace('<EntityType Name="vendor">', '<EntityType Name="vendor"><Property Name="newVendorField" Type="Edm.String"/>');
    const fetchMetadataXml = jest.fn().mockResolvedValueOnce(oldXml).mockResolvedValue(newXml);
    const metadata = new MetadataClient({ demoMode: false, baseURL: root, cacheTTLMs: 100, fetchMetadataXml }, logger);
    let now = 0;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      await metadata.fetchMetadata('customers');
      now = 90;
      await metadata.fetchMetadata('vendors');
      now = 150;
      const vendors = await metadata.fetchMetadata('vendors');
      expect(vendors.properties.map(field => field.name)).toContain('newVendorField');
      expect(fetchMetadataXml).toHaveBeenCalledTimes(2);
    } finally {
      clock.mockRestore();
    }
  });

  it('fails closed for unknown public sets and missing production transport', async () => {
    await expect(client(jest.fn().mockResolvedValue(topLevel)).fetchMetadata('unknown')).rejects.toThrow();
    await expect(client().fetchMetadata('customers')).rejects.toThrow();
  });

  it('rejects DTD and malformed XML rather than falling back to fixtures', async () => {
    const dtd = `<!DOCTYPE data [<!ENTITY secret SYSTEM "file:///hidden">]>${topLevel}`;
    await expect(client(jest.fn().mockResolvedValue(dtd)).fetchMetadata('customers')).rejects.toThrow();
    await expect(client(jest.fn().mockResolvedValue('<broken')).fetchMetadata('customers')).rejects.toThrow();
  });

  it('does not retain malformed XML or an oversized document', async () => {
    const fetchMetadataXml = jest.fn()
      .mockResolvedValueOnce('<broken')
      .mockResolvedValueOnce('x'.repeat(BC_METADATA_MAX_BYTES + 1))
      .mockResolvedValue(topLevel);
    const metadata = client(fetchMetadataXml);
    await expect(metadata.fetchMetadata('customers')).rejects.toThrow();
    await expect(metadata.fetchMetadata('customers')).rejects.toThrow();
    expect((await metadata.fetchMetadata('customers')).entityType).toBe('customers');
    expect(fetchMetadataXml).toHaveBeenCalledTimes(3);
  });

  it('does not cache a well-formed non-EDMX response and recovers on the next request', async () => {
    const fetchMetadataXml = jest.fn()
      .mockResolvedValueOnce('<error>temporarily unavailable</error>')
      .mockResolvedValue(topLevel);
    const metadata = client(fetchMetadataXml);
    await expect(metadata.fetchMetadata('customers')).rejects.toThrow();
    expect((await metadata.fetchMetadata('customers')).entityType).toBe('customers');
    expect(fetchMetadataXml).toHaveBeenCalledTimes(2);
  });

  it('does not include a rejected transport body in errors or logs', async () => {
    const canary = 'credential-or-server-body-canary';
    const failure = await client(jest.fn().mockRejectedValue(new Error(canary)))
      .fetchMetadata('customers').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(JSON.stringify({ message: (failure as Error).message, logs: (logger.error as jest.Mock).mock.calls }))
      .not.toContain(canary);
  });
});
