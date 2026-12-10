import type {
  ReportDefinitionInput,
  ReportResult,
} from '../reports/report.models.js';
import { EXECUTION_ERROR_CODE, ExecutionError } from './execution.error.js';
import type {
  CompletedReportRun,
  FailedReportRun,
  ReportRun,
  ReportRunError,
  ReportRunListPage,
  ReportRunListRequest,
  ReportRunPage,
  ReportRunPageRequest,
  RunningReportRun,
} from './execution.models.js';

export const REPORT_RUN_REPOSITORY = Symbol('REPORT_RUN_REPOSITORY');

interface NonIdempotentCreateReportRun {
  readonly definition: ReportDefinitionInput;
  readonly definitionVersionId?: string;
  readonly clientRequestId?: never;
  readonly payloadHash?: never;
}

interface IdempotentCreateReportRun {
  readonly definition: ReportDefinitionInput;
  readonly definitionVersionId?: string;
  readonly clientRequestId: string;
  readonly payloadHash: string;
}

export type CreateReportRun =
  NonIdempotentCreateReportRun | IdempotentCreateReportRun;

export interface CreateReportRunResult {
  readonly run: ReportRun;
  readonly created: boolean;
}

export interface ReportRunRepository {
  create(input: CreateReportRun): Promise<CreateReportRunResult>;
  claim(runId: string): Promise<RunningReportRun>;
  complete(runId: string, result: ReportResult): Promise<CompletedReportRun>;
  fail(runId: string, error: ReportRunError): Promise<FailedReportRun>;
  get(runId: string): Promise<ReportRun>;
  getPage(runId: string, request: ReportRunPageRequest): Promise<ReportRunPage>;
  list(request: ReportRunListRequest): Promise<ReportRunListPage>;
  recoverInterrupted(): Promise<number>;
}

export function reportRunNotFound(): ExecutionError {
  return new ExecutionError(
    EXECUTION_ERROR_CODE.REPORT_RUN_NOT_FOUND,
    'Report run was not found',
  );
}

export function invalidReportRunTransition(
  runId: string,
  from: ReportRun['status'],
  to: ReportRun['status'],
): ExecutionError {
  return new ExecutionError(
    EXECUTION_ERROR_CODE.INVALID_REPORT_RUN_TRANSITION,
    `Report run ${runId} cannot transition from ${from} to ${to}`,
  );
}

export function idempotencyConflict(): ExecutionError {
  return new ExecutionError(
    EXECUTION_ERROR_CODE.IDEMPOTENCY_CONFLICT,
    'The client request ID was already used with a different payload',
  );
}
