import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';

import {
  Prisma,
  ReportRunStatus as DatabaseRunStatus,
} from '../generated/prisma/client.js';
import type { ReportResult } from '../reports/report.models.js';
import {
  EXECUTION_ERROR_CODE,
  ExecutionError,
} from '../execution/execution.error.js';
import type {
  CompletedReportRun,
  FailedReportRun,
  ReportRun,
  ReportRunError,
  ReportRunListPage,
  ReportRunListRequest,
  ReportRunPage,
  ReportRunPageRequest,
  ReportRunSummary,
  RunningReportRun,
} from '../execution/execution.models.js';
import {
  type CreateReportRun,
  type CreateReportRunResult,
  idempotencyConflict,
  invalidReportRunTransition,
  type ReportRunRepository,
  reportRunNotFound,
} from '../execution/report-run-repository.js';
import { PersistenceDataError } from './persistence.error.js';
import { PrismaService } from './prisma.service.js';
import {
  parseStoredDefinition,
  parseStoredResult,
  parseStoredResultMetadata,
  parseStoredRunError,
} from './stored-report-run.schema.js';

const MAX_PAGE_SIZE = 100;
const PROCESS_INTERRUPTED_MESSAGE =
  'Report execution was interrupted by process restart';

type RunRecord = Prisma.ReportRunGetPayload<{
  include: { snapshot: true };
}>;

const reportRunSummarySelect = {
  id: true,
  effectiveConfig: true,
  status: true,
  createdAt: true,
  startedAt: true,
  finishedAt: true,
  errorCode: true,
  errorMessage: true,
  errorRetryable: true,
  snapshot: {
    select: {
      reportKind: true,
      coverage: true,
      warnings: true,
      provenance: true,
      transportComplete: true,
      engineVersion: true,
    },
  },
} satisfies Prisma.ReportRunSelect;

type RunSummaryRecord = Prisma.ReportRunGetPayload<{
  select: typeof reportRunSummarySelect;
}>;

