import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { Injectable, Logger } from '@nestjs/common';

import { checkCliStarts } from '#src/adapters/run-cli.js';
import { messageOf } from '#src/common/message-of.js';
import { VerdictConfig, type RoleConfig } from '#src/config/verdict-config.dto.js';
import { PrismaService } from '#src/prisma/prisma.service.js';

type CheckResult = 'ok' | 'failed';
type Engine = RoleConfig['engine'];
type CliResults = Partial<Record<Engine, CheckResult>>;

interface ClaudeAuthHealth {
  status: 'ok' | 'expiring_soon' | 'missing' | 'expired';
  expiresAt?: string;
  daysLeft?: number;
}

interface AgyAuthHealth {
  status: 'ok' | 'missing';
}

interface AuthReport {
  claude?: ClaudeAuthHealth;
  agy?: AgyAuthHealth;
}

export interface HealthReport {
  /** 'ok' only when every check passes and no configured engine auth is missing or expired. */
  status: CheckResult;
  checks: { database: CheckResult } & CliResults;
  auth: AuthReport;
}

const cliResultsLifetimeInMilliseconds = 60_000;
const databaseTimeoutInMilliseconds = 5000;
const millisecondsPerDay = 86_400_000;
const claudeAuthWarnDays = 5;

const readJsonFile = async (filePath: string): Promise<Record<string, unknown> | undefined> => {
  try {
    const parsed: unknown = JSON.parse(await readFile(filePath, 'utf8'));

    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
};

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const checkClaudeAuth = async (): Promise<ClaudeAuthHealth> => {
  if (
    isNonEmptyString(process.env.ANTHROPIC_API_KEY) ||
    isNonEmptyString(process.env.CLAUDE_CODE_OAUTH_TOKEN)
  ) {
    return { status: 'ok' };
  }

  const home = process.env.HOME;
  if (!home) {
    return { status: 'missing' };
  }

  const credentials = await readJsonFile(join(home, '.claude', '.credentials.json'));
  const oauth = credentials?.claudeAiOauth as Record<string, unknown> | undefined;

  if (!oauth || !isNonEmptyString(oauth.refreshToken)) {
    return { status: 'missing' };
  }

  const expiresAtMs = oauth.refreshTokenExpiresAt;
  if (typeof expiresAtMs !== 'number' || !Number.isFinite(expiresAtMs)) {
    return { status: 'ok' };
  }

  const remainingMs = expiresAtMs - Date.now();
  const expiresAt = new Date(expiresAtMs).toISOString();

  if (remainingMs <= 0) {
    return { status: 'expired', expiresAt, daysLeft: 0 };
  }

  const daysLeft = Math.floor(remainingMs / millisecondsPerDay);

  return {
    status: remainingMs <= claudeAuthWarnDays * millisecondsPerDay ? 'expiring_soon' : 'ok',
    expiresAt,
    daysLeft,
  };
};

const checkAgyAuth = async (): Promise<AgyAuthHealth> => {
  if (isNonEmptyString(process.env.GEMINI_API_KEY)) {
    return { status: 'ok' };
  }

  const home = process.env.HOME;
  if (!home) {
    return { status: 'missing' };
  }

  const data = await readJsonFile(
    join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token-unified')
  );
  const token = data?.token as Record<string, unknown> | undefined;

  return token && isNonEmptyString(token.refresh_token) ? { status: 'ok' } : { status: 'missing' };
};

const isAuthHealthy = (auth: AuthReport): boolean => {
  const claudeOk =
    auth.claude === undefined ||
    auth.claude.status === 'ok' ||
    auth.claude.status === 'expiring_soon';
  const agyOk = auth.agy === undefined || auth.agy.status === 'ok';

  return claudeOk && agyOk;
};

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);
  private cliCheck?: { startedAt: number; results: Promise<CliResults> };
  private lastLoggedClaudeStatus?: ClaudeAuthHealth['status'];

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: VerdictConfig
  ) {}

  async check(): Promise<HealthReport> {
    const engines = this.configuredEngines();
    const [database, clis, auth] = await Promise.all([
      this.checkDatabase(),
      this.rememberedClis(engines),
      this.checkAuth(engines),
    ]);
    const checks = { database, ...clis };
    const isHealthy =
      Object.values(checks).every((result) => result === 'ok') && isAuthHealthy(auth);

    return { status: isHealthy ? 'ok' : 'failed', checks, auth };
  }

  private configuredEngines(): Set<Engine> {
    const { prosecutor, attorney, judge } = this.config.roles;

    return new Set([prosecutor, attorney, judge].map((role) => role.engine));
  }

  private rememberedClis(engines: Set<Engine>): Promise<CliResults> {
    if (
      !this.cliCheck ||
      Date.now() - this.cliCheck.startedAt >= cliResultsLifetimeInMilliseconds
    ) {
      this.cliCheck = { startedAt: Date.now(), results: this.checkClis(engines) };
    }

    return this.cliCheck.results;
  }

  private async checkAuth(engines: Set<Engine>): Promise<AuthReport> {
    const auth: AuthReport = {};

    if (engines.has('claude')) {
      auth.claude = await checkClaudeAuth();
      this.logClaudeAuthChange(auth.claude);
    }

    if (engines.has('agy')) {
      auth.agy = await checkAgyAuth();
    }

    return auth;
  }

  private logClaudeAuthChange(claude: ClaudeAuthHealth): void {
    if (claude.status === this.lastLoggedClaudeStatus) {
      return;
    }
    this.lastLoggedClaudeStatus = claude.status;

    if (claude.status === 'expiring_soon') {
      this.logger.warn(
        `claude refresh token expires on ${claude.expiresAt} (${claude.daysLeft} day(s) left)`
      );
    } else if (claude.status === 'expired') {
      this.logger.error(`claude refresh token expired on ${claude.expiresAt}`);
    }
  }

  private async checkDatabase(): Promise<CheckResult> {
    let timer: NodeJS.Timeout | undefined;
    // Covers a promise that never settles; a query that blocks the process also blocks the timer.
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error('did not answer within 5 s')),
        databaseTimeoutInMilliseconds
      );
    });

    try {
      await Promise.race([this.prisma.$queryRaw`SELECT 1`, deadline]);

      return 'ok';
    } catch (error) {
      this.logger.error(`database check failed: ${messageOf(error)}`);

      return 'failed';
    } finally {
      clearTimeout(timer);
    }
  }

  private async checkClis(engines: Set<Engine>): Promise<CliResults> {
    return Object.fromEntries(
      await Promise.all(
        [...engines].map(async (engine) => [
          engine,
          await checkCliStarts(engine).then(
            (): CheckResult => 'ok',
            (error: unknown): CheckResult => {
              this.logger.error(`${engine} check failed: ${messageOf(error)}`);

              return 'failed';
            }
          ),
        ])
      )
    ) as CliResults;
  }
}
