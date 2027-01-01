import { readFileSync } from 'node:fs';

import { parse } from 'yaml';

import { VerdictConfig } from '#src/config/verdict-config.dto.js';
import { parseAndValidate } from '#src/common/validate-dto.js';

const config = (): VerdictConfig =>
  parse(readFileSync('verdict.config.yaml', 'utf8')) as VerdictConfig;

describe('VerdictConfig.diff', () => {
  it('accepts the real verdict.config.yaml and pins its diff block', async () => {
    const result = await parseAndValidate(VerdictConfig, config());

    expect({ ...result.diff }).toStrictEqual({
      ignore_globs: [
        '*.lock',
        '*-lock.json',
        '*-lock.yaml',
        'npm-shrinkwrap.json',
        'go.sum',
        '**/*.min.js',
        '**/dist/**',
        '**/coverage/**',
        '**/*.map',
        '**/*.snap',
        '*.svg',
        '*.pdf',
      ],
      max_diff_bytes: 200000,
      context_lines: 3,
    });
  });

  it('rejects a config without diff', async () => {
    const plain: Record<string, unknown> = { ...config() };
    delete plain.diff;

    await expect(parseAndValidate(VerdictConfig, plain)).rejects.toThrow('diff');
  });

  it('accepts an empty ignore_globs', async () => {
    const plain = config();
    plain.diff.ignore_globs = [];

    const result = await parseAndValidate(VerdictConfig, plain);

    expect(result.diff.ignore_globs).toStrictEqual([]);
  });

  it('rejects an ignore_globs entry that is an empty string', async () => {
    const plain = config();
    plain.diff.ignore_globs = [''];

    await expect(parseAndValidate(VerdictConfig, plain)).rejects.toThrow('diff.ignore_globs');
  });

  it('rejects a max_diff_bytes of 0', async () => {
    const plain = config();
    plain.diff.max_diff_bytes = 0;

    await expect(parseAndValidate(VerdictConfig, plain)).rejects.toThrow('diff.max_diff_bytes');
  });

  it('rejects a negative context_lines', async () => {
    const plain = config();
    plain.diff.context_lines = -1;

    await expect(parseAndValidate(VerdictConfig, plain)).rejects.toThrow('diff.context_lines');
  });

  it('accepts a context_lines of 0', async () => {
    const plain = config();
    plain.diff.context_lines = 0;

    const result = await parseAndValidate(VerdictConfig, plain);

    expect(result.diff.context_lines).toBe(0);
  });
});

describe('VerdictConfig.max_turns', () => {
  it('rejects a max_turns of 1, which would leave the attorney silent', async () => {
    const plain = config();
    plain.max_turns = 1;

    await expect(parseAndValidate(VerdictConfig, plain)).rejects.toThrow('max_turns');
  });

  it('accepts a max_turns of 2', async () => {
    const plain = config();
    plain.max_turns = 2;

    const result = await parseAndValidate(VerdictConfig, plain);

    expect(result.max_turns).toBe(2);
  });
});

describe('VerdictConfig.skip_titles', () => {
  const withSkipTitles = (value: unknown) =>
    parseAndValidate(VerdictConfig, { ...config(), skip_titles: value });

  it("accepts rules for '*' and for a repository, and keeps them as written", async () => {
    const rules = { '*': ['^chore'], 'acme/shop': ['sync$'] };

    const result = await withSkipTitles(rules);

    expect(result.skip_titles).toStrictEqual(rules);
  });

  it.each([
    ['a list instead of a map', ['^chore']],
    ['a key that is not a repository', { 'acme/*': ['^chore'] }],
    ['a pattern outside a list', { '*': '^chore' }],
    ['a pattern that does not compile', { '*': ['('] }],
    ['an empty pattern', { '*': [''] }],
    ['a pattern that is not a string', { '*': [1] }],
  ])('rejects %s', async (_case, value) => {
    await expect(withSkipTitles(value)).rejects.toThrow('skip_titles');
  });
});
