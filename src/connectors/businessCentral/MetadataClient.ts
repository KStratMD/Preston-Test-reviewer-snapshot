/**
 * Business Central Metadata Client
 * Fetches $metadata from BC API or loads from fixtures in demo mode
 */

import * as fs from 'fs';
import * as path from 'path';
import * as xml2js from 'xml2js';
import type { Logger } from '../../utils/Logger';
import type {
  BCMetadataSchema,
  BCProperty,
  BCNavProperty,
  BCFieldCatalog,
  BCFieldDefinition,
  MetadataClientConfig
} from './types';

/**
 * Structural shapes for OData CSDL XML elements as parsed by xml2js.
 * Each element has a `$` property holding string-valued attributes.
 */
interface ODataPropertyElement {
  $: {
    Name?: string;
    Type?: string;
    Nullable?: string;
    MaxLength?: string;
    Precision?: string;
    Scale?: string;
  };
}

interface ODataNavigationElement {
  $: {
    Name?: string;
    Type?: string;
    ContainsTarget?: string;
  };
}

interface ODataPropertyRefElement {
  $: {
    Name?: string;
  };
}

interface ODataKeyElement {
  PropertyRef?: ODataPropertyRefElement[];
}

interface ODataEntityElement {
  $: {
    Name?: string;
    BaseType?: string;
  };
  Property?: ODataPropertyElement[];
  NavigationProperty?: ODataNavigationElement[];
  Key?: ODataKeyElement[];
}

interface ODataSchemaElement {
  $: { Namespace?: string; Alias?: string };
  EntityType?: ODataEntityElement[];
  EntityContainer?: { EntitySet?: { $: { Name?: string; EntityType?: string } }[] }[];
}

export const BC_METADATA_MAX_BYTES = 8 * 1024 * 1024;

interface MetadataDocument {
  xml: string;
  timestamp: number;
  version: number;
}

export class MetadataClient {
  private cache = new Map<string, { data: BCMetadataSchema; timestamp: number; version: number }>();
  private metadataDocument?: MetadataDocument;
  private metadataFetch?: Promise<MetadataDocument>;
  private metadataGeneration = 0;
  private documentVersion = 0;
  private readonly defaultCacheTTL = 24 * 60 * 60 * 1000; // 24 hours

  constructor(
    private config: MetadataClientConfig,
    private logger: Logger
  ) {
    this.logger.info('MetadataClient initialized', {
      demoMode: config.demoMode,
      cacheEnabled: config.cacheEnabled !== false
    });
  }

  /**
   * Fetch metadata schema for an entity type
   */
  async fetchMetadata(entityType: string): Promise<BCMetadataSchema> {
    // Check cache first
    if (this.config.cacheEnabled !== false) {
      const cached = this.getCached(entityType);
      if (cached) {
        this.logger.debug('Returning cached metadata', { entityType });
        return cached;
      }
    }

    // Fetch fresh metadata
    const generation = this.metadataGeneration;
    const result = this.config.demoMode
      ? { schema: await this.loadFromFixture(entityType), version: this.documentVersion }
      : await this.fetchFromAPI(entityType);

    // Cache result
    if (this.config.cacheEnabled !== false && generation === this.metadataGeneration &&
        result.version === this.documentVersion) {
      this.setCached(entityType, result.schema, result.version);
    }

    return result.schema;
  }

  /**
   * Load metadata from fixture XML file
   */
  private async loadFromFixture(entityType: string): Promise<BCMetadataSchema> {
    try {
      const fixturePath = path.join(
        __dirname,
        '..',
        'fixtures',
        'bc',
        'metadata',
        `${entityType}.xml`
      );

      this.logger.debug('Loading BC metadata fixture', { entityType, fixturePath });

      if (!fs.existsSync(fixturePath)) {
        throw new Error(`Metadata fixture not found for entity type: ${entityType}`);
      }

      const xmlContent = fs.readFileSync(fixturePath, 'utf-8');
      const schema = await this.parseMetadataXML(xmlContent, entityType);

      this.logger.info('Loaded BC metadata from fixture', {
        entityType,
        propertyCount: schema.properties.length,
        navPropertyCount: schema.navigationProperties.length
      });

      return schema;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('Failed to load BC metadata fixture', {
        entityType,
        error: err.message
      });
      throw error;
    }
  }

