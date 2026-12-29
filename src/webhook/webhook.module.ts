import { Module } from '@nestjs/common';

import { VerdictModule } from '#src/verdict/verdict.module.js';
import { GitHubModule } from '#src/github/github.module.js';
import { VerdictQueueModule } from '#src/queue/verdict-queue.module.js';

import { WebhookController } from './webhook.controller.js';

@Module({
  imports: [VerdictModule, GitHubModule, VerdictQueueModule],
  controllers: [WebhookController],
})
export class WebhookModule {}
