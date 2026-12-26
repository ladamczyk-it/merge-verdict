import { Injectable, Logger } from '@nestjs/common';

import { RunnerService } from '#src/adapters/runner.service.js';
import { RetryableError } from '#src/common/retryable-error.js';
import { UnreviewableError } from '#src/common/unreviewable-error.js';
import { CouncilConfig } from '#src/config/council-config.dto.js';
import { GitService } from '#src/git/git.service.js';
import { GitHubService, type ReviewEvent } from '#src/github/github.service.js';

import { carryClaims, unresolvedDrops, type CarriedClaim } from './carried-claims.js';
import {
  DocketService,
  type CaseHistory,
  type CompletedTurn,
  type LoadedCase,
} from './docket.service.js';
import {
  checkAnsweredCodes,
  checkClaimFiles,
  checkClaimLines,
  checkFollowUps,
  checkProposedSeverity,
} from './check-answer.js';
import { checkCitation } from './citation.js';
import { finalReviewText, followUpText, noticeText, replyText } from './comments.js';
import { firstTurnRows } from './first-turn.js';
import { claimsPrompt, defensePrompt, evaluationPrompt, verdictPrompt } from './prompts.js';
import {
  askedClaims,
  decideVerdict,
  ignoredFileLimit,
  isDropped,
  isReadingComplete,
  nextRole,
  type FullDiffReason,
  type ReviewScope,
} from './transitions.js';

import type { CaseEvent, Claim } from '#generated/prisma/client.js';
import type { ClaimStatus, RoleType } from '#generated/prisma/enums.js';
import type { AttorneyResponseDto } from '#src/adapters/dto/attorney-response.dto.js';
import type { JudgeVerdictDto } from '#src/adapters/dto/judge-verdict.dto.js';
import type { ProsecutorClaimsDto } from '#src/adapters/dto/prosecutor-claims.dto.js';
import type { ProsecutorEvaluationDto } from '#src/adapters/dto/prosecutor-evaluation.dto.js';

type Diff = Awaited<ReturnType<GitService['diff']>>;

interface Clone extends Diff {
  path: string;
  history: CaseHistory;
  isIncremental?: boolean;
  fullDiffReason?: FullDiffReason;
}

// What the checked answer of a later turn holds, whichever role wrote it.
interface Answer {
  code: string;
  status: ClaimStatus;
  text: string;
  proposedSeverity?: string;
  citation?: { file: string; startLine: number; endLine: number; quote: string };
}

// The payloads were checked before they were saved.
const answersOf = ({ payload }: CaseEvent): Answer[] => {
  const { responses, evaluations, verdicts } = payload as unknown as Partial<
    AttorneyResponseDto & ProsecutorEvaluationDto & JudgeVerdictDto
  >;

  return [
    ...(responses ?? []).map((response) => ({ ...response, text: response.argument })),
    ...(evaluations ?? []).map((answer) => ({ ...answer, text: answer.reason })),
    ...(verdicts ?? []).map((ruling) => ({ ...ruling, text: ruling.rationale })),
  ];
};

const withAnswers = (claims: Claim[], answers: { code: string; status: ClaimStatus }[]) => {
  const statuses = new Map(answers.map(({ code, status }) => [code, status]));

  return claims.map(({ code, status, severity }) => ({
    status: statuses.get(code) ?? status,
    severity,
  }));
};

const scopeOf = (
  { facts, isIncremental, fullDiffReason }: Clone,
  droppedSeverities: string[]
): ReviewScope => ({
  isIncremental,
  fullDiffReason,
  coverage: facts.coverage,
  ignoredFiles: facts.files
    .filter(({ inDiff }) => inDiff === 'ignored')
    .slice(0, ignoredFileLimit)
    .map(({ path }) => path),
  droppedSeverities,
});

// Turn 1 saves it, whichever role writes that turn.
const savedScope = ({ id, events }: LoadedCase): ReviewScope => {
  const { scope } = (events[0]?.payload ?? {}) as unknown as { scope?: ReviewScope };

  if (!scope) {
    throw new Error(`case ${id} has no review scope on turn 1`);
  }

  return scope;
};

// The same answer on every run of a case, so a resumed run shows the later turns the same diff.
const whichDiff = (
  { baseRef }: LoadedCase,
  { lastSummary }: CaseHistory,
  blockOnSeverities: string[]
): { previousHeadSha?: string; fullDiffReason?: FullDiffReason } => {
  if (!lastSummary) {
    return {};
  }

  if (lastSummary.baseRef !== baseRef) {
    return { fullDiffReason: 'base_changed' };
  }

  if (!isReadingComplete(savedScope(lastSummary), blockOnSeverities)) {
    return { fullDiffReason: 'incomplete_prior' };
  }

  return { previousHeadSha: lastSummary.headSha };
};

