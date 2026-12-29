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

import {
  EVALUATION_CATEGORIES,
  categorySchema,
  type EvaluationCategory,
} from './feedback-categories.js';

class ProsecutorEvaluation {
  @IsString()
  @IsNotEmpty()
  code: string;

  @IsIn(['DISMISSED', 'UPHELD'])
  status: 'DISMISSED' | 'UPHELD';

  @IsIn(EVALUATION_CATEGORIES)
  category: EvaluationCategory;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason: string;
}

export class ProsecutorEvaluationDto {
  @IsArray()
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => ProsecutorEvaluation)
  evaluations: ProsecutorEvaluation[];
}

export const answeredCodeProperties = (
  statuses: readonly string[]
): Record<'code' | 'status' | 'reason', object> => ({
  code: { type: 'string', minLength: 1 },
  status: { type: 'string', enum: [...statuses] },
  reason: { type: 'string', minLength: 1, maxLength: 1000 },
});

export const prosecutorEvaluationSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['evaluations'],
  properties: {
    evaluations: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['code', 'status', 'category', 'reason'],
        properties: {
          ...answeredCodeProperties(['DISMISSED', 'UPHELD']),
          category: categorySchema(EVALUATION_CATEGORIES),
        },
      },
    },
  },
};
