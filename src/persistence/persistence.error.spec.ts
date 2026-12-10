import { PersistenceInitializationError } from './persistence.error.js';

describe('PersistenceInitializationError', () => {
  it('keeps the cause without exposing it in the public message', () => {
    const cause = new Error('postgresql://user:secret@localhost/database');
    const error = new PersistenceInitializationError(cause);

    expect(error.message).toBe('Persistence initialization failed');
    expect(error.cause).toBe(cause);
    expect(error.message).not.toContain('secret');
  });
});
