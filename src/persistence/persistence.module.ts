import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { REPORT_RUN_REPOSITORY } from '../execution/report-run-repository.js';
import { SAVED_REPORT_DEFINITION_REPOSITORY } from '../reports/saved-report-definition.repository.js';
import { PrismaReportDefinitionRepository } from './prisma-report-definition-repository.js';
import { PrismaReportRunRepository } from './prisma-report-run-repository.js';
import { PrismaService } from './prisma.service.js';

@Module({
  imports: [ConfigModule],
  providers: [
    PrismaService,
    PrismaReportRunRepository,
    {
      provide: REPORT_RUN_REPOSITORY,
      useExisting: PrismaReportRunRepository,
    },
    PrismaReportDefinitionRepository,
    {
      provide: SAVED_REPORT_DEFINITION_REPOSITORY,
      useExisting: PrismaReportDefinitionRepository,
    },
  ],
  exports: [REPORT_RUN_REPOSITORY, SAVED_REPORT_DEFINITION_REPOSITORY],
})
export class PersistenceModule {}
