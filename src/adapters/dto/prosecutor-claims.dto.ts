import { Type } from 'class-transformer';
import {
  Equals,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { SEVERITIES } from '#src/config/verdict-config.dto.js';

import { CLAIM_CATEGORIES, categorySchema, type ClaimCategory } from './feedback-categories.js';
import { answeredCodeProperties } from './prosecutor-evaluation.dto.js';

// Prisma's Int is 32-bit.
const MAXIMUM_LINE = 2_147_483_647;

const FOLLOW_UP_STATUSES = ['FIXED', 'NOT_FIXED', 'CANT_TELL', 'DUPLICATE'] as const;

class ProsecutorClaim {
  @IsString()
  @IsNotEmpty()
  file: string;

  @ValidateIf((_claim, value) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(MAXIMUM_LINE)
  startLine?: number;

  @ValidateIf((_claim, value) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(MAXIMUM_LINE)
  endLine?: number;

  @IsIn(SEVERITIES)
  severity: (typeof SEVERITIES)[number];

  @IsIn(CLAIM_CATEGORIES)
  category: ClaimCategory;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  objection: string;

  @ValidateIf((_claim, value) => value !== undefined)
  @IsString()
  @IsNotEmpty()
  sourceComment?: string;
}

class FollowUp {
  @IsString()
  @IsNotEmpty()
  code: string;

  @IsIn(FOLLOW_UP_STATUSES)
  status: (typeof FOLLOW_UP_STATUSES)[number];

  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason: string;

  @IsString({ validateIf: ({ status }: FollowUp) => status === 'DUPLICATE' })
  @Equals(undefined, {
    validateIf: ({ status }: FollowUp) => status !== 'DUPLICATE',
    message: 'only allowed with DUPLICATE',
  })
  duplicateOf?: string;
}

export class ProsecutorClaimsDto {
  @ValidateIf((_answer, value) => value !== undefined)
  @IsArray()
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => FollowUp)
  followUps?: FollowUp[];

  @IsArray()
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => ProsecutorClaim)
  claims: ProsecutorClaim[];
}

export const prosecutorClaimsSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['claims'],
  properties: {
    followUps: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['code', 'status', 'reason'],
        properties: {
          ...answeredCodeProperties(FOLLOW_UP_STATUSES),
          duplicateOf: {
            type: 'string',
            description: 'Required for DUPLICATE. Omit it for every other status.',
            minLength: 1,
          },
        },
      },
    },
    claims: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['file', 'severity', 'category', 'title', 'objection'],
        properties: {
          file: { type: 'string', minLength: 1 },
          startLine: { type: 'integer', minimum: 1, maximum: MAXIMUM_LINE },
          endLine: { type: 'integer', minimum: 1, maximum: MAXIMUM_LINE },
          severity: { type: 'string', enum: [...SEVERITIES] },
          category: categorySchema(CLAIM_CATEGORIES),
          title: { type: 'string', minLength: 1, maxLength: 200 },
          objection: { type: 'string', minLength: 1, maxLength: 2000 },
          sourceComment: {
            type: 'string',
            description: 'The ref of the comment the claim comes from. Omit it otherwise.',
            minLength: 1,
          },
        },
      },
    },
  },
};
