export class PersistenceInitializationError extends Error {
  constructor(cause: unknown) {
    super('Persistence initialization failed', { cause });
    this.name = 'PersistenceInitializationError';
  }
}

export class PersistenceDataError extends Error {
  constructor(message: string, cause: unknown) {
    super(message, { cause });
    this.name = 'PersistenceDataError';
  }
}
