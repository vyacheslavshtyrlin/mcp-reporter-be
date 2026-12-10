import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';

import type { ReportResult } from '../reports/report.models.js';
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
  ReportRunSummary,
  RunningReportRun,
} from './execution.models.js';
import {
  type CreateReportRun,
  type CreateReportRunResult,
  idempotencyConflict,
  invalidReportRunTransition,
  type ReportRunRepository,
  reportRunNotFound,
} from './report-run-repository.js';

const MAX_PAGE_SIZE = 100;
const MAX_RETAINED_RUNS = 100;

@Injectable()
export class InMemoryReportRunRepository implements ReportRunRepository {
  private readonly runs = new Map<string, ReportRun>();
  private readonly idempotency = new Map<
    string,
    { readonly payloadHash: string; readonly runId: string }
  >();

  async create(input: CreateReportRun): Promise<CreateReportRunResult> {
    if (input.clientRequestId !== undefined) {
      const existing = this.idempotency.get(input.clientRequestId);
      if (existing !== undefined) {
        if (existing.payloadHash !== input.payloadHash) {
          throw idempotencyConflict();
        }
        return { run: this.require(existing.runId), created: false };
      }
    }

    this.makeRoomForRun();
    const run = immutable<ReportRun>({
      id: randomUUID(),
      definition: input.definition,
      status: 'queued',
      createdAt: now(),
    });
    this.runs.set(run.id, run);
    if (input.clientRequestId !== undefined) {
      this.idempotency.set(input.clientRequestId, {
        payloadHash: input.payloadHash,
        runId: run.id,
      });
    }
    return { run, created: true };
  }

  private makeRoomForRun(): void {
    if (this.runs.size < MAX_RETAINED_RUNS) {
      return;
    }

    for (const [runId, run] of this.runs) {
      if (run.status === 'completed' || run.status === 'failed') {
        this.runs.delete(runId);
        for (const [requestId, entry] of this.idempotency) {
          if (entry.runId === runId) {
            this.idempotency.delete(requestId);
          }
        }
        return;
      }
    }

    throw new ExecutionError(
      EXECUTION_ERROR_CODE.REPORT_RUN_CAPACITY_EXCEEDED,
      'Report run capacity is temporarily exhausted',
      { retryable: true },
    );
  }

  async claim(runId: string): Promise<RunningReportRun> {
    const run = this.require(runId);
    if (run.status !== 'queued') {
      throw invalidReportRunTransition(runId, run.status, 'running');
    }

    const running = immutable<RunningReportRun>({
      ...run,
      status: 'running',
      startedAt: now(),
    });
    this.runs.set(runId, running);
    return running;
  }

  async complete(
    runId: string,
    result: ReportResult,
  ): Promise<CompletedReportRun> {
    const run = this.require(runId);
    if (run.status !== 'running') {
      throw invalidReportRunTransition(runId, run.status, 'completed');
    }

    const completed = immutable<CompletedReportRun>({
      ...run,
      status: 'completed',
      finishedAt: now(),
      result,
    });
    this.runs.set(runId, completed);
    return completed;
  }

  async fail(runId: string, error: ReportRunError): Promise<FailedReportRun> {
    const run = this.require(runId);
    if (run.status !== 'running') {
      throw invalidReportRunTransition(runId, run.status, 'failed');
    }

    const failed = immutable<FailedReportRun>({
      ...run,
      status: 'failed',
      finishedAt: now(),
      error,
    });
    this.runs.set(runId, failed);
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
    const run = this.require(runId);
    const offset = decodeCursor(request.cursor, runId);

    if (run.status !== 'completed') {
      if (offset !== 0) {
        throw invalidPage('A cursor cannot be used before a run completes');
      }
      return immutable({ run, rows: [], nextCursor: null });
    }

    const rows = run.result.rows.slice(offset, offset + request.limit);
    const nextOffset = offset + rows.length;
    const nextCursor =
      nextOffset < run.result.rows.length
        ? encodeCursor(runId, nextOffset)
        : null;

    return immutable({
      run: toSummary(run),
      rows,
      nextCursor,
    });
  }

  async list(request: ReportRunListRequest): Promise<ReportRunListPage> {
    assertPageLimit(request.limit);
    const ordered = [...this.runs.values()].sort(
      (left, right) =>
        right.createdAt.localeCompare(left.createdAt) ||
        right.id.localeCompare(left.id),
    );
    const start = decodeListCursor(request.cursor, ordered);
    const selected = ordered.slice(start, start + request.limit + 1);
    const hasNextPage = selected.length > request.limit;
    const items = selected.slice(0, request.limit).map(toSummary);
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
    let recovered = 0;
    for (const [runId, run] of this.runs) {
      if (run.status !== 'running') {
        continue;
      }
      const failed = immutable<FailedReportRun>({
        ...run,
        status: 'failed',
        finishedAt: now(),
        error: {
          code: EXECUTION_ERROR_CODE.PROCESS_INTERRUPTED,
          message: 'Report execution was interrupted by process restart',
          retryable: true,
        },
      });
      this.runs.set(runId, failed);
      recovered += 1;
    }
    return recovered;
  }

  private require(runId: string): ReportRun {
    const run = this.runs.get(runId);
    if (run === undefined) {
      throw reportRunNotFound();
    }
    return run;
  }
}

function toSummary(run: ReportRun): ReportRunSummary {
  if (run.status !== 'completed') {
    return run;
  }
  const { rows: _rows, sourceRecords: _sourceRecords, ...result } = run.result;
  return { ...run, result };
}

function assertPageLimit(limit: number): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
    throw invalidPage(`Page limit must be between 1 and ${MAX_PAGE_SIZE}`);
  }
}

function encodeCursor(runId: string, offset: number): string {
  return Buffer.from(JSON.stringify({ version: 1, runId, offset })).toString(
    'base64url',
  );
}

function decodeCursor(cursor: string | undefined, runId: string): number {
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
  } catch (error: unknown) {
    throw invalidPage('Report run cursor is invalid', error);
  }
}

function invalidPage(message: string, cause?: unknown): ExecutionError {
  return new ExecutionError(
    EXECUTION_ERROR_CODE.INVALID_REPORT_RUN_PAGE,
    message,
    { cause },
  );
}

function encodeListCursor(createdAt: string, id: string): string {
  return Buffer.from(
    JSON.stringify({ version: 1, kind: 'run-list', createdAt, id }),
  ).toString('base64url');
}

function decodeListCursor(
  cursor: string | undefined,
  ordered: readonly ReportRun[],
): number {
  if (cursor === undefined) {
    return 0;
  }

  try {
    const decoded = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    if (
      decoded.version !== 1 ||
      decoded.kind !== 'run-list' ||
      typeof decoded.createdAt !== 'string' ||
      typeof decoded.id !== 'string'
    ) {
      throw new Error('Invalid cursor payload');
    }
    const index = ordered.findIndex(
      (run) => run.createdAt === decoded.createdAt && run.id === decoded.id,
    );
    if (index < 0) {
      throw new Error('Cursor target no longer exists');
    }
    return index + 1;
  } catch (error: unknown) {
    throw invalidPage('Report run cursor is invalid', error);
  }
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

function now(): string {
  return new Date().toISOString();
}
