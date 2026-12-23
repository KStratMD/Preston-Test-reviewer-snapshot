/** Canonical mapping data contracts, independent of application type barrels. */
import type { FieldCardinalityResolution } from './MappingCardinalityTypes';

export interface FieldMapping {
  sourceField: string;
  targetField: string;
  transformationType: 'direct' | 'concatenate' | 'concatenation' | 'split' | 'lookup' | 'expression' | 'conditional' | 'calculation';
  isRequired: boolean;
  defaultValue?: unknown;
  transformationConfig?: {
    type: string;
    fields?: string[];
    separator?: string;
    lookupTable?: string;
    keyField?: string;
    valueField?: string;
    expression?: string;
    /** Read by TransformationEngine.performLookup(); the canonical contract mirrors these. */
    mappings?: Record<string, unknown>;
    defaultValue?: unknown;
    required?: boolean;
  };
  /** Field-value cardinality resolution owned by the mapping writing this target. */
  cardinality?: FieldCardinalityResolution;
}

export interface TransformationRule {
  id: string;
  name: string;
  type: 'conditional_logic' | 'data_validation' | 'data_enrichment' | 'business_logic' | 'field_mapping' | 'enrichment' | 'VALIDATION' | 'TRANSFORMATION' | 'ENRICHMENT' | 'FILTER';
  condition?: string;
  action: 'set_field_value' | 'validate_field' | 'calculate_field' | 'transform' | 'validate' | 'enrich' | 'filter' | 'reject' | 'conditional_mapping' | 'set_default_value' | 'validate_required' | 'derive_account_type' | 'validate_email_format';
  parameters?: {
    targetField?: string;
    field?: string;
    validationType?: string;
    validationConfig?: {
      pattern?: string;
    };
    conditions?: ({
      field: string;
      operator: 'equals' | 'greater_than' | 'less_than' | 'greater_equal' | 'less_equal' | 'contains';
      value: unknown;
      result: unknown;
    } | {
      operator: 'and' | 'or';
      conditions: {
        field: string;
        operator: 'equals' | 'greater_than' | 'less_than' | 'greater_equal' | 'less_equal' | 'contains';
        value: unknown;
      }[];
      result: unknown;
    })[];
    defaultValue?: unknown;
    calculation?: string;
    sourceField?: string;
    referenceDate?: string;
    unit?: string;
    type?: string;
    rules?: ValidationRule[];
    expression?: string;
    context?: Record<string, unknown>;
  };
}

export interface ValidationRule {
  field: string;
  type: 'required' | 'pattern' | 'length' | 'range' | 'custom' | 'format';
  value?: {
    pattern?: string;
    min?: number;
    max?: number;
  };
  message: string;
}

export interface DataRecord {
  id?: string;
  externalId?: string;
  [key: string]: unknown;
}
