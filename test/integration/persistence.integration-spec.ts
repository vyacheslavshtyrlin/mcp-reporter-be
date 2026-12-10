import { randomUUID } from 'node:crypto';

import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';

import { validateEnvironment } from '../../src/config/environment.js';
import { PersistenceInitializationError } from '../../src/persistence/persistence.error.js';
import { PersistenceModule } from '../../src/persistence/persistence.module.js';
import { PrismaService } from '../../src/persistence/prisma.service.js';

const databaseUrl = process.env.DATABASE_URL;

if (databaseUrl === undefined) {
  throw new Error('DATABASE_URL is required for persistence integration tests');
}

describe('PostgreSQL persistence foundation', () => {
  const pool = new Pool({ connectionString: databaseUrl });

  beforeEach(async () => {
    await pool.query(
      'TRUNCATE report_snapshots, report_runs, report_definition_versions, report_definitions CASCADE',
    );
  });

  afterAll(async () => {
    await pool.end();
  });

  it('creates the approved tables', async () => {
    const result = await pool.query<{ table_name: string }>(`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name IN (
          'report_definitions',
          'report_definition_versions',
          'report_runs',
          'report_snapshots'
        )
      ORDER BY table_name
    `);

    expect(result.rows.map((row) => row.table_name)).toEqual([
      'report_definition_versions',
      'report_definitions',
      'report_runs',
      'report_snapshots',
    ]);
  });

  it('enforces positive versions and idempotency pairs', async () => {
    const definitionId = randomUUID();

    await pool.query(
      'INSERT INTO report_definitions (id, name) VALUES ($1, $2)',
      [definitionId, 'Population'],
    );

    await expect(
      pool.query(
        `INSERT INTO report_definition_versions
          (id, definition_id, version, schema_version, config)
         VALUES ($1, $2, 0, 1, '{}'::jsonb)`,
        [randomUUID(), definitionId],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      pool.query(
        `INSERT INTO report_runs
          (id, effective_config, client_request_id)
         VALUES ($1, '{}'::jsonb, $2)`,
        [randomUUID(), 'request-1'],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('enforces run state timestamps and errors', async () => {
    await expect(
      pool.query(
        `INSERT INTO report_runs
          (id, effective_config, status, started_at, finished_at)
         VALUES ($1, '{}'::jsonb, 'completed', NOW(), NULL)`,
        [randomUUID()],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      pool.query(
        `INSERT INTO report_runs
          (id, effective_config, status, started_at, finished_at)
         VALUES ($1, '{}'::jsonb, 'completed', NOW(), NOW() - INTERVAL '1 second')`,
        [randomUUID()],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('allows only one complete snapshot per run', async () => {
    const runId = randomUUID();

    await pool.query(
      `INSERT INTO report_runs
        (id, effective_config, status, started_at, finished_at)
       VALUES ($1, '{}'::jsonb, 'completed', NOW(), NOW())`,
      [runId],
    );

    const insertSnapshot = () =>
      pool.query(
        `INSERT INTO report_snapshots
          (run_id, report_kind, result_rows, observations, coverage, warnings, provenance, transport_complete, engine_version)
         VALUES ($1, 'time_series', '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, TRUE, '1')`,
        [runId],
      );

    await insertSnapshot();
    await expect(insertSnapshot()).rejects.toMatchObject({ code: '23505' });
  });

  it('connects during Nest initialization and disconnects on close', async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          ignoreEnvFile: true,
          isGlobal: true,
          validate: validateEnvironment,
        }),
        PersistenceModule,
      ],
    }).compile();

    await module.init();
    const prisma = module.get(PrismaService);
    await expect(prisma.$queryRaw`SELECT 1`).resolves.toBeDefined();
    await module.close();

    const result = await pool.query<{ connection_count: number }>(`
      SELECT COUNT(*)::int AS connection_count
      FROM pg_stat_activity
      WHERE application_name = 'mcp-reporter-be'
    `);

    expect(result.rows[0]?.connection_count).toBe(0);
  });

  it('fails startup with a safe typed error when PostgreSQL is unavailable', async () => {
    const unavailableDatabaseUrl =
      'postgresql://test:do-not-log-this@127.0.0.1:1/unavailable';
    const module = await Test.createTestingModule({
      providers: [
        PrismaService,
        {
          provide: ConfigService,
          useValue: {
            get: () => unavailableDatabaseUrl,
          },
        },
      ],
    }).compile();

    let startupError: unknown;

    try {
      await module.init();
    } catch (error: unknown) {
      startupError = error;
    }

    expect(startupError).toBeInstanceOf(PersistenceInitializationError);
    expect(startupError).toMatchObject({
      message: 'Persistence initialization failed',
    });
    expect((startupError as Error).message).not.toContain('do-not-log-this');
    await module.close().catch(() => undefined);
  });
});
