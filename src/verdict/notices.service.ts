import { Injectable, Logger } from '@nestjs/common';

import { messageOf } from '#src/common/message-of.js';
import { GitHubService } from '#src/github/github.service.js';

import { hintText, openerText } from './comments.js';
import { DocketService } from './docket.service.js';

/** The comments posted around a review. None of them is worth failing a case for. */
@Injectable()
export class NoticesService {
  private readonly logger = new Logger(NoticesService.name);

  constructor(
    private readonly docket: DocketService,
    private readonly github: GitHubService
  ) {}

  async postOpener(caseId: number): Promise<void> {
    await this.post(caseId, 'opener', openerText(caseId));
  }

  /** Posts nothing unless the hint of this case is due. */
  async postHint(caseId: number): Promise<void> {
    try {
      if ((await this.docket.takeHint(caseId)) && !(await this.post(caseId, 'hint', hintText()))) {
        await this.docket.releaseHint(caseId);
      }
    } catch (error) {
      this.logger.warn(`case ${caseId}: failed to post the hint: ${messageOf(error)}`);
    }
  }

  private async post(caseId: number, purpose: 'opener' | 'hint', body: string): Promise<boolean> {
    try {
      const reviewCase = await this.docket.load(caseId);

      if (!reviewCase) {
        return false;
      }

      await this.github.postCaseComment(reviewCase, body, purpose);

      return true;
    } catch (error) {
      this.logger.warn(`case ${caseId}: failed to post the ${purpose}: ${messageOf(error)}`);

      return false;
    }
  }
}
