import { Module } from '@nestjs/common';

import { VerdictModule } from '#src/verdict/verdict.module.js';
import { VerdictQueueModule } from '#src/queue/verdict-queue.module.js';

import { RetrySweeperService } from './retry-sweeper.service.js';

@Module({
  imports: [VerdictModule, VerdictQueueModule],
  providers: [RetrySweeperService],
})
export class SchedulerModule {}
