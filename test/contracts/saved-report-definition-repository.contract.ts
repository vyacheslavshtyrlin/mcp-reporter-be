import { randomUUID } from 'node:crypto';

import { reportDefinition } from '../helpers/report-fixtures.js';
import { SAVED_REPORT_DEFINITION_ERROR_CODE } from '../../src/reports/saved-report-definition.error.js';
import type { SavedReportDefinitionRepository } from '../../src/reports/saved-report-definition.repository.js';

export function savedReportDefinitionRepositoryContract(
  adapterName: string,
  createRepository: () =>
    SavedReportDefinitionRepository | Promise<SavedReportDefinitionRepository>,
): void {
  describe(`SavedReportDefinitionRepository contract: ${adapterName}`, () => {
    let repository: SavedReportDefinitionRepository;

    beforeEach(async () => {
      repository = await createRepository();
    });

    it('creates version one and preserves immutable historical versions', async () => {
      const created = await repository.create({
        name: 'Population',
        definition: reportDefinition(),
      });
      expect(created.created).toBe(true);
      expect(created.savedDefinition).toMatchObject({
        name: 'Population',
        currentVersion: 1,
        selectedVersion: { version: 1, schemaVersion: 1 },
      });
      expect(Object.isFrozen(created.savedDefinition)).toBe(true);

      const updated = await repository.update({
        definitionId: created.savedDefinition.id,
        expectedVersion: 1,
        definition: reportDefinition({
          period: { field: 'year', fromYear: 2021, toYear: 2022 },
        }),
      });
      expect(updated).toMatchObject({
        currentVersion: 2,
        selectedVersion: {
          version: 2,
          definition: { period: { fromYear: 2021, toYear: 2022 } },
        },
      });

      const first = await repository.get(created.savedDefinition.id, 1);
      expect(first.selectedVersion).toMatchObject({
        version: 1,
        definition: { period: { fromYear: 2020, toYear: 2022 } },
      });
      expect(first.currentVersion).toBe(2);
    });

    it('resolves idempotent create and rejects another payload', async () => {
      const input = {
        name: 'Population',
        definition: reportDefinition(),
        clientRequestId: 'definition-contract-request',
        payloadHash: 'a'.repeat(64),
      } as const;
      const first = await repository.create(input);
      const repeated = await repository.create(input);
      expect(repeated.created).toBe(false);
      expect(repeated.savedDefinition.id).toBe(first.savedDefinition.id);

      await expect(
        repository.create({ ...input, payloadHash: 'b'.repeat(64) }),
      ).rejects.toMatchObject({
        code: SAVED_REPORT_DEFINITION_ERROR_CODE.IDEMPOTENCY_CONFLICT,
      });
    });

    it('rejects stale updates and missing definitions or versions', async () => {
      const created = await repository.create({
        name: 'Population',
        definition: reportDefinition(),
      });
      await repository.update({
        definitionId: created.savedDefinition.id,
        expectedVersion: 1,
        definition: reportDefinition(),
      });

      await expect(
        repository.update({
          definitionId: created.savedDefinition.id,
          expectedVersion: 1,
          definition: reportDefinition(),
        }),
      ).rejects.toMatchObject({
        code: SAVED_REPORT_DEFINITION_ERROR_CODE.VERSION_CONFLICT,
      });
      await expect(repository.get(randomUUID())).rejects.toMatchObject({
        code: SAVED_REPORT_DEFINITION_ERROR_CODE.REPORT_DEFINITION_NOT_FOUND,
      });
      await expect(
        repository.get(created.savedDefinition.id, 99),
      ).rejects.toMatchObject({
        code: SAVED_REPORT_DEFINITION_ERROR_CODE.REPORT_DEFINITION_VERSION_NOT_FOUND,
      });
    });

    it('lists definitions with a deterministic cursor', async () => {
      await repository.create({ name: 'One', definition: reportDefinition() });
      await repository.create({ name: 'Two', definition: reportDefinition() });
      await repository.create({
        name: 'Three',
        definition: reportDefinition(),
      });

      const first = await repository.list({ limit: 2 });
      const second = await repository.list({
        cursor: first.nextCursor as string,
        limit: 2,
      });
      expect(first.items).toHaveLength(2);
      expect(second.items).toHaveLength(1);
      expect(
        new Set([...first.items, ...second.items].map(({ id }) => id)).size,
      ).toBe(3);
      expect(second.nextCursor).toBeNull();

      await expect(
        repository.list({ cursor: 'invalid', limit: 10 }),
      ).rejects.toMatchObject({
        code: SAVED_REPORT_DEFINITION_ERROR_CODE.INVALID_REPORT_DEFINITION_PAGE,
      });
      await expect(repository.list({ limit: 0 })).rejects.toMatchObject({
        code: SAVED_REPORT_DEFINITION_ERROR_CODE.INVALID_REPORT_DEFINITION_PAGE,
      });
    });
  });
}