const checkAsked = (claims: Claim[], role: RoleType, answers: { code: string }[]): void =>
  checkAnsweredCodes(
    askedClaims(claims, role).map(({ code }) => code),
    answers.map(({ code }) => code)
  );

const anchorOf = ({ filePath, startLine, endLine, subjectType }: Claim) =>
  subjectType === 'line' && startLine !== null && endLine !== null
    ? { type: 'line' as const, path: filePath, startLine, endLine }
    : { type: 'file' as const, path: filePath };

@Injectable()
export class OrchestratorService {
  private readonly logger = new Logger(OrchestratorService.name);

  constructor(
    private readonly docket: DocketService,
    private readonly runner: RunnerService,
    private readonly git: GitService,
    private readonly github: GitHubService,
    private readonly config: CouncilConfig
  ) {}

  async run(caseId: number): Promise<void> {
    try {
      await this.proceed(caseId);
    } catch (error) {
      // A case that is over ends quietly: rejecting would overwrite the winner's status.
      if (error instanceof UnreviewableError && !(await this.postNotice(caseId, error))) {
        return;
      }

      throw error;
    }
  }

  private async proceed(caseId: number): Promise<void> {
    let path: string | undefined;
    let clone: Clone | undefined;

    try {
      for (;;) {
        const loaded = await this.docket.load(caseId);

        if (!loaded) {
          this.logger.warn(`case ${caseId} is unknown`);
          return;
        }

        if (!(await this.renew(loaded, loaded.nextRole))) {
          return;
        }

        if (!(await this.publishLatest(loaded))) {
          return;
        }

        const latest = loaded.events.at(-1);

        if (latest?.role === 'JUDGE') {
          await this.finalise(loaded, latest);
          return;
        }

        if (!clone) {
          const history = await this.docket.loadHistory(loaded);
          const { previousHeadSha, fullDiffReason } = whichDiff(
            loaded,
            history,
            this.config.block_on_severities
          );
          path = await this.checkout(loaded, previousHeadSha);
          const diff = await this.readDiff(path, loaded, previousHeadSha);
          clone = { path, history, fullDiffReason, ...diff };
        }

        if (!(await this.takeTurn(loaded, clone))) {
          return;
        }
      }
    } finally {
      if (path) {
        await this.git.remove(path);
      }
    }
  }

  /** `false` means the case is over, so no notice was posted. */
  private async postNotice(caseId: number, error: UnreviewableError): Promise<boolean> {
    // Logged first: posting can fail, and its error would take this one's place.
    this.logger.error(`case ${caseId} could not be reviewed: ${error.message}`, error.stack);
    const loaded = await this.docket.load(caseId);

    // The reloaded `nextRole` is the last one renewed, so the status stays as it is.
    if (!loaded || !(await this.renew(loaded, loaded.nextRole))) {
      return false;
    }

    const body = noticeText(caseId, error.message);
    await this.github.submitReview(loaded, 'COMMENT', body, 'unreviewable');

    return true;
  }

  private async renew({ id }: LoadedCase, role: RoleType): Promise<boolean> {
    const isRunning = await this.docket.renewLock(id, role);

    if (!isRunning) {
      this.logger.log(`case ${id} is over; stopping`);
    }

    return isRunning;
  }

  private async save(caseId: number, turn: CompletedTurn): Promise<boolean> {
    const isSaved = await this.docket.saveTurn(caseId, turn);

    if (!isSaved) {
      this.logger.log(`case ${caseId}: turn ${turn.turn} was lost or the case is over; stopping`);
    }

    return isSaved;
  }

