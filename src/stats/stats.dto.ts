import { IsIn, IsOptional, IsRFC3339, IsString, Matches } from 'class-validator';

import { FEEDBACK_TASKS, type FeedbackTask } from '#src/adapters/dto/feedback-categories.js';
import { repoPattern } from '#src/common/github-patterns.js';

import { RoleType } from '#generated/prisma/enums.js';

const roleValues = Object.values(RoleType);

export class FeedbackStatsQuery {
  @IsOptional()
  @IsString()
  @Matches(repoPattern)
  repo?: string;

  @IsOptional()
  @IsIn(roleValues)
  role?: RoleType;

  @IsOptional()
  @IsIn(FEEDBACK_TASKS)
  task?: FeedbackTask;

  @IsOptional()
  @IsRFC3339()
  since?: string;
}
