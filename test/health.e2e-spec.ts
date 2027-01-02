import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { jest } from '@jest/globals';
import { Logger } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import request from 'supertest';

import { fakeCli, putOnlyOnPath, type FakeCli } from './helpers/fakeCli.js';
import { getApp } from './helpers/getApp.js';

import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';

const originalPath = process.env.PATH;
const originalHome = process.env.HOME;
const originalAnthropicKey = process.env.ANTHROPIC_API_KEY;
const originalOauthToken = process.env.CLAUDE_CODE_OAUTH_TOKEN;
const originalGeminiKey = process.env.GEMINI_API_KEY;
let app: INestApplication<App>;
let directories: string[] = [];
let fakeHome: string;

const installClis = (...clis: FakeCli[]) => {
  directories = putOnlyOnPath(clis);
};

const writeAuthFiles = () => {
  mkdirSync(join(fakeHome, '.claude'), { recursive: true });
  writeFileSync(
    join(fakeHome, '.claude', '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { refreshToken: 'rt' } })
  );
  mkdirSync(join(fakeHome, '.gemini', 'antigravity-cli'), { recursive: true });
  writeFileSync(
    join(fakeHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token-unified'),
    JSON.stringify({ token: { refresh_token: 'agy-rt' } })
  );
};

// A new app per test, because CLI results are remembered for a minute.
beforeEach(async () => {
  fakeHome = mkdtempSync(join(tmpdir(), 'merge-verdict-health-e2e-'));
  process.env.HOME = fakeHome;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
  delete process.env.GEMINI_API_KEY;
  writeAuthFiles();
  app = await getApp();
  await app.get(SchedulerRegistry).getCronJob('retry-sweeper').stop();
});

afterEach(async () => {
  await app.close();
  process.env.PATH = originalPath;
  process.env.HOME = originalHome;
  if (originalAnthropicKey === undefined) {
    delete process.env.ANTHROPIC_API_KEY;
  } else {
    process.env.ANTHROPIC_API_KEY = originalAnthropicKey;
  }
  if (originalOauthToken === undefined) {
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
  } else {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = originalOauthToken;
  }
  if (originalGeminiKey === undefined) {
    delete process.env.GEMINI_API_KEY;
  } else {
    process.env.GEMINI_API_KEY = originalGeminiKey;
  }
  jest.restoreAllMocks();
  rmSync(fakeHome, { recursive: true, force: true });
  directories.forEach((directory) => rmSync(directory, { recursive: true, force: true }));
});

describe('GET /health', () => {
  it('answers 200 with every check and auth entry ok when both CLIs work', async () => {
    installClis(fakeCli('claude'), fakeCli('agy'));

    const response = await request(app.getHttpServer()).get('/health');

    expect(response.status).toBe(200);
    expect(response.body).toStrictEqual({
      status: 'ok',
      checks: { database: 'ok', claude: 'ok', agy: 'ok' },
      auth: { claude: { status: 'ok' }, agy: { status: 'ok' } },
    });
  });

  it('answers 503 with the report as the whole body when agy is missing', async () => {
    installClis(fakeCli('claude'));
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    const response = await request(app.getHttpServer()).get('/health');

    expect(response.status).toBe(503);
    expect(response.body).toStrictEqual({
      status: 'failed',
      checks: { database: 'ok', claude: 'ok', agy: 'failed' },
      auth: { claude: { status: 'ok' }, agy: { status: 'ok' } },
    });
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('agy'));
  });

  it('answers 503 in under 6 s when both CLIs ignore SIGTERM', async () => {
    const claude = fakeCli('claude', { ignoresSigterm: true });
    const agy = fakeCli('agy', { ignoresSigterm: true });
    installClis(claude, agy);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const startedAt = Date.now();

    const response = await request(app.getHttpServer()).get('/health');

    expect(Date.now() - startedAt).toBeLessThan(6000);
    expect(response.status).toBe(503);
    // SIGKILL would otherwise come 5 s later and keep jest running.
    [claude, agy].forEach((cli) => process.kill(cli.readRecording().pid, 'SIGKILL'));
  }, 20_000);
});