  /** `false` ends the run: the case or the turn is no longer ours. */
  private async takeTurn(loaded: LoadedCase, clone: Clone): Promise<boolean> {
    // Until turn 1 is saved, the old claims and the saved `nextRole` of a failed run may be stale.
    const history = loaded.currentTurn === 0 ? clone.history : undefined;
    const oldClaims = history ? carryClaims(history) : [];
    const opener = clone.text === '' && oldClaims.length === 0 ? 'JUDGE' : 'PROSECUTOR';
    const role = loaded.currentTurn === 0 ? opener : loaded.nextRole;

    // The checkout can take minutes, so the lock is renewed again before the CLI starts.
    if (!(await this.renew(loaded, role))) {
      return false;
    }

    if (history && !(await this.resolveDrops(loaded, history, role))) {
      return false;
    }

    const turn = loaded.currentTurn + 1;
    const next = (claims: { status: ClaimStatus }[]) =>
      nextRole(claims, turn, this.config.max_turns);

    if (role === 'JUDGE') {
      return this.judgeTurn(loaded, clone, turn);
    }

    if (turn === 1) {
      return this.claimsTurn(loaded, clone, oldClaims, next);
    }

    if (role === 'ATTORNEY') {
      const prompt = defensePrompt(
        loaded,
        loaded.claims,
        loaded.events,
        this.config.block_on_severities
      );
      const payload = await this.runner.run('defense', prompt, clone.path);
      await this.checkDefense(loaded.claims, payload, clone.path);
      const nextRoleAfter = next(withAnswers(loaded.claims, payload.responses));

      return this.save(loaded.id, { turn, role, nextRole: nextRoleAfter, payload });
    }

    const prompt = evaluationPrompt(loaded, loaded.claims, clone.text, clone);
    const payload = await this.runner.run('evaluation', prompt, clone.path);
    checkAsked(loaded.claims, role, payload.evaluations);
    const nextRoleAfter = next(withAnswers(loaded.claims, payload.evaluations));

    return this.save(loaded.id, { turn, role, nextRole: nextRoleAfter, payload });
  }

  private async judgeTurn(loaded: LoadedCase, clone: Clone, turn: number): Promise<boolean> {
    const scope = turn === 1 ? scopeOf(clone, []) : savedScope(loaded);
    const prompt = verdictPrompt(
      loaded,
      loaded.claims,
      loaded.events,
      scope.coverage,
      clone.text,
      clone
    );
    const answer = await this.runner.run('verdict', prompt, clone.path);
    checkAsked(loaded.claims, 'JUDGE', answer.verdicts);
    const claims = withAnswers(loaded.claims, answer.verdicts);
    const event = decideVerdict(claims, scope, this.config.block_on_severities);

    return this.save(loaded.id, {
      turn,
      role: 'JUDGE',
      nextRole: 'JUDGE',
      payload: { ...answer, event, ...(turn === 1 && { scope }) },
    });
  }

  private async finalise(loaded: LoadedCase, { payload }: CaseEvent): Promise<void> {
    // Checked and decided in the judge's turn; nothing here is computed again.
    const { event, summary } = payload as unknown as JudgeVerdictDto & { event: ReviewEvent };

    // The last verdict reply can take a while, and a new commit may have arrived meanwhile.
    if (!(await this.renew(loaded, 'JUDGE'))) {
      return;
    }

    const body = finalReviewText(loaded, {
      event,
      verdictSource: loaded.verdictSource as 'CONSENSUS' | 'JUDGE_RULING',
      claims: loaded.claims,
      scope: savedScope(loaded),
      summary,
    });
    const reviewId = await this.github.submitReview(loaded, event, body);

    // Before the case closes, so a failed dismissal is tried again by the next run.
    if (event === 'COMMENT') {
      if (!(await this.renew(loaded, 'JUDGE'))) {
        return;
      }

      await this.github.dismissBlockingReviews(loaded, `Superseded by Case ${loaded.id}`);
    }

    if (!(await this.docket.closeCase(loaded.id, event, reviewId))) {
      this.logger.log(`case ${loaded.id} was over before its review was saved`);
    }
  }

  private async checkDefense(
    claims: Claim[],
    { responses }: AttorneyResponseDto,
    clonePath: string
  ): Promise<void> {
    checkAsked(claims, 'ATTORNEY', responses);

    for (const { code, status, citation, proposedSeverity } of responses) {
      // `checkAsked` passed, so the claim exists.
      const { severity, isFixOnly } = claims.find((claim) => claim.code === code)!;

      if (isFixOnly && status === 'MITIGATED') {
        throw new RetryableError(`${code} is disputed only on whether it is fixed`);
      }

      if (proposedSeverity) {
        checkProposedSeverity(severity, proposedSeverity, this.config.block_on_severities);
      }

      if (citation) {
        await checkCitation(clonePath, citation);
      }
    }
  }

  /** `false` means the case stopped on the way, and nothing more may be posted. */
  private async publishLatest(loaded: LoadedCase): Promise<boolean> {
    const event = loaded.events.at(-1);

    if (!event) {
      return true;
    }

    if (event.turn === 1) {
      return this.openThreads(loaded);
    }

    for (const answer of answersOf(event)) {
      const claim = loaded.claims.find(({ code }) => code === answer.code);

      if (!claim) {
        continue;
      }

      if (!(await this.renew(loaded, loaded.nextRole))) {
        return false;
      }

      await this.publishAnswer(loaded, claim, event, answer);
    }

    return true;
  }

