import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';

import { AdaptersModule } from './adapters/adapters.module.js';
import { CasesModule } from './cases/cases.module.js';
import { VerdictConfigModule } from './config/verdict-config.module.js';
import { VerdictModule } from './verdict/verdict.module.js';
import { GitModule } from './git/git.module.js';
import { GitHubModule } from './github/github.module.js';
import { HealthModule } from './health/health.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { VerdictQueueModule } from './queue/verdict-queue.module.js';
import { SchedulerModule } from './scheduler/scheduler.module.js';
import { StatsModule } from './stats/stats.module.js';
import { WebhookModule } from './webhook/webhook.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    PrismaModule,
    VerdictConfigModule,
    AdaptersModule,
    GitModule,
    GitHubModule,
    VerdictModule,
    VerdictQueueModule,
    SchedulerModule,
    WebhookModule,
    CasesModule,
    StatsModule,
    HealthModule,
  ],
})
export class AppModule {}
