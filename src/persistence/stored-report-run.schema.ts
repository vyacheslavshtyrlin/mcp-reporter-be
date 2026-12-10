import { z } from 'zod';

import { EXECUTION_ERROR_CODE } from '../execution/execution.error.js';
import type {
  ReportResultMetadata,
  ReportRunError,
} from '../execution/execution.models.js';
import { reportDefinitionSchema } from '../reports/report-definition.schema.js';
import {
  REPORT_ENGINE_VERSION,
  type ReportDefinitionInput,
  type ReportResult,
} from '../reports/report.models.js';
import { SOURCE_ERROR_CODE } from '../sources/contracts/index.js';
import { PersistenceDataError } from './persistence.error.js';

const dataValueSchema = z.union([
  z.string(),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
const dataRecordSchema = z.record(z.string(), dataValueSchema);
const coverageSchema = z
  .object({
    expectedPoints: z.number().int().nonnegative(),
    availablePoints: z.number().int().nonnegative(),
    missingPoints: z.number().int().nonnegative(),
  })
  .strict();
const warningSchema = z
  .object({
    code: z.enum(['MISSING_OBSERVATION', 'SOURCE_FOOTNOTE', 'SOURCE_STATUS']),
    recordKey: dataRecordSchema.optional(),
    details: dataRecordSchema,
  })
  .strict();
const provenanceSchema = z
  .object({
    sourceId: z.string(),
    sourceDatasetId: z.string(),
    retrievedAt: z.string(),
    sourceUpdatedAt: z.string().nullable(),
    pagesFetched: z.number().int().nonnegative(),
    retrieval: z.enum(['live', 'cache']),
  })
  .strict();
const reportGroupSchema = z.record(z.string(), dataValueSchema);
const timeSeriesRowSchema = z
  .object({
    group: reportGroupSchema,
    year: z.number().int(),
    measureId: z.string(),
    unit: z.string(),
    value: z.number().finite().nullable(),
    availability: z.enum(['available', 'null', 'absent']),
  })
  .strict();
const endpointSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('available'),
      year: z.number().int(),
      value: z.number().finite(),
    })
    .strict(),
  z
    .object({
      status: z.literal('unavailable'),
      year: z.number().int(),
      value: z.null(),
      reason: z.enum(['OBSERVATION_ABSENT', 'VALUE_NULL']),
    })
    .strict(),
]);
const changeSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('available'),
      kind: z.enum(['absolute', 'percentage_points', 'relative_percent']),
      value: z.number().finite(),
    })
    .strict(),
  z
    .object({
      status: z.literal('unavailable'),
      kind: z.enum(['absolute', 'percentage_points', 'relative_percent']),
      reason: z.enum([
        'START_OBSERVATION_ABSENT',
        'START_VALUE_NULL',
        'END_OBSERVATION_ABSENT',
        'END_VALUE_NULL',
        'NON_POSITIVE_START',
      ]),
    })
    .strict(),
]);
const periodChangeRowSchema = z
  .object({
    group: reportGroupSchema,
    measureId: z.string(),
    unit: z.string(),
    start: endpointSchema,
    end: endpointSchema,
    change: changeSchema,
    relativeChangePercent: changeSchema,
  })
  .strict();
const storedSnapshotBaseSchema = z.object({
  observations: z.array(dataRecordSchema),
  coverage: coverageSchema,
  warnings: z.array(warningSchema),
  provenance: provenanceSchema,
  transportComplete: z.literal(true),
  engineVersion: z.literal(REPORT_ENGINE_VERSION),
});
const storedSnapshotSchema = z.discriminatedUnion('reportKind', [
  storedSnapshotBaseSchema
    .extend({
      reportKind: z.literal('time_series'),
      resultRows: z.array(timeSeriesRowSchema),
    })
    .strict(),
  storedSnapshotBaseSchema
    .extend({
      reportKind: z.literal('period_change'),
      resultRows: z.array(periodChangeRowSchema),
    })
    .strict(),
]);
const storedResultMetadataSchema = storedSnapshotBaseSchema
  .omit({ observations: true })
  .extend({ reportKind: z.enum(['time_series', 'period_change']) })
  .strict();
const storedRunErrorSchema = z
  .object({
    code: z.union([z.enum(EXECUTION_ERROR_CODE), z.enum(SOURCE_ERROR_CODE)]),
    message: z.string(),
    retryable: z.boolean(),
  })
  .strict();

export interface StoredSnapshotInput {
  readonly reportKind: unknown;
  readonly resultRows: unknown;
  readonly observations: unknown;
  readonly coverage: unknown;
  readonly warnings: unknown;
  readonly provenance: unknown;
  readonly transportComplete: unknown;
  readonly engineVersion: unknown;
}

export type StoredResultMetadataInput = Omit<
  StoredSnapshotInput,
  'resultRows' | 'observations'
>;

export function parseStoredDefinition(value: unknown): ReportDefinitionInput {
  try {
    return reportDefinitionSchema.parse(value);
  } catch (cause: unknown) {
    throw new PersistenceDataError(
      'Stored report definition is invalid',
      cause,
    );
  }
}

export function parseStoredResult(input: StoredSnapshotInput): ReportResult {
  try {
    const snapshot = storedSnapshotSchema.parse(input);
    return snapshot.reportKind === 'time_series'
      ? {
          kind: snapshot.reportKind,
          rows: snapshot.resultRows,
          sourceRecords: snapshot.observations,
          coverage: snapshot.coverage,
          warnings: snapshot.warnings,
          provenance: snapshot.provenance,
          transportComplete: snapshot.transportComplete,
          engineVersion: snapshot.engineVersion,
        }
      : {
          kind: snapshot.reportKind,
          rows: snapshot.resultRows,
          sourceRecords: snapshot.observations,
          coverage: snapshot.coverage,
          warnings: snapshot.warnings,
          provenance: snapshot.provenance,
          transportComplete: snapshot.transportComplete,
          engineVersion: snapshot.engineVersion,
        };
  } catch (cause: unknown) {
    if (cause instanceof PersistenceDataError) {
      throw cause;
    }
    throw new PersistenceDataError('Stored report snapshot is invalid', cause);
  }
}

export function parseStoredResultMetadata(
  input: StoredResultMetadataInput,
): ReportResultMetadata {
  try {
    const snapshot = storedResultMetadataSchema.parse(input);
    return {
      kind: snapshot.reportKind,
      coverage: snapshot.coverage,
      warnings: snapshot.warnings,
      provenance: snapshot.provenance,
      transportComplete: snapshot.transportComplete,
      engineVersion: snapshot.engineVersion,
    };
  } catch (cause: unknown) {
    throw new PersistenceDataError(
      'Stored report snapshot metadata is invalid',
      cause,
    );
  }
}

export function parseStoredRunError(input: unknown): ReportRunError {
  try {
    return storedRunErrorSchema.parse(input);
  } catch (cause: unknown) {
    throw new PersistenceDataError('Stored report run error is invalid', cause);
  }
}