@Injectable()
export class PrismaReportRunRepository
  implements ReportRunRepository, OnApplicationBootstrap
{
  private readonly logger = new Logger(PrismaReportRunRepository.name);

  constructor(private readonly prisma: PrismaService) {}

  async onApplicationBootstrap(): Promise<void> {
    const recovered = await this.recoverInterrupted();
    if (recovered > 0) {
      this.logger.warn(`Recovered ${recovered} interrupted report run(s)`);
    }
  }

  async create(input: CreateReportRun): Promise<CreateReportRunResult> {
    if (input.clientRequestId !== undefined) {
      const existing = await this.prisma.reportRun.findUnique({
        where: { clientRequestId: input.clientRequestId },
        include: { snapshot: true },
      });
      if (existing !== null) {
        return {
          run: this.resolveIdempotent(existing, input.payloadHash),
          created: false,
        };
      }
    }

    try {
      const created = await this.prisma.reportRun.create({
        data: {
          definitionVersionId: input.definitionVersionId,
          effectiveConfig: toJson(input.definition),
          clientRequestId: input.clientRequestId,
          payloadHash: input.payloadHash,
        },
        include: { snapshot: true },
      });
      return { run: toReportRun(created), created: true };
    } catch (error: unknown) {
      if (
        input.clientRequestId !== undefined &&
        isUniqueConstraintError(error)
      ) {
        const existing = await this.prisma.reportRun.findUnique({
          where: { clientRequestId: input.clientRequestId },
          include: { snapshot: true },
        });
        if (existing !== null) {
          return {
            run: this.resolveIdempotent(existing, input.payloadHash),
            created: false,
          };
        }
      }
      throw error;
    }
  }

  async claim(runId: string): Promise<RunningReportRun> {
    const update = await this.prisma.reportRun.updateMany({
      where: { id: runId, status: DatabaseRunStatus.QUEUED },
      data: { status: DatabaseRunStatus.RUNNING, startedAt: new Date() },
    });
    if (update.count !== 1) {
      const current = await this.require(runId);
      throw invalidReportRunTransition(runId, current.status, 'running');
    }
    const run = await this.require(runId);
    if (run.status !== 'running') {
      throw new PersistenceDataError(
        'Claimed report run has an invalid state',
        undefined,
      );
    }
    return run;
  }

  async complete(
    runId: string,
    result: ReportResult,
  ): Promise<CompletedReportRun> {
    return this.prisma.$transaction(async (transaction) => {
      const update = await transaction.reportRun.updateMany({
        where: { id: runId, status: DatabaseRunStatus.RUNNING },
        data: { status: DatabaseRunStatus.COMPLETED, finishedAt: new Date() },
      });
      if (update.count !== 1) {
        const current = await requireRun(transaction, runId);
        throw invalidReportRunTransition(runId, current.status, 'completed');
      }

      await transaction.reportSnapshot.create({
        data: {
          runId,
          reportKind: result.kind,
          resultRows: toJson(result.rows),
          observations: toJson(result.sourceRecords),
          coverage: toJson(result.coverage),
          warnings: toJson(result.warnings),
          provenance: toJson(result.provenance),
          transportComplete: result.transportComplete,
          engineVersion: result.engineVersion,
        },
      });

      const completed = await requireRun(transaction, runId);
      if (completed.status !== 'completed') {
        throw new PersistenceDataError(
          'Completed report run has an invalid state',
          undefined,
        );
      }
      return completed;
    });
  }

  async fail(runId: string, error: ReportRunError): Promise<FailedReportRun> {
    const update = await this.prisma.reportRun.updateMany({
      where: { id: runId, status: DatabaseRunStatus.RUNNING },
      data: {
        status: DatabaseRunStatus.FAILED,
        finishedAt: new Date(),
        errorCode: error.code,
        errorMessage: error.message,
        errorRetryable: error.retryable,
      },
    });
    if (update.count !== 1) {
      const current = await this.require(runId);
      throw invalidReportRunTransition(runId, current.status, 'failed');
    }
    const failed = await this.require(runId);
    if (failed.status !== 'failed') {
      throw new PersistenceDataError(
        'Failed report run has an invalid state',
        undefined,
      );
    }
    return failed;
  }

  async get(runId: string): Promise<ReportRun> {
    return this.require(runId);
  }

  async getPage(
    runId: string,
    request: ReportRunPageRequest,
  ): Promise<ReportRunPage> {
    assertPageLimit(request.limit);
    const run = await this.require(runId);
    const offset = decodeRowCursor(request.cursor, runId);
    if (run.status !== 'completed') {
      if (offset !== 0) {
        throw invalidPage('A cursor cannot be used before a run completes');
      }
      return immutable({ run, rows: [], nextCursor: null });
    }

    const rows = run.result.rows.slice(offset, offset + request.limit);
    const nextOffset = offset + rows.length;
    return immutable({
      run: toSummary(run),
      rows,
      nextCursor:
        nextOffset < run.result.rows.length
          ? encodeRowCursor(runId, nextOffset)
          : null,
    });
  }

  async list(request: ReportRunListRequest): Promise<ReportRunListPage> {
    assertPageLimit(request.limit);
    const cursor = decodeListCursor(request.cursor);
    const records = await this.prisma.reportRun.findMany({
      where:
        cursor === undefined
          ? undefined
          : {
              OR: [
                { createdAt: { lt: cursor.createdAt } },
                { createdAt: cursor.createdAt, id: { lt: cursor.id } },
              ],
            },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: request.limit + 1,
      select: reportRunSummarySelect,
    });
    const hasNextPage = records.length > request.limit;
    const items = records.slice(0, request.limit).map(toReportRunSummary);
    const last = items.at(-1);
    return immutable({
      items,
      nextCursor:
        hasNextPage && last !== undefined
          ? encodeListCursor(last.createdAt, last.id)
          : null,
    });
  }

  async recoverInterrupted(): Promise<number> {
    const recovered = await this.prisma.reportRun.updateMany({
      where: { status: DatabaseRunStatus.RUNNING },
      data: {
        status: DatabaseRunStatus.FAILED,
        finishedAt: new Date(),
        errorCode: EXECUTION_ERROR_CODE.PROCESS_INTERRUPTED,
        errorMessage: PROCESS_INTERRUPTED_MESSAGE,
        errorRetryable: true,
      },
    });
    return recovered.count;
  }

  private async require(runId: string): Promise<ReportRun> {
    return requireRun(this.prisma, runId);
  }

  private resolveIdempotent(record: RunRecord, payloadHash: string): ReportRun {
    if (record.payloadHash !== payloadHash) {
      throw idempotencyConflict();
    }
    return toReportRun(record);
  }
}

