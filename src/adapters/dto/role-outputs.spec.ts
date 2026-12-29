import { parseAndValidate } from '#src/common/validate-dto.js';

import { ProsecutorClaimsDto, prosecutorClaimsSchema } from './prosecutor-claims.dto.js';
import {
  ProsecutorEvaluationDto,
  prosecutorEvaluationSchema,
} from './prosecutor-evaluation.dto.js';
import { JudgeVerdictDto, judgeVerdictSchema } from './judge-verdict.dto.js';

const completeClaims = {
  claims: [
    {
      file: 'src/rate-limit.ts',
      startLine: 3,
      endLine: 5,
      severity: 'BLOCKER',
      category: 'CORRECTNESS',
      title: 'Limit is never reset',
      objection: 'The counter only grows, so the 6th request is refused forever.',
      sourceComment: 'R1',
    },
  ],
};

const completeFollowUp = {
  code: 'C2',
  status: 'DUPLICATE',
  reason: 'C1 makes the same point.',
  duplicateOf: 'C1',
};

const followUpOfEachStatus = [
  { code: 'C1', status: 'FIXED', reason: 'The counter is reset now.' },
  completeFollowUp,
  { code: 'C3', status: 'NOT_FIXED', reason: 'The counter still only grows.' },
  { code: 'C4', status: 'CANT_TELL', reason: 'The reset is outside the code shown.' },
];

const completeEvaluation = {
  evaluations: [
    {
      code: 'C1',
      status: 'UPHELD',
      category: 'INSUFFICIENT_EVIDENCE',
      reason: 'The counter is never reset in the code shown.',
    },
  ],
};

const completeVerdict = {
  verdicts: [
    {
      code: 'C1',
      status: 'SUSTAINED',
      category: 'CONCRETE_FAILURE_PATH',
      rationale: 'The defense cites no line that resets the counter.',
    },
  ],
  summary: 'The limit is never reset.',
};

