import type { Catalog } from '../../../../src/blueprint/design/catalog';

/** Synthetic structural metadata only; every call returns an independent catalog. */
export function syntheticCatalog(): Catalog {
  return {
    format: 'squire-schema-catalog', catalogSchemaVersion: 1,
    catalogId: 'synthetic-order-catalog', label: 'Synthetic orders', origin: 'synthetic',
    systems: [{
      systemKey: 'synthetic-source', label: 'Synthetic source', vendor: 'Synthetic vendor',
      objects: [{
        objectKey: 'synthetic-order', apiObject: 'SyntheticOrder',
        fields: [{
          path: 'orderId', type: 'string', required: true, key: true,
          readOnly: false, maxLength: 64, enumValues: null,
          referenceObject: null, description: 'Synthetic order identifier',
        }],
      }],
    }],
  };
}

export function catalogWith(patch: Partial<Catalog>): Catalog {
  return { ...syntheticCatalog(), ...patch };
}