  /** Turn 1: a new claim gets a thread, an old one a reply in the thread it has. */
  private async openThreads(loaded: LoadedCase): Promise<boolean> {
    const unposted = loaded.claims.filter(
      ({ githubThreadId, isExistingThread }) => githubThreadId === null || isExistingThread
    );

    for (const claim of unposted) {
      if (!(await this.renew(loaded, loaded.nextRole))) {
        return false;
      }

      if (claim.isExistingThread) {
        await this.publishFollowUp(loaded, claim);
      } else {
        const thread = await this.github.openThread(loaded, claim, anchorOf(claim));
        await this.docket.saveThread(claim.id, thread);
      }
    }

    return true;
  }

  private async publishFollowUp(loaded: LoadedCase, claim: Claim): Promise<void> {
    // The answer was checked before it was saved, and every old claim has one.
    const { followUps } = loaded.events.at(-1)!.payload as unknown as ProsecutorClaimsDto;
    const followUp = followUps!.find(({ code }) => code === claim.code)!;
    const original = loaded.claims.find(({ code }) => code === followUp.duplicateOf);

    await this.github.reply(loaded, claim, 1, followUpText(loaded, followUp, original));

    if (isDropped(claim.status)) {
      await this.resolveThreadOf(claim);
    } else if (claim.isCouncilThread) {
      await this.github.reopenThread(claim.githubThreadId!);
    }
  }

  private async publishAnswer(
    loaded: LoadedCase,
    claim: Claim,
    { role, turn }: CaseEvent,
    answer: Answer
  ): Promise<void> {
    await this.github.reply(loaded, claim, turn, replyText(role, answer));

    if (isDropped(claim.status)) {
      await this.resolveThreadOf(claim);
    }
  }

  /** Leaves a thread that somebody else started. */
  private async resolveThreadOf({
    id,
    githubThreadId,
    isCouncilThread,
    isThreadResolved,
  }: Claim): Promise<void> {
    if (isCouncilThread && !isThreadResolved && githubThreadId) {
      await this.resolveAndMark(id, githubThreadId);
    }
  }

  /** The claims an earlier case dropped but was cut off before resolving. */
  private async resolveDrops(
    loaded: LoadedCase,
    history: CaseHistory,
    role: RoleType
  ): Promise<boolean> {
    for (const { claimId, threadId } of unresolvedDrops(history)) {
      if (!(await this.renew(loaded, role))) {
        return false;
      }

      await this.resolveAndMark(claimId, threadId);
    }

    return true;
  }

  private async resolveAndMark(claimId: number, threadId: string): Promise<void> {
    if (await this.github.resolveThread(threadId)) {
      await this.docket.markThreadResolved(claimId);
    }
  }

  private async checkout(
    { id, repo, prNumber, baseSha, headSha }: LoadedCase,
    previousHeadSha?: string
  ): Promise<string> {
    const token = await this.github.getToken();

    return this.git.checkout({
      caseId: id,
      repo,
      prNumber,
      baseSha,
      headSha,
      previousHeadSha,
      token,
    });
  }

  /** What the PR changed since `previousHeadSha`, or all of it without one. */
  private async readDiff(
    path: string,
    { baseSha, headSha }: LoadedCase,
    previousHeadSha?: string
  ): Promise<Diff & Pick<Clone, 'isIncremental' | 'fullDiffReason'>> {
    if (previousHeadSha === undefined) {
      return this.git.diff(path, baseSha, headSha);
    }

    const followUp = await this.git.diffFollowUp(path, baseSha, headSha, previousHeadSha);

    return followUp.isIncremental ? followUp : { ...followUp, fullDiffReason: 'inseparable' };
  }

  private async claimsTurn(
    loaded: LoadedCase,
    clone: Clone,
    oldClaims: CarriedClaim[],
    next: (claims: { status: ClaimStatus }[]) => RoleType
  ): Promise<boolean> {
    const { facts, text, files } = clone;
    const prompt = claimsPrompt(loaded, facts, text, oldClaims, clone);
    const answer = await this.runner.run('claims', prompt, clone.path);
    checkFollowUps(
      oldClaims.map(({ code }) => code),
      answer.followUps
    );
    checkClaimFiles(answer.claims, text, files);
    checkClaimLines(answer.claims);
    const { newClaims, droppedSeverities } = firstTurnRows(answer, oldClaims, files);

    return this.save(loaded.id, {
      turn: 1,
      role: 'PROSECUTOR',
      nextRole: next(newClaims),
      payload: { ...answer, scope: scopeOf(clone, droppedSeverities) },
      newClaims,
    });
  }
}