  /**
   * Fetch metadata from live Business Central API
   */
  private async fetchFromAPI(entityType: string): Promise<{ schema: BCMetadataSchema; version: number }> {
    if (!this.config.baseURL || !this.config.fetchMetadataXml) {
      throw new Error('Base URL and XML transport required for live metadata fetch');
    }

    try {
      const document = await this.getMetadataDocument();
      return { schema: await this.parseMetadataXML(document.xml, entityType, true), version: document.version };
    } catch {
      this.logger.error('Failed to fetch Business Central metadata', { entityType });
      throw new Error('Business Central metadata request or parse failed');
    }
  }

  private async getMetadataDocument(): Promise<MetadataDocument> {
    const ttl = this.config.cacheTTLMs || this.defaultCacheTTL;
    if (this.config.cacheEnabled !== false && this.metadataDocument && Date.now() - this.metadataDocument.timestamp <= ttl) {
      return this.metadataDocument;
    }
    if (this.metadataFetch) return this.metadataFetch;
    const fetchXml = this.config.fetchMetadataXml;
    if (!fetchXml) throw new Error('XML transport required');
    const generation = this.metadataGeneration;
    const pending = Promise.resolve().then(fetchXml).then(async xml => {
      if (typeof xml !== 'string' || Buffer.byteLength(xml, 'utf8') > BC_METADATA_MAX_BYTES ||
          /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
        throw new Error('Invalid Business Central metadata document');
      }
      const parsed = await new xml2js.Parser({ strict: true }).parseStringPromise(xml);
      const dataServices = parsed?.['edmx:Edmx']?.['edmx:DataServices']?.[0] as { Schema?: ODataSchemaElement[] } | undefined;
      if (!Array.isArray(dataServices?.Schema) ||
          !dataServices.Schema.some(schema => typeof schema?.$?.Namespace === 'string' && schema.$.Namespace.length > 0)) {
        throw new Error('Invalid Business Central metadata structure');
      }
      if (generation !== this.metadataGeneration) return { xml, timestamp: Date.now(), version: -1 };
      const document = { xml, timestamp: Date.now(), version: ++this.documentVersion };
      this.cache.clear();
      if (this.config.cacheEnabled !== false) {
        this.metadataDocument = document;
      }
      return document;
    }).finally(() => {
      if (this.metadataFetch === pending) this.metadataFetch = undefined;
    });
    this.metadataFetch = pending;
    return pending;
  }

