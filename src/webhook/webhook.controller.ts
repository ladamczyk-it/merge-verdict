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

import { runAt } from '#src/common/run-at.js';
import { VerdictConfig } from '#src/config/verdict-config.dto.js';
import { isReviewCommand, unconfiguredText } from '#src/verdict/comments.js';
import { DocketService } from '#src/verdict/docket.service.js';
import { NoticesService } from '#src/verdict/notices.service.js';
import { GitHubService } from '#src/github/github.service.js';
import { VerdictQueue } from '#src/queue/verdict-queue.js';

import { GitHubSignatureGuard } from './github-signature.guard.js';
import {
  readCommentEvent,
  readInstallationId,
  readPullRequestEvent,
  type PullRequestEventDto,
} from './pull-request-event.dto.js';
import { isSkippedTitle } from './skip-titles.js';
import { parseTargetEvents } from './target-events.js';

const unconfiguredNoticeActions = new Set(['opened', 'reopened', 'ready_for_review']);

@Controller('webhooks/github')
export class WebhookController {
  private readonly logger = new Logger(WebhookController.name);

  private readonly targetEvents: Set<string>;

  constructor(
    private readonly docket: DocketService,
    private readonly github: GitHubService,
    private readonly queue: VerdictQueue,
    private readonly notices: NoticesService,
    private readonly config: VerdictConfig
  ) {
    // Read here: at module top level, .env may not be loaded yet.
    this.targetEvents = parseTargetEvents(process.env.TARGET_EVENTS);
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

    if (installationId === undefined || !this.github.isListedInstallation(installationId)) {
      if (installationId !== undefined && event === 'pull_request') {
        await this.notifyUnconfiguredInstallation(body, installationId);
      }

      return { ignored: "the event is not from Merge Verdict's installation" };
    }

    if (event === 'issue_comment') {
      return this.handleComment(body, installationId);
    }

    if (event !== 'pull_request') {
      return { ignored: 'only pull_request and issue_comment events are handled' };
    }

    const pullRequest = await readPullRequestEvent(body).catch((error: Error) => {
      throw new BadRequestException(error.message);
    });
    const { repo, prNumber, prTitle } = pullRequest;

    const { action, isBaseChanged, isDraft, authorLogin, authorType } = pullRequest;

    if (!this.targetEvents.has(action) || (action === 'edited' && !isBaseChanged)) {
      return { ignored: 'this action does not start a case' };
    }

    if (isDraft) {
      return { ignored: 'the pull request is a draft' };
    }

    // Somebody with write access asked for the last review, which overrides the filters below.
    if (await this.docket.wasRequested(repo, prNumber)) {
      return this.openCase(pullRequest, installationId);
    }

    if (authorType === 'Bot') {
      return { ignored: 'the pull request was opened by a bot' };
    }

    if (isSkippedTitle(this.config.skip_titles, repo, prTitle)) {
      this.logger.log(`${repo}#${prNumber}: skipped, the title matches a skip rule`);

      return { ignored: 'the title matches a skip rule' };
    }

    if (
      authorLogin === null ||
      !(await this.askForWriteAccess(repo, prNumber, authorLogin, installationId))
    ) {
      return { ignored: 'the author has no write access' };
    }

    return this.openCase(pullRequest, installationId);
  }

  private async handleComment(
    body: unknown,
    installationId: bigint
  ): Promise<{ caseId: number } | { ignored: string }> {
    const comment = await readCommentEvent(body).catch((error: Error) => {
      throw new BadRequestException(error.message);
    });

    if (!comment || !isReviewCommand(comment.text)) {
      return { ignored: 'the comment does not ask for a review' };
    }

    const { repo, prNumber, authorLogin, authorType } = comment;

    // Our own comments are a bot's too, so the hint can never start a review.
    if (
      authorType !== 'User' ||
      !(await this.askForWriteAccess(repo, prNumber, authorLogin, installationId))
    ) {
      return { ignored: 'the commenter has no write access' };
    }

    const found = await this.github
      .readPullRequest({ repo, prNumber, installationId })
      .catch((error: Error) => {
        this.logger.warn(`${repo}#${prNumber}: ${error.message}`);
        throw new ServiceUnavailableException('GitHub did not give the pull request');
      });

    if (found.state !== 'open') {
      return { ignored: 'the pull request is closed' };
    }

    const pullRequest = await readPullRequestEvent({
      action: 'requested',
      pull_request: found,
      repository: { full_name: repo },
    });

    if (pullRequest.isDraft) {
      return { ignored: 'the pull request is a draft' };
    }

    return this.openCase(pullRequest, installationId, true);
  }

  private async openCase(
    pullRequest: PullRequestEventDto,
    installationId: bigint,
    isRequested = false
  ): Promise<{ caseId: number } | { ignored: string }> {
    const { repo, prNumber, baseRef, headRef, baseSha, headSha, prTitle, prBody, prUpdatedAt } =
      pullRequest;
    // Listed one by one: Prisma refuses the fields that are not columns of a case.
    const answer = await this.docket.openCase(
      {
        repo,
        prNumber,
        baseRef,
        headRef,
        baseSha,
        headSha,
        prTitle,
        prBody,
        prUpdatedAt,
        installationId,
      },
      { delaySeconds: isRequested ? 0 : this.config.webhook_delay_seconds, isRequested }
    );

    if ('ignored' in answer) {
      return answer;
    }

    const { caseId } = answer;

    if ('hintDueAt' in answer) {
      runAt(answer.hintDueAt, () => void this.notices.postHint(caseId));

      return { ignored: 'a new review starts only on request' };
    }

    runAt(answer.startAfter, () => this.queue.enqueue(caseId));

    return { caseId };
  }

  private async notifyUnconfiguredInstallation(
    body: unknown,
    installationId: bigint
  ): Promise<void> {
    const pullRequest = await readPullRequestEvent(body).catch(() => undefined);

    if (
      !pullRequest ||
      !unconfiguredNoticeActions.has(pullRequest.action) ||
      pullRequest.isDraft ||
      pullRequest.authorType === 'Bot'
    ) {
      return;
    }

    const { repo, prNumber } = pullRequest;

    try {
      await this.github.postUnconfiguredNotice(
        { repo, prNumber, installationId },
        unconfiguredText()
      );
    } catch (error) {
      this.logger.warn(
        `${repo}#${prNumber}: failed to post unconfigured notice for installation ${installationId}: ${(error as Error).message}`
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
      throw new ServiceUnavailableException('GitHub did not say whether the user has write access');
    }
  }
}
