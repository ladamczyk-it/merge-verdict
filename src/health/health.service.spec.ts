import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Logger } from '@nestjs/common';
import { jest } from '@jest/globals';

import type { VerdictConfig } from '#src/config/verdict-config.dto.js';
import type { PrismaService } from '#src/prisma/prisma.service.js';

import { fakeCli, putOnlyOnPath, type FakeCli } from '../../test/helpers/fakeCli.js';

import { HealthService } from './health.service.js';

type Engine = 'claude' | 'agy';
type Behaviour = Parameters<typeof fakeCli>[1];

const dayMs = 86_400_000;
const originalEnv = process.env;
let directories: string[] = [];
let fakeHome: string;
let queryRaw: jest.Mock<() => Promise<unknown>>;

const writeClaudeCredentials = (refreshTokenExpiresAt?: number, refreshToken = 'rt-secret') => {
  const dir = join(fakeHome, '.claude');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, '.credentials.json'),
    JSON.stringify({
      claudeAiOauth: {
        accessToken: 'at-secret',
        refreshToken,
        ...(refreshTokenExpiresAt === undefined ? {} : { refreshTokenExpiresAt }),
      },
    })
  );
};

const writeAgyCredentials = (refreshToken = 'agy-rt-secret') => {
  const dir = join(fakeHome, '.gemini', 'antigravity-cli');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'antigravity-oauth-token-unified'),
    JSON.stringify({
      token: {
        access_token: 'agy-at-secret',
        refresh_token: refreshToken,
      },
    })
  );
};

const installClis = (behaviours: Partial<Record<Engine, Behaviour>>) => {
  const clis = Object.fromEntries(
    Object.entries(behaviours).map(([binary, behaviour]) => [
      binary,
      fakeCli(binary as Engine, behaviour),
    ])
  ) as Record<Engine, FakeCli>;
  directories = putOnlyOnPath(Object.values<FakeCli>(clis));

  return clis;
};

const healthService = (engines: [Engine, Engine, Engine] = ['claude', 'agy', 'claude']) => {
  const [prosecutor, attorney, judge] = engines.map((engine) => ({ engine }));

  return new HealthService(
    { $queryRaw: queryRaw } as unknown as PrismaService,
    { roles: { prosecutor, attorney, judge } } as unknown as VerdictConfig
  );
};

beforeEach(() => {
  fakeHome = mkdtempSync(join(tmpdir(), 'merge-verdict-health-home-'));
  process.env = { ...originalEnv, HOME: fakeHome };
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
  delete process.env.GEMINI_API_KEY;
  directories = [];
  queryRaw = jest.fn<() => Promise<unknown>>().mockResolvedValue([{ 1: 1 }]);
});

afterEach(() => {
  process.env = originalEnv;
  jest.restoreAllMocks();
  rmSync(fakeHome, { recursive: true, force: true });
  directories.forEach((directory) => rmSync(directory, { recursive: true, force: true }));
});

