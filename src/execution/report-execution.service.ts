import { Inject, Injectable } from '@nestjs/common';

import type { ReportDefinitionInput } from '../reports/report.models.js';
import { SavedReportDefinitionService } from '../reports/saved-report-definition.service.js';
import type { DataPeriod } from '../sources/contracts/index.js';
import type {
  ReportRunPage,
  ReportRunPageRequest,
} from './execution.models.js';
import { EXECUTION_ERROR_CODE, ExecutionError } from './execution.error.js';
import { InlineDispatcher } from './inline-dispatcher.js';
import { createReportPayloadHash } from './report-run-idempotency.js';
import {
  REPORT_RUN_REPOSITORY,
  type ReportRunRepository,
} from './report-run-repository.js';

@Injectable()
export class ReportExecutionService {
  constructor(
    @Inject(REPORT_RUN_REPOSITORY)
    private readonly runs: ReportRunRepository,
    @Inject(InlineDispatcher)
    private readonly dispatcher: InlineDispatcher,
    @Inject(SavedReportDefinitionService)
    private readonly savedDefinitions: SavedReportDefinitionService,
  ) {}

  async run(
    definition: ReportDefinitionInput,
    request: ReportRunPageRequest,
    options: ReportExecutionOptions = {},
  ): Promise<ReportRunPage> {
    const creation = await this.runs.create(
      options.clientRequestId === undefined
        ? { definition }
        : {
            definition,
            clientRequestId: options.clientRequestId,
            payloadHash: createReportPayloadHash(definition),
          },
    );
    await this.dispatchCreatedRun(creation, options);
    return this.runs.getPage(creation.run.id, request);
  }

  async runSaved(
    definitionId: string,
    period: DataPeriod,
    request: ReportRunPageRequest,
    options: ReportExecutionOptions = {},
  ): Promise<ReportRunPage> {
    const resolved = await this.savedDefinitions.resolveForRun(
      definitionId,
      period,
      options.signal,
    );
    const creation = await this.runs.create(
      options.clientRequestId === undefined
        ? {
            definition: resolved.definition,
            definitionVersionId: resolved.definitionVersionId,
          }
        : {
            definition: resolved.definition,
            definitionVersionId: resolved.definitionVersionId,
            clientRequestId: options.clientRequestId,
            payloadHash: createReportPayloadHash(
              resolved.definition,
              resolved.definitionVersionId,
            ),
          },
    );
    await this.dispatchCreatedRun(creation, options);
    return this.runs.getPage(creation.run.id, request);
  }

  getReportRun(
    runId: string,
    request: ReportRunPageRequest,
  ): Promise<ReportRunPage> {
    return this.runs.getPage(runId, request);
  }

  private async dispatchCreatedRun(
    creation: Awaited<ReturnType<ReportRunRepository['create']>>,
    options: ReportExecutionOptions,
  ): Promise<void> {
    const { run } = creation;
    if (creation.created || run.status === 'queued') {
      try {
        await this.dispatcher.submit(run.id, options.signal);
      } catch (error: unknown) {
        if (
          options.clientRequestId === undefined ||
          !(error instanceof ExecutionError) ||
          error.code !== EXECUTION_ERROR_CODE.INVALID_REPORT_RUN_TRANSITION
        ) {
          throw error;
        }
      }
    }
  }
}

export interface ReportExecutionOptions {
  readonly signal?: AbortSignal;
  readonly clientRequestId?: string;
}
