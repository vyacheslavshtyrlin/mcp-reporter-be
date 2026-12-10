import { z } from 'zod';

const postgresUrlSchema = z
  .string()
  .min(1)
  .superRefine((value, context) => {
    try {
      const url = new URL(value);

      if (
        (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') ||
        url.hostname.length === 0 ||
        url.pathname.length <= 1
      ) {
        throw new Error('Unsupported PostgreSQL URL');
      }
    } catch {
      context.addIssue({
        code: 'custom',
        message: 'DATABASE_URL must be a valid PostgreSQL connection URL',
      });
    }
  });

const environmentSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  DATABASE_URL: postgresUrlSchema,
});

export type EnvironmentVariables = z.infer<typeof environmentSchema>;

export function validateEnvironment(
  configuration: Record<string, unknown>,
): EnvironmentVariables {
  return environmentSchema.parse(configuration);
}
