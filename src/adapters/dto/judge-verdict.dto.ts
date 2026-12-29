import { Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsNotEmpty,
  IsObject,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

import { VERDICT_CATEGORIES, categorySchema, type VerdictCategory } from './feedback-categories.js';

class JudgeVerdict {
  @IsString()
  @IsNotEmpty()
  code: string;

  @IsIn(['SUSTAINED', 'OVERRULED'])
  status: 'SUSTAINED' | 'OVERRULED';

  @IsIn(VERDICT_CATEGORIES)
  category: VerdictCategory;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  rationale: string;
}

export class JudgeVerdictDto {
  @IsArray()
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => JudgeVerdict)
  verdicts: JudgeVerdict[];

  @IsString()
  @IsNotEmpty()
  summary: string;
}

export const judgeVerdictSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['verdicts', 'summary'],
  properties: {
    summary: { type: 'string', minLength: 1 },
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['code', 'status', 'category', 'rationale'],
        properties: {
          code: { type: 'string', minLength: 1 },
          status: { type: 'string', enum: ['SUSTAINED', 'OVERRULED'] },
          category: categorySchema(VERDICT_CATEGORIES),
          rationale: { type: 'string', minLength: 1, maxLength: 1000 },
        },
      },
    },
  },
};
