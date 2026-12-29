import { Module } from '@nestjs/common';

import { VerdictModule } from '#src/verdict/verdict.module.js';
import { VerdictQueueModule } from '#src/queue/verdict-queue.module.js';

import { CasesController } from './cases.controller.js';

@Module({ imports: [VerdictModule, VerdictQueueModule], controllers: [CasesController] })
export class CasesModule {}
