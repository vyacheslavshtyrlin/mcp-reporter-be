import type { DataPeriod } from '../sources/contracts/index.js';
import type { ReportDefinitionInput } from './report.models.js';

export interface SavedReportDefinitionVersion {
  readonly id: string;
  readonly definitionId: string;
  readonly version: number;
  readonly schemaVersion: number;
  readonly definition: ReportDefinitionInput;
  readonly createdAt: string;
}

export interface SavedReportDefinition {
  readonly id: string;
  readonly name: string;
  readonly currentVersion: number;
  readonly createdAt: string;
  readonly selectedVersion: SavedReportDefinitionVersion;
}

export interface SavedReportDefinitionListRequest {
  readonly cursor?: string;
  readonly limit: number;
}

export interface SavedReportDefinitionListPage {
  readonly items: readonly SavedReportDefinition[];
  readonly nextCursor: string | null;
}

export interface ResolvedSavedReportDefinition {
  readonly definitionVersionId: string;
  readonly definition: ReportDefinitionInput;
}

export interface RunSavedReportInput {
  readonly definitionId: string;
  readonly period: DataPeriod;
}
