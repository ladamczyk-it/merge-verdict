import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Test } from '@nestjs/testing';

import { VerdictConfig } from './verdict-config.dto.js';
import { VerdictConfigModule } from './verdict-config.module.js';

const originalEnv = process.env;
let directory: string;

const writeConfig = (attorneyModel: string): string => {
  const path = join(directory, 'verdict.config.yaml');
  writeFileSync(
    path,
    `
max_turns: 5
block_on_severities: ['BLOCKER']
retry:
  poll_cron: '*/60 * * * * *'
  cli_timeout_seconds: 180
  max_retry_attempts: 10
  backoff_minutes: [2, 5]
diff:
  ignore_globs: ['*.lock']
  max_diff_bytes: 200000
  context_lines: 3
roles:
  prosecutor:
    engine: claude
    model: sonnet
    effort: medium
    skill_path: ./skills/prosecutor/SKILL.md
    tools: []
  attorney:
    engine: agy
    model: ${attorneyModel}
    effort: high
    skill_path: ./skills/attorney/SKILL.md
    tools: ['read']
  judge:
    engine: claude
    model: opus
    effort: high
    skill_path: ./skills/judge/SKILL.md
    tools: ['read']
`
  );

  return path;
};

const loadConfig = async (attorneyModel: string): Promise<VerdictConfig> => {
  process.env.VERDICT_CONFIG_PATH = writeConfig(attorneyModel);
  const module = await Test.createTestingModule({ imports: [VerdictConfigModule] }).compile();

  return module.get(VerdictConfig);
};

describe('VerdictConfigModule GEMINI_API_KEY model check', () => {
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'merge-verdict-config-'));
    process.env = { ...originalEnv };
    delete process.env.GEMINI_API_KEY;
  });

  afterEach(() => {
    process.env = originalEnv;
    rmSync(directory, { recursive: true, force: true });
  });

  it('rejects gemini-helium on an agy role when GEMINI_API_KEY is set', async () => {
    process.env.GEMINI_API_KEY = 'gemini-api-test';

    await expect(loadConfig('gemini-helium')).rejects.toThrow(
      'roles.attorney: model "gemini-helium" is not supported with GEMINI_API_KEY'
    );
  });

  it('allows a supported Gemini API model when GEMINI_API_KEY is set', async () => {
    process.env.GEMINI_API_KEY = 'gemini-api-test';

    await expect(loadConfig('gemini-3.8-flash')).resolves.toMatchObject({
      roles: { attorney: { model: 'gemini-3.8-flash' } },
    });
  });

  it('allows gemini-helium when GEMINI_API_KEY is unset or blank', async () => {
    await expect(loadConfig('gemini-helium')).resolves.toMatchObject({
      roles: { attorney: { model: 'gemini-helium' } },
    });

    process.env.GEMINI_API_KEY = '   ';

    await expect(loadConfig('gemini-helium')).resolves.toMatchObject({
      roles: { attorney: { model: 'gemini-helium' } },
    });
  });
});
