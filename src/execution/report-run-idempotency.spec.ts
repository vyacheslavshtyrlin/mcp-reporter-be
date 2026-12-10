import { reportDefinition } from '../../test/helpers/report-fixtures.js';
import { createReportPayloadHash } from './report-run-idempotency.js';

describe('createReportPayloadHash', () => {
  it('is stable across object key order', () => {
    const definition = reportDefinition();
    const reordered = {
      missingPolicy: definition.missingPolicy,
      period: definition.period,
      measures: definition.measures,
      groupBy: definition.groupBy,
      filters: definition.filters,
      kind: definition.kind,
      schemaVersion: definition.schemaVersion,
      datasetId: definition.datasetId,
      sourceId: definition.sourceId,
    };

    expect(createReportPayloadHash(reordered)).toBe(
      createReportPayloadHash(definition),
    );
  });

  it('changes when a semantic field changes', () => {
    expect(
      createReportPayloadHash(reportDefinition({ kind: 'period_change' })),
    ).not.toBe(createReportPayloadHash(reportDefinition()));
  });

  it('distinguishes immutable saved-definition versions', () => {
    const definition = reportDefinition();

    expect(createReportPayloadHash(definition, 'version-1')).not.toBe(
      createReportPayloadHash(definition, 'version-2'),
    );
  });
});
