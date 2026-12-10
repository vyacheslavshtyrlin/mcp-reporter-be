import {
  recordBatch,
  reportDefinition,
  validatedPlan,
} from '../helpers/report-fixtures.js';
import { calculateTimeSeries } from '../../src/reports/time-series.js';
import { EXECUTION_ERROR_CODE } from '../../src/execution/execution.error.js';
import type { ReportRunRepository } from '../../src/execution/report-run-repository.js';

export function reportRunRepositoryContract(
  adapterName: string,
  createRepository: () => ReportRunRepository | Promise<ReportRunRepository>,
): void {
  describe(`ReportRunRepository contract: ${adapterName}`, () => {
    let repository: ReportRunRepository;

    beforeEach(async () => {
      repository = await createRepository();
    });

    it('enforces queued to running to completed and paginates rows', async () => {
      const { run: queued } = await repository.create({
        definition: reportDefinition(),
      });
      const [firstClaim, secondClaim] = await Promise.allSettled([
        repository.claim(queued.id),
        repository.claim(queued.id),
      ]);
      expect([firstClaim.status, secondClaim.status].sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);

      const result = calculateTimeSeries(
        validatedPlan('time_series'),
        recordBatch([]),
      );
      const completed = await repository.complete(queued.id, result);
      expect(completed.status).toBe('completed');
      expect(Object.isFrozen(completed.result)).toBe(true);

      const firstPage = await repository.getPage(queued.id, { limit: 1 });
      expect(firstPage.rows).toHaveLength(1);
      expect(firstPage.run).not.toHaveProperty('result.rows');
      expect(firstPage.nextCursor).toEqual(expect.any(String));

      const secondPage = await repository.getPage(queued.id, {
        cursor: firstPage.nextCursor as string,
        limit: 100,
      });
      expect(secondPage.nextCursor).toBeNull();
      await expect(repository.claim(queued.id)).rejects.toMatchObject({
        code: EXECUTION_ERROR_CODE.INVALID_REPORT_RUN_TRANSITION,
      });
    });

    it('stores a failed run and rejects invalid pages', async () => {
      const { run: queued } = await repository.create({
        definition: reportDefinition(),
      });
      await repository.claim(queued.id);
      const failed = await repository.fail(queued.id, {
        code: EXECUTION_ERROR_CODE.REPORT_EXECUTION_FAILED,
        message: 'Contract failure',
        retryable: false,
      });
      expect(failed).toMatchObject({
        status: 'failed',
        error: { code: EXECUTION_ERROR_CODE.REPORT_EXECUTION_FAILED },
      });
      await expect(
        repository.getPage(queued.id, { cursor: 'invalid', limit: 10 }),
      ).rejects.toMatchObject({
        code: EXECUTION_ERROR_CODE.INVALID_REPORT_RUN_PAGE,
      });
      await expect(
        repository.getPage(queued.id, { limit: 0 }),
      ).rejects.toMatchObject({
        code: EXECUTION_ERROR_CODE.INVALID_REPORT_RUN_PAGE,
      });
    });

    it('returns the same run for an idempotent retry and rejects another payload', async () => {
      const first = await repository.create({
        definition: reportDefinition(),
        clientRequestId: 'contract-request',
        payloadHash: 'a'.repeat(64),
      });
      const repeated = await repository.create({
        definition: reportDefinition(),
        clientRequestId: 'contract-request',
        payloadHash: 'a'.repeat(64),
      });
      expect(first.created).toBe(true);
      expect(repeated.created).toBe(false);
      expect(repeated.run.id).toBe(first.run.id);

      await expect(
        repository.create({
          definition: reportDefinition(),
          clientRequestId: 'contract-request',
          payloadHash: 'b'.repeat(64),
        }),
      ).rejects.toMatchObject({
        code: EXECUTION_ERROR_CODE.IDEMPOTENCY_CONFLICT,
      });
    });

    it('lists runs with a deterministic cursor', async () => {
      await repository.create({ definition: reportDefinition() });
      await repository.create({ definition: reportDefinition() });
      await repository.create({ definition: reportDefinition() });

      const first = await repository.list({ limit: 2 });
      expect(first.items).toHaveLength(2);
      expect(first.nextCursor).toEqual(expect.any(String));
      const second = await repository.list({
        cursor: first.nextCursor as string,
        limit: 2,
      });
      expect(second.items).toHaveLength(1);
      expect(second.nextCursor).toBeNull();
      expect(
        new Set([...first.items, ...second.items].map((run) => run.id)).size,
      ).toBe(3);
    });

    it('recovers interrupted running executions', async () => {
      const { run: queued } = await repository.create({
        definition: reportDefinition(),
      });
      await repository.claim(queued.id);
      await expect(repository.recoverInterrupted()).resolves.toBe(1);
      await expect(repository.get(queued.id)).resolves.toMatchObject({
        status: 'failed',
        error: {
          code: EXECUTION_ERROR_CODE.PROCESS_INTERRUPTED,
          retryable: true,
        },
      });
    });
  });
}
