import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export type PersistenceVerificationMode = 'integration' | 'e2e';

const composeFile = 'compose.integration.yaml';
const composeProject = `mcp-reporter-integration-${process.pid}-${randomUUID().slice(0, 8)}`;

const migrationChecks = [
  'prisma:generate',
  'db:migrate:deploy',
  'db:migrate:deploy',
  'db:migrate:status',
  'db:migrate:diff',
] as const;

export function parsePersistenceVerificationMode(
  args: readonly string[],
): PersistenceVerificationMode {
  if (args.length !== 1 || (args[0] !== 'integration' && args[0] !== 'e2e')) {
    throw new Error(
      'Usage: tsx harness/verify-persistence.ts <integration|e2e>',
    );
  }

  return args[0];
}

export function getPersistenceVerificationPlan(
  mode: PersistenceVerificationMode,
): readonly string[] {
  return [
    ...migrationChecks,
    mode === 'integration' ? 'test:integration:run' : 'test:e2e:run',
  ];
}

function runCommand(
  command: string,
  args: readonly string[],
  environment: NodeJS.ProcessEnv,
): number {
  const result = spawnSync(command, args, {
    cwd: process.cwd(),
    env: environment,
    stdio: 'inherit',
    windowsHide: true,
  });

  if (result.error !== undefined) {
    console.error(`[persistence] Failed to start ${command}:`, result.error);
    return 1;
  }

  return result.status ?? 1;
}

function readPublishedPort(
  composeArgs: readonly string[],
  environment: NodeJS.ProcessEnv,
): number | undefined {
  const result = spawnSync(
    'docker',
    [...composeArgs, 'port', 'postgres-test', '5432'],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: environment,
      windowsHide: true,
    },
  );

  if (result.error !== undefined || result.status !== 0) {
    console.error(
      '[persistence] Failed to discover the PostgreSQL test port.',
      result.error ?? result.stderr,
    );
    return undefined;
  }

  const match = /:(\d+)\s*$/.exec(result.stdout);
  const port = match === null ? Number.NaN : Number(match[1]);

  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    console.error(
      `[persistence] Docker returned an invalid PostgreSQL port: ${result.stdout.trim()}`,
    );
    return undefined;
  }

  return port;
}

function runNpmScript(
  scriptName: string,
  environment: NodeJS.ProcessEnv,
): number {
  const npmCliPath = process.env.npm_execpath;

  if (npmCliPath === undefined || npmCliPath.length === 0) {
    console.error(
      '[persistence] npm_execpath is unavailable. Run through an npm script.',
    );
    return 1;
  }

  return runCommand(
    process.execPath,
    [npmCliPath, 'run', scriptName],
    environment,
  );
}

export function runPersistenceVerification(
  mode: PersistenceVerificationMode,
): number {
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'test',
  };
  const composeArgs = [
    'compose',
    '--project-name',
    composeProject,
    '--file',
    composeFile,
  ] as const;

  if (
    runCommand(
      'docker',
      ['info', '--format', '{{.ServerVersion}}'],
      environment,
    ) !== 0
  ) {
    console.error(
      '[persistence] Docker daemon is unavailable; integration verification cannot run.',
    );
    return 1;
  }

  let exitCode = 0;

  try {
    exitCode = runCommand(
      'docker',
      [...composeArgs, 'up', '--detach', '--wait'],
      environment,
    );

    if (exitCode === 0) {
      const publishedPort = readPublishedPort(composeArgs, environment);

      if (publishedPort === undefined) {
        exitCode = 1;
      } else {
        environment.DATABASE_URL = `postgresql://mcp_reporter_test:mcp_reporter_test@127.0.0.1:${publishedPort}/mcp_reporter_test`;
      }
    }

    if (exitCode === 0) {
      for (const scriptName of getPersistenceVerificationPlan(mode)) {
        console.log(`\n[persistence] npm run ${scriptName}`);
        exitCode = runNpmScript(scriptName, environment);

        if (exitCode !== 0) {
          break;
        }
      }
    }
  } finally {
    const cleanupCode = runCommand(
      'docker',
      [...composeArgs, 'down', '--remove-orphans'],
      environment,
    );

    if (exitCode === 0 && cleanupCode !== 0) {
      exitCode = cleanupCode;
    }
  }

  return exitCode;
}

function main(): number {
  try {
    return runPersistenceVerification(
      parsePersistenceVerificationMode(process.argv.slice(2)),
    );
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
}

const entryPoint = process.argv[1];

if (
  entryPoint !== undefined &&
  import.meta.url === pathToFileURL(entryPoint).href
) {
  process.exitCode = main();
}
