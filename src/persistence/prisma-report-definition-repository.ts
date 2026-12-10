import { Injectable } from '@nestjs/common';

import { Prisma } from '../generated/prisma/client.js';
import type {
  SavedReportDefinition,
  SavedReportDefinitionListPage,
  SavedReportDefinitionListRequest,
  SavedReportDefinitionVersion,
} from '../reports/saved-report-definition.models.js';
import {
  type CreateSavedReportDefinition,
  type CreateSavedReportDefinitionResult,
  invalidSavedReportDefinitionPage,
  savedReportDefinitionIdempotencyConflict,
  savedReportDefinitionNotFound,
  type SavedReportDefinitionRepository,
  savedReportDefinitionVersionConflict,
  savedReportDefinitionVersionNotFound,
  type UpdateSavedReportDefinition,
} from '../reports/saved-report-definition.repository.js';
import { PersistenceDataError } from './persistence.error.js';
import { PrismaService } from './prisma.service.js';
import { parseStoredDefinition } from './stored-report-run.schema.js';

const MAX_PAGE_SIZE = 100;

const versionSelect = {
  id: true,
  definitionId: true,
  version: true,
  schemaVersion: true,
  config: true,
  createdAt: true,
} satisfies Prisma.ReportDefinitionVersionSelect;

const definitionSelect = {
  id: true,
  name: true,
  currentVersion: true,
  createPayloadHash: true,
  createdAt: true,
  versions: {
    orderBy: { version: 'desc' as const },
    take: 1,
    select: versionSelect,
  },
} satisfies Prisma.ReportDefinitionSelect;

type DefinitionRecord = Prisma.ReportDefinitionGetPayload<{
  select: typeof definitionSelect;
}>;

type VersionRecord = Prisma.ReportDefinitionVersionGetPayload<{
  select: typeof versionSelect;
}>;

@Injectable()
export class PrismaReportDefinitionRepository implements SavedReportDefinitionRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    input: CreateSavedReportDefinition,
  ): Promise<CreateSavedReportDefinitionResult> {
    if (input.clientRequestId !== undefined) {
      const existing = await this.findByClientRequestId(input.clientRequestId);
      if (existing !== null) {
        return {
          savedDefinition: resolveIdempotent(existing, input.payloadHash),
          created: false,
        };
      }
    }

    try {
      const created = await this.prisma.$transaction(async (transaction) => {
        const root = await transaction.reportDefinition.create({
          data: {
            name: input.name,
            createClientRequestId: input.clientRequestId,
            createPayloadHash: input.payloadHash,
          },
          select: { id: true },
        });
        await transaction.reportDefinitionVersion.create({
          data: {
            definitionId: root.id,
            version: 1,
            schemaVersion: input.definition.schemaVersion,
            config: toJson(input.definition),
          },
        });
        return requireDefinition(transaction, root.id);
      });
      return { savedDefinition: toSavedDefinition(created), created: true };
    } catch (error: unknown) {
      if (
        input.clientRequestId !== undefined &&
        isUniqueConstraintError(error)
      ) {
        const existing = await this.findByClientRequestId(
          input.clientRequestId,
        );
        if (existing !== null) {
          return {
            savedDefinition: resolveIdempotent(existing, input.payloadHash),
            created: false,
          };
        }
      }
      throw error;
    }
  }

  async update(
    input: UpdateSavedReportDefinition,
  ): Promise<SavedReportDefinition> {
    return this.prisma.$transaction(async (transaction) => {
      const nextVersion = input.expectedVersion + 1;
      const update = await transaction.reportDefinition.updateMany({
        where: {
          id: input.definitionId,
          currentVersion: input.expectedVersion,
        },
        data: { currentVersion: { increment: 1 } },
      });

      if (update.count !== 1) {
        const current = await transaction.reportDefinition.findUnique({
          where: { id: input.definitionId },
          select: { currentVersion: true },
        });
        if (current === null) {
          throw savedReportDefinitionNotFound();
        }
        throw savedReportDefinitionVersionConflict();
      }

      await transaction.reportDefinitionVersion.create({
        data: {
          definitionId: input.definitionId,
          version: nextVersion,
          schemaVersion: input.definition.schemaVersion,
          config: toJson(input.definition),
        },
      });
      return toSavedDefinition(
        await requireDefinition(transaction, input.definitionId),
      );
    });
  }

  async get(
    definitionId: string,
    version?: number,
  ): Promise<SavedReportDefinition> {
    const record = await this.prisma.reportDefinition.findUnique({
      where: { id: definitionId },
      select: {
        ...definitionSelect,
        versions: {
          where: version === undefined ? undefined : { version },
          orderBy: { version: 'desc' },
          take: 1,
          select: versionSelect,
        },
      },
    });
    if (record === null) {
      throw savedReportDefinitionNotFound();
    }
    if (record.versions.length !== 1) {
      throw savedReportDefinitionVersionNotFound();
    }
    return toSavedDefinition(record, version === undefined);
  }

  async list(
    request: SavedReportDefinitionListRequest,
  ): Promise<SavedReportDefinitionListPage> {
    assertPageLimit(request.limit);
    const cursor = decodeCursor(request.cursor);
    const records = await this.prisma.reportDefinition.findMany({
      where:
        cursor === undefined
          ? undefined
          : {
              OR: [
                { createdAt: { lt: cursor.createdAt } },
                { createdAt: cursor.createdAt, id: { lt: cursor.id } },
              ],
            },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: request.limit + 1,
      select: definitionSelect,
    });
    const hasNextPage = records.length > request.limit;
    const items = records
      .slice(0, request.limit)
      .map((record) => toSavedDefinition(record));
    const last = items.at(-1);
    return immutable({
      items,
      nextCursor:
        hasNextPage && last !== undefined
          ? encodeCursor(last.createdAt, last.id)
          : null,
    });
  }

  private findByClientRequestId(
    clientRequestId: string,
  ): Promise<DefinitionRecord | null> {
    return this.prisma.reportDefinition.findUnique({
      where: { createClientRequestId: clientRequestId },
      select: definitionSelect,
    });
  }
}

