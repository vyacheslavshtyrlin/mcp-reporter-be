import { createHash } from 'node:crypto';

import type { ReportDefinitionInput } from './report.models.js';

export function createSavedReportDefinitionPayloadHash(
  name: string,
  definition: ReportDefinitionInput,
): string {
  return createHash('sha256')
    .update(JSON.stringify(canonicalize({ name, definition })))
    .digest('hex');
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value)
      .filter(([, child]) => child !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => [key, canonicalize(child)]),
  );
}