describe('HealthService.check', () => {
  it('reports every check and auth entry as ok when everything works', async () => {
    installClis({ claude: {}, agy: {} });
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000_000_000);
    const expiresAtMs = 1_000_000_000_000 + 20 * dayMs;
    writeClaudeCredentials(expiresAtMs);
    writeAgyCredentials();

    await expect(healthService().check()).resolves.toStrictEqual({
      status: 'ok',
      checks: { database: 'ok', claude: 'ok', agy: 'ok' },
      auth: {
        claude: { status: 'ok', expiresAt: new Date(expiresAtMs).toISOString(), daysLeft: 20 },
        agy: { status: 'ok' },
      },
    });
    expect(now).toHaveBeenCalled();
  });

  it('has no agy key and never starts agy when every role is on claude', async () => {
    const clis = installClis({ claude: {}, agy: {} });
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'sk-ant-oat01-test';

    const report = await healthService(['claude', 'claude', 'claude']).check();

    expect(report.checks).toStrictEqual({ database: 'ok', claude: 'ok' });
    expect(report.auth).toStrictEqual({ claude: { status: 'ok' } });
    expect(clis.agy.countStarts()).toBe(0);
  });

  it('reports agy and the status as failed when agy is missing', async () => {
    installClis({ claude: {} });
    writeClaudeCredentials();
    writeAgyCredentials();
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await expect(healthService().check()).resolves.toStrictEqual({
      status: 'failed',
      checks: { database: 'ok', claude: 'ok', agy: 'failed' },
      auth: { claude: { status: 'ok' }, agy: { status: 'ok' } },
    });
  });

  it('reports the database as failed when the query rejects', async () => {
    installClis({ claude: {}, agy: {} });
    writeClaudeCredentials();
    writeAgyCredentials();
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    queryRaw.mockRejectedValue(new Error('the database is locked'));

    await expect(healthService().check()).resolves.toStrictEqual({
      status: 'failed',
      checks: { database: 'failed', claude: 'ok', agy: 'ok' },
      auth: { claude: { status: 'ok' }, agy: { status: 'ok' } },
    });
  });

  it('reports the database as failed in under 6 s when the query never settles', async () => {
    installClis({ claude: {}, agy: {} });
    writeClaudeCredentials();
    writeAgyCredentials();
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    queryRaw.mockReturnValue(Promise.race([]));
    const startedAt = Date.now();

    const report = await healthService().check();

    expect(Date.now() - startedAt).toBeLessThan(6000);
    expect(report.checks.database).toBe('failed');
  }, 20_000);

  it('reports both CLIs as failed in under 6 s when both hang', async () => {
    const clis = installClis({ claude: { ignoresSigterm: true }, agy: { ignoresSigterm: true } });
    writeClaudeCredentials();
    writeAgyCredentials();
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const startedAt = Date.now();

    const report = await healthService().check();

    expect(Date.now() - startedAt).toBeLessThan(6000);
    expect(report.checks).toStrictEqual({ database: 'ok', claude: 'failed', agy: 'failed' });
    // SIGKILL would otherwise come 5 s later and keep jest running.
    Object.values(clis).forEach((cli) => process.kill(cli.readRecording().pid, 'SIGKILL'));
  }, 20_000);

  it('starts each CLI once for two simultaneous calls', async () => {
    const clis = installClis({ claude: {}, agy: {} });
    writeClaudeCredentials();
    writeAgyCredentials();
    const health = healthService();

    await Promise.all([health.check(), health.check()]);

    expect(clis.claude.countStarts()).toBe(1);
    expect(clis.agy.countStarts()).toBe(1);
  });

  it('remembers the CLI results for 60,000 ms from the start of the check', async () => {
    const clis = installClis({ claude: {}, agy: {} });
    writeClaudeCredentials();
    writeAgyCredentials();
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const health = healthService();
    const first = health.check();
    // The check takes a while; the minute must not start when it ends.
    now.mockReturnValue(1_030_000);
    await first;

    now.mockReturnValue(1_059_999);
    await health.check();

    expect([clis.claude.countStarts(), clis.agy.countStarts()]).toStrictEqual([1, 1]);

    now.mockReturnValue(1_060_000);
    await health.check();

    expect([clis.claude.countStarts(), clis.agy.countStarts()]).toStrictEqual([2, 2]);
  });

  it('remembers a failed CLI result within the minute', async () => {
    const clis = installClis({ claude: { exitCode: 1 }, agy: {} });
    writeClaudeCredentials();
    writeAgyCredentials();
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const health = healthService();
    await health.check();

    const second = await health.check();

    expect(second.checks.claude).toBe('failed');
    expect(clis.claude.countStarts()).toBe(1);
    expect(clis.agy.countStarts()).toBe(1);
  });

  it('queries the database on every call', async () => {
    installClis({ claude: {}, agy: {} });
    writeClaudeCredentials();
    writeAgyCredentials();
    const health = healthService();

    await health.check();
    await health.check();

    expect(queryRaw).toHaveBeenCalledTimes(2);
  });

  it('logs a failed CLI once for two calls within a minute', async () => {
    installClis({ claude: { exitCode: 3 }, agy: {} });
    writeClaudeCredentials();
    writeAgyCredentials();
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const health = healthService();

    await health.check();
    await health.check();

    expect(logged.mock.calls).toStrictEqual([
      ['claude check failed: claude --version exited with code 3'],
    ]);
  });

  it('keeps what a failing CLI printed out of the report and the log', async () => {
    const printed = { stdout: 'token-on-stdout', stderr: 'token-on-stderr', exitCode: 1 };
    installClis({ claude: printed, agy: {} });
    writeClaudeCredentials();
    writeAgyCredentials();
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    const report = await healthService().check();

    expect(logged).toHaveBeenCalled();
    expect(JSON.stringify([report, logged.mock.calls])).not.toMatch(/token-on-std/u);
  });

  it('logs the check name and the error message of a failed database query', async () => {
    installClis({ claude: {}, agy: {} });
    writeClaudeCredentials();
    writeAgyCredentials();
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    queryRaw.mockRejectedValue(new Error('the database is locked'));

    await healthService().check();

    expect(logged.mock.calls).toStrictEqual([['database check failed: the database is locked']]);
  });
});

