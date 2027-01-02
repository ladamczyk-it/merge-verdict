import { readFile } from 'node:fs/promises';

import { Global, Module } from '@nestjs/common';
import { parse } from 'yaml';

import { parseAndValidate } from '#src/common/validate-dto.js';

import { VerdictConfig, type RoleConfig } from './verdict-config.dto.js';

const unsupportedWithGeminiApiKey = new Set(['gemini-helium']);

const assertSupportedGeminiApiModels = (config: VerdictConfig): VerdictConfig => {
  if (!process.env.GEMINI_API_KEY?.trim()) {
    return config;
  }

  for (const [name, role] of Object.entries(config.roles) as [string, RoleConfig][]) {
    if (role.engine === 'agy' && unsupportedWithGeminiApiKey.has(role.model)) {
      throw new Error(
        `roles.${name}: model "${role.model}" is not supported with GEMINI_API_KEY (modelProvider: "gemini"); choose a Gemini API model such as gemini-3.8-flash`
      );
    }
  }

  return config;
};

// Inject VerdictConfig itself; an invalid file stops the boot.
@Global()
@Module({
  providers: [
    {
      provide: VerdictConfig,
      useFactory: async (): Promise<VerdictConfig> =>
        assertSupportedGeminiApiModels(
          await parseAndValidate(
            VerdictConfig,
            parse(
              await readFile(process.env.VERDICT_CONFIG_PATH ?? './verdict.config.yaml', 'utf8')
            )
          )
        ),
    },
  ],
  exports: [VerdictConfig],
})
export class VerdictConfigModule {}
