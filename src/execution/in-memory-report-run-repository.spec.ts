import { reportDefinition } from '../../test/helpers/report-fixtures.js';
import { reportRunRepositoryContract } from '../../test/contracts/report-run-repository.contract.js';
import { EXECUTION_ERROR_CODE } from './execution.error.js';
import { InMemoryReportRunRepository } from './in-memory-report-run-repository.js';

describe('InMemoryReportRunRepository', () => {
  reportRunRepositoryContract(
    'in-memory adapter',
    () => new InMemoryReportRunRepository(),
  );

  const capacity = 100;

  it('evicts the oldest terminal run when capacity is reached', async () => {
    const repository = new InMemoryReportRunRepository();
    const { run: first } = await repository.create({
      definition: reportDefinition(),
    });
    await repository.claim(first.id);
    await repository.fail(first.id, {
      code: EXECUTION_ERROR_CODE.REPORT_EXECUTION_FAILED,
      message: 'Failed for retention test',
      retryable: false,
    });

    for (let index = 1; index < capacity; index += 1) {
      const { run } = await repository.create({
        definition: reportDefinition(),
      });
      await repository.claim(run.id);
      await repository.fail(run.id, {
        code: EXECUTION_ERROR_CODE.REPORT_EXECUTION_FAILED,
        message: 'Failed for retention test',
        retryable: false,
      });
    }

    const { run: newest } = await repository.create({
      definition: reportDefinition(),
    });

    await expect(repository.get(first.id)).rejects.toMatchObject({
      code: EXECUTION_ERROR_CODE.REPORT_RUN_NOT_FOUND,
    });
    await expect(repository.get(newest.id)).resolves.toMatchObject({
      status: 'queued',
    });
  });

  it('rejects a new run when active runs occupy the entire capacity', async () => {
    const repository = new InMemoryReportRunRepository();

    for (let index = 0; index < capacity; index += 1) {
      await repository.create({ definition: reportDefinition() });
    }

    await expect(
      repository.create({ definition: reportDefinition() }),
    ).rejects.toMatchObject({
      code: EXECUTION_ERROR_CODE.REPORT_RUN_CAPACITY_EXCEEDED,
      retryable: true,
    });
  });
});
