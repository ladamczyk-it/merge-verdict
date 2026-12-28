import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  Logger,
  Post,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';

import { openerText } from '#src/council/comments.js';
import { DocketService } from '#src/council/docket.service.js';
import { GitHubService } from '#src/github/github.service.js';
import { CouncilQueue } from '#src/queue/council-queue.js';

import { GitHubSignatureGuard } from './github-signature.guard.js';
import { readInstallationId, readPullRequestEvent } from './pull-request-event.dto.js';
import { parseTargetEvents } from './target-events.js';

@Controller('webhooks/github')
export class WebhookController {
  private readonly logger = new Logger(WebhookController.name);

  private readonly targetEvents: Set<string>;

  private readonly installationId: number;

  constructor(
    private readonly docket: DocketService,
    private readonly github: GitHubService,
    private readonly queue: CouncilQueue
  ) {
    // Read here: at module top level, .env may not be loaded yet.
    this.targetEvents = parseTargetEvents(process.env.TARGET_EVENTS);
    this.installationId = Number(process.env.GITHUB_APP_INSTALLATION_ID);
  }

  @Post()
  @HttpCode(202)
  @UseGuards(GitHubSignatureGuard)
  // Unknown, because the global pipe would refuse the many properties GitHub sends to a DTO.
  async handle(
    @Body() body: unknown,
    @Headers('x-github-event') event: string | undefined
  ): Promise<{ caseId: number } | { ignored: string }> {
    // GitHub signs the events of anyone who installs a public App with our secret too.
    const installationId = await readInstallationId(body);

    if (installationId !== this.installationId) {
      return { ignored: "the event is not from the council's installation" };
    }

    if (event !== 'pull_request') {
      return { ignored: 'only pull_request events start a case' };
    }

    const pullRequest = await readPullRequestEvent(body).catch((error: Error) => {
      throw new BadRequestException(error.message);
    });
    const { repo, prNumber, baseRef, headRef, baseSha, headSha, prTitle, prBody, prUpdatedAt } =
      pullRequest;

    const { action, isBaseChanged, isDraft, authorLogin, authorType } = pullRequest;

    if (!this.targetEvents.has(action) || (action === 'edited' && !isBaseChanged)) {
      return { ignored: 'this action does not start a case' };
    }

    if (isDraft) {
      return { ignored: 'the pull request is a draft' };
    }

    if (authorType === 'Bot') {
      return { ignored: 'the pull request was opened by a bot' };
    }

    if (
      authorLogin === null ||
      !(await this.askForWriteAccess(repo, prNumber, authorLogin, BigInt(installationId)))
    ) {
      return { ignored: 'the author has no write access' };
    }

    // Listed one by one: Prisma refuses the fields that are not columns of a case.
    const answer = await this.docket.openCase({
      repo,
      prNumber,
      baseRef,
      headRef,
      baseSha,
      headSha,
      prTitle,
      prBody,
      prUpdatedAt,
      installationId: BigInt(installationId),
    });

    if ('caseId' in answer) {
      this.queue.enqueue(answer.caseId);
      await this.postSessionOpener({
        id: answer.caseId,
        createdAt: answer.createdAt,
        repo,
        prNumber,
        installationId: BigInt(installationId),
      });

      return { caseId: answer.caseId };
    }

    return answer;
  }

  private async postSessionOpener(councilCase: {
    id: number;
    createdAt: Date;
    repo: string;
    prNumber: number;
    installationId: bigint;
  }): Promise<void> {
    try {
      await this.github.postOpener(councilCase, openerText(councilCase.id));
    } catch (error) {
      this.logger.warn(
        `${councilCase.repo}#${councilCase.prNumber}: failed to post opener for case ${councilCase.id}: ${(error as Error).message}`
      );
    }
  }

  private async askForWriteAccess(
    repo: string,
    prNumber: number,
    username: string,
    installationId: bigint
  ): Promise<boolean> {
    try {
      return await this.github.hasWriteAccess(repo, username, installationId);
    } catch (error) {
      this.logger.warn(`${repo}#${prNumber}: ${(error as Error).message}`);
      throw new ServiceUnavailableException(
        'GitHub did not say whether the author has write access'
      );
    }
  }
}
