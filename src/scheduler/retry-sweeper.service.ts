import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';

import { messageOf } from '#src/common/message-of.js';
import { VerdictConfig } from '#src/config/verdict-config.dto.js';
import { DocketService } from '#src/verdict/docket.service.js';
import { NoticesService } from '#src/verdict/notices.service.js';
import { VerdictQueue } from '#src/queue/verdict-queue.js';

@Injectable()
export class RetrySweeperService implements OnApplicationBootstrap {
  private readonly logger = new Logger(RetrySweeperService.name);

  constructor(
    private readonly docket: DocketService,
    private readonly queue: VerdictQueue,
    private readonly notices: NoticesService,
    private readonly config: VerdictConfig,
    private readonly schedulerRegistry: SchedulerRegistry
  ) {}

  // Not a @Cron() decorator: that is evaluated before the config is loaded.
  onApplicationBootstrap(): void {
    const job = CronJob.from({
      cronTime: this.config.retry.poll_cron,
      onTick: () => this.sweep(),
      start: true,
      // The queue is in memory, so a restart empties it.
      runOnInit: true,
      errorHandler: (thrown) => {
        this.logger.error(`The sweep failed: ${messageOf(thrown)}`);
      },
    });
    this.schedulerRegistry.addCronJob('retry-sweeper', job);
  }

  async sweep(): Promise<void> {
    for (const caseId of await this.docket.dueCaseIds()) {
      this.queue.enqueue(caseId);
    }

    // The timers of a hint are in memory too.
    for (const caseId of await this.docket.dueHintIds()) {
      await this.notices.postHint(caseId);
    }
  }
}
