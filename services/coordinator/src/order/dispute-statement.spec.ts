import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { holderOf } from './dispute.util';
import { PostDisputeStatementDto } from './dto/post-dispute-statement.dto';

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