describe('role outputs', () => {
  it('a complete fixture of each DTO validates and returns its class', async () => {
    expect(await parseAndValidate(ProsecutorClaimsDto, completeClaims)).toBeInstanceOf(
      ProsecutorClaimsDto
    );
    expect(await parseAndValidate(ProsecutorEvaluationDto, completeEvaluation)).toBeInstanceOf(
      ProsecutorEvaluationDto
    );
    expect(await parseAndValidate(JudgeVerdictDto, completeVerdict)).toBeInstanceOf(
      JudgeVerdictDto
    );
  });

  it('the complete claim has the keys of the schema item', () => {
    expect(Object.keys(completeClaims.claims[0]).sort()).toStrictEqual(
      Object.keys(prosecutorClaimsSchema.properties.claims.items.properties).sort()
    );
  });

  it('the claim schema does not require sourceComment', () => {
    expect(prosecutorClaimsSchema.properties.claims.items.required).not.toContain('sourceComment');
  });

  it('the complete evaluation has the keys of the schema item', () => {
    expect(Object.keys(completeEvaluation.evaluations[0]).sort()).toStrictEqual(
      Object.keys(prosecutorEvaluationSchema.properties.evaluations.items.properties).sort()
    );
  });

  it('the complete verdict has the keys of the schema item', () => {
    expect(Object.keys(completeVerdict.verdicts[0]).sort()).toStrictEqual(
      Object.keys(judgeVerdictSchema.properties.verdicts.items.properties).sort()
    );
  });

  it('an empty claims array validates', async () => {
    expect(await parseAndValidate(ProsecutorClaimsDto, { claims: [] })).toBeInstanceOf(
      ProsecutorClaimsDto
    );
  });

  it('a claim without startLine and endLine validates', async () => {
    const [{ file, severity, category, title, objection }] = completeClaims.claims;
    const claim = { file, severity, category, title, objection };

    const result = await parseAndValidate(ProsecutorClaimsDto, { claims: [claim] });

    expect(result).toBeInstanceOf(ProsecutorClaimsDto);
  });

  it('a claim with an unknown category is refused naming category', async () => {
    const claim = { ...completeClaims.claims[0], category: 'UNKNOWN' };

    await expect(parseAndValidate(ProsecutorClaimsDto, { claims: [claim] })).rejects.toThrow(
      'claims.0.category'
    );
  });

  it('a claim with severity CRITICAL is refused naming severity', async () => {
    const claim = { ...completeClaims.claims[0], severity: 'CRITICAL' };

    await expect(parseAndValidate(ProsecutorClaimsDto, { claims: [claim] })).rejects.toThrow(
      'claims.0.severity'
    );
  });

  it('a claim with startLine 0 is refused', async () => {
    const claim = { ...completeClaims.claims[0], startLine: 0 };

    await expect(parseAndValidate(ProsecutorClaimsDto, { claims: [claim] })).rejects.toThrow(
      'claims.0.startLine'
    );
  });

  it.each(['startLine', 'endLine'])('a claim with %s null is refused', async (field) => {
    const claim = { ...completeClaims.claims[0], [field]: null };

    await expect(parseAndValidate(ProsecutorClaimsDto, { claims: [claim] })).rejects.toThrow(
      `claims.0.${field}`
    );
  });

  it('a claim with sourceComment R1 validates', async () => {
    const claim = { ...completeClaims.claims[0], sourceComment: 'R1' };

    const result = await parseAndValidate(ProsecutorClaimsDto, { claims: [claim] });

    expect(result.claims[0].sourceComment).toBe('R1');
  });

  it.each(['', 1, null])('a claim with sourceComment %j is refused', async (sourceComment) => {
    const claim = { ...completeClaims.claims[0], sourceComment };

    await expect(parseAndValidate(ProsecutorClaimsDto, { claims: [claim] })).rejects.toThrow(
      'claims.0.sourceComment'
    );
  });

  it('a claim with an unknown key is refused', async () => {
    const claim = { ...completeClaims.claims[0], confidence: 0.9 };

    await expect(parseAndValidate(ProsecutorClaimsDto, { claims: [claim] })).rejects.toThrow(
      'confidence'
    );
  });

  it('a claim wrapped in an array is refused', async () => {
    await expect(
      parseAndValidate(ProsecutorClaimsDto, { claims: [[completeClaims.claims[0]]] })
    ).rejects.toThrow('each value in claims must be an object');
  });

  it('an evaluation with status SUSTAINED is refused', async () => {
    const evaluation = { ...completeEvaluation.evaluations[0], status: 'SUSTAINED' };

    await expect(
      parseAndValidate(ProsecutorEvaluationDto, { evaluations: [evaluation] })
    ).rejects.toThrow('evaluations.0.status');
  });

  it('a verdict with status UPHELD is refused', async () => {
    const verdict = { ...completeVerdict.verdicts[0], status: 'UPHELD' };

    await expect(
      parseAndValidate(JudgeVerdictDto, { ...completeVerdict, verdicts: [verdict] })
    ).rejects.toThrow('verdicts.0.status');
  });

  it.each([{}, { summary: '' }])(
    'a verdict with %j for a summary is refused naming summary',
    async (summary) => {
      await expect(
        parseAndValidate(JudgeVerdictDto, { verdicts: completeVerdict.verdicts, ...summary })
      ).rejects.toThrow('summary');
    }
  );

  it('a summary with no verdicts is accepted', async () => {
    const result = await parseAndValidate(JudgeVerdictDto, { verdicts: [], summary: 'x' });

    expect(result).toBeInstanceOf(JudgeVerdictDto);
  });

  it('the verdict schema requires verdicts and summary', () => {
    expect(judgeVerdictSchema.required).toStrictEqual(['verdicts', 'summary']);
  });

  it('a rationale of 1,000 characters is accepted', async () => {
    const verdict = { ...completeVerdict.verdicts[0], rationale: 'a'.repeat(1000) };

    const result = await parseAndValidate(JudgeVerdictDto, {
      ...completeVerdict,
      verdicts: [verdict],
    });

    expect(result).toBeInstanceOf(JudgeVerdictDto);
  });

  it('a rationale of 1,001 characters is refused', async () => {
    const verdict = { ...completeVerdict.verdicts[0], rationale: 'a'.repeat(1001) };

    await expect(
      parseAndValidate(JudgeVerdictDto, { ...completeVerdict, verdicts: [verdict] })
    ).rejects.toThrow('verdicts.0.rationale');
  });

  it.each([
    ['title', 200],
    ['objection', 2000],
  ] as const)(
    'a claim %s is accepted at %i characters and refused over it',
    async (field, limit) => {
      const atLimit = { ...completeClaims.claims[0], [field]: 'a'.repeat(limit) };
      const overLimit = { ...completeClaims.claims[0], [field]: 'a'.repeat(limit + 1) };

      await expect(
        parseAndValidate(ProsecutorClaimsDto, { claims: [atLimit] })
      ).resolves.toBeInstanceOf(ProsecutorClaimsDto);
      await expect(parseAndValidate(ProsecutorClaimsDto, { claims: [overLimit] })).rejects.toThrow(
        `claims.0.${field}`
      );
    }
  );

  it('an evaluation reason is accepted at 1,000 characters and refused over it', async () => {
    const atLimit = { ...completeEvaluation.evaluations[0], reason: 'a'.repeat(1000) };
    const overLimit = { ...completeEvaluation.evaluations[0], reason: 'a'.repeat(1001) };

    await expect(
      parseAndValidate(ProsecutorEvaluationDto, { evaluations: [atLimit] })
    ).resolves.toBeInstanceOf(ProsecutorEvaluationDto);
    await expect(
      parseAndValidate(ProsecutorEvaluationDto, { evaluations: [overLimit] })
    ).rejects.toThrow('evaluations.0.reason');
  });

  it.each(['startLine', 'endLine'])(
    'a claim %s is accepted at 2,147,483,647 and refused over it',
    async (field) => {
      const atLimit = { ...completeClaims.claims[0], [field]: 2_147_483_647 };
      const overLimit = { ...completeClaims.claims[0], [field]: 2_147_483_648 };

      await expect(
        parseAndValidate(ProsecutorClaimsDto, { claims: [atLimit] })
      ).resolves.toBeInstanceOf(ProsecutorClaimsDto);
      await expect(parseAndValidate(ProsecutorClaimsDto, { claims: [overLimit] })).rejects.toThrow(
        `claims.0.${field}`
      );
    }
  );

  it('21 claims are accepted', async () => {
    const claims = Array.from({ length: 21 }, () => completeClaims.claims[0]);

    const result = await parseAndValidate(ProsecutorClaimsDto, { claims });

    expect(result.claims).toHaveLength(21);
  });
});

