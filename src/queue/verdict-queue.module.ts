import { Module } from '@nestjs/common';

import { VerdictModule } from '#src/verdict/verdict.module.js';

import { VerdictQueue } from './verdict-queue.js';
import { VerdictProcessor } from './verdict.processor.js';

@Module({
  imports: [VerdictModule],
  providers: [VerdictQueue, VerdictProcessor],
  exports: [VerdictQueue],
})
export class VerdictQueueModule {}
