import { validateEnvironment } from './environment.js';

describe('validateEnvironment', () => {
  const databaseUrl =
    'postgresql://mcp_reporter:test@127.0.0.1:5432/mcp_reporter_test';

  it('returns safe local defaults', () => {
    expect(validateEnvironment({ DATABASE_URL: databaseUrl })).toEqual({
      NODE_ENV: 'development',
      HOST: '127.0.0.1',
      PORT: 3000,
      DATABASE_URL: databaseUrl,
    });
  });

  it('coerces a valid string port', () => {
    expect(
      validateEnvironment({ DATABASE_URL: databaseUrl, PORT: '4100' }).PORT,
    ).toBe(4100);
  });

  it('rejects a port outside the TCP range', () => {
    expect(() =>
      validateEnvironment({ DATABASE_URL: databaseUrl, PORT: '70000' }),
    ).toThrow();
  });

  it('requires an explicit database URL', () => {
    expect(() => validateEnvironment({})).toThrow();
  });

  it.each([
    'https://example.com/database',
    'postgresql://localhost',
    'invalid',
  ])('rejects an invalid database URL: %s', (DATABASE_URL) => {
    expect(() => validateEnvironment({ DATABASE_URL })).toThrow();
  });

  it('accepts the postgres protocol alias', () => {
    expect(
      validateEnvironment({
        DATABASE_URL: 'postgres://user:password@localhost:5432/database',
      }).DATABASE_URL,
    ).toBe('postgres://user:password@localhost:5432/database');
  });
});
