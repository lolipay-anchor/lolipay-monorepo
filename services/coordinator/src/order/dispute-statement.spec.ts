import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { BadRequestException } from '@nestjs/common';
import { holderOf } from './dispute.util';
import { OrderController } from './order.controller';
import { PostDisputeStatementDto } from './dto/post-dispute-statement.dto';
import { PostDisputeDto } from './dto/post-dispute.dto';

const problems = async (note: unknown) =>
  (await validate(plainToInstance(PostDisputeStatementDto, { note }))).flatMap((e) => Object.values(e.constraints ?? {}));

describe('holderOf', () => {
  it.each([
    ['TOP_UP', 'RELEASED', 'user'],
    ['TOP_UP', 'REFUNDED', 'lp'],
    ['WITHDRAW', 'RELEASED', 'lp'],
    ['WITHDRAW', 'REFUNDED', 'user'],
    ['TOP_UP', 'FIAT_PAID', null],
    ['WITHDRAW', 'DISPUTED', null],
  ])('%s %s is held by %s', (flow, status, holder) => {
    expect(holderOf({ flow, status })).toBe(holder);
  });
});

describe('the statement text', () => {
  it('accepts the longest text that the database length check also accepts', async () => {
    const worst = '\u2764\uFE0F'.repeat(500);
    expect([...worst].length).toBeLessThanOrEqual(1000);
    expect(await problems(worst)).toEqual([]);
  });

  it.each([
    ['501 hearts with marks', '\u2764\uFE0F'.repeat(501)],
    ['marks piled on one letter', 'a' + '\uFE0F'.repeat(600)],
    ['501 letters', 'a'.repeat(501)],
  ])('refuses %s', async (_l, text) => {
    expect(await problems(text)).toHaveLength(1);
  });

  it.each([[''], ['   '], [undefined], [42]])('refuses %j as empty with one message', async (text) => {
    expect(await problems(text)).toHaveLength(1);
  });
});

describe('GET dispute-evidence?statement=', () => {
  it.each(['bogus', '', 'USER', 'lp,user'])('refuses %j with 400 before any file is looked up', async (value) => {
    const proofs = { getDisputeEvidenceFile: jest.fn() };
    const ctl = new OrderController({} as any, {} as any, proofs as any, {} as any);
    await expect(ctl.getDisputeEvidence({ user: { address: 'G', role: 'user' } }, 'o1', value, {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(proofs.getDisputeEvidenceFile).not.toHaveBeenCalled();
  });
});

describe('invisible characters are refused in both the statement and the filing note', () => {
  const hidden = ['\u202E', '\u2066', '\u2069', '\u200B', '\u200E', '\u200F', '\u2060', '\uFEFF', '\u0085', '\u009F', '\u061C', '\u180E', '\u00AD', '\u206A', '\u206F', '\uFFF9', '\uFFFB', '\u2028', '\u2029', '\uDB40', '\u034F', '\u115F', '\u1160', '\u3164', '\uFFA0', '\u17B4', '\u17B5'];

  it.each(hidden)('refuses %j in a statement with one message', async (ch) => {
    expect(await problems(`pay 100${ch}000`)).toHaveLength(1);
  });

  it.each(hidden)('refuses %j in a filing note', async (ch) => {
    const errors = await validate(plainToInstance(PostDisputeDto, { reason: 'OTHER', note: `pay 100${ch}000` }));
    expect(errors.flatMap((e) => Object.keys(e.constraints ?? {}))).toContain('matches');
  });

  it('still accepts a line break, a tab and a normal accented text', async () => {
    expect(await problems('line one\r\n\tline two, caf\u00e9')).toEqual([]);
  });

  it.each(['\u200C', '\u200D'])('accepts the joiner %j, so joined emoji and Persian or Indic text pass', async (ch) => {
    expect(await problems(`a${ch}b`)).toEqual([]);
    const errors = await validate(plainToInstance(PostDisputeDto, { reason: 'OTHER', note: `a${ch}b` }));
    expect(errors).toEqual([]);
  });

  it.each(['\u200C', '\u200D', '\u200C\u200D', ' \u200D \u200C'])('a note of only %j is empty', async (text) => {
    expect(await problems(text)).toHaveLength(1);
    const errors = await validate(plainToInstance(PostDisputeDto, { reason: 'OTHER', note: text }));
    expect(errors.length).toBeGreaterThan(0);
  });
});
