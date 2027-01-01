import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateBy,
  ValidateNested,
} from 'class-validator';

import { repoPattern } from '#src/common/github-patterns.js';

// Property names match verdict.config.yaml.

export const SEVERITIES = ['BLOCKER', 'WARNING', 'NIT'] as const;

class RetryConfig {
  @IsString()
  @IsNotEmpty()
  poll_cron: string;

  // Kept well under the 10-minute stale lock, or the sweeper would restart a turn that is still running.
  @IsInt()
  @Min(1)
  @Max(480)
  cli_timeout_seconds: number;

  @IsInt()
  @Min(1)
  max_retry_attempts: number;

  @IsArray()
  @ArrayNotEmpty()
  @IsInt({ each: true })
  @Min(1, { each: true })
  backoff_minutes: number[];
}

export class RoleConfig {
  @IsIn(['claude', 'agy'])
  engine: 'claude' | 'agy';

  @IsString()
  @IsNotEmpty()
  model: string;

  @IsIn(['low', 'medium', 'high', 'xhigh', 'max'])
  effort: string;

  @IsString()
  @IsNotEmpty()
  skill_path: string;

  // Read-only tools only: no role may write or run commands.
  @IsArray()
  @IsIn(['read', 'grep', 'glob'], { each: true })
  tools: ('read' | 'grep' | 'glob')[];
}

class RolesConfig {
  @IsObject()
  @ValidateNested()
  @Type(() => RoleConfig)
  prosecutor: RoleConfig;

  @IsObject()
  @ValidateNested()
  @Type(() => RoleConfig)
  attorney: RoleConfig;

  @IsObject()
  @ValidateNested()
  @Type(() => RoleConfig)
  judge: RoleConfig;
}

class DiffConfig {
  @IsArray()
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  ignore_globs: string[];

  @IsInt()
  @Min(1)
  max_diff_bytes: number;

  @IsInt()
  @Min(0)
  context_lines: number;
}

// An empty pattern would match, and so skip, every title.
const isPattern = (value: unknown): boolean => {
  if (typeof value !== 'string' || value === '') {
    return false;
  }

  try {
    return Boolean(new RegExp(value));
  } catch {
    return false;
  }
};

const isSkipTitles = (value: unknown): boolean =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.entries(value).every(
    ([repo, patterns]) =>
      (repo === '*' || repoPattern.test(repo)) &&
      Array.isArray(patterns) &&
      patterns.every(isPattern)
  );

export class VerdictConfig {
  @IsInt()
  @Min(2)
  max_turns: number;

  @IsArray()
  @IsIn(SEVERITIES, { each: true })
  block_on_severities: string[];

  /** How long a webhook waits before it is acted on; another push starts the wait again, a review command skips it. */
  @IsInt()
  @Min(0)
  @Max(3600)
  webhook_delay_seconds: number = 60;

  @IsObject()
  @ValidateNested()
  @Type(() => RetryConfig)
  retry: RetryConfig;

  @IsObject()
  @ValidateNested()
  @Type(() => DiffConfig)
  diff: DiffConfig;

  @IsObject()
  @ValidateNested()
  @Type(() => RolesConfig)
  roles: RolesConfig;

  /** Title regexes by `owner/name`; those under `'*'` apply to every repository. */
  @IsOptional()
  @ValidateBy({
    name: 'isSkipTitles',
    validator: {
      validate: isSkipTitles,
      defaultMessage: () =>
        "$property must map '*' or owner/name to lists of non-empty, valid regexes",
    },
  })
  skip_titles?: Record<string, string[]>;
}
