import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { Pool } from 'pg';

import { savedReportDefinitionRepositoryContract } from '../contracts/saved-report-definition-repository.contract.js';
import { reportDefinition } from '../helpers/report-fixtures.js';
import { validateEnvironment } from '../../src/config/environment.js';
import { Prisma } from '../../src/generated/prisma/client.js';
import {
  REPORT_RUN_REPOSITORY,
  type ReportRunRepository,
} from '../../src/execution/report-run-repository.js';
import { PersistenceDataError } from '../../src/persistence/persistence.error.js';
import { PersistenceModule } from '../../src/persistence/persistence.module.js';
import { PrismaService } from '../../src/persistence/prisma.service.js';
import { SAVED_REPORT_DEFINITION_ERROR_CODE } from '../../src/reports/saved-report-definition.error.js';
import {
  SAVED_REPORT_DEFINITION_REPOSITORY,
  type SavedReportDefinitionRepository,
} from '../../src/reports/saved-report-definition.repository.js';

const databaseUrl = process.env.DATABASE_URL;

if (databaseUrl === undefined) {
  throw new Error('DATABASE_URL is required for persistence integration tests');
}

describe('PrismaReportDefinitionRepository', () => {
  const pool = new Pool({ connectionString: databaseUrl });
  let module: TestingModule;
  let repository: SavedReportDefinitionRepository;
  let runs: ReportRunRepository;
  let prisma: PrismaService;

  beforeAll(async () => {
    module = await createPersistenceContext();
    repository = module.get(SAVED_REPORT_DEFINITION_REPOSITORY);
    runs = module.get(REPORT_RUN_REPOSITORY);
    prisma = module.get(PrismaService);
  });

  beforeEach(async () => {
    await pool.query(
      'TRUNCATE report_snapshots, report_runs, report_definition_versions, report_definitions CASCADE',
    );
  });

  afterAll(async () => {
    await module.close();
    await pool.end();
  });

  savedReportDefinitionRepositoryContract('Prisma adapter', () => repository);

  it('resolves concurrent idempotent creates to one definition and one version', async () => {
    const input = {
      name: 'Population',
      definition: reportDefinition(),
      clientRequestId: 'concurrent-definition-create',
      payloadHash: 'c'.repeat(64),
    } as const;
    const creations = await Promise.all(
      Array.from({ length: 5 }, () => repository.create(input)),
    );
    expect(new Set(creations.map((item) => item.savedDefinition.id)).size).toBe(
      1,
    );
    expect(creations.filter(({ created }) => created)).toHaveLength(1);
    await expect(prisma.reportDefinition.count()).resolves.toBe(1);
    await expect(prisma.reportDefinitionVersion.count()).resolves.toBe(1);
  });

  it('allows exactly one concurrent update for an expected version', async () => {
    const created = await repository.create({
      name: 'Population',
      definition: reportDefinition(),
    });
    const updates = await Promise.allSettled(
      Array.from({ length: 2 }, (_, index) =>
        repository.update({
          definitionId: created.savedDefinition.id,
          expectedVersion: 1,
          definition: reportDefinition({
            period: {
              field: 'year',
              fromYear: 2020 + index,
              toYear: 2022,
            },
          }),
        }),
      ),
    );
    expect(updates.filter(({ status }) => status === 'fulfilled')).toHaveLength(
      1,
    );
    const rejected = updates.find(({ status }) => status === 'rejected');
    expect(rejected).toMatchObject({
      status: 'rejected',
      reason: { code: SAVED_REPORT_DEFINITION_ERROR_CODE.VERSION_CONFLICT },
    });
    await expect(prisma.reportDefinitionVersion.count()).resolves.toBe(2);
    await expect(
      prisma.reportDefinition.findUniqueOrThrow({
        where: { id: created.savedDefinition.id },
        select: { currentVersion: true },
      }),
    ).resolves.toEqual({ currentVersion: 2 });
  });

  it('rolls back the version bump when version insertion fails', async () => {
    const created = await repository.create({
      name: 'Population',
      definition: reportDefinition(),
    });
    await prisma.reportDefinitionVersion.create({
      data: {
        definitionId: created.savedDefinition.id,
        version: 2,
        schemaVersion: 1,
        config: toJson(reportDefinition()),
      },
    });

    await expect(
      repository.update({
        definitionId: created.savedDefinition.id,
        expectedVersion: 1,
        definition: reportDefinition(),
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
    await expect(
      prisma.reportDefinition.findUniqueOrThrow({
        where: { id: created.savedDefinition.id },
        select: { currentVersion: true },
      }),
    ).resolves.toEqual({ currentVersion: 1 });
  });

  it('rejects corrupted config and schema-version inconsistency', async () => {
    const created = await repository.create({
      name: 'Population',
      definition: reportDefinition(),
    });
    await prisma.reportDefinitionVersion.update({
      where: { id: created.savedDefinition.selectedVersion.id },
      data: { config: { invalid: true } },
    });
    await expect(
      repository.get(created.savedDefinition.id),
    ).rejects.toBeInstanceOf(PersistenceDataError);
    await expect(repository.list({ limit: 10 })).rejects.toBeInstanceOf(
      PersistenceDataError,
    );

    await prisma.reportDefinitionVersion.update({
      where: { id: created.savedDefinition.selectedVersion.id },
      data: { config: toJson(reportDefinition()), schemaVersion: 2 },
    });
    await expect(
      repository.get(created.savedDefinition.id),
    ).rejects.toBeInstanceOf(PersistenceDataError);
  });

  it('links a run to the exact immutable definition version', async () => {
    const created = await repository.create({
      name: 'Population',
      definition: reportDefinition(),
    });
    const versionId = created.savedDefinition.selectedVersion.id;
    const { run } = await runs.create({
      definition: reportDefinition(),
      definitionVersionId: versionId,
    });
    await repository.update({
      definitionId: created.savedDefinition.id,
      expectedVersion: 1,
      definition: reportDefinition({
        period: { field: 'year', fromYear: 2021, toYear: 2022 },
      }),
    });

    await expect(
      prisma.reportRun.findUniqueOrThrow({
        where: { id: run.id },
        select: { definitionVersionId: true },
      }),
    ).resolves.toEqual({ definitionVersionId: versionId });
  });
});

async function createPersistenceContext(): Promise<TestingModule> {
  const context = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        ignoreEnvFile: true,
        isGlobal: true,
        validate: validateEnvironment,
      }),
      PersistenceModule,
    ],
  }).compile();
  await context.init();
  return context;
}

function toJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}
