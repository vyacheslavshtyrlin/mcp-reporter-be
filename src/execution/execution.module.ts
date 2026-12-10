import { Module } from '@nestjs/common';

import { PersistenceModule } from '../persistence/persistence.module.js';
import { ReportsModule } from '../reports/reports.module.js';
import { SourcesModule } from '../sources/sources.module.js';
import { InlineDispatcher } from './inline-dispatcher.js';
import { ReportExecutionService } from './report-execution.service.js';
import { ReportExecutor } from './report-executor.js';

@Module({
  imports: [SourcesModule, ReportsModule, PersistenceModule],
  providers: [ReportExecutor, InlineDispatcher, ReportExecutionService],
  exports: [ReportExecutionService],
})
export class ExecutionModule {}