interface RunReader {
  readonly reportRun: {
    findUnique(args: {
      readonly where: { readonly id: string };
      readonly include: { readonly snapshot: true };
    }): Promise<RunRecord | null>;
  };
}

async function requireRun(
  reader: RunReader,
  runId: string,
): Promise<ReportRun> {
  const record = await reader.reportRun.findUnique({
    where: { id: runId },
    include: { snapshot: true },
  });
  if (record === null) {
    throw reportRunNotFound();
  }
  return toReportRun(record);
}

function toReportRun(record: RunRecord): ReportRun {
  const base = {
    id: record.id,
    definition: parseStoredDefinition(record.effectiveConfig),
    createdAt: record.createdAt.toISOString(),
  };
  switch (record.status) {
    case DatabaseRunStatus.QUEUED:
      assertSnapshotAbsent(record);
      return immutable({ ...base, status: 'queued' });
    case DatabaseRunStatus.RUNNING:
      assertSnapshotAbsent(record);
      return immutable({
        ...base,
        status: 'running',
        startedAt: requireDate(record.startedAt, 'startedAt'),
      });
    case DatabaseRunStatus.COMPLETED: {
      if (record.snapshot === null) {
        throw new PersistenceDataError(
          'Completed report run has no snapshot',
          undefined,
        );
      }
      const result = parseStoredResult({
        reportKind: record.snapshot.reportKind,
        resultRows: record.snapshot.resultRows,
        observations: record.snapshot.observations,
        coverage: record.snapshot.coverage,
        warnings: record.snapshot.warnings,
        provenance: record.snapshot.provenance,
        transportComplete: record.snapshot.transportComplete,
        engineVersion: record.snapshot.engineVersion,
      });
      return immutable({
        ...base,
        status: 'completed',
        startedAt: requireDate(record.startedAt, 'startedAt'),
        finishedAt: requireDate(record.finishedAt, 'finishedAt'),
        result,
      });
    }
    case DatabaseRunStatus.FAILED:
      assertSnapshotAbsent(record);
      return immutable({
        ...base,
        status: 'failed',
        startedAt: requireDate(record.startedAt, 'startedAt'),
        finishedAt: requireDate(record.finishedAt, 'finishedAt'),
        error: parseStoredRunError({
          code: requireString(
            record.errorCode,
            'errorCode',
          ) as ReportRunError['code'],
          message: requireString(record.errorMessage, 'errorMessage'),
          retryable: requireBoolean(record.errorRetryable, 'errorRetryable'),
        }),
      });
  }
}

function assertSnapshotAbsent(record: {
  readonly snapshot: unknown | null;
}): void {
  if (record.snapshot !== null) {
    throw new PersistenceDataError(
      'A non-completed report run has a snapshot',
      undefined,
    );
  }
}

