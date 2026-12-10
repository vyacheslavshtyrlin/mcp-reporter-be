import {
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';

import { PrismaClient } from '../generated/prisma/client.js';
import type { EnvironmentVariables } from '../config/environment.js';
import { PersistenceInitializationError } from './persistence.error.js';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  constructor(config: ConfigService<EnvironmentVariables, true>) {
    const connectionString = config.get('DATABASE_URL', { infer: true });
    const adapter = new PrismaPg({
      application_name: 'mcp-reporter-be',
      connectionString,
      connectionTimeoutMillis: 5_000,
    });

    super({ adapter });
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.$connect();
      await this.$queryRaw`SELECT 1`;
    } catch (cause: unknown) {
      await this.$disconnect().catch(() => undefined);
      throw new PersistenceInitializationError(cause);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
