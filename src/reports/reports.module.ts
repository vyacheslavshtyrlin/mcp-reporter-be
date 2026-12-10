import { Module } from '@nestjs/common';
import { PersistenceModule } from '../persistence/persistence.module.js';
import { SourcesModule } from '../sources/sources.module.js';
import { ReportDefinitionService } from './report-definition.service.js';
import { ReportEngineService } from './report-engine.service.js';
import { SavedReportDefinitionService } from './saved-report-definition.service.js';

@Module({
  imports: [PersistenceModule, SourcesModule],
  providers: [
    ReportDefinitionService,
    ReportEngineService,
    SavedReportDefinitionService,
  ],
  exports: [
    ReportDefinitionService,
    ReportEngineService,
    SavedReportDefinitionService,
  ],
})
export class ReportsModule {}
