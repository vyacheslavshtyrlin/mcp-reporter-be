import type { DataSourceAdapter } from '../sources/contracts/index.js';
import { SOURCE_ERROR_CODE } from '../sources/contracts/index.js';
import { SourceRegistry } from '../sources/source-registry.js';
import {
  REPORT_TEST_SCHEMA,
  reportDefinition,
} from '../../test/helpers/report-fixtures.js';
import { ReportDefinitionService } from './report-definition.service.js';
import type { SavedReportDefinition } from './saved-report-definition.models.js';
import type { SavedReportDefinitionRepository } from './saved-report-definition.repository.js';
import { SavedReportDefinitionService } from './saved-report-definition.service.js';

describe('SavedReportDefinitionService', () => {
  const stored = savedDefinition();

  it('validates a create against the current dataset schema', async () => {
    const repository = fakeRepository({
      create: vi.fn().mockResolvedValue({
        savedDefinition: stored,
        created: true,
      }),
    });
    const adapter = fakeAdapter();
    const service = createService(repository, adapter);

    await expect(
      service.save({
        name: 'Population',
        definition: reportDefinition(),
        clientRequestId: 'save-request',
      }),
    ).resolves.toBe(stored);
    expect(adapter.describeDataset).toHaveBeenCalledWith('climate', undefined);
    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Population',
        clientRequestId: 'save-request',
        payloadHash: expect.stringMatching(/^[a-f\d]{64}$/),
      }),
    );
  });

  it('resolves a saved version with only the period overridden', async () => {
    const repository = fakeRepository({
      get: vi.fn().mockResolvedValue(stored),
    });
    const service = createService(repository, fakeAdapter());

    const resolved = await service.resolveForRun(stored.id, {
      field: 'year',
      fromYear: 2021,
      toYear: 2022,
    });
    expect(resolved.definitionVersionId).toBe(stored.selectedVersion.id);
    expect(resolved.definition).toEqual({
      ...stored.selectedVersion.definition,
      period: { field: 'year', fromYear: 2021, toYear: 2022 },
    });
  });

  it('rejects a saved definition that no longer matches the current schema', async () => {
    const repository = fakeRepository({
      get: vi.fn().mockResolvedValue(stored),
    });
    const service = createService(
      repository,
      fakeAdapter({
        describeDataset: vi
          .fn()
          .mockResolvedValue({ ...REPORT_TEST_SCHEMA, version: 2 }),
      }),
    );

    await expect(
      service.resolveForRun(
        stored.id,
        stored.selectedVersion.definition.period,
      ),
    ).rejects.toMatchObject({
      code: SOURCE_ERROR_CODE.SCHEMA_VERSION_MISMATCH,
    });
  });
});

function createService(
  repository: SavedReportDefinitionRepository,
  adapter: DataSourceAdapter,
): SavedReportDefinitionService {
  return new SavedReportDefinitionService(
    repository,
    new SourceRegistry([adapter]),
    new ReportDefinitionService(),
  );
}

function fakeRepository(
  overrides: Partial<SavedReportDefinitionRepository> = {},
): SavedReportDefinitionRepository {
  return {
    create: vi.fn(),
    update: vi.fn(),
    get: vi.fn(),
    list: vi.fn(),
    ...overrides,
  };
}

function fakeAdapter(
  overrides: Partial<DataSourceAdapter> = {},
): DataSourceAdapter {
  return {
    sourceId: 'fixture',
    listDatasets: vi.fn(),
    describeDataset: vi.fn().mockResolvedValue(REPORT_TEST_SCHEMA),
    listDimensionValues: vi.fn(),
    listMeasures: vi.fn(),
    fetchRecords: vi.fn(),
    ...overrides,
  };
}

function savedDefinition(): SavedReportDefinition {
  const definition = reportDefinition();
  return {
    id: 'definition-id',
    name: 'Population',
    currentVersion: 1,
    createdAt: '2026-10-26T12:00:00.000Z',
    selectedVersion: {
      id: 'definition-version-id',
      definitionId: 'definition-id',
      version: 1,
      schemaVersion: 1,
      definition,
      createdAt: '2026-10-26T12:00:00.000Z',
    },
  };
}
