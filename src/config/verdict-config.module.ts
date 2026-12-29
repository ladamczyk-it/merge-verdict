import { readFile } from 'node:fs/promises';

import { Global, Module } from '@nestjs/common';
import { parse } from 'yaml';

import { parseAndValidate } from '#src/common/validate-dto.js';

import { VerdictConfig } from './verdict-config.dto.js';

// Inject VerdictConfig itself; an invalid file stops the boot.
@Global()
@Module({
  providers: [
    {
      provide: VerdictConfig,
      useFactory: async (): Promise<VerdictConfig> =>
        parseAndValidate(
          VerdictConfig,
          parse(await readFile(process.env.VERDICT_CONFIG_PATH ?? './verdict.config.yaml', 'utf8'))
        ),
    },
  ],
  exports: [VerdictConfig],
})
export class VerdictConfigModule {}