interface DefinitionReader {
  readonly reportDefinition: {
    findUnique(args: {
      readonly where: { readonly id: string };
      readonly select: typeof definitionSelect;
    }): Promise<DefinitionRecord | null>;
  };
}

async function requireDefinition(
  reader: DefinitionReader,
  definitionId: string,
): Promise<DefinitionRecord> {
  const record = await reader.reportDefinition.findUnique({
    where: { id: definitionId },
    select: definitionSelect,
  });
  if (record === null) {
    throw savedReportDefinitionNotFound();
  }
  return record;
}

function resolveIdempotent(
  record: DefinitionRecord,
  payloadHash: string,
): SavedReportDefinition {
  if (record.createPayloadHash !== payloadHash) {
    throw savedReportDefinitionIdempotencyConflict();
  }
  return toSavedDefinition(record);
}

function toSavedDefinition(
  record: DefinitionRecord,
  expectCurrentVersion = true,
): SavedReportDefinition {
  if (record.name.trim().length === 0) {
    throw new PersistenceDataError(
      'Stored report definition name is invalid',
      undefined,
    );
  }
  if (!Number.isInteger(record.currentVersion) || record.currentVersion < 1) {
    throw new PersistenceDataError(
      'Stored report definition current version is invalid',
      undefined,
    );
  }
  const selected = record.versions[0];
  if (selected === undefined) {
    throw new PersistenceDataError(
      'Stored report definition has no selected version',
      undefined,
    );
  }
  if (expectCurrentVersion && selected.version !== record.currentVersion) {
    throw new PersistenceDataError(
      'Stored report definition current version is inconsistent',
      undefined,
    );
  }
  return immutable({
    id: record.id,
    name: record.name,
    currentVersion: record.currentVersion,
    createdAt: record.createdAt.toISOString(),
    selectedVersion: toSavedVersion(selected, record.id),
  });
}

function toSavedVersion(
  record: VersionRecord,
  definitionId: string,
): SavedReportDefinitionVersion {
  const definition = parseStoredDefinition(record.config);
  if (
    record.definitionId !== definitionId ||
    !Number.isInteger(record.version) ||
    record.version < 1 ||
    !Number.isInteger(record.schemaVersion) ||
    record.schemaVersion < 1 ||
    definition.schemaVersion !== record.schemaVersion
  ) {
    throw new PersistenceDataError(
      'Stored report definition version is inconsistent',
      undefined,
    );
  }
  return {
    id: record.id,
    definitionId: record.definitionId,
    version: record.version,
    schemaVersion: record.schemaVersion,
    definition,
    createdAt: record.createdAt.toISOString(),
  };
}

function toJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

function assertPageLimit(limit: number): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
    throw invalidSavedReportDefinitionPage(
      `Page limit must be between 1 and ${MAX_PAGE_SIZE}`,
    );
  }
}

function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(
    JSON.stringify({ version: 1, kind: 'definition-list', createdAt, id }),
  ).toString('base64url');
}

function decodeCursor(
  cursor: string | undefined,
): { readonly createdAt: Date; readonly id: string } | undefined {
  if (cursor === undefined) {
    return undefined;
  }
  try {
    const decoded = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    if (
      decoded.version !== 1 ||
      decoded.kind !== 'definition-list' ||
      typeof decoded.createdAt !== 'string' ||
      Number.isNaN(Date.parse(decoded.createdAt)) ||
      typeof decoded.id !== 'string'
    ) {
      throw new Error('Invalid cursor payload');
    }
    return { createdAt: new Date(decoded.createdAt), id: decoded.id };
  } catch (cause: unknown) {
    throw invalidSavedReportDefinitionPage(
      'Saved report definition cursor is invalid',
      cause,
    );
  }
}

function immutable<T>(value: T): T {
  return deepFreeze(structuredClone(value));
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  for (const child of Object.values(value)) {
    deepFreeze(child);
  }
  return value;
}
