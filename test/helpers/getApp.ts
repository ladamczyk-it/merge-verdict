import { Test } from '@nestjs/testing';

import { appOptions, configureApp } from '#src/app-setup.js';
import { AppModule } from '#src/app.module.js';
import { VerdictConfig } from '#src/config/verdict-config.dto.js';
import { OrchestratorService } from '#src/verdict/orchestrator.service.js';

import { appEnv } from './fakeGitHub.js';

import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';

// Mirrors src/main.ts.
export const getApp = async (): Promise<INestApplication> => {
  // Unlike src/main.ts: overwritten even when set, so a developer's real App is never live in e2e.
  Object.assign(process.env, appEnv);

  // Unlike src/main.ts: the orchestrator does nothing, so no e2e test can start a real review.
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(OrchestratorService)
    .useValue({ run: () => Promise.resolve() })
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>(appOptions);
  configureApp(app);
  await app.init();
  // Unlike src/main.ts: no spec waits out the real delay.
  app.get(VerdictConfig).webhook_delay_seconds = 0;

  return app;
};
