/** Canonical field-value cardinality contracts, without runtime capabilities. */

/** Aggregate operators available to a field-value `aggregate` resolution. */
export type AggregateOperator = 'join' | 'sum' | 'count' | 'min' | 'max' | 'first_non_null';

/** Field-value strategies that live on the one mapping owning the target field. */
export type FieldCardinalityResolution =
  | {
      resolution: 'aggregate';
      operator: AggregateOperator;
      separator?: string;
    }
  | {
      resolution: 'select_one';
      orderBy: { field: string; direction: 'asc' | 'desc' }[];
      tieBreak: { field: string; direction: 'asc' | 'desc' };
    };