function toReportRunSummary(record: RunSummaryRecord): ReportRunSummary {
  const base = {
    id: record.id,
    definition: parseStoredDefinition(record.effectiveConfig),
    createdAt: record.createdAt.toISOString(),
  };
  switch (record.status) {
    case DatabaseRunStatus.QUEUED:
      assertSnapshotAbsent(record);
      return immutable({ ...base, status: 'queued' });
    case DatabaseRunStatus.RUNNING:
      assertSnapshotAbsent(record);
      return immutable({
        ...base,
        status: 'running',
        startedAt: requireDate(record.startedAt, 'startedAt'),
      });
    case DatabaseRunStatus.COMPLETED: {
      if (record.snapshot === null) {
        throw new PersistenceDataError(
          'Completed report run has no snapshot',
          undefined,
        );
      }
      return immutable({
        ...base,
        status: 'completed',
        startedAt: requireDate(record.startedAt, 'startedAt'),
        finishedAt: requireDate(record.finishedAt, 'finishedAt'),
        result: parseStoredResultMetadata(record.snapshot),
      });
    }
    case DatabaseRunStatus.FAILED:
      assertSnapshotAbsent(record);
      return immutable({
        ...base,
        status: 'failed',
        startedAt: requireDate(record.startedAt, 'startedAt'),
        finishedAt: requireDate(record.finishedAt, 'finishedAt'),
        error: parseStoredRunError({
          code: requireString(record.errorCode, 'errorCode'),
          message: requireString(record.errorMessage, 'errorMessage'),
          retryable: requireBoolean(record.errorRetryable, 'errorRetryable'),
        }),
      });
  }
}

function toSummary(run: ReportRun): ReportRunSummary {
  if (run.status !== 'completed') {
    return run;
  }
  const { rows: _rows, sourceRecords: _sourceRecords, ...result } = run.result;
  return { ...run, result };
}

function toJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function requireDate(value: Date | null, field: string): string {
  if (value === null) {
    throw new PersistenceDataError(
      `Stored report run ${field} is missing`,
      undefined,
    );
  }
  return value.toISOString();
}

function requireString(value: string | null, field: string): string {
  if (value === null) {
    throw new PersistenceDataError(
      `Stored report run ${field} is missing`,
      undefined,
    );
  }
  return value;
}

function requireBoolean(value: boolean | null, field: string): boolean {
  if (value === null) {
    throw new PersistenceDataError(
      `Stored report run ${field} is missing`,
      undefined,
    );
  }
  return value;
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

function assertPageLimit(limit: number): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
    throw invalidPage(`Page limit must be between 1 and ${MAX_PAGE_SIZE}`);
  }
}

function encodeRowCursor(runId: string, offset: number): string {
  return Buffer.from(JSON.stringify({ version: 1, runId, offset })).toString(
    'base64url',
  );
}

function decodeRowCursor(cursor: string | undefined, runId: string): number {
  if (cursor === undefined) {
    return 0;
  }
  try {
    const decoded = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    if (
      decoded.version !== 1 ||
      decoded.runId !== runId ||
      typeof decoded.offset !== 'number' ||
      !Number.isInteger(decoded.offset) ||
      decoded.offset < 0
    ) {
      throw new Error('Invalid cursor payload');
    }
    return decoded.offset;
  } catch (cause: unknown) {
    throw invalidPage('Report run cursor is invalid', cause);
  }
}

function encodeListCursor(createdAt: string, id: string): string {
  return Buffer.from(
    JSON.stringify({ version: 1, kind: 'run-list', createdAt, id }),
  ).toString('base64url');
}

function decodeListCursor(
  cursor: string | undefined,
): { readonly createdAt: Date; readonly id: string } | undefined {
  if (cursor === undefined) {
    return undefined;
  }
  try {
    const decoded = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    if (
      decoded.version !== 1 ||
      decoded.kind !== 'run-list' ||
      typeof decoded.createdAt !== 'string' ||
      Number.isNaN(Date.parse(decoded.createdAt)) ||
      typeof decoded.id !== 'string'
    ) {
      throw new Error('Invalid cursor payload');
    }
    return { createdAt: new Date(decoded.createdAt), id: decoded.id };
  } catch (cause: unknown) {
    throw invalidPage('Report run cursor is invalid', cause);
  }
}

function invalidPage(message: string, cause?: unknown): ExecutionError {
  return new ExecutionError(
    EXECUTION_ERROR_CODE.INVALID_REPORT_RUN_PAGE,
    message,
    { cause },
  );
}

function immutable<T>(value: T): T {
  return deepFreeze(structuredClone(value));
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  for (const child of Object.values(value)) {
    deepFreeze(child);
  }
  return value;
}