  /**
   * Parse OData XML metadata
   */
  private async parseMetadataXML(xmlContent: string, entityType: string, production = false): Promise<BCMetadataSchema> {
    const parser = new xml2js.Parser({ strict: true });
    const result = await parser.parseStringPromise(xmlContent);

    const dataServices = result?.['edmx:Edmx']?.['edmx:DataServices']?.[0] as { Schema?: ODataSchemaElement[] } | undefined;
    const schemas = dataServices?.Schema ?? [];
    const resolveType = (reference: string): { schema: ODataSchemaElement; entity: ODataEntityElement } | undefined => {
      const qualified = reference.startsWith('Collection(') && reference.endsWith(')')
        ? reference.slice(11, -1) : reference;
      const separator = qualified.lastIndexOf('.');
      if (separator < 0) return undefined;
      const prefix = qualified.slice(0, separator);
      const name = qualified.slice(separator + 1);
      const owner = schemas.find(candidate => candidate.$?.Namespace === prefix || candidate.$?.Alias === prefix);
      const entity = owner?.EntityType?.find(candidate => candidate.$?.Name === name);
      return owner && entity ? { schema: owner, entity } : undefined;
    };

    let selected: { schema: ODataSchemaElement; entity: ODataEntityElement } | undefined;
    if (production) {
      const set = schemas.flatMap(candidate => candidate.EntityContainer ?? [])
        .flatMap(container => container.EntitySet ?? [])
        .find(candidate => candidate.$?.Name === entityType);
      let reference = set?.$?.EntityType;
      if (!reference) {
        const company = schemas.flatMap(candidate => candidate.EntityType ?? [])
          .find(candidate => candidate.$?.Name?.toLowerCase() === 'company');
        reference = company?.NavigationProperty?.find(nav =>
          nav.$?.Name === entityType && nav.$?.ContainsTarget === 'true')?.$?.Type;
      }
      if (reference) selected = resolveType(reference);
    } else {
      const schema = schemas.find(candidate => candidate.EntityType?.some(
        candidateEntity => candidateEntity.$?.Name?.toLowerCase() === entityType.toLowerCase()
      ));
      const entity = schema?.EntityType?.find(candidate => candidate.$?.Name?.toLowerCase() === entityType.toLowerCase());
      if (schema && entity) selected = { schema, entity };
    }
    if (!selected) {
      throw new Error(`Entity type ${entityType} not found in metadata`);
    }
    const { schema, entity: targetEntity } = selected;
    const lineage: ODataEntityElement[] = [targetEntity];
    const seen = new Set<ODataEntityElement>(lineage);
    while (lineage[0].$?.BaseType) {
      const base = resolveType(lineage[0].$.BaseType)?.entity;
      if (!base || seen.has(base)) throw new Error('Invalid Business Central metadata inheritance');
      lineage.unshift(base);
      seen.add(base);
    }

    // Extract properties — skip elements with missing required Name/Type
    // rather than fabricating empty strings that would propagate corrupted
    // schema fields into downstream validation/matching.
    const properties: BCProperty[] = lineage.flatMap(member => member.Property ?? []).flatMap(
      (prop: ODataPropertyElement): BCProperty[] => {
        const attrs = prop.$;
        const name = attrs?.Name;
        const type = attrs?.Type;
        if (!name || !type) {
          this.logger.warn('Skipping malformed BC Property (missing Name or Type)', {
            entityType, name, type
          });
          return [];
        }
        return [{
          name,
          type: this.mapODataType(type),
          nullable: attrs?.Nullable !== 'false',
          maxLength: attrs?.MaxLength ? parseInt(attrs.MaxLength) : undefined,
          precision: attrs?.Precision ? parseInt(attrs.Precision) : undefined,
          scale: attrs?.Scale ? parseInt(attrs.Scale) : undefined
        }];
      }
    );

    // Extract navigation properties — same skip-on-missing treatment.
    const navigationProperties: BCNavProperty[] = lineage.flatMap(member => member.NavigationProperty ?? []).flatMap(
      (nav: ODataNavigationElement): BCNavProperty[] => {
        const navName = nav.$?.Name;
        const navType = nav.$?.Type;
        if (!navName || !navType) {
          this.logger.warn('Skipping malformed BC NavigationProperty (missing Name or Type)', {
            entityType, name: navName, type: navType
          });
          return [];
        }
        return [{
          name: navName,
          type: navType.replace('Collection(', '').replace(')', ''),
          collection: navType.startsWith('Collection(')
        }];
      }
    );

    // Extract key — drop PropertyRef entries with missing Name.
    const keyProps = [...lineage].reverse().find(member => member.Key?.[0]?.PropertyRef)?.Key?.[0]?.PropertyRef ?? [];
    const key = keyProps.flatMap((k: ODataPropertyRefElement): string[] => {
      const kName = k.$?.Name;
      if (!kName) {
        this.logger.warn('Skipping BC Key PropertyRef with missing Name', { entityType });
        return [];
      }
      return [kName];
    });

    // entityType.$.Name was matched at the find() above, but treat its
    // absence here as a malformed-metadata error rather than emitting an
    // empty identifier into the returned schema.
    const resolvedEntityName = targetEntity.$?.Name;
    if (!resolvedEntityName) {
      throw new Error(`BC metadata for entity ${entityType} has no Name attribute`);
    }

    return {
      entityType: production ? entityType : resolvedEntityName,
      namespace: schema.$.Namespace ?? '',
      properties,
      navigationProperties,
      key
    };
  }