describe('HealthService auth checks', () => {
  it('reports expiring_soon with status ok and warns once when Claude token has <= 5 days left', async () => {
    installClis({ claude: {}, agy: {} });
    jest.spyOn(Date, 'now').mockReturnValue(1_000_000_000_000);
    const expiresAtMs = 1_000_000_000_000 + 3 * dayMs + 3600_000;
    writeClaudeCredentials(expiresAtMs);
    writeAgyCredentials();
    const warned = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const health = healthService();

    const first = await health.check();
    await health.check();

    expect(first).toStrictEqual({
      status: 'ok',
      checks: { database: 'ok', claude: 'ok', agy: 'ok' },
      auth: {
        claude: {
          status: 'expiring_soon',
          expiresAt: new Date(expiresAtMs).toISOString(),
          daysLeft: 3,
        },
        agy: { status: 'ok' },
      },
    });
    expect(warned).toHaveBeenCalledTimes(1);
  });

  it('reports failed when Claude refresh token is expired', async () => {
    installClis({ claude: {}, agy: {} });
    jest.spyOn(Date, 'now').mockReturnValue(1_000_000_000_000);
    const expiresAtMs = 1_000_000_000_000 - 1000;
    writeClaudeCredentials(expiresAtMs);
    writeAgyCredentials();
    const errored = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    const report = await healthService().check();

    expect(report).toStrictEqual({
      status: 'failed',
      checks: { database: 'ok', claude: 'ok', agy: 'ok' },
      auth: {
        claude: {
          status: 'expired',
          expiresAt: new Date(expiresAtMs).toISOString(),
          daysLeft: 0,
        },
        agy: { status: 'ok' },
      },
    });
    expect(errored).toHaveBeenCalledWith(expect.stringContaining('expired'));
  });

  it('reports failed with missing auth when credential files are absent', async () => {
    installClis({ claude: {}, agy: {} });

    const report = await healthService().check();

    expect(report).toStrictEqual({
      status: 'failed',
      checks: { database: 'ok', claude: 'ok', agy: 'ok' },
      auth: {
        claude: { status: 'missing' },
        agy: { status: 'missing' },
      },
    });
  });

  it('accepts CLAUDE_CODE_OAUTH_TOKEN even when .credentials.json is absent', async () => {
    installClis({ claude: {}, agy: {} });
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'sk-ant-oat01-never-leak-me';
    writeAgyCredentials();

    const report = await healthService().check();

    expect(report).toStrictEqual({
      status: 'ok',
      checks: { database: 'ok', claude: 'ok', agy: 'ok' },
      auth: { claude: { status: 'ok' }, agy: { status: 'ok' } },
    });
    expect(JSON.stringify(report)).not.toContain('never-leak-me');
  });

  it('accepts ANTHROPIC_API_KEY and GEMINI_API_KEY even when credential files are absent or expired', async () => {
    installClis({ claude: {}, agy: {} });
    writeClaudeCredentials(Date.now() - 1000);
    process.env.ANTHROPIC_API_KEY = 'sk-ant-api03-never-leak-me';
    process.env.GEMINI_API_KEY = 'gemini-never-leak-me';

    const report = await healthService().check();

    expect(report).toStrictEqual({
      status: 'ok',
      checks: { database: 'ok', claude: 'ok', agy: 'ok' },
      auth: { claude: { status: 'ok' }, agy: { status: 'ok' } },
    });
    expect(JSON.stringify(report)).not.toContain('never-leak-me');
  });

  it('treats blank ANTHROPIC_API_KEY and GEMINI_API_KEY as missing when credential files are absent', async () => {
    installClis({ claude: {}, agy: {} });
    process.env.ANTHROPIC_API_KEY = '   ';
    process.env.GEMINI_API_KEY = '   ';

    const report = await healthService().check();

    expect(report).toStrictEqual({
      status: 'failed',
      checks: { database: 'ok', claude: 'ok', agy: 'ok' },
      auth: { claude: { status: 'missing' }, agy: { status: 'missing' } },
    });
  });

  it('never leaks token values from credential files', async () => {
    installClis({ claude: {}, agy: {} });
    writeClaudeCredentials(Date.now() + 20 * dayMs, 'claude-secret-refresh');
    writeAgyCredentials('agy-secret-refresh');
    const loggedError = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const loggedWarn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    const report = await healthService().check();
    const serialized = JSON.stringify([report, loggedError.mock.calls, loggedWarn.mock.calls]);

    expect(serialized).not.toMatch(/at-secret|secret-refresh/u);
  });
});