describe('follow-ups in the prosecutor claims', () => {
  it('one follow-up of each status validates', async () => {
    const result = await parseAndValidate(ProsecutorClaimsDto, {
      followUps: followUpOfEachStatus,
      claims: [],
    });

    expect(result.followUps).toHaveLength(4);
  });

  it('an answer without followUps validates', async () => {
    const result = await parseAndValidate(ProsecutorClaimsDto, completeClaims);

    expect(result.followUps).toBeUndefined();
  });

  it('DUPLICATE without duplicateOf is refused', async () => {
    const { code, status, reason } = completeFollowUp;

    await expect(
      parseAndValidate(ProsecutorClaimsDto, {
        followUps: [{ code, status, reason }],
        claims: [],
      })
    ).rejects.toThrow('followUps.0.duplicateOf');
  });

  it('FIXED with duplicateOf is refused', async () => {
    const followUp = { ...completeFollowUp, status: 'FIXED' };

    await expect(
      parseAndValidate(ProsecutorClaimsDto, { followUps: [followUp], claims: [] })
    ).rejects.toThrow('followUps.0.duplicateOf');
  });

  it.each([
    ['the status DISMISSED', 'status', 'DISMISSED'],
    ['an empty reason', 'reason', ''],
    ['a reason of 1,001 characters', 'reason', 'a'.repeat(1001)],
  ])('%s is refused', async (_problem, field, value) => {
    const followUp = { ...followUpOfEachStatus[0], [field]: value };

    await expect(
      parseAndValidate(ProsecutorClaimsDto, { followUps: [followUp], claims: [] })
    ).rejects.toThrow(`followUps.0.${field}`);
  });
});

describe('the follow-ups schema', () => {
  it('the complete duplicate follow-up has the keys of the schema item', () => {
    expect(Object.keys(completeFollowUp).sort()).toStrictEqual(
      Object.keys(prosecutorClaimsSchema.properties.followUps.items.properties).sort()
    );
  });

  it('lists followUps before claims and does not require it', () => {
    expect(Object.keys(prosecutorClaimsSchema.properties)).toStrictEqual(['followUps', 'claims']);
    expect(prosecutorClaimsSchema.required).toStrictEqual(['claims']);
  });
});
