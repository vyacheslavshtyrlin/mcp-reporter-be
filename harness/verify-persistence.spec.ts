import {
  getPersistenceVerificationPlan,
  parsePersistenceVerificationMode,
} from './verify-persistence.js';

describe('persistence verification harness', () => {
  it('runs migrations twice before integration tests', () => {
    expect(getPersistenceVerificationPlan('integration')).toEqual([
      'prisma:generate',
      'db:migrate:deploy',
      'db:migrate:deploy',
      'db:migrate:status',
      'db:migrate:diff',
      'test:integration:run',
    ]);
  });

  it('selects the e2e suite without changing migration checks', () => {
    expect(getPersistenceVerificationPlan('e2e')).toEqual([
      'prisma:generate',
      'db:migrate:deploy',
      'db:migrate:deploy',
      'db:migrate:status',
      'db:migrate:diff',
      'test:e2e:run',
    ]);
  });

  it.each(['integration', 'e2e'] as const)('parses %s mode', (mode) => {
    expect(parsePersistenceVerificationMode([mode])).toBe(mode);
  });

  it.each([
    { args: [] },
    { args: ['unknown'] },
    { args: ['integration', 'e2e'] },
  ])('rejects invalid arguments: $args', ({ args }) => {
    expect(() => parsePersistenceVerificationMode(args)).toThrow(
      'Usage: tsx harness/verify-persistence.ts <integration|e2e>',
    );
  });
});
