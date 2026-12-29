import { readFileSync } from 'node:fs';

import { parse } from 'yaml';

import { VerdictConfig } from '#src/config/verdict-config.dto.js';

import { parseAndValidate } from './validate-dto.js';

const config = (): VerdictConfig =>
  parse(readFileSync('verdict.config.yaml', 'utf8')) as VerdictConfig;

describe('parseAndValidate', () => {
  it('returns nested class instances', async () => {
    const result = await parseAndValidate(VerdictConfig, config());

    expect(result).toBeInstanceOf(VerdictConfig);
    expect(result.max_turns).toBe(5);
  });

  it('names the path of a nested problem', async () => {
    const plain = config();
    Object.assign(plain.roles.judge, { tools: ['bash'] });

    await expect(parseAndValidate(VerdictConfig, plain)).rejects.toThrow('roles.judge.tools:');
  });

  it('rejects unknown properties', async () => {
    await expect(
      parseAndValidate(VerdictConfig, { ...config(), max_budget_usd: 1 })
    ).rejects.toThrow('max_budget_usd');
  });

  it.each([[[]], [null], ['text']])('rejects %j', async (plain) => {
    await expect(parseAndValidate(VerdictConfig, plain)).rejects.toThrow('expected an object');
  });
});
