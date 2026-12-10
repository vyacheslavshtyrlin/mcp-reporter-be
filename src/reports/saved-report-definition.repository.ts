import type { ReportDefinitionInput } from './report.models.js';
import {
  SAVED_REPORT_DEFINITION_ERROR_CODE,
  SavedReportDefinitionError,
} from './saved-report-definition.error.js';
import type {
  SavedReportDefinition,
  SavedReportDefinitionListPage,
  SavedReportDefinitionListRequest,
} from './saved-report-definition.models.js';

export const SAVED_REPORT_DEFINITION_REPOSITORY = Symbol(
  'SAVED_REPORT_DEFINITION_REPOSITORY',
);

interface NonIdempotentCreateSavedReportDefinition {
  readonly name: string;
  readonly definition: ReportDefinitionInput;
  readonly clientRequestId?: never;
  readonly payloadHash?: never;
}

interface IdempotentCreateSavedReportDefinition {
  readonly name: string;
  readonly definition: ReportDefinitionInput;
  readonly clientRequestId: string;
  readonly payloadHash: string;
}

export type CreateSavedReportDefinition =
  | NonIdempotentCreateSavedReportDefinition
  | IdempotentCreateSavedReportDefinition;

export interface CreateSavedReportDefinitionResult {
  readonly savedDefinition: SavedReportDefinition;
  readonly created: boolean;
}

export interface UpdateSavedReportDefinition {
  readonly definitionId: string;
  readonly expectedVersion: number;
  readonly definition: ReportDefinitionInput;
}

export interface SavedReportDefinitionRepository {
  create(
    input: CreateSavedReportDefinition,
  ): Promise<CreateSavedReportDefinitionResult>;
  update(input: UpdateSavedReportDefinition): Promise<SavedReportDefinition>;
  get(definitionId: string, version?: number): Promise<SavedReportDefinition>;
  list(
    request: SavedReportDefinitionListRequest,
  ): Promise<SavedReportDefinitionListPage>;
}

export function savedReportDefinitionNotFound(): SavedReportDefinitionError {
  return new SavedReportDefinitionError(
    SAVED_REPORT_DEFINITION_ERROR_CODE.REPORT_DEFINITION_NOT_FOUND,
    'Saved report definition was not found',
  );
}

export function savedReportDefinitionVersionConflict(): SavedReportDefinitionError {
  return new SavedReportDefinitionError(
    SAVED_REPORT_DEFINITION_ERROR_CODE.VERSION_CONFLICT,
    'Saved report definition was updated by another request',
  );
}

export function savedReportDefinitionVersionNotFound(): SavedReportDefinitionError {
  return new SavedReportDefinitionError(
    SAVED_REPORT_DEFINITION_ERROR_CODE.REPORT_DEFINITION_VERSION_NOT_FOUND,
    'Saved report definition version was not found',
  );
}

export function savedReportDefinitionIdempotencyConflict(): SavedReportDefinitionError {
  return new SavedReportDefinitionError(
    SAVED_REPORT_DEFINITION_ERROR_CODE.IDEMPOTENCY_CONFLICT,
    'The client request ID was already used with a different payload',
  );
}

export function invalidSavedReportDefinitionPage(
  message: string,
  cause?: unknown,
): SavedReportDefinitionError {
  return new SavedReportDefinitionError(
    SAVED_REPORT_DEFINITION_ERROR_CODE.INVALID_REPORT_DEFINITION_PAGE,
    message,
    { cause },
  );
}
