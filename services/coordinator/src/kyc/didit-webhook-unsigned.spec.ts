import { Logger, UnauthorizedException } from '@nestjs/common';
import { DiditRefusalsService } from '../monitoring/didit-refusals.service';
import { DiditWebhookController } from './didit-webhook.controller';

describe('a delivery that is not signed leaves no log line, only a count with its reason', () => {
  const spies: jest.SpyInstance[] = [];
  afterEach(() => spies.splice(0).forEach((s) => s.mockRestore()));

  function quietly() {
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      spies.push(jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined));
    }
  }

  it.each([
    ['no signature at all', {}],
    ['a signature that does not match', { 'x-signature': 'ab'.repeat(32), 'x-timestamp': String(Math.floor(Date.now() / 1000)) }],
  ])('refuses %s with a 401, counts it, and writes nothing to the log', async (_n, headers) => {
    quietly();
    const refusals = new DiditRefusalsService();
    const sep12: any = { applyDelivery: jest.fn() };
    const c = new DiditWebhookController({ diditWebhookSecret: 'example-webhook-secret-not-a-real-one' } as any, sep12, refusals);
    await expect(c.receive({ rawBody: Buffer.from('{"a":1}'), headers })).rejects.toBeInstanceOf(UnauthorizedException);
    expect(refusals.state().unauthenticated).toBe(1);
    expect(refusals.state().unauthenticatedReason).toBeTruthy();
    expect(sep12.applyDelivery).not.toHaveBeenCalled();
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });
});
