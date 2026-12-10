export const SAVED_REPORT_DEFINITION_ERROR_CODE = {
  REPORT_DEFINITION_NOT_FOUND: 'REPORT_DEFINITION_NOT_FOUND',
  REPORT_DEFINITION_VERSION_NOT_FOUND: 'REPORT_DEFINITION_VERSION_NOT_FOUND',
  VERSION_CONFLICT: 'VERSION_CONFLICT',
  IDEMPOTENCY_CONFLICT: 'IDEMPOTENCY_CONFLICT',
  INVALID_REPORT_DEFINITION_PAGE: 'INVALID_REPORT_DEFINITION_PAGE',
} as const;

export type SavedReportDefinitionErrorCode =
  (typeof SAVED_REPORT_DEFINITION_ERROR_CODE)[keyof typeof SAVED_REPORT_DEFINITION_ERROR_CODE];

export class SavedReportDefinitionError extends Error {
  readonly code: SavedReportDefinitionErrorCode;

  constructor(
    code: SavedReportDefinitionErrorCode,
    message: string,
    options: ErrorOptions = {},
  ) {
    super(message, options);
    this.name = 'SavedReportDefinitionError';
    this.code = code;
  }
}
