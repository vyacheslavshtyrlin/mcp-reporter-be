import { Inject, Injectable } from '@nestjs/common';

import type { DataPeriod } from '../sources/contracts/index.js';
import { SourceRegistry } from '../sources/source-registry.js';
import { ReportDefinitionService } from './report-definition.service.js';
import type { ReportDefinitionInput } from './report.models.js';
import { createSavedReportDefinitionPayloadHash } from './saved-report-definition-idempotency.js';
import type {
  ResolvedSavedReportDefinition,
  SavedReportDefinition,
  SavedReportDefinitionListPage,
  SavedReportDefinitionListRequest,
} from './saved-report-definition.models.js';
import {
  SAVED_REPORT_DEFINITION_REPOSITORY,
  type SavedReportDefinitionRepository,
} from './saved-report-definition.repository.js';

@Injectable()
export class SavedReportDefinitionService {
  constructor(
    @Inject(SAVED_REPORT_DEFINITION_REPOSITORY)
    private readonly repository: SavedReportDefinitionRepository,
    @Inject(SourceRegistry)
    private readonly sources: SourceRegistry,
    @Inject(ReportDefinitionService)
    private readonly definitions: ReportDefinitionService,
  ) {}

  async save(
    input: SaveReportDefinitionInput,
    signal?: AbortSignal,
  ): Promise<SavedReportDefinition> {
    const definition = await this.validateAgainstCurrentSchema(
      input.definition,
      signal,
    );
    const result = await this.repository.create(
      input.clientRequestId === undefined
        ? { name: input.name, definition }
        : {
            name: input.name,
            definition,
            clientRequestId: input.clientRequestId,
            payloadHash: createSavedReportDefinitionPayloadHash(
              input.name,
              definition,
            ),
          },
    );
    return result.savedDefinition;
  }

  async update(
    input: UpdateReportDefinitionInput,
    signal?: AbortSignal,
  ): Promise<SavedReportDefinition> {
    const definition = await this.validateAgainstCurrentSchema(
      input.definition,
      signal,
    );
    return this.repository.update({
      definitionId: input.definitionId,
      expectedVersion: input.expectedVersion,
      definition,
    });
  }

  get(definitionId: string, version?: number): Promise<SavedReportDefinition> {
    return this.repository.get(definitionId, version);
  }

  list(
    request: SavedReportDefinitionListRequest,
  ): Promise<SavedReportDefinitionListPage> {
    return this.repository.list(request);
  }

  async resolveForRun(
    definitionId: string,
    period: DataPeriod,
    signal?: AbortSignal,
  ): Promise<ResolvedSavedReportDefinition> {
    const saved = await this.repository.get(definitionId);
    const definition = await this.validateAgainstCurrentSchema(
      { ...saved.selectedVersion.definition, period },
      signal,
    );
    return {
      definitionVersionId: saved.selectedVersion.id,
      definition,
    };
  }

  private async validateAgainstCurrentSchema(
    input: unknown,
    signal?: AbortSignal,
  ): Promise<ReportDefinitionInput> {
    const parsed = this.definitions.parse(input);
    const adapter = this.sources.get(parsed.sourceId);
    const schema = await adapter.describeDataset(parsed.datasetId, signal);
    return this.definitions.validateAndPlan(parsed, schema).definition;
  }
}

export interface SaveReportDefinitionInput {
  readonly name: string;
  readonly definition: unknown;
  readonly clientRequestId?: string;
}

export interface UpdateReportDefinitionInput {
  readonly definitionId: string;
  readonly expectedVersion: number;
  readonly definition: unknown;
}