  /**
   * Map OData types to common types
   */
  private mapODataType(odataType: string): string {
    const typeMap: Record<string, string> = {
      'Edm.String': 'string',
      'Edm.Int32': 'number',
      'Edm.Int64': 'number',
      'Edm.Decimal': 'number',
      'Edm.Double': 'number',
      'Edm.Boolean': 'boolean',
      'Edm.DateTimeOffset': 'date',
      'Edm.Date': 'date',
      'Edm.Guid': 'guid'
    };

    return typeMap[odataType] || odataType;
  }

  /**
   * Convert metadata schema to field catalog for AI prompts
   */
  getFieldCatalog(schema: BCMetadataSchema): BCFieldCatalog {
    const fields: BCFieldDefinition[] = schema.properties.map(prop => ({
      name: prop.name,
      type: this.mapToFieldType(prop.type),
      required: !prop.nullable,
      maxLength: prop.maxLength,
      format: this.getFieldFormat(prop),
      isNavigation: false
    }));

    const relationships: BCFieldDefinition[] = schema.navigationProperties.map(nav => ({
      name: nav.name,
      type: 'object',
      required: false,
      isNavigation: true,
      description: nav.collection ? `Collection of ${nav.type}` : `Reference to ${nav.type}`
    }));

    return {
      entityType: schema.entityType,
      fields,
      relationships
    };
  }

  /**
   * Map to simplified field types for UI and AI
   */
  private mapToFieldType(type: string): 'string' | 'number' | 'boolean' | 'date' | 'guid' | 'object' {
    const typeMap: Record<string, 'string' | 'number' | 'boolean' | 'date' | 'guid'> = {
      string: 'string',
      number: 'number',
      boolean: 'boolean',
      date: 'date',
      guid: 'guid'
    };

    return typeMap[type] || 'string';
  }

  /**
   * Get field format hint
   */
  private getFieldFormat(prop: BCProperty): string | undefined {
    if (prop.type === 'date') return 'iso8601';
    if (prop.type === 'guid') return 'uuid';
    if (prop.maxLength && prop.maxLength <= 10) return 'short-text';
    if (prop.maxLength && prop.maxLength <= 50) return 'medium-text';
    if (prop.maxLength && prop.maxLength > 50) return 'long-text';
    return undefined;
  }

  /**
   * Get cached metadata if still valid
   */
  private getCached(entityType: string): BCMetadataSchema | null {
    const cached = this.cache.get(entityType);
    if (!cached) return null;

    if (cached.version !== this.documentVersion) {
      this.cache.delete(entityType);
      return null;
    }

    const ttl = this.config.cacheTTLMs || this.defaultCacheTTL;
    const age = Date.now() - cached.timestamp;

    const documentExpired = !this.config.demoMode &&
      (!this.metadataDocument || Date.now() - this.metadataDocument.timestamp > ttl);
    if (age > ttl || documentExpired) {
      this.cache.delete(entityType);
      return null;
    }

    return cached.data;
  }

  /**
   * Cache metadata schema
   */
  private setCached(entityType: string, schema: BCMetadataSchema, version: number): void {
    this.cache.set(entityType, {
      data: schema,
      timestamp: Date.now(),
      version,
    });
  }

  /**
   * Clear cache for specific entity or all
   */
  clearCache(entityType?: string): void {
    if (entityType) {
      this.cache.delete(entityType);
      this.logger.debug('Cleared metadata cache', { entityType });
    } else {
      this.cache.clear();
      this.metadataGeneration++;
      this.metadataDocument = undefined;
      this.metadataFetch = undefined;
      this.logger.debug('Cleared all metadata cache');
    }
  }

  /**
   * Get all supported entity types (demo mode only)
   */
  getSupportedEntityTypes(): string[] {
    if (!this.config.demoMode) {
      throw new Error('getSupportedEntityTypes only available in demo mode');
    }

    const fixturesDir = path.join(__dirname, '..', 'fixtures', 'bc', 'metadata');

    if (!fs.existsSync(fixturesDir)) {
      return [];
    }

    return fs
      .readdirSync(fixturesDir)
      .filter(file => file.endsWith('.xml'))
      .map(file => file.replace('.xml', ''));
  }
}
