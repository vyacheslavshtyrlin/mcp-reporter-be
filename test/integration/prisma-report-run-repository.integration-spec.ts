import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { Pool } from 'pg';

import { reportRunRepositoryContract } from '../contracts/report-run-repository.contract.js';
import {
  recordBatch,
  reportDefinition,
  validatedPlan,
} from '../helpers/report-fixtures.js';
import { validateEnvironment } from '../../src/config/environment.js';
import { Prisma } from '../../src/generated/prisma/client.js';
import {
  REPORT_RUN_REPOSITORY,
  type ReportRunRepository,
} from '../../src/execution/report-run-repository.js';
import { calculateTimeSeries } from '../../src/reports/time-series.js';
import { PersistenceDataError } from '../../src/persistence/persistence.error.js';
import { PersistenceModule } from '../../src/persistence/persistence.module.js';
import { PrismaService } from '../../src/persistence/prisma.service.js';

const databaseUrl = process.env.DATABASE_URL;

if (databaseUrl === undefined) {
  throw new Error('DATABASE_URL is required for persistence integration tests');
}

describe('PrismaReportRunRepository', () => {
  const pool = new Pool({ connectionString: databaseUrl });
  let module: TestingModule;
  let repository: ReportRunRepository;
  let prisma: PrismaService;

  beforeAll(async () => {
    module = await createPersistenceContext();
    repository = module.get(REPORT_RUN_REPOSITORY);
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

  reportRunRepositoryContract('Prisma adapter', () => repository);

  it('rolls back completed when snapshot insertion fails', async () => {
    const { run: queued } = await repository.create({
      definition: reportDefinition(),
    });
    await repository.claim(queued.id);
    const result = calculateTimeSeries(
      validatedPlan('time_series'),
      recordBatch([]),
    );
    await prisma.reportSnapshot.create({
      data: {
        runId: queued.id,
        reportKind: result.kind,
        resultRows: toJson(result.rows),
        observations: toJson(result.sourceRecords),
        coverage: toJson(result.coverage),
        warnings: toJson(result.warnings),
        provenance: toJson(result.provenance),
        transportComplete: true,
        engineVersion: result.engineVersion,
      },
    });

    await expect(repository.complete(queued.id, result)).rejects.toMatchObject({
      code: 'P2002',
    });
    const state = await prisma.reportRun.findUniqueOrThrow({
      where: { id: queued.id },
      select: { status: true, finishedAt: true },
    });
    expect(state).toEqual({ status: 'RUNNING', finishedAt: null });
  });

  it('resolves concurrent idempotent creates to one run', async () => {
    const input = {
      definition: reportDefinition(),
      clientRequestId: 'concurrent-request',
      payloadHash: 'c'.repeat(64),
    } as const;
    const creations = await Promise.all(
      Array.from({ length: 5 }, () => repository.create(input)),
    );
    expect(new Set(creations.map(({ run }) => run.id)).size).toBe(1);
    expect(creations.filter(({ created }) => created)).toHaveLength(1);
    await expect(prisma.reportRun.count()).resolves.toBe(1);
  });

  it('recovers running runs when a new Nest context starts', async () => {
    const { run: queued } = await repository.create({
      definition: reportDefinition(),
    });
    await repository.claim(queued.id);

    const restarted = await createPersistenceContext();
    try {
      await expect(repository.get(queued.id)).resolves.toMatchObject({
        status: 'failed',
        error: { code: 'PROCESS_INTERRUPTED' },
      });
    } finally {
      await restarted.close();
    }
  });

  it('keeps a run available across Nest application contexts', async () => {
    const firstContext = await createPersistenceContext();
    const firstRepository = firstContext.get<ReportRunRepository>(
      REPORT_RUN_REPOSITORY,
    );
    const { run: created } = await firstRepository.create({
      definition: reportDefinition(),
    });
    await firstContext.close();

    const secondContext = await createPersistenceContext();
    try {
      const secondRepository = secondContext.get<ReportRunRepository>(
        REPORT_RUN_REPOSITORY,
      );
      await expect(secondRepository.get(created.id)).resolves.toMatchObject({
        id: created.id,
        status: 'queued',
      });
    } finally {
      await secondContext.close();
    }
  });

  it('rejects untrusted JSON read from PostgreSQL', async () => {
    const { run } = await repository.create({
      definition: reportDefinition(),
    });
    await prisma.reportRun.update({
      where: { id: run.id },
      data: { effectiveConfig: { invalid: true } },
    });

    await expect(repository.get(run.id)).rejects.toBeInstanceOf(
      PersistenceDataError,
    );
    await expect(repository.list({ limit: 10 })).rejects.toBeInstanceOf(
      PersistenceDataError,
    );
  });

  it('rejects corrupted snapshot metadata read from PostgreSQL', async () => {
    const { run } = await repository.create({
      definition: reportDefinition(),
    });
    await repository.claim(run.id);
    await repository.complete(
      run.id,
      calculateTimeSeries(validatedPlan('time_series'), recordBatch([])),
    );
    await prisma.reportSnapshot.update({
      where: { runId: run.id },
      data: { coverage: { invalid: true } },
    });

    await expect(repository.get(run.id)).rejects.toBeInstanceOf(
      PersistenceDataError,
    );
    await expect(repository.list({ limit: 10 })).rejects.toBeInstanceOf(
      PersistenceDataError,
    );
  });

  it('rejects a corrupted persisted run error', async () => {
    const { run } = await repository.create({
      definition: reportDefinition(),
    });
    await repository.claim(run.id);
    await repository.fail(run.id, {
      code: 'PROCESS_INTERRUPTED',
      message: 'Interrupted',
      retryable: true,
    });
    await prisma.reportRun.update({
      where: { id: run.id },
      data: { errorCode: 'UNKNOWN_ERROR_CODE' },
    });

    await expect(repository.get(run.id)).rejects.toBeInstanceOf(
      PersistenceDataError,
    );
    await expect(repository.list({ limit: 10 })).rejects.toBeInstanceOf(
      PersistenceDataError,
    );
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
